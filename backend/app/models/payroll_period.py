"""
Payroll periods.

A schedule everyone can see: what dates a pay period covers, when the payroll is
run, when the deposit is issued — and, most importantly, the date by which a
drawdown must be requested for the money to be in the account in time.

That request-by date is never stored. It is derived as the Friday before the due
date, per Maxwell's rule, so it can never drift out of step with the due date it
depends on.
"""

from datetime import date, datetime, timedelta
from enum import Enum
from typing import List, Optional

from beanie import PydanticObjectId
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.core.time import utc_now
from app.models.base import BaseDocument

FRIDAY = 4  # date.weekday(): Monday is 0


def friday_before(due: date) -> date:
    """
    The Friday strictly before a due date.

    Funds must be in the account before payroll runs, and Maxwell's cut-off is
    the Friday preceding the due date. When the due date is itself a Friday the
    answer is the *previous* Friday — a request landing the same morning is too
    late to be useful.
    """
    days_back = (due.weekday() - FRIDAY) % 7
    if days_back == 0:
        days_back = 7
    return due - timedelta(days=days_back)


class PayrollPeriodType(str, Enum):
    REGULAR = "regular"
    SPECIAL = "special"


class PayrollPeriodStatus(str, Enum):
    OPEN = "open"
    CLOSED = "closed"


class PayrollPeriod(BaseDocument):
    """One run of payroll, and the window for requesting against it."""

    period_type: PayrollPeriodType = PayrollPeriodType.REGULAR
    due_date: date
    check_date: date
    pay_period_start: date
    pay_period_end: date
    status: PayrollPeriodStatus = PayrollPeriodStatus.OPEN
    note: Optional[str] = None

    created_at: datetime = Field(default_factory=utc_now)
    created_by_id: Optional[PydanticObjectId] = None
    created_by_name: Optional[str] = None

    @property
    def request_by(self) -> date:
        """Derived, never stored — see friday_before."""
        return friday_before(self.due_date)

    class Settings:
        name = "payroll_periods"
        use_state_management = True
        indexes = [
            [("due_date", 1)],
            [("status", 1), ("due_date", 1)],
        ]


# ---------------------------------------------------------------------------
# Request schemas
# ---------------------------------------------------------------------------

class PayrollPeriodCreate(BaseModel):
    period_type: PayrollPeriodType = PayrollPeriodType.REGULAR
    due_date: date
    check_date: date
    pay_period_start: date
    pay_period_end: date
    note: Optional[str] = Field(default=None, max_length=500)

    @field_validator("note", mode="before")
    @classmethod
    def strip_note(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return str(value).strip() or None

    @model_validator(mode="after")
    def dates_make_sense(self) -> "PayrollPeriodCreate":
        if self.pay_period_end < self.pay_period_start:
            raise ValueError("The pay period cannot end before it starts.")
        return self


class PayrollPeriodUpdate(BaseModel):
    due_date: Optional[date] = None
    check_date: Optional[date] = None
    pay_period_start: Optional[date] = None
    pay_period_end: Optional[date] = None
    status: Optional[PayrollPeriodStatus] = None
    note: Optional[str] = Field(default=None, max_length=500)


class PayrollScheduleGenerate(BaseModel):
    """
    Build a run of monthly periods in one go.

    Mirrors how the schedule is actually kept: a year of regular monthly rows,
    each covering a calendar month, rather than entered one at a time.
    """

    start_year: int = Field(ge=2000, le=2100)
    start_month: int = Field(ge=1, le=12)
    months: int = Field(default=12, ge=1, le=36)
    # Day of the month payroll is due; clamped to the month's length.
    due_day: int = Field(default=28, ge=1, le=31)
    # How many days after the due date the deposit is issued.
    check_offset_days: int = Field(default=1, ge=0, le=31)


# ---------------------------------------------------------------------------
# Response schemas
# ---------------------------------------------------------------------------

class PayrollPeriodResponse(BaseModel):
    id: str
    period_type: PayrollPeriodType
    due_date: date
    check_date: date
    pay_period_start: date
    pay_period_end: date
    # The date by which a drawdown must be requested — the Friday before the
    # due date. Derived on read so it always matches the due date.
    request_by: date
    status: PayrollPeriodStatus
    note: Optional[str] = None
    # True when today is on or before the request-by date, i.e. there is still
    # time to ask for funds against this period.
    is_upcoming: bool = False
    days_until_request_by: Optional[int] = None

    model_config = ConfigDict(from_attributes=True)

    @classmethod
    def of(cls, p: PayrollPeriod, today: Optional[date] = None) -> "PayrollPeriodResponse":
        today = today or utc_now().date()
        request_by = p.request_by
        return cls(
            id=str(p.id),
            period_type=p.period_type,
            due_date=p.due_date,
            check_date=p.check_date,
            pay_period_start=p.pay_period_start,
            pay_period_end=p.pay_period_end,
            request_by=request_by,
            status=p.status,
            note=p.note,
            is_upcoming=p.status == PayrollPeriodStatus.OPEN and request_by >= today,
            days_until_request_by=(request_by - today).days,
        )


class NextPayrollDeadline(BaseModel):
    """The one period a person actually needs to act on, if any."""

    period: Optional[PayrollPeriodResponse] = None
    has_upcoming: bool = False


def build_monthly_schedule(spec: PayrollScheduleGenerate) -> List[PayrollPeriodCreate]:
    """
    Generate consecutive monthly periods, each covering one calendar month.

    The due day is clamped to the length of the month so February never produces
    an invalid date, and the check date follows the due date by a fixed offset.
    """
    import calendar

    periods: List[PayrollPeriodCreate] = []
    year, month = spec.start_year, spec.start_month

    for _ in range(spec.months):
        last_day = calendar.monthrange(year, month)[1]
        period_start = date(year, month, 1)
        period_end = date(year, month, last_day)
        due = date(year, month, min(spec.due_day, last_day))
        periods.append(
            PayrollPeriodCreate(
                period_type=PayrollPeriodType.REGULAR,
                due_date=due,
                check_date=due + timedelta(days=spec.check_offset_days),
                pay_period_start=period_start,
                pay_period_end=period_end,
            )
        )
        month += 1
        if month > 12:
            month = 1
            year += 1

    return periods
