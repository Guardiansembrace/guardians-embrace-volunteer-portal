import { useCallback, useEffect, useState } from 'react';
import { format } from 'date-fns';
import { api } from '../lib/api';
import type { BackfillGrant, ProjectOption, TimeEntry, User } from '../lib/api';
import { parseServerTime } from '../lib/serverTime';
import { Button, Card, CardHeader, CardTitle, Input, Textarea } from './ui';
import { TimeEntryForm } from './TimeEntryForm';
import { formatMinutes, longDate, shiftDays, todayIso } from '../lib/timeFormat';

const DAYS_OPEN = [1, 3, 7, 14, 30];

const until = (iso: string) => format(parseServerTime(iso), "EEE, MMM d 'at' h:mm a");

/**
 * Admin tools for time from weeks that have already closed: log it on a
 * volunteer's behalf, or open those dates to them for a few days.
 */
export function PastTimeAdmin({ currentUserId, openFrom }: { currentUserId?: string; openFrom?: string }) {
    const [people, setPeople] = useState<User[]>([]);

    useEffect(() => {
        let cancelled = false;
        api.getAllUsersComplete()
            .then((list) => {
                if (cancelled) return;
                setPeople(list.filter((u) => u.is_active && u.id !== currentUserId).sort((a, b) => a.name.localeCompare(b.name)));
            })
            .catch(() => undefined);
        return () => { cancelled = true; };
    }, [currentUserId]);

    return (
        <div style={{ display: 'grid', gap: '1.5rem' }}>
            <LogForSomeone people={people} openFrom={openFrom} />
            <OpenPastDates people={people} />
        </div>
    );
}

function PersonSelect({ id, people, value, onChange, error }: {
    id: string;
    people: User[];
    value: string;
    onChange: (id: string) => void;
    error?: string;
}) {
    return (
        <div className="form-group">
            <label className="form-label" htmlFor={id}>Volunteer</label>
            <select id={id} className="form-select" value={value} onChange={(e) => onChange(e.target.value)}
                aria-invalid={error ? true : undefined}>
                <option value="">Choose a volunteer…</option>
                {people.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.email})</option>)}
            </select>
            {error && <p className="form-error">{error}</p>}
        </div>
    );
}

function LogForSomeone({ people, openFrom }: { people: User[]; openFrom?: string }) {
    const [personId, setPersonId] = useState('');
    const [projects, setProjects] = useState<ProjectOption[] | null>(null);
    const [formKey, setFormKey] = useState(0);
    const [done, setDone] = useState<string | null>(null);
    const person = people.find((u) => u.id === personId);

    useEffect(() => {
        if (!personId) return;
        let cancelled = false;
        api.getLoggableProjects(personId)
            .then((list) => { if (!cancelled) setProjects(list); })
            .catch(() => { if (!cancelled) setProjects([]); });
        return () => { cancelled = true; };
    }, [personId]);

    const choose = (id: string) => {
        setPersonId(id);
        setProjects(null);
        setDone(null);
    };

    const saved = (entry: TimeEntry) => {
        setDone(`Logged ${formatMinutes(entry.minutes)} for ${entry.user_name} on ${longDate(entry.work_date)}. `
            + 'They have been notified, and someone other than you has to approve it.');
        setFormKey((k) => k + 1);
    };

    return (
        <Card>
            <CardHeader><CardTitle>Log time for someone</CardTitle></CardHeader>
            <p className="form-hint" style={{ marginTop: 0 }}>
                For a volunteer who asks you to add hours they missed. The entry is theirs, shows that you logged it,
                and needs approving by someone other than you.
            </p>
            <PersonSelect id="past-log-person" people={people} value={personId} onChange={choose} />
            {done && <p className="form-success" role="status">{done}</p>}
            {person && projects === null && <p className="form-hint">Loading their projects…</p>}
            {person && projects && projects.length === 0 && (
                <p className="form-hint">{person.name} isn't on any project yet. Add them to one first.</p>
            )}
            {person && projects && projects.length > 0 && (
                <TimeEntryForm
                    key={`${personId}-${formKey}`}
                    projects={projects}
                    defaultDate={shiftDays(todayIso(), -1)}
                    openFrom={openFrom}
                    forUser={{ id: person.id, name: person.name }}
                    onSaved={saved}
                    onCancel={() => choose('')}
                />
            )}
        </Card>
    );
}

function OpenPastDates({ people }: { people: User[] }) {
    const [personId, setPersonId] = useState('');
    const [fromDate, setFromDate] = useState('');
    const [toDate, setToDate] = useState('');
    const [daysOpen, setDaysOpen] = useState(7);
    const [note, setNote] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);
    const [done, setDone] = useState<string | null>(null);
    const [grants, setGrants] = useState<BackfillGrant[]>([]);
    const [closingId, setClosingId] = useState<string | null>(null);

    const load = useCallback(async () => {
        setGrants(await api.getBackfillGrants().catch(() => [] as BackfillGrant[]));
    }, []);
    useEffect(() => { void load(); }, [load]);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        const today = todayIso();
        const next: Record<string, string> = {};
        if (!personId) next.person = 'Choose who can log the time.';
        if (!fromDate) next.from = 'Choose the first date.';
        if (!toDate) next.to = 'Choose the last date.';
        if (fromDate && toDate && toDate < fromDate) next.to = 'The last date must be on or after the first date.';
        if (toDate > today) next.to = 'Only past dates can be opened.';
        setErrors(next);
        if (Object.keys(next).length) return;

        setSaving(true);
        setDone(null);
        try {
            const grant = await api.createBackfillGrant({
                user_id: personId, from_date: fromDate, to_date: toDate, days_open: daysOpen, note: note.trim() || undefined,
            });
            setDone(`${grant.user_name} can log time for ${longDate(grant.from_date)} to ${longDate(grant.to_date)} until ${until(grant.expires_at)}. They have been notified.`);
            setPersonId(''); setFromDate(''); setToDate(''); setNote('');
            await load();
        } catch (err) {
            setErrors({ form: err instanceof Error ? err.message : 'Those dates could not be opened.' });
        } finally {
            setSaving(false);
        }
    };

    const close = async (grant: BackfillGrant) => {
        if (!window.confirm(`Close ${grant.user_name}'s window now? Time they already logged stays.`)) return;
        setClosingId(grant.id);
        try {
            await api.revokeBackfillGrant(grant.id);
            await load();
        } finally {
            setClosingId(null);
        }
    };

    return (
        <Card>
            <CardHeader><CardTitle>Let someone log past dates</CardTitle></CardHeader>
            <p className="form-hint" style={{ marginTop: 0 }}>
                For a longer stretch, such as someone who should have been logging since July. They log the time
                themselves for the dates you choose, until the window closes. Each entry still needs a reason and approval.
            </p>
            <form onSubmit={submit} noValidate>
                <PersonSelect id="past-open-person" people={people} value={personId}
                    onChange={(id) => { setPersonId(id); setDone(null); }} error={errors.person} />
                <div className="time-entry-grid">
                    <Input label="First date" type="date" value={fromDate} max={todayIso()} min="2000-01-01"
                        onChange={(e) => setFromDate(e.target.value)} error={errors.from} />
                    <Input label="Last date" type="date" value={toDate} max={todayIso()} min="2000-01-01"
                        onChange={(e) => setToDate(e.target.value)} error={errors.to} />
                    <div className="form-group">
                        <label className="form-label" htmlFor="past-open-days">Open for</label>
                        <select id="past-open-days" className="form-select" value={daysOpen}
                            onChange={(e) => setDaysOpen(Number(e.target.value))}>
                            {DAYS_OPEN.map((d) => <option key={d} value={d}>{d} day{d === 1 ? '' : 's'}</option>)}
                        </select>
                    </div>
                </div>
                <Textarea label="Note to them (optional)" value={note} onChange={(e) => setNote(e.target.value)}
                    rows={2} maxLength={500} placeholder="For example: Please log your hours from July onwards." />
                {errors.form && <p className="form-error" role="alert">{errors.form}</p>}
                {done && <p className="form-success" role="status">{done}</p>}
                <Button type="submit" variant="primary" size="sm" isLoading={saving}>Open these dates</Button>
            </form>

            <h3 className="past-time-subhead">Open now</h3>
            {grants.length === 0 ? (
                <p className="page-tab-empty" style={{ margin: 0 }}>Nobody has past dates open.</p>
            ) : (
                <div className="decision-list">
                    {grants.map((g) => (
                        <div key={g.id} className="decision-row">
                            <div className="decision-row-main">
                                <div className="decision-row-title">{g.user_name}</div>
                                <div className="decision-row-meta tabular">
                                    {longDate(g.from_date)} to {longDate(g.to_date)} · until {until(g.expires_at)} · opened by {g.granted_by_name}
                                </div>
                                {g.note && <p className="decision-row-body">{g.note}</p>}
                            </div>
                            <div className="decision-row-actions">
                                <Button variant="ghost" size="sm" isLoading={closingId === g.id} onClick={() => void close(g)}>
                                    Close now
                                </Button>
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </Card>
    );
}
