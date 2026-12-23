"""
Trust balance computation.

Balances are always derived by summing the ledger, never read from a stored
total, so a balance can never disagree with the transactions that explain it.
"""

import logging
from datetime import datetime, timedelta, timezone
from decimal import ROUND_HALF_UP, Decimal
from typing import Dict, Iterable, List, Optional

from beanie import PydanticObjectId
from pymongo.errors import DuplicateKeyError

from app.core.time import utc_now
from app.models.drawdown_request import DrawdownRequest, DrawdownStatus, requested_amount_cents
from app.models.trust_account import (
    BalanceHistoryPoint,
    MonthlyReturnResult,
    MonthlyReturnSkip,
    OrgTrustSummary,
    TrustAccount,
    TrustBalanceSummary,
    TrustPerformance,
    TrustTransaction,
    TrustTransactionType,
)

logger = logging.getLogger(__name__)


async def get_account_for_user(user_id: PydanticObjectId) -> Optional[TrustAccount]:
    return await TrustAccount.find_one(TrustAccount.user_id == user_id)


async def _pending_drawdown_cents(user_id: PydanticObjectId) -> int:
    """
    Total of the requester's still-undecided drawdowns.

    Salary requests are treated as a single event here, matching how approval
    posts them to the ledger — see the note in post_drawdown_to_ledger.
    """
    pending = await DrawdownRequest.find(
        DrawdownRequest.user_id == user_id,
        DrawdownRequest.status == DrawdownStatus.PENDING,
    ).to_list()
    return sum(requested_amount_cents(d) for d in pending)


def summarize_transactions(
    transactions: Iterable[TrustTransaction], pending_cents: int = 0
) -> TrustBalanceSummary:
    starting = additions = drawdowns = adjustments = returns = 0
    for tx in transactions:
        # Voided entries stay in the ledger for history but never count toward
        # a balance — including "lifetime paid in", which is the figure a
        # mistyped-and-corrected addition would otherwise overstate forever.
        if getattr(tx, "voided_at", None) is not None:
            continue
        if tx.type == TrustTransactionType.OPENING_BALANCE:
            starting += tx.amount_cents
        elif tx.type == TrustTransactionType.ADDITION:
            additions += tx.amount_cents
        elif tx.type == TrustTransactionType.DRAWDOWN:
            drawdowns += tx.amount_cents
        elif tx.type == TrustTransactionType.INVESTMENT_RETURN:
            returns += tx.amount_cents
        else:
            adjustments += tx.amount_cents
    return TrustBalanceSummary.from_cents(
        starting=starting,
        additions=additions,
        drawdowns=drawdowns,
        adjustments=adjustments,
        pending=pending_cents,
        returns=returns,
    )


# ---------------------------------------------------------------------------
# Performance since inception
# ---------------------------------------------------------------------------

# A history longer than this is capped to its most recent months; it only
# feeds a chart, and 50 years of monthly points is already more than it shows.
MAX_HISTORY_MONTHS = 600


def _naive_utc(value: datetime) -> datetime:
    """Compare timestamps on one footing whether or not they carry a timezone."""
    if value.tzinfo is not None:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def _month_key(value: datetime) -> str:
    return f"{value.year:04d}-{value.month:02d}"


def _next_month(year: int, month: int) -> tuple[int, int]:
    return (year + 1, 1) if month == 12 else (year, month + 1)


def month_end(period: str) -> datetime:
    """The last instant of a "YYYY-MM" month, as naive UTC."""
    year, month = (int(part) for part in period.split("-"))
    ny, nm = _next_month(year, month)
    return datetime(ny, nm, 1) - timedelta(microseconds=1)


def compute_performance(
    transactions: Iterable[TrustTransaction],
    inception: Optional[datetime] = None,
    now: Optional[datetime] = None,
) -> TrustPerformance:
    """
    Measure how a trust has performed from its own ledger.

    Each month's return is that month's investment-return entries divided by
    the balance they were earned on — everything up to the last return entry
    of the month, less the returns themselves. Months are then compounded for
    the since-inception figure, which keeps deposits and drawdowns from being
    mistaken for growth.
    """
    now = _naive_utc(now or utc_now())
    entries = sorted(
        (tx for tx in transactions if getattr(tx, "voided_at", None) is None),
        key=lambda tx: _naive_utc(tx.occurred_at),
    )
    if inception is None and entries:
        inception = entries[0].occurred_at
    if inception is None:
        return TrustPerformance()
    inception = _naive_utc(inception)

    # Month-by-month balance history, from the month the trust opened.
    returns_by_month: Dict[str, List[TrustTransaction]] = {}
    for tx in entries:
        if tx.type == TrustTransactionType.INVESTMENT_RETURN:
            returns_by_month.setdefault(_month_key(_naive_utc(tx.occurred_at)), []).append(tx)

    history: List[BalanceHistoryPoint] = []
    year, month = inception.year, inception.month
    running = 0
    index = 0
    while (year, month) <= (now.year, now.month):
        ny, nm = _next_month(year, month)
        boundary = datetime(ny, nm, 1)
        while index < len(entries) and _naive_utc(entries[index].occurred_at) < boundary:
            running += entries[index].amount_cents
            index += 1
        key = f"{year:04d}-{month:02d}"
        history.append(
            BalanceHistoryPoint(
                month=key,
                balance_cents=running,
                returns_cents=sum(tx.amount_cents for tx in returns_by_month.get(key, [])),
            )
        )
        year, month = ny, nm
    history = history[-MAX_HISTORY_MONTHS:]

    # Each month's rate of return, measured against the balance it was earned on.
    monthly_rates: List[float] = []
    for key in sorted(returns_by_month):
        month_returns = returns_by_month[key]
        last_return_at = max(_naive_utc(tx.occurred_at) for tx in month_returns)
        earned = sum(tx.amount_cents for tx in month_returns)
        balance_through = sum(
            tx.amount_cents for tx in entries if _naive_utc(tx.occurred_at) <= last_return_at
        )
        base = balance_through - earned
        if base > 0:
            monthly_rates.append(earned / base)

    total_returns = sum(
        tx.amount_cents for tx in entries if tx.type == TrustTransactionType.INVESTMENT_RETURN
    )
    performance = TrustPerformance(
        inception=inception,
        total_returns_cents=total_returns,
        total_returns=total_returns / 100,
        months_with_returns=len(monthly_rates),
        history=history,
    )
    if monthly_rates:
        compounded = 1.0
        for rate in monthly_rates:
            compounded *= 1.0 + rate
        average = sum(monthly_rates) / len(monthly_rates)
        performance.return_since_inception_percent = round((compounded - 1.0) * 100, 4)
        performance.average_monthly_return_percent = round(average * 100, 4)
        performance.annualised_return_percent = round(annualise_monthly(average) * 100, 4)
    return performance


def annualise_monthly(monthly_rate: float) -> float:
    """Compound a monthly rate (0.01 = 1%) over twelve months."""
    # A month cannot lose more than everything; clamp so a wild manual entry
    # cannot produce a nonsensical negative base for the power.
    return (1.0 + max(monthly_rate, -0.99)) ** 12 - 1.0


async def performance_for_account(account: TrustAccount) -> TrustPerformance:
    transactions = await get_transactions(account.id)
    return compute_performance(transactions, inception=account.created_at)


async def get_transactions(
    account_id: PydanticObjectId, include_voided: bool = True
) -> List[TrustTransaction]:
    """
    Every entry on a trust, newest first.

    Voided entries are returned by default so the ledger can show them struck
    through — they are excluded from the arithmetic, not from the history.
    """
    transactions = await TrustTransaction.find(TrustTransaction.account_id == account_id).to_list()
    if not include_voided:
        transactions = [t for t in transactions if getattr(t, "voided_at", None) is None]
    transactions.sort(key=lambda tx: tx.occurred_at, reverse=True)
    return transactions


async def summarize_account(account: TrustAccount) -> TrustBalanceSummary:
    transactions = await get_transactions(account.id)
    pending = await _pending_drawdown_cents(account.user_id)
    return summarize_transactions(transactions, pending)


async def summarize_accounts(accounts: List[TrustAccount]) -> Dict[str, TrustBalanceSummary]:
    """Summarize many accounts without issuing a query per account."""
    if not accounts:
        return {}

    account_ids = [a.id for a in accounts]
    user_ids = [a.user_id for a in accounts]

    all_tx = await TrustTransaction.find({"account_id": {"$in": account_ids}}).to_list()
    by_account: Dict[str, List[TrustTransaction]] = {}
    for tx in all_tx:
        by_account.setdefault(str(tx.account_id), []).append(tx)

    pending_docs = await DrawdownRequest.find({
        "user_id": {"$in": user_ids},
        "status": DrawdownStatus.PENDING.value,
    }).to_list()
    pending_by_user: Dict[str, int] = {}
    for d in pending_docs:
        key = str(d.user_id)
        pending_by_user[key] = pending_by_user.get(key, 0) + requested_amount_cents(d)

    return {
        str(a.id): summarize_transactions(
            by_account.get(str(a.id), []), pending_by_user.get(str(a.user_id), 0)
        )
        for a in accounts
    }


async def post_drawdown_to_ledger(
    drawdown: DrawdownRequest,
    actor_id: Optional[PydanticObjectId],
    actor_name: Optional[str],
) -> Optional[TrustTransaction]:
    """
    Record an approved drawdown against the requester's trust.

    A salary request states a *monthly* figure but a request is a single event,
    so exactly one deduction is posted per approved request. Recurring payroll
    would need a schedule concept that has not been specified.

    Returns None when the requester has no trust account, or when this request
    has already been posted — approval must stay idempotent so a retry cannot
    deduct twice.
    """
    account = await get_account_for_user(drawdown.user_id)
    if account is None:
        logger.info(
            "Approved drawdown %s has no trust account for user %s — nothing posted to a ledger",
            drawdown.id, drawdown.user_id,
        )
        return None

    existing = await TrustTransaction.find_one(
        TrustTransaction.drawdown_request_id == drawdown.id
    )
    if existing is not None:
        logger.warning("Drawdown %s is already posted to the ledger; skipping", drawdown.id)
        return existing

    amount = requested_amount_cents(drawdown)
    if amount <= 0:
        # Only purchase requests made before purchases carried a cost reach here.
        logger.info("Drawdown %s carries no amount — nothing posted to the ledger", drawdown.id)
        return None

    transaction = TrustTransaction(
        account_id=account.id,
        user_id=drawdown.user_id,
        type=TrustTransactionType.DRAWDOWN,
        amount_cents=-abs(amount),
        description="Approved drawdown request",
        drawdown_request_id=drawdown.id,
        occurred_at=utc_now(),
        created_by_id=actor_id,
        created_by_name=actor_name,
    )
    try:
        await transaction.create()
    except DuplicateKeyError:
        # A concurrent call posted it between our check and our insert; the
        # unique index on drawdown_request_id refused the second deduction.
        return await TrustTransaction.find_one(
            TrustTransaction.drawdown_request_id == drawdown.id
        )
    return transaction


def available_to_draw_cents(summary: TrustBalanceSummary, own_pending_cents: int = 0) -> int:
    """
    What a new or pending request may take without overdrawing the trust.

    Other undecided requests are already spoken for, so they come off too;
    `own_pending_cents` adds back the request being decided, which is itself
    counted among the pending.
    """
    return summary.remaining_cents - summary.pending_drawdown_cents + own_pending_cents


def build_projection(
    starting_cents: int,
    annual_return_percent: float,
    years: int,
    pending_drawdown_cents: int = 0,
    annual_addition_cents: int = 0,
) -> List["ProjectionPoint"]:
    """
    Project a balance forward, one point per year, under three scenarios:
    left alone, after the drawdown being requested, and with a regular yearly
    addition on top.

    Compounding is annual. A zero rate is handled explicitly rather than by the
    annuity formula, which divides by the rate.
    """
    from app.models.trust_account import ProjectionPoint

    rate = annual_return_percent / 100.0
    after_drawdown = starting_cents - pending_drawdown_cents

    points: List[ProjectionPoint] = []
    for year in range(0, years + 1):
        growth = (1.0 + rate) ** year
        no_change = starting_cents * growth
        with_drawdown = after_drawdown * growth
        if rate == 0:
            contributed = annual_addition_cents * year
        else:
            contributed = annual_addition_cents * ((growth - 1.0) / rate)
        points.append(
            ProjectionPoint(
                year=year,
                no_change_cents=int(no_change),
                with_drawdown_cents=int(with_drawdown),
                with_additions_cents=int(no_change + contributed),
            )
        )
    return points


async def project_account(
    account: TrustAccount,
    years: int = 200,
    annual_addition_cents: int = 0,
) -> "TrustProjection":
    """
    Project one person's trust forward.

    The rate is the trust's own average monthly return, annualised, once any
    returns have been recorded — Maxwell's stated basis. Until then the
    administrator's assumed rate stands in, and the response says which it is.
    """
    from app.models.settings import AdminSettings
    from app.models.trust_account import TrustProjection

    summary = await summarize_account(account)
    performance = await performance_for_account(account)

    rate = 0.0
    source = "none"
    if performance.average_monthly_return_percent is not None:
        rate = round(annualise_monthly(performance.average_monthly_return_percent / 100) * 100, 4)
        source = "actual"
    else:
        try:
            settings_doc = await AdminSettings.find_one({"settings_id": "global"})
            if settings_doc is not None:
                rate = float(getattr(settings_doc, "assumed_annual_return_percent", 0.0) or 0.0)
        except Exception:
            logger.warning("Could not read the assumed return; projecting without one", exc_info=True)
        if rate > 0:
            source = "assumed"

    if source == "none":
        # No data and no assumption: say so rather than draw a flat line that
        # reads as a prediction of zero growth.
        return TrustProjection(
            has_assumption=False,
            assumed_annual_return_percent=0.0,
            rate_source="none",
            years=years,
            starting_cents=summary.remaining_cents,
            pending_drawdown_cents=summary.pending_drawdown_cents,
            annual_addition_cents=annual_addition_cents,
            points=[],
        )

    return TrustProjection(
        has_assumption=True,
        assumed_annual_return_percent=rate,
        rate_source=source,
        average_monthly_return_percent=performance.average_monthly_return_percent,
        years=years,
        starting_cents=summary.remaining_cents,
        pending_drawdown_cents=summary.pending_drawdown_cents,
        annual_addition_cents=annual_addition_cents,
        points=build_projection(
            starting_cents=summary.remaining_cents,
            annual_return_percent=rate,
            years=years,
            pending_drawdown_cents=summary.pending_drawdown_cents,
            annual_addition_cents=annual_addition_cents,
        ),
    )


async def summarize_organisation() -> OrgTrustSummary:
    """
    Roll the ledger up across every trust.

    Covers 'how much have we received', 'how much have we deployed', and 'how
    much have we grown it' — the last from recorded investment-return entries.
    """
    accounts = await TrustAccount.find_all().to_list()
    summaries = await summarize_accounts(accounts)

    # The General Fund is money given away out of confirmed contributions, so it
    # is reported separately from what remains in individual trusts.
    from app.models.contribution import Contribution, ContributionStatus

    confirmed = await Contribution.find(
        Contribution.status == ContributionStatus.CONFIRMED
    ).to_list()
    general_fund = sum(c.general_fund_cents for c in confirmed)

    received = sum(s.lifetime_inflow_cents for s in summaries.values())
    deployed = sum(s.total_drawdowns_cents for s in summaries.values())
    remaining = sum(s.remaining_cents for s in summaries.values())
    pending = sum(s.pending_drawdown_cents for s in summaries.values())
    returns = sum(s.total_returns_cents for s in summaries.values())

    return OrgTrustSummary(
        account_count=len(accounts),
        total_returns_cents=returns,
        total_returns=returns / 100,
        general_fund_cents=general_fund,
        general_fund=general_fund / 100,
        total_received_cents=received,
        total_deployed_cents=deployed,
        total_remaining_cents=remaining,
        pending_drawdown_cents=pending,
        total_received=received / 100,
        total_deployed=deployed / 100,
        total_remaining=remaining / 100,
        pending_drawdown=pending / 100,
    )


async def apply_monthly_return(
    period: str,
    return_percent: Decimal,
    actor_id: Optional[PydanticObjectId],
    actor_name: Optional[str],
    note: Optional[str] = None,
    now: Optional[datetime] = None,
) -> MonthlyReturnResult:
    """
    Post one month's investment return to every active trust.

    Each trust earns the percentage on its own balance as it stood at the end
    of that month, so a trust opened mid-way or drawn down earns on what it
    actually held. A month can only be applied once per trust: re-running it
    skips trusts that already have it, which makes a partial failure safe to
    retry. Voiding a trust's return entry frees that month to be applied again.
    """
    period_end = month_end(period)
    now = _naive_utc(now or utc_now())
    if period_end > now:
        raise ValueError("That month has not finished yet, so its return cannot be applied.")

    rate = Decimal(return_percent) / Decimal(100)
    accounts = await TrustAccount.find(TrustAccount.is_active == True).to_list()  # noqa: E712
    accounts.sort(key=lambda a: a.user_name.lower())

    result = MonthlyReturnResult(period=period, return_percent=float(return_percent))
    description = f"Investment return for {period} ({return_percent}%)"
    if note:
        description = f"{description} — {note}"

    for account in accounts:
        created = getattr(account, "created_at", None)
        if created is not None and _naive_utc(created) > period_end:
            result.skipped.append(MonthlyReturnSkip(user_name=account.user_name, reason="Opened after that month"))
            continue

        entries = await get_transactions(account.id, include_voided=False)
        if any(getattr(tx, "return_period", None) == period for tx in entries):
            result.skipped.append(MonthlyReturnSkip(user_name=account.user_name, reason="Already applied"))
            continue

        balance = sum(tx.amount_cents for tx in entries if _naive_utc(tx.occurred_at) <= period_end)
        if balance <= 0:
            result.skipped.append(MonthlyReturnSkip(user_name=account.user_name, reason="No balance to earn on"))
            continue

        amount = int((Decimal(balance) * rate).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        if amount == 0:
            result.skipped.append(MonthlyReturnSkip(user_name=account.user_name, reason="Return rounds to $0.00"))
            continue

        entry = TrustTransaction(
            account_id=account.id,
            user_id=account.user_id,
            type=TrustTransactionType.INVESTMENT_RETURN,
            amount_cents=amount,
            description=description,
            return_period=period,
            occurred_at=period_end,
            created_by_id=actor_id,
            created_by_name=actor_name,
        )
        try:
            await entry.create()
        except DuplicateKeyError:
            # A concurrent run posted this month first; the unique index refused ours.
            result.skipped.append(MonthlyReturnSkip(user_name=account.user_name, reason="Already applied"))
            continue
        result.applied_count += 1
        result.total_cents += amount

    result.total = result.total_cents / 100
    return result
