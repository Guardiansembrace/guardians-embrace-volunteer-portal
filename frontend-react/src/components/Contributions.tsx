import { useState } from 'react';
import { api, suggestedGeneralFund } from '../lib/api';
import type { Contribution, ContributionStatus } from '../lib/api';
import { Card, CardHeader, CardTitle, Button, Input, Textarea, Badge } from './ui';
import { formatMoney } from './TrustBalance';
import { HandCoins, Plus, Ban } from 'lucide-react';
import { format } from 'date-fns';
import { parseServerTime } from '../lib/serverTime';

/**
 * Contributions paid into a trust.
 *
 * Declaring a contribution records intent only. An administrator confirms once
 * the deposit lands, and confirmation is what credits the trust — so the
 * balance always reflects money actually received.
 */

const MAX_AMOUNT = 100_000_000;

function amountError(raw: string, { allowZero = false } = {}): string | null {
    if (!raw.trim()) return allowZero ? null : 'Enter an amount.';
    const n = Number(raw);
    if (!Number.isFinite(n)) return 'Enter a valid number.';
    if (n < 0) return 'Amount cannot be negative.';
    if (!allowZero && n === 0) return 'Amount must be greater than zero.';
    if (n > MAX_AMOUNT) return `Amount may not exceed ${formatMoney(MAX_AMOUNT)}.`;
    if (!/^\d+(\.\d{1,2})?$/.test(raw.trim())) return 'Use at most 2 decimal places.';
    return null;
}

export function contributionBadge(status: ContributionStatus) {
    if (status === 'confirmed') return <Badge variant="reviewed">Confirmed</Badge>;
    if (status === 'declined') return <Badge variant="admin">Not confirmed</Badge>;
    if (status === 'cancelled') return <Badge variant="draft">Withdrawn</Badge>;
    if (status === 'reversed') return <Badge variant="admin">Reversed</Badge>;
    return <Badge variant="submitted">Awaiting confirmation</Badge>;
}

/** The trust holder's own view: declare a contribution and track it. */
export function MyContributions({
    contributions,
    onChanged,
}: {
    contributions: Contribution[];
    onChanged: () => Promise<void> | void;
}) {
    const [showForm, setShowForm] = useState(false);
    const [total, setTotal] = useState('');
    const [generalFund, setGeneralFund] = useState('');
    const [source, setSource] = useState('');
    const [reference, setReference] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);
    const [busyId, setBusyId] = useState<string | null>(null);

    // Maxwell's convention, offered as a prompt the giver can override.
    const suggestion = suggestedGeneralFund(Number(total) || 0);
    const showSuggestion = suggestion > 0 && !generalFund.trim();

    const reset = () => {
        setTotal(''); setGeneralFund(''); setSource(''); setReference('');
        setErrors({}); setShowForm(false);
    };

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        const next: Record<string, string> = {};
        const totalErr = amountError(total);
        if (totalErr) next.total = totalErr;
        const gfErr = amountError(generalFund, { allowZero: true });
        if (gfErr) next.generalFund = gfErr;
        if (!totalErr && !gfErr && Number(generalFund || 0) > Number(total)) {
            next.generalFund = 'The General Fund portion cannot be more than the total.';
        }
        setErrors(next);
        if (Object.keys(next).length) return;

        setSaving(true);
        try {
            await api.declareContribution({
                total_amount: Number(total),
                general_fund_amount: generalFund.trim() ? Number(generalFund) : 0,
                source: source.trim() || undefined,
                reference: reference.trim() || undefined,
            });
            reset();
            await onChanged();
        } catch (err) {
            setErrors({ form: err instanceof Error ? err.message : 'Failed to record the contribution.' });
        } finally {
            setSaving(false);
        }
    };

    const withdraw = async (id: string) => {
        setBusyId(id);
        try {
            await api.cancelContribution(id);
            await onChanged();
        } catch {
            /* the row keeps its previous state; the list refresh will correct it */
        } finally {
            setBusyId(null);
        }
    };

    return (
        <Card style={{ marginBottom: '1.5rem' }}>
            <div className="flex-between" style={{ gap: '1rem', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', gap: '0.7rem', alignItems: 'flex-start' }}>
                    <HandCoins size={20} style={{ color: 'var(--color-primary-gold)', flexShrink: 0, marginTop: 2 }} />
                    <div>
                        <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>Contributions</div>
                        <p style={{ margin: '0.15rem 0 0', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                            Tell us about money you have paid in. It is added to your balance once an
                            administrator confirms the deposit arrived.
                        </p>
                    </div>
                </div>
                {!showForm && (
                    <Button variant="ghost" size="sm" onClick={() => setShowForm(true)}>
                        <Plus size={15} style={{ marginRight: '0.35rem' }} />
                        Record one
                    </Button>
                )}
            </div>

            {showForm && (
                <form onSubmit={submit} noValidate style={{ marginTop: '1.25rem' }}>
                    <Input
                        label="Total contribution (USD)"
                        type="number" step="0.01" min="0" inputMode="decimal"
                        value={total}
                        onChange={(e) => setTotal(e.target.value)}
                        error={errors.total}
                        placeholder="1500.00"
                    />

                    <Input
                        label="Of that, given to the General Fund (optional)"
                        type="number" step="0.01" min="0" inputMode="decimal"
                        value={generalFund}
                        onChange={(e) => setGeneralFund(e.target.value)}
                        error={errors.generalFund}
                        placeholder="0.00"
                    />
                    {showSuggestion && (
                        <p className="form-hint" style={{ marginTop: '-0.5rem' }}>
                            On contributions over $1,000 we suggest {formatMoney(suggestion)} to the
                            General Fund.{' '}
                            <button
                                type="button"
                                onClick={() => setGeneralFund(String(suggestion))}
                                style={{
                                    background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                                    color: 'var(--color-primary-gold)', textDecoration: 'underline',
                                    font: 'inherit',
                                }}
                            >
                                Use {formatMoney(suggestion)}
                            </button>
                        </p>
                    )}

                    <Input
                        label="Where it came from (optional)"
                        value={source}
                        onChange={(e) => setSource(e.target.value)}
                        maxLength={200}
                        placeholder="Donor name, or your own transfer"
                    />
                    <Input
                        label="Reference (optional)"
                        value={reference}
                        onChange={(e) => setReference(e.target.value)}
                        maxLength={200}
                        placeholder="Wire or cheque reference, so it can be matched"
                    />

                    {errors.form && <p className="form-error">{errors.form}</p>}

                    <div style={{ display: 'flex', gap: '0.7rem', flexWrap: 'wrap' }}>
                        <Button type="submit" variant="primary" size="sm" isLoading={saving}>
                            Record contribution
                        </Button>
                        <Button type="button" variant="ghost" size="sm" onClick={reset} disabled={saving}>
                            Cancel
                        </Button>
                    </div>
                </form>
            )}

            {contributions.length > 0 && (
                <div style={{ marginTop: '1.25rem', paddingTop: '1rem', borderTop: '1px solid var(--color-border)', display: 'grid', gap: '0.6rem' }}>
                    {contributions.map((c) => (
                        <div key={c.id} style={{
                            display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
                            gap: '1rem', flexWrap: 'wrap',
                        }}>
                            <div>
                                <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--color-text-primary)' }}>
                                    {formatMoney(c.total_amount)}
                                    {c.general_fund_cents > 0 && (
                                        <span style={{ fontWeight: 400, color: 'var(--color-text-muted)' }}>
                                            {' '}({formatMoney(c.general_fund_amount)} to the General Fund)
                                        </span>
                                    )}
                                </div>
                                <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                                    {format(parseServerTime(c.declared_at), 'MMM d, yyyy')}
                                    {c.source ? ` · ${c.source}` : ''}
                                    {c.review_note ? ` · ${c.review_note}` : ''}
                                </div>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                                {contributionBadge(c.status)}
                                {c.status === 'pending' && (
                                    <Button
                                        variant="ghost" size="sm"
                                        isLoading={busyId === c.id}
                                        onClick={() => void withdraw(c.id)}
                                    >
                                        <Ban size={14} style={{ marginRight: '0.3rem' }} />
                                        Withdraw
                                    </Button>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            )}
        </Card>
    );
}

/** The administrator's queue: confirm that declared deposits actually arrived. */
export function ContributionsToConfirm({
    contributions,
    onChanged,
}: {
    contributions: Contribution[];
    onChanged: () => Promise<void> | void;
}) {
    const [notes, setNotes] = useState<Record<string, string>>({});
    const [busyId, setBusyId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);

    const pending = contributions.filter((c) => c.status === 'pending');
    if (pending.length === 0) return null;

    const review = async (id: string, status: 'confirmed' | 'declined') => {
        setBusyId(id);
        setError(null);
        try {
            await api.reviewContribution(id, status, notes[id]?.trim() || undefined);
            setNotes((prev) => ({ ...prev, [id]: '' }));
            await onChanged();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to review the contribution.');
            // Another trust manager may have dealt with it first; show the current state.
            await onChanged();
        } finally {
            setBusyId(null);
        }
    };

    return (
        <Card style={{ marginBottom: '1.5rem' }}>
            <CardHeader>
                <CardTitle>Contributions to confirm ({pending.length})</CardTitle>
            </CardHeader>
            <p style={{ margin: '0 0 1rem', fontSize: '0.88rem', color: 'var(--color-text-muted)' }}>
                Confirm only once the deposit has actually arrived — confirming is what adds the
                money to someone&rsquo;s trust.
            </p>

            <div style={{ display: 'grid', gap: '1rem' }}>
                {pending.map((c) => (
                    <div key={c.id} style={{
                        padding: '1rem', border: '1px solid var(--color-border)',
                        borderRadius: 'var(--radius-sm)',
                    }}>
                        <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>
                            {c.user_name} — {formatMoney(c.total_amount)}
                        </div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: '0.6rem' }}>
                            {c.user_email} · declared {format(parseServerTime(c.declared_at), 'MMM d, yyyy')}
                            {c.source ? ` · from ${c.source}` : ''}
                            {c.reference ? ` · ref ${c.reference}` : ''}
                        </div>
                        <div style={{ fontSize: '0.86rem', marginBottom: '0.75rem' }}>
                            <strong>{formatMoney(c.trust_amount)}</strong> to their trust
                            {c.general_fund_cents > 0 && (
                                <> · <strong>{formatMoney(c.general_fund_amount)}</strong> to the General Fund</>
                            )}
                        </div>

                        <Textarea
                            label="Note (optional — shared with them)"
                            value={notes[c.id] ?? ''}
                            onChange={(e) => setNotes((prev) => ({ ...prev, [c.id]: e.target.value }))}
                            rows={2}
                            maxLength={1000}
                            placeholder="e.g. Wire received 3 Sept"
                        />
                        <div style={{ display: 'flex', gap: '0.7rem', flexWrap: 'wrap' }}>
                            <Button variant="primary" size="sm" isLoading={busyId === c.id}
                                onClick={() => void review(c.id, 'confirmed')}>
                                Confirm received
                            </Button>
                            <Button variant="danger" size="sm" isLoading={busyId === c.id}
                                onClick={() => void review(c.id, 'declined')}>
                                Not received
                            </Button>
                        </div>
                    </div>
                ))}
            </div>
            {error && <p className="form-error" style={{ marginTop: '0.75rem' }}>{error}</p>}
        </Card>
    );
}
