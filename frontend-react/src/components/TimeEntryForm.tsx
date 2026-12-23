import { useState } from 'react';
import { api } from '../lib/api';
import type { ProjectOption, TimeEntry } from '../lib/api';
import { Button, Input, Textarea } from './ui';
import { formatMinutes, mondayOf, previewShift, todayIso } from '../lib/timeFormat';

/**
 * Log or correct one shift.
 *
 * The server decides what is allowed; this form mirrors its arithmetic so the
 * volunteer sees hours as they type, and asks for a reason up front when one
 * will be needed (a closed week, or a change to approved time).
 *
 * With `forUser`, an admin logs the time on that volunteer's behalf.
 */
export function TimeEntryForm({
    projects,
    initial,
    defaultDate,
    openFrom,
    forUser,
    onSaved,
    onCancel,
}: {
    projects: ProjectOption[];
    initial?: TimeEntry | null;
    defaultDate?: string;
    /** The earliest date whose week is still open (from the server). */
    openFrom?: string;
    forUser?: { id: string; name: string };
    onSaved: (entry: TimeEntry) => Promise<void> | void;
    onCancel: () => void;
}) {
    const today = todayIso();
    const [workDate, setWorkDate] = useState(initial?.work_date ?? defaultDate ?? today);
    const [projectId, setProjectId] = useState(initial?.project_id ?? (projects.length === 1 ? projects[0].id : ''));
    const [checkIn, setCheckIn] = useState(initial?.check_in ?? '09:00');
    const [checkOut, setCheckOut] = useState(initial?.check_out ?? '17:00');
    const [breakMinutes, setBreakMinutes] = useState(String(initial?.break_minutes ?? 0));
    const [description, setDescription] = useState(initial?.description ?? '');
    const [reason, setReason] = useState('');
    const [serverWantsReason, setServerWantsReason] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);

    const wasApproved = initial?.status === 'approved';
    // "The week has closed", as the server last told us; it re-checks the real
    // deadline and asks for a reason if this is out of date.
    const closedBefore = openFrom ?? mondayOf(today);
    const pastWeek = workDate < closedBefore || (initial ? initial.work_date < closedBefore : false);
    const needsReason = wasApproved || pastWeek || serverWantsReason;
    const preview = previewShift(checkIn, checkOut, Number(breakMinutes || 0));

    const projectMissing = initial && !projects.some((p) => p.id === initial.project_id);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        const next: Record<string, string> = {};
        if (!workDate) next.workDate = 'Choose the day you worked.';
        else if (workDate > today) next.workDate = "You can't log time for a future date.";
        if (!projectId) next.project = 'Choose the project the time was for.';
        if (!checkIn) next.checkIn = 'Enter when you started.';
        if (!checkOut) next.checkOut = 'Enter when you finished.';
        if (preview && !preview.ok) next.checkOut = preview.message;
        if (!/^\d+$/.test(breakMinutes.trim() || '0')) next.breakMinutes = 'Enter whole minutes, for example 30.';
        if (!description.trim()) next.description = 'Say briefly what you worked on.';
        if (needsReason && !reason.trim()) {
            next.reason = wasApproved
                ? 'This time was approved, so say why it is changing.'
                : 'Say why this is being entered now.';
        }
        setErrors(next);
        if (Object.keys(next).length) return;

        setSaving(true);
        const payload = {
            project_id: projectId,
            work_date: workDate,
            check_in: checkIn,
            check_out: checkOut,
            break_minutes: Number(breakMinutes || 0),
            description: description.trim(),
            reason: reason.trim() || undefined,
            ...(forUser && !initial ? { user_id: forUser.id } : {}),
        };
        try {
            const saved = initial
                ? await api.updateTimeEntry(initial.id, payload, initial.revision)
                : await api.createTimeEntry(payload);
            await onSaved(saved);
        } catch (err) {
            const message = err instanceof Error ? err.message : 'The entry could not be saved.';
            if (/say why/i.test(message)) {
                setServerWantsReason(true);
                setErrors({ reason: message });
            } else {
                setErrors({ form: message });
            }
        } finally {
            setSaving(false);
        }
    };

    return (
        <form onSubmit={submit} noValidate className="inline-panel time-entry-form">
            <div className="time-entry-grid">
                <Input
                    label="Day worked"
                    type="date"
                    max={today}
                    min="2000-01-01"
                    value={workDate}
                    onChange={(e) => setWorkDate(e.target.value)}
                    error={errors.workDate}
                />
                <div className="form-group">
                    <label className="form-label" htmlFor="time-entry-project">Project</label>
                    <select
                        id="time-entry-project"
                        className="form-select"
                        value={projectId}
                        onChange={(e) => setProjectId(e.target.value)}
                        aria-invalid={errors.project ? true : undefined}
                    >
                        <option value="">Choose a project…</option>
                        {projectMissing && initial && <option value={initial.project_id}>{initial.project_name}</option>}
                        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </select>
                    {errors.project && <p className="form-error">{errors.project}</p>}
                </div>
                <Input label="Check-in" type="time" value={checkIn} onChange={(e) => setCheckIn(e.target.value)} error={errors.checkIn} />
                <Input label="Check-out" type="time" value={checkOut} onChange={(e) => setCheckOut(e.target.value)} error={errors.checkOut} />
                <Input
                    label="Break (minutes)"
                    type="number" min="0" step="5" inputMode="numeric"
                    value={breakMinutes}
                    onChange={(e) => setBreakMinutes(e.target.value)}
                    error={errors.breakMinutes}
                />
                <div className="form-group">
                    <span className="form-label">Hours worked</span>
                    <div className="time-entry-preview tabular" aria-live="polite">
                        {preview?.ok
                            ? <>{formatMinutes(preview.minutes)}{preview.overnight && <span className="time-entry-preview-note"> · finishes the next day</span>}</>
                            : '—'}
                    </div>
                </div>
            </div>

            <Textarea
                label="What you worked on"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                error={errors.description}
                rows={2}
                maxLength={1000}
            />

            {needsReason && (
                <Textarea
                    label={wasApproved ? 'Why is this changing?' : 'Why is this being entered now?'}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    error={errors.reason}
                    rows={2}
                    maxLength={1000}
                    placeholder={wasApproved ? 'For example: I left at 4, not 5.' : 'For example: I forgot to log my hours that week.'}
                />
            )}
            {needsReason && (
                <p className="form-hint" style={{ marginTop: '-0.5rem' }}>
                    {wasApproved
                        ? 'The change goes back to your project lead for approval. The original approved times stay in the history.'
                        : forUser
                            ? `That week has closed. Your reason is shown to whoever approves it, which has to be someone other than you. ${forUser.name} is notified.`
                            : 'That week has closed. Your reason is shown to whoever approves it.'}
                </p>
            )}

            {errors.form && <p className="form-error" role="alert">{errors.form}</p>}
            <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                <Button type="submit" variant="primary" size="sm" isLoading={saving}>
                    {initial ? 'Save changes' : 'Log time'}
                </Button>
                <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onCancel}>Cancel</Button>
            </div>
        </form>
    );
}
