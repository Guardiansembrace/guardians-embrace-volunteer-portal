"""
MongoDB database connection and initialization using Motor and Beanie.
"""

import logging
from enum import Enum
from typing import Optional

logger = logging.getLogger(__name__)

from beanie import init_beanie
from motor.motor_asyncio import AsyncIOMotorClient, AsyncIOMotorDatabase

from app.core.config import get_settings


class Database:
    """MongoDB database manager using Motor async driver and Beanie ODM."""
    
    client: Optional[AsyncIOMotorClient] = None
    database: Optional[AsyncIOMotorDatabase] = None
    
    async def connect(self):
        """Initialize the MongoDB connection and Beanie ODM."""
        settings = get_settings()
        
        if settings.use_mock_db:
            from mongomock_motor import AsyncMongoMockClient
            self.client = AsyncMongoMockClient()
            self.database = self.client.get_database(settings.mongodb_database)
            logger.info("Using mongomock_motor in-memory mock database")
        else:
            # Create Motor client
            self.client = AsyncIOMotorClient(settings.mongodb_uri)
            self.database = self.client[settings.mongodb_database]
            logger.info("Connected to MongoDB: %s", settings.mongodb_database)
        
        # Import models here to avoid circular imports
        from app.models.user import User
        from app.models.submission import Submission
        from app.models.comment import Comment
        from app.models.project import Project
        from app.models.project_file import ProjectFile
        from app.models.project_work_item import ProjectWorkItem
        from app.models.project_join_request import ProjectJoinRequest
        from app.models.drawdown_request import DrawdownRequest
        from app.models.trust_account import TrustAccount, TrustTransaction
        from app.models.contribution import Contribution
        from app.models.payroll_period import PayrollPeriod
        from app.models.rate_change_request import RateChangeRequest
        from app.models.time_entry import TimeEntry
        from app.models.backfill_grant import BackfillGrant
        from app.models.timesheet import Timesheet
        from app.models.admin_access import AdminAccessGrant
        from app.models.audit_log import AuditLog
        from app.models.allowed_email import AllowedEmail
        from app.models.settings import AdminSettings
        from app.models.notification import Notification

        # Initialize Beanie with all document models
        await init_beanie(
            database=self.database,
            document_models=[
                Notification,
                User,
                Submission,
                Comment,
                Project,
                ProjectFile,
                ProjectWorkItem,
                ProjectJoinRequest,
                DrawdownRequest,
                TrustAccount,
                TrustTransaction,
                Contribution,
                PayrollPeriod,
                RateChangeRequest,
                TimeEntry,
                BackfillGrant,
                Timesheet,
                AdminAccessGrant,
                AuditLog,
                AllowedEmail,
                AdminSettings,
            ]
        )
        await ensure_integrity_indexes()

    async def disconnect(self):
        """Close the MongoDB connection."""
        if self.client:
            self.client.close()
            logger.info("Disconnected from MongoDB")
    
    def get_collection(self, name: str):
        """Get a MongoDB collection by name."""
        if self.database is None:
            raise RuntimeError("Database not connected. Call connect() first.")
        return self.database[name]


# Global database instance
db = Database()


def get_database() -> AsyncIOMotorDatabase:
    """Get the current database instance."""
    if db.database is None:
        raise RuntimeError("Database not connected")
    return db.database


def _integrity_indexes():
    """
    Unique indexes that hold the money rules even when two requests race.

    Application checks ("does this user already have a trust?") read and then
    write, so two simultaneous requests can both pass them. These indexes make
    the database refuse the second write instead.
    """
    from app.models.drawdown_request import DrawdownRequest, DrawdownStatus
    from app.models.rate_change_request import RateChangeRequest, RateChangeStatus
    from app.models.timesheet import Timesheet
    from app.models.trust_account import TrustAccount, TrustTransaction

    return [
        (Timesheet, [("verification_code", 1)], "unique_timesheet_code", {}),
        (TrustAccount, [("user_id", 1)], "one_trust_per_user", {}),
        (
            TrustTransaction,
            [("drawdown_request_id", 1)],
            "one_posting_per_drawdown",
            {"partialFilterExpression": {"drawdown_request_id": {"$type": "objectId"}}},
        ),
        (
            DrawdownRequest,
            [("user_id", 1)],
            "one_pending_drawdown_per_user",
            {"partialFilterExpression": {"status": DrawdownStatus.PENDING.value}},
        ),
        (
            TrustTransaction,
            [("account_id", 1), ("return_period", 1)],
            "one_return_per_account_month",
            {"partialFilterExpression": {"return_period": {"$type": "string"}}},
        ),
        (
            RateChangeRequest,
            [("user_id", 1)],
            "one_pending_rate_change_per_user",
            {"partialFilterExpression": {"status": RateChangeStatus.PENDING.value}},
        ),
    ]


async def ensure_integrity_indexes() -> None:
    """
    Create the integrity indexes, replacing any older non-unique index on the
    same key. A failure is logged rather than raised: existing duplicate data
    must not stop the portal from starting, and the application-level checks
    still apply while it is cleaned up.
    """
    for model, keys, name, options in _integrity_indexes():
        try:
            collection = model.get_motor_collection()
        except Exception:
            # The model is not initialised in this context (e.g. a test that
            # registers only some documents) — nothing to index.
            logger.debug("Skipping integrity index %s: %s is not initialised", name, model.__name__)
            continue
        try:
            existing = await collection.index_information()
            for index_name, spec in existing.items():
                if index_name != name and list(spec["key"]) == keys and not spec.get("unique"):
                    await collection.drop_index(index_name)
            if name not in existing:
                await collection.create_index(keys, name=name, unique=True, **options)
        except Exception:
            logger.error(
                "Could not create integrity index %s on %s — check for duplicate records",
                name, collection.name, exc_info=True,
            )


async def transition_status(model, document_id, expected_status, updates: dict) -> bool:
    """
    Move a document out of `expected_status` atomically.

    Reading a record, checking its status and saving it lets two people act on
    the same request at once and both succeed — two approvals, or a cancel
    racing an approval. A single conditional update succeeds for exactly one of
    them; the caller treats False as "someone else got there first".
    """
    values = {
        key: value.value if isinstance(value, Enum) else value
        for key, value in updates.items()
    }
    result = await model.get_motor_collection().update_one(
        {"_id": document_id, "status": expected_status.value},
        {"$set": values},
    )
    return result.modified_count == 1
