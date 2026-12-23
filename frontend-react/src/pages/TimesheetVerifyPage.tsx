import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { format } from 'date-fns';
import { api } from '../lib/api';
import type { TimesheetVerification } from '../lib/api';
import { parseServerTime } from '../lib/serverTime';
import { Button, Card, Input, LoadingSpinner } from '../components/ui';
import { TimesheetTable } from '../components/TimesheetTable';
import { decimalHours, longDate } from '../lib/timeFormat';

/**
 * Public: confirm a timesheet is genuine from the code printed on it. No
 * sign-in; shows what was issued, and whether the records have changed since.
 */
export default function TimesheetVerifyPage() {
    const { code = '' } = useParams<{ code: string }>();
    const navigate = useNavigate();
    const [typed, setTyped] = useState(code);
    const [formError, setFormError] = useState<string | null>(null);
    // The outcome for one code; anything for a different code is stale.
    const [outcome, setOutcome] = useState<{ code: string; result?: TimesheetVerification; error?: string } | null>(null);

    useEffect(() => {
        if (!code) return;
        let cancelled = false;
        api.verifyTimesheet(code)
            .then((result) => { if (!cancelled) setOutcome({ code, result }); })
            .catch((err) => {
                if (!cancelled) setOutcome({ code, error: err instanceof Error ? err.message : 'This code could not be checked.' });
            });
        return () => { cancelled = true; };
    }, [code]);

    const current = outcome?.code === code ? outcome : null;
    const loading = Boolean(code) && !current;
    const result = current?.result ?? null;
    const error = formError ?? current?.error ?? null;

    const submit = (e: React.FormEvent) => {
        e.preventDefault();
        const cleaned = typed.trim();
        if (!cleaned) { setFormError('Enter the code printed at the bottom of the timesheet.'); return; }
        setFormError(null);
        navigate(`/verify/${encodeURIComponent(cleaned)}`);
    };

    return (
        <div className="public-page">
            <main id="main-content" className="public-column verify-column">
                <div className="public-brand">Guardian's Embrace</div>
                <h1 className="public-title">Check a volunteer timesheet</h1>
                <p className="public-text">
                    Enter the verification code printed at the bottom of a timesheet to see the copy that was issued.
                </p>
                <form onSubmit={submit} noValidate className="verify-form">
                    <Input label="Verification code" value={typed} onChange={(e) => setTyped(e.target.value)}
                        placeholder="ABCD-EFGH-JKMN" autoComplete="off" spellCheck={false} />
                    <Button type="submit" variant="primary">Check</Button>
                </form>

                {loading && <LoadingSpinner />}
                {error && !loading && (
                    <Card><p className="public-text" role="alert" style={{ margin: 0 }}>{error}</p></Card>
                )}

                {result && (
                    <>
                        <Card style={{ marginBottom: '1rem' }}>
                            <h2 className="public-subtitle" role="status">
                                {result.matches_current_records
                                    ? 'Genuine, and matches current records'
                                    : 'Genuine, but the records have changed since it was issued'}
                            </h2>
                            <p className="public-text" style={{ margin: 0 }}>
                                Issued by {result.organisation} on {format(parseServerTime(result.generated_at), 'MMMM d, yyyy')} for{' '}
                                <strong>{result.user_name}</strong>, covering {longDate(result.start_date)} to {longDate(result.end_date)}:{' '}
                                <strong className="tabular">{decimalHours(result.total_minutes)} approved hours</strong>.
                                {!result.matches_current_records && ' Approved time in this period was corrected or voided after this copy was issued; ask the volunteer for a newly issued timesheet.'}
                            </p>
                        </Card>
                        <div className="verify-table-wrap">
                            <TimesheetTable
                                rows={result.rows}
                                weeklyTotals={result.weekly_totals}
                                totalMinutes={result.total_minutes}
                                caption={`Issued timesheet for ${result.user_name}`}
                                showApproval
                            />
                        </div>
                        <p className="form-hint">Times are in {result.timezone}. Code {result.verification_code}.</p>
                    </>
                )}
            </main>
        </div>
    );
}
