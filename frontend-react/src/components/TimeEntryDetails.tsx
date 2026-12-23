import { format } from 'date-fns';
import type { TimeEntry, TimeEntryRevision, TimeEntryStatus } from '../lib/api';
import { parseServerTime } from '../lib/serverTime';
import { Badge } from './ui';
import { formatMinutes, longDate, mondayOf } from '../lib/timeFormat';

const STATUS: Record<TimeEntryStatus, { label: string; variant: 'draft' | 'submitted' | 'reviewed' | 'admin' }> = {
    pending: { label: 'Awaiting approval', variant: 'submitted' },
    approved: { label: 'Approved', variant: 'reviewed' },
    rejected: { label: 'Needs a change', variant: 'admin' },
    voided: { label: 'Voided', variant: 'draft' },
};

export function TimeEntryStatusBadge({ status }: { status: TimeEntryStatus }) {
    return <Badge variant={STATUS[status].variant}>{STATUS[status].label}</Badge>;
}

const FIELD_LABELS: Record<string, string> = {
    project_name: 'Project',
    work_date: 'Day',
    check_in: 'Check-in',
    check_out: 'Check-out',
    break_minutes: 'Break',
    description: 'Work',
    minutes: 'Hours',
};

function showValue(field: string, value: unknown): string {
    if (value == null || value === '') return '—';
    if (field === 'minutes') return formatMinutes(Number(value));
    if (field === 'break_minutes') return `${value} min`;
    return String(value);
}

const ACTIONS: Record<TimeEntryRevision['action'], string> = {
    created: 'Logged',
    edited: 'Changed',
    approved: 'Approved',
    rejected: 'Sent back',
    voided: 'Voided',
};

const when = (iso: string) => format(parseServerTime(iso), "MMM d, yyyy 'at' h:mm a");

/** The reasons and decisions a reviewer needs before deciding, and the volunteer needs to fix it. */
export function TimeEntryNotes({ entry }: { entry: TimeEntry }) {
    return (
        <>
            {entry.entered_by_name && (
                <p className="time-entry-note">Logged by {entry.entered_by_name} on the volunteer's behalf.</p>
            )}
            {entry.is_late && (
                <p className="time-entry-note">
                    <strong>Entered {format(parseServerTime(entry.entered_at), 'MMM d, yyyy')}</strong>, after the week of{' '}
                    {longDate(mondayOf(entry.work_date))} had closed.
                    {entry.late_reason && <> Reason: {entry.late_reason}</>}
                </p>
            )}
            {entry.status === 'rejected' && entry.review_note && (
                <p className="time-entry-note is-warning">
                    <strong>{entry.reviewed_by_name ?? 'A reviewer'} sent this back:</strong> {entry.review_note}
                </p>
            )}
            {entry.status === 'voided' && (
                <p className="time-entry-note">
                    <strong>Voided by {entry.reviewed_by_name ?? 'a reviewer'}:</strong> {entry.review_note}. It no longer counts on any timesheet.
                </p>
            )}
        </>
    );
}

export function TimeEntryHistory({ history }: { history: TimeEntryRevision[] }) {
    if (history.length === 0) return null;
    return (
        <details className="trust-perf-table time-entry-history">
            <summary>History ({history.length})</summary>
            <ol>
                {history.map((rev, i) => (
                    <li key={`${rev.at}-${i}`}>
                        <span className="time-entry-history-head">
                            {ACTIONS[rev.action]} by {rev.by_name}, {when(rev.at)}
                        </span>
                        {Object.entries(rev.changes).map(([field, [before, after]]) => (
                            <span key={field} className="time-entry-history-change tabular">
                                {FIELD_LABELS[field] ?? field}: {showValue(field, before)} → {showValue(field, after)}
                            </span>
                        ))}
                        {rev.reason && <span className="time-entry-history-reason">“{rev.reason}”</span>}
                    </li>
                ))}
            </ol>
        </details>
    );
}
