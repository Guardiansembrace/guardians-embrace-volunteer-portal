"""
Temporary access to log time for past dates.

Volunteers log their own time only while its week is still open. To fill in
an earlier stretch (for example, someone who should have been logging since
July), an admin either logs it for them or opens those dates to them for a
few days. The window closes by itself; an admin can also close it early.
"""

from datetime import date, datetime
from typing import Optional

from beanie import Indexed
from pydantic import BaseModel, Field, field_validator, model_validator

from app.core.time import utc_now
from app.models.base import BaseDocument

MAX_GRANT_DAYS_OPEN = 30
MAX_GRANT_RANGE_DAYS = 366
MAX_GRANT_NOTE = 500


class BackfillGrant(BaseDocument):
    user_id: Indexed(str)
    user_name: str
    user_email: str

    # The work dates the volunteer may log, inclusive (YYYY-MM-DD).
    from_date: str
    to_date: str
    # When the window closes, UTC.
    expires_at: datetime
    note: Optional[str] = None

    granted_by_id: str
    granted_by_name: str
    granted_at: datetime = Field(default_factory=utc_now)
    revoked_at: Optional[datetime] = None
    revoked_by_name: Optional[str] = None

    class Settings:
        name = "backfill_grants"
        indexes = [[("user_id", 1), ("expires_at", 1)]]

    def is_active(self, now: Optional[datetime] = None) -> bool:
        return self.revoked_at is None and self.expires_at > (now or utc_now())


class BackfillGrantCreate(BaseModel):
    user_id: str = Field(min_length=1)
    from_date: date
    to_date: date
    days_open: int = Field(default=7, ge=1, le=MAX_GRANT_DAYS_OPEN)
    note: Optional[str] = None

    @field_validator("note")
    @classmethod
    def _note(cls, value: Optional[str]) -> Optional[str]:
        text = (value or "").strip()
        if len(text) > MAX_GRANT_NOTE:
            raise ValueError(f"The note must be {MAX_GRANT_NOTE} characters or fewer.")
        return text or None

    @model_validator(mode="after")
    def _range(self):
        if self.to_date < self.from_date:
            raise ValueError("The last date must be on or after the first date.")
        if (self.to_date - self.from_date).days + 1 > MAX_GRANT_RANGE_DAYS:
            raise ValueError(f"Open at most {MAX_GRANT_RANGE_DAYS} days at a time.")
        return self


class BackfillGrantResponse(BaseModel):
    id: str
    user_id: str
    user_name: str
    user_email: str
    from_date: str
    to_date: str
    expires_at: datetime
    note: Optional[str] = None
    granted_by_name: str
    granted_at: datetime
    revoked_at: Optional[datetime] = None
    revoked_by_name: Optional[str] = None
    active: bool

    @classmethod
    def of(cls, grant: BackfillGrant) -> "BackfillGrantResponse":
        return cls(
            id=str(grant.id),
            user_id=grant.user_id,
            user_name=grant.user_name,
            user_email=grant.user_email,
            from_date=grant.from_date,
            to_date=grant.to_date,
            expires_at=grant.expires_at,
            note=grant.note,
            granted_by_name=grant.granted_by_name,
            granted_at=grant.granted_at,
            revoked_at=grant.revoked_at,
            revoked_by_name=grant.revoked_by_name,
            active=grant.is_active(),
        )


class LoggingWindow(BaseModel):
    """What the person asking may log for themselves, and whether they may log for others."""

    # The earliest date whose week is still open; anything from here to today.
    open_from: str
    grants: list[BackfillGrantResponse]
    can_log_for_others: bool
