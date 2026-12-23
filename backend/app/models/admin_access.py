from datetime import datetime
from enum import Enum
from typing import List, Optional

from beanie import Indexed

from app.models.base import BaseDocument
from pydantic import BaseModel, ConfigDict, EmailStr, Field

from app.core.time import utc_now


class AdminAccessScope(str, Enum):
    VIEW_USERS = "view_users"
    EDIT_USERS = "edit_users"
    MANAGE_USER_STATUS = "manage_user_status"
    MANAGE_USER_ROLES = "manage_user_roles"
    # Legacy umbrella scope kept only so older grants stored in MongoDB still deserialize.
    MANAGE_USERS = "manage_users"
    REVIEW_SUBMISSIONS = "review_submissions"
    SEND_REMINDERS = "send_reminders"
    MANAGE_INVITES = "manage_invites"
    MANAGE_PROJECTS = "manage_projects"
    MANAGE_CRM = "manage_crm"
    # Trust drawdown review is financially sensitive and deliberately separate
    # from project management — it also gates revealing decrypted bank details.
    REVIEW_DRAWDOWNS = "review_drawdowns"
    # Entering starting balances and donor additions by hand.
    MANAGE_TRUST_ACCOUNTS = "manage_trust_accounts"
    # Lets an executive approve their own drawdown. Never silent: doing so
    # requires a written justification and stamps the request as self-approved.
    APPROVE_OWN_DRAWDOWN = "approve_own_drawdown"
    MANAGE_SETTINGS = "manage_settings"
    VIEW_AUDIT_LOGS = "view_audit_logs"
    VIEW_ADMIN_ACCESS = "view_admin_access"
    MANAGE_ADMIN_ACCESS = "manage_admin_access"


class AdminAccessGrant(BaseDocument):
    user_id: Indexed(str)
    user_email: EmailStr
    user_name: str
    granted_by_user_id: str
    granted_by_email: EmailStr
    granted_by_name: str
    scopes: List[AdminAccessScope] = Field(default_factory=list)
    note: Optional[str] = None
    expires_at: Optional[datetime] = None
    is_active: bool = True
    created_at: datetime = Field(default_factory=utc_now)
    updated_at: datetime = Field(default_factory=utc_now)
    revoked_at: Optional[datetime] = None
    revoked_by_user_id: Optional[str] = None
    revoked_by_email: Optional[EmailStr] = None

    class Settings:
        name = "admin_access_grants"
        indexes = [
            [("user_id", 1), ("is_active", 1)],
            [("is_active", 1), ("updated_at", -1)],
        ]


class AdminAccessGrantCreate(BaseModel):
    user_id: str
    scopes: List[AdminAccessScope] = Field(min_length=1)
    note: Optional[str] = None
    expires_at: Optional[datetime] = None


class AdminAccessGrantResponse(BaseModel):
    id: str
    user_id: str
    user_email: EmailStr
    user_name: str
    granted_by_user_id: str
    granted_by_email: EmailStr
    granted_by_name: str
    scopes: List[AdminAccessScope]
    note: Optional[str] = None
    expires_at: Optional[datetime] = None
    is_active: bool
    created_at: datetime
    updated_at: datetime
    revoked_at: Optional[datetime] = None
    revoked_by_user_id: Optional[str] = None
    revoked_by_email: Optional[EmailStr] = None

    model_config = ConfigDict(from_attributes=True)
