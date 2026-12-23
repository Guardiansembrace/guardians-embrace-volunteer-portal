"""
Helpers for creating in-app notifications and sending notification emails.
Email sends run inline (awaited) so they are guaranteed to complete before the
Lambda container is frozen — asyncio.create_task cannot be relied on in Lambda.
"""

import asyncio
import logging
from typing import Awaitable, Iterable, Optional

from app.core.config import get_settings
from app.core.email import (
    build_account_status_html,
    build_admin_comment_html,
    build_contribution_declared_html,
    build_contribution_reviewed_html,
    build_drawdown_received_html,
    build_drawdown_reviewed_html,
    build_join_request_received_html,
    build_join_request_reviewed_html,
    build_member_added_html,
    build_member_removed_html,
    build_rate_change_requested_html,
    build_rate_change_reviewed_html,
    build_role_changed_html,
    build_second_opinion_invite_html,
    build_second_opinion_responded_html,
    build_submission_reviewed_html,
    build_work_item_assigned_html,
    is_email_configured,
    send_email,
)
from app.models.notification import Notification, NotificationType

logger = logging.getLogger(__name__)


async def _send_email_inline(to_email: str, subject: str, html: str) -> None:
    """Send one email synchronously — errors are logged, not raised."""
    try:
        # smtplib blocks; running it on a worker thread keeps the event loop free
        # for other requests, and lets fan_out send several emails at once.
        result = await asyncio.to_thread(send_email, [to_email], subject, html)
        if not result.get("success"):
            logger.warning("Notification email to %s failed: %s", to_email, result.get("errors"))
    except Exception:
        logger.exception("Unexpected error sending notification email to %s", to_email)


async def _is_active_user(user_id: str) -> bool:
    """True unless the user is known to be deactivated; lookup failures fail open."""
    try:
        from bson import ObjectId

        from app.models.user import User

        user = await User.get(ObjectId(user_id))
    except Exception:
        return True
    return user is None or bool(getattr(user, "is_active", True))


async def fan_out(sends: Iterable[Awaitable[None]], label: str) -> None:
    """
    Deliver several notifications concurrently, so a page waits for the slowest
    email rather than the sum of them. One failure never blocks the others.
    """
    results = await asyncio.gather(*sends, return_exceptions=True)
    for result in results:
        if isinstance(result, Exception):
            logger.warning("Failed to deliver a %s notification", label, exc_info=result)


async def create_notification(
    user_id: str,
    notif_type: NotificationType,
    title: str,
    body: str,
    link: Optional[str] = None,
) -> Optional[Notification]:
    # A deactivated person cannot sign in to see the bell, so an in-app entry
    # would only sit unread forever. Email, sent separately, still reaches them.
    if not await _is_active_user(user_id):
        logger.info("Skipping in-app notification for inactive user %s (%s)", user_id, notif_type)
        return None
    notif = Notification(
        user_id=user_id,
        type=notif_type,
        title=title,
        body=body,
        link=link,
    )
    await notif.insert()
    logger.info("Notification created: id=%s user_id=%s type=%s", notif.id, user_id, notif_type)
    return notif


async def notify_submission_reviewed(
    submission_user_id: str,
    submission_user_name: str,
    submission_user_email: str,
    week_id: str,
    submission_id: str,
    admin_notes: Optional[str],
    notif_pref: bool,
) -> None:
    """Notify a volunteer that their submission was reviewed."""
    link = f"/submissions/{submission_id}"
    title = f"Submission reviewed — {week_id}"
    body = admin_notes or "Your submission has been reviewed."

    await create_notification(
        user_id=submission_user_id,
        notif_type=NotificationType.SUBMISSION_REVIEWED,
        title=title,
        body=body,
        link=link,
    )

    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_submission_reviewed_html(
            volunteer_name=submission_user_name,
            week_id=week_id,
            admin_notes=admin_notes,
            portal_url=settings.frontend_url,
            submission_id=submission_id,
        )
        await _send_email_inline(
            submission_user_email,
            f"Your submission for {week_id} has been reviewed",
            html,
        )


async def notify_admin_comment(
    submission_user_id: str,
    submission_user_name: str,
    submission_user_email: str,
    commenter_name: str,
    week_id: str,
    submission_id: str,
    comment_preview: str,
    notif_pref: bool,
) -> None:
    """Notify a volunteer that an admin left a comment on their submission."""
    link = f"/submissions/{submission_id}"
    title = f"{commenter_name} commented on your submission"
    body = comment_preview[:120] + ("…" if len(comment_preview) > 120 else "")

    await create_notification(
        user_id=submission_user_id,
        notif_type=NotificationType.ADMIN_COMMENT,
        title=title,
        body=body,
        link=link,
    )

    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_admin_comment_html(
            volunteer_name=submission_user_name,
            commenter_name=commenter_name,
            week_id=week_id,
            comment_preview=comment_preview,
            portal_url=settings.frontend_url,
            submission_id=submission_id,
        )
        await _send_email_inline(
            submission_user_email,
            f"{commenter_name} commented on your submission",
            html,
        )


async def notify_join_request_reviewed(
    requester_user_id: str,
    requester_name: str,
    requester_email: str,
    project_name: str,
    project_id: str,
    approved: bool,
    notif_pref: bool,
    request_type: str = "access",
) -> None:
    """Notify a volunteer that their access/lead/delete request was reviewed."""
    status_label = "approved" if approved else "declined"
    # Phrase the request by type so leadership and deletion requests don't read
    # as "request to join".
    action = {"access": "join", "lead": "lead", "delete": "delete"}.get(request_type, "join")
    kind_label = {"access": "Join", "lead": "Leadership", "delete": "Deletion"}.get(request_type, "Join")
    link = f"/projects/{project_id}"
    title = f"{kind_label} request {status_label} — {project_name}"
    body = (
        f"Your request to {action} {project_name} was {status_label}."
        if approved
        else f"Your request to {action} {project_name} was not approved."
    )

    await create_notification(
        user_id=requester_user_id,
        notif_type=NotificationType.JOIN_REQUEST_REVIEWED,
        title=title,
        body=body,
        link=link,
    )

    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_join_request_reviewed_html(
            volunteer_name=requester_name,
            project_name=project_name,
            approved=approved,
            portal_url=settings.frontend_url,
            project_id=project_id,
            request_type=request_type,
        )
        await _send_email_inline(
            requester_email,
            f"Your join request for {project_name} was {status_label}",
            html,
        )


async def notify_join_request_received(
    admin_user_id: str,
    admin_name: str,
    admin_email: str,
    requester_name: str,
    project_name: str,
    project_id: str,
    request_type: str,
    join_request_id: str,
    notif_pref: bool,
) -> None:
    """Notify an admin/manager that a new join request was submitted."""
    # Deep-link to the project board's Requests tab where the pending-requests
    # panel lives (there is no standalone /join-requests route).
    link = f"/projects/{project_id}?tab=requests"
    title = f"New {request_type} request for {project_name}"
    body = f"{requester_name} has requested {request_type} access to {project_name}."

    await create_notification(
        user_id=admin_user_id,
        notif_type=NotificationType.JOIN_REQUEST_RECEIVED,
        title=title,
        body=body,
        link=link,
    )

    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_join_request_received_html(
            admin_name=admin_name,
            requester_name=requester_name,
            project_name=project_name,
            request_type=request_type,
            portal_url=settings.frontend_url,
            project_id=project_id,
        )
        await _send_email_inline(
            admin_email,
            f"New join request for {project_name} from {requester_name}",
            html,
        )


async def notify_member_added(
    user_id: str,
    user_name: str,
    user_email: str,
    project_name: str,
    project_id: str,
    added_by_name: str,
    notif_pref: bool,
) -> None:
    await create_notification(
        user_id=user_id,
        notif_type=NotificationType.MEMBER_ADDED,
        title=f"Added to project — {project_name}",
        body=f"{added_by_name} added you to {project_name}.",
        link=f"/projects/{project_id}",
    )
    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_member_added_html(
            member_name=user_name,
            project_name=project_name,
            project_id=project_id,
            added_by_name=added_by_name,
            portal_url=settings.frontend_url,
        )
        await _send_email_inline(user_email, f"You've been added to {project_name}", html)


async def notify_member_removed(
    user_id: str,
    user_name: str,
    user_email: str,
    project_name: str,
    removed_by_name: str,
    notif_pref: bool,
) -> None:
    await create_notification(
        user_id=user_id,
        notif_type=NotificationType.MEMBER_REMOVED,
        title=f"Removed from project — {project_name}",
        body=f"{removed_by_name} removed you from {project_name}.",
        link="/projects",
    )
    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_member_removed_html(
            member_name=user_name,
            project_name=project_name,
            removed_by_name=removed_by_name,
            portal_url=settings.frontend_url,
        )
        await _send_email_inline(user_email, f"You've been removed from {project_name}", html)


async def notify_work_item_assigned(
    user_id: str,
    user_name: str,
    user_email: str,
    work_item_title: str,
    project_name: str,
    project_id: str,
    assigned_by_name: str,
    notif_pref: bool,
) -> None:
    await create_notification(
        user_id=user_id,
        notif_type=NotificationType.WORK_ITEM_ASSIGNED,
        title=f"Work item assigned — {work_item_title}",
        body=f"{assigned_by_name} assigned you to '{work_item_title}' in {project_name}.",
        link=f"/projects/{project_id}",
    )
    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_work_item_assigned_html(
            assignee_name=user_name,
            work_item_title=work_item_title,
            project_name=project_name,
            project_id=project_id,
            assigned_by_name=assigned_by_name,
            portal_url=settings.frontend_url,
        )
        await _send_email_inline(user_email, f"Work item assigned: {work_item_title}", html)


async def notify_work_item_status_changed(
    user_id: str,
    user_name: str,
    user_email: str,
    work_item_title: str,
    project_name: str,
    project_id: str,
    new_status: str,
    changed_by_name: str,
    notif_pref: bool,
) -> None:
    status_label = new_status.replace("_", " ").title()
    await create_notification(
        user_id=user_id,
        notif_type=NotificationType.WORK_ITEM_STATUS_CHANGED,
        title=f"Work item status changed — {work_item_title}",
        body=f"{changed_by_name} moved '{work_item_title}' to {status_label} in {project_name}.",
        link=f"/projects/{project_id}",
    )
    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_work_item_assigned_html(
            assignee_name=user_name,
            work_item_title=work_item_title,
            project_name=project_name,
            project_id=project_id,
            assigned_by_name=f"{changed_by_name} (status → {status_label})",
            portal_url=settings.frontend_url,
        )
        await _send_email_inline(user_email, f"Work item status update: {work_item_title}", html)


async def notify_role_changed(
    user_id: str,
    user_name: str,
    user_email: str,
    old_role: str,
    new_role: str,
    notif_pref: bool,
) -> None:
    role_labels = {"volunteer": "Volunteer", "team_lead": "Team Lead", "admin": "Administrator"}
    new_label = role_labels.get(new_role, new_role.title())
    await create_notification(
        user_id=user_id,
        notif_type=NotificationType.ROLE_CHANGED,
        title=f"Your role has been updated to {new_label}",
        body=f"An admin changed your portal role from {role_labels.get(old_role, old_role)} to {new_label}.",
        link="/dashboard",
    )
    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_role_changed_html(
            user_name=user_name,
            old_role=old_role,
            new_role=new_role,
            portal_url=settings.frontend_url,
        )
        await _send_email_inline(user_email, f"Your portal role has been updated to {new_label}", html)


async def notify_account_status_changed(
    user_id: str,
    user_name: str,
    user_email: str,
    activated: bool,
    notif_pref: bool,
) -> None:
    action = "reactivated" if activated else "deactivated"
    await create_notification(
        user_id=user_id,
        notif_type=NotificationType.ACCOUNT_STATUS_CHANGED,
        title=f"Your account has been {action}",
        body=(
            "Your account is now active — you can log in to the portal."
            if activated
            else "Your account has been deactivated. Contact an admin if you think this is a mistake."
        ),
        link="/dashboard" if activated else None,
    )
    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_account_status_html(
            user_name=user_name,
            activated=activated,
            portal_url=settings.frontend_url,
        )
        await _send_email_inline(user_email, f"Your Guardian's Embrace account has been {action}", html)


def _format_amount_display(amount_cents: Optional[int]) -> str:
    """Render an optional cents amount as an email-safe suffix, e.g. ' of $2,500.00'."""
    if amount_cents is None:
        return ""
    return f" of ${amount_cents / 100:,.2f}"


async def notify_contribution_declared(
    admin_user_id: str,
    admin_name: str,
    admin_email: str,
    contributor_name: str,
    amount_cents: int,
    contribution_id: str,
    notif_pref: bool,
) -> None:
    """Tell a trust manager that a contribution is waiting to be confirmed."""
    amount = f"${amount_cents / 100:,.2f}"
    await create_notification(
        user_id=admin_user_id,
        notif_type=NotificationType.CONTRIBUTION_DECLARED,
        title=f"Contribution to confirm — {contributor_name}",
        body=f"{contributor_name} has recorded a contribution of {amount}. Confirm it once the deposit lands.",
        link=f"/admin/trust?contribution={contribution_id}",
    )
    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_contribution_declared_html(
            admin_name=admin_name,
            contributor_name=contributor_name,
            amount=amount,
            portal_url=settings.frontend_url,
        )
        await _send_email_inline(admin_email, f"Contribution to confirm from {contributor_name}", html)


async def notify_contribution_reviewed(
    user_id: str,
    user_name: str,
    user_email: str,
    confirmed: bool,
    amount_cents: int,
    review_note: Optional[str],
    notif_pref: bool,
) -> None:
    """Tell the contributor whether their deposit was confirmed."""
    amount = f"${amount_cents / 100:,.2f}"
    action = "confirmed" if confirmed else "declined"
    await create_notification(
        user_id=user_id,
        notif_type=NotificationType.CONTRIBUTION_REVIEWED,
        title=f"Your contribution of {amount} was {action}",
        body=review_note or (
            "It has been added to your trust." if confirmed
            else "It was not confirmed. Contact an administrator if this looks wrong."
        ),
        link="/drawdowns?tab=contributions",
    )
    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_contribution_reviewed_html(
            user_name=user_name,
            confirmed=confirmed,
            amount=amount,
            review_note=review_note,
            portal_url=settings.frontend_url,
        )
        await _send_email_inline(user_email, f"Your contribution was {action}", html)


async def notify_drawdown_request_received(
    admin_user_id: str,
    admin_name: str,
    admin_email: str,
    requester_name: str,
    funding_category: str,
    amount_cents: Optional[int],
    drawdown_id: str,
    notif_pref: bool,
) -> None:
    """Notify an admin that a trust drawdown request needs review."""
    amount_display = _format_amount_display(amount_cents)
    link = f"/admin/drawdowns?request={drawdown_id}"
    title = f"New drawdown request from {requester_name}"
    body = f"{requester_name} has requested a {funding_category} drawdown{amount_display}."

    await create_notification(
        user_id=admin_user_id,
        notif_type=NotificationType.DRAWDOWN_REQUEST_RECEIVED,
        title=title,
        body=body,
        link=link,
    )

    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_drawdown_received_html(
            admin_name=admin_name,
            requester_name=requester_name,
            funding_category=funding_category,
            amount_display=amount_display,
            drawdown_id=drawdown_id,
            portal_url=settings.frontend_url,
        )
        await _send_email_inline(
            admin_email,
            f"New trust drawdown request from {requester_name}",
            html,
        )


async def notify_drawdown_request_reviewed(
    requester_user_id: str,
    requester_name: str,
    requester_email: str,
    approved: bool,
    review_note: Optional[str],
    drawdown_id: str,
    notif_pref: bool,
) -> None:
    """Notify a requester that their drawdown was approved or declined."""
    action = "approved" if approved else "declined"
    await create_notification(
        user_id=requester_user_id,
        notif_type=NotificationType.DRAWDOWN_REQUEST_REVIEWED,
        title=f"Your drawdown request was {action}",
        body=review_note or f"Your trust drawdown request has been {action}.",
        link=f"/drawdowns/{drawdown_id}",
    )

    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_drawdown_reviewed_html(
            requester_name=requester_name,
            approved=approved,
            review_note=review_note,
            drawdown_id=drawdown_id,
            portal_url=settings.frontend_url,
        )
        await _send_email_inline(
            requester_email,
            f"Your trust drawdown request has been {action}",
            html,
        )


async def notify_rate_change_requested(
    admin_user_id: str,
    admin_name: str,
    admin_email: str,
    requester_name: str,
    change_summary: str,
    reason: str,
    notif_pref: bool,
) -> None:
    """Tell a trust manager that someone wants their agreed rate changed."""
    await create_notification(
        user_id=admin_user_id,
        notif_type=NotificationType.RATE_CHANGE_REQUESTED,
        title=f"Rate change requested by {requester_name}",
        body=change_summary,
        link="/admin/trust#rate-changes",
    )
    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_rate_change_requested_html(
            admin_name=admin_name,
            requester_name=requester_name,
            change_summary=change_summary,
            reason=reason,
            portal_url=settings.frontend_url,
        )
        await _send_email_inline(admin_email, f"Rate change requested by {requester_name}", html)


async def notify_rate_change_reviewed(
    user_id: str,
    user_name: str,
    user_email: str,
    approved: bool,
    change_summary: str,
    review_note: Optional[str],
    notif_pref: bool,
) -> None:
    """Tell a trust holder whether their requested rate change went through."""
    action = "approved" if approved else "declined"
    await create_notification(
        user_id=user_id,
        notif_type=NotificationType.RATE_CHANGE_REVIEWED,
        title=f"Your rate change was {action}",
        body=review_note or change_summary,
        link="/drawdowns?tab=rates",
    )
    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_rate_change_reviewed_html(
            user_name=user_name,
            approved=approved,
            change_summary=change_summary,
            review_note=review_note,
            portal_url=settings.frontend_url,
        )
        await _send_email_inline(user_email, f"Your rate change was {action}", html)


async def send_second_opinion_invite(
    reviewer_name: str,
    reviewer_email: str,
    requester_name: str,
    invited_by_name: str,
    request_summary: str,
    message: Optional[str],
    token: str,
    expires_on: str,
) -> bool:
    """
    Email the invitation. Returns False when email is not configured, so the
    caller can tell the inviter to share the link another way.

    This is sent regardless of any preference: the reviewer may have no account,
    and the invitation is the whole point of the action.
    """
    if not is_email_configured():
        return False
    settings = get_settings()
    html = build_second_opinion_invite_html(
        reviewer_name=reviewer_name,
        requester_name=requester_name,
        invited_by_name=invited_by_name,
        request_summary=request_summary,
        message=message,
        review_url=f"{settings.frontend_url}/second-opinion/{token}",
        expires_on=expires_on,
    )
    await _send_email_inline(
        reviewer_email, f"{invited_by_name} asked for your opinion on a drawdown request", html
    )
    return True


async def notify_second_opinion_responded(
    recipient_user_id: str,
    recipient_name: str,
    recipient_email: str,
    reviewer_name: str,
    verdict_label: str,
    comment: Optional[str],
    link: str,
    notif_pref: bool,
) -> None:
    """Let a portal user know a second opinion they asked for has come back."""
    await create_notification(
        user_id=recipient_user_id,
        notif_type=NotificationType.SECOND_OPINION_RESPONDED,
        title=f"{reviewer_name} gave a second opinion: {verdict_label}",
        body=comment or "No comment was added.",
        link=link,
    )
    if notif_pref and is_email_configured():
        settings = get_settings()
        html = build_second_opinion_responded_html(
            recipient_name=recipient_name,
            reviewer_name=reviewer_name,
            verdict_label=verdict_label,
            comment=comment,
            link_url=f"{settings.frontend_url}{link}",
        )
        await _send_email_inline(recipient_email, f"Second opinion from {reviewer_name}", html)
