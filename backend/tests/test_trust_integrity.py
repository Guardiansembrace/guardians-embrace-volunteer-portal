"""
Integrity tests for the trust money flows, run against a real (in-memory) Mongo.

The route tests elsewhere mock the database, which cannot show that two
simultaneous approvals deduct once or that the unique indexes actually refuse a
duplicate. These tests initialise Beanie on mongomock so they can.
"""

import asyncio
from types import SimpleNamespace

import pytest
from beanie import PydanticObjectId, init_beanie
from mongomock_motor import AsyncMongoMockClient
from pymongo.errors import DuplicateKeyError

from app.api.trust_accounts import _sync_linked_contribution
from app.core.database import ensure_integrity_indexes, transition_status
from app.core.time import utc_now
from app.core.trust import (
    available_to_draw_cents,
    post_drawdown_to_ledger,
    summarize_account,
    summarize_organisation,
)
from app.models.contribution import Contribution, ContributionStatus
from app.models.drawdown_request import DrawdownRequest, DrawdownStatus, FundingCategory
from app.models.settings import AdminSettings
from app.models.trust_account import TrustAccount, TrustTransaction, TrustTransactionType

ADMIN = SimpleNamespace(id=PydanticObjectId(), name="Trust Admin")


@pytest.fixture
async def real_db():
    database = AsyncMongoMockClient().get_database("trust_integrity_test")
    await init_beanie(
        database=database,
        document_models=[DrawdownRequest, TrustAccount, TrustTransaction, Contribution, AdminSettings],
    )
    await ensure_integrity_indexes()
    yield database


async def _open_trust(user_id, opening_cents=500_000, is_active=True) -> TrustAccount:
    account = TrustAccount(
        user_id=user_id, user_email="holder@example.com", user_name="Trust Holder", is_active=is_active
    )
    await account.create()
    await TrustTransaction(
        account_id=account.id,
        user_id=user_id,
        type=TrustTransactionType.OPENING_BALANCE,
        amount_cents=opening_cents,
    ).create()
    return account


async def _drawdown(user_id, status=DrawdownStatus.PENDING, salary_cents=None, purchase_cents=None):
    drawdown = DrawdownRequest(
        user_id=user_id,
        user_email="holder@example.com",
        user_name="Trust Holder",
        spiritual_alignment="Prayed about it.",
        funding_category=FundingCategory.PURCHASE if purchase_cents else FundingCategory.SALARY,
        salary_amount_cents=salary_cents,
        purchase_details="Laptop" if purchase_cents else None,
        purchase_amount_cents=purchase_cents,
        routing_number_encrypted="x",
        routing_number_last4="0021",
        account_number_encrypted="x",
        account_number_last4="6789",
        status=status,
    )
    await drawdown.create()
    return drawdown


async def _drawdown_entries(drawdown_id):
    return await TrustTransaction.find(TrustTransaction.drawdown_request_id == drawdown_id).to_list()


# ---------------------------------------------------------------------------
# Unique indexes
# ---------------------------------------------------------------------------

async def test_a_person_can_only_ever_have_one_trust(real_db):
    user_id = PydanticObjectId()
    await _open_trust(user_id)

    with pytest.raises(DuplicateKeyError):
        await TrustAccount(user_id=user_id, user_email="holder@example.com", user_name="Again").create()


async def test_only_one_pending_drawdown_per_person_but_history_is_unlimited(real_db):
    user_id = PydanticObjectId()
    await _drawdown(user_id, status=DrawdownStatus.APPROVED, salary_cents=1_000)
    await _drawdown(user_id, status=DrawdownStatus.DECLINED, salary_cents=1_000)
    await _drawdown(user_id, salary_cents=1_000)

    with pytest.raises(DuplicateKeyError):
        await _drawdown(user_id, salary_cents=2_000)

    # A different person is unaffected.
    await _drawdown(PydanticObjectId(), salary_cents=2_000)


async def test_integrity_indexes_replace_an_older_non_unique_index(real_db):
    collection = TrustAccount.get_motor_collection()
    await collection.drop_index("one_trust_per_user")
    await collection.create_index([("user_id", 1)], name="user_id_1")

    await ensure_integrity_indexes()
    await ensure_integrity_indexes()  # idempotent across cold starts

    indexes = await collection.index_information()
    assert "user_id_1" not in indexes
    assert indexes["one_trust_per_user"]["unique"] is True


async def test_existing_duplicates_are_logged_rather_than_blocking_startup(real_db, caplog):
    collection = TrustAccount.get_motor_collection()
    await collection.drop_index("one_trust_per_user")
    user_id = PydanticObjectId()
    await collection.insert_many([{"user_id": user_id}, {"user_id": user_id}])

    await ensure_integrity_indexes()

    assert "one_trust_per_user" not in await collection.index_information()
    assert "Could not create integrity index one_trust_per_user" in caplog.text


# ---------------------------------------------------------------------------
# Atomic status changes
# ---------------------------------------------------------------------------

async def test_only_one_of_two_competing_decisions_wins(real_db):
    drawdown = await _drawdown(PydanticObjectId(), salary_cents=1_000)

    results = await asyncio.gather(
        transition_status(DrawdownRequest, drawdown.id, DrawdownStatus.PENDING, {"status": DrawdownStatus.APPROVED}),
        transition_status(DrawdownRequest, drawdown.id, DrawdownStatus.PENDING, {"status": DrawdownStatus.CANCELLED}),
    )

    assert sorted(results) == [False, True]
    stored = await DrawdownRequest.get(drawdown.id)
    assert stored.status in (DrawdownStatus.APPROVED, DrawdownStatus.CANCELLED)


async def test_a_decided_request_cannot_be_decided_again(real_db):
    drawdown = await _drawdown(PydanticObjectId(), status=DrawdownStatus.DECLINED, salary_cents=1_000)

    assert not await transition_status(
        DrawdownRequest, drawdown.id, DrawdownStatus.PENDING, {"status": DrawdownStatus.APPROVED}
    )
    assert (await DrawdownRequest.get(drawdown.id)).status == DrawdownStatus.DECLINED


# ---------------------------------------------------------------------------
# Ledger posting
# ---------------------------------------------------------------------------

async def test_repeated_ledger_posts_deduct_exactly_once(real_db):
    user_id = PydanticObjectId()
    await _open_trust(user_id)
    drawdown = await _drawdown(user_id, status=DrawdownStatus.APPROVED, salary_cents=250_000)

    await asyncio.gather(*(post_drawdown_to_ledger(drawdown, ADMIN.id, ADMIN.name) for _ in range(3)))

    entries = await _drawdown_entries(drawdown.id)
    assert len(entries) == 1
    assert entries[0].amount_cents == -250_000


async def test_a_post_that_loses_the_race_is_refused_by_the_index(real_db, monkeypatch):
    """
    mongomock never yields mid-call, so a real race is simulated: the "already
    posted?" check misses, as it would for the slower of two concurrent calls,
    and the unique index must be what stops the second deduction.
    """
    user_id = PydanticObjectId()
    await _open_trust(user_id)
    drawdown = await _drawdown(user_id, status=DrawdownStatus.APPROVED, salary_cents=250_000)
    first = await post_drawdown_to_ledger(drawdown, ADMIN.id, ADMIN.name)

    real_find_one = TrustTransaction.find_one
    calls = {"n": 0}

    def find_one_missing_the_first_time(*args, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            async def nothing():
                return None
            return nothing()
        return real_find_one(*args, **kwargs)

    monkeypatch.setattr(TrustTransaction, "find_one", find_one_missing_the_first_time)

    second = await post_drawdown_to_ledger(drawdown, ADMIN.id, ADMIN.name)

    assert second.id == first.id
    assert len(await _drawdown_entries(drawdown.id)) == 1


async def test_an_approved_purchase_comes_out_of_the_trust(real_db):
    user_id = PydanticObjectId()
    account = await _open_trust(user_id, opening_cents=100_000)
    drawdown = await _drawdown(user_id, purchase_cents=89_900)

    summary = await summarize_account(account)
    assert summary.pending_drawdown_cents == 89_900
    assert available_to_draw_cents(summary) == 10_100

    await post_drawdown_to_ledger(drawdown, ADMIN.id, ADMIN.name)

    assert (await summarize_account(account)).remaining_cents == 10_100


async def test_a_legacy_purchase_without_an_amount_posts_nothing(real_db):
    user_id = PydanticObjectId()
    await _open_trust(user_id)
    drawdown = await _drawdown(user_id, status=DrawdownStatus.APPROVED)

    assert await post_drawdown_to_ledger(drawdown, ADMIN.id, ADMIN.name) is None
    assert await _drawdown_entries(drawdown.id) == []


def test_available_to_draw_reserves_other_pending_requests():
    summary = SimpleNamespace(remaining_cents=500_000, pending_drawdown_cents=200_000)

    assert available_to_draw_cents(summary) == 300_000
    # When deciding the pending request itself, its own amount is not held back.
    assert available_to_draw_cents(summary, own_pending_cents=200_000) == 500_000


# ---------------------------------------------------------------------------
# Contributions stay in step with the ledger
# ---------------------------------------------------------------------------

async def _confirmed_contribution(account, total_cents=150_000, general_fund_cents=10_000):
    entry = TrustTransaction(
        account_id=account.id,
        user_id=account.user_id,
        type=TrustTransactionType.ADDITION,
        amount_cents=total_cents - general_fund_cents,
    )
    await entry.create()
    contribution = Contribution(
        user_id=account.user_id,
        user_email="holder@example.com",
        user_name="Trust Holder",
        total_cents=total_cents,
        general_fund_cents=general_fund_cents,
        status=ContributionStatus.CONFIRMED,
        reviewed_at=utc_now(),
        trust_transaction_id=entry.id,
    )
    await contribution.create()
    return contribution, entry


async def test_voiding_a_contributions_entry_reverses_the_contribution(real_db):
    account = await _open_trust(PydanticObjectId(), opening_cents=0)
    contribution, entry = await _confirmed_contribution(account)
    assert (await summarize_organisation()).general_fund_cents == 10_000

    entry.voided_at = utc_now()
    await entry.save()
    await _sync_linked_contribution(entry, ADMIN, voided=True)

    stored = await Contribution.get(contribution.id)
    assert stored.status == ContributionStatus.REVERSED
    assert stored.reversed_by_name == "Trust Admin"
    # Money that never arrived no longer counts toward the General Fund either.
    assert (await summarize_organisation()).general_fund_cents == 0
    assert (await summarize_account(account)).lifetime_inflow_cents == 0


async def test_correcting_a_contributions_entry_corrects_the_contribution(real_db):
    account = await _open_trust(PydanticObjectId(), opening_cents=0)
    contribution, entry = await _confirmed_contribution(account)

    entry.amount_cents = 90_000
    await entry.save()
    await _sync_linked_contribution(entry, ADMIN, voided=False)

    stored = await Contribution.get(contribution.id)
    assert stored.status == ContributionStatus.CONFIRMED
    assert stored.total_cents == 100_000
    assert stored.trust_cents == 90_000
    assert stored.general_fund_cents == 10_000


async def test_entries_not_created_by_a_contribution_are_left_alone(real_db):
    account = await _open_trust(PydanticObjectId(), opening_cents=0)
    contribution, _ = await _confirmed_contribution(account)
    manual = TrustTransaction(
        account_id=account.id,
        user_id=account.user_id,
        type=TrustTransactionType.ADDITION,
        amount_cents=5_000,
    )
    await manual.create()

    await _sync_linked_contribution(manual, ADMIN, voided=True)

    assert (await Contribution.get(contribution.id)).status == ContributionStatus.CONFIRMED
