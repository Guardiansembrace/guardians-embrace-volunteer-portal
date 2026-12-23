import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { Timesheet, TimeEntry, TimesheetVerification } from '../lib/api';

import { TimeEntryForm } from './TimeEntryForm';
import { TimeApprovals } from './TimeApprovals';
import { PastTimeAdmin } from './PastTimeAdmin';
import TimesheetVerifyPage from '../pages/TimesheetVerifyPage';
import { formatMinutes, previewShift, timesheetCsv } from '../lib/timeFormat';

const mocks = vi.hoisted(() => ({
    api: {
        createTimeEntry: vi.fn(),
        updateTimeEntry: vi.fn(),
        reviewTimeEntry: vi.fn(),
        voidTimeEntry: vi.fn(),
        verifyTimesheet: vi.fn(),
        getAllUsersComplete: vi.fn(),
        getLoggableProjects: vi.fn(),
        getBackfillGrants: vi.fn(),
        createBackfillGrant: vi.fn(),
        revokeBackfillGrant: vi.fn(),
    },
}));

vi.mock('../lib/api', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../lib/api')>()),
    api: mocks.api,
}));

const projects = [{ id: 'p1', name: 'Food Drive' }];

const entry: TimeEntry = {
    id: 'e1', user_id: 'u1', user_email: 'vol@example.org', user_name: 'Vol One',
    project_id: 'p1', project_name: 'Food Drive', work_date: '2026-12-01',
    check_in: '09:00', check_out: '17:00', overnight: false, break_minutes: 30, minutes: 450, hours: 7.5,
    description: 'Sorted donations', status: 'pending', entered_at: '2026-12-16T10:00:00',
    updated_at: '2026-12-16T10:00:00', is_late: true, late_reason: 'Forgot to log during onboarding',
    ever_approved: false, history: [], revision: 0, can_review: true,
};

beforeEach(() => {
    Object.values(mocks.api).forEach((fn) => fn.mockReset());
});

describe('time arithmetic', () => {
    it('matches the server, including shifts past midnight', () => {
        expect(previewShift('09:00', '17:00', 30)).toEqual({ ok: true, minutes: 450, overnight: false });
        expect(previewShift('22:00', '06:00', 0)).toEqual({ ok: true, minutes: 480, overnight: true });
        expect(previewShift('09:00', '09:00', 0)).toMatchObject({ ok: false });
        expect(previewShift('09:00', '10:00', 60)).toMatchObject({ ok: false });
        expect(formatMinutes(450)).toBe('7h 30m');
    });

    it('never lets a spreadsheet run a description as a formula', () => {
        const sheet = {
            rows: [{ ...entry, entry_id: 'e1', description: '=HYPERLINK("http://evil")', approved_by_name: 'Pat' }],
            pending_rows: [], total_minutes: 450, verification_code: 'ABCD-EFGH-JKMN', verify_url: 'http://x/verify/ABCD-EFGH-JKMN',
        } as unknown as Timesheet;
        const csv = timesheetCsv(sheet);
        expect(csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
        expect(csv).toContain('7.50');
    });
});

describe('TimeEntryForm', () => {
    it('shows the hours as you type and asks why a past week is entered late', async () => {
        mocks.api.createTimeEntry.mockResolvedValue(entry);
        const onSaved = vi.fn();
        render(<TimeEntryForm projects={projects} defaultDate="2026-12-01" onSaved={onSaved} onCancel={vi.fn()} />);

        expect(screen.getByText('8h 00m')).toBeInTheDocument();
        await userEvent.clear(screen.getByLabelText('Break (minutes)'));
        await userEvent.type(screen.getByLabelText('Break (minutes)'), '30');
        expect(screen.getByText('7h 30m')).toBeInTheDocument();

        await userEvent.type(screen.getByLabelText('What you worked on'), 'Sorted donations');
        await userEvent.click(screen.getByRole('button', { name: 'Log time' }));
        expect(screen.getByText('Say why this is being entered now.')).toBeInTheDocument();
        expect(mocks.api.createTimeEntry).not.toHaveBeenCalled();

        await userEvent.type(screen.getByLabelText('Why is this being entered now?'), 'Forgot');
        await userEvent.click(screen.getByRole('button', { name: 'Log time' }));
        await waitFor(() => expect(mocks.api.createTimeEntry).toHaveBeenCalledWith({
            project_id: 'p1', work_date: '2026-12-01', check_in: '09:00', check_out: '17:00',
            break_minutes: 30, description: 'Sorted donations', reason: 'Forgot',
        }));
        expect(onSaved).toHaveBeenCalled();
    });

    it('editing approved time asks for a reason and sends the revision', async () => {
        mocks.api.updateTimeEntry.mockResolvedValue(entry);
        const approved = { ...entry, status: 'approved' as const, work_date: new Date().toISOString().slice(0, 10), revision: 3 };
        render(<TimeEntryForm projects={projects} initial={approved} onSaved={vi.fn()} onCancel={vi.fn()} />);
        expect(screen.getByLabelText('Why is this changing?')).toBeInTheDocument();
        await userEvent.type(screen.getByLabelText('Why is this changing?'), 'Left at 4');
        await userEvent.click(screen.getByRole('button', { name: 'Save changes' }));
        await waitFor(() => expect(mocks.api.updateTimeEntry).toHaveBeenCalledWith('e1', expect.objectContaining({ reason: 'Left at 4' }), 3));
    });
});

describe('TimeApprovals', () => {
    it('shows the late reason and needs a note to send time back', async () => {
        mocks.api.reviewTimeEntry.mockResolvedValue({ ...entry, status: 'rejected' });
        render(<TimeApprovals entries={[entry]} onChanged={vi.fn()} />);
        expect(screen.getByText(/Forgot to log during onboarding/)).toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: 'Send back' }));
        await userEvent.click(screen.getByRole('button', { name: 'Send back' }));
        expect(screen.getByText(/Say what needs changing/)).toBeInTheDocument();
        expect(mocks.api.reviewTimeEntry).not.toHaveBeenCalled();

        await userEvent.type(screen.getByLabelText('What needs changing?'), 'Wrong project');
        await userEvent.click(screen.getByRole('button', { name: 'Send back' }));
        expect(mocks.api.reviewTimeEntry).toHaveBeenCalledWith('e1', 'rejected', 0, 'Wrong project');
    });

    it('approves with the revision the reviewer saw', async () => {
        mocks.api.reviewTimeEntry.mockResolvedValue({ ...entry, status: 'approved' });
        render(<TimeApprovals entries={[{ ...entry, revision: 2 }]} onChanged={vi.fn()} />);
        await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
        expect(mocks.api.reviewTimeEntry).toHaveBeenCalledWith('e1', 'approved', 2);
    });
});

describe('TimesheetVerifyPage', () => {
    const result: TimesheetVerification = {
        user_name: 'Vol One', organisation: "Guardian's Embrace", start_date: '2026-12-01', end_date: '2026-12-15',
        rows: [{ entry_id: 'e1', work_date: '2026-12-01', check_in: '09:00', check_out: '17:00', overnight: false,
            break_minutes: 30, minutes: 450, project_name: 'Food Drive', description: 'Sorted',
            approved_by_name: 'Pat Lead' }],
        weekly_totals: [{ week_start: '2026-11-30', minutes: 450 }], total_minutes: 450, timezone: 'America/New_York',
        generated_at: '2026-12-16T12:00:00', verification_code: 'ABCD-EFGH-JKMN', content_hash: 'abc',
        matches_current_records: false,
    };

    it('says when the records changed after the copy was issued', async () => {
        mocks.api.verifyTimesheet.mockResolvedValue(result);
        render(
            <MemoryRouter initialEntries={['/verify/ABCD-EFGH-JKMN']}>
                <Routes><Route path="/verify/:code" element={<TimesheetVerifyPage />} /></Routes>
            </MemoryRouter>
        );
        expect(await screen.findByText('Genuine, but the records have changed since it was issued')).toBeInTheDocument();
        expect(screen.getByText('Pat Lead')).toBeInTheDocument();
        expect(screen.queryByText(/Entered/)).not.toBeInTheDocument();
        expect(mocks.api.verifyTimesheet).toHaveBeenCalledWith('ABCD-EFGH-JKMN');
    });

    it('explains an unknown code', async () => {
        mocks.api.verifyTimesheet.mockRejectedValue(new Error('No timesheet has this code.'));
        render(
            <MemoryRouter initialEntries={['/verify/NOPE']}>
                <Routes><Route path="/verify/:code" element={<TimesheetVerifyPage />} /></Routes>
            </MemoryRouter>
        );
        expect(await screen.findByText('No timesheet has this code.')).toBeInTheDocument();
    });
});

describe('PastTimeAdmin', () => {
    const people = [
        { id: 'admin', name: 'Ada Admin', email: 'ada@example.org', is_active: true },
        { id: 'u1', name: 'Vol One', email: 'vol@example.org', is_active: true },
        { id: 'u2', name: 'Gone', email: 'gone@example.org', is_active: false },
    ];

    beforeEach(() => {
        mocks.api.getAllUsersComplete.mockResolvedValue(people);
        mocks.api.getBackfillGrants.mockResolvedValue([]);
        mocks.api.getLoggableProjects.mockResolvedValue(projects);
    });

    it('logs time on a volunteer\'s behalf with a reason', async () => {
        mocks.api.createTimeEntry.mockResolvedValue({ ...entry, user_name: 'Vol One', entered_by_name: 'Ada Admin' });
        render(<PastTimeAdmin currentUserId="admin" openFrom="2026-12-14" />);
        const [personSelect] = await screen.findAllByLabelText('Volunteer');
        await screen.findAllByRole('option', { name: /Vol One/ });
        // Yourself and deactivated accounts aren't offered.
        expect(screen.queryAllByRole('option', { name: /Ada Admin/ })).toHaveLength(0);
        expect(screen.queryAllByRole('option', { name: /Gone/ })).toHaveLength(0);
        await userEvent.selectOptions(personSelect, 'u1');

        expect(await screen.findByLabelText('Day worked')).toBeInTheDocument();
        await userEvent.clear(screen.getByLabelText('Day worked'));
        await userEvent.type(screen.getByLabelText('Day worked'), '2026-12-02');
        await userEvent.type(screen.getByLabelText('What you worked on'), 'Sorted donations');
        await userEvent.type(screen.getByLabelText('Why is this being entered now?'), 'Asked to add it');
        await userEvent.click(screen.getByRole('button', { name: 'Log time' }));

        await waitFor(() => expect(mocks.api.createTimeEntry).toHaveBeenCalled());
        expect(mocks.api.getLoggableProjects).toHaveBeenCalledWith('u1');
        expect(mocks.api.createTimeEntry.mock.calls[0][0]).toMatchObject({
            user_id: 'u1', work_date: '2026-12-02', project_id: 'p1', reason: 'Asked to add it',
        });
        expect(await screen.findByText(/someone other than you has to approve it/)).toBeInTheDocument();
    });

    it('opens past dates for a few days and lists them', async () => {
        const grant = {
            id: 'g1', user_id: 'u1', user_name: 'Vol One', user_email: 'vol@example.org', from_date: '2026-07-01',
            to_date: '2026-11-30', expires_at: '2026-12-24T19:00:00', granted_by_name: 'Ada Admin',
            granted_at: '2026-12-17T19:00:00', active: true, note: 'Log your hours from July',
        };
        mocks.api.createBackfillGrant.mockResolvedValue(grant);
        render(<PastTimeAdmin currentUserId="admin" openFrom="2026-12-14" />);
        expect(await screen.findByText('Nobody has past dates open.')).toBeInTheDocument();

        await userEvent.click(screen.getByRole('button', { name: 'Open these dates' }));
        expect(screen.getByText('Choose who can log the time.')).toBeInTheDocument();
        expect(mocks.api.createBackfillGrant).not.toHaveBeenCalled();

        const selects = screen.getAllByLabelText('Volunteer');
        await userEvent.selectOptions(selects[1], 'u1');
        await userEvent.type(screen.getByLabelText('First date'), '2026-07-01');
        await userEvent.type(screen.getByLabelText('Last date'), '2026-11-30');
        await userEvent.selectOptions(screen.getByLabelText('Open for'), '14');
        mocks.api.getBackfillGrants.mockResolvedValue([grant]);
        await userEvent.click(screen.getByRole('button', { name: 'Open these dates' }));

        await waitFor(() => expect(mocks.api.createBackfillGrant).toHaveBeenCalledWith({
            user_id: 'u1', from_date: '2026-07-01', to_date: '2026-11-30', days_open: 14, note: undefined,
        }));
        expect(await screen.findByText(/opened by Ada Admin/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Close now' })).toBeInTheDocument();
    });
});
