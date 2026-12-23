"""
Trust account routes.

Balances are entered by hand: an administrator opens a trust with its starting
amount and logs additions as they or donors pay in. Drawdowns post themselves
when a request is approved. Everyone can see their own balance; only holders of
manage_trust_accounts can create accounts or move money.
"""

import logging
from typing import List, Optional

from beanie import PydanticObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pymongo.errors import DuplicateKeyError

from app.core.admin_access import AdminAccessScope, get_admin_access_context
from app.core.audit import write_audit_log
from app.core.rate_limit import rate_limit_by_user
from app.core.security import get_current_user
from app.core.time import utc_now
from app.core.trust import (
    apply_monthly_return,
    get_account_for_user,
    get_transactions,
    performance_for_account,
    project_account,
    summarize_account,
    summarize_accounts,
    summarize_organisation,
)
from app.models.audit_log import AuditLogEventType
from app.models.contribution import Contribution, ContributionStatus
from app.models.trust_account import (
    OrgTrustSummary,
    TrustAccount,
    TrustAccountCreate,
    TrustAccountDetailResponse,
    TrustAccountResponse,
    TrustAccountUpdate,
    MonthlyReturnApply,
    MonthlyReturnResult,
    TrustPerformance,
    TrustProjection,
    TrustRates,
    TrustTransaction,
    TrustTransactionCorrection,
    TrustTransactionCreate,
    TrustTransactionResponse,
    TrustTransactionType,
)
from app.models.user import User

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/trust", tags=["trust-accounts"])


async def _can_manage_trusts(user: User) -> bool:
    access = await get_admin_access_context(user)
    return access.is_admin or access.has_any_scope(AdminAccessScope.MANAGE_TRUST_ACCOUNTS)


async def _can_view_any_trust(user: User) -> bool:
    """Drawdown reviewers need to read balances to judge a request's net effect."""
    access = await get_admin_access_context(user)
    return access.is_admin or access.has_any_scope(
        AdminAccessScope.MANAGE_TRUST_ACCOUNTS, AdminAccessScope.REVIEW_DRAWDOWNS
    )


def _serialize_transaction(tx: TrustTransaction) -> TrustTransactionResponse:
    return TrustTransactionResponse(
        id=str(tx.id),
        type=tx.type,
        amount_cents=tx.amount_cents,
        amount=tx.amount_cents / 100,
        description=tx.description,
        source=tx.source,
        drawdown_request_id=str(tx.drawdown_request_id) if tx.drawdown_request_id else None,
        return_period=getattr(tx, "return_period", None),
        occurred_at=tx.occurred_at,
        created_by_name=tx.created_by_name,
        voided_at=tx.voided_at,
        voided_by_name=tx.voided_by_name,
        void_reason=tx.void_reason,
    )


def _serialize_account(account: TrustAccount, summary) -> TrustAccountResponse:
    return TrustAccountResponse(
        id=str(account.id),
        user_id=str(account.user_id),
        user_email=account.user_email,
        user_name=account.user_name,
        is_active=account.is_active,
        note=account.note,
        created_at=account.created_at,
        created_by_name=account.created_by_name,
        rates=TrustRates.build(
            getattr(account, "monthly_rate_cents", None),
            getattr(account, "expected_weekly_hours", None),
        ),
        summary=summary,
    )


@router.get("/me", response_model=Optional[TrustAccountDetailResponse])
async def get_my_trust_account(current_user: User = Depends(get_current_user)):
    """
    The signed-in user's own trust, with the balance and full ledger.

    Returns null rather than 404 when the user has no trust — not having one is
    an ordinary state, not an error, and the UI shows an explanatory panel.
    """
    account = await get_account_for_user(current_user.id)
    if account is None:
        return None

    summary = await summarize_account(account)
    transactions = await get_transactions(account.id)
    base = _serialize_account(account, summary)
    return TrustAccountDetailResponse(
        **base.model_dump(),
        transactions=[_serialize_transaction(tx) for tx in transactions],
    )


@router.get("/me/projection", response_model=TrustProjection)
async def get_my_projection(
    years: int = Query(200, ge=1, le=200),
    annual_addition: float = Query(0, ge=0),
    current_user: User = Depends(get_current_user),
):
    """
    How the signed-in user's balance would grow under the assumed rate.

    Three scenarios: left alone, after the drawdown currently being requested,
    and with a yearly addition on top.
    """
    account = await get_account_for_user(current_user.id)
    if account is None:
        raise HTTPException(status_code=404, detail="Trust account not found")
    return await project_account(
        account, years=years, annual_addition_cents=int(round(annual_addition * 100))
    )


@router.get("/me/performance", response_model=TrustPerformance)
async def get_my_performance(current_user: User = Depends(get_current_user)):
    """Return since inception and the month-by-month balance for your own trust."""
    account = await get_account_for_user(current_user.id)
    if account is None:
        raise HTTPException(status_code=404, detail="Trust account not found")
    return await performance_for_account(account)


@router.get("/accounts/{user_id}/performance", response_model=TrustPerformance)
async def get_performance_for_user(
    user_id: str,
    current_user: User = Depends(get_current_user),
):
    """One trust's performance — its owner, or anyone who may view any trust."""
    try:
        target_id = PydanticObjectId(user_id)
    except Exception as exc:
        raise HTTPException(status_code=404, detail="Trust account not found") from exc
    if str(current_user.id) != user_id and not await _can_view_any_trust(current_user):
        raise HTTPException(status_code=403, detail="Trust account access required")
    account = await get_account_for_user(target_id)
    if account is None:
        raise HTTPException(status_code=404, detail="Trust account not found")
    return await performance_for_account(account)


@router.post(
    "/returns",
    response_model=MonthlyReturnResult,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def apply_monthly_return_to_all(
    payload: MonthlyReturnApply,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Record a month's investment return across every active trust.

    Each trust earns the percentage on its own month-end balance. Safe to
    re-run: trusts that already have that month are skipped.
    """
    if not await _can_manage_trusts(current_user):
        raise HTTPException(status_code=403, detail="Trust management access required")

    try:
        result = await apply_monthly_return(
            payload.period,
            payload.return_percent,
            current_user.id,
            current_user.name,
            note=payload.note,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="trust.monthly_return_applied",
        resource_type="trust_transaction",
        resource_id=payload.period,
        summary=(
            f"{current_user.email} applied a {payload.return_percent}% return for {payload.period} "
            f"to {result.applied_count} trust(s), totalling {result.total_cents / 100:,.2f}"
        ),
        metadata={
            "period": payload.period,
            "return_percent": float(payload.return_percent),
            "applied_count": result.applied_count,
            "total_cents": result.total_cents,
            "skipped": len(result.skipped),
        },
    )
    return result


@router.get("/accounts", response_model=List[TrustAccountResponse])
async def list_trust_accounts(current_user: User = Depends(get_current_user)):
    """Every trust with its balance — for reviewers and trust managers."""
    if not await _can_view_any_trust(current_user):
        raise HTTPException(status_code=403, detail="Trust account access required")

    accounts = await TrustAccount.find_all().to_list()
    summaries = await summarize_accounts(accounts)
    accounts.sort(key=lambda a: a.user_name.lower())
    return [_serialize_account(a, summaries[str(a.id)]) for a in accounts]


@router.get("/org-summary", response_model=OrgTrustSummary)
async def get_org_trust_summary(current_user: User = Depends(get_current_user)):
    """Organisation-wide received / deployed / remaining totals."""
    if not await _can_view_any_trust(current_user):
        raise HTTPException(status_code=403, detail="Trust account access required")
    return await summarize_organisation()


@router.get("/accounts/{user_id}", response_model=TrustAccountDetailResponse)
async def get_trust_account_for_user(
    user_id: str,
    current_user: User = Depends(get_current_user),
):
    """One user's trust and ledger. Owners may read their own; otherwise scoped."""
    try:
        target_id = PydanticObjectId(user_id)
    except Exception as exc:
        raise HTTPException(status_code=404, detail="Trust account not found") from exc

    if str(current_user.id) != user_id and not await _can_view_any_trust(current_user):
        raise HTTPException(status_code=403, detail="Trust account access required")

    account = await get_account_for_user(target_id)
    if account is None:
        raise HTTPException(status_code=404, detail="Trust account not found")

    summary = await summarize_account(account)
    transactions = await get_transactions(account.id)
    base = _serialize_account(account, summary)
    return TrustAccountDetailResponse(
        **base.model_dump(),
        transactions=[_serialize_transaction(tx) for tx in transactions],
    )


@router.post(
    "/accounts",
    response_model=TrustAccountResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def create_trust_account(
    account_in: TrustAccountCreate,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Open a trust for a user and record its starting amount."""
    if not await _can_manage_trusts(current_user):
        raise HTTPException(status_code=403, detail="Trust management access required")

    try:
        target_id = PydanticObjectId(account_in.user_id)
    except Exception as exc:
        raise HTTPException(status_code=404, detail="User not found") from exc

    target = await User.get(target_id)
    if target is None:
        raise HTTPException(status_code=404, detail="User not found")

    if await get_account_for_user(target_id) is not None:
        raise HTTPException(status_code=400, detail="This user already has a trust account")

    account = TrustAccount(
        user_id=target.id,
        user_email=target.email,
        user_name=target.name,
        note=account_in.note,
        monthly_rate_cents=account_in.monthly_rate_cents,
        expected_weekly_hours=account_in.expected_weekly_hours,
        created_at=utc_now(),
        created_by_id=current_user.id,
        created_by_name=current_user.name,
    )
    try:
        await account.create()
    except DuplicateKeyError as exc:
        # Two "open trust" clicks raced past the check above; the unique index
        # on user_id keeps it to one trust per person.
        raise HTTPException(status_code=400, detail="This user already has a trust account") from exc

    # The opening balance is itself a ledger entry, so the balance always equals
    # the sum of the ledger with no separately stored starting figure to drift.
    opening = TrustTransaction(
        account_id=account.id,
        user_id=target.id,
        type=TrustTransactionType.OPENING_BALANCE,
        amount_cents=account_in.opening_balance_cents,
        description="Opening balance",
        occurred_at=utc_now(),
        created_by_id=current_user.id,
        created_by_name=current_user.name,
    )
    await opening.create()

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="trust.account_opened",
        resource_type="trust_account",
        resource_id=str(account.id),
        summary=(
            f"{current_user.email} opened a trust for {target.email} with a starting "
            f"balance of {account_in.opening_balance_cents / 100:,.2f}"
        ),
        status_code=status.HTTP_201_CREATED,
        metadata={"opening_balance_cents": account_in.opening_balance_cents},
    )

    summary = await summarize_account(account)
    return _serialize_account(account, summary)


@router.patch(
    "/accounts/{user_id}",
    response_model=TrustAccountResponse,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def update_trust_account(
    user_id: str,
    update: TrustAccountUpdate,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Update the reference details on a trust — the agreed monthly rate, the
    expected weekly hours, and the note.

    These describe what the support is for; they are not money movements and so
    never touch the ledger or the balance.
    """
    if not await _can_manage_trusts(current_user):
        raise HTTPException(status_code=403, detail="Trust management access required")

    try:
        target_id = PydanticObjectId(user_id)
    except Exception as exc:
        raise HTTPException(status_code=404, detail="Trust account not found") from exc

    account = await get_account_for_user(target_id)
    if account is None:
        raise HTTPException(status_code=404, detail="Trust account not found")

    fields = update.model_dump(exclude_unset=True)
    if "monthly_rate" in fields:
        account.monthly_rate_cents = update.monthly_rate_cents
    if "expected_weekly_hours" in fields:
        account.expected_weekly_hours = update.expected_weekly_hours
    if "note" in fields:
        account.note = update.note
    await account.save()

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="trust.details_updated",
        resource_type="trust_account",
        resource_id=str(account.id),
        summary=f"{current_user.email} updated the trust details for {account.user_email}",
        metadata={
            "monthly_rate_cents": account.monthly_rate_cents,
            "expected_weekly_hours": account.expected_weekly_hours,
        },
    )

    summary = await summarize_account(account)
    return _serialize_account(account, summary)


@router.post(
    "/accounts/{user_id}/transactions",
    response_model=TrustTransactionResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def add_trust_transaction(
    user_id: str,
    transaction_in: TrustTransactionCreate,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Log an addition (from the holder or a donor) or a correcting adjustment."""
    if not await _can_manage_trusts(current_user):
        raise HTTPException(status_code=403, detail="Trust management access required")

    try:
        target_id = PydanticObjectId(user_id)
    except Exception as exc:
        raise HTTPException(status_code=404, detail="Trust account not found") from exc

    account = await get_account_for_user(target_id)
    if account is None:
        raise HTTPException(status_code=404, detail="Trust account not found")
    if not account.is_active:
        raise HTTPException(status_code=400, detail="This trust account is closed")

    transaction = TrustTransaction(
        account_id=account.id,
        user_id=account.user_id,
        type=transaction_in.type,
        amount_cents=transaction_in.amount_cents,
        description=transaction_in.description,
        source=transaction_in.source,
        occurred_at=utc_now(),
        created_by_id=current_user.id,
        created_by_name=current_user.name,
    )
    await transaction.create()

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action=f"trust.{transaction_in.type.value}",
        resource_type="trust_transaction",
        resource_id=str(transaction.id),
        summary=(
            f"{current_user.email} recorded a {transaction_in.type.value} of "
            f"{transaction_in.amount_cents / 100:,.2f} on the trust for {account.user_email}"
        ),
        status_code=status.HTTP_201_CREATED,
        metadata={"amount_cents": transaction_in.amount_cents, "source": transaction_in.source},
    )

    return _serialize_transaction(transaction)


async def _sync_linked_contribution(transaction, actor: User, *, voided: bool) -> None:
    """
    Keep a confirmed contribution in step with the ledger entry it created.

    Without this, correcting the entry left the contribution showing the old
    amount, and voiding it left the contribution "confirmed" — still counted in
    the General Fund for money that never arrived.
    """
    if transaction.type != TrustTransactionType.ADDITION:
        return
    contribution = await Contribution.find_one(Contribution.trust_transaction_id == transaction.id)
    if contribution is None or contribution.status != ContributionStatus.CONFIRMED:
        return
    if voided:
        contribution.status = ContributionStatus.REVERSED
        contribution.reversed_at = utc_now()
        contribution.reversed_by_name = actor.name
    else:
        contribution.total_cents = transaction.amount_cents + contribution.general_fund_cents
    await contribution.save()


@router.patch(
    "/accounts/{user_id}/transactions/{transaction_id}",
    response_model=TrustTransactionResponse,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def correct_trust_transaction(
    user_id: str,
    transaction_id: str,
    correction: TrustTransactionCorrection,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Correct a ledger entry that was recorded wrongly.

    Correcting the entry itself is what keeps every total honest. Posting an
    offsetting adjustment instead fixes the remaining balance but leaves
    "lifetime paid in" overstated, because that figure counts what was actually
    contributed, not the net after a correction.

    Drawdown entries cannot be corrected here — they are owned by the approved
    request that created them, and editing one would put the ledger out of step
    with the request it came from.
    """
    if not await _can_manage_trusts(current_user):
        raise HTTPException(status_code=403, detail="Trust management access required")

    transaction, account = await _get_transaction_or_404(user_id, transaction_id)

    if transaction.type == TrustTransactionType.DRAWDOWN:
        raise HTTPException(
            status_code=400,
            detail=(
                "Drawdown entries can't be edited — they belong to an approved request. "
                "Record an adjustment instead if the amount was wrong."
            ),
        )
    if transaction.voided_at is not None:
        raise HTTPException(
            status_code=400, detail="This entry has been voided and can no longer be corrected."
        )

    before = transaction.amount_cents
    transaction.amount_cents = correction.amount_cents_for(transaction.type)
    if correction.description is not None:
        transaction.description = correction.description
    if correction.source is not None:
        transaction.source = correction.source
    await transaction.save()
    await _sync_linked_contribution(transaction, current_user, voided=False)

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="trust.entry_corrected",
        resource_type="trust_transaction",
        resource_id=str(transaction.id),
        summary=(
            f"{current_user.email} corrected a {transaction.type.value} on the trust for "
            f"{account.user_email} from {before / 100:,.2f} to {transaction.amount_cents / 100:,.2f}"
        ),
        metadata={"before_cents": before, "after_cents": transaction.amount_cents},
    )
    return _serialize_transaction(transaction)


@router.delete(
    "/accounts/{user_id}/transactions/{transaction_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def void_trust_transaction(
    user_id: str,
    transaction_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Void a ledger entry that should never have existed.

    The entry is kept and marked voided rather than deleted: it stops counting
    toward every balance, but stays visible in the ledger so a change in the
    numbers always has a visible cause.

    Only additions and adjustments can be voided. An opening balance is
    structural (correct it instead), and a drawdown belongs to its approved
    request.
    """
    if not await _can_manage_trusts(current_user):
        raise HTTPException(status_code=403, detail="Trust management access required")

    transaction, account = await _get_transaction_or_404(user_id, transaction_id)

    if transaction.type == TrustTransactionType.DRAWDOWN:
        raise HTTPException(
            status_code=400,
            detail="Drawdown entries can't be voided — they belong to an approved request.",
        )
    if transaction.type == TrustTransactionType.OPENING_BALANCE:
        raise HTTPException(
            status_code=400,
            detail="The opening balance can't be voided — correct its amount instead.",
        )
    if transaction.voided_at is not None:
        raise HTTPException(status_code=400, detail="This entry has already been voided.")

    amount = transaction.amount_cents
    kind = transaction.type.value
    transaction.voided_at = utc_now()
    transaction.voided_by_id = current_user.id
    transaction.voided_by_name = current_user.name
    # Free the month so a corrected return can be applied again; the
    # description still records which month this entry was for.
    if getattr(transaction, "return_period", None):
        transaction.return_period = None
    await transaction.save()
    await _sync_linked_contribution(transaction, current_user, voided=True)

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="trust.entry_voided",
        resource_type="trust_transaction",
        resource_id=transaction_id,
        summary=(
            f"{current_user.email} voided a {kind} of {amount / 100:,.2f} on the trust for "
            f"{account.user_email}"
        ),
        status_code=status.HTTP_204_NO_CONTENT,
        metadata={"type": kind, "amount_cents": amount},
    )
    return None


async def _get_transaction_or_404(user_id: str, transaction_id: str):
    """Resolve a ledger entry, making sure it really belongs to that user's trust."""
    try:
        target_id = PydanticObjectId(user_id)
        tx_id = PydanticObjectId(transaction_id)
    except Exception as exc:
        raise HTTPException(status_code=404, detail="Ledger entry not found") from exc

    account = await get_account_for_user(target_id)
    if account is None:
        raise HTTPException(status_code=404, detail="Trust account not found")

    transaction = await TrustTransaction.get(tx_id)
    if transaction is None or str(transaction.account_id) != str(account.id):
        raise HTTPException(status_code=404, detail="Ledger entry not found")
    return transaction, account
