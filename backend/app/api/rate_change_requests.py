"""
Rate change request routes.

A trust holder asks for a different monthly rate or weekly hours; someone who
manages trusts approves or declines. Approval writes the requested figures to
the trust — and only those figures — so nothing changes without a decision.
"""

import logging
from typing import List, Optional

from beanie import PydanticObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pymongo.errors import DuplicateKeyError

from app.core.admin_access import AdminAccessScope, get_admin_access_context
from app.core.audit import write_audit_log
from app.core.database import transition_status
from app.core.rate_limit import rate_limit_by_user
from app.core.security import get_current_user
from app.core.time import utc_now
from app.core.trust import get_account_for_user
from app.models.audit_log import AuditLogEventType
from app.models.rate_change_request import (
    RateChangeRequest,
    RateChangeRequestCreate,
    RateChangeRequestResponse,
    RateChangeReview,
    RateChangeStatus,
)
from app.models.user import User, UserRole

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/rate-change-requests", tags=["rate-change-requests"])


async def _can_manage_trusts(user: User) -> bool:
    access = await get_admin_access_context(user)
    return access.is_admin or access.has_any_scope(AdminAccessScope.MANAGE_TRUST_ACCOUNTS)


def change_summary(request: RateChangeRequest) -> str:
    """One line describing what is being asked for, e.g. '$4,000.00/month, 30 hrs/week'."""
    parts = []
    if request.requested_monthly_rate_cents is not None:
        before = (
            f"${request.current_monthly_rate_cents / 100:,.2f}"
            if request.current_monthly_rate_cents is not None
            else "not set"
        )
        parts.append(f"monthly rate {before} → ${request.requested_monthly_rate_cents / 100:,.2f}")
    if request.requested_weekly_hours is not None:
        before = (
            f"{request.current_weekly_hours:g}"
            if request.current_weekly_hours is not None
            else "not set"
        )
        parts.append(f"weekly hours {before} → {request.requested_weekly_hours:g}")
    return "; ".join(parts)


async def _get_or_404(request_id: str) -> RateChangeRequest:
    try:
        object_id = PydanticObjectId(request_id)
    except Exception as exc:
        raise HTTPException(status_code=404, detail="Rate change request not found") from exc
    found = await RateChangeRequest.get(object_id)
    if found is None:
        raise HTTPException(status_code=404, detail="Rate change request not found")
    return found


@router.get("", response_model=List[RateChangeRequestResponse])
async def list_rate_change_requests(
    all_requests: bool = Query(False, alias="all"),
    status_filter: Optional[RateChangeStatus] = Query(None, alias="status"),
    current_user: User = Depends(get_current_user),
):
    """Your own requests, or everyone's for trust managers."""
    if all_requests:
        if not await _can_manage_trusts(current_user):
            raise HTTPException(status_code=403, detail="Trust management access required")
        items = await RateChangeRequest.find_all().to_list()
    else:
        items = await RateChangeRequest.find(RateChangeRequest.user_id == current_user.id).to_list()

    if status_filter is not None:
        items = [r for r in items if r.status == status_filter]
    items.sort(key=lambda r: r.requested_at, reverse=True)
    return [RateChangeRequestResponse.of(r) for r in items]


@router.post(
    "",
    response_model=RateChangeRequestResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def create_rate_change_request(
    payload: RateChangeRequestCreate,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Ask for your agreed monthly rate or weekly hours to change."""
    account = await get_account_for_user(current_user.id)
    if account is None:
        raise HTTPException(status_code=403, detail="You do not have a trust account.")
    if not account.is_active:
        raise HTTPException(status_code=403, detail="Your trust account is closed.")

    current_rate = getattr(account, "monthly_rate_cents", None)
    current_hours = getattr(account, "expected_weekly_hours", None)
    requested_rate = payload.requested_monthly_rate_cents
    requested_hours = payload.requested_weekly_hours
    # Asking for what you already have is a no-op that would still need a
    # decision; refuse it so the queue only holds real changes.
    if (requested_rate is None or requested_rate == current_rate) and (
        requested_hours is None or requested_hours == current_hours
    ):
        raise HTTPException(
            status_code=400, detail="That matches your current figures — nothing would change."
        )

    if await RateChangeRequest.find_one(
        RateChangeRequest.user_id == current_user.id,
        RateChangeRequest.status == RateChangeStatus.PENDING,
    ):
        raise HTTPException(status_code=400, detail="You already have a rate change awaiting a decision.")

    rate_request = RateChangeRequest(
        user_id=current_user.id,
        user_email=current_user.email,
        user_name=current_user.name,
        account_id=account.id,
        current_monthly_rate_cents=current_rate,
        current_weekly_hours=current_hours,
        requested_monthly_rate_cents=requested_rate if requested_rate != current_rate else None,
        requested_weekly_hours=requested_hours if requested_hours != current_hours else None,
        reason=payload.reason,
        status=RateChangeStatus.PENDING,
        requested_at=utc_now(),
    )
    try:
        await rate_request.create()
    except DuplicateKeyError as exc:
        raise HTTPException(
            status_code=400, detail="You already have a rate change awaiting a decision."
        ) from exc

    summary = change_summary(rate_request)
    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="rate_change.requested",
        resource_type="rate_change_request",
        resource_id=str(rate_request.id),
        summary=f"{current_user.email} requested a rate change: {summary}",
        status_code=status.HTTP_201_CREATED,
        metadata={
            "requested_monthly_rate_cents": rate_request.requested_monthly_rate_cents,
            "requested_weekly_hours": rate_request.requested_weekly_hours,
        },
    )

    await _notify_trust_managers(rate_request, current_user, summary)
    return RateChangeRequestResponse.of(rate_request)


async def _notify_trust_managers(rate_request: RateChangeRequest, requester: User, summary: str) -> None:
    from app.core.notifications import fan_out, notify_rate_change_requested

    try:
        candidates = await User.find(User.is_active == True).to_list()  # noqa: E712
    except Exception:
        logger.warning("Could not build rate change recipient list", exc_info=True)
        return

    recipients = [
        candidate for candidate in candidates
        if str(candidate.id) != str(requester.id)
        and (candidate.role == UserRole.ADMIN or await _can_manage_trusts(candidate))
    ]
    await fan_out(
        (
            notify_rate_change_requested(
                admin_user_id=str(candidate.id),
                admin_name=candidate.name,
                admin_email=candidate.email,
                requester_name=requester.name,
                change_summary=summary,
                reason=rate_request.reason,
                notif_pref=getattr(candidate, "notif_rate_change_requested", True),
            )
            for candidate in recipients
        ),
        "rate_change_requested",
    )


@router.post(
    "/{request_id}/review",
    response_model=RateChangeRequestResponse,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def review_rate_change_request(
    request_id: str,
    review_in: RateChangeReview,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Approve (which updates the trust) or decline a rate change."""
    if not await _can_manage_trusts(current_user):
        raise HTTPException(status_code=403, detail="Trust management access required")

    rate_request = await _get_or_404(request_id)
    if rate_request.status != RateChangeStatus.PENDING:
        raise HTTPException(status_code=400, detail="This request has already been decided.")

    # A delegated trust manager setting their own pay is a conflict of
    # interest; only a full administrator may decide their own request.
    if str(rate_request.user_id) == str(current_user.id) and current_user.role != UserRole.ADMIN:
        raise HTTPException(
            status_code=403,
            detail="You cannot decide your own rate change. Another trust manager or an administrator must.",
        )

    approving = review_in.status == RateChangeStatus.APPROVED
    account = None
    if approving:
        account = await get_account_for_user(rate_request.user_id)
        if account is None or not account.is_active:
            raise HTTPException(
                status_code=400,
                detail="That person no longer has an open trust, so the request can only be declined.",
            )

    decision = {
        "status": review_in.status,
        "review_note": review_in.review_note,
        "reviewed_at": utc_now(),
        "reviewed_by_id": current_user.id,
        "reviewed_by_name": current_user.name,
    }
    if not await transition_status(RateChangeRequest, rate_request.id, RateChangeStatus.PENDING, decision):
        raise HTTPException(
            status_code=409,
            detail="This request was just decided or cancelled by someone else. Refresh to see its status.",
        )
    for key, value in decision.items():
        setattr(rate_request, key, value)

    if approving and account is not None:
        if rate_request.requested_monthly_rate_cents is not None:
            account.monthly_rate_cents = rate_request.requested_monthly_rate_cents
        if rate_request.requested_weekly_hours is not None:
            account.expected_weekly_hours = rate_request.requested_weekly_hours
        await account.save()

    summary = change_summary(rate_request)
    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action=f"rate_change.{review_in.status.value}",
        resource_type="rate_change_request",
        resource_id=str(rate_request.id),
        summary=f"{current_user.email} {review_in.status.value} the rate change for {rate_request.user_email}: {summary}",
        metadata={
            "requested_monthly_rate_cents": rate_request.requested_monthly_rate_cents,
            "requested_weekly_hours": rate_request.requested_weekly_hours,
        },
    )

    try:
        requester = await User.get(rate_request.user_id)
        if requester:
            from app.core.notifications import notify_rate_change_reviewed

            await notify_rate_change_reviewed(
                user_id=str(requester.id),
                user_name=requester.name,
                user_email=requester.email,
                approved=approving,
                change_summary=summary,
                review_note=review_in.review_note,
                notif_pref=getattr(requester, "notif_rate_change_reviewed", True),
            )
    except Exception:
        logger.warning("Failed to notify requester about rate change %s", request_id, exc_info=True)

    return RateChangeRequestResponse.of(rate_request)


@router.post(
    "/{request_id}/cancel",
    response_model=RateChangeRequestResponse,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def cancel_rate_change_request(
    request_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Withdraw your own request before anyone has decided it."""
    rate_request = await _get_or_404(request_id)
    if str(rate_request.user_id) != str(current_user.id):
        raise HTTPException(status_code=403, detail="You can only cancel your own request")
    if rate_request.status != RateChangeStatus.PENDING:
        raise HTTPException(status_code=400, detail="Only a request still awaiting a decision can be cancelled.")

    cancellation = {"status": RateChangeStatus.CANCELLED, "reviewed_at": utc_now()}
    if not await transition_status(RateChangeRequest, rate_request.id, RateChangeStatus.PENDING, cancellation):
        raise HTTPException(
            status_code=409,
            detail="This request was decided before it could be cancelled. Refresh to see its status.",
        )
    for key, value in cancellation.items():
        setattr(rate_request, key, value)

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="rate_change.cancelled",
        resource_type="rate_change_request",
        resource_id=str(rate_request.id),
        summary=f"{current_user.email} cancelled their rate change request",
    )
    return RateChangeRequestResponse.of(rate_request)
