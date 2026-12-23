"""
Timesheets: a frozen, verifiable copy of a volunteer's approved hours for a period.

Generating a timesheet snapshots the approved entries as they are at that
moment, hashes them, and gives the copy a verification code. Anyone holding the
printed or saved timesheet (a school official, for example) can open the
verification link, see exactly what was issued, and see whether the underlying
records have changed since.
"""

from datetime import date, datetime
from typing import List, Optional

from beanie import Indexed
from pydantic import BaseModel, Field, model_validator

from app.core.time import utc_now
from app.models.base import BaseDocument

MAX_TIMESHEET_DAYS = 366


class TimesheetRow(BaseModel):
    entry_id: str
    work_date: str
    check_in: str
    check_out: str
    overnight: bool
    break_minutes: int
    minutes: int
    project_name: str
    description: str
    # Deliberately no entry or approval dates: a timesheet states when the work
    # happened and who approved it. When it was typed in stays in the entry's
    # own history and the audit log.
    approved_by_name: Optional[str] = None


class WeekTotal(BaseModel):
    week_start: str  # Monday, YYYY-MM-DD
    minutes: int


class Timesheet(BaseDocument):
    user_id: Indexed(str)
    user_name: str
    user_email: str
    start_date: str
    end_date: str

    rows: List[TimesheetRow] = Field(default_factory=list)
    weekly_totals: List[WeekTotal] = Field(default_factory=list)
    total_minutes: int = 0
    # Entries in the period still awaiting approval: listed, never counted.
    pending_rows: List[TimesheetRow] = Field(default_factory=list)
    pending_minutes: int = 0

    organisation: str
    timezone: str
    generated_at: datetime = Field(default_factory=utc_now)
    generated_by_id: str
    generated_by_name: str
    verification_code: str
    content_hash: str

    class Settings:
        name = "timesheets"
        indexes = [[("user_id", 1), ("generated_at", -1)]]


class TimesheetCreate(BaseModel):
    start_date: date
    end_date: date
    # Only reviewers may produce a timesheet for someone else.
    user_id: Optional[str] = None

    @model_validator(mode="after")
    def _range(self):
        if self.end_date < self.start_date:
            raise ValueError("The end date must be on or after the start date.")
        if (self.end_date - self.start_date).days + 1 > MAX_TIMESHEET_DAYS:
            raise ValueError(f"A timesheet can cover at most {MAX_TIMESHEET_DAYS} days.")
        return self


class TimesheetResponse(BaseModel):
    id: str
    user_id: str
    user_name: str
    user_email: str
    start_date: str
    end_date: str
    rows: List[TimesheetRow]
    weekly_totals: List[WeekTotal]
    total_minutes: int
    total_hours: float
    pending_rows: List[TimesheetRow]
    pending_minutes: int
    organisation: str
    timezone: str
    generated_at: datetime
    generated_by_name: str
    verification_code: str
    verify_url: str
    content_hash: str

    @classmethod
    def of(cls, sheet: Timesheet, verify_url: str) -> "TimesheetResponse":
        return cls(
            id=str(sheet.id),
            user_id=sheet.user_id,
            user_name=sheet.user_name,
            user_email=sheet.user_email,
            start_date=sheet.start_date,
            end_date=sheet.end_date,
            rows=sheet.rows,
            weekly_totals=sheet.weekly_totals,
            total_minutes=sheet.total_minutes,
            total_hours=round(sheet.total_minutes / 60, 2),
            pending_rows=sheet.pending_rows,
            pending_minutes=sheet.pending_minutes,
            organisation=sheet.organisation,
            timezone=sheet.timezone,
            generated_at=sheet.generated_at,
            generated_by_name=sheet.generated_by_name,
            verification_code=sheet.verification_code,
            verify_url=verify_url,
            content_hash=sheet.content_hash,
        )


class TimesheetSummary(BaseModel):
    id: str
    user_name: str
    start_date: str
    end_date: str
    total_minutes: int
    generated_at: datetime
    generated_by_name: str
    verification_code: str


class TimesheetVerification(BaseModel):
    """What the public verification page shows. No email address."""

    user_name: str
    organisation: str
    start_date: str
    end_date: str
    rows: List[TimesheetRow]
    weekly_totals: List[WeekTotal]
    total_minutes: int
    timezone: str
    generated_at: datetime
    verification_code: str
    content_hash: str
    # False when approved entries in the period have changed since it was
    # issued, so the reader knows to ask for a fresh copy.
    matches_current_records: bool
