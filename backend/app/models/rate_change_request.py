"""
Requests to change the agreed support on a trust.

A trust holder can ask for a different monthly rate, a different number of
expected weekly hours, or both. Nothing changes until someone who manages
trusts approves it; approving applies exactly the figures that were asked for
to the trust. The figures in force when the request was made are kept on the
request, so the history shows what changed from what.

Rates are not money movements — approving never touches the ledger.
"""

from datetime import datetime
from decimal import Decimal
from enum import Enum
from typing import Optional

from beanie import PydanticObjectId
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

from app.core.time import utc_now
from app.models.base import BaseDocument
from app.models.trust_account import MAX_TRANSACTION_AMOUNT, TrustRates


class RateChangeStatus(str, Enum):
    PENDING = "pending"
    APPROVED = "approved"
    DECLINED = "declined"
    # Withdrawn by the requester before anyone decided it.
    CANCELLED = "cancelled"


class RateChangeRequest(BaseDocument):
    user_id: PydanticObjectId
    user_email: EmailStr
    user_name: str
    account_id: PydanticObjectId

    # What was in force when the request was made.
    current_monthly_rate_cents: Optional[int] = None
    current_weekly_hours: Optional[float] = None

    # What is being asked for. A None here means "leave this one as it is".
    requested_monthly_rate_cents: Optional[int] = None
    requested_weekly_hours: Optional[float] = None
    reason: str

    status: RateChangeStatus = RateChangeStatus.PENDING
    requested_at: datetime = Field(default_factory=utc_now)
    reviewed_at: Optional[datetime] = None
    reviewed_by_id: Optional[PydanticObjectId] = None
    reviewed_by_name: Optional[str] = None
    review_note: Optional[str] = None

    class Settings:
        name = "rate_change_requests"
        use_state_management = True
        # One pending request per person is enforced by a unique partial index
        # in ensure_integrity_indexes, so it is not declared here.
        indexes = [
            [("user_id", 1), ("requested_at", -1)],
            [("status", 1), ("requested_at", -1)],
        ]


def _to_cents(value: Decimal) -> int:
    return int((value * 100).to_integral_value())


class RateChangeRequestCreate(BaseModel):
    requested_monthly_rate: Optional[Decimal] = None
    requested_weekly_hours: Optional[float] = Field(default=None, ge=0, le=168)
    reason: str = Field(min_length=1, max_length=2000)

    @field_validator("reason", mode="before")
    @classmethod
    def strip_reason(cls, value: str) -> str:
        return str(value or "").strip()

    @field_validator("requested_monthly_rate")
    @classmethod
    def validate_rate(cls, value: Optional[Decimal]) -> Optional[Decimal]:
        if value is None:
            return None
        if value <= 0:
            raise ValueError("The monthly rate must be greater than zero.")
        if value > MAX_TRANSACTION_AMOUNT:
            raise ValueError(f"The monthly rate may not exceed {MAX_TRANSACTION_AMOUNT:,.2f}.")
        if value.as_tuple().exponent < -2:
            raise ValueError("The monthly rate may have at most 2 decimal places.")
        return value

    @model_validator(mode="after")
    def asks_for_something(self) -> "RateChangeRequestCreate":
        if self.requested_monthly_rate is None and self.requested_weekly_hours is None:
            raise ValueError("Ask for a new monthly rate, new weekly hours, or both.")
        return self

    @property
    def requested_monthly_rate_cents(self) -> Optional[int]:
        return None if self.requested_monthly_rate is None else _to_cents(self.requested_monthly_rate)


class RateChangeReview(BaseModel):
    status: RateChangeStatus
    review_note: Optional[str] = Field(default=None, max_length=2000)

    @field_validator("review_note", mode="before")
    @classmethod
    def strip_note(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return str(value).strip() or None

    @field_validator("status")
    @classmethod
    def only_a_decision(cls, value: RateChangeStatus) -> RateChangeStatus:
        if value not in (RateChangeStatus.APPROVED, RateChangeStatus.DECLINED):
            raise ValueError("A review must either approve or decline the request.")
        return value


class RateChangeRequestResponse(BaseModel):
    id: str
    user_id: str
    user_email: EmailStr
    user_name: str
    # Monthly, weekly and daily — before and after — so the reader sees the
    # change in the terms Maxwell's team actually quote.
    current: TrustRates
    requested: TrustRates
    requested_monthly_rate_cents: Optional[int] = None
    requested_weekly_hours: Optional[float] = None
    reason: str
    status: RateChangeStatus
    requested_at: datetime
    reviewed_at: Optional[datetime] = None
    reviewed_by_name: Optional[str] = None
    review_note: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)

    @classmethod
    def of(cls, r: RateChangeRequest) -> "RateChangeRequestResponse":
        # The "after" view keeps whichever figure was not being changed.
        after_rate = (
            r.requested_monthly_rate_cents
            if r.requested_monthly_rate_cents is not None
            else r.current_monthly_rate_cents
        )
        after_hours = (
            r.requested_weekly_hours if r.requested_weekly_hours is not None else r.current_weekly_hours
        )
        return cls(
            id=str(r.id),
            user_id=str(r.user_id),
            user_email=r.user_email,
            user_name=r.user_name,
            current=TrustRates.build(r.current_monthly_rate_cents, r.current_weekly_hours),
            requested=TrustRates.build(after_rate, after_hours),
            requested_monthly_rate_cents=r.requested_monthly_rate_cents,
            requested_weekly_hours=r.requested_weekly_hours,
            reason=r.reason,
            status=r.status,
            requested_at=r.requested_at,
            reviewed_at=r.reviewed_at,
            reviewed_by_name=r.reviewed_by_name,
            review_note=r.review_note,
        )
