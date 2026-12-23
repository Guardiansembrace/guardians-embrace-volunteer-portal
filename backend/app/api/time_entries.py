"""
Time entry routes: log a shift, correct it, and have it approved.

What the server guarantees, whatever the client sends:
- the entry date is when it was really entered; nobody can set it;
- never a future date, never overlapping another shift, never more than 24
  hours in one day;
- volunteers log their own time while its week is open. Earlier dates need an
  admin: either the admin logs the time for them, or opens those dates to them
  for a few days (a backfill grant). Either way it needs a reason and approval;
- nobody approves their own time, and an admin who logged time for someone
  can't approve it either; changing approved time sends it back for approval;
  approved time is never deleted, only voided with a reason;
- every change is kept in the entry's history and the audit log.
"""

import logging
from datetime import date, timedelta
from typing import List, Optional

from beanie import PydanticObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel

from app.core.admin_access import AdminAccessScope, get_admin_access_context
from app.core.audit import write_audit_log
from app.core.project_access import can_contribute_to_project, is_project_lead
from app.core.rate_limit import rate_limit_by_user
from app.core.security import get_current_user
from app.core.time import utc_now
from app.core.time_entries import (
    TimeEntryError,
    active_backfill_grants,
    backfill_grant_covering,
    check_conflicts,
    check_dates,
    entry_span,
    is_after_week_closed,
    open_from,
    worked_minutes,
)
from app.core.utils import get_schedule_now
from app.models.audit_log import AuditLogEventType
from app.models.backfill_grant import (
    BackfillGrant,
    BackfillGrantCreate,
    BackfillGrantResponse,
    LoggingWindow,
)
from app.models.project import Project
from app.models.time_entry import (
    TimeEntry,
    TimeEntryInput,
    TimeEntryResponse,
    TimeEntryReview,
    TimeEntryRevision,
    TimeEntryStatus,
    TimeEntryVoid,
)
from app.models.user import User

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/time-entries", tags=["time-entries"])

MAX_RANGE_DAYS = 366
STALE = "This entry changed while you were looking at it. Refresh to see the latest version."


class ReviewWithRevision(TimeEntryReview):
    # The revision the reviewer was looking at, so they never approve a
    # version they haven't seen.
    revision: Optional[int] = None


class ProjectOption(BaseModel):
    id: str
    name: str


# --- helpers ---------------------------------------------------------------

async def _project_or_none(project_id: str) -> Optional[Project]:
    try:
        return await Project.get(PydanticObjectId(project_id), fetch_links=True)
    except Exception:
        return None


async def _entry_or_404(entry_id: str) -> TimeEntry:
    try:
        entry = await TimeEntry.get(PydanticObjectId(entry_id))
    except Exception:
        entry = None
    if entry is None:
        raise HTTPException(status_code=404, detail="Time entry not found")
    return entry


async def _is_reviewer(user: User) -> bool:
    access = await get_admin_access_context(user)
    return access.has_any_scope(AdminAccessScope.REVIEW_SUBMISSIONS)


async def _lead_project_ids(user: User) -> set[str]:
    projects = await Project.find_all(fetch_links=True).to_list()
    return {str(p.id) for p in projects if is_project_lead(p, user)}


def _entered_by(entry: TimeEntry, user: User) -> bool:
    return bool(entry.entered_by_id) and str(entry.entered_by_id) == str(user.id)


async def _can_review(entry: TimeEntry, user: User) -> bool:
    if str(entry.user_id) == str(user.id) or _entered_by(entry, user):
        return False
    if await _is_reviewer(user):
        return True
    project = await _project_or_none(entry.project_id)
    return bool(project and is_project_lead(project, user))


def _rev(user: User, action: str, *, changes=None, reason=None) -> dict:
    return TimeEntryRevision(
        at=utc_now(), by_id=str(user.id), by_name=user.name, action=action,
        changes=changes or {}, reason=reason,
    ).model_dump()


def _validate_shift(payload: TimeEntryInput):
    try:
        start, end, overnight = entry_span(payload.work_date, payload.check_in, payload.check_out)
        minutes = worked_minutes(start, end, payload.break_minutes)
        check_dates(payload.work_date, end)
    except TimeEntryError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return start, end, overnight, minutes


async def _project_for_contribution(project_id: str, user: User, *, yourself: bool = True) -> Project:
    project = await _project_or_none(project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    if not can_contribute_to_project(project, user):
        raise HTTPException(
            status_code=403,
            detail="You can only log time on projects you're part of." if yourself
            else f"{user.name} isn't on that project, so time can't be logged against it for them.",
        )
    return project


async def _user_or_404(user_id: str) -> User:
    try:
        user = await User.get(PydanticObjectId(user_id))
    except Exception:
        user = None
    if user is None:
        raise HTTPException(status_code=404, detail="Volunteer not found")
    return user


CLOSED_WEEK = (
    "That week has closed. Ask an admin to log this time for you, "
    "or to open those dates so you can log it yourself."
)


async def _closed_week_access(owner_id: str, work_date: date, *, admin_for_someone_else: bool) -> Optional[str]:
    """None if the date's week is open or an admin is logging for someone else;
    the id of the backfill grant that covers it; otherwise refuse."""
    if admin_for_someone_else or not is_after_week_closed(work_date):
        return None
    grant = await backfill_grant_covering(owner_id, work_date)
    if grant is None:
        raise HTTPException(status_code=403, detail=CLOSED_WEEK)
    return str(grant.id)


def _parse_range(start: Optional[date], end: Optional[date]) -> tuple[str, str]:
    today = get_schedule_now().date()
    end = end or today
    start = start or (end - timedelta(days=6))
    if end < start:
        raise HTTPException(status_code=400, detail="The end date must be on or after the start date.")
    if (end - start).days + 1 > MAX_RANGE_DAYS:
        raise HTTPException(status_code=400, detail=f"Choose a range of at most {MAX_RANGE_DAYS} days.")
    return start.isoformat(), end.isoformat()


async def _audit(request: Request, user: User, action: str, entry: TimeEntry, summary: str, **metadata) -> None:
    await write_audit_log(
        request=request,
        actor=user,
        event_type=AuditLogEventType.SECURITY,
        action=action,
        resource_type="time_entry",
        resource_id=str(entry.id),
        summary=summary,
        metadata={"work_date": entry.work_date, "minutes": entry.minutes, **metadata},
    )


async def _notify(user_id: str, kind: str, title: str, body: str, link: str) -> None:
    try:
        from app.core.notifications import create_notification
        from app.models.notification import NotificationType

        await create_notification(
            user_id=str(user_id),
            notif_type=NotificationType(kind),
            title=title,
            body=body,
            link=link,
        )
    except Exception:
        logger.warning("Failed to notify %s (%s)", user_id, kind, exc_info=True)


async def _notify_owner(entry: TimeEntry, title: str, body: str, kind: str = "time_entry_reviewed") -> None:
    await _notify(entry.user_id, kind, title, body, f"/timesheet?week={entry.work_date}")


def _hm(minutes: int) -> str:
    return f"{minutes // 60}h {minutes % 60:02d}m"


# --- routes ----------------------------------------------------------------

@router.get("/projects", response_model=List[ProjectOption])
async def list_loggable_projects(
    user_id: Optional[str] = Query(None, description="Admins: the volunteer to list projects for"),
    current_user: User = Depends(get_current_user),
):
    """Projects you (or, for admins, the given volunteer) can log time against."""
    who = current_user
    if user_id and user_id != str(current_user.id):
        if not await _is_reviewer(current_user):
            raise HTTPException(status_code=403, detail="Only admins can log time for someone else.")
        who = await _user_or_404(user_id)
    projects = await Project.find_all(fetch_links=True).to_list()
    options = [ProjectOption(id=str(p.id), name=p.name) for p in projects if can_contribute_to_project(p, who)]
    return sorted(options, key=lambda o: o.name.lower())


@router.get("/logging-window", response_model=LoggingWindow)
async def get_logging_window(current_user: User = Depends(get_current_user)):
    """Which dates you can log yourself, and any past dates an admin has opened for you."""
    grants = await active_backfill_grants(str(current_user.id))
    return LoggingWindow(
        open_from=open_from().isoformat(),
        grants=[BackfillGrantResponse.of(g) for g in grants],
        can_log_for_others=await _is_reviewer(current_user),
    )


@router.get("/me", response_model=List[TimeEntryResponse])
async def list_my_entries(
    start: Optional[date] = Query(None),
    end: Optional[date] = Query(None),
    current_user: User = Depends(get_current_user),
):
    """Your entries in a date range (defaults to the last 7 days), voided ones included."""
    start_s, end_s = _parse_range(start, end)
    entries = await TimeEntry.find(
        {"user_id": str(current_user.id), "work_date": {"$gte": start_s, "$lte": end_s}}
    ).to_list()
    entries.sort(key=lambda e: (e.work_date, e.check_in))
    return [TimeEntryResponse.of(e) for e in entries]


@router.get("/review", response_model=List[TimeEntryResponse])
async def list_entries_to_review(
    status_filter: TimeEntryStatus = Query(TimeEntryStatus.PENDING, alias="status"),
    current_user: User = Depends(get_current_user),
):
    """Entries you may decide: everyone's if you review submissions, otherwise your projects'."""
    query: dict = {
        "status": status_filter.value,
        "user_id": {"$ne": str(current_user.id)},
        "entered_by_id": {"$ne": str(current_user.id)},
    }
    if not await _is_reviewer(current_user):
        lead_ids = await _lead_project_ids(current_user)
        if not lead_ids:
            return []
        query["project_id"] = {"$in": sorted(lead_ids)}
    entries = await TimeEntry.find(query).sort("work_date").limit(500).to_list()
    return [TimeEntryResponse.of(e, can_review=True) for e in entries]


@router.post(
    "",
    response_model=TimeEntryResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit_by_user("time_entry_writes"))],
)
async def create_entry(payload: TimeEntryInput, request: Request, current_user: User = Depends(get_current_user)):
    """Log one shift (admins may log it for a volunteer). It awaits approval by someone else."""
    owner = current_user
    for_someone_else = bool(payload.user_id) and payload.user_id != str(current_user.id)
    if for_someone_else:
        if not await _is_reviewer(current_user):
            raise HTTPException(status_code=403, detail="Only admins can log time for someone else.")
        owner = await _user_or_404(payload.user_id)
        if not owner.is_active:
            raise HTTPException(status_code=400, detail=f"{owner.name}'s account is deactivated.")
    project = await _project_for_contribution(payload.project_id, owner, yourself=not for_someone_else)
    start, end, overnight, minutes = _validate_shift(payload)

    grant_id = await _closed_week_access(str(owner.id), payload.work_date, admin_for_someone_else=for_someone_else)
    late = is_after_week_closed(payload.work_date)
    if late and not payload.reason:
        raise HTTPException(
            status_code=400,
            detail="That week has already closed, so say why this is being entered now. "
                   "The reason is shown to whoever approves it.",
        )
    try:
        await check_conflicts(str(owner.id), payload.work_date, start, end, minutes)
    except TimeEntryError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    now = utc_now()
    entry = TimeEntry(
        user_id=str(owner.id),
        user_email=owner.email,
        user_name=owner.name,
        project_id=str(project.id),
        project_name=project.name,
        work_date=payload.work_date.isoformat(),
        check_in=payload.check_in,
        check_out=payload.check_out,
        overnight=overnight,
        break_minutes=payload.break_minutes,
        minutes=minutes,
        description=payload.description,
        status=TimeEntryStatus.PENDING,
        entered_at=now,
        updated_at=now,
        is_late=late,
        late_reason=payload.reason if late else None,
        entered_by_id=str(current_user.id) if for_someone_else else None,
        entered_by_name=current_user.name if for_someone_else else None,
        backfill_grant_id=grant_id,
        history=[TimeEntryRevision.model_validate(_rev(current_user, "created", reason=payload.reason if late else None))],
    )
    await entry.insert()

    # Two shifts saved at the same instant could both pass the overlap check;
    # re-check now that this one is stored, and back it out if it collides.
    try:
        await check_conflicts(str(owner.id), payload.work_date, start, end, minutes, exclude_id=entry.id)
    except TimeEntryError as exc:
        await entry.delete()
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    summary = (
        f"{current_user.email} logged {_hm(minutes)} on {entry.work_date} for {owner.email}"
        if for_someone_else
        else f"{current_user.email} logged {_hm(minutes)} on {entry.work_date}"
    )
    await _audit(
        request, current_user, "time_entry.created", entry,
        summary + (" (entered late)" if late else ""),
        is_late=late, for_user=str(owner.id) if for_someone_else else None, backfill_grant_id=grant_id,
    )
    if for_someone_else:
        await _notify_owner(
            entry,
            "Time added to your timesheet",
            f"{current_user.name} logged {_hm(minutes)} for you on {entry.work_date} "
            f"({entry.check_in}–{entry.check_out}, {project.name}). It needs approval by someone else.",
            kind="time_entry_added",
        )
    return TimeEntryResponse.of(entry)


EDITABLE_FIELDS = ("project_name", "work_date", "check_in", "check_out", "break_minutes", "description")


@router.patch(
    "/{entry_id}",
    response_model=TimeEntryResponse,
    dependencies=[Depends(rate_limit_by_user("time_entry_writes"))],
)
async def update_entry(
    entry_id: str,
    payload: TimeEntryInput,
    request: Request,
    revision: Optional[int] = Query(None, description="The revision being edited"),
    current_user: User = Depends(get_current_user),
):
    """Correct your own entry. Any change sends it back for approval."""
    entry = await _entry_or_404(entry_id)
    if str(entry.user_id) != str(current_user.id):
        raise HTTPException(status_code=403, detail="You can only change your own time.")
    if entry.status == TimeEntryStatus.VOIDED:
        raise HTTPException(status_code=400, detail="A voided entry can't be changed. Log a new one instead.")
    if revision is not None and revision != entry.revision:
        raise HTTPException(status_code=409, detail=STALE)

    project = (
        await _project_for_contribution(payload.project_id, current_user)
        if payload.project_id != entry.project_id
        else None
    )
    start, end, overnight, minutes = _validate_shift(payload)

    new_values = {
        "project_name": project.name if project else entry.project_name,
        "work_date": payload.work_date.isoformat(),
        "check_in": payload.check_in,
        "check_out": payload.check_out,
        "break_minutes": payload.break_minutes,
        "description": payload.description,
    }
    changes = {
        field: [getattr(entry, field), value]
        for field, value in new_values.items()
        if getattr(entry, field) != value
    }
    if not changes:
        return TimeEntryResponse.of(entry)

    # Changing a closed week needs an open backfill window, except fixing an
    # entry someone sent back without moving it to another date.
    fixing_in_place = entry.status == TimeEntryStatus.REJECTED and "work_date" not in changes
    grant_id = None
    if not fixing_in_place:
        for day in {date.fromisoformat(entry.work_date), payload.work_date}:
            grant_id = await _closed_week_access(str(current_user.id), day, admin_for_someone_else=False) or grant_id

    was_approved = entry.status == TimeEntryStatus.APPROVED
    late_now = is_after_week_closed(payload.work_date) or is_after_week_closed(date.fromisoformat(entry.work_date))
    if (was_approved or late_now) and not payload.reason:
        raise HTTPException(
            status_code=400,
            detail=(
                "This entry was approved, so say why it's changing. It will need approving again."
                if was_approved
                else "That week has already closed, so say why this entry is changing."
            ),
        )
    try:
        await check_conflicts(str(current_user.id), payload.work_date, start, end, minutes, exclude_id=entry.id)
    except TimeEntryError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    updates = {
        **new_values,
        "project_id": str(project.id) if project else entry.project_id,
        "overnight": overnight,
        "minutes": minutes,
        "status": TimeEntryStatus.PENDING.value,
        "updated_at": utc_now(),
        "reviewed_by_id": None,
        "reviewed_by_name": None,
        "reviewed_at": None,
        "review_note": None,
    }
    if grant_id:
        updates["backfill_grant_id"] = grant_id
    if late_now:
        updates["is_late"] = True
        if not entry.late_reason:
            updates["late_reason"] = payload.reason
    if entry.minutes != minutes:
        changes["minutes"] = [entry.minutes, minutes]

    result = await TimeEntry.get_motor_collection().update_one(
        {"_id": entry.id, "revision": entry.revision, "status": entry.status.value},
        {
            "$set": updates,
            "$inc": {"revision": 1},
            "$push": {"history": _rev(current_user, "edited", changes=changes, reason=payload.reason)},
        },
    )
    if result.modified_count != 1:
        raise HTTPException(status_code=409, detail=STALE)

    entry = await _entry_or_404(entry_id)
    await _audit(
        request, current_user, "time_entry.edited", entry,
        f"{current_user.email} changed their time entry for {entry.work_date}"
        + (" (was approved; needs approving again)" if was_approved else ""),
        changed_fields=sorted(changes),
        was_approved=was_approved,
    )
    return TimeEntryResponse.of(entry)


@router.delete(
    "/{entry_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(rate_limit_by_user("time_entry_writes"))],
)
async def delete_entry(entry_id: str, request: Request, current_user: User = Depends(get_current_user)):
    """Delete your own entry (or one you logged for someone), only if it has never been approved."""
    entry = await _entry_or_404(entry_id)
    if str(entry.user_id) != str(current_user.id) and not _entered_by(entry, current_user):
        raise HTTPException(status_code=403, detail="You can only delete your own time.")
    if entry.ever_approved or entry.status not in (TimeEntryStatus.PENDING, TimeEntryStatus.REJECTED):
        raise HTTPException(
            status_code=400,
            detail="Time that has been approved can't be deleted. Change it (it will need approving again), "
                   "or ask a reviewer to void it.",
        )
    result = await TimeEntry.get_motor_collection().delete_one(
        {"_id": entry.id, "ever_approved": {"$ne": True}, "status": {"$in": ["pending", "rejected"]}}
    )
    if result.deleted_count != 1:
        raise HTTPException(status_code=409, detail=STALE)
    await _audit(request, current_user, "time_entry.deleted", entry,
                 f"{current_user.email} deleted an unapproved time entry for {entry.work_date}")


@router.post(
    "/{entry_id}/review",
    response_model=TimeEntryResponse,
    dependencies=[Depends(rate_limit_by_user("time_entry_writes"))],
)
async def review_entry(
    entry_id: str,
    review: ReviewWithRevision,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Approve or reject someone's entry."""
    entry = await _entry_or_404(entry_id)
    if str(entry.user_id) == str(current_user.id):
        raise HTTPException(status_code=403, detail="You can't approve or reject your own time.")
    if _entered_by(entry, current_user):
        raise HTTPException(status_code=403, detail="You logged this time for them, so someone else has to approve it.")
    if not await _can_review(entry, current_user):
        raise HTTPException(status_code=403, detail="Only the project lead or a submissions reviewer can decide this entry.")
    if entry.status != TimeEntryStatus.PENDING:
        raise HTTPException(status_code=400, detail="This entry isn't awaiting approval.")
    if review.revision is not None and review.revision != entry.revision:
        raise HTTPException(status_code=409, detail=STALE)

    approving = review.status == TimeEntryStatus.APPROVED
    now = utc_now()
    updates = {
        "status": review.status.value,
        "reviewed_by_id": str(current_user.id),
        "reviewed_by_name": current_user.name,
        "reviewed_at": now,
        "review_note": review.note,
    }
    if approving:
        updates["ever_approved"] = True
    result = await TimeEntry.get_motor_collection().update_one(
        {"_id": entry.id, "status": TimeEntryStatus.PENDING.value, "revision": entry.revision},
        {
            "$set": updates,
            "$inc": {"revision": 1},
            "$push": {"history": _rev(current_user, review.status.value, reason=review.note)},
        },
    )
    if result.modified_count != 1:
        raise HTTPException(status_code=409, detail="This entry was changed or decided by someone else. Refresh to see it.")

    entry = await _entry_or_404(entry_id)
    await _audit(
        request, current_user, f"time_entry.{review.status.value}", entry,
        f"{current_user.email} {review.status.value} {entry.user_email}'s time on {entry.work_date} ({_hm(entry.minutes)})",
    )
    if not approving:
        await _notify_owner(
            entry,
            "Time entry needs a change",
            f"{current_user.name} rejected your {entry.work_date} entry ({entry.check_in}–{entry.check_out}): {review.note}",
        )
    return TimeEntryResponse.of(entry, can_review=False)


@router.post(
    "/{entry_id}/void",
    response_model=TimeEntryResponse,
    dependencies=[Depends(rate_limit_by_user("time_entry_writes"))],
)
async def void_entry(
    entry_id: str,
    payload: TimeEntryVoid,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Strike an entry from every timesheet, keeping it visible with the reason."""
    entry = await _entry_or_404(entry_id)
    if str(entry.user_id) == str(current_user.id):
        raise HTTPException(status_code=403, detail="You can't void your own time. Ask the project lead or a reviewer.")
    # Whoever logged it for the volunteer may take it back; voiding never adds hours.
    if not _entered_by(entry, current_user) and not await _can_review(entry, current_user):
        raise HTTPException(status_code=403, detail="Only the project lead or a submissions reviewer can void this entry.")
    if entry.status == TimeEntryStatus.VOIDED:
        raise HTTPException(status_code=400, detail="This entry is already voided.")

    result = await TimeEntry.get_motor_collection().update_one(
        {"_id": entry.id, "status": {"$ne": TimeEntryStatus.VOIDED.value}},
        {
            "$set": {"status": TimeEntryStatus.VOIDED.value, "updated_at": utc_now(), "review_note": payload.reason,
                     "reviewed_by_id": str(current_user.id), "reviewed_by_name": current_user.name,
                     "reviewed_at": utc_now()},
            "$inc": {"revision": 1},
            "$push": {"history": _rev(current_user, "voided", reason=payload.reason)},
        },
    )
    if result.modified_count != 1:
        raise HTTPException(status_code=409, detail=STALE)

    entry = await _entry_or_404(entry_id)
    await _audit(request, current_user, "time_entry.voided", entry,
                 f"{current_user.email} voided {entry.user_email}'s time on {entry.work_date}: {payload.reason}")
    await _notify_owner(
        entry,
        "Time entry voided",
        f"{current_user.name} voided your {entry.work_date} entry ({entry.check_in}–{entry.check_out}): {payload.reason}",
    )
    return TimeEntryResponse.of(entry)


# --- temporary access to past dates ---------------------------------------

async def _require_admin(user: User) -> None:
    if not await _is_reviewer(user):
        raise HTTPException(status_code=403, detail="Only admins can open past dates.")


async def _audit_grant(request: Request, user: User, action: str, grant: BackfillGrant, summary: str) -> None:
    await write_audit_log(
        request=request,
        actor=user,
        event_type=AuditLogEventType.SECURITY,
        action=action,
        resource_type="backfill_grant",
        resource_id=str(grant.id),
        summary=summary,
        metadata={"user_id": grant.user_id, "from_date": grant.from_date, "to_date": grant.to_date,
                  "expires_at": grant.expires_at.isoformat()},
    )


@router.get("/backfill-access", response_model=List[BackfillGrantResponse])
async def list_backfill_grants(
    include_closed: bool = Query(False, description="Also show expired and revoked windows"),
    current_user: User = Depends(get_current_user),
):
    """Past-date windows admins have opened, newest first."""
    await _require_admin(current_user)
    query: dict = {} if include_closed else {"revoked_at": None, "expires_at": {"$gt": utc_now()}}
    grants = await BackfillGrant.find(query).sort("-granted_at").limit(200).to_list()
    return [BackfillGrantResponse.of(g) for g in grants]


@router.post(
    "/backfill-access",
    response_model=BackfillGrantResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit_by_user("time_entry_writes"))],
)
async def create_backfill_grant(
    payload: BackfillGrantCreate,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Let a volunteer log time for the given past dates, for a few days."""
    await _require_admin(current_user)
    if payload.user_id == str(current_user.id):
        raise HTTPException(status_code=403, detail="Another admin has to open past dates for you.")
    volunteer = await _user_or_404(payload.user_id)
    if not volunteer.is_active:
        raise HTTPException(status_code=400, detail=f"{volunteer.name}'s account is deactivated.")
    if payload.to_date > get_schedule_now().date():
        raise HTTPException(status_code=400, detail="Only past dates can be opened; future time is logged once it's worked.")

    now = utc_now()
    grant = BackfillGrant(
        user_id=str(volunteer.id),
        user_name=volunteer.name,
        user_email=volunteer.email,
        from_date=payload.from_date.isoformat(),
        to_date=payload.to_date.isoformat(),
        expires_at=now + timedelta(days=payload.days_open),
        note=payload.note,
        granted_by_id=str(current_user.id),
        granted_by_name=current_user.name,
        granted_at=now,
    )
    await grant.insert()
    await _audit_grant(
        request, current_user, "time_entry.backfill_opened", grant,
        f"{current_user.email} let {volunteer.email} log time for {grant.from_date} to {grant.to_date} "
        f"for {payload.days_open} day(s)",
    )
    await _notify(
        grant.user_id, "backfill_access_granted",
        "You can log past time",
        f"{current_user.name} opened {grant.from_date} to {grant.to_date} for you to log your hours, "
        f"for the next {payload.days_open} day{'s' if payload.days_open != 1 else ''}."
        + (f" Note: {grant.note}" if grant.note else ""),
        f"/timesheet?week={grant.from_date}",
    )
    return BackfillGrantResponse.of(grant)


@router.delete(
    "/backfill-access/{grant_id}",
    response_model=BackfillGrantResponse,
    dependencies=[Depends(rate_limit_by_user("time_entry_writes"))],
)
async def revoke_backfill_grant(grant_id: str, request: Request, current_user: User = Depends(get_current_user)):
    """Close a past-date window early. Time already logged through it stays."""
    await _require_admin(current_user)
    try:
        grant = await BackfillGrant.get(PydanticObjectId(grant_id))
    except Exception:
        grant = None
    if grant is None:
        raise HTTPException(status_code=404, detail="That window doesn't exist.")
    if grant.revoked_at is None:
        await BackfillGrant.get_motor_collection().update_one(
            {"_id": grant.id, "revoked_at": None},
            {"$set": {"revoked_at": utc_now(), "revoked_by_name": current_user.name}},
        )
        grant = await BackfillGrant.get(grant.id)
        await _audit_grant(request, current_user, "time_entry.backfill_closed", grant,
                           f"{current_user.email} closed {grant.user_email}'s window for {grant.from_date} to {grant.to_date}")
    return BackfillGrantResponse.of(grant)
