"""
Tests for investment returns, rate change requests and second opinions.

Run against an in-memory Mongo (mongomock) so the real queries, atomic
conditional updates and unique indexes are exercised rather than mocked.
Route functions are called directly; their rate-limit dependencies are not
under test here.
"""

from datetime import datetime, timedelta
from decimal import Decimal

import pytest
from beanie import PydanticObjectId, init_beanie
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient
from pydantic import ValidationError

from app.api import drawdown_requests as drawdown_api
from app.api import rate_change_requests as rate_api
from app.api import trust_accounts as trust_api
from app.core import notifications as notifications_core
from app.core.database import ensure_integrity_indexes
from app.core.time import utc_now
from app.core.trust import (
    apply_monthly_return,
    compute_performance,
    month_end,
    project_account,
    summarize_account,
)
from app.models.admin_access import AdminAccessGrant
from app.models.contribution import Contribution
from app.models.drawdown_request import (
    DrawdownRequest,
    DrawdownStatus,
    FundingCategory,
    SecondOpinionCreate,
    SecondOpinionSubmit,
    SecondOpinionVerdict,
)
from app.models.notification import Notification
from app.models.rate_change_request import (
    RateChangeRequest,
    RateChangeRequestCreate,
    RateChangeReview,
    RateChangeStatus,
)
from app.models.settings import AdminSettings
from app.models.trust_account import (
    MonthlyReturnApply,
    TrustAccount,
    TrustTransaction,
    TrustTransactionCreate,
    TrustTransactionType,
)
from app.models.user import User, UserRole


@pytest.fixture
async def real_db(monkeypatch):
    database = AsyncMongoMockClient().get_database("trust_features_test")
    await init_beanie(
        database=database,
        document_models=[
            DrawdownRequest, TrustAccount, TrustTransaction, Contribution, AdminSettings,
            RateChangeRequest, User, AdminAccessGrant, Notification,
        ],
    )
    await ensure_integrity_indexes()

    async def _no_audit(**_kwargs):
        return None

    # The audit log writes through its own collection; it is not under test.
    for module in (drawdown_api, rate_api, trust_api):
        monkeypatch.setattr(module, "write_audit_log", _no_audit)
    # Email is never configured in tests, so invitations fall back to a link.
    monkeypatch.setattr(notifications_core, "is_email_configured", lambda: False)
    yield database


async def _user(name="Holder", role=UserRole.VOLUNTEER) -> User:
    user = User(
        email=f"{name.lower().replace(' ', '.')}@example.com",
        google_id=f"g-{name}-{PydanticObjectId()}",
        name=name,
        role=role,
    )
    await user.create()
    return user


async def _trust(user: User, opening_cents=1_000_000, created_at=None, **fields) -> TrustAccount:
    created_at = created_at or datetime(2026, 1, 5)
    account = TrustAccount(
        user_id=user.id, user_email=user.email, user_name=user.name, created_at=created_at, **fields
    )
    await account.create()
    await TrustTransaction(
        account_id=account.id,
        user_id=user.id,
        type=TrustTransactionType.OPENING_BALANCE,
        amount_cents=opening_cents,
        occurred_at=created_at,
    ).create()
    return account


# ---------------------------------------------------------------------------
# Investment returns
# ---------------------------------------------------------------------------

def test_investment_return_entries_may_be_negative_but_additions_may_not():
    TrustTransactionCreate(type=TrustTransactionType.INVESTMENT_RETURN, amount=Decimal("-12.50"))
    with pytest.raises(ValidationError):
        TrustTransactionCreate(type=TrustTransactionType.ADDITION, amount=Decimal("-12.50"))


@pytest.mark.parametrize("period", ["2026-13", "2026-1", "26-01", "2026/01"])
def test_monthly_return_period_must_be_yyyy_mm(period):
    with pytest.raises(ValidationError):
        MonthlyReturnApply(period=period, return_percent=Decimal("1"))


@pytest.mark.parametrize("percent", ["0", "75", "-51"])
def test_monthly_return_percent_is_bounded(percent):
    with pytest.raises(ValidationError):
        MonthlyReturnApply(period="2026-01", return_percent=Decimal(percent))


def test_month_end_is_the_last_instant_of_the_month():
    assert month_end("2026-02") == datetime(2026, 3, 1) - timedelta(microseconds=1)
    assert month_end("2026-12") == datetime(2027, 1, 1) - timedelta(microseconds=1)


async def test_returns_grow_the_balance_but_not_lifetime_paid_in(real_db):
    holder = await _user()
    account = await _trust(holder, opening_cents=1_000_000)
    await apply_monthly_return("2026-01", Decimal("1"), None, "Admin", now=datetime(2026, 3, 1))

    summary = await summarize_account(account)
    assert summary.total_returns_cents == 10_000
    assert summary.remaining_cents == 1_010_000
    assert summary.lifetime_inflow_cents == 1_000_000


async def test_monthly_return_compounds_on_each_trusts_own_month_end_balance(real_db):
    a = await _trust(await _user("Alice"), opening_cents=1_000_000)
    b = await _trust(await _user("Bob"), opening_cents=200_000)
    now = datetime(2026, 6, 1)

    first = await apply_monthly_return("2026-01", Decimal("1"), None, "Admin", now=now)
    second = await apply_monthly_return("2026-02", Decimal("1"), None, "Admin", now=now)

    assert first.applied_count == 2 and first.total_cents == 10_000 + 2_000
    # February earns on January's return too.
    assert second.total_cents == 10_100 + 2_020
    assert (await summarize_account(a)).remaining_cents == 1_020_100
    assert (await summarize_account(b)).remaining_cents == 204_020


async def test_a_month_cannot_be_applied_twice_until_its_entry_is_voided(real_db, monkeypatch):
    admin = await _user("Admin", role=UserRole.ADMIN)
    holder = await _user()
    account = await _trust(holder)
    now = datetime(2026, 3, 1)

    await apply_monthly_return("2026-01", Decimal("2"), None, "Admin", now=now)
    again = await apply_monthly_return("2026-01", Decimal("2"), None, "Admin", now=now)
    assert again.applied_count == 0
    assert [s.reason for s in again.skipped] == ["Already applied"]

    entry = await TrustTransaction.find_one(TrustTransaction.return_period == "2026-01")
    await trust_api.void_trust_transaction(str(holder.id), str(entry.id), request=None, current_user=admin)
    voided = await TrustTransaction.get(entry.id)
    assert voided.return_period is None and voided.voided_at is not None

    corrected = await apply_monthly_return("2026-01", Decimal("1.5"), None, "Admin", now=now)
    assert corrected.applied_count == 1
    assert (await summarize_account(account)).total_returns_cents == 15_000


async def test_monthly_return_refuses_an_unfinished_month(real_db):
    await _trust(await _user())
    with pytest.raises(ValueError, match="not finished"):
        await apply_monthly_return("2026-03", Decimal("1"), None, "Admin", now=datetime(2026, 3, 15))


async def test_monthly_return_skips_trusts_opened_later_and_closed_trusts(real_db):
    await _trust(await _user("Late"), created_at=datetime(2026, 2, 10))
    await _trust(await _user("Closed"), is_active=False)
    result = await apply_monthly_return("2026-01", Decimal("1"), None, "Admin", now=datetime(2026, 3, 1))

    assert result.applied_count == 0
    assert [(s.user_name, s.reason) for s in result.skipped] == [("Late", "Opened after that month")]


async def test_performance_reports_time_weighted_return_and_monthly_history(real_db):
    holder = await _user()
    account = await _trust(holder, opening_cents=1_000_000)
    now = datetime(2026, 4, 2)
    await apply_monthly_return("2026-01", Decimal("1"), None, "Admin", now=now)
    # A large deposit in February must not be mistaken for growth.
    await TrustTransaction(
        account_id=account.id, user_id=holder.id, type=TrustTransactionType.ADDITION,
        amount_cents=5_000_000, occurred_at=datetime(2026, 2, 3),
    ).create()
    await apply_monthly_return("2026-02", Decimal("2"), None, "Admin", now=now)

    transactions = await TrustTransaction.find(TrustTransaction.account_id == account.id).to_list()
    perf = compute_performance(transactions, inception=account.created_at, now=now)

    assert perf.months_with_returns == 2
    assert perf.average_monthly_return_percent == pytest.approx(1.5)
    assert perf.return_since_inception_percent == pytest.approx((1.01 * 1.02 - 1) * 100)
    assert [p.month for p in perf.history] == ["2026-01", "2026-02", "2026-03", "2026-04"]
    assert perf.history[0].balance_cents == 1_010_000
    assert perf.history[1].returns_cents == round(6_010_000 * 0.02)


async def test_performance_without_returns_reports_no_percentage_rather_than_zero(real_db):
    account = await _trust(await _user())
    transactions = await TrustTransaction.find(TrustTransaction.account_id == account.id).to_list()
    perf = compute_performance(transactions, inception=account.created_at, now=datetime(2026, 2, 1))

    assert perf.total_returns_cents == 0
    assert perf.return_since_inception_percent is None
    assert perf.average_monthly_return_percent is None


async def test_projection_uses_the_actual_average_monthly_return_once_recorded(real_db):
    account = await _trust(await _user())
    await AdminSettings(settings_id="global", assumed_annual_return_percent=6.0).create()

    assumed = await project_account(account, years=5)
    assert assumed.rate_source == "assumed"
    assert assumed.assumed_annual_return_percent == 6.0

    await apply_monthly_return("2026-01", Decimal("1"), None, "Admin", now=utc_now())
    actual = await project_account(account, years=5)
    assert actual.rate_source == "actual"
    assert actual.average_monthly_return_percent == pytest.approx(1.0)
    assert actual.assumed_annual_return_percent == pytest.approx((1.01 ** 12 - 1) * 100, rel=1e-4)


async def test_projection_without_returns_or_assumption_draws_nothing(real_db):
    account = await _trust(await _user())
    projection = await project_account(account, years=5)
    assert projection.has_assumption is False
    assert projection.rate_source == "none"
    assert projection.points == []


# ---------------------------------------------------------------------------
# Rate change requests
# ---------------------------------------------------------------------------

def test_rate_change_must_ask_for_something():
    with pytest.raises(ValidationError, match="new monthly rate"):
        RateChangeRequestCreate(reason="Because")
    with pytest.raises(ValidationError):
        RateChangeRequestCreate(requested_monthly_rate=Decimal("0"), reason="Because")


async def test_approving_a_rate_change_updates_only_the_requested_figures(real_db):
    admin = await _user("Admin", role=UserRole.ADMIN)
    holder = await _user()
    account = await _trust(holder, monthly_rate_cents=300_000, expected_weekly_hours=20)

    created = await rate_api.create_rate_change_request(
        RateChangeRequestCreate(requested_monthly_rate=Decimal("4000"), reason="Taking on more"),
        request=None,
        current_user=holder,
    )
    assert created.current.monthly_cents == 300_000
    assert created.requested.monthly_cents == 400_000
    # Hours were not asked about, so "after" keeps the current figure.
    assert created.requested.expected_weekly_hours == 20

    # The trust is untouched until someone decides.
    assert (await TrustAccount.get(account.id)).monthly_rate_cents == 300_000

    await rate_api.review_rate_change_request(
        created.id, RateChangeReview(status=RateChangeStatus.APPROVED), request=None, current_user=admin
    )
    updated = await TrustAccount.get(account.id)
    assert updated.monthly_rate_cents == 400_000
    assert updated.expected_weekly_hours == 20

    notes = await Notification.find(Notification.user_id == str(holder.id)).to_list()
    assert any(n.type == "rate_change_reviewed" for n in notes)
    admin_notes = await Notification.find(Notification.user_id == str(admin.id)).to_list()
    assert any(n.type == "rate_change_requested" for n in admin_notes)


async def test_declining_a_rate_change_leaves_the_trust_alone(real_db):
    admin = await _user("Admin", role=UserRole.ADMIN)
    holder = await _user()
    account = await _trust(holder, monthly_rate_cents=300_000)
    created = await rate_api.create_rate_change_request(
        RateChangeRequestCreate(requested_weekly_hours=35, reason="More hours"),
        request=None, current_user=holder,
    )
    await rate_api.review_rate_change_request(
        created.id, RateChangeReview(status=RateChangeStatus.DECLINED, review_note="Not this quarter"),
        request=None, current_user=admin,
    )
    assert (await TrustAccount.get(account.id)).expected_weekly_hours is None


async def test_only_one_pending_rate_change_and_no_op_requests_are_refused(real_db):
    holder = await _user()
    await _trust(holder, monthly_rate_cents=300_000)

    with pytest.raises(HTTPException) as no_op:
        await rate_api.create_rate_change_request(
            RateChangeRequestCreate(requested_monthly_rate=Decimal("3000"), reason="Same"),
            request=None, current_user=holder,
        )
    assert no_op.value.status_code == 400

    await rate_api.create_rate_change_request(
        RateChangeRequestCreate(requested_monthly_rate=Decimal("3500"), reason="First"),
        request=None, current_user=holder,
    )
    with pytest.raises(HTTPException) as dup:
        await rate_api.create_rate_change_request(
            RateChangeRequestCreate(requested_monthly_rate=Decimal("3600"), reason="Second"),
            request=None, current_user=holder,
        )
    assert dup.value.status_code == 400


async def test_a_volunteer_cannot_review_and_a_requester_can_cancel(real_db):
    holder = await _user()
    other = await _user("Other")
    await _trust(holder)
    created = await rate_api.create_rate_change_request(
        RateChangeRequestCreate(requested_weekly_hours=10, reason="Fewer hours"),
        request=None, current_user=holder,
    )
    with pytest.raises(HTTPException) as forbidden:
        await rate_api.review_rate_change_request(
            created.id, RateChangeReview(status=RateChangeStatus.APPROVED), request=None, current_user=other
        )
    assert forbidden.value.status_code == 403

    with pytest.raises(HTTPException):
        await rate_api.cancel_rate_change_request(created.id, request=None, current_user=other)
    cancelled = await rate_api.cancel_rate_change_request(created.id, request=None, current_user=holder)
    assert cancelled.status == RateChangeStatus.CANCELLED


# ---------------------------------------------------------------------------
# Second opinions
# ---------------------------------------------------------------------------

async def _pending_drawdown(user: User) -> DrawdownRequest:
    drawdown = DrawdownRequest(
        user_id=user.id,
        user_email=user.email,
        user_name=user.name,
        spiritual_alignment="Prayed and sought counsel.",
        funding_category=FundingCategory.PURCHASE,
        purchase_details="Laptop",
        purchase_amount_cents=90_000,
        routing_number_encrypted="x",
        routing_number_last4="0021",
        account_number_encrypted="x",
        account_number_last4="6789",
        status=DrawdownStatus.PENDING,
    )
    await drawdown.create()
    return drawdown


def _token_from(result) -> str:
    assert result.review_url, "with email off, the link must be handed back to the inviter"
    return result.review_url.rsplit("/", 1)[-1]


async def test_requester_can_invite_an_outsider_who_answers_once_through_the_link(real_db):
    holder = await _user("Maxwell")
    drawdown = await _pending_drawdown(holder)

    invite = await drawdown_api.invite_second_opinion(
        str(drawdown.id),
        SecondOpinionCreate(reviewer_name="Pastor Jo", reviewer_email="jo@outside.org", message="Thoughts?"),
        request=None,
        current_user=holder,
    )
    assert invite.email_sent is False
    assert invite.opinion.state == "awaiting"
    token = _token_from(invite)

    # The token itself is never stored, only its hash.
    stored = await DrawdownRequest.get(drawdown.id)
    assert token not in stored.second_opinions[0].token_hash

    view = await drawdown_api.view_second_opinion(token)
    assert view.requester_name == "Maxwell"
    assert view.amount_cents == 90_000
    assert "routing" not in view.model_dump_json().lower()

    answered = await drawdown_api.submit_second_opinion(
        token, SecondOpinionSubmit(verdict=SecondOpinionVerdict.SUPPORT, comment="Sound request."), request=None
    )
    assert answered.state == "responded"

    with pytest.raises(HTTPException) as again:
        await drawdown_api.submit_second_opinion(
            token, SecondOpinionSubmit(verdict=SecondOpinionVerdict.CONCERNS), request=None
        )
    assert again.value.status_code == 409

    serialized = drawdown_api._serialize(await DrawdownRequest.get(drawdown.id))
    assert serialized.second_opinions[0].verdict_label == "Supports the request"
    notes = await Notification.find(Notification.user_id == str(holder.id)).to_list()
    assert any(n.type == "second_opinion_responded" for n in notes)


async def test_a_bad_token_and_a_revoked_invitation_are_refused(real_db):
    holder = await _user()
    drawdown = await _pending_drawdown(holder)

    with pytest.raises(HTTPException) as bad:
        await drawdown_api.view_second_opinion("x" * 43)
    assert bad.value.status_code == 404

    invite = await drawdown_api.invite_second_opinion(
        str(drawdown.id), SecondOpinionCreate(reviewer_name="Sam", reviewer_email="sam@example.org"),
        request=None, current_user=holder,
    )
    await drawdown_api.revoke_second_opinion(str(drawdown.id), invite.opinion.id, request=None, current_user=holder)
    with pytest.raises(HTTPException) as revoked:
        await drawdown_api.submit_second_opinion(
            _token_from(invite), SecondOpinionSubmit(verdict=SecondOpinionVerdict.SUPPORT), request=None
        )
    assert revoked.value.status_code == 410


async def test_expired_invitations_and_decided_requests_cannot_be_answered(real_db):
    holder = await _user()
    drawdown = await _pending_drawdown(holder)
    invite = await drawdown_api.invite_second_opinion(
        str(drawdown.id), SecondOpinionCreate(reviewer_name="Sam", reviewer_email="sam@example.org"),
        request=None, current_user=holder,
    )
    token = _token_from(invite)

    await DrawdownRequest.get_motor_collection().update_one(
        {"_id": drawdown.id}, {"$set": {"status": DrawdownStatus.APPROVED.value}}
    )
    with pytest.raises(HTTPException) as decided:
        await drawdown_api.submit_second_opinion(
            token, SecondOpinionSubmit(verdict=SecondOpinionVerdict.SUPPORT), request=None
        )
    assert decided.value.status_code == 409

    await DrawdownRequest.get_motor_collection().update_one(
        {"_id": drawdown.id},
        {"$set": {"status": DrawdownStatus.PENDING.value, "second_opinions.0.expires_at": utc_now() - timedelta(days=1)}},
    )
    with pytest.raises(HTTPException) as expired:
        await drawdown_api.submit_second_opinion(
            token, SecondOpinionSubmit(verdict=SecondOpinionVerdict.SUPPORT), request=None
        )
    assert expired.value.status_code == 410


async def test_only_the_requester_or_a_reviewer_can_invite_and_not_the_requester_themselves(real_db):
    holder = await _user()
    stranger = await _user("Stranger")
    drawdown = await _pending_drawdown(holder)

    with pytest.raises(HTTPException) as forbidden:
        await drawdown_api.invite_second_opinion(
            str(drawdown.id), SecondOpinionCreate(reviewer_name="X", reviewer_email="x@example.org"),
            request=None, current_user=stranger,
        )
    assert forbidden.value.status_code == 403

    with pytest.raises(HTTPException) as self_invite:
        await drawdown_api.invite_second_opinion(
            str(drawdown.id), SecondOpinionCreate(reviewer_name="Me", reviewer_email=holder.email),
            request=None, current_user=holder,
        )
    assert self_invite.value.status_code == 400

    admin = await _user("Admin", role=UserRole.ADMIN)
    result = await drawdown_api.invite_second_opinion(
        str(drawdown.id), SecondOpinionCreate(reviewer_name="Board", reviewer_email="board@example.org"),
        request=None, current_user=admin,
    )
    assert result.opinion.invited_by_name == "Admin"
