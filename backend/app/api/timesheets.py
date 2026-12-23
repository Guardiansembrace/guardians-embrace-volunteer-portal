"""
Timesheet routes: issue a verifiable timesheet, and let anyone verify one.
"""

import logging
import secrets
from typing import List, Optional

from beanie import PydanticObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pymongo.errors import DuplicateKeyError

from app.core.admin_access import AdminAccessScope, get_admin_access_context
from app.core.audit import write_audit_log
from app.core.config import get_settings
from app.core.rate_limit import rate_limit_by_ip, rate_limit_by_user
from app.core.security import get_current_user
from app.core.time import utc_now
from app.core.time_entries import (
    approved_rows,
    content_hash,
    rows_fingerprint,
    schedule_timezone_name,
    weekly_totals,
)
from app.core.utils import get_schedule_now
from app.models.audit_log import AuditLogEventType
from app.models.timesheet import (
    Timesheet,
    TimesheetCreate,
    TimesheetResponse,
    TimesheetSummary,
    TimesheetVerification,
)
from app.models.user import User

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/timesheets", tags=["timesheets"])

ORGANISATION = "Guardian's Embrace"
# No 0/O, 1/I/L: the code is read off paper and typed by hand.
CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"
CODE_LENGTH = 12  # 31^12 ≈ 2^59


def _new_code() -> str:
    raw = "".join(secrets.choice(CODE_ALPHABET) for _ in range(CODE_LENGTH))
    return "-".join(raw[i:i + 4] for i in range(0, CODE_LENGTH, 4))


def normalise_code(code: str) -> str:
    raw = "".join(ch for ch in code.upper() if ch.isalnum())
    return "-".join(raw[i:i + 4] for i in range(0, len(raw), 4))


def _verify_url(code: str) -> str:
    return f"{get_settings().frontend_url.rstrip('/')}/verify/{code}"


async def _is_reviewer(user: User) -> bool:
    access = await get_admin_access_context(user)
    return access.has_any_scope(AdminAccessScope.REVIEW_SUBMISSIONS)


async def _sheet_or_404(sheet_id: str) -> Timesheet:
    try:
        sheet = await Timesheet.get(PydanticObjectId(sheet_id))
    except Exception:
        sheet = None
    if sheet is None:
        raise HTTPException(status_code=404, detail="Timesheet not found")
    return sheet


@router.post(
    "",
    response_model=TimesheetResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit_by_user("timesheet_writes"))],
)
async def create_timesheet(payload: TimesheetCreate, request: Request, current_user: User = Depends(get_current_user)):
    """Issue a timesheet of approved hours for yourself, or for anyone if you review submissions."""
    target = current_user
    if payload.user_id and payload.user_id != str(current_user.id):
        if not await _is_reviewer(current_user):
            raise HTTPException(status_code=403, detail="Only submissions reviewers can issue a timesheet for someone else.")
        try:
            target = await User.get(PydanticObjectId(payload.user_id))
        except Exception:
            target = None
        if target is None:
            raise HTTPException(status_code=404, detail="User not found")

    if payload.end_date > get_schedule_now().date():
        raise HTTPException(status_code=400, detail="A timesheet can't cover dates that haven't happened yet.")

    start, end = payload.start_date.isoformat(), payload.end_date.isoformat()
    rows, pending = await approved_rows(str(target.id), start, end)

    sheet = None
    for _ in range(3):
        code = _new_code()
        sheet = Timesheet(
            user_id=str(target.id),
            user_name=target.name,
            user_email=target.email,
            start_date=start,
            end_date=end,
            rows=rows,
            weekly_totals=weekly_totals(rows),
            total_minutes=sum(r.minutes for r in rows),
            pending_rows=pending,
            pending_minutes=sum(r.minutes for r in pending),
            organisation=ORGANISATION,
            timezone=schedule_timezone_name(),
            generated_at=utc_now(),
            generated_by_id=str(current_user.id),
            generated_by_name=current_user.name,
            verification_code=code,
            content_hash=content_hash(str(target.id), target.name, start, end, rows),
        )
        try:
            await sheet.insert()
            break
        except DuplicateKeyError:
            sheet = None
    if sheet is None:
        raise HTTPException(status_code=503, detail="Could not issue a timesheet just now. Try again.")

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="timesheet.issued",
        resource_type="timesheet",
        resource_id=str(sheet.id),
        summary=f"{current_user.email} issued a timesheet for {target.email}, {start} to {end} "
                f"({sheet.total_minutes / 60:.2f} approved hours)",
        status_code=status.HTTP_201_CREATED,
        metadata={"verification_code": sheet.verification_code, "user_id": str(target.id)},
    )
    return TimesheetResponse.of(sheet, _verify_url(sheet.verification_code))


@router.get("", response_model=List[TimesheetSummary])
async def list_timesheets(
    user_id: Optional[str] = Query(None),
    current_user: User = Depends(get_current_user),
):
    """Timesheets issued for you, or for someone else if you review submissions."""
    target_id = str(current_user.id)
    if user_id and user_id != target_id:
        if not await _is_reviewer(current_user):
            raise HTTPException(status_code=403, detail="Submissions review access required")
        target_id = user_id
    sheets = await Timesheet.find(Timesheet.user_id == target_id).sort("-generated_at").limit(100).to_list()
    return [
        TimesheetSummary(
            id=str(s.id), user_name=s.user_name, start_date=s.start_date, end_date=s.end_date,
            total_minutes=s.total_minutes, generated_at=s.generated_at,
            generated_by_name=s.generated_by_name, verification_code=s.verification_code,
        )
        for s in sheets
    ]


# Declared before /{sheet_id} so "verify" isn't read as an id.
@router.get(
    "/verify/{code}",
    response_model=TimesheetVerification,
    dependencies=[Depends(rate_limit_by_ip("timesheet_verify_public"))],
)
async def verify_timesheet(code: str):
    """Public: confirm a timesheet is genuine from the code printed on it."""
    normalised = normalise_code(code)
    if len(normalised.replace("-", "")) != CODE_LENGTH:
        raise HTTPException(status_code=404, detail="No timesheet has this code. Check it was typed exactly as printed.")
    sheet = await Timesheet.find_one(Timesheet.verification_code == normalised)
    if sheet is None:
        raise HTTPException(status_code=404, detail="No timesheet has this code. Check it was typed exactly as printed.")

    current, _ = await approved_rows(sheet.user_id, sheet.start_date, sheet.end_date)
    return TimesheetVerification(
        user_name=sheet.user_name,
        organisation=sheet.organisation,
        start_date=sheet.start_date,
        end_date=sheet.end_date,
        rows=sheet.rows,
        weekly_totals=sheet.weekly_totals,
        total_minutes=sheet.total_minutes,
        timezone=sheet.timezone,
        generated_at=sheet.generated_at,
        verification_code=sheet.verification_code,
        content_hash=sheet.content_hash,
        matches_current_records=rows_fingerprint(current) == rows_fingerprint(sheet.rows),
    )


@router.get("/{sheet_id}", response_model=TimesheetResponse)
async def get_timesheet(sheet_id: str, current_user: User = Depends(get_current_user)):
    sheet = await _sheet_or_404(sheet_id)
    if sheet.user_id != str(current_user.id) and not await _is_reviewer(current_user):
        raise HTTPException(status_code=403, detail="You can only open your own timesheets.")
    return TimesheetResponse.of(sheet, _verify_url(sheet.verification_code))
