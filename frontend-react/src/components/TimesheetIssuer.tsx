import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { endOfMonth, format, parseISO, startOfMonth, subMonths } from 'date-fns';
import { api } from '../lib/api';
import type { TimesheetSummary, User } from '../lib/api';
import { parseServerTime } from '../lib/serverTime';
import { Button, Card, CardHeader, CardTitle, Input } from './ui';
import { decimalHours, isoDate, longDate, mondayOf, shiftDays, todayIso } from '../lib/timeFormat';

type Preset = 'this-week' | 'last-week' | 'this-month' | 'last-month' | 'custom';

function rangeFor(preset: Preset): [string, string] | null {
    const today = todayIso();
    const monday = mondayOf(today);
    switch (preset) {
        case 'this-week': return [monday, today];
        case 'last-week': return [shiftDays(monday, -7), shiftDays(monday, -1)];
        case 'this-month': return [isoDate(startOfMonth(parseISO(today))), today];
        case 'last-month': {
            const last = subMonths(parseISO(today), 1);
            return [isoDate(startOfMonth(last)), isoDate(endOfMonth(last))];
        }
        default: return null;
    }
}

const PRESETS: { value: Preset; label: string }[] = [
    { value: 'this-week', label: 'This week' },
    { value: 'last-week', label: 'Last week' },
    { value: 'this-month', label: 'This month' },
    { value: 'last-month', label: 'Last month' },
    { value: 'custom', label: 'Choose dates' },
];

/** Issue an official timesheet, and list the ones already issued. */
export function TimesheetIssuer({ canIssueForOthers, currentUserId }: { canIssueForOthers: boolean; currentUserId?: string }) {
    const navigate = useNavigate();
    const [preset, setPreset] = useState<Preset>('last-week');
    const [start, setStart] = useState(() => rangeFor('last-week')![0]);
    const [end, setEnd] = useState(() => rangeFor('last-week')![1]);
    const [people, setPeople] = useState<User[]>([]);
    const [personId, setPersonId] = useState<string>('');
    const [issued, setIssued] = useState<TimesheetSummary[]>([]);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);

    const targetId = personId || currentUserId || '';

    useEffect(() => {
        if (!canIssueForOthers) return;
        let cancelled = false;
        api.getAllUsersComplete()
            .then((list) => { if (!cancelled) setPeople(list.filter((u) => u.is_active).sort((a, b) => a.name.localeCompare(b.name))); })
            .catch(() => { /* no user directory access: they can still issue their own */ });
        return () => { cancelled = true; };
    }, [canIssueForOthers]);

    useEffect(() => {
        let cancelled = false;
        api.getTimesheets(personId && personId !== currentUserId ? personId : undefined)
            .then((list) => { if (!cancelled) setIssued(list); })
            .catch(() => { if (!cancelled) setIssued([]); });
        return () => { cancelled = true; };
    }, [personId, currentUserId]);

    const choose = (value: Preset) => {
        setPreset(value);
        const range = rangeFor(value);
        if (range) { setStart(range[0]); setEnd(range[1]); }
        setErrors({});
    };

    const issue = async (e: React.FormEvent) => {
        e.preventDefault();
        const today = todayIso();
        const next: Record<string, string> = {};
        if (!start) next.start = 'Choose the first day.';
        if (!end) next.end = 'Choose the last day.';
        if (start && end && end < start) next.end = 'The last day must be on or after the first day.';
        if (end > today) next.end = "A timesheet can't include days that haven't happened yet.";
        setErrors(next);
        if (Object.keys(next).length) return;

        setSaving(true);
        try {
            const sheet = await api.createTimesheet({
                start_date: start,
                end_date: end,
                user_id: personId && personId !== currentUserId ? personId : undefined,
            });
            navigate(`/timesheets/${sheet.id}`);
        } catch (err) {
            setErrors({ form: err instanceof Error ? err.message : 'The timesheet could not be issued.' });
            setSaving(false);
        }
    };

    return (
        <div style={{ display: 'grid', gap: '1.5rem' }}>
            <Card>
                <CardHeader><CardTitle>Issue a timesheet</CardTitle></CardHeader>
                <p className="form-hint" style={{ marginTop: 0 }}>
                    Only approved hours are counted; time still awaiting approval is listed separately. Each timesheet
                    gets a code that anyone, such as a school official, can check at{' '}
                    <span className="tabular">{window.location.origin}/verify</span>.
                </p>
                <form onSubmit={issue} noValidate>
                    {canIssueForOthers && people.length > 0 && (
                        <div className="form-group">
                            <label className="form-label" htmlFor="timesheet-person">Person</label>
                            <select id="timesheet-person" className="form-select" value={targetId}
                                onChange={(e) => setPersonId(e.target.value)}>
                                {people.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}
                            </select>
                        </div>
                    )}
                    <fieldset className="timesheet-presets">
                        <legend className="form-label">Period</legend>
                        {PRESETS.map((p) => (
                            <label key={p.value} className={`timesheet-preset ${preset === p.value ? 'is-selected' : ''}`}>
                                <input type="radio" name="timesheet-period" value={p.value}
                                    checked={preset === p.value} onChange={() => choose(p.value)} />
                                {p.label}
                            </label>
                        ))}
                    </fieldset>
                    <div className="time-entry-grid">
                        <Input label="First day" type="date" value={start} max={todayIso()}
                            onChange={(e) => { setStart(e.target.value); setPreset('custom'); }} error={errors.start} />
                        <Input label="Last day" type="date" value={end} max={todayIso()}
                            onChange={(e) => { setEnd(e.target.value); setPreset('custom'); }} error={errors.end} />
                    </div>
                    {errors.form && <p className="form-error" role="alert">{errors.form}</p>}
                    <Button type="submit" variant="primary" size="sm" isLoading={saving}>Issue timesheet</Button>
                </form>
            </Card>

            <Card>
                <CardHeader><CardTitle>Issued timesheets</CardTitle></CardHeader>
                {issued.length === 0 ? (
                    <p className="page-tab-empty" style={{ margin: 0 }}>None issued yet.</p>
                ) : (
                    <div className="decision-list">
                        {issued.map((s) => (
                            <div key={s.id} className="decision-row">
                                <div className="decision-row-main">
                                    <Link to={`/timesheets/${s.id}`} className="decision-row-title">
                                        {longDate(s.start_date)} to {longDate(s.end_date)}
                                    </Link>
                                    <div className="decision-row-meta tabular">
                                        {decimalHours(s.total_minutes)} approved hours · issued{' '}
                                        {format(parseServerTime(s.generated_at), 'MMM d, yyyy')} by {s.generated_by_name} · {s.verification_code}
                                    </div>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </Card>
        </div>
    );
}
