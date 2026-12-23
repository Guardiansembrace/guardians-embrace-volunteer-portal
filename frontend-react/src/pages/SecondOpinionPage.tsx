import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../lib/api';
import type { SecondOpinionPublicView, SecondOpinionVerdict } from '../lib/api';
import { Button, Card, LoadingSpinner, Textarea } from '../components/ui';
import { format } from 'date-fns';
import { parseServerTime } from '../lib/serverTime';

/**
 * The page an invited second-opinion reviewer reaches from their email.
 *
 * No account and no sign-in: the token in the URL is the only credential, and
 * it works once. The reviewer sees the request itself (never bank details or
 * the trust balance) and leaves advice for whoever decides it.
 */

const formatCents = (cents: number) =>
    (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' });

const day = (iso: string) => format(parseServerTime(iso), 'MMMM d, yyyy');

const VERDICTS: { value: SecondOpinionVerdict; label: string; description: string }[] = [
    { value: 'support', label: 'I support this request', description: 'It looks sound to me.' },
    { value: 'concerns', label: 'I have concerns', description: 'Something should be looked at before it is approved.' },
];

export default function SecondOpinionPage() {
    const { token = '' } = useParams<{ token: string }>();
    const [view, setView] = useState<SecondOpinionPublicView | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [verdict, setVerdict] = useState<SecondOpinionVerdict | null>(null);
    const [comment, setComment] = useState('');
    const [formError, setFormError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);

    useEffect(() => {
        let cancelled = false;
        api.getSecondOpinionByToken(token)
            .then((data) => { if (!cancelled) setView(data); })
            .catch((err) => {
                if (!cancelled) setLoadError(err instanceof Error ? err.message : 'This link could not be opened.');
            })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [token]);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!verdict) {
            setFormError('Choose whether you support the request or have concerns.');
            return;
        }
        if (verdict === 'concerns' && !comment.trim()) {
            setFormError('Say briefly what concerns you, so it can be looked at.');
            return;
        }
        setFormError(null);
        setSubmitting(true);
        try {
            setView(await api.submitSecondOpinion(token, { verdict, comment: comment.trim() || undefined }));
        } catch (err) {
            setFormError(err instanceof Error ? err.message : 'Your reply could not be saved.');
        } finally {
            setSubmitting(false);
        }
    };

    let body: React.ReactNode;
    if (loading) {
        body = <LoadingSpinner />;
    } else if (!view) {
        body = (
            <Card>
                <h1 className="public-title">This link cannot be used</h1>
                <p className="public-text">{loadError}</p>
                <p className="public-text">
                    If you were expecting to review a request, ask the person who invited you to send a new link.
                </p>
            </Card>
        );
    } else {
        const isPurchase = view.funding_category === 'purchase';
        const answered = view.state === 'responded';
        const closed = view.state === 'expired' || view.state === 'revoked' || view.request_status !== 'pending';
        body = (
            <>
                <h1 className="public-title">
                    {view.requester_name} asked for {formatCents(view.amount_cents)}
                </h1>
                <p className="public-text">
                    Hello {view.reviewer_name}. {view.invited_by_name ?? 'Someone'} asked for your opinion on this
                    trust drawdown request. Your reply goes to them and to the person deciding the request; it does
                    not approve or decline it.
                </p>

                {view.message && (
                    <Card style={{ marginBottom: '1rem' }}>
                        <div className="public-label">Note from {view.invited_by_name ?? 'the person who invited you'}</div>
                        <p className="public-text" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{view.message}</p>
                    </Card>
                )}

                <Card style={{ marginBottom: '1.5rem' }}>
                    <dl className="public-facts">
                        <div>
                            <dt>Amount</dt>
                            <dd className="tabular">{formatCents(view.amount_cents)}</dd>
                        </div>
                        <div>
                            <dt>For</dt>
                            <dd>{isPurchase ? 'A purchase' : 'Salary'}</dd>
                        </div>
                        <div>
                            <dt>Requested</dt>
                            <dd>{day(view.requested_at)}</dd>
                        </div>
                    </dl>
                    {isPurchase && view.purchase_details && (
                        <>
                            <div className="public-label">What the purchase is for</div>
                            <p className="public-text" style={{ whiteSpace: 'pre-wrap' }}>{view.purchase_details}</p>
                        </>
                    )}
                    <div className="public-label">How God was put first</div>
                    <p className="public-text" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{view.spiritual_alignment}</p>
                </Card>

                {answered ? (
                    <Card role="status">
                        <h2 className="public-subtitle">Thank you, your reply was recorded</h2>
                        <p className="public-text">
                            You said: <strong>{view.verdict === 'concerns' ? 'I have concerns' : 'I support this request'}</strong>
                            {view.responded_at ? ` on ${day(view.responded_at)}` : ''}.
                        </p>
                        {view.comment && <p className="public-text" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{view.comment}</p>}
                    </Card>
                ) : closed ? (
                    <Card>
                        <h2 className="public-subtitle">This request is no longer open for opinions</h2>
                        <p className="public-text" style={{ margin: 0 }}>
                            {view.state === 'revoked'
                                ? 'The invitation was withdrawn.'
                                : view.state === 'expired'
                                    ? `The link expired on ${day(view.expires_at)}.`
                                    : 'The request has already been decided or withdrawn.'}
                        </p>
                    </Card>
                ) : (
                    <Card>
                        <form onSubmit={submit} noValidate>
                            <fieldset style={{ border: 'none', padding: 0, margin: 0 }}>
                                <legend className="public-subtitle">Your opinion</legend>
                                <div className="verdict-choice">
                                    {VERDICTS.map((option) => (
                                        <label key={option.value} className={`radio-option ${verdict === option.value ? 'is-selected' : ''}`}>
                                            <input
                                                type="radio"
                                                name="verdict"
                                                value={option.value}
                                                checked={verdict === option.value}
                                                onChange={() => { setVerdict(option.value); setFormError(null); }}
                                            />
                                            <span className="radio-option-text">
                                                <span className="radio-option-label">{option.label}</span>
                                                <span className="radio-option-description" style={{ display: 'block' }}>
                                                    {option.description}
                                                </span>
                                            </span>
                                        </label>
                                    ))}
                                </div>
                            </fieldset>
                            <Textarea
                                label={verdict === 'concerns' ? 'What concerns you?' : 'Comment (optional)'}
                                value={comment}
                                onChange={(e) => setComment(e.target.value)}
                                rows={4}
                                maxLength={2000}
                            />
                            {formError && <p className="form-error">{formError}</p>}
                            <Button type="submit" variant="primary" isLoading={submitting}>Send my opinion</Button>
                            <p className="form-hint" style={{ marginTop: '0.75rem' }}>
                                You can reply once. This link expires on {day(view.expires_at)}.
                            </p>
                        </form>
                    </Card>
                )}
            </>
        );
    }

    return (
        <div className="public-page">
            <main id="main-content" className="public-column">
                <div className="public-brand">Guardian's Embrace</div>
                {body}
            </main>
        </div>
    );
}
