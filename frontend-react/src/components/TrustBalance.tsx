import type { TrustBalanceSummary, TrustRates, TrustTransaction, TrustTransactionType } from '../lib/api';
import { Card } from './ui';
import { ArrowDownRight, ArrowUpRight, Wallet, TrendingDown, Pencil, Trash2 } from 'lucide-react';
import { format } from 'date-fns';
import { parseServerTime } from '../lib/serverTime';

/**
 * Trust balance presentation, shared by the volunteer's own view and the
 * reviewer's queue so the two can never disagree about how a balance reads.
 */

const ledgerActionStyle: React.CSSProperties = {
    background: 'none',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-sm)',
    padding: '0.25rem 0.4rem',
    cursor: 'pointer',
    color: 'var(--color-text-muted)',
    lineHeight: 0,
};

export const formatMoney = (amount: number) =>
    amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

const TX_LABELS: Record<TrustTransactionType, string> = {
    opening_balance: 'Opening balance',
    addition: 'Addition',
    drawdown: 'Drawdown',
    adjustment: 'Adjustment',
    investment_return: 'Investment return',
};

/**
 * The headline figure — Maxwell's stated minimum, "the amount they have left
 * to use" — with the lifetime breakdown that explains how it was reached.
 */
export function TrustBalanceCard({
    summary,
    title = 'Your Trust',
    subtitle,
}: {
    summary: TrustBalanceSummary;
    title?: string;
    subtitle?: string;
}) {
    const overdrawn = summary.remaining_cents < 0;
    const wouldOverdraw = summary.balance_if_pending_approved_cents < 0;
    const hasPending = summary.pending_drawdown_cents > 0;

    return (
        <Card style={{ marginBottom: '1.5rem' }}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.75rem', marginBottom: '1.25rem' }}>
                <Wallet size={20} style={{ color: 'var(--color-primary-gold)', flexShrink: 0, marginTop: 2 }} />
                <div>
                    <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>{title}</div>
                    {subtitle && (
                        <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>{subtitle}</div>
                    )}
                </div>
            </div>

            <div style={{ marginBottom: '1.5rem' }}>
                <div style={{
                    fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase',
                    letterSpacing: '0.05em', color: 'var(--color-text-secondary)', marginBottom: '0.25rem',
                }}>
                    Amount left to use
                </div>
                <div style={{
                    fontSize: '2.25rem', fontWeight: 800, lineHeight: 1.1,
                    color: overdrawn ? 'var(--color-error)' : 'var(--color-text-primary)',
                }}>
                    {formatMoney(summary.remaining)}
                </div>
                {overdrawn && (
                    <div style={{ fontSize: '0.8rem', color: 'var(--color-error)', marginTop: '0.35rem' }}>
                        This trust is overdrawn.
                    </div>
                )}
            </div>

            <div style={{
                display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
                gap: '1rem', paddingTop: '1.25rem', borderTop: '1px solid var(--color-border)',
            }}>
                <Figure label="Starting amount" value={summary.starting} />
                <Figure label="Additions" value={summary.total_additions} />
                <Figure label="Drawn down" value={summary.total_drawdowns} />
                <Figure label="Lifetime paid in" value={summary.lifetime_inflow} />
                {summary.total_adjustments_cents !== 0 && (
                    <Figure label="Adjustments" value={summary.total_adjustments} />
                )}
                {(summary.total_returns_cents ?? 0) !== 0 && (
                    <Figure label="Investment returns" value={summary.total_returns ?? 0} />
                )}
            </div>

            {hasPending && (
                <div style={{
                    marginTop: '1.25rem', paddingTop: '1.25rem', borderTop: '1px solid var(--color-border)',
                }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
                        <TrendingDown size={15} style={{ color: 'var(--color-text-muted)' }} />
                        <span style={{
                            fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase',
                            letterSpacing: '0.05em', color: 'var(--color-text-secondary)',
                        }}>
                            Effect of the pending request
                        </span>
                    </div>
                    <div style={{
                        display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '1rem',
                    }}>
                        <Figure label="Without it" value={summary.remaining} />
                        <Figure label="Requested" value={summary.pending_drawdown} />
                        <Figure
                            label="With it"
                            value={summary.balance_if_pending_approved}
                            tone={wouldOverdraw ? 'error' : 'default'}
                        />
                    </div>
                    {wouldOverdraw && (
                        <p style={{ margin: '0.85rem 0 0', fontSize: '0.82rem', color: 'var(--color-error)' }}>
                            Approving the pending request would take this trust below zero.
                        </p>
                    )}
                </div>
            )}
        </Card>
    );
}

function Figure({
    label,
    value,
    tone = 'default',
}: {
    label: string;
    value: number;
    tone?: 'default' | 'error';
}) {
    return (
        <div>
            <div style={{
                fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase',
                letterSpacing: '0.04em', color: 'var(--color-text-secondary)', marginBottom: '0.2rem',
            }}>
                {label}
            </div>
            <div style={{
                fontSize: '1.15rem', fontWeight: 700,
                color: tone === 'error' ? 'var(--color-error)' : 'var(--color-text-primary)',
            }}>
                {formatMoney(value)}
            </div>
        </div>
    );
}

/**
 * The agreed support figure, shown three ways.
 *
 * Only the monthly rate is stored; weekly and daily are derived server-side so
 * the three can never disagree with each other.
 */
export function TrustRateReference({ rates }: { rates?: TrustRates }) {
    if (!rates || rates.monthly_cents == null) return null;
    return (
        <div style={{
            display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))',
            gap: '1rem', paddingTop: '1.25rem', marginTop: '1.25rem',
            borderTop: '1px solid var(--color-border)',
        }}>
            <Figure label="Monthly rate" value={rates.monthly ?? 0} />
            <Figure label="Weekly rate" value={rates.weekly ?? 0} />
            <Figure label="Daily rate" value={rates.daily ?? 0} />
            {rates.expected_weekly_hours != null && (
                <div>
                    <div style={{
                        fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase',
                        letterSpacing: '0.04em', color: 'var(--color-text-secondary)', marginBottom: '0.2rem',
                    }}>
                        Expected hours
                    </div>
                    <div style={{ fontSize: '1.15rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>
                        {rates.expected_weekly_hours}/week
                    </div>
                </div>
            )}
        </div>
    );
}

/** Compact one-line balance, for the reviewer queue where space is tight. */
export function TrustBalanceInline({ summary }: { summary: TrustBalanceSummary }) {
    const wouldOverdraw = summary.balance_if_pending_approved_cents < 0;
    return (
        <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap', alignItems: 'baseline' }}>
            <span>
                <strong>{formatMoney(summary.remaining)}</strong>
                <span style={{ color: 'var(--color-text-muted)', fontSize: '0.8rem' }}> left now</span>
            </span>
            {summary.pending_drawdown_cents > 0 && (
                <span>
                    <strong style={{ color: wouldOverdraw ? 'var(--color-error)' : 'inherit' }}>
                        {formatMoney(summary.balance_if_pending_approved)}
                    </strong>
                    <span style={{ color: 'var(--color-text-muted)', fontSize: '0.8rem' }}> if approved</span>
                </span>
            )}
        </div>
    );
}

export function TrustLedger({
    transactions,
    onCorrect,
    onRemove,
    busyId,
}: {
    transactions: TrustTransaction[];
    /** Correcting the entry itself keeps every total honest — see the admin page. */
    onCorrect?: (tx: TrustTransaction) => void;
    onRemove?: (tx: TrustTransaction) => void;
    busyId?: string | null;
}) {
    if (transactions.length === 0) {
        return (
            <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9rem', margin: 0 }}>
                No entries yet.
            </p>
        );
    }

    return (
        <div style={{ display: 'grid', gap: '0.5rem' }}>
            {transactions.map((tx) => {
                const isOut = tx.amount_cents < 0;
                const voided = Boolean(tx.voided_at);
                // A voided entry is history: shown, struck through, never counted.
                const canEdit = !voided && tx.type !== 'drawdown' && (Boolean(onCorrect) || Boolean(onRemove));
                return (
                    <div
                        key={tx.id}
                        style={{
                            display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start',
                            gap: '1rem', padding: '0.75rem 0', borderBottom: '1px solid var(--color-border)',
                        }}
                    >
                        <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-start', minWidth: 0 }}>
                            {isOut
                                ? <ArrowDownRight size={16} style={{ color: 'var(--color-error)', flexShrink: 0, marginTop: 3 }} />
                                : <ArrowUpRight size={16} style={{ color: 'var(--color-success, #16a34a)', flexShrink: 0, marginTop: 3 }} />}
                            <div style={{ minWidth: 0 }}>
                                <div style={{
                                    fontWeight: 600, fontSize: '0.9rem',
                                    color: voided ? 'var(--color-text-muted)' : 'var(--color-text-primary)',
                                    textDecoration: voided ? 'line-through' : 'none',
                                }}>
                                    {TX_LABELS[tx.type]}
                                    {tx.source ? ` — ${tx.source}` : ''}
                                </div>
                                {voided && (
                                    <div style={{ fontSize: '0.74rem', color: 'var(--color-text-muted)', fontStyle: 'italic' }}>
                                        Voided{tx.voided_by_name ? ` by ${tx.voided_by_name}` : ''} — not counted in the balance
                                    </div>
                                )}
                                <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                                    {format(parseServerTime(tx.occurred_at), 'MMM d, yyyy')}
                                    {tx.description ? ` · ${tx.description}` : ''}
                                    {tx.created_by_name ? ` · by ${tx.created_by_name}` : ''}
                                </div>
                            </div>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', whiteSpace: 'nowrap' }}>
                            <div style={{
                                fontWeight: 700, fontSize: '0.95rem',
                                textDecoration: voided ? 'line-through' : 'none',
                                opacity: voided ? 0.5 : 1,
                                color: isOut ? 'var(--color-error)' : 'var(--color-success, #16a34a)',
                            }}>
                                {isOut ? '\u2212' : '+'}{formatMoney(Math.abs(tx.amount))}
                            </div>
                            {/* Drawdowns belong to the request that created them, so they
                                are never editable here. */}
                            {canEdit && (
                                <div style={{ display: 'flex', gap: '0.25rem' }}>
                                    {onCorrect && (
                                        <button
                                            type="button"
                                            onClick={() => onCorrect(tx)}
                                            disabled={busyId === tx.id}
                                            title="Correct this entry"
                                            style={ledgerActionStyle}
                                        >
                                            <Pencil size={14} />
                                        </button>
                                    )}
                                    {onRemove && tx.type !== 'opening_balance' && (
                                        <button
                                            type="button"
                                            onClick={() => onRemove(tx)}
                                            disabled={busyId === tx.id}
                                            title="Remove this entry"
                                            style={{ ...ledgerActionStyle, color: 'var(--color-error)' }}
                                        >
                                            <Trash2 size={14} />
                                        </button>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                );
            })}
        </div>
    );
}
