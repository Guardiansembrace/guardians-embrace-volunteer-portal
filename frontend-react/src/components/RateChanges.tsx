import { useMemo, useState } from 'react';
import { api } from '../lib/api';
import type { RateChangeRequest, RateChangeStatus, TrustRates } from '../lib/api';
import { Badge, Button, Card, CardHeader, CardTitle, Input, Textarea } from './ui';
import { TrustRateReference, formatMoney } from './TrustBalance';
import { format } from 'date-fns';
import { parseServerTime } from '../lib/serverTime';

/**
 * Asking for, and deciding, a change to the agreed support on a trust.
 *
 * Nothing changes until a trust manager approves; approving writes exactly the
 * figures that were asked for. Weekly and daily figures are derived from the
 * monthly one with the same convention the server uses (12 months / 52 weeks /
 * 5 working days), so the preview here matches what will be stored.
 */

const MAX_RATE = 100_000_000;

function statusBadge(status: RateChangeStatus) {
    if (status === 'approved') return <Badge variant="reviewed">Approved</Badge>;
    if (status === 'declined') return <Badge variant="admin">Declined</Badge>;
    if (status === 'cancelled') return <Badge variant="draft">Cancelled</Badge>;
    return <Badge variant="submitted">Awaiting a decision</Badge>;
}

function deriveFromMonthly(monthly: number) {
    const weekly = Math.round((monthly * 12 * 100) / 52) / 100;
    return { weekly, daily: Math.round((weekly * 100) / 5) / 100 };
}

const money = (v?: number | null) => (v == null ? '—' : formatMoney(v));
const hours = (v?: number | null) => (v == null ? '—' : `${v} hrs/week`);

/** Before and after, monthly / weekly / daily / hours, with the changed figures in bold. */
export function RateCompare({ current, requested }: { current: TrustRates; requested: TrustRates }) {
    const rows: { label: string; before: string; after: string }[] = [
        { label: 'Monthly', before: money(current.monthly), after: money(requested.monthly) },
        { label: 'Weekly', before: money(current.weekly), after: money(requested.weekly) },
        { label: 'Daily', before: money(current.daily), after: money(requested.daily) },
        { label: 'Hours', before: hours(current.expected_weekly_hours), after: hours(requested.expected_weekly_hours) },
    ];
    return (
        <div className="rate-compare" role="table" aria-label="Current and requested figures">
            <span role="columnheader" className="rate-compare-head" />
            <span role="columnheader" className="rate-compare-head">Now</span>
            <span role="columnheader" className="rate-compare-head">Requested</span>
            {rows.map((r) => (
                <div key={r.label} role="row" style={{ display: 'contents' }}>
                    <span role="rowheader" className="rate-compare-label">{r.label}</span>
                    <span role="cell">{r.before}</span>
                    <span role="cell" className={r.before !== r.after ? 'is-changed' : undefined}>{r.after}</span>
                </div>
            ))}
        </div>
    );
}

/** The trust holder's view: their agreed support, and a way to ask for a change. */
export function MyRateChange({
    rates,
    requests,
    onChanged,
}: {
    rates?: TrustRates;
    requests: RateChangeRequest[];
    onChanged: () => Promise<void> | void;
}) {
    const pending = requests.find((r) => r.status === 'pending') ?? null;
    const decided = requests.filter((r) => r.status !== 'pending');

    const [showForm, setShowForm] = useState(false);
    const [monthly, setMonthly] = useState('');
    const [weeklyHours, setWeeklyHours] = useState('');
    const [reason, setReason] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);
    const [cancelling, setCancelling] = useState(false);
    const [actionError, setActionError] = useState<string | null>(null);

    const preview = useMemo(() => {
        const n = Number(monthly);
        if (!monthly.trim() || !Number.isFinite(n) || n <= 0) return null;
        return deriveFromMonthly(n);
    }, [monthly]);

    const reset = () => {
        setMonthly(''); setWeeklyHours(''); setReason(''); setErrors({}); setShowForm(false);
    };

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        const next: Record<string, string> = {};
        const m = monthly.trim();
        const h = weeklyHours.trim();
        if (!m && !h) next.form = 'Enter a new monthly rate, new weekly hours, or both.';
        if (m) {
            const n = Number(m);
            if (!Number.isFinite(n) || n <= 0) next.monthly = 'The monthly rate must be greater than zero.';
            else if (n > MAX_RATE) next.monthly = `The monthly rate may not exceed ${formatMoney(MAX_RATE)}.`;
            else if (!/^\d+(\.\d{1,2})?$/.test(m)) next.monthly = 'Use at most 2 decimal places.';
        }
        if (h) {
            const n = Number(h);
            if (!Number.isFinite(n) || n < 0 || n > 168) next.hours = 'Weekly hours must be between 0 and 168.';
        }
        if (!reason.trim()) next.reason = 'Say briefly why the change is needed.';
        setErrors(next);
        if (Object.keys(next).length) return;

        setSaving(true);
        try {
            await api.createRateChangeRequest({
                requested_monthly_rate: m ? Number(m) : undefined,
                requested_weekly_hours: h ? Number(h) : undefined,
                reason: reason.trim(),
            });
            reset();
            await onChanged();
        } catch (err) {
            setErrors({ form: err instanceof Error ? err.message : 'Failed to send the request.' });
        } finally {
            setSaving(false);
        }
    };

    const cancel = async () => {
        if (!pending) return;
        setCancelling(true);
        setActionError(null);
        try {
            await api.cancelRateChangeRequest(pending.id);
            await onChanged();
        } catch (err) {
            setActionError(err instanceof Error ? err.message : 'Failed to cancel the request.');
            await onChanged();
        } finally {
            setCancelling(false);
        }
    };

    return (
        <Card>
            <div className="flex-between" style={{ gap: '1rem', flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <div>
                    <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>Your agreed support</div>
                    <p style={{ margin: '0.2rem 0 0', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                        {rates?.monthly_cents != null
                            ? 'What your monthly figure works out to.'
                            : 'No monthly rate has been set for your trust yet.'}
                    </p>
                </div>
                {!pending && !showForm && (
                    <Button variant="outline" size="sm" onClick={() => setShowForm(true)}>
                        Ask for a change
                    </Button>
                )}
            </div>

            {rates?.monthly_cents != null && <TrustRateReference rates={rates} />}

            {pending && (
                <div className="inline-panel">
                    <div className="flex-between" style={{ gap: '0.75rem', flexWrap: 'wrap' }}>
                        <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Your requested change</span>
                        {statusBadge(pending.status)}
                    </div>
                    <RateCompare current={pending.current} requested={pending.requested} />
                    <p className="decision-row-body">{pending.reason}</p>
                    <p className="form-hint" style={{ marginTop: '0.5rem' }}>
                        Sent {format(parseServerTime(pending.requested_at), 'MMM d, yyyy')}. A trust manager will
                        approve or decline it; nothing changes until then.
                    </p>
                    <Button variant="ghost" size="sm" isLoading={cancelling} onClick={() => void cancel()}>
                        Cancel this request
                    </Button>
                    {actionError && <p className="form-error">{actionError}</p>}
                </div>
            )}

            {showForm && (
                <form onSubmit={submit} noValidate className="inline-panel">
                    <p className="form-hint" style={{ marginTop: 0 }}>
                        Fill in only what should change. Leave a field empty to keep it as it is.
                    </p>
                    <Input
                        label="New monthly rate (USD)"
                        type="number" step="0.01" min="0.01" inputMode="decimal"
                        value={monthly}
                        onChange={(e) => setMonthly(e.target.value)}
                        error={errors.monthly}
                        placeholder={rates?.monthly != null ? String(rates.monthly) : '2500.00'}
                    />
                    {preview && (
                        <p className="form-hint tabular" style={{ marginTop: '-0.5rem' }}>
                            Works out to {formatMoney(preview.weekly)} a week and {formatMoney(preview.daily)} a day.
                        </p>
                    )}
                    <Input
                        label="New expected weekly hours"
                        type="number" step="0.5" min="0" max="168" inputMode="decimal"
                        value={weeklyHours}
                        onChange={(e) => setWeeklyHours(e.target.value)}
                        error={errors.hours}
                        placeholder={rates?.expected_weekly_hours != null ? String(rates.expected_weekly_hours) : '20'}
                    />
                    <Textarea
                        label="Why is the change needed?"
                        value={reason}
                        onChange={(e) => setReason(e.target.value)}
                        error={errors.reason}
                        rows={3}
                        maxLength={2000}
                        placeholder="What has changed in your role or circumstances…"
                    />
                    {errors.form && <p className="form-error">{errors.form}</p>}
                    <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                        <Button type="submit" variant="primary" size="sm" isLoading={saving}>Send request</Button>
                        <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={reset}>Cancel</Button>
                    </div>
                </form>
            )}

            {decided.length > 0 && (
                <div style={{ marginTop: '1.25rem' }}>
                    <div style={{ fontWeight: 600, fontSize: '0.86rem', color: 'var(--color-text-secondary)' }}>
                        Earlier requests
                    </div>
                    <div className="decision-list">
                        {decided.map((r) => (
                            <div key={r.id} className="decision-row">
                                <div className="decision-row-main">
                                    <div className="decision-row-title">
                                        {summarize(r)}
                                    </div>
                                    <div className="decision-row-meta">
                                        {format(parseServerTime(r.requested_at), 'MMM d, yyyy')}
                                        {r.reviewed_by_name ? ` · decided by ${r.reviewed_by_name}` : ''}
                                    </div>
                                    {r.review_note && <p className="decision-row-body">{r.review_note}</p>}
                                </div>
                                {statusBadge(r.status)}
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </Card>
    );
}

function summarize(r: RateChangeRequest): string {
    const parts: string[] = [];
    if (r.requested_monthly_rate_cents != null) parts.push(`${formatMoney(r.requested_monthly_rate_cents / 100)} a month`);
    if (r.requested_weekly_hours != null) parts.push(`${r.requested_weekly_hours} hrs/week`);
    return parts.join(', ') || 'Rate change';
}

/** The trust manager's queue. */
export function RateChangeQueue({
    requests,
    currentUserId,
    isAdmin,
    onChanged,
}: {
    requests: RateChangeRequest[];
    currentUserId?: string;
    isAdmin: boolean;
    onChanged: () => Promise<void> | void;
}) {
    const pending = requests.filter((r) => r.status === 'pending');
    const recent = requests.filter((r) => r.status !== 'pending').slice(0, 5);
    const [notes, setNotes] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState<string | null>(null);
    const [rowError, setRowError] = useState<Record<string, string>>({});

    const decide = async (r: RateChangeRequest, status: 'approved' | 'declined') => {
        setBusy(r.id);
        setRowError((prev) => ({ ...prev, [r.id]: '' }));
        try {
            await api.reviewRateChangeRequest(r.id, status, notes[r.id]?.trim() || undefined);
            setNotes((prev) => ({ ...prev, [r.id]: '' }));
            await onChanged();
        } catch (err) {
            setRowError((prev) => ({ ...prev, [r.id]: err instanceof Error ? err.message : 'Failed to save the decision.' }));
            await onChanged();
        } finally {
            setBusy(null);
        }
    };

    return (
        <Card id="rate-changes" style={{ marginBottom: '1.5rem', scrollMarginTop: '5rem' }}>
            <CardHeader>
                <CardTitle>Rate change requests</CardTitle>
            </CardHeader>
            {pending.length === 0 ? (
                <p className="page-tab-empty" style={{ margin: 0 }}>
                    No rate changes are waiting. When someone asks to change their monthly rate or weekly hours, it appears here.
                </p>
            ) : (
                <div className="decision-list">
                    {pending.map((r) => {
                        const ownRequest = r.user_id === currentUserId;
                        const blocked = ownRequest && !isAdmin;
                        return (
                            <div key={r.id} className="decision-row">
                                <div className="decision-row-main">
                                    <div className="decision-row-title">{r.user_name}</div>
                                    <div className="decision-row-meta">
                                        {r.user_email} · {format(parseServerTime(r.requested_at), 'MMM d, yyyy')}
                                    </div>
                                    <RateCompare current={r.current} requested={r.requested} />
                                    <p className="decision-row-body">{r.reason}</p>
                                    {blocked ? (
                                        <p className="form-hint">This is your own request; another trust manager or an administrator must decide it.</p>
                                    ) : (
                                        <div style={{ marginTop: '0.75rem' }}>
                                            <Textarea
                                                label="Note to the requester (optional)"
                                                value={notes[r.id] ?? ''}
                                                onChange={(e) => setNotes((prev) => ({ ...prev, [r.id]: e.target.value }))}
                                                rows={2}
                                                maxLength={2000}
                                            />
                                            <div className="decision-row-actions">
                                                <Button variant="primary" size="sm" isLoading={busy === r.id}
                                                    onClick={() => void decide(r, 'approved')}>
                                                    Approve and update the trust
                                                </Button>
                                                <Button variant="ghost" size="sm" disabled={busy === r.id}
                                                    onClick={() => void decide(r, 'declined')}>
                                                    Decline
                                                </Button>
                                            </div>
                                        </div>
                                    )}
                                    {rowError[r.id] && <p className="form-error">{rowError[r.id]}</p>}
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
            {recent.length > 0 && (
                <details style={{ marginTop: '1rem' }} className="trust-perf-table">
                    <summary>Recently decided ({recent.length})</summary>
                    <div className="decision-list">
                        {recent.map((r) => (
                            <div key={r.id} className="decision-row">
                                <div className="decision-row-main">
                                    <div className="decision-row-title">{r.user_name} — {summarize(r)}</div>
                                    <div className="decision-row-meta">
                                        {r.reviewed_at ? format(parseServerTime(r.reviewed_at), 'MMM d, yyyy') : ''}
                                        {r.reviewed_by_name ? ` · ${r.reviewed_by_name}` : ''}
                                    </div>
                                </div>
                                {statusBadge(r.status)}
                            </div>
                        ))}
                    </div>
                </details>
            )}
        </Card>
    );
}
