"""
Time entries: one stretch of volunteer work with a check-in and a check-out.

These are the source of an official timesheet, so the record is honest by
construction:
- `work_date` is the day the work was done; `entered_at` is when it was typed
  in. Neither can be set to anything but the truth, and the two are always
  shown together when they are far apart (`is_late`).
- Every change is kept in `history` with who made it, when and why.
- Only someone other than the volunteer (the project lead, or a submissions
  reviewer) can approve an entry, and only approved entries count on a
  timesheet. An admin who logs time for a volunteer can't approve it either.
- Volunteers log their own time while its week is open; earlier dates need an
  admin to log it for them or to open those dates for a while.
"""

import re
from datetime import date, datetime
from enum import Enum
from typing import Any, Dict, List, Optional

from beanie import Indexed
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.time import utc_now
from app.models.base import BaseDocument

HHMM_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
MAX_DESCRIPTION = 1000
MAX_REASON = 1000


class TimeEntryStatus(str, Enum):
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"
    VOIDED = "voided"


# Entries in these states occupy time: a new entry may not overlap them, and
# they count toward the 24-hours-in-a-day limit.
ACTIVE_STATUSES = (TimeEntryStatus.PENDING, TimeEntryStatus.APPROVED)


class TimeEntryRevision(BaseModel):
    """One event in an entry's life, kept forever."""

    at: datetime
    by_id: str
    by_name: str
    action: str  # created | edited | approved | rejected | voided
    # field -> [old, new], only for "edited"
    changes: Dict[str, List[Any]] = Field(default_factory=dict)
    reason: Optional[str] = None


class TimeEntry(BaseDocument):
    user_id: Indexed(str)
    user_email: str
    user_name: str
    project_id: Indexed(str)
    project_name: str

    work_date: str  # YYYY-MM-DD, in the portal's schedule timezone
    check_in: str  # HH:MM, 24-hour
    check_out: str  # HH:MM; earlier than check_in means the shift ended the next day
    overnight: bool = False
    break_minutes: int = 0
    minutes: int  # worked time: check-out minus check-in minus break
    description: str

    status: TimeEntryStatus = TimeEntryStatus.PENDING
    entered_at: datetime = Field(default_factory=utc_now)
    updated_at: datetime = Field(default_factory=utc_now)
    # Entered, or last changed, after the week it belongs to had closed.
    is_late: bool = False
    late_reason: Optional[str] = None
    # Once approved, an entry was official; it can be corrected or voided but
    # never silently deleted.
    ever_approved: bool = False
    # Bumped on every change, so an edit or a review of a version someone
    # hasn't seen is refused instead of silently applied.
    revision: int = 0
    # Set when an admin logged the time on the volunteer's behalf.
    entered_by_id: Optional[str] = None
    entered_by_name: Optional[str] = None
    # The temporary access that allowed a volunteer to log a closed week.
    backfill_grant_id: Optional[str] = None

    reviewed_by_id: Optional[str] = None
    reviewed_by_name: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    review_note: Optional[str] = None

    history: List[TimeEntryRevision] = Field(default_factory=list)

    class Settings:
        name = "time_entries"
        indexes = [
            [("user_id", 1), ("work_date", 1)],
            [("project_id", 1), ("status", 1)],
            [("status", 1), ("work_date", 1)],
        ]


def _clean_text(value: Optional[str], limit: int, label: str, required: bool) -> Optional[str]:
    text = (value or "").strip()
    if not text:
        if required:
            raise ValueError(f"{label} is required.")
        return None
    if len(text) > limit:
        raise ValueError(f"{label} must be {limit} characters or fewer.")
    return text


class TimeEntryInput(BaseModel):
    project_id: str = Field(min_length=1)
    work_date: date
    check_in: str
    check_out: str
    break_minutes: int = Field(default=0, ge=0, le=24 * 60)
    description: str
    # Required when the entry is late (the server decides that); also used as
    # the reason for changing an entry that was already approved.
    reason: Optional[str] = None
    # Admins only: log the time for this volunteer instead of yourself.
    # Ignored when changing an entry.
    user_id: Optional[str] = None

    @field_validator("check_in", "check_out")
    @classmethod
    def _hhmm(cls, value: str) -> str:
        value = (value or "").strip()
        if not HHMM_RE.match(value):
            raise ValueError("Use 24-hour time, like 09:00 or 17:30.")
        return value

    @field_validator("description")
    @classmethod
    def _description(cls, value: str) -> str:
        return _clean_text(value, MAX_DESCRIPTION, "What you worked on", required=True)

    @field_validator("reason")
    @classmethod
    def _reason(cls, value: Optional[str]) -> Optional[str]:
        return _clean_text(value, MAX_REASON, "The reason", required=False)


class TimeEntryReview(BaseModel):
    status: TimeEntryStatus
    note: Optional[str] = None

    @model_validator(mode="after")
    def _check(self):
        if self.status not in (TimeEntryStatus.APPROVED, TimeEntryStatus.REJECTED):
            raise ValueError("A review either approves or rejects the entry.")
        self.note = _clean_text(self.note, MAX_REASON, "The note", required=False)
        if self.status == TimeEntryStatus.REJECTED and not self.note:
            raise ValueError("Say why the entry is rejected, so the volunteer can fix it.")
        return self


class TimeEntryVoid(BaseModel):
    reason: str

    @field_validator("reason")
    @classmethod
    def _reason(cls, value: str) -> str:
        return _clean_text(value, MAX_REASON, "The reason", required=True)


class TimeEntryResponse(BaseModel):
    id: str
    user_id: str
    user_email: str
    user_name: str
    project_id: str
    project_name: str
    work_date: str
    check_in: str
    check_out: str
    overnight: bool
    break_minutes: int
    minutes: int
    hours: float
    description: str
    status: TimeEntryStatus
    entered_at: datetime
    updated_at: datetime
    is_late: bool
    late_reason: Optional[str] = None
    ever_approved: bool
    reviewed_by_name: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    review_note: Optional[str] = None
    history: List[TimeEntryRevision]
    revision: int = 0
    entered_by_name: Optional[str] = None
    # Whether the person asking may approve/reject/void it.
    can_review: bool = False

    model_config = ConfigDict(from_attributes=True)

    @classmethod
    def of(cls, entry: TimeEntry, can_review: bool = False) -> "TimeEntryResponse":
        return cls(
            id=str(entry.id),
            user_id=entry.user_id,
            user_email=entry.user_email,
            user_name=entry.user_name,
            project_id=entry.project_id,
            project_name=entry.project_name,
            work_date=entry.work_date,
            check_in=entry.check_in,
            check_out=entry.check_out,
            overnight=entry.overnight,
            break_minutes=entry.break_minutes,
            minutes=entry.minutes,
            hours=round(entry.minutes / 60, 2),
            description=entry.description,
            status=entry.status,
            entered_at=entry.entered_at,
            updated_at=entry.updated_at,
            is_late=entry.is_late,
            late_reason=entry.late_reason,
            ever_approved=entry.ever_approved,
            reviewed_by_name=entry.reviewed_by_name,
            reviewed_at=entry.reviewed_at,
            review_note=entry.review_note,
            history=entry.history,
            revision=entry.revision,
            entered_by_name=entry.entered_by_name,
            can_review=can_review,
        )
