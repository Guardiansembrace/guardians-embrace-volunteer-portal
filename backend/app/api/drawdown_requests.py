"""
Trust drawdown request routes.

Volunteers submit drawdown requests; reviewers (admins, or delegates holding the
review_drawdowns scope) approve or decline them. Bank details are stored
encrypted and are only decrypted by the dedicated reveal endpoint, which writes
a security audit log entry on every call.
"""

import hashlib
import logging
import secrets
import uuid
from datetime import timedelta
from typing import List, Optional

from beanie import PydanticObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pymongo.errors import DuplicateKeyError

from app.core.admin_access import AdminAccessScope, get_admin_access_context
from app.core.audit import write_audit_log
from app.core.crypto import DecryptionError, decrypt_value, encrypt_value, last4
from app.core.database import transition_status
from app.core.rate_limit import rate_limit_by_ip, rate_limit_by_user
from app.core.security import get_current_user
from app.core.time import utc_now
from app.models.audit_log import AuditLogEventType
from app.models.drawdown_request import (
    MAX_SECOND_OPINIONS,
    SECOND_OPINION_LABELS,
    SECOND_OPINION_TTL_DAYS,
    DrawdownBankDetailsResponse,
    DrawdownRequest,
    DrawdownRequestCreate,
    DrawdownRequestResponse,
    DrawdownRequestReview,
    DrawdownStatus,
    SecondOpinion,
    SecondOpinionCreate,
    SecondOpinionInviteResult,
    SecondOpinionPublicView,
    SecondOpinionResponse,
    SecondOpinionSubmit,
    requested_amount_cents,
)
from app.models.user import User, UserRole

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/drawdowns", tags=["drawdowns"])
# Reached by invited reviewers through an emailed link, with no portal account.
# The single-use token in the path is the only credential.
second_opinion_router = APIRouter(prefix="/second-opinions", tags=["second-opinions"])


async def _can_review_drawdowns(current_user: User) -> bool:
    access = await get_admin_access_context(current_user)
    return access.is_admin or access.has_any_scope(AdminAccessScope.REVIEW_DRAWDOWNS)


async def _can_approve_own(current_user: User) -> bool:
    """Whether this person may decide their own request (executives)."""
    access = await get_admin_access_context(current_user)
    return access.is_admin or access.has_any_scope(AdminAccessScope.APPROVE_OWN_DRAWDOWN)


def _serialize(drawdown: DrawdownRequest) -> DrawdownRequestResponse:
    """Serialize for API output. Bank numbers are masked — never included in full."""
    return DrawdownRequestResponse(
        id=str(drawdown.id),
        user_id=str(drawdown.user_id),
        user_email=drawdown.user_email,
        user_name=drawdown.user_name,
        spiritual_alignment=drawdown.spiritual_alignment,
        funding_category=drawdown.funding_category,
        salary_amount_cents=drawdown.salary_amount_cents,
        salary_amount=(
            drawdown.salary_amount_cents / 100 if drawdown.salary_amount_cents is not None else None
        ),
        purchase_details=drawdown.purchase_details,
        purchase_amount_cents=getattr(drawdown, "purchase_amount_cents", None),
        purchase_amount=(
            drawdown.purchase_amount_cents / 100
            if getattr(drawdown, "purchase_amount_cents", None) is not None
            else None
        ),
        amount_cents=requested_amount_cents(drawdown),
        routing_number_last4=drawdown.routing_number_last4,
        account_number_last4=drawdown.account_number_last4,
        status=drawdown.status,
        requested_at=drawdown.requested_at,
        reviewed_at=drawdown.reviewed_at,
        reviewed_by_id=str(drawdown.reviewed_by_id) if drawdown.reviewed_by_id else None,
        reviewed_by_name=drawdown.reviewed_by_name,
        review_note=drawdown.review_note,
        self_approved=getattr(drawdown, "self_approved", False),
        second_opinions=[
            SecondOpinionResponse.of(opinion, utc_now())
            for opinion in getattr(drawdown, "second_opinions", None) or []
        ],
    )


async def _get_drawdown_or_404(drawdown_id: str) -> DrawdownRequest:
    try:
        object_id = PydanticObjectId(drawdown_id)
    except Exception as exc:
        raise HTTPException(status_code=404, detail="Drawdown request not found") from exc

    drawdown = await DrawdownRequest.get(object_id)
    if not drawdown:
        raise HTTPException(status_code=404, detail="Drawdown request not found")
    return drawdown


@router.get("", response_model=List[DrawdownRequestResponse])
async def list_drawdown_requests(
    all_requests: bool = Query(
        False,
        alias="all",
        description="Reviewers only — return every user's requests instead of just your own.",
    ),
    status_filter: Optional[DrawdownStatus] = Query(None, alias="status"),
    current_user: User = Depends(get_current_user),
):
    """List the current user's drawdown requests, or all of them for reviewers."""
    if all_requests:
        if not await _can_review_drawdowns(current_user):
            raise HTTPException(status_code=403, detail="Drawdown review access required")
        query = DrawdownRequest.find_all()
    else:
        query = DrawdownRequest.find(DrawdownRequest.user_id == current_user.id)

    drawdowns = await query.to_list()
    if status_filter is not None:
        drawdowns = [d for d in drawdowns if d.status == status_filter]

    drawdowns.sort(key=lambda d: d.requested_at, reverse=True)
    return [_serialize(d) for d in drawdowns]


@router.get("/{drawdown_id}", response_model=DrawdownRequestResponse)
async def get_drawdown_request(
    drawdown_id: str,
    current_user: User = Depends(get_current_user),
):
    """Fetch one drawdown request — the owner or a reviewer only."""
    drawdown = await _get_drawdown_or_404(drawdown_id)
    if str(drawdown.user_id) != str(current_user.id) and not await _can_review_drawdowns(current_user):
        raise HTTPException(status_code=403, detail="Drawdown review access required")
    return _serialize(drawdown)


@router.post(
    "",
    response_model=DrawdownRequestResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit_by_user("drawdown_writes"))],
)
async def create_drawdown_request(
    drawdown_in: DrawdownRequestCreate,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Submit a trust drawdown request and alert reviewers."""
    # The feature is for "people with a trust to request the funds", so holding a
    # trust is the gate — not a role. Whoever manages trusts therefore controls
    # who may request, without a second permission list to keep in step.
    from app.core.trust import available_to_draw_cents, get_account_for_user, summarize_account

    account = await get_account_for_user(current_user.id)
    if account is None:
        raise HTTPException(
            status_code=403,
            detail=(
                "You do not have a trust account, so there are no funds to draw down. "
                "Contact an administrator if you believe you should have one."
            ),
        )
    if not account.is_active:
        raise HTTPException(status_code=403, detail="Your trust account is closed.")

    existing = await DrawdownRequest.find_one(
        DrawdownRequest.user_id == current_user.id,
        DrawdownRequest.status == DrawdownStatus.PENDING,
    )
    if existing:
        raise HTTPException(
            status_code=400,
            detail="You already have a drawdown request awaiting review.",
        )

    requested = drawdown_in.amount_cents
    available = available_to_draw_cents(await summarize_account(account))
    if requested > available:
        raise HTTPException(
            status_code=400,
            detail=(
                f"This request is for ${requested / 100:,.2f}, but your trust has "
                f"${max(available, 0) / 100:,.2f} available to draw."
            ),
        )

    drawdown = DrawdownRequest(
        user_id=current_user.id,
        user_email=current_user.email,
        user_name=current_user.name,
        spiritual_alignment=drawdown_in.spiritual_alignment,
        funding_category=drawdown_in.funding_category,
        salary_amount_cents=drawdown_in.salary_amount_cents,
        purchase_details=drawdown_in.purchase_details,
        purchase_amount_cents=drawdown_in.purchase_amount_cents,
        routing_number_encrypted=encrypt_value(drawdown_in.routing_number),
        routing_number_last4=last4(drawdown_in.routing_number),
        account_number_encrypted=encrypt_value(drawdown_in.account_number),
        account_number_last4=last4(drawdown_in.account_number),
        status=DrawdownStatus.PENDING,
        requested_at=utc_now(),
    )
    try:
        await drawdown.create()
    except DuplicateKeyError as exc:
        # Two submissions raced past the check above; the database allows only
        # one pending request per person.
        raise HTTPException(
            status_code=400,
            detail="You already have a drawdown request awaiting review.",
        ) from exc

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="drawdown.submitted",
        resource_type="drawdown_request",
        resource_id=str(drawdown.id),
        summary=f"{current_user.email} submitted a {drawdown.funding_category.value} drawdown request",
        status_code=status.HTTP_201_CREATED,
        metadata={
            "funding_category": drawdown.funding_category.value,
            "amount_cents": requested,
        },
    )

    await _notify_reviewers(drawdown, current_user)
    return _serialize(drawdown)


async def _notify_reviewers(drawdown: DrawdownRequest, requester: User) -> None:
    """Alert every admin and review-scoped delegate that a request is waiting."""
    from app.core.notifications import fan_out, notify_drawdown_request_received

    recipients: list[User] = []
    try:
        candidates = await User.find(User.is_active == True).to_list()  # noqa: E712
        for candidate in candidates:
            is_requester = str(candidate.id) == str(requester.id)
            can_review = candidate.role == UserRole.ADMIN or await _can_review_drawdowns(candidate)
            if not can_review:
                continue
            # Normally we don't tell people about their own request. The exception
            # is someone who may decide it themselves — for them it is a task to
            # action, and in a small team they may be the only reviewer, in which
            # case skipping them means the request is never announced to anyone.
            if is_requester and not await _can_approve_own(candidate):
                continue
            recipients.append(candidate)
    except Exception:
        logger.warning("Failed to build drawdown reviewer recipient list", exc_info=True)

    await fan_out(
        (
            notify_drawdown_request_received(
                admin_user_id=str(recipient.id),
                admin_name=recipient.name,
                admin_email=recipient.email,
                requester_name=requester.name,
                funding_category=drawdown.funding_category.value,
                amount_cents=requested_amount_cents(drawdown) or None,
                drawdown_id=str(drawdown.id),
                notif_pref=recipient.notif_drawdown_request_received,
            )
            for recipient in recipients
        ),
        "drawdown_request_received",
    )


async def _check_trust_can_cover(drawdown: DrawdownRequest) -> None:
    """
    Refuse an approval the trust cannot pay for.

    The balance can change between request and review — a correction, another
    deduction, the trust being closed — so it is checked again at the moment
    the money would actually move.
    """
    from app.core.trust import available_to_draw_cents, get_account_for_user, summarize_account

    amount = requested_amount_cents(drawdown)
    if amount <= 0:
        return
    account = await get_account_for_user(drawdown.user_id)
    if account is None:
        raise HTTPException(
            status_code=400,
            detail="This person no longer has a trust account, so the request can only be declined.",
        )
    if not account.is_active:
        raise HTTPException(
            status_code=400,
            detail="This trust has been closed, so the request can only be declined.",
        )
    available = available_to_draw_cents(await summarize_account(account), own_pending_cents=amount)
    if amount > available:
        raise HTTPException(
            status_code=400,
            detail=(
                f"This request is for ${amount / 100:,.2f}, but the trust only has "
                f"${max(available, 0) / 100:,.2f} available. Decline it, or record the "
                "missing funds before approving."
            ),
        )


@router.patch(
    "/{drawdown_id}",
    response_model=DrawdownRequestResponse,
    dependencies=[Depends(rate_limit_by_user("drawdown_writes"))],
)
async def review_drawdown_request(
    drawdown_id: str,
    review_in: DrawdownRequestReview,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Approve or decline a drawdown request."""
    if not await _can_review_drawdowns(current_user):
        raise HTTPException(status_code=403, detail="Drawdown review access required")

    drawdown = await _get_drawdown_or_404(drawdown_id)

    # Deciding your own request is permitted for executives, but it is never
    # silent: it needs the explicit scope, a written justification, and the
    # record carries a permanent self-approved stamp.
    is_self_review = str(drawdown.user_id) == str(current_user.id)
    if is_self_review:
        if not await _can_approve_own(current_user):
            raise HTTPException(
                status_code=403,
                detail=(
                    "You cannot review your own drawdown request. An administrator can grant "
                    "the 'Approve own drawdowns' permission if you need to decide your own."
                ),
            )
        if not review_in.review_note:
            raise HTTPException(
                status_code=400,
                detail=(
                    "Deciding your own request requires a note explaining the decision. "
                    "It is recorded against the request."
                ),
            )

    if drawdown.status != DrawdownStatus.PENDING:
        raise HTTPException(status_code=400, detail="Drawdown request has already been reviewed")

    approving = review_in.status == DrawdownStatus.APPROVED
    if approving:
        await _check_trust_can_cover(drawdown)

    decision = {
        "status": review_in.status,
        "review_note": review_in.review_note,
        "self_approved": is_self_review,
        "reviewed_at": utc_now(),
        "reviewed_by_id": current_user.id,
        "reviewed_by_name": current_user.name,
    }
    # Claim the request atomically: if a second reviewer, or the requester
    # cancelling, got there first, this matches nothing and we stop.
    if not await transition_status(DrawdownRequest, drawdown.id, DrawdownStatus.PENDING, decision):
        raise HTTPException(
            status_code=409,
            detail="This request was just reviewed or cancelled by someone else. Refresh to see its status.",
        )
    for key, value in decision.items():
        setattr(drawdown, key, value)

    # An approved drawdown becomes a deduction on the requester's trust ledger.
    # If that fails the approval is rolled back, so a request can never show as
    # approved while the money it released is missing from the balance.
    if approving:
        from app.core.trust import post_drawdown_to_ledger

        try:
            await post_drawdown_to_ledger(drawdown, current_user.id, current_user.name)
        except Exception as exc:
            logger.exception("Failed to post approved drawdown %s to the trust ledger", drawdown_id)
            await transition_status(
                DrawdownRequest,
                drawdown.id,
                DrawdownStatus.APPROVED,
                {
                    "status": DrawdownStatus.PENDING,
                    "review_note": None,
                    "self_approved": False,
                    "reviewed_at": None,
                    "reviewed_by_id": None,
                    "reviewed_by_name": None,
                },
            )
            raise HTTPException(
                status_code=500,
                detail=(
                    "The approval could not be recorded on the trust ledger, so the request "
                    "has been left pending. Please try again."
                ),
            ) from exc

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action=f"drawdown.{review_in.status.value}",
        resource_type="drawdown_request",
        resource_id=str(drawdown.id),
        summary=(
            f"{current_user.email} {review_in.status.value} the drawdown request "
            f"from {drawdown.user_email}"
        ),
        metadata={
            "funding_category": drawdown.funding_category.value,
            "amount_cents": requested_amount_cents(drawdown),
            "self_approved": is_self_review,
        },
    )

    try:
        requester = await User.get(drawdown.user_id)
        if requester:
            from app.core.notifications import notify_drawdown_request_reviewed

            await notify_drawdown_request_reviewed(
                requester_user_id=str(drawdown.user_id),
                requester_name=requester.name,
                requester_email=requester.email,
                approved=review_in.status == DrawdownStatus.APPROVED,
                review_note=review_in.review_note,
                drawdown_id=str(drawdown.id),
                notif_pref=requester.notif_drawdown_request_reviewed,
            )
    except Exception:
        logger.warning(
            "Failed to send drawdown_request_reviewed notification for %s", drawdown_id, exc_info=True
        )

    return _serialize(drawdown)


@router.get("/{drawdown_id}/bank-details", response_model=DrawdownBankDetailsResponse)
async def reveal_drawdown_bank_details(
    drawdown_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Decrypt and return the full routing and account numbers.

    Reviewer-only, and every call is written to the security audit log — this is
    the sole path by which plaintext banking data leaves the database.
    """
    if not await _can_review_drawdowns(current_user):
        raise HTTPException(status_code=403, detail="Drawdown review access required")

    drawdown = await _get_drawdown_or_404(drawdown_id)

    try:
        routing_number = decrypt_value(drawdown.routing_number_encrypted)
        account_number = decrypt_value(drawdown.account_number_encrypted)
    except DecryptionError as exc:
        logger.error("Failed to decrypt bank details for drawdown %s", drawdown_id, exc_info=True)
        raise HTTPException(
            status_code=500,
            detail="Bank details could not be decrypted — the field encryption key may have changed.",
        ) from exc

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="drawdown.bank_details_revealed",
        resource_type="drawdown_request",
        resource_id=str(drawdown.id),
        summary=(
            f"{current_user.email} revealed bank details on the drawdown request "
            f"from {drawdown.user_email}"
        ),
        metadata={
            "routing_number_last4": drawdown.routing_number_last4,
            "account_number_last4": drawdown.account_number_last4,
        },
    )

    return DrawdownBankDetailsResponse(
        id=str(drawdown.id),
        routing_number=routing_number,
        account_number=account_number,
    )


@router.post(
    "/{drawdown_id}/cancel",
    response_model=DrawdownRequestResponse,
    dependencies=[Depends(rate_limit_by_user("drawdown_writes"))],
)
async def cancel_drawdown_request(
    drawdown_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Withdraw your own request before anyone has decided it.

    Cancelling is deliberately distinct from declining: it records that the
    requester changed their mind, not that a reviewer refused them. Only a
    pending request can be withdrawn, so a decision can never be undone this way.
    """
    drawdown = await _get_drawdown_or_404(drawdown_id)

    if str(drawdown.user_id) != str(current_user.id):
        raise HTTPException(status_code=403, detail="You can only cancel your own request")
    if drawdown.status != DrawdownStatus.PENDING:
        raise HTTPException(
            status_code=400,
            detail="Only a request that is still awaiting review can be cancelled.",
        )

    cancellation = {"status": DrawdownStatus.CANCELLED, "reviewed_at": utc_now()}
    if not await transition_status(DrawdownRequest, drawdown.id, DrawdownStatus.PENDING, cancellation):
        raise HTTPException(
            status_code=409,
            detail="This request was reviewed before it could be cancelled. Refresh to see its status.",
        )
    for key, value in cancellation.items():
        setattr(drawdown, key, value)

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="drawdown.cancelled",
        resource_type="drawdown_request",
        resource_id=str(drawdown.id),
        summary=f"{current_user.email} cancelled their own drawdown request",
        metadata={"funding_category": drawdown.funding_category.value},
    )
    return _serialize(drawdown)


# ---------------------------------------------------------------------------
# Second opinions
#
# Maxwell asked to "choose who to review it with even if they are outside the
# organization". Anyone can be invited by email; they get a single-use link to
# record whether they support the request. Their opinion is advice shown to the
# decider — the approve/decline decision and its permissions are unchanged.
# ---------------------------------------------------------------------------

def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _request_summary(drawdown: DrawdownRequest) -> str:
    amount = requested_amount_cents(drawdown)
    label = "Salary" if drawdown.funding_category.value == "salary" else "Purchase"
    return f"{label}, ${amount / 100:,.2f}" if amount else label


async def _can_manage_second_opinions(drawdown: DrawdownRequest, user: User) -> bool:
    """The requester chooses who to consult; reviewers may consult too."""
    return str(drawdown.user_id) == str(user.id) or await _can_review_drawdowns(user)


@router.post(
    "/{drawdown_id}/second-opinions",
    response_model=SecondOpinionInviteResult,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit_by_user("drawdown_writes"))],
)
async def invite_second_opinion(
    drawdown_id: str,
    payload: SecondOpinionCreate,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Ask someone — inside or outside the organisation — for a second opinion."""
    from app.core.config import get_settings
    from app.core.notifications import send_second_opinion_invite

    drawdown = await _get_drawdown_or_404(drawdown_id)
    if not await _can_manage_second_opinions(drawdown, current_user):
        raise HTTPException(status_code=403, detail="Only the requester or a reviewer can ask for a second opinion")
    if drawdown.status != DrawdownStatus.PENDING:
        raise HTTPException(status_code=400, detail="Second opinions can only be asked for while a request is pending.")

    email = str(payload.reviewer_email).lower()
    if email == str(drawdown.user_email).lower():
        raise HTTPException(status_code=400, detail="The requester can't give a second opinion on their own request.")

    now = utc_now()
    opinions = list(getattr(drawdown, "second_opinions", None) or [])
    open_invites = [
        o for o in opinions if o.responded_at is None and o.revoked_at is None and o.expires_at > now
    ]
    if any(str(o.reviewer_email).lower() == email for o in open_invites):
        raise HTTPException(status_code=400, detail="That person has already been asked and hasn't replied yet.")
    if len(open_invites) >= MAX_SECOND_OPINIONS:
        raise HTTPException(
            status_code=400,
            detail=f"At most {MAX_SECOND_OPINIONS} invitations can be open at once. Revoke one first.",
        )

    token = secrets.token_urlsafe(32)
    opinion = SecondOpinion(
        id=uuid.uuid4().hex,
        reviewer_name=payload.reviewer_name,
        reviewer_email=email,
        token_hash=_hash_token(token),
        message=payload.message,
        invited_by_id=current_user.id,
        invited_by_name=current_user.name,
        invited_at=now,
        expires_at=now + timedelta(days=SECOND_OPINION_TTL_DAYS),
    )
    # $push rather than save(), so two invitations sent at once don't overwrite
    # each other, and so this can't clobber a concurrent status change.
    await DrawdownRequest.get_motor_collection().update_one(
        {"_id": drawdown.id}, {"$push": {"second_opinions": opinion.model_dump()}}
    )

    email_sent = await send_second_opinion_invite(
        reviewer_name=opinion.reviewer_name,
        reviewer_email=email,
        requester_name=drawdown.user_name,
        invited_by_name=current_user.name,
        request_summary=_request_summary(drawdown),
        message=payload.message,
        token=token,
        expires_on=f"{opinion.expires_at:%B} {opinion.expires_at.day}, {opinion.expires_at.year}",
    )

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="drawdown.second_opinion_requested",
        resource_type="drawdown_request",
        resource_id=str(drawdown.id),
        summary=(
            f"{current_user.email} asked {email} for a second opinion on the drawdown request "
            f"from {drawdown.user_email}"
        ),
        status_code=status.HTTP_201_CREATED,
        metadata={"opinion_id": opinion.id, "email_sent": email_sent},
    )

    review_url = None
    if not email_sent:
        # With no email configured the link would otherwise be lost; hand it to
        # the inviter once so they can pass it on themselves.
        review_url = f"{get_settings().frontend_url}/second-opinion/{token}"
    return SecondOpinionInviteResult(
        opinion=SecondOpinionResponse.of(opinion, now), email_sent=email_sent, review_url=review_url
    )


@router.delete(
    "/{drawdown_id}/second-opinions/{opinion_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(rate_limit_by_user("drawdown_writes"))],
)
async def revoke_second_opinion(
    drawdown_id: str,
    opinion_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Withdraw an invitation that hasn't been answered, killing its link."""
    drawdown = await _get_drawdown_or_404(drawdown_id)
    if not await _can_manage_second_opinions(drawdown, current_user):
        raise HTTPException(status_code=403, detail="Only the requester or a reviewer can revoke an invitation")

    result = await DrawdownRequest.get_motor_collection().update_one(
        {
            "_id": drawdown.id,
            "second_opinions": {"$elemMatch": {"id": opinion_id, "responded_at": None, "revoked_at": None}},
        },
        {"$set": {"second_opinions.$.revoked_at": utc_now()}},
    )
    if result.matched_count == 0:
        raise HTTPException(
            status_code=400, detail="That invitation has already been answered or withdrawn."
        )

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.SECURITY,
        action="drawdown.second_opinion_revoked",
        resource_type="drawdown_request",
        resource_id=str(drawdown.id),
        summary=f"{current_user.email} withdrew a second-opinion invitation on the request from {drawdown.user_email}",
        status_code=status.HTTP_204_NO_CONTENT,
        metadata={"opinion_id": opinion_id},
    )
    return None


async def _find_by_token(token: str) -> tuple[DrawdownRequest, SecondOpinion]:
    # Tokens are long and random; anything shaped otherwise is not worth a query.
    if not token or len(token) < 20 or len(token) > 200:
        raise HTTPException(status_code=404, detail="This link is not valid.")
    token_hash = _hash_token(token)
    drawdown = await DrawdownRequest.find_one({"second_opinions.token_hash": token_hash})
    if drawdown is None:
        raise HTTPException(status_code=404, detail="This link is not valid.")
    for opinion in drawdown.second_opinions:
        if secrets.compare_digest(opinion.token_hash, token_hash):
            return drawdown, opinion
    raise HTTPException(status_code=404, detail="This link is not valid.")


def _public_view(drawdown: DrawdownRequest, opinion: SecondOpinion) -> SecondOpinionPublicView:
    state = SecondOpinionResponse.of(opinion, utc_now()).state
    return SecondOpinionPublicView(
        reviewer_name=opinion.reviewer_name,
        invited_by_name=opinion.invited_by_name,
        message=opinion.message,
        requester_name=drawdown.user_name,
        funding_category=drawdown.funding_category,
        amount_cents=requested_amount_cents(drawdown),
        purchase_details=drawdown.purchase_details,
        spiritual_alignment=drawdown.spiritual_alignment,
        requested_at=drawdown.requested_at,
        request_status=drawdown.status,
        expires_at=opinion.expires_at,
        state=state,
        verdict=opinion.verdict,
        comment=opinion.comment,
        responded_at=opinion.responded_at,
    )


@second_opinion_router.get(
    "/{token}",
    response_model=SecondOpinionPublicView,
    dependencies=[Depends(rate_limit_by_ip("second_opinion_public"))],
)
async def view_second_opinion(token: str):
    """What the invited reviewer sees. No bank details, no balance."""
    drawdown, opinion = await _find_by_token(token)
    if opinion.revoked_at is not None:
        raise HTTPException(status_code=410, detail="This invitation has been withdrawn.")
    return _public_view(drawdown, opinion)


@second_opinion_router.post(
    "/{token}",
    response_model=SecondOpinionPublicView,
    dependencies=[Depends(rate_limit_by_ip("second_opinion_public"))],
)
async def submit_second_opinion(token: str, payload: SecondOpinionSubmit, request: Request):
    """Record the invited reviewer's opinion. Each link can be used once."""
    drawdown, opinion = await _find_by_token(token)
    now = utc_now()
    if opinion.revoked_at is not None:
        raise HTTPException(status_code=410, detail="This invitation has been withdrawn.")
    if opinion.responded_at is not None:
        raise HTTPException(status_code=409, detail="An opinion has already been recorded with this link.")
    if opinion.expires_at <= now:
        raise HTTPException(status_code=410, detail="This invitation has expired.")
    if drawdown.status != DrawdownStatus.PENDING:
        raise HTTPException(status_code=409, detail="This request has already been decided, so no opinion is needed.")

    # One conditional update: a double submit, or a revoke/decision landing at
    # the same moment, matches nothing and is refused.
    result = await DrawdownRequest.get_motor_collection().update_one(
        {
            "_id": drawdown.id,
            "status": DrawdownStatus.PENDING.value,
            "second_opinions": {
                "$elemMatch": {
                    "id": opinion.id,
                    "responded_at": None,
                    "revoked_at": None,
                    "expires_at": {"$gt": now},
                }
            },
        },
        {
            "$set": {
                "second_opinions.$.verdict": payload.verdict.value,
                "second_opinions.$.comment": payload.comment,
                "second_opinions.$.responded_at": now,
            }
        },
    )
    if result.matched_count == 0:
        raise HTTPException(
            status_code=409, detail="This invitation can no longer be answered. It may have just been used or withdrawn."
        )
    opinion.verdict = payload.verdict
    opinion.comment = payload.comment
    opinion.responded_at = now

    verdict_label = SECOND_OPINION_LABELS[payload.verdict]
    await write_audit_log(
        request=request,
        actor=None,
        event_type=AuditLogEventType.SECURITY,
        action="drawdown.second_opinion_given",
        resource_type="drawdown_request",
        resource_id=str(drawdown.id),
        summary=f"{opinion.reviewer_email} gave a second opinion ({verdict_label}) on the request from {drawdown.user_email}",
        metadata={"opinion_id": opinion.id, "verdict": payload.verdict.value},
    )

    await _notify_second_opinion_given(drawdown, opinion, verdict_label)
    return _public_view(drawdown, opinion)


async def _notify_second_opinion_given(
    drawdown: DrawdownRequest, opinion: SecondOpinion, verdict_label: str
) -> None:
    """Tell the requester and whoever sent the invitation (once each)."""
    from app.core.notifications import fan_out, notify_second_opinion_responded

    recipient_ids = {str(drawdown.user_id)}
    if opinion.invited_by_id is not None:
        recipient_ids.add(str(opinion.invited_by_id))

    sends = []
    for recipient_id in recipient_ids:
        try:
            recipient = await User.get(PydanticObjectId(recipient_id))
        except Exception:
            recipient = None
        if recipient is None:
            continue
        is_requester = recipient_id == str(drawdown.user_id)
        link = f"/drawdowns/{drawdown.id}" if is_requester else f"/admin/drawdowns?request={drawdown.id}"
        sends.append(
            notify_second_opinion_responded(
                recipient_user_id=recipient_id,
                recipient_name=recipient.name,
                recipient_email=recipient.email,
                reviewer_name=opinion.reviewer_name,
                verdict_label=verdict_label,
                comment=opinion.comment,
                link=link,
                notif_pref=getattr(recipient, "notif_second_opinion_responded", True),
            )
        )
    await fan_out(sends, "second_opinion_responded")
