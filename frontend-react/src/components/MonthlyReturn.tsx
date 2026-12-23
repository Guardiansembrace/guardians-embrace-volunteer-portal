import { useState } from 'react';
import { api } from '../lib/api';
import type { MonthlyReturnResult } from '../lib/api';
import { Button, Card, CardHeader, CardTitle, Input } from './ui';
import { formatMoney } from './TrustBalance';

/**
 * Record one month's investment return across every active trust.
 *
 * The figure comes from the investment statement: the percentage the pooled
 * funds gained (or lost) that month. Each trust is credited its month-end
 * balance times that percentage. Re-running a month skips trusts that already
 * have it, so a double click or a retry cannot credit anyone twice.
 */

function previousMonth(now = new Date()): string {
    const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function monthLabel(period: string): string {
    const [y, m] = period.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleString('en-US', { month: 'long', year: 'numeric' });
}

export function MonthlyReturnPanel({ onApplied }: { onApplied: () => Promise<void> | void }) {
    const [period, setPeriod] = useState(previousMonth());
    const [percent, setPercent] = useState('');
    const [note, setNote] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);
    const [result, setResult] = useState<MonthlyReturnResult | null>(null);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        const next: Record<string, string> = {};
        if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) next.period = 'Choose the month the return is for.';
        else if (period >= `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`) {
            next.period = 'Only a month that has finished can be recorded.';
        }
        const raw = percent.trim();
        const n = Number(raw);
        if (!raw) next.percent = 'Enter the month’s return as a percentage.';
        else if (!Number.isFinite(n) || n === 0) next.percent = 'Enter a non-zero percentage, for example 0.65 or -1.2.';
        else if (Math.abs(n) > 50) next.percent = 'A monthly return over 50% is almost certainly a typo.';
        else if (!/^-?\d+(\.\d{1,4})?$/.test(raw)) next.percent = 'Use at most 4 decimal places.';
        setErrors(next);
        if (Object.keys(next).length) return;

        const direction = n > 0 ? 'gain' : 'loss';
        if (!window.confirm(
            `Record a ${Math.abs(n)}% ${direction} for ${monthLabel(period)} on every active trust? `
            + 'Each trust gets its own entry based on its balance at the end of that month. '
            + 'A wrong entry can be corrected or voided in that trust’s ledger.'
        )) return;

        setSaving(true);
        setResult(null);
        try {
            const res = await api.applyMonthlyReturn({ period, return_percent: n, note: note.trim() || undefined });
            setResult(res);
            setPercent('');
            setNote('');
            await onApplied();
        } catch (err) {
            setErrors({ form: err instanceof Error ? err.message : 'Failed to record the return.' });
        } finally {
            setSaving(false);
        }
    };

    return (
        <Card style={{ marginBottom: '1.5rem' }}>
            <CardHeader>
                <CardTitle>Record a monthly investment return</CardTitle>
            </CardHeader>
            <p className="form-hint" style={{ marginTop: 0 }}>
                Enter the percentage from the month&rsquo;s investment statement. Every active trust is credited its
                balance at the end of that month times this figure. These entries drive the return since inception
                and the growth projection each holder sees.
            </p>
            <form onSubmit={submit} noValidate>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0 1rem' }}>
                    <Input
                        label="Month"
                        type="month"
                        value={period}
                        onChange={(e) => setPeriod(e.target.value)}
                        error={errors.period}
                    />
                    <Input
                        label="Return for the month (%)"
                        type="number" step="0.0001" inputMode="decimal"
                        value={percent}
                        onChange={(e) => setPercent(e.target.value)}
                        error={errors.percent}
                        placeholder="0.65"
                    />
                </div>
                <Input
                    label="Note (optional)"
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    maxLength={500}
                    placeholder="Statement reference"
                />
                {errors.form && <p className="form-error">{errors.form}</p>}
                <Button type="submit" variant="primary" size="sm" isLoading={saving}>Record return</Button>
            </form>

            {result && (
                <div className="inline-panel" role="status">
                    <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--color-text-primary)' }}>
                        {result.applied_count > 0
                            ? `${monthLabel(result.period)}: ${result.return_percent}% recorded on ${result.applied_count} trust${result.applied_count === 1 ? '' : 's'}, ${formatMoney(result.total)} in total.`
                            : `${monthLabel(result.period)}: no trust was credited.`}
                    </div>
                    {result.skipped.length > 0 && (
                        <ul style={{ margin: '0.5rem 0 0', paddingLeft: '1.1rem', fontSize: '0.84rem', color: 'var(--color-text-secondary)' }}>
                            {result.skipped.map((s, i) => (
                                <li key={`${s.user_name}-${i}`}>{s.user_name}: {s.reason}</li>
                            ))}
                        </ul>
                    )}
                </div>
            )}
        </Card>
    );
}
