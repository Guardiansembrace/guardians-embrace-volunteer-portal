"""
Contribution routes.

A trust holder declares money paid into their trust; an administrator confirms
it once the deposit lands. Confirmation is the only thing that moves money —
declaring never changes a balance, so the portal always reflects funds actually
received rather than funds promised.
"""

import logging
from typing import List, Optional

from beanie import PydanticObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from app.core.admin_access import AdminAccessScope, get_admin_access_context
from app.core.audit import write_audit_log
from app.core.database import transition_status
from app.core.rate_limit import rate_limit_by_user
from app.core.security import get_current_user
from app.core.time import utc_now
from app.core.trust import get_account_for_user
from app.models.audit_log import AuditLogEventType
from app.models.contribution import (
    Contribution,
    ContributionCreate,
    ContributionResponse,
    ContributionReview,
    ContributionStatus,
)
from app.models.trust_account import TrustTransaction, TrustTransactionType
from app.models.user import User, UserRole

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/contributions", tags=["contributions"])


async def _can_manage_trusts(user: User) -> bool:
    access = await get_admin_access_context(user)
    return access.is_admin or access.has_any_scope(AdminAccessScope.MANAGE_TRUST_ACCOUNTS)


async def _get_or_404(contribution_id: str) -> Contribution:
    try:
        object_id = PydanticObjectId(contribution_id)
    except Exception as exc:
        raise HTTPException(status_code=404, detail="Contribution not found") from exc
    contribution = await Contribution.get(object_id)
    if contribution is None:
        raise HTTPException(status_code=404, detail="Contribution not found")
    return contribution


@router.get("", response_model=List[ContributionResponse])
async def list_contributions(
    all_contributions: bool = Query(False, alias="all"),
    status_filter: Optional[ContributionStatus] = Query(None, alias="status"),
    current_user: User = Depends(get_current_user),
):
    """Your own declared contributions, or everyone's for trust managers."""
    if all_contributions:
        if not await _can_manage_trusts(current_user):
            raise HTTPException(status_code=403, detail="Trust management access required")
        items = await Contribution.find_all().to_list()
    else:
        items = await Contribution.find(Contribution.user_id == current_user.id).to_list()

    if status_filter is not None:
        items = [c for c in items if c.status == status_filter]
    items.sort(key=lambda c: c.declared_at, reverse=True)
    return [ContributionResponse.of(c) for c in items]


@router.post(
    "",
    response_model=ContributionResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def declare_contribution(
    contribution_in: ContributionCreate,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Tell the portal that a contribution has been paid into your trust.

    This records the intent and nothing more. The balance only moves when an
    administrator confirms the deposit arrived.
    """
    account = await get_account_for_user(current_user.id)
    if account is None:
        raise HTTPException(
            status_code=403,
            detail="You do not have a trust account to contribute to.",
        )
    if not account.is_active:
        raise HTTPException(status_code=403, detail="Your trust account is closed.")

    contribution = Contribution(
        user_id=current_user.id,
        user_email=current_user.email,
        user_name=current_user.name,
        total_cents=contribution_in.total_cents,
        general_fund_cents=contribution_in.general_fund_cents,
        source=contribution_in.source,
        reference=contribution_in.reference,
        note=contribution_in.note,
        contributed_on=contribution_in.contributed_on,
        status=ContributionStatus.PENDING,
        declared_at=utc_now(),
    )
    await contribution.create()

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="contribution.declared",
        resource_type="contribution",
        resource_id=str(contribution.id),
        summary=(
            f"{current_user.email} declared a contribution of "
            f"{contribution.total_cents / 100:,.2f}"
        ),
        status_code=status.HTTP_201_CREATED,
        metadata={
            "total_cents": contribution.total_cents,
            "general_fund_cents": contribution.general_fund_cents,
        },
    )

    await _notify_trust_managers(contribution, current_user)
    return ContributionResponse.of(contribution)


async def _notify_trust_managers(contribution: Contribution, declarer: User) -> None:
    """Let whoever confirms deposits know one is waiting."""
    from app.core.notifications import fan_out, notify_contribution_declared

    try:
        candidates = await User.find(User.is_active == True).to_list()  # noqa: E712
    except Exception:
        logger.warning("Could not build contribution recipient list", exc_info=True)
        return

    recipients = [
        candidate for candidate in candidates
        if str(candidate.id) != str(declarer.id)
        and (candidate.role == UserRole.ADMIN or await _can_manage_trusts(candidate))
    ]
    await fan_out(
        (
            notify_contribution_declared(
                admin_user_id=str(candidate.id),
                admin_name=candidate.name,
                admin_email=candidate.email,
                contributor_name=declarer.name,
                amount_cents=contribution.total_cents,
                contribution_id=str(contribution.id),
                notif_pref=getattr(candidate, "notif_contribution_declared", True),
            )
            for candidate in recipients
        ),
        "contribution_declared",
    )


@router.post(
    "/{contribution_id}/review",
    response_model=ContributionResponse,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def review_contribution(
    contribution_id: str,
    review_in: ContributionReview,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Confirm a contribution arrived, or decline the declaration.

    Confirming posts the trust portion to the ledger. The General Fund portion is
    recorded on the contribution itself and rolled up separately — it is given
    away, so it never lands in the person's own balance.
    """
    if not await _can_manage_trusts(current_user):
        raise HTTPException(status_code=403, detail="Trust management access required")

    contribution = await _get_or_404(contribution_id)
    if contribution.status != ContributionStatus.PENDING:
        raise HTTPException(
            status_code=400, detail="This contribution has already been dealt with."
        )

    confirming = review_in.status == ContributionStatus.CONFIRMED
    account = None
    if confirming:
        account = await get_account_for_user(contribution.user_id)
        if account is None:
            raise HTTPException(
                status_code=400,
                detail="That person no longer has a trust account to credit.",
            )
        if not account.is_active:
            raise HTTPException(
                status_code=400,
                detail="That trust has been closed, so the contribution can only be declined.",
            )

    decision = {
        "status": review_in.status,
        "review_note": review_in.review_note,
        "reviewed_at": utc_now(),
        "reviewed_by_id": current_user.id,
        "reviewed_by_name": current_user.name,
    }
    # Claim atomically so a double click, or two trust managers at once, can
    # never credit the same deposit twice.
    if not await transition_status(Contribution, contribution.id, ContributionStatus.PENDING, decision):
        raise HTTPException(
            status_code=409,
            detail="This contribution was just dealt with by someone else. Refresh to see its status.",
        )
    for key, value in decision.items():
        setattr(contribution, key, value)

    # A zero trust portion is legitimate — the whole contribution may have been
    # given to the General Fund — and simply posts nothing to the ledger.
    if confirming and contribution.trust_cents > 0 and contribution.trust_transaction_id is None:
        entry = None
        try:
            entry = TrustTransaction(
                account_id=account.id,
                user_id=contribution.user_id,
                type=TrustTransactionType.ADDITION,
                amount_cents=contribution.trust_cents,
                description="Confirmed contribution",
                source=contribution.source,
                occurred_at=contribution.contributed_on or utc_now(),
                created_by_id=current_user.id,
                created_by_name=current_user.name,
            )
            await entry.create()
            await Contribution.get_motor_collection().update_one(
                {"_id": contribution.id}, {"$set": {"trust_transaction_id": entry.id}}
            )
            contribution.trust_transaction_id = entry.id
        except Exception as exc:
            logger.exception("Failed to credit confirmed contribution %s", contribution_id)
            # Remove a half-written credit so retrying cannot add the money twice.
            if entry is not None and entry.id is not None:
                try:
                    await entry.delete()
                except Exception:
                    logger.exception("Could not remove partial credit %s", entry.id)
            await transition_status(
                Contribution,
                contribution.id,
                ContributionStatus.CONFIRMED,
                {
                    "status": ContributionStatus.PENDING,
                    "review_note": None,
                    "reviewed_at": None,
                    "reviewed_by_id": None,
                    "reviewed_by_name": None,
                },
            )
            raise HTTPException(
                status_code=500,
                detail=(
                    "The deposit could not be added to the trust, so the contribution has "
                    "been left awaiting confirmation. Please try again."
                ),
            ) from exc

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action=f"contribution.{review_in.status.value}",
        resource_type="contribution",
        resource_id=str(contribution.id),
        summary=(
            f"{current_user.email} {review_in.status.value} the contribution of "
            f"{contribution.total_cents / 100:,.2f} from {contribution.user_email}"
        ),
        metadata={
            "total_cents": contribution.total_cents,
            "general_fund_cents": contribution.general_fund_cents,
            "trust_cents": contribution.trust_cents,
        },
    )

    try:
        contributor = await User.get(contribution.user_id)
        if contributor:
            from app.core.notifications import notify_contribution_reviewed

            await notify_contribution_reviewed(
                user_id=str(contribution.user_id),
                user_name=contributor.name,
                user_email=contributor.email,
                confirmed=review_in.status == ContributionStatus.CONFIRMED,
                amount_cents=contribution.total_cents,
                review_note=review_in.review_note,
                notif_pref=getattr(contributor, "notif_contribution_reviewed", True),
            )
    except Exception:
        logger.warning("Failed to notify contributor for %s", contribution_id, exc_info=True)

    return ContributionResponse.of(contribution)


@router.post(
    "/{contribution_id}/cancel",
    response_model=ContributionResponse,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def cancel_contribution(
    contribution_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Withdraw your own declaration before anyone has confirmed it."""
    contribution = await _get_or_404(contribution_id)

    if str(contribution.user_id) != str(current_user.id):
        raise HTTPException(status_code=403, detail="You can only cancel your own declaration")
    if contribution.status != ContributionStatus.PENDING:
        raise HTTPException(
            status_code=400, detail="Only a contribution still awaiting confirmation can be cancelled."
        )

    cancellation = {"status": ContributionStatus.CANCELLED, "reviewed_at": utc_now()}
    if not await transition_status(
        Contribution, contribution.id, ContributionStatus.PENDING, cancellation
    ):
        raise HTTPException(
            status_code=409,
            detail="This contribution was confirmed before it could be cancelled. Refresh to see its status.",
        )
    for key, value in cancellation.items():
        setattr(contribution, key, value)

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="contribution.cancelled",
        resource_type="contribution",
        resource_id=str(contribution.id),
        summary=f"{current_user.email} cancelled their declared contribution",
        metadata={"total_cents": contribution.total_cents},
    )
    return ContributionResponse.of(contribution)
