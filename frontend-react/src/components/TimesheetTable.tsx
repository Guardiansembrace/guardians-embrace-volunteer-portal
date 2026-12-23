import { Fragment } from 'react';
import type { TimesheetRow, WeekTotal } from '../lib/api';
import { dayLabel, decimalHours, formatMinutes, longDate, mondayOf } from '../lib/timeFormat';

/**
 * The body of a timesheet: one row per shift, a subtotal per week, and the
 * period total. Used by the printable copy and by the public verification
 * page, so the two can never disagree.
 */
export function TimesheetTable({
    rows,
    weeklyTotals,
    totalMinutes,
    caption,
    showApproval = true,
}: {
    rows: TimesheetRow[];
    weeklyTotals: WeekTotal[];
    totalMinutes: number;
    caption: string;
    showApproval?: boolean;
}) {
    if (rows.length === 0) {
        return <p className="timesheet-empty">No approved time in this period.</p>;
    }
    const byWeek = new Map<string, TimesheetRow[]>();
    for (const row of rows) {
        const week = mondayOf(row.work_date);
        byWeek.set(week, [...(byWeek.get(week) ?? []), row]);
    }
    const weekMinutes = new Map(weeklyTotals.map((w) => [w.week_start, w.minutes]));
    const columns = showApproval ? 8 : 7;

    return (
        <table className="timesheet-table">
            <caption className="sr-only">{caption}</caption>
            <thead>
                <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Check-in</th>
                    <th scope="col">Check-out</th>
                    <th scope="col" className="num">Break</th>
                    <th scope="col" className="num">Hours</th>
                    <th scope="col">Project</th>
                    <th scope="col">Work done</th>
                    {showApproval && <th scope="col">Approved by</th>}
                </tr>
            </thead>
            <tbody>
                {[...byWeek.entries()].map(([week, weekRows]) => (
                    <Fragment key={week}>
                        {weekRows.map((r) => (
                            <tr key={r.entry_id}>
                                <td className="nowrap">
                                    {dayLabel(r.work_date)}
                                </td>
                                <td className="tabular">{r.check_in}</td>
                                <td className="tabular nowrap">{r.check_out}{r.overnight && ' (+1 day)'}</td>
                                <td className="num tabular">{r.break_minutes ? `${r.break_minutes} min` : '—'}</td>
                                <td className="num tabular">{decimalHours(r.minutes)}</td>
                                <td>{r.project_name}</td>
                                <td className="timesheet-work">{r.description}</td>
                                {showApproval && (
                                    <td>{r.approved_by_name ?? '—'}</td>
                                )}
                            </tr>
                        ))}
                        <tr className="timesheet-subtotal">
                            <th scope="row" colSpan={4}>Week of {longDate(week)}</th>
                            <td className="num tabular">{decimalHours(weekMinutes.get(week) ?? 0)}</td>
                            <td colSpan={columns - 5} className="tabular">{formatMinutes(weekMinutes.get(week) ?? 0)}</td>
                        </tr>
                    </Fragment>
                ))}
            </tbody>
            <tfoot>
                <tr className="timesheet-total">
                    <th scope="row" colSpan={4}>Total approved hours</th>
                    <td className="num tabular">{decimalHours(totalMinutes)}</td>
                    <td colSpan={columns - 5} className="tabular">{formatMinutes(totalMinutes)}</td>
                </tr>
            </tfoot>
        </table>
    );
}
