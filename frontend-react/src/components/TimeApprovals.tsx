import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import type { TimeEntry } from '../lib/api';
import { Button, Card, Textarea } from './ui';
import { TimeEntryHistory, TimeEntryNotes } from './TimeEntryDetails';
import { dayLabel, formatMinutes } from '../lib/timeFormat';

type Mode = { id: string; kind: 'reject' | 'void' } | null;

/**
 * Time awaiting your decision: everyone's if you review submissions,
 * otherwise the projects you lead. Your own time never appears here.
 */
export function TimeApprovals({
    entries,
    onChanged,
    emptyText = 'Nothing is waiting for your approval.',
}: {
    entries: TimeEntry[];
    onChanged: () => Promise<void> | void;
    emptyText?: string;
}) {
    const [busy, setBusy] = useState<string | null>(null);
    const [mode, setMode] = useState<Mode>(null);
    const [text, setText] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [bulkResult, setBulkResult] = useState<string | null>(null);

    const byPerson = useMemo(() => {
        const groups = new Map<string, { name: string; email: string; items: TimeEntry[] }>();
        for (const e of entries) {
            const g = groups.get(e.user_id) ?? { name: e.user_name, email: e.user_email, items: [] };
            g.items.push(e);
            groups.set(e.user_id, g);
        }
        return [...groups.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
    }, [entries]);

    const setError = (id: string, message: string) => setErrors((prev) => ({ ...prev, [id]: message }));

    const approve = async (entry: TimeEntry) => {
        setBusy(entry.id);
        setError(entry.id, '');
        try {
            await api.reviewTimeEntry(entry.id, 'approved', entry.revision);
            await onChanged();
        } catch (err) {
            setError(entry.id, err instanceof Error ? err.message : 'Could not approve this entry.');
            await onChanged();
        } finally {
            setBusy(null);
        }
    };

    const submitMode = async (entry: TimeEntry) => {
        if (!mode) return;
        if (!text.trim()) {
            setError(entry.id, mode.kind === 'reject'
                ? 'Say what needs changing, so they can fix it.'
                : 'Say why this time is being voided.');
            return;
        }
        setBusy(entry.id);
        setError(entry.id, '');
        try {
            if (mode.kind === 'reject') await api.reviewTimeEntry(entry.id, 'rejected', entry.revision, text.trim());
            else await api.voidTimeEntry(entry.id, text.trim());
            setMode(null);
            setText('');
            await onChanged();
        } catch (err) {
            setError(entry.id, err instanceof Error ? err.message : 'Could not save the decision.');
            await onChanged();
        } finally {
            setBusy(null);
        }
    };

    const approveAll = async (name: string, items: TimeEntry[]) => {
        const total = items.reduce((sum, e) => sum + e.minutes, 0);
        if (!window.confirm(`Approve all ${items.length} entries for ${name} (${formatMinutes(total)})? Check the late ones and their reasons first.`)) return;
        setBusy(`all-${name}`);
        let approved = 0;
        const failed: string[] = [];
        for (const entry of items) {
            try {
                await api.reviewTimeEntry(entry.id, 'approved', entry.revision);
                approved += 1;
            } catch {
                failed.push(dayLabel(entry.work_date));
            }
        }
        setBulkResult(failed.length
            ? `Approved ${approved} for ${name}. Not approved (changed meanwhile, refresh and check): ${failed.join(', ')}.`
            : `Approved all ${approved} entries for ${name}.`);
        setBusy(null);
        await onChanged();
    };

    if (entries.length === 0) {
        return <p className="page-tab-empty">{emptyText}</p>;
    }

    return (
        <div style={{ display: 'grid', gap: '1.25rem' }}>
            {bulkResult && <p className="inline-panel" role="status" style={{ margin: 0 }}>{bulkResult}</p>}
            {byPerson.map(([userId, group]) => {
                const total = group.items.reduce((sum, e) => sum + e.minutes, 0);
                const lateCount = group.items.filter((e) => e.is_late).length;
                return (
                    <Card key={userId} aria-label={`Time from ${group.name}`}>
                        <div className="flex-between" style={{ gap: '1rem', flexWrap: 'wrap' }}>
                            <div>
                                <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>{group.name}</div>
                                <div className="decision-row-meta tabular">
                                    {group.email} · {group.items.length} {group.items.length === 1 ? 'entry' : 'entries'} · {formatMinutes(total)}
                                    {lateCount > 0 && ` · ${lateCount} entered late`}
                                </div>
                            </div>
                            {group.items.length > 1 && group.items.every((e) => e.status === 'pending') && (
                                <Button variant="outline" size="sm" isLoading={busy === `all-${group.name}`}
                                    onClick={() => void approveAll(group.name, group.items)}>
                                    Approve all {group.items.length}
                                </Button>
                            )}
                        </div>
                        <div className="decision-list">
                            {group.items.map((entry) => (
                                <div key={entry.id} className="decision-row">
                                    <div className="decision-row-main">
                                        <div className="decision-row-title tabular">
                                            {dayLabel(entry.work_date)} · {entry.check_in}–{entry.check_out}
                                            {entry.overnight && ' (+1 day)'} · {formatMinutes(entry.minutes)}
                                        </div>
                                        <div className="decision-row-meta">
                                            {entry.project_name}{entry.break_minutes > 0 && ` · ${entry.break_minutes} min break`}
                                            {entry.ever_approved && ' · a change to time that was approved before'}
                                        </div>
                                        <p className="decision-row-body">{entry.description}</p>
                                        <TimeEntryNotes entry={entry} />
                                        <TimeEntryHistory history={entry.history} />

                                        {mode?.id === entry.id ? (
                                            <div style={{ marginTop: '0.75rem' }}>
                                                <Textarea
                                                    label={mode.kind === 'reject' ? 'What needs changing?' : 'Why is this time being voided?'}
                                                    value={text}
                                                    onChange={(e) => setText(e.target.value)}
                                                    rows={2}
                                                    maxLength={1000}
                                                />
                                                <div className="decision-row-actions">
                                                    <Button variant={mode.kind === 'void' ? 'danger' : 'primary'} size="sm"
                                                        isLoading={busy === entry.id} onClick={() => void submitMode(entry)}>
                                                        {mode.kind === 'reject' ? 'Send back' : 'Void entry'}
                                                    </Button>
                                                    <Button variant="ghost" size="sm" disabled={busy === entry.id}
                                                        onClick={() => { setMode(null); setText(''); }}>
                                                        Cancel
                                                    </Button>
                                                </div>
                                            </div>
                                        ) : (
                                            <div className="decision-row-actions" style={{ marginTop: '0.6rem' }}>
                                                {entry.status === 'pending' && (
                                                    <>
                                                        <Button variant="primary" size="sm" isLoading={busy === entry.id}
                                                            onClick={() => void approve(entry)}>
                                                            Approve
                                                        </Button>
                                                        <Button variant="ghost" size="sm" disabled={busy === entry.id}
                                                            onClick={() => { setMode({ id: entry.id, kind: 'reject' }); setText(''); }}>
                                                            Send back
                                                        </Button>
                                                    </>
                                                )}
                                                <Button variant="ghost" size="sm" disabled={busy === entry.id}
                                                    onClick={() => { setMode({ id: entry.id, kind: 'void' }); setText(''); }}>
                                                    Void
                                                </Button>
                                            </div>
                                        )}
                                        {errors[entry.id] && <p className="form-error" role="alert">{errors[entry.id]}</p>}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </Card>
                );
            })}
        </div>
    );
}
