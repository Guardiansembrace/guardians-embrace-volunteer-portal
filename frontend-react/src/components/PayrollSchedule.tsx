import { useState } from 'react';
import { api } from '../lib/api';
import type { PayrollPeriod } from '../lib/api';
import { Card, CardHeader, CardTitle, Button, Badge } from './ui';
import { CalendarClock, Trash2, Plus } from 'lucide-react';
import { format, parseISO } from 'date-fns';

/**
 * The payroll schedule.
 *
 * The column that matters most is "Request by" — the Friday before the due
 * date, which is when funds must be in the account for that payroll to be
 * distributed. It is derived from the due date rather than entered, so the two
 * can never contradict each other.
 */

const fmt = (iso: string) => format(parseISO(iso), 'MMM d, yyyy');

/** The single date a requester actually needs to act on. */
export function NextPayrollDeadlineBanner({ period }: { period: PayrollPeriod | null }) {
    if (!period) return null;

    const days = period.days_until_request_by ?? 0;
    const urgent = days <= 3;
    const when =
        days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;

    return (
        <Card style={{
            marginBottom: '1.5rem',
            borderLeft: `3px solid ${urgent ? 'var(--color-warning)' : 'var(--color-primary-gold)'}`,
        }}>
            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
                <CalendarClock
                    size={20}
                    style={{
                        color: urgent ? 'var(--color-warning)' : 'var(--color-primary-gold)',
                        flexShrink: 0, marginTop: 2,
                    }}
                />
                <div>
                    <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>
                        Next payroll — request by {fmt(period.request_by)} ({when})
                    </div>
                    <p style={{ margin: '0.25rem 0 0', fontSize: '0.87rem', color: 'var(--color-text-muted)' }}>
                        Covers {fmt(period.pay_period_start)} to {fmt(period.pay_period_end)}.
                        Payroll runs {fmt(period.due_date)} and the deposit is issued{' '}
                        {fmt(period.check_date)}. Funds must be in the account by the request-by
                        date to be included.
                    </p>
                </div>
            </div>
        </Card>
    );
}

/** The full schedule, as a table. Admin controls appear only when passed in. */
export function PayrollScheduleTable({
    periods,
    onChanged,
    canManage = false,
}: {
    periods: PayrollPeriod[];
    onChanged?: () => Promise<void> | void;
    canManage?: boolean;
}) {
    const [busyId, setBusyId] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [generating, setGenerating] = useState(false);

    const remove = async (p: PayrollPeriod) => {
        if (!window.confirm(`Remove the payroll period due ${fmt(p.due_date)}?`)) return;
        setBusyId(p.id);
        setError(null);
        try {
            await api.deletePayrollPeriod(p.id);
            await onChanged?.();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to remove the period.');
        } finally {
            setBusyId(null);
        }
    };

    const generate = async () => {
        const now = new Date();
        setGenerating(true);
        setError(null);
        try {
            await api.generatePayrollSchedule({
                start_year: now.getFullYear(),
                start_month: now.getMonth() + 1,
                months: 12,
            });
            await onChanged?.();
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to generate the schedule.');
        } finally {
            setGenerating(false);
        }
    };

    return (
        <Card style={{ marginBottom: '1.5rem' }}>
            <div className="flex-between" style={{ gap: '1rem', flexWrap: 'wrap', marginBottom: '0.5rem' }}>
                <CardHeader>
                    <CardTitle>Payroll schedule</CardTitle>
                </CardHeader>
                {canManage && (
                    <Button variant="ghost" size="sm" isLoading={generating} onClick={() => void generate()}>
                        <Plus size={15} style={{ marginRight: '0.35rem' }} />
                        Generate 12 months
                    </Button>
                )}
            </div>

            <p style={{ margin: '0 0 1rem', fontSize: '0.87rem', color: 'var(--color-text-muted)' }}>
                <strong>Request by</strong> is the Friday before the due date — the point at which
                funds need to be in the account to go out with that payroll.
            </p>

            {periods.length === 0 ? (
                <p style={{ color: 'var(--color-text-muted)', fontSize: '0.9rem', margin: 0 }}>
                    No payroll periods yet.
                    {canManage && ' Use “Generate 12 months” to lay out the year.'}
                </p>
            ) : (
                <div style={{ overflowX: 'auto' }}>
                    {/* No min-width: on phones the global .table style stacks each row
                        into a labelled card, and a forced width pushed every value
                        off-screen, leaving the cards looking empty. */}
                    <table className="table" style={{ margin: 0 }}>
                        <thead>
                            <tr>
                                {['Type', 'Request by', 'Due date', 'Deposit issued', 'Pay period', 'Status'].map((h) => (
                                    <th key={h} scope="col" style={{
                                        textAlign: 'left', padding: '0.5rem', fontSize: '0.72rem',
                                        textTransform: 'uppercase', letterSpacing: '0.05em',
                                        color: 'var(--color-text-secondary)', fontWeight: 700,
                                    }}>{h}</th>
                                ))}
                                {canManage && <th scope="col" style={{ padding: '0.5rem' }} />}
                            </tr>
                        </thead>
                        <tbody>
                            {periods.map((p) => (
                                <tr key={p.id} style={{
                                    borderTop: '1px solid var(--color-border)',
                                    opacity: p.status === 'closed' ? 0.55 : 1,
                                }}>
                                    <td data-label="Type" style={{ padding: '0.6rem 0.5rem', textTransform: 'capitalize' }}>
                                        {p.period_type}
                                    </td>
                                    <td data-label="Request by" style={{ padding: '0.6rem 0.5rem', fontWeight: 700 }}>
                                        {fmt(p.request_by)}
                                    </td>
                                    <td data-label="Due date" style={{ padding: '0.6rem 0.5rem' }}>{fmt(p.due_date)}</td>
                                    <td data-label="Deposit issued" style={{ padding: '0.6rem 0.5rem' }}>{fmt(p.check_date)}</td>
                                    <td data-label="Pay period" style={{ padding: '0.6rem 0.5rem', whiteSpace: 'nowrap' }}>
                                        {fmt(p.pay_period_start)} – {fmt(p.pay_period_end)}
                                    </td>
                                    <td data-label="Status" style={{ padding: '0.6rem 0.5rem' }}>
                                        {p.is_upcoming
                                            ? <Badge variant="submitted">Open</Badge>
                                            : p.status === 'closed'
                                                ? <Badge variant="draft">Closed</Badge>
                                                : <Badge variant="draft">Passed</Badge>}
                                    </td>
                                    {canManage && (
                                        <td style={{ padding: '0.6rem 0.5rem', textAlign: 'right' }}>
                                            <button
                                                type="button"
                                                onClick={() => void remove(p)}
                                                disabled={busyId === p.id}
                                                title="Remove this period"
                                                style={{
                                                    background: 'none', border: '1px solid var(--color-border)',
                                                    borderRadius: 'var(--radius-sm)', padding: '0.25rem 0.4rem',
                                                    cursor: 'pointer', color: 'var(--color-error)', lineHeight: 0,
                                                }}
                                            >
                                                <Trash2 size={14} />
                                            </button>
                                        </td>
                                    )}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {error && <p className="form-error" style={{ marginTop: '0.75rem' }}>{error}</p>}
        </Card>
    );
}
