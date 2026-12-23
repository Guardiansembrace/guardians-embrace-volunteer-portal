import { useMemo, useState } from 'react';
import type { TrustPerformance as TrustPerformanceData } from '../lib/api';
import { Card } from './ui';
import { formatMoney } from './TrustBalance';
import { formatPercent } from '../lib/format';
import { History } from 'lucide-react';

/**
 * How a trust has actually done since it opened: return since inception and
 * the balance month by month.
 *
 * Every figure comes from investment-return entries in the ledger. With none
 * recorded the percentages show as a dash, not 0% — "no data" is not "no growth".
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function monthLabel(key: string, withYear = true): string {
    const [year, month] = key.split('-').map(Number);
    return withYear ? `${MONTHS[month - 1]} ${year}` : MONTHS[month - 1];
}

function compactMoney(cents: number): string {
    const d = cents / 100;
    const abs = Math.abs(d);
    if (abs >= 1e6) return `$${(d / 1e6).toFixed(abs >= 1e7 ? 0 : 1)}M`;
    if (abs >= 1e3) return `$${(d / 1e3).toFixed(abs >= 1e4 ? 0 : 1)}K`;
    return `$${d.toFixed(0)}`;
}

/** Round step for 4 gridlines whose top sits above the maximum. */
function niceStep(range: number): number {
    const rough = range / 4;
    const magnitude = 10 ** Math.floor(Math.log10(rough || 1));
    const residual = rough / magnitude;
    const nice = residual <= 1 ? 1 : residual <= 2 ? 2 : residual <= 2.5 ? 2.5 : residual <= 5 ? 5 : 10;
    return nice * magnitude;
}

function signedMoney(cents: number): string {
    if (cents === 0) return formatMoney(0);
    return `${cents > 0 ? '+' : '−'}${formatMoney(Math.abs(cents) / 100)}`;
}

export function TrustPerformance({ performance }: { performance: TrustPerformanceData | null }) {
    const [hover, setHover] = useState<number | null>(null);

    const chart = useMemo(() => {
        const points = performance?.history ?? [];
        // One month is a dot, not a trend; the figures above say everything it would.
        if (points.length < 2) return null;

        const W = 720;
        const H = 240;
        const PAD = { top: 14, right: 18, bottom: 30, left: 60 };
        const innerW = W - PAD.left - PAD.right;
        const innerH = H - PAD.top - PAD.bottom;

        const values = points.map((p) => p.balance_cents);
        const lo = Math.min(0, ...values);
        const hi = Math.max(...values, 1);
        const step = niceStep(hi - lo);
        const yMin = Math.floor(lo / step) * step;
        // The top tick sits above the maximum so the line never touches the edge.
        const yMax = Math.ceil(hi / step) * step + (hi % step === 0 ? step : 0);

        const x = (i: number) => PAD.left + (i / (points.length - 1)) * innerW;
        const y = (cents: number) => PAD.top + innerH - ((cents - yMin) / (yMax - yMin)) * innerH;

        const ticks: number[] = [];
        for (let v = yMin; v <= yMax + 1e-6; v += step) ticks.push(v);

        // At most six month labels on one even step, the first and last inside the plot.
        const every = Math.max(1, Math.ceil((points.length - 1) / 5));
        const xTicks: number[] = [];
        for (let i = 0; i < points.length; i += every) xTicks.push(i);

        const d = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.balance_cents).toFixed(1)}`).join(' ');
        const spansYears = points[0].month.slice(0, 4) !== points[points.length - 1].month.slice(0, 4);

        return { W, H, PAD, innerW, innerH, x, y, ticks, xTicks, d, points, spansYears, zeroY: y(0) };
    }, [performance]);

    if (!performance) return null;

    const hasReturns = performance.months_with_returns > 0;
    const active = chart && hover != null ? chart.points[hover] : null;

    const moveTo = (clientX: number, rect: DOMRect) => {
        if (!chart) return;
        const scale = chart.W / rect.width;
        const px = (clientX - rect.left) * scale;
        const i = Math.round(((px - chart.PAD.left) / chart.innerW) * (chart.points.length - 1));
        setHover(Math.min(Math.max(i, 0), chart.points.length - 1));
    };

    return (
        <Card style={{ marginBottom: '1.5rem' }}>
            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start', marginBottom: '1.25rem' }}>
                <History size={20} style={{ color: 'var(--color-primary-gold)', flexShrink: 0, marginTop: 2 }} />
                <div>
                    <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>Performance since inception</div>
                    <p style={{ margin: '0.15rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                        {hasReturns
                            ? 'Measured month by month against the balance each return was earned on, so deposits and drawdowns are not counted as growth.'
                            : 'No investment returns have been recorded for this trust yet. Figures appear here once an administrator records a month.'}
                    </p>
                </div>
            </div>

            <div className="trust-perf-figures">
                <PerfFigure
                    label="Return since inception"
                    value={performance.return_since_inception_percent != null ? formatPercent(performance.return_since_inception_percent) : null}
                />
                <PerfFigure label="Investment returns" value={signedMoney(performance.total_returns_cents)} />
                <PerfFigure
                    label="Average monthly return"
                    value={performance.average_monthly_return_percent != null ? formatPercent(performance.average_monthly_return_percent) : null}
                    note={performance.annualised_return_percent != null ? `about ${formatPercent(performance.annualised_return_percent)} a year` : undefined}
                />
                <PerfFigure label="Months recorded" value={String(performance.months_with_returns)} />
            </div>

            {chart && (
                <>
                    <div className="trust-perf-chart-head">
                        <span>Balance at the end of each month</span>
                        <span className="trust-perf-readout" aria-live="polite">
                            {active ? (
                                <>
                                    <strong>{monthLabel(active.month)}</strong>
                                    {' · '}{formatMoney(active.balance_cents / 100)}
                                    {active.returns_cents !== 0 && <> {' · return '}{signedMoney(active.returns_cents)}</>}
                                </>
                            ) : (
                                'Hover or use the arrow keys to read a month'
                            )}
                        </span>
                    </div>
                    <div style={{ overflowX: 'auto' }}>
                        <svg
                            viewBox={`0 0 ${chart.W} ${chart.H}`}
                            width="100%"
                            className="trust-perf-svg"
                            role="img"
                            tabIndex={0}
                            aria-label={`Trust balance by month from ${monthLabel(chart.points[0].month)} to ${monthLabel(chart.points[chart.points.length - 1].month)}. Use the left and right arrow keys to read each month; a table follows.`}
                            onMouseMove={(e) => moveTo(e.clientX, e.currentTarget.getBoundingClientRect())}
                            onMouseLeave={() => setHover(null)}
                            onTouchStart={(e) => moveTo(e.touches[0].clientX, e.currentTarget.getBoundingClientRect())}
                            onTouchMove={(e) => moveTo(e.touches[0].clientX, e.currentTarget.getBoundingClientRect())}
                            onBlur={() => setHover(null)}
                            onKeyDown={(e) => {
                                if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                                e.preventDefault();
                                const last = chart.points.length - 1;
                                setHover((h) => {
                                    if (h == null) return e.key === 'ArrowLeft' ? last : 0;
                                    return Math.min(Math.max(h + (e.key === 'ArrowRight' ? 1 : -1), 0), last);
                                });
                            }}
                        >
                            {chart.ticks.map((v) => (
                                <g key={v}>
                                    <line
                                        x1={chart.PAD.left} x2={chart.W - chart.PAD.right}
                                        y1={chart.y(v)} y2={chart.y(v)}
                                        stroke="var(--color-border)"
                                        strokeWidth={v === 0 ? 1.5 : 1}
                                    />
                                    <text
                                        x={chart.PAD.left - 8} y={chart.y(v) + 4} textAnchor="end"
                                        fontSize="11" fill="var(--color-text-muted)" className="tabular"
                                    >
                                        {compactMoney(v)}
                                    </text>
                                </g>
                            ))}

                            {chart.xTicks.map((i) => (
                                <text
                                    key={i}
                                    x={chart.x(i)} y={chart.H - 10}
                                    textAnchor={i === 0 ? 'start' : i === chart.points.length - 1 ? 'end' : 'middle'}
                                    fontSize="11" fill="var(--color-text-muted)"
                                >
                                    {monthLabel(chart.points[i].month, chart.spansYears || i === 0)}
                                </text>
                            ))}

                            <path
                                d={chart.d} fill="none" stroke="var(--chart-line-gold)"
                                strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"
                            />

                            {hover != null && (
                                <g pointerEvents="none">
                                    <line
                                        x1={chart.x(hover)} x2={chart.x(hover)}
                                        y1={chart.PAD.top} y2={chart.H - chart.PAD.bottom}
                                        stroke="var(--color-text-muted)" strokeWidth="1" strokeDasharray="3 3"
                                    />
                                    <circle
                                        cx={chart.x(hover)} cy={chart.y(chart.points[hover].balance_cents)} r="4.5"
                                        fill="var(--chart-line-gold)" stroke="var(--color-surface-bg)" strokeWidth="2"
                                    />
                                </g>
                            )}
                        </svg>
                    </div>

                    <details className="trust-perf-table">
                        <summary>Show as a table</summary>
                        <table>
                            <thead>
                                <tr>
                                    <th scope="col">Month</th>
                                    <th scope="col">Balance</th>
                                    <th scope="col">Return</th>
                                </tr>
                            </thead>
                            <tbody>
                                {[...chart.points].reverse().map((p) => (
                                    <tr key={p.month}>
                                        <td>{monthLabel(p.month)}</td>
                                        <td>{formatMoney(p.balance_cents / 100)}</td>
                                        <td className={p.returns_cents === 0 ? 'is-muted' : undefined}>
                                            {p.returns_cents === 0 ? '—' : signedMoney(p.returns_cents)}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </details>
                </>
            )}
        </Card>
    );
}

function PerfFigure({ label, value, note }: { label: string; value: string | null; note?: string }) {
    return (
        <div>
            <div className="trust-perf-label">{label}</div>
            <div className={`trust-perf-value ${value == null ? 'is-missing' : ''}`}>
                {value ?? '—'}
            </div>
            {note && <div className="trust-perf-note">{note}</div>}
        </div>
    );
}
