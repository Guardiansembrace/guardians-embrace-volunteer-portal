"""
Payroll schedule routes.

Everyone signed in can read the schedule — knowing when to request funds by is
the whole point of publishing it. Only trust managers can change it.
"""

import logging
from typing import List, Optional

from beanie import PydanticObjectId
from fastapi import APIRouter, Depends, HTTPException, Query, Request, status

from app.core.admin_access import AdminAccessScope, get_admin_access_context
from app.core.audit import write_audit_log
from app.core.rate_limit import rate_limit_by_user
from app.core.security import get_current_user
from app.core.time import utc_now
from app.models.audit_log import AuditLogEventType
from app.models.payroll_period import (
    NextPayrollDeadline,
    PayrollPeriod,
    PayrollPeriodCreate,
    PayrollPeriodResponse,
    PayrollPeriodStatus,
    PayrollPeriodUpdate,
    PayrollScheduleGenerate,
    build_monthly_schedule,
)
from app.models.user import User

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/payroll-periods", tags=["payroll-periods"])


async def _can_manage(user: User) -> bool:
    access = await get_admin_access_context(user)
    return access.is_admin or access.has_any_scope(AdminAccessScope.MANAGE_TRUST_ACCOUNTS)


async def _get_or_404(period_id: str) -> PayrollPeriod:
    try:
        object_id = PydanticObjectId(period_id)
    except Exception as exc:
        raise HTTPException(status_code=404, detail="Payroll period not found") from exc
    period = await PayrollPeriod.get(object_id)
    if period is None:
        raise HTTPException(status_code=404, detail="Payroll period not found")
    return period


@router.get("", response_model=List[PayrollPeriodResponse])
async def list_payroll_periods(
    upcoming_only: bool = Query(False, alias="upcoming"),
    current_user: User = Depends(get_current_user),
):
    """The payroll schedule, earliest due date first. Readable by anyone signed in."""
    periods = await PayrollPeriod.find_all().to_list()
    periods.sort(key=lambda p: p.due_date)
    today = utc_now().date()
    items = [PayrollPeriodResponse.of(p, today) for p in periods]
    if upcoming_only:
        items = [i for i in items if i.is_upcoming]
    return items


@router.get("/next", response_model=NextPayrollDeadline)
async def get_next_deadline(current_user: User = Depends(get_current_user)):
    """
    The next period still open for requests.

    This is what a person actually needs: one date, not a table — the day by
    which their drawdown must be in.
    """
    periods = await PayrollPeriod.find(
        PayrollPeriod.status == PayrollPeriodStatus.OPEN
    ).to_list()
    today = utc_now().date()
    upcoming = [PayrollPeriodResponse.of(p, today) for p in periods]
    upcoming = [p for p in upcoming if p.request_by >= today]
    upcoming.sort(key=lambda p: p.request_by)
    if not upcoming:
        return NextPayrollDeadline(period=None, has_upcoming=False)
    return NextPayrollDeadline(period=upcoming[0], has_upcoming=True)


@router.post(
    "",
    response_model=PayrollPeriodResponse,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def create_payroll_period(
    period_in: PayrollPeriodCreate,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Add a single period to the schedule."""
    if not await _can_manage(current_user):
        raise HTTPException(status_code=403, detail="Trust management access required")

    period = PayrollPeriod(
        period_type=period_in.period_type,
        due_date=period_in.due_date,
        check_date=period_in.check_date,
        pay_period_start=period_in.pay_period_start,
        pay_period_end=period_in.pay_period_end,
        note=period_in.note,
        created_at=utc_now(),
        created_by_id=current_user.id,
        created_by_name=current_user.name,
    )
    await period.create()

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.REQUEST,
        action="payroll_period.created",
        resource_type="payroll_period",
        resource_id=str(period.id),
        summary=f"{current_user.email} added a payroll period due {period.due_date}",
        status_code=status.HTTP_201_CREATED,
    )
    return PayrollPeriodResponse.of(period)


@router.post(
    "/generate",
    response_model=List[PayrollPeriodResponse],
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def generate_payroll_schedule(
    spec: PayrollScheduleGenerate,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Create a run of monthly periods in one go.

    Existing periods with the same due date are skipped rather than duplicated,
    so generating twice is safe.
    """
    if not await _can_manage(current_user):
        raise HTTPException(status_code=403, detail="Trust management access required")

    existing = {p.due_date for p in await PayrollPeriod.find_all().to_list()}
    created: List[PayrollPeriod] = []

    for candidate in build_monthly_schedule(spec):
        if candidate.due_date in existing:
            continue
        period = PayrollPeriod(
            period_type=candidate.period_type,
            due_date=candidate.due_date,
            check_date=candidate.check_date,
            pay_period_start=candidate.pay_period_start,
            pay_period_end=candidate.pay_period_end,
            created_at=utc_now(),
            created_by_id=current_user.id,
            created_by_name=current_user.name,
        )
        await period.create()
        created.append(period)

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.REQUEST,
        action="payroll_period.generated",
        resource_type="payroll_period",
        summary=f"{current_user.email} generated {len(created)} payroll periods",
        status_code=status.HTTP_201_CREATED,
        metadata={"created": len(created), "requested": spec.months},
    )
    return [PayrollPeriodResponse.of(p) for p in created]


@router.patch(
    "/{period_id}",
    response_model=PayrollPeriodResponse,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def update_payroll_period(
    period_id: str,
    update: PayrollPeriodUpdate,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """Amend a period, or open and close it."""
    if not await _can_manage(current_user):
        raise HTTPException(status_code=403, detail="Trust management access required")

    period = await _get_or_404(period_id)
    fields = update.model_dump(exclude_unset=True)
    for name in ("due_date", "check_date", "pay_period_start", "pay_period_end", "status", "note"):
        if name in fields:
            setattr(period, name, fields[name])

    if period.pay_period_end < period.pay_period_start:
        raise HTTPException(status_code=422, detail="The pay period cannot end before it starts.")

    await period.save()

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.REQUEST,
        action="payroll_period.updated",
        resource_type="payroll_period",
        resource_id=str(period.id),
        summary=f"{current_user.email} updated the payroll period due {period.due_date}",
    )
    return PayrollPeriodResponse.of(period)


@router.delete(
    "/{period_id}",
    status_code=status.HTTP_204_NO_CONTENT,
    dependencies=[Depends(rate_limit_by_user("trust_writes"))],
)
async def delete_payroll_period(
    period_id: str,
    request: Request,
    current_user: User = Depends(get_current_user),
):
    """
    Remove a period from the schedule.

    Deleting is safe here in a way it is not for a ledger entry: a period is a
    plan, not a record of money that moved.
    """
    if not await _can_manage(current_user):
        raise HTTPException(status_code=403, detail="Trust management access required")

    period = await _get_or_404(period_id)
    due = period.due_date
    await period.delete()

    await write_audit_log(
        request=request,
        actor=current_user,
        event_type=AuditLogEventType.REQUEST,
        action="payroll_period.deleted",
        resource_type="payroll_period",
        resource_id=period_id,
        summary=f"{current_user.email} removed the payroll period due {due}",
        status_code=status.HTTP_204_NO_CONTENT,
    )
    return None
