"""
Contributions paid into a trust.

A trust holder tells the portal that money is on its way — a donation or a wire
transfer — and an administrator confirms it once the deposit actually lands.
Only confirmation moves money: declaring a contribution never changes a balance
on its own, because the portal must reflect funds received, not funds promised.

Each contribution is split two ways, as Maxwell described: the part that stays
in the person's trust, and the part given to the General Fund.

Amounts are integer cents throughout, matching the ledger.
"""

from datetime import datetime
from decimal import Decimal
from enum import Enum
from typing import Optional

from beanie import PydanticObjectId
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

from app.core.time import utc_now
from app.models.base import BaseDocument

MAX_CONTRIBUTION = Decimal("100000000.00")

# Maxwell's convention: on anything over $1,000, suggest $100 to the General Fund.
# It is a prompt, never a rule — the giver decides, and may give nothing or more.
GENERAL_FUND_SUGGESTION_THRESHOLD_CENTS = 100_000
GENERAL_FUND_SUGGESTED_CENTS = 10_000


def suggested_general_fund_cents(total_cents: int) -> int:
    """The General Fund amount to pre-fill for a contribution of this size."""
    return GENERAL_FUND_SUGGESTED_CENTS if total_cents > GENERAL_FUND_SUGGESTION_THRESHOLD_CENTS else 0


class ContributionStatus(str, Enum):
    """Where a declared contribution has got to."""

    PENDING = "pending"
    CONFIRMED = "confirmed"
    DECLINED = "declined"
    CANCELLED = "cancelled"
    # Confirmed, then undone because its ledger entry was voided — the deposit
    # turned out not to exist. Neither portion counts toward any total.
    REVERSED = "reversed"


class Contribution(BaseDocument):
    """Money a trust holder says they have paid in, awaiting confirmation."""

    user_id: PydanticObjectId
    user_email: EmailStr
    user_name: str

    total_cents: int
    # The portion given away to the General Fund rather than kept in the trust.
    general_fund_cents: int = 0

    source: Optional[str] = None
    reference: Optional[str] = None
    note: Optional[str] = None
    contributed_on: Optional[datetime] = None

    status: ContributionStatus = ContributionStatus.PENDING
    declared_at: datetime = Field(default_factory=utc_now)
    reviewed_at: Optional[datetime] = None
    reviewed_by_id: Optional[PydanticObjectId] = None
    reviewed_by_name: Optional[str] = None
    review_note: Optional[str] = None

    # Set when confirmation posted the trust portion to the ledger, so a repeat
    # confirmation cannot credit the same money twice.
    trust_transaction_id: Optional[PydanticObjectId] = None

    reversed_at: Optional[datetime] = None
    reversed_by_name: Optional[str] = None

    @property
    def trust_cents(self) -> int:
        """The part that lands in the person's own trust."""
        return self.total_cents - self.general_fund_cents

    class Settings:
        name = "contributions"
        use_state_management = True
        indexes = [
            [("user_id", 1), ("declared_at", -1)],
            [("status", 1), ("declared_at", -1)],
        ]


# ---------------------------------------------------------------------------
# Request schemas
# ---------------------------------------------------------------------------

def _to_cents(value: Decimal) -> int:
    return int((value * 100).to_integral_value())


class ContributionCreate(BaseModel):
    """Declare a contribution that has been paid, or is being paid, into a trust."""

    total_amount: Decimal
    general_fund_amount: Decimal = Decimal("0")
    source: Optional[str] = Field(default=None, max_length=200)
    reference: Optional[str] = Field(default=None, max_length=200)
    note: Optional[str] = Field(default=None, max_length=1000)
    contributed_on: Optional[datetime] = None

    @field_validator("source", "reference", "note", mode="before")
    @classmethod
    def strip_text(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return str(value).strip() or None

    @field_validator("total_amount")
    @classmethod
    def validate_total(cls, value: Decimal) -> Decimal:
        if value <= 0:
            raise ValueError("Contribution amount must be greater than zero.")
        if value > MAX_CONTRIBUTION:
            raise ValueError(f"Contribution may not exceed {MAX_CONTRIBUTION:,.2f}.")
        if value.as_tuple().exponent < -2:
            raise ValueError("Contribution may have at most 2 decimal places.")
        return value

    @field_validator("general_fund_amount")
    @classmethod
    def validate_general_fund(cls, value: Decimal) -> Decimal:
        if value < 0:
            raise ValueError("General Fund amount may not be negative.")
        if value.as_tuple().exponent < -2:
            raise ValueError("General Fund amount may have at most 2 decimal places.")
        return value

    @model_validator(mode="after")
    def general_fund_within_total(self) -> "ContributionCreate":
        if self.general_fund_amount > self.total_amount:
            raise ValueError("The General Fund portion cannot be more than the total contribution.")
        return self

    @property
    def total_cents(self) -> int:
        return _to_cents(self.total_amount)

    @property
    def general_fund_cents(self) -> int:
        return _to_cents(self.general_fund_amount)


class ContributionReview(BaseModel):
    """Confirm that the deposit arrived, or decline the declaration."""

    status: ContributionStatus
    review_note: Optional[str] = Field(default=None, max_length=1000)

    @field_validator("review_note", mode="before")
    @classmethod
    def strip_note(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return str(value).strip() or None

    @field_validator("status")
    @classmethod
    def only_a_decision(cls, value: ContributionStatus) -> ContributionStatus:
        if value not in (ContributionStatus.CONFIRMED, ContributionStatus.DECLINED):
            raise ValueError("A review must either confirm or decline the contribution.")
        return value


# ---------------------------------------------------------------------------
# Response schemas
# ---------------------------------------------------------------------------

class ContributionResponse(BaseModel):
    id: str
    user_id: str
    user_email: EmailStr
    user_name: str

    total_cents: int
    general_fund_cents: int
    trust_cents: int
    total_amount: float
    general_fund_amount: float
    trust_amount: float

    source: Optional[str] = None
    reference: Optional[str] = None
    note: Optional[str] = None
    contributed_on: Optional[datetime] = None

    status: ContributionStatus
    declared_at: datetime
    reviewed_at: Optional[datetime] = None
    reviewed_by_name: Optional[str] = None
    review_note: Optional[str] = None
    reversed_at: Optional[datetime] = None
    reversed_by_name: Optional[str] = None

    model_config = ConfigDict(from_attributes=True)

    @classmethod
    def of(cls, c: Contribution) -> "ContributionResponse":
        return cls(
            id=str(c.id),
            user_id=str(c.user_id),
            user_email=c.user_email,
            user_name=c.user_name,
            total_cents=c.total_cents,
            general_fund_cents=c.general_fund_cents,
            trust_cents=c.trust_cents,
            total_amount=c.total_cents / 100,
            general_fund_amount=c.general_fund_cents / 100,
            trust_amount=c.trust_cents / 100,
            source=c.source,
            reference=c.reference,
            note=c.note,
            contributed_on=c.contributed_on,
            status=c.status,
            declared_at=c.declared_at,
            reviewed_at=c.reviewed_at,
            reviewed_by_name=c.reviewed_by_name,
            review_note=c.review_note,
            reversed_at=getattr(c, "reversed_at", None),
            reversed_by_name=getattr(c, "reversed_by_name", None),
        )
