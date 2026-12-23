"""
Tests for time entries, approvals, timesheets and name changes.

Runs against an in-memory Mongo so the real conditional updates are exercised.
The clock is pinned to Wednesday 16 December 2026, 12:00 in the schedule
timezone; each week closes at the end of its Sunday.
"""

from datetime import date, datetime, timedelta
from types import SimpleNamespace

import pytest
from beanie import PydanticObjectId, init_beanie
from fastapi import HTTPException
from mongomock_motor import AsyncMongoMockClient
from pydantic import ValidationError

from app.api import time_entries as entries_api
from app.api import timesheets as sheets_api
from app.api import users as users_api
from app.core import time_entries as rules
from app.core.database import ensure_integrity_indexes
from app.core.utils import get_week_boundaries
from app.models.admin_access import AdminAccessGrant
from app.models.backfill_grant import BackfillGrant, BackfillGrantCreate
from app.models.notification import Notification
from app.models.time_entry import TimeEntry, TimeEntryInput, TimeEntryStatus, TimeEntryVoid
from app.models.timesheet import Timesheet, TimesheetCreate
from app.models.trust_account import TrustAccount
from app.models.user import User, UserRole, UserUpdate

NOW = datetime(2026, 12, 16, 12, 0)


@pytest.fixture
async def env(monkeypatch):
    database = AsyncMongoMockClient().get_database("time_entries_test")
    await init_beanie(
        database=database,
        document_models=[TimeEntry, Timesheet, User, AdminAccessGrant, Notification, TrustAccount, BackfillGrant],
    )
    await ensure_integrity_indexes()

    async def _no_audit(**_kwargs):
        return None

    for module in (entries_api, sheets_api, users_api):
        monkeypatch.setattr(module, "write_audit_log", _no_audit)

    def _deadline(week_id=None):
        start, _ = get_week_boundaries(week_id)
        return start + timedelta(days=6, hours=23, minutes=59, seconds=59)

    for module in (rules, entries_api, sheets_api):
        monkeypatch.setattr(module, "get_schedule_now", lambda: NOW)
    monkeypatch.setattr(rules, "get_submission_deadline", _deadline)

    volunteer = await _user("Vol One")
    other = await _user("Vol Two")
    lead = await _user("Pat Lead")
    admin = await _user("Ada Admin", role=UserRole.ADMIN)
    outsider = await _user("Out Sider")
    project = SimpleNamespace(
        id=PydanticObjectId(), name="Food Drive",
        lead=SimpleNamespace(id=lead.id),
        members=[SimpleNamespace(id=volunteer.id), SimpleNamespace(id=other.id)],
    )
    projects = {str(project.id): project}

    async def _project(project_id):
        return projects.get(project_id)

    monkeypatch.setattr(entries_api, "_project_or_none", _project)
    yield SimpleNamespace(
        volunteer=volunteer, other=other, lead=lead, admin=admin, outsider=outsider,
        project=project, pid=str(project.id),
    )


async def _user(name, role=UserRole.VOLUNTEER) -> User:
    user = User(email=f"{name.lower().replace(' ', '.')}@example.com", google_id=f"g-{PydanticObjectId()}",
                name=name, role=role)
    await user.create()
    return user


def _input(pid, day="2026-12-15", check_in="09:00", check_out="17:00", break_minutes=30,
           description="Sorted donations", reason=None, **extra):
    return TimeEntryInput(project_id=pid, work_date=day, check_in=check_in, check_out=check_out,
                          break_minutes=break_minutes, description=description, reason=reason, **extra)


async def _log(env, user=None, **kw):
    return await entries_api.create_entry(_input(env.pid, **kw), None, user or env.volunteer)


async def _grant(env, user=None, start="2026-12-01", end="2026-12-10", days_open=3, by=None):
    payload = BackfillGrantCreate(user_id=str((user or env.volunteer).id), from_date=start, to_date=end, days_open=days_open)
    return await entries_api.create_backfill_grant(payload, None, by or env.admin)


async def _logged_by_admin(env, day="2026-12-02", **kw):
    return await entries_api.create_entry(
        _input(env.pid, day=day, reason=kw.pop("reason", "Asked to add it"), user_id=str(env.volunteer.id), **kw),
        None, env.admin)


async def _expect(status_code, coro, contains=None):
    with pytest.raises(HTTPException) as exc:
        await coro
    assert exc.value.status_code == status_code, exc.value.detail
    if contains:
        assert contains in exc.value.detail
    return exc.value


# --- logging time -----------------------------------------------------------

async def test_logs_an_on_time_shift_awaiting_approval(env):
    entry = await _log(env)
    assert entry.minutes == 450 and entry.hours == 7.5
    assert entry.status == TimeEntryStatus.PENDING
    assert entry.is_late is False and entry.overnight is False
    assert [h.action for h in entry.history] == ["created"]


async def test_overnight_shift_ends_the_next_day(env):
    entry = await _log(env, day="2026-12-14", check_in="22:00", check_out="06:00", break_minutes=0)
    assert entry.overnight is True and entry.minutes == 480


async def test_rejects_impossible_times(env):
    await _expect(400, _log(env, day="2026-12-17"), "future date")
    await _expect(400, _log(env, day="2026-12-16", check_in="11:00", check_out="13:00"), "hasn't finished")
    await _expect(400, _log(env, check_in="09:00", check_out="09:00"), "same time")
    await _expect(400, _log(env, check_in="09:00", check_out="10:00", break_minutes=60), "break")
    await _expect(400, _log(env, day="1999-12-31", reason="old"), "2000")
    with pytest.raises(ValidationError):
        _input(env.pid, check_in="9am")
    with pytest.raises(ValidationError):
        _input(env.pid, description="   ")


async def test_rejects_overlaps_including_across_midnight(env):
    await _log(env, day="2026-12-14", check_in="22:00", check_out="06:00", break_minutes=0)
    await _log(env)  # 15th 09:00-17:00
    await _expect(400, _log(env, check_in="16:00", check_out="18:00", break_minutes=0), "overlaps")
    await _expect(400, _log(env, check_in="05:00", check_out="07:00", break_minutes=0), "overlaps")
    # Touching end-to-start is fine.
    ok = await _log(env, check_in="17:00", check_out="18:00", break_minutes=0)
    assert ok.minutes == 60


async def test_never_more_than_24_hours_on_one_date(env):
    day = "2026-12-14"
    await _log(env, day=day, check_in="00:00", check_out="23:00", break_minutes=0)
    await _expect(400, _log(env, day=day, check_in="23:00", check_out="01:00", break_minutes=0),
                  "more than 24 hours")


async def test_late_entry_needs_a_reason_and_keeps_its_real_entry_date(env):
    await _grant(env)
    await _expect(400, _log(env, day="2026-12-01"), "say why")
    entry = await _log(env, day="2026-12-01", reason="Was not logging during OPT onboarding",
                       entered_at="2026-12-01T17:00:00")  # ignored: the server sets it
    assert entry.is_late is True
    assert entry.late_reason == "Was not logging during OPT onboarding"
    assert entry.entered_at.date() != date(2026, 12, 1)


async def test_only_project_team_can_log(env):
    await _expect(403, _log(env, user=env.outsider), "projects you're part of")


# --- past dates: admin-only, or a temporary window -----------------------------

async def test_closed_weeks_need_an_admin_or_an_open_window(env):
    window = await entries_api.get_logging_window(env.volunteer)
    assert window.open_from == "2026-12-14" and window.grants == [] and not window.can_log_for_others
    assert (await entries_api.get_logging_window(env.admin)).can_log_for_others

    await _expect(403, _log(env, day="2026-12-09", reason="forgot"), "Ask an admin")

    grant = await _grant(env, start="2026-12-01", end="2026-12-10", days_open=3)
    assert grant.active and grant.granted_by_name == "Ada Admin"
    note = await Notification.find_one(Notification.user_id == str(env.volunteer.id))
    assert note and "2026-12-01 to 2026-12-10" in note.body
    window = await entries_api.get_logging_window(env.volunteer)
    assert [(g.from_date, g.to_date) for g in window.grants] == [("2026-12-01", "2026-12-10")]

    entry = await _log(env, day="2026-12-09", reason="Was not logging during OPT onboarding")
    assert entry.is_late and entry.status == TimeEntryStatus.PENDING
    stored = await TimeEntry.get(PydanticObjectId(entry.id))
    assert stored.backfill_grant_id == grant.id and stored.entered_by_id is None
    # Outside the opened dates stays shut.
    await _expect(403, _log(env, day="2026-11-30", reason="forgot"), "closed")

    # The window closes by itself...
    await BackfillGrant.get_motor_collection().update_one(
        {"_id": PydanticObjectId(grant.id)}, {"$set": {"expires_at": datetime(2000, 1, 1)}})
    await _expect(403, _log(env, day="2026-12-08", reason="forgot"), "closed")
    # ...or an admin closes it early. Time already logged stays.
    second = await _grant(env)
    closed = await entries_api.revoke_backfill_grant(second.id, None, env.admin)
    assert not closed.active and closed.revoked_by_name == "Ada Admin"
    await _expect(403, _log(env, day="2026-12-08", reason="forgot"), "closed")
    assert await TimeEntry.get(PydanticObjectId(entry.id)) is not None
    assert await entries_api.list_backfill_grants(False, env.admin) == []
    assert len(await entries_api.list_backfill_grants(True, env.admin)) == 2


async def test_only_admins_open_past_dates_and_never_for_themselves(env):
    await _expect(403, _grant(env, by=env.lead), "Only admins")
    await _expect(403, _grant(env, user=env.admin), "Another admin")
    await _expect(400, _grant(env, end="2026-12-20"), "past dates")
    with pytest.raises(ValidationError):
        BackfillGrantCreate(user_id="x", from_date="2026-12-10", to_date="2026-12-01")
    with pytest.raises(ValidationError):
        BackfillGrantCreate(user_id="x", from_date="2026-12-01", to_date="2026-12-02", days_open=31)
    await _expect(403, entries_api.list_backfill_grants(False, env.volunteer))


async def test_admin_logs_time_for_a_volunteer_but_someone_else_approves(env):
    entry = await _logged_by_admin(env, day="2026-12-02")
    assert entry.user_name == "Vol One" and entry.entered_by_name == "Ada Admin" and entry.is_late
    assert entry.history[0].by_name == "Ada Admin"
    added = await Notification.find_one(Notification.user_id == str(env.volunteer.id))
    assert added and added.type == "time_entry_added"

    # The admin who logged it can't approve it, and it isn't in their queue.
    review = entries_api.ReviewWithRevision(status="approved")
    await _expect(403, entries_api.review_entry(entry.id, review, None, env.admin), "someone else")
    assert await entries_api.list_entries_to_review(TimeEntryStatus.PENDING, env.admin) == []
    done = await entries_api.review_entry(entry.id, review, None, env.lead)
    assert done.status == TimeEntryStatus.APPROVED

    # Still needs a reason, a real project member, and an admin.
    await _expect(400, entries_api.create_entry(
        _input(env.pid, day="2026-12-03", user_id=str(env.volunteer.id)), None, env.admin), "say why")
    await _expect(403, entries_api.create_entry(
        _input(env.pid, day="2026-12-03", reason="x", user_id=str(env.outsider.id)), None, env.admin), "isn't on that project")
    await _expect(403, entries_api.create_entry(
        _input(env.pid, day="2026-12-03", reason="x", user_id=str(env.volunteer.id)), None, env.lead), "Only admins")
    # An admin's own past time goes through the same rules as anyone's.
    await _expect(403, entries_api.create_entry(_input(env.pid, day="2026-12-03", reason="x"), None, env.admin))
    await _expect(403, entries_api.list_loggable_projects(str(env.volunteer.id), env.other))


async def test_a_sent_back_entry_in_a_closed_week_can_still_be_fixed(env):
    entry = await _logged_by_admin(env, day="2026-12-02")
    sent_back = await entries_api.review_entry(
        entry.id, entries_api.ReviewWithRevision(status="rejected", note="Check-out was 16:00"), None, env.lead)
    fixed = await entries_api.update_entry(
        entry.id, _input(env.pid, day="2026-12-02", check_out="16:00", reason="Corrected"), None,
        revision=sent_back.revision, current_user=env.volunteer)
    assert fixed.status == TimeEntryStatus.PENDING and fixed.check_out == "16:00"
    # Moving it to another closed date is not a fix.
    again = await entries_api.review_entry(
        entry.id, entries_api.ReviewWithRevision(status="rejected", note="Wrong day"), None, env.lead)
    await _expect(403, entries_api.update_entry(
        entry.id, _input(env.pid, day="2026-12-03", reason="Moved"), None,
        revision=again.revision, current_user=env.volunteer), "closed")
    # Whoever logged it may delete it while it's never been approved.
    await entries_api.delete_entry(entry.id, None, env.admin)
    assert await TimeEntry.get(PydanticObjectId(entry.id)) is None


def test_last_week_stays_open_until_its_deadline(monkeypatch):
    def _monday_noon(week_id=None):
        start, _ = get_week_boundaries(week_id)
        return start + timedelta(days=7, hours=12)

    monkeypatch.setattr(rules, "get_submission_deadline", _monday_noon)
    assert rules.open_from(datetime(2026, 12, 14, 9, 0)) == date(2026, 12, 7)
    assert rules.open_from(datetime(2026, 12, 14, 13, 0)) == date(2026, 12, 14)


# --- approval -----------------------------------------------------------------

async def test_nobody_approves_their_own_time(env):
    entry = await _log(env, user=env.lead)
    review = entries_api.ReviewWithRevision(status="approved")
    await _expect(403, entries_api.review_entry(entry.id, review, None, env.lead), "your own")
    # Another admin can.
    done = await entries_api.review_entry(entry.id, review, None, env.admin)
    assert done.status == TimeEntryStatus.APPROVED


async def test_lead_or_reviewer_approves_others_cannot(env):
    entry = await _log(env)
    review = entries_api.ReviewWithRevision(status="approved", revision=entry.revision)
    await _expect(403, entries_api.review_entry(entry.id, review, None, env.other))
    done = await entries_api.review_entry(entry.id, review, None, env.lead)
    assert done.status == TimeEntryStatus.APPROVED and done.ever_approved
    assert done.reviewed_by_name == "Pat Lead"
    await _expect(400, entries_api.review_entry(entry.id, review, None, env.admin), "isn't awaiting")


async def test_reject_needs_a_note_and_notifies(env):
    with pytest.raises(ValidationError):
        entries_api.ReviewWithRevision(status="rejected")
    entry = await _log(env)
    done = await entries_api.review_entry(
        entry.id, entries_api.ReviewWithRevision(status="rejected", note="Wrong project"), None, env.lead)
    assert done.status == TimeEntryStatus.REJECTED
    notes = await Notification.find_all().to_list()
    assert notes and "Wrong project" in notes[0].body


async def test_cannot_approve_a_version_you_have_not_seen(env):
    entry = await _log(env)
    await entries_api.update_entry(entry.id, _input(env.pid, description="Sorted and packed"), None,
                                   revision=entry.revision, current_user=env.volunteer)
    stale = entries_api.ReviewWithRevision(status="approved", revision=entry.revision)
    await _expect(409, entries_api.review_entry(entry.id, stale, None, env.lead))


async def test_review_queue_scoped_to_lead_projects(env, monkeypatch):
    await _log(env)
    monkeypatch.setattr(entries_api, "_lead_project_ids", lambda user: _ids(user, env))
    assert len(await entries_api.list_entries_to_review(TimeEntryStatus.PENDING, env.lead)) == 1
    assert await entries_api.list_entries_to_review(TimeEntryStatus.PENDING, env.other) == []
    assert await entries_api.list_entries_to_review(TimeEntryStatus.PENDING, env.volunteer) == []
    assert len(await entries_api.list_entries_to_review(TimeEntryStatus.PENDING, env.admin)) == 1


async def _ids(user, env):
    return {env.pid} if user.id == env.lead.id else set()


# --- corrections --------------------------------------------------------------

async def _approved(env, **kw):
    entry = await _log(env, **kw)
    return await entries_api.review_entry(entry.id, entries_api.ReviewWithRevision(status="approved"), None, env.lead)


async def test_changing_approved_time_needs_a_reason_and_reapproval(env):
    entry = await _approved(env)
    await _expect(400, entries_api.update_entry(entry.id, _input(env.pid, check_out="18:00"), None,
                                                revision=None, current_user=env.volunteer), "approved")
    changed = await entries_api.update_entry(entry.id, _input(env.pid, check_out="18:00", reason="Stayed late"),
                                             None, revision=None, current_user=env.volunteer)
    assert changed.status == TimeEntryStatus.PENDING and changed.ever_approved
    assert changed.minutes == 510 and changed.reviewed_by_name is None
    edit = changed.history[-1]
    assert edit.action == "edited" and edit.reason == "Stayed late"
    assert edit.changes["check_out"] == ["17:00", "18:00"]
    assert edit.changes["minutes"] == [450, 510]


async def test_editing_after_the_week_closed_marks_it_late(env):
    entry = await _log(env, day="2026-12-14")
    # Moving it back into a closed week needs that week opened...
    await _expect(403, entries_api.update_entry(entry.id, _input(env.pid, day="2026-12-02", reason="Wrong day"), None,
                                                revision=None, current_user=env.volunteer), "closed")
    await _grant(env)
    # ...and a reason.
    await _expect(400, entries_api.update_entry(entry.id, _input(env.pid, day="2026-12-02"), None,
                                                revision=None, current_user=env.volunteer), "closed")
    moved = await entries_api.update_entry(entry.id, _input(env.pid, day="2026-12-02", reason="Wrong day"),
                                           None, revision=None, current_user=env.volunteer)
    assert moved.is_late and moved.late_reason == "Wrong day"


async def test_only_the_owner_edits(env):
    entry = await _log(env)
    await _expect(403, entries_api.update_entry(entry.id, _input(env.pid), None, revision=None, current_user=env.lead))


async def test_approved_time_is_never_deleted_only_voided(env):
    pending = await _log(env, day="2026-12-14")
    await entries_api.delete_entry(pending.id, None, env.volunteer)
    assert await TimeEntry.get(PydanticObjectId(pending.id)) is None

    approved = await _approved(env)
    await _expect(400, entries_api.delete_entry(approved.id, None, env.volunteer), "can't be deleted")
    await _expect(403, entries_api.void_entry(approved.id, TimeEntryVoid(reason="dup"), None, env.volunteer))
    voided = await entries_api.void_entry(approved.id, TimeEntryVoid(reason="Duplicate of paper log"), None, env.lead)
    assert voided.status == TimeEntryStatus.VOIDED
    await _expect(400, entries_api.update_entry(approved.id, _input(env.pid, reason="x"), None,
                                                revision=None, current_user=env.volunteer), "voided")
    # A voided shift no longer blocks the time slot.
    again = await _log(env)
    assert again.status == TimeEntryStatus.PENDING


# --- timesheets ------------------------------------------------------------

async def test_timesheet_counts_only_approved_hours_and_verifies(env):
    late = await _logged_by_admin(env, day="2026-12-08")  # week of 7th, logged by an admin
    await entries_api.review_entry(late.id, entries_api.ReviewWithRevision(status="approved"), None, env.lead)
    await _approved(env)  # 15th, 7.5h
    await _log(env, day="2026-12-14", check_in="10:00", check_out="12:00", break_minutes=0)  # pending

    sheet = await sheets_api.create_timesheet(
        TimesheetCreate(start_date="2026-12-01", end_date="2026-12-15"), None, env.volunteer)
    assert sheet.total_minutes == 900
    assert len(sheet.rows) == 2 and sheet.rows[0].approved_by_name == "Pat Lead"
    # The official copy carries no entry or approval dates, late or not.
    row = sheet.rows[0].model_dump()
    assert not {"entered_at", "is_late", "late_reason", "approved_at"} & row.keys()
    assert sheet.pending_minutes == 120 and len(sheet.pending_rows) == 1
    assert [(w.week_start, w.minutes) for w in sheet.weekly_totals] == [("2026-12-07", 450), ("2026-12-14", 450)]
    assert sheet.verify_url.endswith(f"/verify/{sheet.verification_code}")

    typed = sheet.verification_code.replace("-", "").lower()
    verified = await sheets_api.verify_timesheet(typed)
    assert verified.total_minutes == 900 and verified.matches_current_records
    assert not hasattr(verified, "user_email")

    # Correcting an approved entry afterwards is visible to whoever verifies.
    first = await TimeEntry.find_one(TimeEntry.work_date == "2026-12-15")
    await entries_api.update_entry(str(first.id), _input(env.pid, check_out="16:00", reason="Left early"),
                                   None, revision=None, current_user=env.volunteer)
    assert (await sheets_api.verify_timesheet(sheet.verification_code)).matches_current_records is False
    await _expect(404, sheets_api.verify_timesheet("AAAA-BBBB-CCCC"))


async def test_timesheet_permissions_and_range(env):
    with pytest.raises(ValidationError):
        TimesheetCreate(start_date="2026-12-10", end_date="2026-12-01")
    with pytest.raises(ValidationError):
        TimesheetCreate(start_date="2025-01-01", end_date="2026-12-01")
    await _expect(400, sheets_api.create_timesheet(
        TimesheetCreate(start_date="2026-12-01", end_date="2026-12-20"), None, env.volunteer), "haven't happened")
    for_other = TimesheetCreate(start_date="2026-12-01", end_date="2026-12-15", user_id=str(env.volunteer.id))
    await _expect(403, sheets_api.create_timesheet(for_other, None, env.other))
    issued = await sheets_api.create_timesheet(for_other, None, env.admin)
    assert issued.user_name == "Vol One" and issued.generated_by_name == "Ada Admin"
    await _expect(403, sheets_api.get_timesheet(issued.id, env.other))
    assert (await sheets_api.get_timesheet(issued.id, env.volunteer)).id == issued.id


# --- names ------------------------------------------------------------------

async def test_name_is_validated_and_carried_to_time_entries(env, monkeypatch):
    for bad in ("A", "   ", "1234", "x" * 101):
        with pytest.raises(ValidationError):
            UserUpdate(name=bad)
    assert UserUpdate(name="  Maria   de la  Cruz ").name == "Maria de la Cruz"

    await _log(env)

    async def _response(user):
        return user.name

    monkeypatch.setattr(users_api, "build_user_response", _response)  # unrelated profile assembly
    await users_api.update_current_user_profile(UserUpdate(name="Vol One-Smith"), None, env.volunteer)
    entry = await TimeEntry.find_one(TimeEntry.user_id == str(env.volunteer.id))
    assert entry.user_name == "Vol One-Smith"
