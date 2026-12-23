import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { format } from 'date-fns';
import { api } from '../lib/api';
import type { Timesheet } from '../lib/api';
import { parseServerTime } from '../lib/serverTime';
import { Button, LoadingSpinner } from '../components/ui';
import { TimesheetTable } from '../components/TimesheetTable';
import { decimalHours, longDate, timesheetCsv, timesheetFileName } from '../lib/timeFormat';
import { ArrowLeft, Download, Printer } from 'lucide-react';

/**
 * An issued timesheet, laid out to print or save as PDF. What's shown is the
 * frozen copy stored when it was issued; the verification code on it lets
 * anyone confirm that.
 */
export default function TimesheetDocumentPage() {
    const { id = '' } = useParams<{ id: string }>();
    const [sheet, setSheet] = useState<Timesheet | null>(null);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let cancelled = false;
        api.getTimesheet(id)
            .then((s) => {
                if (cancelled) return;
                setSheet(s);
                document.title = timesheetFileName(s, 'pdf').replace(/\.pdf$/, '');
            })
            .catch((err) => { if (!cancelled) setError(err instanceof Error ? err.message : 'This timesheet could not be opened.'); });
        return () => { cancelled = true; document.title = "Guardian's Embrace"; };
    }, [id]);

    const downloadCsv = () => {
        if (!sheet) return;
        const blob = new Blob(['﻿' + timesheetCsv(sheet)], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = timesheetFileName(sheet, 'csv');
        link.click();
        URL.revokeObjectURL(url);
    };

    if (error) {
        return (
            <main id="main-content" className="timesheet-page">
                <p className="form-error" role="alert">{error}</p>
                <Link to="/timesheet?tab=sheets">Back to timesheets</Link>
            </main>
        );
    }
    if (!sheet) return <main id="main-content" className="timesheet-page"><LoadingSpinner /></main>;

    return (
        <main id="main-content" className="timesheet-page">
            <div className="timesheet-toolbar no-print">
                <Link to="/timesheet?tab=sheets" className="timesheet-back"><ArrowLeft size={15} /> Timesheets</Link>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <Button variant="secondary" size="sm" onClick={downloadCsv}>
                        <Download size={15} style={{ marginRight: '0.4rem' }} /> Download CSV
                    </Button>
                    <Button variant="primary" size="sm" onClick={() => window.print()}>
                        <Printer size={15} style={{ marginRight: '0.4rem' }} /> Print or save as PDF
                    </Button>
                </div>
            </div>

            <article className="timesheet-doc">
                <header className="timesheet-doc-head">
                    <div>
                        <div className="timesheet-org">{sheet.organisation}</div>
                        <h1>Volunteer Timesheet</h1>
                    </div>
                    <dl className="timesheet-meta">
                        <div><dt>Volunteer</dt><dd>{sheet.user_name}</dd></div>
                        <div><dt>Email</dt><dd>{sheet.user_email}</dd></div>
                        <div><dt>Period</dt><dd>{longDate(sheet.start_date)} to {longDate(sheet.end_date)}</dd></div>
                        <div><dt>Approved hours</dt><dd className="tabular">{decimalHours(sheet.total_minutes)}</dd></div>
                    </dl>
                </header>

                <TimesheetTable
                    rows={sheet.rows}
                    weeklyTotals={sheet.weekly_totals}
                    totalMinutes={sheet.total_minutes}
                    caption={`Approved time for ${sheet.user_name}`}
                />

                {sheet.pending_rows.length > 0 && (
                    <section className="timesheet-pending">
                        <h2>Awaiting approval, not counted above</h2>
                        <ul>
                            {sheet.pending_rows.map((r) => (
                                <li key={r.entry_id} className="tabular">
                                    {longDate(r.work_date)}, {r.check_in}–{r.check_out}{r.overnight && ' (+1 day)'}: {decimalHours(r.minutes)} h, {r.project_name}
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                <footer className="timesheet-doc-foot">
                    <p>
                        Times are in {sheet.timezone}. Each row was approved by someone other than the volunteer.
                    </p>
                    <p>
                        Issued {format(parseServerTime(sheet.generated_at), "MMMM d, yyyy 'at' h:mm a")} by {sheet.generated_by_name}.
                    </p>
                    <p className="timesheet-verify">
                        Verification code <strong className="tabular">{sheet.verification_code}</strong>. Check this timesheet at{' '}
                        <span className="tabular">{sheet.verify_url}</span>
                    </p>
                    <p className="timesheet-hash tabular">Fingerprint {sheet.content_hash.slice(0, 16)}</p>
                </footer>
            </article>
        </main>
    );
}
