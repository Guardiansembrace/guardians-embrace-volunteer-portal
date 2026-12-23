"""
Email service for sending reminder notifications.
Uses SMTP (compatible with Gmail / Google Workspace).
"""

import html
import logging
import smtplib
import ssl
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from typing import List, Optional

from app.core.config import get_settings

logger = logging.getLogger(__name__)


def _get_smtp_config() -> dict:
    """Get SMTP configuration from settings."""
    settings = get_settings()
    return {
        "host": getattr(settings, "smtp_host", "smtp.gmail.com"),
        "port": int(getattr(settings, "smtp_port", 587)),
        "username": getattr(settings, "smtp_username", ""),
        "password": getattr(settings, "smtp_password", ""),
        "from_email": getattr(settings, "smtp_from_email", "")
            or getattr(settings, "smtp_username", ""),
        "from_name": getattr(settings, "smtp_from_name", "Guardian's Embrace"),
        "use_starttls": bool(getattr(settings, "smtp_use_starttls", True)),
        "use_ssl": bool(getattr(settings, "smtp_use_ssl", False)),
        "validate_certs": bool(getattr(settings, "smtp_validate_certs", True)),
    }


def is_email_configured() -> bool:
    """Check if SMTP email is properly configured."""
    cfg = _get_smtp_config()
    return bool(cfg["username"] and cfg["password"])


def send_email(
    to_emails: List[str],
    subject: str,
    html_body: str,
    text_body: Optional[str] = None,
) -> dict:
    """
    Send an email to one or more recipients using SMTP.
    Returns a dict with success status and details.
    """
    cfg = _get_smtp_config()

    if not cfg["username"] or not cfg["password"]:
        logger.warning("SMTP not configured — skipping email send")
        return {"success": False, "error": "SMTP not configured", "sent_to": []}

    sent_to = []
    errors = []

    try:
        tls_context = ssl.create_default_context()
        if not cfg["validate_certs"]:
            tls_context.check_hostname = False
            tls_context.verify_mode = ssl.CERT_NONE

        if cfg["use_ssl"]:
            server_context = smtplib.SMTP_SSL(cfg["host"], cfg["port"], context=tls_context)
        else:
            server_context = smtplib.SMTP(cfg["host"], cfg["port"])

        with server_context as server:
            server.ehlo()
            if cfg["use_starttls"] and not cfg["use_ssl"]:
                server.starttls(context=tls_context)
                server.ehlo()
            server.login(cfg["username"], cfg["password"])

            for to_email in to_emails:
                try:
                    msg = MIMEMultipart("alternative")
                    msg["Subject"] = subject
                    msg["From"] = f"{cfg['from_name']} <{cfg['from_email']}>"
                    msg["To"] = to_email

                    if text_body:
                        msg.attach(MIMEText(text_body, "plain"))
                    msg.attach(MIMEText(html_body, "html"))

                    server.sendmail(cfg["from_email"], to_email, msg.as_string())
                    sent_to.append(to_email)
                    logger.info(f"Email sent to {to_email}")
                except Exception as e:
                    logger.error(f"Failed to send email to {to_email}: {e}")
                    errors.append({"email": to_email, "error": str(e)})

    except Exception as e:
        logger.error(f"SMTP connection failed: {e}")
        return {"success": False, "error": str(e), "sent_to": sent_to}

    return {
        "success": len(errors) == 0,
        "sent_to": sent_to,
        "errors": errors,
        "total": len(to_emails),
    }


def build_reminder_html(
    volunteer_name: str,
    week_id: str,
    deadline_str: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    """Build an HTML email body for the weekly check-in reminder."""
    return f"""
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
    </head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
        <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
            <!-- Header -->
            <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
                <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">
                    Guardian's Embrace
                </h1>
                <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
            </div>
            <!-- Body -->
            <div style="padding:2rem;">
                <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">
                    Hi <strong>{volunteer_name}</strong>,
                </p>
                <p style="margin:0 0 1.5rem;color:#334155;font-size:0.95rem;">
                    Friendly reminder — your weekly check-in for <strong>{week_id}</strong> is due by
                    <strong>{deadline_str}</strong>.
                </p>
                <!-- CTA Button -->
                <div style="text-align:center;margin:1.5rem 0;">
                    <a href="{portal_url}/submissions/new"
                       style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;
                              border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                        Submit Your Update ✍️
                    </a>
                </div>
                <p style="margin:1.5rem 0 0;color:#64748b;font-size:0.8rem;">
                    It only takes a minute — log your hours, note what you worked on, and you're done!
                </p>
            </div>
            <!-- Footer -->
            <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
                <p style="margin:0;color:#9ca3af;font-size:0.7rem;">
                    You received this because you're a volunteer at Guardian's Embrace.
                </p>
            </div>
        </div>
    </body>
    </html>
    """


def build_submission_reviewed_html(
    volunteer_name: str,
    week_id: str,
    admin_notes: str | None,
    submission_id: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    notes_block = (
        f'<div style="background:#f3f4f6;padding:1rem;border-radius:6px;margin-bottom:1.5rem;">'
        f'<p style="margin:0;color:#374151;font-size:0.9rem;"><strong>Notes from reviewer:</strong><br>{admin_notes}</p></div>'
        if admin_notes
        else ""
    )
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{volunteer_name}</strong>,</p>
            <p style="margin:0 0 1.5rem;color:#334155;font-size:0.95rem;">
                Your submission for <strong>{week_id}</strong> has been reviewed.
            </p>
            {notes_block}
            <div style="text-align:center;margin:1.5rem 0;">
                <a href="{portal_url}/submissions/{submission_id}"
                   style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                    View Submission
                </a>
            </div>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you're a volunteer at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_admin_comment_html(
    volunteer_name: str,
    commenter_name: str,
    week_id: str,
    comment_preview: str,
    submission_id: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    preview = comment_preview[:200] + ("…" if len(comment_preview) > 200 else "")
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{volunteer_name}</strong>,</p>
            <p style="margin:0 0 1.5rem;color:#334155;font-size:0.95rem;">
                <strong>{commenter_name}</strong> left a comment on your submission for <strong>{week_id}</strong>.
            </p>
            <div style="background:#f3f4f6;padding:1rem;border-left:4px solid #D4AF37;border-radius:4px;margin-bottom:1.5rem;">
                <p style="margin:0;color:#374151;font-size:0.9rem;font-style:italic;">"{preview}"</p>
            </div>
            <div style="text-align:center;margin:1.5rem 0;">
                <a href="{portal_url}/submissions/{submission_id}"
                   style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                    View & Reply
                </a>
            </div>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you're a volunteer at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_join_request_reviewed_html(
    volunteer_name: str,
    project_name: str,
    approved: bool,
    project_id: str,
    portal_url: str = "http://localhost:5173",
    request_type: str = "access",
) -> str:
    status_label = "approved" if approved else "declined"
    status_color = "#16a34a" if approved else "#dc2626"
    approved_message = {
        "access": f"Great news — your request to join <strong>{project_name}</strong> has been approved. You now have access to the project.",
        "lead": f"Great news — your request to lead <strong>{project_name}</strong> has been approved. You're now the project lead.",
        "delete": f"Your request to delete <strong>{project_name}</strong> has been approved.",
    }
    declined_action = {"access": "join", "lead": "lead", "delete": "delete"}.get(request_type, "join")
    message = (
        approved_message.get(request_type, approved_message["access"])
        if approved
        else f"Your request to {declined_action} <strong>{project_name}</strong> was not approved at this time."
    )
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{volunteer_name}</strong>,</p>
            <p style="margin:0 0 0.5rem;color:#334155;font-size:0.95rem;">{message}</p>
            <p style="margin:0 0 1.5rem;">
                <span style="display:inline-block;background:{status_color};color:white;padding:0.25rem 0.75rem;border-radius:999px;font-size:0.8rem;font-weight:600;text-transform:uppercase;">
                    {status_label}
                </span>
            </p>
            <div style="text-align:center;margin:1.5rem 0;">
                <a href="{portal_url}/projects/{project_id}"
                   style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                    View Project
                </a>
            </div>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you're a volunteer at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_join_request_received_html(
    admin_name: str,
    requester_name: str,
    project_name: str,
    request_type: str,
    project_id: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{admin_name}</strong>,</p>
            <p style="margin:0 0 1.5rem;color:#334155;font-size:0.95rem;">
                <strong>{requester_name}</strong> has submitted a <strong>{request_type}</strong> request for
                <strong>{project_name}</strong> and is waiting for your review.
            </p>
            <div style="text-align:center;margin:1.5rem 0;">
                <a href="{portal_url}/projects/{project_id}?tab=requests"
                   style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                    Review Request
                </a>
            </div>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you manage projects at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_member_added_html(
    member_name: str,
    project_name: str,
    project_id: str,
    added_by_name: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{member_name}</strong>,</p>
            <p style="margin:0 0 1.5rem;color:#334155;font-size:0.95rem;">
                <strong>{added_by_name}</strong> has added you to the project <strong>{project_name}</strong>.
                You now have access to view and contribute to this project.
            </p>
            <div style="text-align:center;margin:1.5rem 0;">
                <a href="{portal_url}/projects/{project_id}"
                   style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                    View Project
                </a>
            </div>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you're a volunteer at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_member_removed_html(
    member_name: str,
    project_name: str,
    removed_by_name: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{member_name}</strong>,</p>
            <p style="margin:0 0 1.5rem;color:#334155;font-size:0.95rem;">
                You have been removed from the project <strong>{project_name}</strong> by <strong>{removed_by_name}</strong>.
            </p>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you're a volunteer at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_work_item_assigned_html(
    assignee_name: str,
    work_item_title: str,
    project_name: str,
    project_id: str,
    assigned_by_name: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{assignee_name}</strong>,</p>
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">
                <strong>{assigned_by_name}</strong> has assigned you a work item in <strong>{project_name}</strong>.
            </p>
            <div style="background:#f3f4f6;padding:1rem;border-left:4px solid #D4AF37;border-radius:4px;margin-bottom:1.5rem;">
                <p style="margin:0;color:#374151;font-size:0.9rem;font-weight:600;">{work_item_title}</p>
            </div>
            <div style="text-align:center;margin:1.5rem 0;">
                <a href="{portal_url}/projects/{project_id}"
                   style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                    View Work Item
                </a>
            </div>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you're a volunteer at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_role_changed_html(
    user_name: str,
    old_role: str,
    new_role: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    role_labels = {"volunteer": "Volunteer", "team_lead": "Team Lead", "admin": "Administrator"}
    old_label = role_labels.get(old_role, old_role.title())
    new_label = role_labels.get(new_role, new_role.title())
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{user_name}</strong>,</p>
            <p style="margin:0 0 1.5rem;color:#334155;font-size:0.95rem;">
                Your role in the Guardian's Embrace portal has been updated.
            </p>
            <div style="background:#f3f4f6;padding:1rem;border-radius:6px;margin-bottom:1.5rem;">
                <p style="margin:0;color:#374151;font-size:0.9rem;">
                    <strong>Previous role:</strong> {old_label}<br>
                    <strong>New role:</strong> {new_label}
                </p>
            </div>
            <div style="text-align:center;margin:1.5rem 0;">
                <a href="{portal_url}/dashboard"
                   style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                    Go to Dashboard
                </a>
            </div>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you're a volunteer at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_account_status_html(
    user_name: str,
    activated: bool,
    portal_url: str = "http://localhost:5173",
) -> str:
    action = "reactivated" if activated else "deactivated"
    detail = (
        "Your account is now active. You can log in and access the portal."
        if activated
        else "Your account has been deactivated. You will not be able to log in until your account is reactivated."
    )
    color = "#16a34a" if activated else "#dc2626"
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{user_name}</strong>,</p>
            <p style="margin:0 0 0.5rem;color:#334155;font-size:0.95rem;">{detail}</p>
            <p style="margin:0 0 1.5rem;">
                <span style="display:inline-block;background:{color};color:white;padding:0.25rem 0.75rem;border-radius:999px;font-size:0.8rem;font-weight:600;text-transform:uppercase;">
                    account {action}
                </span>
            </p>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you're a volunteer at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_drawdown_received_html(
    admin_name: str,
    requester_name: str,
    funding_category: str,
    amount_display: str,
    drawdown_id: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    """
    Alert an admin that a drawdown request needs review.

    Deliberately carries no banking details — routing and account numbers stay
    behind portal authentication. The email only links to the review screen.
    """
    admin_name = html.escape(admin_name)
    requester_name = html.escape(requester_name)
    funding_category = html.escape(funding_category)
    amount_display = html.escape(amount_display)
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{admin_name}</strong>,</p>
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">
                <strong>{requester_name}</strong> has submitted a trust drawdown request for
                <strong>{funding_category}</strong>{amount_display} and is waiting for your review.
            </p>
            <p style="margin:0 0 1.5rem;color:#64748b;font-size:0.85rem;">
                Bank details are stored encrypted and are not included in this email. Sign in to the
                portal to review the request.
            </p>
            <div style="text-align:center;margin:1.5rem 0;">
                <a href="{portal_url}/admin/drawdowns?request={drawdown_id}"
                   style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                    Review Request
                </a>
            </div>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you review trust drawdowns at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_drawdown_reviewed_html(
    requester_name: str,
    approved: bool,
    review_note: Optional[str],
    drawdown_id: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    """Tell a requester their drawdown was approved or declined."""
    action = "approved" if approved else "declined"
    color = "#16a34a" if approved else "#dc2626"
    requester_name = html.escape(requester_name)
    review_note = html.escape(review_note) if review_note else review_note
    note_block = (
        f"""<div style="margin:0 0 1.5rem;padding:1rem;background:#f8fafc;border-left:3px solid {color};border-radius:4px;">
                <p style="margin:0;color:#475569;font-size:0.9rem;white-space:pre-wrap;">{review_note}</p>
            </div>"""
        if review_note
        else ""
    )
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{requester_name}</strong>,</p>
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Your trust drawdown request has been reviewed.</p>
            <p style="margin:0 0 1.5rem;">
                <span style="display:inline-block;background:{color};color:white;padding:0.25rem 0.75rem;border-radius:999px;font-size:0.8rem;font-weight:600;text-transform:uppercase;">
                    {action}
                </span>
            </p>
            {note_block}
            <div style="text-align:center;margin:1.5rem 0;">
                <a href="{portal_url}/drawdowns/{drawdown_id}"
                   style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                    View Request
                </a>
            </div>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you're a volunteer at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_contribution_declared_html(
    admin_name: str,
    contributor_name: str,
    amount: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    """Alert a trust manager that a declared contribution needs confirming."""
    admin_name = html.escape(admin_name)
    contributor_name = html.escape(contributor_name)
    amount = html.escape(amount)
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{admin_name}</strong>,</p>
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">
                <strong>{contributor_name}</strong> has recorded a contribution of <strong>{amount}</strong>.
                Confirm it once the deposit has landed and it will be added to their trust.
            </p>
            <div style="text-align:center;margin:1.5rem 0;">
                <a href="{portal_url}/admin/trust"
                   style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                    Review Contribution
                </a>
            </div>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you manage trusts at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_contribution_reviewed_html(
    user_name: str,
    confirmed: bool,
    amount: str,
    review_note: Optional[str],
    portal_url: str = "http://localhost:5173",
) -> str:
    """Tell the contributor whether their deposit was confirmed."""
    action = "confirmed" if confirmed else "not confirmed"
    color = "#16a34a" if confirmed else "#dc2626"
    user_name = html.escape(user_name)
    amount = html.escape(amount)
    safe_note = html.escape(review_note) if review_note else None
    note_block = (
        f"""<div style="margin:0 0 1.5rem;padding:1rem;background:#f8fafc;border-left:3px solid {color};border-radius:4px;">
                <p style="margin:0;color:#475569;font-size:0.9rem;white-space:pre-wrap;">{safe_note}</p>
            </div>"""
        if safe_note else ""
    )
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{user_name}</strong>,</p>
            <p style="margin:0 0 1.5rem;color:#334155;font-size:0.95rem;">
                Your contribution of <strong>{amount}</strong> has been <strong>{action}</strong>.
            </p>
            {note_block}
            <div style="text-align:center;margin:1.5rem 0;">
                <a href="{portal_url}/drawdowns"
                   style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                    View Your Trust
                </a>
            </div>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">You received this because you hold a trust at Guardian's Embrace.</p>
        </div>
    </div></body></html>"""


def build_invitation_html(
    email: str,
    role: str,
    invited_by: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    """Build an HTML email body for inviting a new user."""
    return f"""
    <!DOCTYPE html>
    <html>
    <head>
        <meta charset="utf-8">
    </head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
        <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
            <!-- Header -->
            <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
                <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">
                    Guardian's Embrace
                </h1>
                <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
            </div>
            <!-- Body -->
            <div style="padding:2rem;">
                <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">
                    Hello!
                </p>
                <p style="margin:0 0 1.5rem;color:#334155;font-size:0.95rem;">
                    You have been invited to join the <strong>Guardian's Embrace Volunteer Portal</strong>.
                </p>
                <div style="background:#f3f4f6;padding:1rem;border-radius:6px;margin-bottom:1.5rem;">
                    <p style="margin:0;color:#374151;font-size:0.9rem;">
                        <strong>Role:</strong> {role.title()}<br>
                        <strong>Invited By:</strong> {invited_by}
                    </p>
                </div>
                <!-- CTA Button -->
                <div style="text-align:center;margin:1.5rem 0;">
                    <a href="{portal_url}/login"
                       style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;
                              border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                        Accept Invitation & Login
                    </a>
                </div>
                <p style="margin:1.5rem 0 0;color:#64748b;font-size:0.8rem;">
                    Please login using your Google account: <strong>{email}</strong>.
                </p>
            </div>
            <!-- Footer -->
            <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
                <p style="margin:0;color:#9ca3af;font-size:0.7rem;">
                    If you believe this invitation was sent in error, you can safely ignore this email.
                </p>
            </div>
        </div>
    </body>
    </html>
    """


def _email_shell(
    greeting_name: str,
    body_html: str,
    button_label: str,
    button_url: str,
    footer: str,
) -> str:
    """
    The standard portal email frame. Every argument except `body_html` is
    escaped here; `body_html` must already be built from escaped values.
    """
    greeting_name = html.escape(greeting_name)
    button_label = html.escape(button_label)
    button_url = html.escape(button_url, quote=True)
    footer = html.escape(footer)
    return f"""<!DOCTYPE html><html><head><meta charset="utf-8"></head>
    <body style="margin:0;padding:0;font-family:'Inter',Arial,sans-serif;background:#f9fafb;">
    <div style="max-width:560px;margin:2rem auto;background:white;border-radius:8px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,0.08);">
        <div style="background:#222326;padding:1.5rem 2rem;text-align:center;">
            <h1 style="margin:0;color:#D4AF37;font-size:1.25rem;font-weight:700;">Guardian's Embrace</h1>
            <p style="margin:0.25rem 0 0;color:#9ca3af;font-size:0.8rem;">Volunteer Portal</p>
        </div>
        <div style="padding:2rem;">
            <p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">Hi <strong>{greeting_name}</strong>,</p>
            {body_html}
            <div style="text-align:center;margin:1.5rem 0;">
                <a href="{button_url}"
                   style="display:inline-block;background:#D4AF37;color:white;padding:0.75rem 2rem;border-radius:6px;text-decoration:none;font-weight:600;font-size:0.9rem;">
                    {button_label}
                </a>
            </div>
        </div>
        <div style="background:#f9fafb;padding:1rem 2rem;border-top:1px solid #e2e8f0;text-align:center;">
            <p style="margin:0;color:#9ca3af;font-size:0.7rem;">{footer}</p>
        </div>
    </div></body></html>"""


def _paragraph(text_html: str) -> str:
    return f'<p style="margin:0 0 1rem;color:#334155;font-size:0.95rem;">{text_html}</p>'


def _quote_block(text: Optional[str], color: str = "#D4AF37") -> str:
    if not text:
        return ""
    return (
        f'<div style="margin:0 0 1.5rem;padding:1rem;background:#f8fafc;border-left:3px solid {color};border-radius:4px;">'
        f'<p style="margin:0;color:#475569;font-size:0.9rem;white-space:pre-wrap;">{html.escape(text)}</p></div>'
    )


def build_rate_change_requested_html(
    admin_name: str,
    requester_name: str,
    change_summary: str,
    reason: str,
    portal_url: str = "http://localhost:5173",
) -> str:
    """Alert a trust manager that someone has asked to change their agreed rate."""
    body = _paragraph(
        f"<strong>{html.escape(requester_name)}</strong> has asked to change their agreed support: "
        f"<strong>{html.escape(change_summary)}</strong>."
    ) + _quote_block(reason)
    return _email_shell(
        admin_name, body, "Review Request", f"{portal_url}/admin/trust#rate-changes",
        "You received this because you manage trusts at Guardian's Embrace.",
    )


def build_rate_change_reviewed_html(
    user_name: str,
    approved: bool,
    change_summary: str,
    review_note: Optional[str],
    portal_url: str = "http://localhost:5173",
) -> str:
    """Tell a trust holder whether their requested rate change was approved."""
    action = "approved" if approved else "declined"
    color = "#16a34a" if approved else "#dc2626"
    body = _paragraph(
        f"Your request to change your agreed support (<strong>{html.escape(change_summary)}</strong>) "
        f'has been <strong style="color:{color};">{action}</strong>.'
    ) + _quote_block(review_note, color)
    return _email_shell(
        user_name, body, "View Your Trust", f"{portal_url}/drawdowns?tab=rates",
        "You received this because you hold a trust at Guardian's Embrace.",
    )


def build_second_opinion_invite_html(
    reviewer_name: str,
    requester_name: str,
    invited_by_name: str,
    request_summary: str,
    message: Optional[str],
    review_url: str,
    expires_on: str,
) -> str:
    """
    Ask someone — possibly outside the organisation — for a second opinion.

    The link carries a single-use token; no bank details or balances are shown
    on the page it opens, only the request itself.
    """
    who = html.escape(invited_by_name)
    body = _paragraph(
        f"<strong>{who}</strong> has asked for your second opinion on a trust drawdown request "
        f"from <strong>{html.escape(requester_name)}</strong>: <strong>{html.escape(request_summary)}</strong>."
    ) + _quote_block(message) + (
        '<p style="margin:0 0 1rem;color:#64748b;font-size:0.85rem;">'
        "You don't need an account. The link below opens the request and lets you record whether you "
        f"support it, with any comments. It works once and expires on {html.escape(expires_on)}.</p>"
    )
    return _email_shell(
        reviewer_name, body, "Give Your Opinion", review_url,
        "You received this because someone at Guardian's Embrace asked for your opinion. "
        "If you weren't expecting it, you can ignore this email.",
    )


def build_second_opinion_responded_html(
    recipient_name: str,
    reviewer_name: str,
    verdict_label: str,
    comment: Optional[str],
    link_url: str,
) -> str:
    """Tell the requester (and whoever asked) that a second opinion has come back."""
    body = _paragraph(
        f"<strong>{html.escape(reviewer_name)}</strong> has given their second opinion on the drawdown "
        f"request: <strong>{html.escape(verdict_label)}</strong>."
    ) + _quote_block(comment)
    return _email_shell(
        recipient_name, body, "View Request", link_url,
        "You received this because you asked for, or are the subject of, a second opinion at Guardian's Embrace.",
    )
