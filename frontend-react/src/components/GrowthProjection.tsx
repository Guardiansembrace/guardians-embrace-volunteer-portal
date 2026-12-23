import { useMemo } from 'react';
import type { TrustProjection } from '../lib/api';
import { Card } from './ui';
import { TrendingUp, Info } from 'lucide-react';
import { formatPercent } from '../lib/format';

/**
 * Long-range growth projection.
 *
 * This is arithmetic under an assumed rate, not a forecast — compounding over a
 * century produces figures that look like predictions and are not. The assumed
 * rate is printed on the chart itself so the numbers are never read without it.
 *
 * The vertical axis is logarithmic. Over 200 years a balance can grow by six
 * orders of magnitude; on a linear axis every early year would be flat against
 * the floor and the shape would carry no information.
 */

const SERIES = [
    { key: 'no_change_cents', label: 'Left as is', color: '#3B82F6' },
    { key: 'with_drawdown_cents', label: 'After the requested drawdown', color: '#EF4444' },
    { key: 'with_additions_cents', label: 'With yearly additions', color: '#16A34A' },
] as const;

function compact(cents: number): string {
    const d = cents / 100;
    if (d >= 1e12) return `$${(d / 1e12).toFixed(1)}T`;
    if (d >= 1e9) return `$${(d / 1e9).toFixed(1)}B`;
    if (d >= 1e6) return `$${(d / 1e6).toFixed(1)}M`;
    if (d >= 1e3) return `$${(d / 1e3).toFixed(0)}K`;
    return `$${d.toFixed(0)}`;
}

export function GrowthProjection({
    projection,
    title = 'Projected growth',
}: {
    projection: TrustProjection | null;
    title?: string;
}) {
    const chart = useMemo(() => {
        if (!projection?.has_assumption || projection.points.length === 0) return null;

        // A scenario identical to "left as is" would be drawn exactly underneath
        // it, hiding the blue line and repeating the same figure in the legend.
        const series = SERIES.filter((s) =>
            (s.key !== 'with_additions_cents' || projection.annual_addition_cents > 0)
            && (s.key !== 'with_drawdown_cents' || projection.pending_drawdown_cents > 0));

        const W = 720;
        const H = 300;
        const PAD = { top: 16, right: 16, bottom: 34, left: 62 };
        const innerW = W - PAD.left - PAD.right;
        const innerH = H - PAD.top - PAD.bottom;

        const all = projection.points.flatMap((p) =>
            series.map((s) => p[s.key] as number)
        );
        // A log axis cannot show zero or negatives, so the floor is clamped to
        // one dollar — anything at or below that is drawn on the baseline.
        const min = Math.max(100, Math.min(...all.filter((v) => v > 0)) || 100);
        const max = Math.max(...all, min * 10);

        const logMin = Math.log10(min);
        const logMax = Math.log10(max);
        const span = logMax - logMin || 1;

        const x = (year: number) => PAD.left + (year / projection.years) * innerW;
        const y = (cents: number) => {
            const v = Math.max(cents, min);
            return PAD.top + innerH - ((Math.log10(v) - logMin) / span) * innerH;
        };

        const paths = series.map((s) => ({
            ...s,
            d: projection.points
                .map((p, i) => `${i === 0 ? 'M' : 'L'}${x(p.year).toFixed(1)},${y(p[s.key] as number).toFixed(1)}`)
                .join(' '),
            final: projection.points[projection.points.length - 1][s.key] as number,
        }));

        // One gridline per power of ten across the range.
        const ticks: { v: number; y: number }[] = [];
        for (let e = Math.ceil(logMin); e <= Math.floor(logMax); e++) {
            const v = 10 ** e;
            ticks.push({ v, y: y(v) });
        }

        const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => {
            const year = Math.round(projection.years * f);
            return { year, x: x(year) };
        });

        return { W, H, PAD, innerW, innerH, paths, ticks, xTicks };
    }, [projection]);

    if (!projection) return null;

    if (!projection.has_assumption) {
        return (
            <Card style={{ marginBottom: '1.5rem' }}>
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
                    <Info size={20} style={{ color: 'var(--color-text-muted)', flexShrink: 0, marginTop: 2 }} />
                    <div>
                        <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>
                            No growth projection yet
                        </div>
                        <p style={{ margin: '0.25rem 0 0', fontSize: '0.88rem', color: 'var(--color-text-muted)' }}>
                            No investment returns have been recorded for this trust yet, and no assumed
                            rate of return is set. Once an administrator records a month&rsquo;s return,
                            the projection uses this trust&rsquo;s actual average; until then an assumed
                            rate can be set in <strong>Admin &rarr; System Settings</strong>. No chart is
                            shown in the meantime, rather than one implying zero growth.
                        </p>
                    </div>
                </div>
            </Card>
        );
    }

    if (!chart) return null;

    return (
        <Card style={{ marginBottom: '1.5rem' }}>
            <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start', marginBottom: '0.75rem' }}>
                <TrendingUp size={20} style={{ color: 'var(--color-primary-gold)', flexShrink: 0, marginTop: 2 }} />
                <div>
                    <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>{title}</div>
                    <p style={{ margin: '0.15rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-muted)' }}>
                        {projection.rate_source === 'actual' && projection.average_monthly_return_percent != null ? (
                            <>
                                Based on this trust&rsquo;s actual average monthly return of{' '}
                                <strong>{formatPercent(projection.average_monthly_return_percent)}</strong>{' '}
                                (about <strong>{formatPercent(projection.assumed_annual_return_percent)} a year</strong>),
                                compounded annually, over {projection.years} years.
                                Past returns do not guarantee future ones — this is arithmetic, not a prediction.
                            </>
                        ) : (
                            <>
                                Assuming <strong>{formatPercent(projection.assumed_annual_return_percent)} a year</strong>,
                                compounded annually, over {projection.years} years. No returns have been recorded yet,
                                so this uses the administrator&rsquo;s assumed rate — it is arithmetic, not a prediction.
                            </>
                        )}
                    </p>
                </div>
            </div>

            <div style={{ overflowX: 'auto' }}>
                <svg
                    viewBox={`0 0 ${chart.W} ${chart.H}`}
                    width="100%"
                    style={{ minWidth: 480, display: 'block' }}
                    role="img"
                    aria-label={`Projected balance over ${projection.years} years at ${formatPercent(projection.assumed_annual_return_percent)} a year, on a logarithmic scale`}
                >
                    {chart.ticks.map((t) => (
                        <g key={t.v}>
                            <line
                                x1={chart.PAD.left} x2={chart.W - chart.PAD.right}
                                y1={t.y} y2={t.y}
                                stroke="var(--color-border)" strokeWidth="1"
                            />
                            <text
                                x={chart.PAD.left - 8} y={t.y + 4} textAnchor="end"
                                fontSize="10" fill="var(--color-text-muted)"
                            >
                                {compact(t.v)}
                            </text>
                        </g>
                    ))}

                    {chart.xTicks.map((t) => (
                        <text
                            key={t.year} x={t.x} y={chart.H - 12} textAnchor="middle"
                            fontSize="10" fill="var(--color-text-muted)"
                        >
                            {t.year === 0 ? 'now' : `${t.year}y`}
                        </text>
                    ))}

                    {chart.paths.map((p) => (
                        <path
                            key={p.key} d={p.d} fill="none" stroke={p.color}
                            strokeWidth="2" strokeLinejoin="round" strokeLinecap="round"
                        />
                    ))}
                </svg>
            </div>

            <div style={{
                display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))',
                gap: '0.75rem', marginTop: '0.75rem',
                paddingTop: '0.75rem', borderTop: '1px solid var(--color-border)',
            }}>
                {chart.paths.map((p) => (
                    <div key={p.key} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <span style={{
                            width: 12, height: 3, background: p.color, borderRadius: 2, flexShrink: 0,
                        }} />
                        <span style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>
                            {p.label}
                            <strong style={{ color: 'var(--color-text-primary)' }}> {compact(p.final)}</strong>
                        </span>
                    </div>
                ))}
            </div>
        </Card>
    );
}
