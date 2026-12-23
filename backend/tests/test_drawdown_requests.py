"""Tests for trust drawdown requests — validation, encryption, and route access control."""

from datetime import datetime
from decimal import Decimal
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.api import drawdown_requests as drawdown_api
from app.core import crypto as crypto_core
from app.core import rate_limit as rate_limit_core
from app.core.crypto import DecryptionError, decrypt_value, encrypt_value, last4
from app.core.security import get_current_user
from app.main import app, db
from app.models.drawdown_request import (
    DrawdownRequestCreate,
    DrawdownRequestReview,
    DrawdownStatus,
    FundingCategory,
    is_valid_aba_routing,
    requested_amount_cents,
)
from app.models.user import UserRole
from app.core.admin_access import ADMIN_SCOPE_ORDER, normalize_admin_scopes
from app.models.admin_access import AdminAccessScope

VALID_ROUTING = "021000021"  # JPMorgan Chase — passes the ABA check digit
VALID_ACCOUNT = "000123456789"
DRAWDOWN_ID = "65f0c10e8eced6afed0a8a10"
OTHER_ID = "65f0c10e8eced6afed0a8a99"


# ---------------------------------------------------------------------------
# Encryption
# ---------------------------------------------------------------------------

def test_encrypt_value_roundtrips_and_does_not_store_plaintext():
    ciphertext = encrypt_value(VALID_ACCOUNT)

    assert ciphertext != VALID_ACCOUNT
    assert VALID_ACCOUNT not in ciphertext
    assert decrypt_value(ciphertext) == VALID_ACCOUNT


def test_encrypt_value_is_non_deterministic():
    """Fernet includes a random IV, so identical inputs must not produce identical ciphertext."""
    assert encrypt_value(VALID_ACCOUNT) != encrypt_value(VALID_ACCOUNT)


def test_decrypt_value_rejects_ciphertext_from_a_different_key(monkeypatch):
    from cryptography.fernet import Fernet

    foreign = Fernet(Fernet.generate_key()).encrypt(b"000123456789").decode()

    with pytest.raises(DecryptionError):
        decrypt_value(foreign)


def test_last4_masks_long_and_short_values():
    assert last4(VALID_ACCOUNT) == "6789"
    assert last4("12") == "12"


def test_field_encryption_key_setting_is_used_when_configured(monkeypatch):
    from cryptography.fernet import Fernet

    key = Fernet.generate_key().decode()
    monkeypatch.setattr(
        crypto_core, "get_settings", lambda: SimpleNamespace(field_encryption_key=key, jwt_secret="unused")
    )
    crypto_core.reset_encryption_cache()
    try:
        ciphertext = crypto_core.encrypt_value("123456789")
        assert Fernet(key.encode()).decrypt(ciphertext.encode()).decode() == "123456789"
    finally:
        crypto_core.reset_encryption_cache()


# ---------------------------------------------------------------------------
# Routing number validation
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("routing", ["021000021", "011401533", "121000248"])
def test_is_valid_aba_routing_accepts_real_routing_numbers(routing):
    assert is_valid_aba_routing(routing) is True


@pytest.mark.parametrize("routing", ["123456789", "000000001", "02100002", "0210000211", "abcdefghi", ""])
def test_is_valid_aba_routing_rejects_bad_input(routing):
    assert is_valid_aba_routing(routing) is False


def test_routing_number_strips_formatting_characters():
    payload = DrawdownRequestCreate(
        spiritual_alignment="Prayed over this request.",
        funding_category=FundingCategory.PURCHASE,
        purchase_details="Laptop for the outreach team.",
        purchase_amount=Decimal("899.00"),
        routing_number="021-000-021",
        account_number="0001 2345 6789",
    )

    assert payload.routing_number == VALID_ROUTING
    assert payload.account_number == VALID_ACCOUNT


# ---------------------------------------------------------------------------
# Conditional field rules
# ---------------------------------------------------------------------------

def _base_payload(**overrides):
    payload = {
        "spiritual_alignment": "I sought counsel and prayed before asking.",
        "funding_category": FundingCategory.SALARY,
        "salary_amount": Decimal("2500.00"),
        "routing_number": VALID_ROUTING,
        "account_number": VALID_ACCOUNT,
    }
    payload.update(overrides)
    return payload


def test_salary_request_converts_amount_to_cents():
    payload = DrawdownRequestCreate(**_base_payload(salary_amount=Decimal("2500.55")))
    assert payload.salary_amount_cents == 250055


def test_salary_request_requires_an_amount():
    with pytest.raises(ValidationError, match="Monthly salary figure is required"):
        DrawdownRequestCreate(**_base_payload(salary_amount=None))


def test_salary_request_rejects_purchase_details():
    with pytest.raises(ValidationError, match="Purchase details must be empty"):
        DrawdownRequestCreate(**_base_payload(purchase_details="A laptop"))


def test_purchase_request_requires_details():
    with pytest.raises(ValidationError, match="Purchase details are required"):
        DrawdownRequestCreate(
            **_base_payload(funding_category=FundingCategory.PURCHASE, salary_amount=None)
        )


def test_purchase_request_rejects_salary_amount():
    with pytest.raises(ValidationError, match="Salary amount must be empty"):
        DrawdownRequestCreate(
            **_base_payload(funding_category=FundingCategory.PURCHASE, purchase_details="A laptop")
        )


def test_purchase_request_requires_an_amount():
    """Without a cost an approved purchase could never come out of the trust."""
    with pytest.raises(ValidationError, match="purchase amount is required"):
        DrawdownRequestCreate(
            **_base_payload(
                funding_category=FundingCategory.PURCHASE, salary_amount=None, purchase_details="A laptop"
            )
        )


def test_purchase_amount_converts_to_cents_and_is_the_requested_amount():
    payload = DrawdownRequestCreate(
        **_base_payload(
            funding_category=FundingCategory.PURCHASE,
            salary_amount=None,
            purchase_details="A laptop",
            purchase_amount=Decimal("899.99"),
        )
    )
    assert payload.purchase_amount_cents == 89999
    assert payload.amount_cents == 89999


def test_salary_request_rejects_a_purchase_amount():
    with pytest.raises(ValidationError, match="Purchase details must be empty"):
        DrawdownRequestCreate(**_base_payload(purchase_amount=Decimal("10.00")))


@pytest.mark.parametrize(
    "drawdown, expected",
    [
        (SimpleNamespace(salary_amount_cents=250000, purchase_amount_cents=None), 250000),
        (SimpleNamespace(salary_amount_cents=None, purchase_amount_cents=89900), 89900),
        # Purchase requests from before purchases carried a cost.
        (SimpleNamespace(salary_amount_cents=None, purchase_amount_cents=None), 0),
        (SimpleNamespace(salary_amount_cents=None), 0),
    ],
)
def test_requested_amount_cents_covers_both_categories_and_legacy_records(drawdown, expected):
    assert requested_amount_cents(drawdown) == expected


@pytest.mark.parametrize(
    "amount,message",
    [
        (Decimal("0"), "greater than zero"),
        (Decimal("-5"), "greater than zero"),
        (Decimal("1000000.01"), "may not exceed"),
        (Decimal("10.123"), "at most 2 decimal places"),
    ],
)
def test_salary_amount_bounds(amount, message):
    with pytest.raises(ValidationError, match=message):
        DrawdownRequestCreate(**_base_payload(salary_amount=amount))


@pytest.mark.parametrize("account", ["123", "1" * 18])
def test_account_number_length_bounds(account):
    with pytest.raises(ValidationError, match="between 4 and 17 digits"):
        DrawdownRequestCreate(**_base_payload(account_number=account))


def test_review_rejects_pending_status():
    with pytest.raises(ValidationError, match="must be approved or declined"):
        DrawdownRequestReview(status=DrawdownStatus.PENDING)


# ---------------------------------------------------------------------------
# Route access control
# ---------------------------------------------------------------------------

class FakeField:
    def __init__(self, name: str):
        self.name = name

    def __eq__(self, other):
        return (self.name, "==", other)


def make_user(user_id="user-123", role=UserRole.VOLUNTEER, name="Portal User", email="user@example.com"):
    return SimpleNamespace(
        id=user_id,
        email=email,
        name=name,
        role=role,
        is_active=True,
        notif_drawdown_request_received=True,
        notif_drawdown_request_reviewed=True,
        save=AsyncMock(),
    )


def make_drawdown(owner_id="user-123", status=DrawdownStatus.PENDING):
    return SimpleNamespace(
        id=DRAWDOWN_ID,
        user_id=owner_id,
        user_email="user@example.com",
        user_name="Portal User",
        spiritual_alignment="Prayed about it.",
        funding_category=FundingCategory.SALARY,
        salary_amount_cents=250000,
        purchase_details=None,
        routing_number_encrypted=encrypt_value(VALID_ROUTING),
        routing_number_last4="0021",
        account_number_encrypted=encrypt_value(VALID_ACCOUNT),
        account_number_last4="6789",
        status=status,
        requested_at=datetime(2026, 7, 1),
        reviewed_at=None,
        reviewed_by_id=None,
        reviewed_by_name=None,
        review_note=None,
        self_approved=False,
        save=AsyncMock(),
    )


@pytest.fixture
def api_client(monkeypatch):
    monkeypatch.setattr(db, "connect", AsyncMock())
    monkeypatch.setattr(db, "disconnect", AsyncMock())
    rate_limit_core.reset_rate_limit_state()

    with TestClient(app) as client:
        yield client

    rate_limit_core.reset_rate_limit_state()
    app.dependency_overrides.clear()


def _set_reviewer(monkeypatch, allowed: bool):
    monkeypatch.setattr(drawdown_api, "_can_review_drawdowns", AsyncMock(return_value=allowed))


def _silence_audit(monkeypatch):
    monkeypatch.setattr(drawdown_api, "write_audit_log", AsyncMock())


def _grant_trust(monkeypatch, has_trust=True, remaining_cents=10_000_000, pending_cents=0, is_active=True):
    """Submission requires an active trust with funds; stub the lookups for route tests."""
    import app.core.trust as trust_core
    account = SimpleNamespace(id="acct-1", is_active=is_active) if has_trust else None
    monkeypatch.setattr(trust_core, "get_account_for_user", AsyncMock(return_value=account))
    summary = SimpleNamespace(remaining_cents=remaining_cents, pending_drawdown_cents=pending_cents)
    monkeypatch.setattr(trust_core, "summarize_account", AsyncMock(return_value=summary))


def _allow_transition(monkeypatch, *results):
    """
    Stub the atomic status change. Each result is what one call returns; True
    means this caller won the race, False that someone else got there first.
    """
    transition = AsyncMock(side_effect=list(results) if results else None, return_value=True)
    monkeypatch.setattr(drawdown_api, "transition_status", transition)
    return transition


def _stub_ledger(monkeypatch, side_effect=None):
    import app.core.trust as trust_core
    post = AsyncMock(side_effect=side_effect)
    monkeypatch.setattr(trust_core, "post_drawdown_to_ledger", post)
    return post


def test_create_drawdown_encrypts_bank_numbers_and_returns_masked(api_client, monkeypatch):
    user = make_user()
    app.dependency_overrides[get_current_user] = lambda: user
    _silence_audit(monkeypatch)
    _grant_trust(monkeypatch)
    monkeypatch.setattr(drawdown_api, "_notify_reviewers", AsyncMock())

    created = {}

    class FakeDrawdown:
        user_id = FakeField("user_id")
        status = FakeField("status")

        def __init__(self, **kwargs):
            created.update(kwargs)
            self.id = DRAWDOWN_ID
            for key, value in kwargs.items():
                setattr(self, key, value)
            self.reviewed_at = None
            self.reviewed_by_id = None
            self.reviewed_by_name = None
            self.review_note = None

        create = AsyncMock()

        @classmethod
        async def find_one(cls, *args, **kwargs):
            return None

    monkeypatch.setattr(drawdown_api, "DrawdownRequest", FakeDrawdown)

    response = api_client.post(
        "/api/v1/drawdowns",
        json={
            "spiritual_alignment": "I prayed and sought counsel.",
            "funding_category": "salary",
            "salary_amount": 2500.00,
            "routing_number": VALID_ROUTING,
            "account_number": VALID_ACCOUNT,
        },
    )

    assert response.status_code == 201
    body = response.json()

    # Response is masked — no plaintext bank numbers anywhere in it.
    assert body["routing_number_last4"] == "0021"
    assert body["account_number_last4"] == "6789"
    assert VALID_ROUTING not in response.text
    assert VALID_ACCOUNT not in response.text
    assert body["salary_amount_cents"] == 250000

    # Stored values are ciphertext that still decrypts correctly.
    assert created["routing_number_encrypted"] != VALID_ROUTING
    assert decrypt_value(created["routing_number_encrypted"]) == VALID_ROUTING
    assert decrypt_value(created["account_number_encrypted"]) == VALID_ACCOUNT


def test_create_drawdown_rejects_a_second_pending_request(api_client, monkeypatch):
    user = make_user()
    app.dependency_overrides[get_current_user] = lambda: user
    _silence_audit(monkeypatch)
    _grant_trust(monkeypatch)

    class FakeDrawdown:
        user_id = FakeField("user_id")
        status = FakeField("status")

        @classmethod
        async def find_one(cls, *args, **kwargs):
            return make_drawdown()

    monkeypatch.setattr(drawdown_api, "DrawdownRequest", FakeDrawdown)

    response = api_client.post(
        "/api/v1/drawdowns",
        json={
            "spiritual_alignment": "Prayed.",
            "funding_category": "purchase",
            "purchase_details": "Laptop",
            "purchase_amount": 899.00,
            "routing_number": VALID_ROUTING,
            "account_number": VALID_ACCOUNT,
        },
    )

    assert response.status_code == 400
    assert "awaiting review" in response.json()["detail"]


def test_create_drawdown_rejects_invalid_routing_checksum(api_client, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: make_user()
    _silence_audit(monkeypatch)
    _grant_trust(monkeypatch)

    response = api_client.post(
        "/api/v1/drawdowns",
        json={
            "spiritual_alignment": "Prayed.",
            "funding_category": "purchase",
            "purchase_details": "Laptop",
            "routing_number": "123456789",
            "account_number": VALID_ACCOUNT,
        },
    )

    assert response.status_code == 422


def test_list_all_requires_review_scope(api_client, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: make_user()
    _set_reviewer(monkeypatch, False)

    response = api_client.get("/api/v1/drawdowns?all=true")

    assert response.status_code == 403
    assert "review access required" in response.json()["detail"]


def test_get_drawdown_hides_other_users_requests(api_client, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: make_user(user_id="user-123")
    _set_reviewer(monkeypatch, False)
    monkeypatch.setattr(
        drawdown_api, "_get_drawdown_or_404", AsyncMock(return_value=make_drawdown(owner_id="someone-else"))
    )

    response = api_client.get(f"/api/v1/drawdowns/{DRAWDOWN_ID}")

    assert response.status_code == 403


def test_review_requires_review_scope(api_client, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: make_user()
    _set_reviewer(monkeypatch, False)

    response = api_client.patch(f"/api/v1/drawdowns/{DRAWDOWN_ID}", json={"status": "approved"})

    assert response.status_code == 403


def _set_can_approve_own(monkeypatch, allowed):
    monkeypatch.setattr(drawdown_api, "_can_approve_own", AsyncMock(return_value=allowed))


def test_reviewing_your_own_request_is_refused_without_the_scope(api_client, monkeypatch):
    """Separation of duties is the default: you cannot sign off your own money."""
    reviewer = make_user(user_id="admin-1", role=UserRole.ADMIN)
    app.dependency_overrides[get_current_user] = lambda: reviewer
    _set_reviewer(monkeypatch, True)
    _set_can_approve_own(monkeypatch, False)
    _silence_audit(monkeypatch)
    monkeypatch.setattr(
        drawdown_api, "_get_drawdown_or_404", AsyncMock(return_value=make_drawdown(owner_id="admin-1"))
    )

    response = api_client.patch(f"/api/v1/drawdowns/{DRAWDOWN_ID}", json={"status": "approved"})

    assert response.status_code == 403
    assert "your own" in response.json()["detail"]


def test_self_review_requires_a_written_justification(api_client, monkeypatch):
    """An executive may decide their own request, but never without saying why."""
    reviewer = make_user(user_id="admin-1", role=UserRole.ADMIN)
    app.dependency_overrides[get_current_user] = lambda: reviewer
    _set_reviewer(monkeypatch, True)
    _set_can_approve_own(monkeypatch, True)
    _silence_audit(monkeypatch)
    monkeypatch.setattr(
        drawdown_api, "_get_drawdown_or_404", AsyncMock(return_value=make_drawdown(owner_id="admin-1"))
    )

    response = api_client.patch(f"/api/v1/drawdowns/{DRAWDOWN_ID}", json={"status": "approved"})

    assert response.status_code == 400
    assert "requires a note" in response.json()["detail"]


def test_self_review_with_the_scope_and_a_note_is_stamped(api_client, monkeypatch):
    """The permission does not make it invisible — the record is marked forever."""
    reviewer = make_user(user_id="admin-1", role=UserRole.ADMIN, name="Maxwell")
    drawdown = make_drawdown(owner_id="admin-1")
    app.dependency_overrides[get_current_user] = lambda: reviewer
    _set_reviewer(monkeypatch, True)
    _set_can_approve_own(monkeypatch, True)
    audit = AsyncMock()
    monkeypatch.setattr(drawdown_api, "write_audit_log", audit)
    monkeypatch.setattr(drawdown_api, "_get_drawdown_or_404", AsyncMock(return_value=drawdown))
    monkeypatch.setattr(drawdown_api.User, "get", AsyncMock(return_value=None), raising=False)
    _grant_trust(monkeypatch)
    _allow_transition(monkeypatch)
    _stub_ledger(monkeypatch)

    response = api_client.patch(
        f"/api/v1/drawdowns/{DRAWDOWN_ID}",
        json={"status": "approved", "review_note": "Signed off as executive; board notified."},
    )

    assert response.status_code == 200
    assert response.json()["self_approved"] is True
    assert audit.await_args.kwargs["metadata"]["self_approved"] is True


def test_a_normal_review_is_not_marked_self_approved(api_client, monkeypatch):
    reviewer = make_user(user_id="admin-1", role=UserRole.ADMIN)
    drawdown = make_drawdown(owner_id="someone-else")
    app.dependency_overrides[get_current_user] = lambda: reviewer
    _set_reviewer(monkeypatch, True)
    _set_can_approve_own(monkeypatch, True)
    _silence_audit(monkeypatch)
    monkeypatch.setattr(drawdown_api, "_get_drawdown_or_404", AsyncMock(return_value=drawdown))
    monkeypatch.setattr(drawdown_api.User, "get", AsyncMock(return_value=None), raising=False)
    _grant_trust(monkeypatch)
    _allow_transition(monkeypatch)
    _stub_ledger(monkeypatch)

    response = api_client.patch(f"/api/v1/drawdowns/{DRAWDOWN_ID}", json={"status": "approved"})

    assert response.status_code == 200
    assert response.json()["self_approved"] is False


def test_cancel_is_only_for_your_own_pending_request(api_client, monkeypatch):
    user = make_user(user_id="user-123")
    app.dependency_overrides[get_current_user] = lambda: user
    _silence_audit(monkeypatch)

    # Someone else's request
    monkeypatch.setattr(
        drawdown_api, "_get_drawdown_or_404", AsyncMock(return_value=make_drawdown(owner_id="other"))
    )
    assert api_client.post(f"/api/v1/drawdowns/{DRAWDOWN_ID}/cancel").status_code == 403

    # Already decided
    monkeypatch.setattr(
        drawdown_api,
        "_get_drawdown_or_404",
        AsyncMock(return_value=make_drawdown(status=DrawdownStatus.APPROVED)),
    )
    assert api_client.post(f"/api/v1/drawdowns/{DRAWDOWN_ID}/cancel").status_code == 400


def test_cancelling_your_pending_request_succeeds(api_client, monkeypatch):
    user = make_user(user_id="user-123")
    drawdown = make_drawdown(owner_id="user-123")
    app.dependency_overrides[get_current_user] = lambda: user
    _silence_audit(monkeypatch)
    monkeypatch.setattr(drawdown_api, "_get_drawdown_or_404", AsyncMock(return_value=drawdown))
    transition = _allow_transition(monkeypatch)

    response = api_client.post(f"/api/v1/drawdowns/{DRAWDOWN_ID}/cancel")

    assert response.status_code == 200
    assert response.json()["status"] == "cancelled"
    transition.assert_awaited_once()
    assert transition.await_args.args[2] == DrawdownStatus.PENDING


def test_approve_own_scope_survives_normalization():
    assert AdminAccessScope.APPROVE_OWN_DRAWDOWN in ADMIN_SCOPE_ORDER
    assert normalize_admin_scopes([AdminAccessScope.APPROVE_OWN_DRAWDOWN]) == [
        AdminAccessScope.APPROVE_OWN_DRAWDOWN
    ]


def test_review_rejects_an_already_reviewed_request(api_client, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: make_user(user_id="admin-1", role=UserRole.ADMIN)
    _set_reviewer(monkeypatch, True)
    _silence_audit(monkeypatch)
    monkeypatch.setattr(
        drawdown_api,
        "_get_drawdown_or_404",
        AsyncMock(return_value=make_drawdown(status=DrawdownStatus.APPROVED)),
    )

    response = api_client.patch(f"/api/v1/drawdowns/{DRAWDOWN_ID}", json={"status": "declined"})

    assert response.status_code == 400
    assert "already been reviewed" in response.json()["detail"]


def test_approving_a_request_records_reviewer_and_notifies(api_client, monkeypatch):
    reviewer = make_user(user_id="admin-1", role=UserRole.ADMIN, name="Admin User")
    drawdown = make_drawdown(owner_id="user-123")
    app.dependency_overrides[get_current_user] = lambda: reviewer
    _set_reviewer(monkeypatch, True)
    audit = AsyncMock()
    monkeypatch.setattr(drawdown_api, "write_audit_log", audit)
    monkeypatch.setattr(drawdown_api, "_get_drawdown_or_404", AsyncMock(return_value=drawdown))

    requester = make_user()
    monkeypatch.setattr(drawdown_api.User, "get", AsyncMock(return_value=requester), raising=False)
    _grant_trust(monkeypatch)
    transition = _allow_transition(monkeypatch)
    ledger = _stub_ledger(monkeypatch)

    notify = AsyncMock()
    import app.core.notifications as notifications_core
    monkeypatch.setattr(notifications_core, "notify_drawdown_request_reviewed", notify, raising=False)

    response = api_client.patch(
        f"/api/v1/drawdowns/{DRAWDOWN_ID}",
        json={"status": "approved", "review_note": "Approved for July."},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["status"] == "approved"
    assert body["reviewed_by_name"] == "Admin User"
    assert body["review_note"] == "Approved for July."
    transition.assert_awaited_once()
    ledger.assert_awaited_once()
    notify.assert_awaited_once()
    assert audit.await_args.kwargs["action"] == "drawdown.approved"


def test_reveal_bank_details_requires_review_scope(api_client, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: make_user()
    _set_reviewer(monkeypatch, False)

    response = api_client.get(f"/api/v1/drawdowns/{DRAWDOWN_ID}/bank-details")

    assert response.status_code == 403


def test_reveal_bank_details_decrypts_and_writes_an_audit_entry(api_client, monkeypatch):
    reviewer = make_user(user_id="admin-1", role=UserRole.ADMIN)
    app.dependency_overrides[get_current_user] = lambda: reviewer
    _set_reviewer(monkeypatch, True)
    audit = AsyncMock()
    monkeypatch.setattr(drawdown_api, "write_audit_log", audit)
    monkeypatch.setattr(drawdown_api, "_get_drawdown_or_404", AsyncMock(return_value=make_drawdown()))

    response = api_client.get(f"/api/v1/drawdowns/{DRAWDOWN_ID}/bank-details")

    assert response.status_code == 200
    body = response.json()
    assert body["routing_number"] == VALID_ROUTING
    assert body["account_number"] == VALID_ACCOUNT

    audit.assert_awaited_once()
    kwargs = audit.await_args.kwargs
    assert kwargs["action"] == "drawdown.bank_details_revealed"
    # The audit trail itself must not capture the plaintext it is recording access to.
    assert VALID_ACCOUNT not in str(kwargs["metadata"])


def test_reveal_bank_details_reports_a_key_mismatch_clearly(api_client, monkeypatch):
    reviewer = make_user(user_id="admin-1", role=UserRole.ADMIN)
    drawdown = make_drawdown()
    drawdown.routing_number_encrypted = "not-valid-ciphertext"
    app.dependency_overrides[get_current_user] = lambda: reviewer
    _set_reviewer(monkeypatch, True)
    _silence_audit(monkeypatch)
    monkeypatch.setattr(drawdown_api, "_get_drawdown_or_404", AsyncMock(return_value=drawdown))

    response = api_client.get(f"/api/v1/drawdowns/{DRAWDOWN_ID}/bank-details")

    assert response.status_code == 500
    assert "could not be decrypted" in response.json()["detail"]


# ---------------------------------------------------------------------------
# Regressions found by the local end-to-end sweep
# ---------------------------------------------------------------------------

def test_review_drawdowns_scope_survives_normalization():
    """
    normalize_admin_scopes() filters through ADMIN_SCOPE_ORDER, so a scope missing
    from that list is silently dropped and the grant becomes a no-op. Every scope
    the enum defines must appear in the ordering.
    """
    assert AdminAccessScope.REVIEW_DRAWDOWNS in ADMIN_SCOPE_ORDER
    assert normalize_admin_scopes([AdminAccessScope.REVIEW_DRAWDOWNS]) == [
        AdminAccessScope.REVIEW_DRAWDOWNS
    ]


def test_every_admin_scope_is_present_in_scope_order():
    """Guards the whole class of bug, not just the drawdown scope."""
    # MANAGE_USERS is a legacy umbrella that normalization expands away.
    expected = {s for s in AdminAccessScope if s != AdminAccessScope.MANAGE_USERS}
    assert expected.issubset(set(ADMIN_SCOPE_ORDER))


def test_drawdown_emails_escape_html_in_user_supplied_values():
    """
    Names are user-editable and review notes are free text, so both reach the
    email templates as untrusted input and must not be able to inject markup.
    """
    from app.core.email import build_drawdown_received_html, build_drawdown_reviewed_html

    evil = '"><script>alert(1)</script>'

    received = build_drawdown_received_html(
        admin_name=evil, requester_name=evil, funding_category="salary",
        amount_display=" of $1.00", drawdown_id="abc", portal_url="http://x",
    )
    assert "<script>" not in received
    assert "&lt;script&gt;" in received

    reviewed = build_drawdown_reviewed_html(
        requester_name=evil, approved=True, review_note=evil,
        drawdown_id="abc", portal_url="http://x",
    )
    assert "<script>" not in reviewed
    assert "&lt;script&gt;" in reviewed


def test_reviewed_email_omits_note_block_when_note_is_absent():
    """Escaping must not accidentally render a 'None' note block."""
    from app.core.email import build_drawdown_reviewed_html

    html = build_drawdown_reviewed_html(
        requester_name="Tola", approved=False, review_note=None,
        drawdown_id="abc", portal_url="http://x",
    )
    assert "None" not in html


def test_non_finite_amount_returns_422_not_500(api_client, monkeypatch):
    """
    JSON allows Infinity and json.loads accepts it, but json.dumps cannot emit it.
    FastAPI echoes the offending input into the 422 body, so without sanitizing
    the error payload this crashed the error handler and returned a 500.
    """
    app.dependency_overrides[get_current_user] = lambda: make_user()
    monkeypatch.setattr(drawdown_api, "write_audit_log", AsyncMock())
    _grant_trust(monkeypatch)

    response = api_client.post(
        "/api/v1/drawdowns",
        json={
            "spiritual_alignment": "x",
            "funding_category": "salary",
            "salary_amount": 1e400,
            "routing_number": VALID_ROUTING,
            "account_number": VALID_ACCOUNT,
        },
    )

    assert response.status_code == 422
    # The response must still be valid JSON.
    assert response.json()["detail"]


def test_submitting_without_a_trust_is_refused(api_client, monkeypatch):
    """
    The feature is for "people with a trust to request the funds", so holding a
    trust is the gate. Whoever administers trusts thereby controls who may ask.
    """
    app.dependency_overrides[get_current_user] = lambda: make_user()
    _silence_audit(monkeypatch)
    _grant_trust(monkeypatch, has_trust=False)

    response = api_client.post(
        "/api/v1/drawdowns",
        json={
            "spiritual_alignment": "Prayed about it.",
            "funding_category": "purchase",
            "purchase_details": "A laptop",
            "purchase_amount": 899.00,
            "routing_number": VALID_ROUTING,
            "account_number": VALID_ACCOUNT,
        },
    )

    assert response.status_code == 403
    assert "trust account" in response.json()["detail"]


# ---------------------------------------------------------------------------
# Money edge cases: overdrawing, closed trusts, races, failed ledger posts
# ---------------------------------------------------------------------------

def _salary_request(amount=2500.00):
    return {
        "spiritual_alignment": "Prayed about it.",
        "funding_category": "salary",
        "salary_amount": amount,
        "routing_number": VALID_ROUTING,
        "account_number": VALID_ACCOUNT,
    }


def _no_existing_pending(monkeypatch, create=None):
    class FakeDrawdown:
        user_id = FakeField("user_id")
        status = FakeField("status")

        def __init__(self, **kwargs):
            self.id = DRAWDOWN_ID
            for key, value in kwargs.items():
                setattr(self, key, value)
            for key in ("reviewed_at", "reviewed_by_id", "reviewed_by_name", "review_note"):
                setattr(self, key, None)

        @classmethod
        async def find_one(cls, *args, **kwargs):
            return None

    FakeDrawdown.create = create or AsyncMock()
    monkeypatch.setattr(drawdown_api, "DrawdownRequest", FakeDrawdown)


def test_create_refuses_a_request_larger_than_the_available_balance(api_client, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: make_user()
    _silence_audit(monkeypatch)
    _grant_trust(monkeypatch, remaining_cents=100_000)
    _no_existing_pending(monkeypatch)

    response = api_client.post("/api/v1/drawdowns", json=_salary_request(2500.00))

    assert response.status_code == 400
    assert "$2,500.00" in response.json()["detail"]
    assert "$1,000.00 available" in response.json()["detail"]


def test_create_allows_drawing_exactly_the_available_balance(api_client, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: make_user()
    _silence_audit(monkeypatch)
    _grant_trust(monkeypatch, remaining_cents=250_000)
    _no_existing_pending(monkeypatch)
    monkeypatch.setattr(drawdown_api, "_notify_reviewers", AsyncMock())

    response = api_client.post("/api/v1/drawdowns", json=_salary_request(2500.00))

    assert response.status_code == 201
    assert response.json()["amount_cents"] == 250_000


def test_create_counts_purchase_amounts_against_the_balance(api_client, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: make_user()
    _silence_audit(monkeypatch)
    _grant_trust(monkeypatch, remaining_cents=50_000)
    _no_existing_pending(monkeypatch)

    response = api_client.post(
        "/api/v1/drawdowns",
        json={
            "spiritual_alignment": "Prayed.",
            "funding_category": "purchase",
            "purchase_details": "Laptop",
            "purchase_amount": 899.00,
            "routing_number": VALID_ROUTING,
            "account_number": VALID_ACCOUNT,
        },
    )

    assert response.status_code == 400
    assert "$500.00 available" in response.json()["detail"]


def test_create_reports_a_negative_balance_as_nothing_available(api_client, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: make_user()
    _silence_audit(monkeypatch)
    _grant_trust(monkeypatch, remaining_cents=-5_000)
    _no_existing_pending(monkeypatch)

    response = api_client.post("/api/v1/drawdowns", json=_salary_request(10.00))

    assert response.status_code == 400
    assert "$0.00 available" in response.json()["detail"]


def test_create_turns_a_racing_duplicate_into_a_clear_error(api_client, monkeypatch):
    """Two submits at once both pass the pending check; the unique index refuses one."""
    from pymongo.errors import DuplicateKeyError

    app.dependency_overrides[get_current_user] = lambda: make_user()
    _silence_audit(monkeypatch)
    _grant_trust(monkeypatch)
    _no_existing_pending(monkeypatch, create=AsyncMock(side_effect=DuplicateKeyError("dup")))

    response = api_client.post("/api/v1/drawdowns", json=_salary_request())

    assert response.status_code == 400
    assert "awaiting review" in response.json()["detail"]


def _reviewing_admin(monkeypatch, drawdown):
    app.dependency_overrides[get_current_user] = lambda: make_user(user_id="admin-1", role=UserRole.ADMIN)
    _set_reviewer(monkeypatch, True)
    _silence_audit(monkeypatch)
    monkeypatch.setattr(drawdown_api, "_get_drawdown_or_404", AsyncMock(return_value=drawdown))
    monkeypatch.setattr(drawdown_api.User, "get", AsyncMock(return_value=None), raising=False)


def test_approval_is_refused_when_the_trust_can_no_longer_cover_it(api_client, monkeypatch):
    """The balance can fall between request and review; it is checked again on approval."""
    _reviewing_admin(monkeypatch, make_drawdown(owner_id="user-123"))
    # $1,000 left; this $2,500 request is itself the only pending one.
    _grant_trust(monkeypatch, remaining_cents=100_000, pending_cents=250_000)
    transition = _allow_transition(monkeypatch)
    ledger = _stub_ledger(monkeypatch)

    response = api_client.patch(f"/api/v1/drawdowns/{DRAWDOWN_ID}", json={"status": "approved"})

    assert response.status_code == 400
    assert "$1,000.00 available" in response.json()["detail"]
    transition.assert_not_awaited()
    ledger.assert_not_awaited()


def test_approval_counts_the_request_being_decided_only_once(api_client, monkeypatch):
    """The request is itself pending; it must not block its own approval."""
    _reviewing_admin(monkeypatch, make_drawdown(owner_id="user-123"))
    _grant_trust(monkeypatch, remaining_cents=250_000, pending_cents=250_000)
    _allow_transition(monkeypatch)
    _stub_ledger(monkeypatch)

    response = api_client.patch(f"/api/v1/drawdowns/{DRAWDOWN_ID}", json={"status": "approved"})

    assert response.status_code == 200


def test_approval_is_refused_on_a_closed_trust(api_client, monkeypatch):
    _reviewing_admin(monkeypatch, make_drawdown(owner_id="user-123"))
    _grant_trust(monkeypatch, is_active=False)
    _allow_transition(monkeypatch)

    response = api_client.patch(f"/api/v1/drawdowns/{DRAWDOWN_ID}", json={"status": "approved"})

    assert response.status_code == 400
    assert "closed" in response.json()["detail"]


def test_declining_does_not_need_funds_or_an_open_trust(api_client, monkeypatch):
    _reviewing_admin(monkeypatch, make_drawdown(owner_id="user-123"))
    _grant_trust(monkeypatch, remaining_cents=0, is_active=False)
    _allow_transition(monkeypatch)
    ledger = _stub_ledger(monkeypatch)

    response = api_client.patch(f"/api/v1/drawdowns/{DRAWDOWN_ID}", json={"status": "declined"})

    assert response.status_code == 200
    assert response.json()["status"] == "declined"
    ledger.assert_not_awaited()


def test_losing_a_review_race_returns_409_and_moves_no_money(api_client, monkeypatch):
    _reviewing_admin(monkeypatch, make_drawdown(owner_id="user-123"))
    _grant_trust(monkeypatch)
    _allow_transition(monkeypatch, False)
    ledger = _stub_ledger(monkeypatch)

    response = api_client.patch(f"/api/v1/drawdowns/{DRAWDOWN_ID}", json={"status": "approved"})

    assert response.status_code == 409
    ledger.assert_not_awaited()


def test_a_failed_ledger_post_rolls_the_approval_back(api_client, monkeypatch):
    """A request must never read 'approved' while its deduction is missing."""
    _reviewing_admin(monkeypatch, make_drawdown(owner_id="user-123"))
    _grant_trust(monkeypatch)
    transition = _allow_transition(monkeypatch, True, True)
    _stub_ledger(monkeypatch, side_effect=RuntimeError("database unavailable"))

    response = api_client.patch(f"/api/v1/drawdowns/{DRAWDOWN_ID}", json={"status": "approved"})

    assert response.status_code == 500
    assert "left pending" in response.json()["detail"]
    assert transition.await_count == 2
    rollback = transition.await_args_list[1]
    assert rollback.args[2] == DrawdownStatus.APPROVED
    assert rollback.args[3]["status"] == DrawdownStatus.PENDING


def test_cancel_loses_cleanly_to_a_review_in_progress(api_client, monkeypatch):
    app.dependency_overrides[get_current_user] = lambda: make_user(user_id="user-123")
    _silence_audit(monkeypatch)
    monkeypatch.setattr(
        drawdown_api, "_get_drawdown_or_404", AsyncMock(return_value=make_drawdown(owner_id="user-123"))
    )
    _allow_transition(monkeypatch, False)

    response = api_client.post(f"/api/v1/drawdowns/{DRAWDOWN_ID}/cancel")

    assert response.status_code == 409
    assert "reviewed before it could be cancelled" in response.json()["detail"]
