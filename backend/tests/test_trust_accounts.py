"""Tests for trust accounts — ledger arithmetic, validation, and scope wiring."""

from datetime import datetime
from decimal import Decimal
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.core.admin_access import ADMIN_SCOPE_ORDER, normalize_admin_scopes
from app.core.trust import summarize_transactions
from app.models.admin_access import AdminAccessScope
from app.models.trust_account import (
    TrustAccountCreate,
    TrustTransactionCreate,
    TrustTransactionType,
)


def tx(type_: TrustTransactionType, cents: int):
    return SimpleNamespace(type=type_, amount_cents=cents, occurred_at=datetime(2026, 7, 1))


# ---------------------------------------------------------------------------
# Ledger arithmetic
# ---------------------------------------------------------------------------

def test_empty_ledger_is_all_zero():
    s = summarize_transactions([])
    assert s.remaining_cents == 0
    assert s.lifetime_inflow_cents == 0


def test_balance_is_opening_plus_additions_minus_drawdowns():
    s = summarize_transactions([
        tx(TrustTransactionType.OPENING_BALANCE, 2_500_000),
        tx(TrustTransactionType.ADDITION, 500_000),
        tx(TrustTransactionType.DRAWDOWN, -250_000),
    ])
    assert s.starting_cents == 2_500_000
    assert s.total_additions_cents == 500_000
    # Drawdowns are stored negative but reported as a positive magnitude.
    assert s.total_drawdowns_cents == 250_000
    assert s.remaining_cents == 2_750_000


def test_lifetime_inflow_excludes_drawdowns():
    """'How much has been paid in' must not shrink when money is drawn out."""
    s = summarize_transactions([
        tx(TrustTransactionType.OPENING_BALANCE, 1_000_000),
        tx(TrustTransactionType.ADDITION, 200_000),
        tx(TrustTransactionType.DRAWDOWN, -900_000),
    ])
    assert s.lifetime_inflow_cents == 1_200_000
    assert s.remaining_cents == 300_000


def test_negative_adjustment_reduces_the_balance():
    s = summarize_transactions([
        tx(TrustTransactionType.OPENING_BALANCE, 100_000),
        tx(TrustTransactionType.ADJUSTMENT, -25_000),
    ])
    assert s.total_adjustments_cents == -25_000
    assert s.remaining_cents == 75_000


def test_pending_request_projects_the_net_effect():
    """Maxwell's 'with or without the requested drawdown' comparison."""
    s = summarize_transactions(
        [tx(TrustTransactionType.OPENING_BALANCE, 1_000_000)], pending_cents=250_000
    )
    assert s.remaining_cents == 1_000_000            # without it
    assert s.pending_drawdown_cents == 250_000       # the request
    assert s.balance_if_pending_approved_cents == 750_000   # with it


def test_projection_may_go_negative_so_overdraw_is_visible():
    s = summarize_transactions(
        [tx(TrustTransactionType.OPENING_BALANCE, 10_000)], pending_cents=50_000
    )
    assert s.balance_if_pending_approved_cents == -40_000


def test_summary_mirrors_cents_into_currency_units():
    s = summarize_transactions([tx(TrustTransactionType.OPENING_BALANCE, 2_500_055)])
    assert s.remaining == 25000.55


def test_cents_arithmetic_does_not_drift_over_many_entries():
    """
    The reason money is stored as integer cents: 0.10 + 0.20 != 0.30 in float,
    and these values are summed repeatedly to produce a balance.
    """
    entries = [tx(TrustTransactionType.ADDITION, 10) for _ in range(1000)]
    s = summarize_transactions(entries)
    assert s.remaining_cents == 10_000
    assert s.remaining == 100.0


# ---------------------------------------------------------------------------
# Validation
# ---------------------------------------------------------------------------

def test_opening_balance_may_be_zero_but_not_negative():
    assert TrustAccountCreate(user_id="x", opening_balance=Decimal("0")).opening_balance_cents == 0
    with pytest.raises(ValidationError, match="may not be negative"):
        TrustAccountCreate(user_id="x", opening_balance=Decimal("-1"))


def test_opening_balance_rejects_sub_cent_precision():
    with pytest.raises(ValidationError, match="at most 2 decimal places"):
        TrustAccountCreate(user_id="x", opening_balance=Decimal("10.123"))


def test_opening_balance_converts_to_cents():
    assert TrustAccountCreate(user_id="x", opening_balance=Decimal("25000.55")).opening_balance_cents == 2500055


@pytest.mark.parametrize("bad_type", [TrustTransactionType.OPENING_BALANCE, TrustTransactionType.DRAWDOWN])
def test_opening_and_drawdown_cannot_be_posted_by_hand(bad_type):
    """
    Opening balances belong to account creation and drawdowns are posted by
    approval; allowing either here would let a balance be edited out of step
    with the request that justified it.
    """
    with pytest.raises(ValidationError):
        TrustTransactionCreate(type=bad_type, amount=Decimal("100"))


def test_addition_must_be_positive_and_non_zero():
    with pytest.raises(ValidationError, match="greater than zero"):
        TrustTransactionCreate(type=TrustTransactionType.ADDITION, amount=Decimal("-5"))
    with pytest.raises(ValidationError, match="must not be zero"):
        TrustTransactionCreate(type=TrustTransactionType.ADDITION, amount=Decimal("0"))


def test_adjustment_may_be_negative():
    payload = TrustTransactionCreate(type=TrustTransactionType.ADJUSTMENT, amount=Decimal("-25.50"))
    assert payload.amount_cents == -2550


def test_amounts_are_capped_to_catch_a_mistyped_figure():
    with pytest.raises(ValidationError, match="may not exceed"):
        TrustTransactionCreate(type=TrustTransactionType.ADDITION, amount=Decimal("100000000.01"))


# ---------------------------------------------------------------------------
# Scope wiring — the class of bug that made review_drawdowns a silent no-op
# ---------------------------------------------------------------------------

def test_manage_trust_accounts_scope_survives_normalization():
    assert AdminAccessScope.MANAGE_TRUST_ACCOUNTS in ADMIN_SCOPE_ORDER
    assert normalize_admin_scopes([AdminAccessScope.MANAGE_TRUST_ACCOUNTS]) == [
        AdminAccessScope.MANAGE_TRUST_ACCOUNTS
    ]
