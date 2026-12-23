import { useState, type ReactNode } from 'react';
import { api } from '../lib/api';
import type { DrawdownRequest, SecondOpinion, SecondOpinionState } from '../lib/api';
import { Badge, Button, Input, Textarea } from './ui';
import { format } from 'date-fns';
import { parseServerTime } from '../lib/serverTime';
import { UserPlus } from 'lucide-react';

/**
 * Second opinions on a drawdown request.
 *
 * The requester, or a reviewer, can ask anyone by email (inside the
 * organisation or not) to read the request and say whether they support it.
 * The answer is advice for whoever decides; it never approves or declines.
 */

const MAX_OPEN = 5;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function stateBadge(opinion: SecondOpinion) {
    const states: Record<SecondOpinionState, ReactNode> = {
        responded: opinion.verdict === 'concerns'
            ? <Badge variant="admin">Has concerns</Badge>
            : <Badge variant="reviewed">Supports the request</Badge>,
        awaiting: <Badge variant="submitted">Awaiting reply</Badge>,
        expired: <Badge variant="draft">Link expired</Badge>,
        revoked: <Badge variant="draft">Withdrawn</Badge>,
    };
    return states[opinion.state];
}

const day = (iso: string) => format(parseServerTime(iso), 'MMM d, yyyy');

export function SecondOpinions({
    request,
    canInvite,
    onChanged,
}: {
    request: DrawdownRequest;
    /** False for decided requests, or a viewer who is neither requester nor reviewer. */
    canInvite: boolean;
    onChanged: () => Promise<void> | void;
}) {
    const opinions = request.second_opinions ?? [];
    const openCount = opinions.filter((o) => o.state === 'awaiting').length;

    const [showForm, setShowForm] = useState(false);
    const [name, setName] = useState('');
    const [email, setEmail] = useState('');
    const [message, setMessage] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [sending, setSending] = useState(false);
    const [revokingId, setRevokingId] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [sentNotice, setSentNotice] = useState<{ email: string; url?: string | null } | null>(null);
    const [copied, setCopied] = useState(false);

    if (!canInvite && opinions.length === 0) return null;

    const reset = () => {
        setName(''); setEmail(''); setMessage(''); setErrors({}); setShowForm(false);
    };

    const invite = async (e: React.FormEvent) => {
        e.preventDefault();
        const next: Record<string, string> = {};
        if (!name.trim()) next.name = 'Enter the name of the person you are asking.';
        if (!EMAIL_RE.test(email.trim())) next.email = 'Enter a valid email address.';
        setErrors(next);
        if (Object.keys(next).length) return;

        setSending(true);
        setActionError(null);
        try {
            const result = await api.inviteSecondOpinion(request.id, {
                reviewer_name: name.trim(),
                reviewer_email: email.trim(),
                message: message.trim() || undefined,
            });
            setSentNotice({ email: result.opinion.reviewer_email, url: result.email_sent ? null : result.review_url });
            setCopied(false);
            reset();
            await onChanged();
        } catch (err) {
            setErrors({ form: err instanceof Error ? err.message : 'Failed to send the invitation.' });
        } finally {
            setSending(false);
        }
    };

    const revoke = async (opinion: SecondOpinion) => {
        setRevokingId(opinion.id);
        setActionError(null);
        try {
            await api.revokeSecondOpinion(request.id, opinion.id);
            await onChanged();
        } catch (err) {
            setActionError(err instanceof Error ? err.message : 'Failed to withdraw the invitation.');
            await onChanged();
        } finally {
            setRevokingId(null);
        }
    };

    const copy = async (url: string) => {
        try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
        } catch {
            setCopied(false);
        }
    };

    return (
        <div style={{ marginTop: '1.25rem', paddingTop: '1.25rem', borderTop: '1px solid var(--color-border)' }}>
            <div className="flex-between" style={{ gap: '0.75rem', flexWrap: 'wrap' }}>
                <div>
                    <div style={{ fontWeight: 600, fontSize: '0.9rem', color: 'var(--color-text-primary)' }}>
                        Second opinions
                    </div>
                    <p className="form-hint" style={{ margin: '0.15rem 0 0' }}>
                        {canInvite
                            ? 'Ask someone you trust, inside or outside the organisation, to read this request. Their reply is advice; it does not decide the request.'
                            : 'Advice gathered before this request was decided.'}
                    </p>
                </div>
                {canInvite && !showForm && openCount < MAX_OPEN && (
                    <Button variant="outline" size="sm" onClick={() => { setShowForm(true); setSentNotice(null); }}>
                        <UserPlus size={15} style={{ marginRight: '0.4rem' }} />
                        Ask for a second opinion
                    </Button>
                )}
            </div>

            {sentNotice && (
                <div className="inline-panel" role="status">
                    {sentNotice.url ? (
                        <>
                            <div style={{ fontSize: '0.88rem', color: 'var(--color-text-primary)' }}>
                                Email is not set up on this portal, so nothing was sent to {sentNotice.email}.
                                Send them this link yourself. It works once and expires in 14 days.
                            </div>
                            <div className="copy-link">
                                <input readOnly value={sentNotice.url} aria-label="Review link" onFocus={(e) => e.currentTarget.select()} />
                                <Button variant="secondary" size="sm" onClick={() => void copy(sentNotice.url!)}>
                                    {copied ? 'Copied' : 'Copy link'}
                                </Button>
                            </div>
                        </>
                    ) : (
                        <div style={{ fontSize: '0.88rem', color: 'var(--color-text-primary)' }}>
                            Invitation emailed to {sentNotice.email}. You will be notified when they reply.
                        </div>
                    )}
                </div>
            )}

            {showForm && (
                <form onSubmit={invite} noValidate className="inline-panel">
                    <Input label="Their name" value={name} onChange={(e) => setName(e.target.value)} error={errors.name} maxLength={120} />
                    <Input label="Their email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} error={errors.email} maxLength={254} />
                    <Textarea
                        label="A note for them (optional)"
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        rows={2}
                        maxLength={1000}
                        placeholder="What you would like them to weigh in on…"
                    />
                    <p className="form-hint" style={{ marginTop: 0 }}>
                        They will see the amount, the category, the purchase details and how God was put first.
                        They will not see bank details or your balance.
                    </p>
                    {errors.form && <p className="form-error">{errors.form}</p>}
                    <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                        <Button type="submit" variant="primary" size="sm" isLoading={sending}>Send invitation</Button>
                        <Button type="button" variant="ghost" size="sm" disabled={sending} onClick={reset}>Cancel</Button>
                    </div>
                </form>
            )}

            {opinions.length > 0 && (
                <div className="decision-list">
                    {opinions.map((o) => (
                        <div key={o.id} className="decision-row">
                            <div className="decision-row-main">
                                <div className="decision-row-title">{o.reviewer_name}</div>
                                <div className="decision-row-meta">
                                    {o.reviewer_email} · asked {day(o.invited_at)}
                                    {o.invited_by_name ? ` by ${o.invited_by_name}` : ''}
                                    {o.state === 'awaiting' ? ` · link expires ${day(o.expires_at)}` : ''}
                                    {o.responded_at ? ` · replied ${day(o.responded_at)}` : ''}
                                </div>
                                {o.comment && <p className="decision-row-body">{o.comment}</p>}
                                {canInvite && o.state === 'awaiting' && (
                                    <div className="decision-row-actions">
                                        <Button variant="ghost" size="sm" isLoading={revokingId === o.id} onClick={() => void revoke(o)}>
                                            Withdraw invitation
                                        </Button>
                                    </div>
                                )}
                            </div>
                            {stateBadge(o)}
                        </div>
                    ))}
                </div>
            )}
            {actionError && <p className="form-error">{actionError}</p>}
        </div>
    );
}
