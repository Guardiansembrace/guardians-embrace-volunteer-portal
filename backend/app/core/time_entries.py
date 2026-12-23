"""
Rules for time entries and timesheets.

All dates and clock times are in the portal's schedule timezone (the same one
weekly updates use), so "the day worked" means the same thing for everyone.
"""

from __future__ import annotations

import hashlib
import json
from datetime import date, datetime, time, timedelta
from typing import Iterable, Optional

from app.core.utils import get_schedule_now, get_submission_deadline, get_week_id
from app.core.weekly_updates import get_weekly_update_settings
from app.core.time import utc_now
from app.models.backfill_grant import BackfillGrant
from app.models.time_entry import ACTIVE_STATUSES, TimeEntry
from app.models.timesheet import TimesheetRow, WeekTotal

EARLIEST_WORK_DATE = date(2000, 1, 1)
DAY_MINUTES = 24 * 60
# A few minutes of slack so a phone clock running slightly fast can still log
# a shift that has just ended.
CLOCK_SKEW = timedelta(minutes=5)


class TimeEntryError(ValueError):
    """A rule the entry breaks, with a message fit to show the volunteer."""


def schedule_timezone_name() -> str:
    return get_weekly_update_settings().timezone


def parse_hhmm(value: str) -> int:
    hours, minutes = value.split(":")
    return int(hours) * 60 + int(minutes)


def entry_span(work_date: date, check_in: str, check_out: str) -> tuple[datetime, datetime, bool]:
    """Local start and end of a shift; a check-out at or before check-in is the next day."""
    start_min = parse_hhmm(check_in)
    end_min = parse_hhmm(check_out)
    if start_min == end_min:
        raise TimeEntryError("Check-in and check-out can't be the same time.")
    start = datetime.combine(work_date, time()) + timedelta(minutes=start_min)
    overnight = end_min < start_min
    end_day = work_date + timedelta(days=1) if overnight else work_date
    end = datetime.combine(end_day, time()) + timedelta(minutes=end_min)
    return start, end, overnight


def worked_minutes(start: datetime, end: datetime, break_minutes: int) -> int:
    span = int((end - start).total_seconds() // 60)
    if break_minutes < 0 or break_minutes >= span:
        raise TimeEntryError("The break must be shorter than the time between check-in and check-out.")
    return span - break_minutes


def week_id_for(work_date: date) -> str:
    return get_week_id(datetime.combine(work_date, time()))


def is_after_week_closed(work_date: date, now_local: Optional[datetime] = None) -> bool:
    """True once the weekly-update deadline for the week containing work_date has passed."""
    now_local = now_local or get_schedule_now()
    return now_local > get_submission_deadline(week_id_for(work_date))


def open_from(now_local: Optional[datetime] = None) -> date:
    """The earliest date whose week is still open: last Monday until last week's deadline, then this Monday."""
    now_local = now_local or get_schedule_now()
    this_monday = now_local.date() - timedelta(days=now_local.weekday())
    last_monday = this_monday - timedelta(days=7)
    return this_monday if is_after_week_closed(last_monday, now_local) else last_monday


async def active_backfill_grants(user_id: str) -> list[BackfillGrant]:
    grants = await BackfillGrant.find(
        {"user_id": str(user_id), "revoked_at": None, "expires_at": {"$gt": utc_now()}}
    ).to_list()
    return sorted(grants, key=lambda g: (g.from_date, g.to_date))


async def backfill_grant_covering(user_id: str, work_date: date) -> Optional[BackfillGrant]:
    day = work_date.isoformat()
    for grant in await active_backfill_grants(user_id):
        if grant.from_date <= day <= grant.to_date:
            return grant
    return None


def check_dates(work_date: date, end: datetime, now_local: Optional[datetime] = None) -> None:
    now_local = now_local or get_schedule_now()
    if work_date < EARLIEST_WORK_DATE:
        raise TimeEntryError("Check the date: time can't be logged before the year 2000.")
    if work_date > now_local.date():
        raise TimeEntryError("You can't log time for a future date.")
    if end > now_local + CLOCK_SKEW:
        raise TimeEntryError("That shift hasn't finished yet. Log it once you've checked out.")


async def check_conflicts(
    user_id: str,
    work_date: date,
    start: datetime,
    end: datetime,
    minutes: int,
    exclude_id=None,
) -> None:
    """No overlapping shifts, and no more than 24 worked hours on one date."""
    days = [(work_date + timedelta(days=d)).isoformat() for d in (-1, 0, 1)]
    others = await TimeEntry.find(
        {
            "user_id": user_id,
            "work_date": {"$in": days},
            "status": {"$in": [s.value for s in ACTIVE_STATUSES]},
        }
    ).to_list()
    same_day_minutes = minutes
    for other in others:
        if exclude_id is not None and other.id == exclude_id:
            continue
        other_start, other_end, _ = entry_span(
            date.fromisoformat(other.work_date), other.check_in, other.check_out
        )
        if start < other_end and other_start < end:
            raise TimeEntryError(
                f"This overlaps your entry on {other.work_date} from {other.check_in} to {other.check_out}."
            )
        if other.work_date == work_date.isoformat():
            same_day_minutes += other.minutes
    if same_day_minutes > DAY_MINUTES:
        raise TimeEntryError(f"That would put more than 24 hours on {work_date.isoformat()}.")


def can_review_entry(entry_user_id: str, reviewer_id: str, *, is_reviewer: bool, is_lead: bool) -> bool:
    """Someone else, who either reviews submissions or leads the entry's project."""
    return str(entry_user_id) != str(reviewer_id) and (is_reviewer or is_lead)


# --- Timesheets -----------------------------------------------------------

def to_row(entry: TimeEntry) -> TimesheetRow:
    return TimesheetRow(
        entry_id=str(entry.id),
        work_date=entry.work_date,
        check_in=entry.check_in,
        check_out=entry.check_out,
        overnight=entry.overnight,
        break_minutes=entry.break_minutes,
        minutes=entry.minutes,
        project_name=entry.project_name,
        description=entry.description,
        approved_by_name=entry.reviewed_by_name,
    )


def sort_rows(rows: list[TimesheetRow]) -> list[TimesheetRow]:
    return sorted(rows, key=lambda r: (r.work_date, r.check_in, r.entry_id))


def weekly_totals(rows: Iterable[TimesheetRow]) -> list[WeekTotal]:
    totals: dict[str, int] = {}
    for row in rows:
        day = date.fromisoformat(row.work_date)
        monday = (day - timedelta(days=day.weekday())).isoformat()
        totals[monday] = totals.get(monday, 0) + row.minutes
    return [WeekTotal(week_start=k, minutes=v) for k, v in sorted(totals.items())]


def rows_fingerprint(rows: Iterable[TimesheetRow]) -> str:
    """Hash of exactly what makes approved hours what they are."""
    canonical = [
        [r.entry_id, r.work_date, r.check_in, r.check_out, r.break_minutes, r.minutes, r.project_name, r.description]
        for r in sort_rows(list(rows))
    ]
    return hashlib.sha256(json.dumps(canonical, separators=(",", ":")).encode()).hexdigest()


def content_hash(user_id: str, user_name: str, start: str, end: str, rows: list[TimesheetRow]) -> str:
    payload = json.dumps(
        {"user": user_id, "name": user_name, "start": start, "end": end, "rows": rows_fingerprint(rows)},
        separators=(",", ":"),
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode()).hexdigest()


async def approved_rows(user_id: str, start: str, end: str) -> tuple[list[TimesheetRow], list[TimesheetRow]]:
    """(approved, pending) rows for a user in an inclusive date range."""
    entries = await TimeEntry.find(
        {
            "user_id": user_id,
            "work_date": {"$gte": start, "$lte": end},
            "status": {"$in": [s.value for s in ACTIVE_STATUSES]},
        }
    ).to_list()
    approved = [to_row(e) for e in entries if e.status.value == "approved"]
    pending = [to_row(e) for e in entries if e.status.value == "pending"]
    return sort_rows(approved), sort_rows(pending)
