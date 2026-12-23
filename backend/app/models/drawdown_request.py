"""
Trust drawdown requests.

A volunteer with a trust submits a request to draw funds, stating how God was
put first in the request, whether the funds are for salary or a purchase, and
the destination bank details. Admins review and approve or decline.

Banking fields are never stored in plaintext: the full routing and account
numbers are Fernet-encrypted (see app/core/crypto.py) and only the last four
digits are kept in the clear for display. Notification emails carry a link into
the portal, never the numbers themselves.

A salary request names a monthly figure, but approving one releases a single
payment and posts a single deduction — it does not create a recurring transfer.
A purchase request names its cost, which is deducted the same way. Either way a
request can never ask for more than the trust has available.

Currency is stored as integer cents. Money is never held as a float here — these
amounts are summed into trust balances, where float drift compounds.
"""

from datetime import datetime
from decimal import Decimal
from enum import Enum
from typing import List, Optional

from beanie import PydanticObjectId
from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator, model_validator

from app.core.time import utc_now
from app.models.base import BaseDocument

MAX_SALARY_AMOUNT = Decimal("1000000.00")
MAX_PURCHASE_AMOUNT = MAX_SALARY_AMOUNT


def _validate_money(value: Optional[Decimal], label: str, maximum: Decimal) -> Optional[Decimal]:
    if value is None:
        return None
    if value <= 0:
        raise ValueError(f"{label} must be greater than zero.")
    if value > maximum:
        raise ValueError(f"{label} may not exceed {maximum:,.2f}.")
    if value.as_tuple().exponent < -2:
        raise ValueError(f"{label} may have at most 2 decimal places.")
    return value


def requested_amount_cents(drawdown) -> int:
    """
    What approving this request takes out of the trust, in cents.

    Purchase requests made before purchases carried a cost have no amount and
    return 0 — they are approved without a ledger deduction, as they always were.
    """
    return (
        getattr(drawdown, "salary_amount_cents", None)
        or getattr(drawdown, "purchase_amount_cents", None)
        or 0
    )


class DrawdownStatus(str, Enum):
    """Review state of a drawdown request."""

    PENDING = "pending"
    APPROVED = "approved"
    DECLINED = "declined"
    # Withdrawn by the requester before anyone reviewed it.
    CANCELLED = "cancelled"


class FundingCategory(str, Enum):
    """What the requested funds are for."""

    SALARY = "salary"
    PURCHASE = "purchase"


def _digits_only(value: str) -> str:
    """Strip spaces and dashes people paste in from bank statements."""
    return "".join(ch for ch in str(value) if ch.isdigit())


def is_valid_aba_routing(routing_number: str) -> bool:
    """
    Validate a 9-digit ABA routing transit number via its check digit.

    3(d1+d4+d7) + 7(d2+d5+d8) + (d3+d6+d9) must be divisible by 10. This catches
    the overwhelming majority of transcription typos before funds are misrouted.
    """
    if len(routing_number) != 9 or not routing_number.isdigit():
        return False
    digits = [int(ch) for ch in routing_number]
    checksum = (
        3 * (digits[0] + digits[3] + digits[6])
        + 7 * (digits[1] + digits[4] + digits[7])
        + (digits[2] + digits[5] + digits[8])
    )
    return checksum % 10 == 0


class SecondOpinionVerdict(str, Enum):
    SUPPORT = "support"
    CONCERNS = "concerns"


SECOND_OPINION_LABELS = {
    SecondOpinionVerdict.SUPPORT: "Supports the request",
    SecondOpinionVerdict.CONCERNS: "Has concerns",
}

# How long an invitation link stays usable, and how many can be out at once.
SECOND_OPINION_TTL_DAYS = 14
MAX_SECOND_OPINIONS = 5


class SecondOpinion(BaseModel):
    """
    Someone asked to weigh in on a request — inside or outside the organisation.

    Only a SHA-256 hash of the invitation token is stored, so a database read
    cannot be turned into a working link. A second opinion is advice recorded
    on the request; it never approves or declines anything by itself.
    """

    id: str
    reviewer_name: str
    reviewer_email: EmailStr
    token_hash: str
    message: Optional[str] = None
    invited_by_id: Optional[PydanticObjectId] = None
    invited_by_name: Optional[str] = None
    invited_at: datetime = Field(default_factory=utc_now)
    expires_at: datetime
    revoked_at: Optional[datetime] = None
    verdict: Optional[SecondOpinionVerdict] = None
    comment: Optional[str] = None
    responded_at: Optional[datetime] = None


class DrawdownRequest(BaseDocument):
    """A trust drawdown request awaiting or having completed review."""

    user_id: PydanticObjectId
    user_email: EmailStr
    user_name: str

    # 1. Spiritual alignment
    spiritual_alignment: str

    # 2. Funding category, with 3a / 3b conditional detail
    funding_category: FundingCategory
    salary_amount_cents: Optional[int] = None
    purchase_details: Optional[str] = None
    purchase_amount_cents: Optional[int] = None

    # 4 / 5. Destination bank details — encrypted at rest, masked for display
    routing_number_encrypted: str
    routing_number_last4: str
    account_number_encrypted: str
    account_number_last4: str

    status: DrawdownStatus = DrawdownStatus.PENDING
    requested_at: datetime = Field(default_factory=utc_now)
    reviewed_at: Optional[datetime] = None
    reviewed_by_id: Optional[PydanticObjectId] = None
    reviewed_by_name: Optional[str] = None
    review_note: Optional[str] = None
    # True when the reviewer was also the requester. Kept on the record itself
    # so the fact stays visible long after the audit log scrolls away.
    self_approved: bool = False
    second_opinions: List[SecondOpinion] = Field(default_factory=list)

    class Settings:
        name = "drawdown_requests"
        use_state_management = True
        indexes = [
            [("user_id", 1), ("requested_at", -1)],
            [("status", 1), ("requested_at", -1)],
        ]


class DrawdownRequestCreate(BaseModel):
    """Payload for submitting a drawdown request."""

    spiritual_alignment: str = Field(min_length=1, max_length=5000)
    funding_category: FundingCategory
    salary_amount: Optional[Decimal] = None
    purchase_details: Optional[str] = Field(default=None, max_length=2000)
    purchase_amount: Optional[Decimal] = None
    routing_number: str
    account_number: str

    @field_validator("spiritual_alignment", "purchase_details", mode="before")
    @classmethod
    def strip_text(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        stripped = str(value).strip()
        return stripped or None

    @field_validator("routing_number", "account_number", mode="before")
    @classmethod
    def normalize_bank_digits(cls, value: str) -> str:
        return _digits_only(value)

    @field_validator("routing_number")
    @classmethod
    def validate_routing(cls, value: str) -> str:
        if len(value) != 9:
            raise ValueError("Routing number must be exactly 9 digits.")
        if not is_valid_aba_routing(value):
            raise ValueError("Routing number failed its check digit — please re-check the number.")
        return value

    @field_validator("account_number")
    @classmethod
    def validate_account(cls, value: str) -> str:
        # US account numbers run 4–17 digits; anything outside that is a typo.
        if not 4 <= len(value) <= 17:
            raise ValueError("Account number must be between 4 and 17 digits.")
        return value

    @field_validator("salary_amount")
    @classmethod
    def validate_salary_amount(cls, value: Optional[Decimal]) -> Optional[Decimal]:
        return _validate_money(value, "Monthly salary figure", MAX_SALARY_AMOUNT)

    @field_validator("purchase_amount")
    @classmethod
    def validate_purchase_amount(cls, value: Optional[Decimal]) -> Optional[Decimal]:
        return _validate_money(value, "Purchase amount", MAX_PURCHASE_AMOUNT)

    @model_validator(mode="after")
    def enforce_conditional_fields(self) -> "DrawdownRequestCreate":
        """Field 3a is required for salary, 3b for purchase — and each excludes the other."""
        if self.funding_category == FundingCategory.SALARY:
            if self.salary_amount is None:
                raise ValueError("Monthly salary figure is required for a salary request.")
            if self.purchase_details is not None or self.purchase_amount is not None:
                raise ValueError("Purchase details must be empty for a salary request.")
        else:
            if self.salary_amount is not None:
                raise ValueError("Salary amount must be empty for a purchase request.")
            if not self.purchase_details:
                raise ValueError("Purchase details are required for a purchase request.")
            if self.purchase_amount is None:
                raise ValueError("The purchase amount is required for a purchase request.")
        return self

    @property
    def salary_amount_cents(self) -> Optional[int]:
        if self.salary_amount is None:
            return None
        return int((self.salary_amount * 100).to_integral_value())

    @property
    def purchase_amount_cents(self) -> Optional[int]:
        if self.purchase_amount is None:
            return None
        return int((self.purchase_amount * 100).to_integral_value())

    @property
    def amount_cents(self) -> int:
        return self.salary_amount_cents or self.purchase_amount_cents or 0


class DrawdownRequestReview(BaseModel):
    """Payload for approving or declining a drawdown request."""

    status: DrawdownStatus
    review_note: Optional[str] = Field(default=None, max_length=2000)

    @field_validator("review_note", mode="before")
    @classmethod
    def strip_note(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        stripped = str(value).strip()
        return stripped or None

    @field_validator("status")
    @classmethod
    def reject_non_decision_status(cls, value: DrawdownStatus) -> DrawdownStatus:
        # Cancelling is the requester's action, not a reviewer decision.
        if value in (DrawdownStatus.PENDING, DrawdownStatus.CANCELLED):
            raise ValueError("Review status must be approved or declined.")
        return value


class DrawdownRequestResponse(BaseModel):
    """
    API response for a drawdown request.

    Bank details are masked. Full numbers are only ever returned by the separate
    audited reveal endpoint, never by list or detail reads.
    """

    id: str
    user_id: str
    user_email: EmailStr
    user_name: str
    spiritual_alignment: str
    funding_category: FundingCategory
    salary_amount_cents: Optional[int] = None
    salary_amount: Optional[float] = None
    purchase_details: Optional[str] = None
    purchase_amount_cents: Optional[int] = None
    purchase_amount: Optional[float] = None
    # What approval deducts from the trust, whichever category it is.
    amount_cents: int = 0
    routing_number_last4: str
    account_number_last4: str
    status: DrawdownStatus
    requested_at: datetime
    reviewed_at: Optional[datetime] = None
    reviewed_by_id: Optional[str] = None
    reviewed_by_name: Optional[str] = None
    review_note: Optional[str] = None
    self_approved: bool = False
    second_opinions: List["SecondOpinionResponse"] = Field(default_factory=list)

    model_config = ConfigDict(from_attributes=True)


class SecondOpinionCreate(BaseModel):
    reviewer_name: str = Field(min_length=1, max_length=120)
    reviewer_email: EmailStr
    message: Optional[str] = Field(default=None, max_length=1000)

    @field_validator("reviewer_name", "message", mode="before")
    @classmethod
    def strip_text(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return str(value).strip() or None


class SecondOpinionSubmit(BaseModel):
    verdict: SecondOpinionVerdict
    comment: Optional[str] = Field(default=None, max_length=2000)

    @field_validator("comment", mode="before")
    @classmethod
    def strip_comment(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return str(value).strip() or None


class SecondOpinionResponse(BaseModel):
    """A second opinion as the portal shows it. The token hash never leaves the server."""

    id: str
    reviewer_name: str
    reviewer_email: EmailStr
    message: Optional[str] = None
    invited_by_name: Optional[str] = None
    invited_at: datetime
    expires_at: datetime
    # "awaiting", "responded", "expired" or "revoked".
    state: str
    verdict: Optional[SecondOpinionVerdict] = None
    verdict_label: Optional[str] = None
    comment: Optional[str] = None
    responded_at: Optional[datetime] = None

    @classmethod
    def of(cls, opinion: SecondOpinion, now: datetime) -> "SecondOpinionResponse":
        if opinion.responded_at is not None:
            state = "responded"
        elif opinion.revoked_at is not None:
            state = "revoked"
        elif opinion.expires_at <= now:
            state = "expired"
        else:
            state = "awaiting"
        return cls(
            id=opinion.id,
            reviewer_name=opinion.reviewer_name,
            reviewer_email=opinion.reviewer_email,
            message=opinion.message,
            invited_by_name=opinion.invited_by_name,
            invited_at=opinion.invited_at,
            expires_at=opinion.expires_at,
            state=state,
            verdict=opinion.verdict,
            verdict_label=SECOND_OPINION_LABELS.get(opinion.verdict) if opinion.verdict else None,
            comment=opinion.comment,
            responded_at=opinion.responded_at,
        )


class SecondOpinionInviteResult(BaseModel):
    """
    What the inviter gets back. `review_url` is returned only when email is not
    configured, so the inviter can pass the link on themselves; otherwise the
    link exists solely in the reviewer's inbox.
    """

    opinion: SecondOpinionResponse
    email_sent: bool
    review_url: Optional[str] = None


class SecondOpinionPublicView(BaseModel):
    """
    What the person with the link sees. Deliberately narrow: the request itself
    and who asked, but no bank details and no trust balance.
    """

    reviewer_name: str
    invited_by_name: Optional[str] = None
    message: Optional[str] = None
    requester_name: str
    funding_category: FundingCategory
    amount_cents: int
    purchase_details: Optional[str] = None
    spiritual_alignment: str
    requested_at: datetime
    request_status: DrawdownStatus
    expires_at: datetime
    # "awaiting", "responded", "expired" or "revoked".
    state: str
    verdict: Optional[SecondOpinionVerdict] = None
    comment: Optional[str] = None
    responded_at: Optional[datetime] = None


DrawdownRequestResponse.model_rebuild()


class DrawdownBankDetailsResponse(BaseModel):
    """Decrypted bank details — admin-only, audit-logged on every read."""

    id: str
    routing_number: str
    account_number: str
