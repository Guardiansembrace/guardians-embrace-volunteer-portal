"""
Who gets told what: join-request routing, concurrent delivery, inactive users,
and the per-user email preferences.
"""

import asyncio
import time
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from beanie import init_beanie
from fastapi.testclient import TestClient
from mongomock_motor import AsyncMongoMockClient

from app.api import project_join_requests as join_api
from app.core import notifications as notifications_core
from app.core import rate_limit as rate_limit_core
from app.core.security import get_current_user
from app.main import app, db
from app.models.notification import Notification, NotificationType
from app.models.project import Project
from app.models.project_join_request import ProjectJoinRequestType
from app.models.user import User, UserRole


@pytest.fixture
async def real_db():
    database = AsyncMongoMockClient().get_database("notification_routing_test")
    await init_beanie(database=database, document_models=[User, Project, Notification])
    yield database


async def _user(name, role=UserRole.VOLUNTEER, active=True) -> User:
    user = User(email=f"{name.lower()}@example.com", name=name, role=role, is_active=active)
    await user.insert()
    return user


async def _project(lead=None) -> Project:
    # Built in memory with the lead already resolved, as a fetched project would
    # be: mongomock cannot run the aggregation Beanie uses for fetch_links.
    return Project.model_construct(name="Outreach", description="Weekly outreach", lead=lead, members=[])


# ---------------------------------------------------------------------------
# Join-request routing
# ---------------------------------------------------------------------------

async def test_join_request_goes_only_to_the_active_lead(real_db):
    lead = await _user("Lead")
    await _user("Admin1", UserRole.ADMIN)
    await _user("Admin2", UserRole.ADMIN)
    requester = await _user("Requester")

    recipients = await join_api._join_request_recipients(await _project(lead), requester)

    assert [r.name for r in recipients] == ["Lead"]


async def test_join_request_falls_back_to_admins_without_a_lead(real_db):
    await _user("Admin1", UserRole.ADMIN)
    await _user("Admin2", UserRole.ADMIN)
    await _user("OldAdmin", UserRole.ADMIN, active=False)
    requester = await _user("Requester")

    recipients = await join_api._join_request_recipients(await _project(None), requester)

    assert sorted(r.name for r in recipients) == ["Admin1", "Admin2"]


async def test_join_request_falls_back_to_admins_when_the_lead_is_deactivated(real_db):
    lead = await _user("Lead", active=False)
    await _user("Admin1", UserRole.ADMIN)
    requester = await _user("Requester")

    recipients = await join_api._join_request_recipients(await _project(lead), requester)

    assert [r.name for r in recipients] == ["Admin1"]


@pytest.mark.parametrize("request_type", [ProjectJoinRequestType.LEAD, ProjectJoinRequestType.DELETE])
async def test_takeover_and_delete_requests_also_reach_admins(real_db, request_type):
    """These concern the lead personally, so the lead alone must not decide quietly."""
    lead = await _user("Lead")
    await _user("Admin1", UserRole.ADMIN)
    requester = await _user("Requester")

    recipients = await join_api._join_request_recipients(await _project(lead), requester, request_type)

    assert sorted(r.name for r in recipients) == ["Admin1", "Lead"]


async def test_a_lead_who_is_also_an_admin_is_told_once(real_db):
    lead = await _user("LeadAdmin", UserRole.ADMIN)
    requester = await _user("Requester")

    recipients = await join_api._join_request_recipients(
        await _project(lead), requester, ProjectJoinRequestType.DELETE
    )

    assert [r.name for r in recipients] == ["LeadAdmin"]


async def test_an_admin_requesting_is_never_told_about_their_own_request(real_db):
    admin = await _user("Admin1", UserRole.ADMIN)
    await _user("Admin2", UserRole.ADMIN)

    recipients = await join_api._join_request_recipients(await _project(None), admin)

    assert [r.name for r in recipients] == ["Admin2"]


# ---------------------------------------------------------------------------
# Delivery
# ---------------------------------------------------------------------------

async def test_fan_out_sends_concurrently_and_isolates_failures(caplog):
    delivered = []

    async def slow(name):
        await asyncio.sleep(0.2)
        delivered.append(name)

    async def broken():
        raise RuntimeError("SMTP down")

    started = time.monotonic()
    await notifications_core.fan_out([slow("a"), broken(), slow("b"), slow("c")], "test")
    elapsed = time.monotonic() - started

    assert sorted(delivered) == ["a", "b", "c"]
    assert elapsed < 0.5, "three 0.2s sends should overlap, not run one after another"
    assert "Failed to deliver a test notification" in caplog.text


async def test_smtp_runs_off_the_event_loop(monkeypatch):
    """A blocking SMTP call must not freeze other requests while it runs."""
    def blocking_send(*_args):
        time.sleep(0.3)
        return {"success": True}

    monkeypatch.setattr(notifications_core, "send_email", blocking_send)
    ticks = []

    async def ticker():
        for _ in range(5):
            ticks.append(time.monotonic())
            await asyncio.sleep(0.05)

    await asyncio.gather(notifications_core._send_email_inline("a@example.com", "s", "<p>h</p>"), ticker())

    assert len(ticks) == 5
    assert ticks[-1] - ticks[0] < 0.3, "the event loop kept running during the send"


async def test_no_in_app_notification_for_a_deactivated_user(real_db):
    gone = await _user("Gone", active=False)
    here = await _user("Here")

    skipped = await notifications_core.create_notification(
        user_id=str(gone.id), notif_type=NotificationType.ACCOUNT_STATUS_CHANGED,
        title="Your account has been deactivated", body="...",
    )
    created = await notifications_core.create_notification(
        user_id=str(here.id), notif_type=NotificationType.ROLE_CHANGED, title="Role", body="...",
    )

    assert skipped is None
    assert created is not None
    assert await Notification.find_all().count() == 1


async def test_deactivation_email_is_still_sent(real_db, monkeypatch):
    gone = await _user("Gone", active=False)
    monkeypatch.setattr(notifications_core, "is_email_configured", lambda: True)
    send = AsyncMock()
    monkeypatch.setattr(notifications_core, "_send_email_inline", send)

    await notifications_core.notify_account_status_changed(
        user_id=str(gone.id), user_name="Gone", user_email=gone.email, activated=False, notif_pref=True,
    )

    send.assert_awaited_once()
    assert await Notification.find_all().count() == 0


# ---------------------------------------------------------------------------
# Preferences API
# ---------------------------------------------------------------------------

@pytest.fixture
def api_client(monkeypatch):
    monkeypatch.setattr(db, "connect", AsyncMock())
    monkeypatch.setattr(db, "disconnect", AsyncMock())
    rate_limit_core.reset_rate_limit_state()
    with TestClient(app) as client:
        yield client
    app.dependency_overrides.clear()


def _pref_user(**prefs):
    return SimpleNamespace(id="u1", is_active=True, save=AsyncMock(), **prefs)


def test_get_preferences_returns_stored_values_not_defaults(api_client):
    user = _pref_user(notif_join_request_received=False, notif_contribution_reviewed=False)
    app.dependency_overrides[get_current_user] = lambda: user

    body = api_client.get("/api/v1/notifications/preferences").json()

    assert body["notif_join_request_received"] is False
    assert body["notif_contribution_reviewed"] is False
    # Fields the stored user predates default to on.
    assert body["notif_submission_reviewed"] is True
    assert body["notif_contribution_declared"] is True


def test_contribution_preferences_can_be_switched_off(api_client):
    user = _pref_user()
    app.dependency_overrides[get_current_user] = lambda: user

    response = api_client.patch(
        "/api/v1/notifications/preferences",
        json={"notif_contribution_declared": False, "notif_contribution_reviewed": False},
    )

    assert response.status_code == 200
    assert user.notif_contribution_declared is False
    assert user.notif_contribution_reviewed is False
    user.save.assert_awaited_once()
