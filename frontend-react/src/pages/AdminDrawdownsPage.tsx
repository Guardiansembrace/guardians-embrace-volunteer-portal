import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/useAuth';
import type { DrawdownRequest, DrawdownStatus, TrustAccount } from '../lib/api';
import { TrustBalanceInline, formatMoney } from '../components/TrustBalance';
import { SecondOpinions } from '../components/SecondOpinions';
import { Navbar, Footer } from '../components/Layout';
import { Card, Button, Textarea, LoadingSpinner, EmptyState, GuidancePanel, Badge } from '../components/ui';
import { Banknote, Eye, EyeOff, ShieldAlert, CheckCircle, XCircle, Clock, Ban, UserCheck } from 'lucide-react';
import { format } from 'date-fns';
import { parseServerTime } from '../lib/serverTime';

/**
 * Reviewer queue for trust drawdown requests.
 *
 * Bank numbers arrive masked. Revealing them is an explicit per-request action
 * that hits a separate endpoint and is written to the security audit log, so a
 * reviewer never sees full account data just by opening this page.
 */

const STATUS_TABS: Array<{ value: DrawdownStatus | 'all'; label: string }> = [
    { value: 'pending', label: 'Pending' },
    { value: 'approved', label: 'Approved' },
    { value: 'declined', label: 'Declined' },
    { value: 'cancelled', label: 'Cancelled' },
    { value: 'all', label: 'All' },
];

const formatCurrency = (amount: number) =>
    amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function statusBadge(status: DrawdownStatus) {
    if (status === 'approved') return <Badge variant="reviewed">Approved</Badge>;
    if (status === 'declined') return <Badge variant="admin">Declined</Badge>;
    if (status === 'cancelled') return <Badge variant="draft">Cancelled by requester</Badge>;
    return <Badge variant="submitted">Pending review</Badge>;
}

function StatusIcon({ status }: { status: DrawdownStatus }) {
    if (status === 'approved') return <CheckCircle size={16} style={{ color: 'var(--color-success, #16a34a)' }} />;
    if (status === 'declined') return <XCircle size={16} style={{ color: 'var(--color-error)' }} />;
    if (status === 'cancelled') return <Ban size={16} style={{ color: 'var(--color-text-muted)' }} />;
    return <Clock size={16} style={{ color: 'var(--color-text-muted)' }} />;
}

export default function AdminDrawdownsPage() {
    const { user, hasAdminScope } = useAuth();
    const canApproveOwn = hasAdminScope('approve_own_drawdown');
    const [searchParams, setSearchParams] = useSearchParams();
    const focusedId = searchParams.get('request');

    const [requests, setRequests] = useState<DrawdownRequest[]>([]);
    const [trustByUser, setTrustByUser] = useState<Record<string, TrustAccount>>({});
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<DrawdownStatus | 'all'>('pending');
    const [expandedId, setExpandedId] = useState<string | null>(focusedId);

    // Per-request UI state, keyed by request id.
    const [revealed, setRevealed] = useState<Record<string, { routing: string; account: string }>>({});
    const [revealing, setRevealing] = useState<string | null>(null);
    const [notes, setNotes] = useState<Record<string, string>>({});
    const [actioning, setActioning] = useState<string | null>(null);
    const [rowError, setRowError] = useState<Record<string, string>>({});

    const load = useCallback(async () => {
        try {
            setError(null);
            // Balances load with the queue so a reviewer sees the net effect of a
            // request before deciding, rather than approving blind.
            const [data, accounts] = await Promise.all([
                api.getAllDrawdownRequests(),
                api.getTrustAccounts().catch(() => [] as TrustAccount[]),
            ]);
            setRequests(data);
            setTrustByUser(Object.fromEntries(accounts.map((a) => [a.user_id, a])));
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load drawdown requests.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    // A request deep-linked from a notification email may not be pending any
    // more, so switch to All rather than showing an empty queue.
    useEffect(() => {
        if (!focusedId || requests.length === 0) return;
        const target = requests.find((r) => r.id === focusedId);
        if (target && target.status !== 'pending') setActiveTab('all');
        setExpandedId(focusedId);
    }, [focusedId, requests]);

    const visible = useMemo(() => {
        if (activeTab === 'all') return requests;
        return requests.filter((r) => r.status === activeTab);
    }, [requests, activeTab]);

    const pendingCount = useMemo(() => requests.filter((r) => r.status === 'pending').length, [requests]);

    const handleReveal = async (request: DrawdownRequest) => {
        if (revealed[request.id]) {
            // Hiding is local only — the audited reveal already happened.
            setRevealed((prev) => {
                const next = { ...prev };
                delete next[request.id];
                return next;
            });
            return;
        }
        setRevealing(request.id);
        setRowError((prev) => ({ ...prev, [request.id]: '' }));
        try {
            const details = await api.getDrawdownBankDetails(request.id);
            setRevealed((prev) => ({
                ...prev,
                [request.id]: { routing: details.routing_number, account: details.account_number },
            }));
        } catch (err) {
            setRowError((prev) => ({
                ...prev,
                [request.id]: err instanceof Error ? err.message : 'Failed to reveal bank details.',
            }));
        } finally {
            setRevealing(null);
        }
    };

    const handleReview = async (request: DrawdownRequest, status: 'approved' | 'declined') => {
        setActioning(request.id);
        setRowError((prev) => ({ ...prev, [request.id]: '' }));
        try {
            await api.reviewDrawdownRequest(request.id, status, notes[request.id]?.trim() || undefined);
            setNotes((prev) => ({ ...prev, [request.id]: '' }));
            // Drop any revealed plaintext from memory once the decision is made.
            setRevealed((prev) => {
                const next = { ...prev };
                delete next[request.id];
                return next;
            });
            await load();
        } catch (err) {
            setRowError((prev) => ({
                ...prev,
                [request.id]: err instanceof Error ? err.message : 'Failed to review the request.',
            }));
            // Someone else may have decided it, or the balance may have changed —
            // refresh so the queue and balances show the current state.
            await load();
        } finally {
            setActioning(null);
        }
    };

    if (loading) {
        return (
            <div className="page-wrapper">
                <Navbar />
                <main id="main-content" className="main-content">
                    <div className="container"><LoadingSpinner /></div>
                </main>
                <Footer />
            </div>
        );
    }

    return (
        <div className="page-wrapper">
            <Navbar />
            <main id="main-content" className="main-content">
                <div className="container">
                    <div style={{ marginBottom: '1.5rem' }}>
                        <h1 style={{ fontSize: '1.75rem', fontWeight: 700, margin: '0 0 0.25rem 0', color: 'var(--color-text-primary)' }}>
                            Trust Drawdown Review
                        </h1>
                        <p style={{ color: 'var(--color-text-muted)', margin: 0, fontSize: '0.9rem' }}>
                            {pendingCount === 0
                                ? 'No requests are waiting for review.'
                                : `${pendingCount} request${pendingCount === 1 ? '' : 's'} waiting for review.`}
                        </p>
                    </div>

                    <GuidancePanel
                        title="Handling bank details"
                        description="This screen exposes sensitive financial data:"
                        items={[
                            'Routing and account numbers are stored encrypted and shown masked by default.',
                            'Revealing full numbers is recorded in the audit log against your account, with a timestamp.',
                            'Reveal only when you are about to action the transfer, and never paste the numbers elsewhere.',
                            'You can decide your own request only with the Approve own drawdowns permission; it then needs a reason and is marked as self-approved.',
                            'Before deciding, you can ask anyone, inside or outside the organisation, for a second opinion. Their reply is advice only.',
                        ]}
                        icon={<ShieldAlert size={16} />}
                        tone="warning"
                        style={{ marginBottom: '1.5rem' }}
                    />

                    {error && (
                        <Card style={{ marginBottom: '1.5rem', borderLeft: '3px solid var(--color-error)' }}>
                            <p style={{ margin: 0, color: 'var(--color-error)', fontSize: '0.9rem' }}>{error}</p>
                        </Card>
                    )}

                    <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '1.5rem', flexWrap: 'wrap' }}>
                        {STATUS_TABS.map((tab) => (
                            <Button
                                key={tab.value}
                                variant={activeTab === tab.value ? 'primary' : 'ghost'}
                                size="sm"
                                onClick={() => setActiveTab(tab.value)}
                            >
                                {tab.label}
                                {tab.value === 'pending' && pendingCount > 0 ? ` (${pendingCount})` : ''}
                            </Button>
                        ))}
                    </div>

                    {visible.length === 0 ? (
                        <EmptyState
                            icon={<Banknote size={40} />}
                            title="Nothing here"
                            description={
                                activeTab === 'pending'
                                    ? 'There are no drawdown requests waiting for review.'
                                    : `There are no ${activeTab} drawdown requests.`
                            }
                        />
                    ) : (
                        <div style={{ display: 'grid', gap: '1rem' }}>
                            {visible.map((request) => {
                                const isExpanded = expandedId === request.id;
                                const plain = revealed[request.id];
                                const busy = actioning === request.id;

                                return (
                                    <Card
                                        key={request.id}
                                        style={focusedId === request.id ? { borderLeft: '3px solid var(--color-primary-gold)' } : undefined}
                                    >
                                        <button
                                            type="button"
                                            onClick={() => {
                                                const next = isExpanded ? null : request.id;
                                                setExpandedId(next);
                                                if (!next && focusedId) {
                                                    searchParams.delete('request');
                                                    setSearchParams(searchParams, { replace: true });
                                                }
                                            }}
                                            aria-expanded={isExpanded}
                                            style={{
                                                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                                                width: '100%', background: 'none', border: 'none', padding: 0,
                                                cursor: 'pointer', textAlign: 'left', gap: '1rem', flexWrap: 'wrap',
                                            }}
                                        >
                                            <span style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                                                <StatusIcon status={request.status} />
                                                <span>
                                                    <span style={{ display: 'block', fontWeight: 700, color: 'var(--color-text-primary)' }}>
                                                        {request.user_name}
                                                        {' — '}
                                                        {request.funding_category === 'salary'
                                                            ? `Salary ${request.salary_amount != null ? formatCurrency(request.salary_amount) : ''}`
                                                            : `Purchase ${request.purchase_amount != null ? formatCurrency(request.purchase_amount) : ''}`}
                                                    </span>
                                                    <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                                                        {request.user_email} · {format(parseServerTime(request.requested_at), 'MMM d, yyyy')}
                                                    </span>
                                                </span>
                                            </span>
                                            {statusBadge(request.status)}
                                        </button>

                                        {isExpanded && (
                                            <div style={{ marginTop: '1.25rem', paddingTop: '1.25rem', borderTop: '1px solid var(--color-border)' }}>
                                                <DetailRow label="How God was put first">
                                                    <span style={{ whiteSpace: 'pre-wrap' }}>{request.spiritual_alignment}</span>
                                                </DetailRow>

                                                {request.funding_category === 'salary' ? (
                                                    <DetailRow label="Monthly salary figure (one payment)">
                                                        {request.salary_amount != null ? formatCurrency(request.salary_amount) : '—'}
                                                    </DetailRow>
                                                ) : (
                                                    <DetailRow label="Purchase cost and details">
                                                        <strong style={{ display: 'block', marginBottom: '0.25rem' }}>
                                                            {request.purchase_amount != null
                                                                ? formatCurrency(request.purchase_amount)
                                                                : 'No cost recorded — approving deducts nothing'}
                                                        </strong>
                                                        <span style={{ whiteSpace: 'pre-wrap' }}>{request.purchase_details || '—'}</span>
                                                    </DetailRow>
                                                )}

                                                <DetailRow label="Destination account">
                                                    <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                                                        <code style={{ fontSize: '0.9rem' }}>
                                                            {plain
                                                                ? `Routing ${plain.routing} · Account ${plain.account}`
                                                                : `Routing ••••${request.routing_number_last4} · Account ••••${request.account_number_last4}`}
                                                        </code>
                                                        <Button
                                                            variant="ghost"
                                                            size="sm"
                                                            onClick={() => void handleReveal(request)}
                                                            isLoading={revealing === request.id}
                                                        >
                                                            {plain ? (
                                                                <><EyeOff size={15} style={{ marginRight: '0.4rem' }} />Hide</>
                                                            ) : (
                                                                <><Eye size={15} style={{ marginRight: '0.4rem' }} />Reveal (audited)</>
                                                            )}
                                                        </Button>
                                                    </div>
                                                </DetailRow>

                                                {request.reviewed_at && (
                                                    <DetailRow label="Reviewed">
                                                        {format(parseServerTime(request.reviewed_at), 'MMM d, yyyy')}
                                                        {request.reviewed_by_name ? ` by ${request.reviewed_by_name}` : ''}
                                                    </DetailRow>
                                                )}

                                                {request.review_note && (
                                                    <DetailRow label="Reviewer note">
                                                        <span style={{ whiteSpace: 'pre-wrap' }}>{request.review_note}</span>
                                                    </DetailRow>
                                                )}

                                                {request.self_approved && (
                                                    <div style={{
                                                        margin: '0 0 1rem', padding: '0.7rem 0.9rem',
                                                        background: 'var(--color-warning-bg)', borderRadius: 'var(--radius-sm)',
                                                        borderLeft: '3px solid var(--color-warning)',
                                                        display: 'flex', alignItems: 'center', gap: '0.5rem',
                                                    }}>
                                                        <UserCheck size={16} style={{ color: 'var(--color-warning)', flexShrink: 0 }} />
                                                        <span style={{ fontSize: '0.86rem', color: 'var(--color-text-primary)' }}>
                                                            <strong>Self-approved</strong> &mdash; decided by the person who requested it.
                                                        </span>
                                                    </div>
                                                )}

                                                <DetailRow label="Requester's trust">
                                                    {trustByUser[request.user_id] ? (
                                                        <TrustBalanceInline summary={trustByUser[request.user_id].summary} />
                                                    ) : (
                                                        <span style={{ color: 'var(--color-text-muted)' }}>
                                                            No trust account — approving this will not deduct from any balance.
                                                        </span>
                                                    )}
                                                </DetailRow>

                                                {request.status === 'pending'
                                                    && trustByUser[request.user_id]
                                                    && trustByUser[request.user_id].summary.balance_if_pending_approved_cents < 0 && (
                                                    <div style={{
                                                        margin: '0 0 1rem', padding: '0.85rem 1rem',
                                                        background: 'var(--color-error-bg)', borderRadius: 'var(--radius-sm)',
                                                        borderLeft: '3px solid var(--color-error)',
                                                    }}>
                                                        <strong style={{ color: 'var(--color-error)', fontSize: '0.88rem' }}>
                                                            Approving would overdraw this trust
                                                        </strong>
                                                        <p style={{ margin: '0.25rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-primary)' }}>
                                                            The balance would go to {formatMoney(trustByUser[request.user_id].summary.balance_if_pending_approved)}.
                                                            You can still approve — this is a warning, not a block.
                                                        </p>
                                                    </div>
                                                )}

                                                {request.status === 'pending' && user?.id === request.user_id && (
                                                    <div style={{
                                                        margin: '0 0 1rem', padding: '0.85rem 1rem',
                                                        background: 'var(--color-warning-bg)', borderRadius: 'var(--radius-sm)',
                                                        borderLeft: '3px solid var(--color-warning)',
                                                    }}>
                                                        <strong style={{ color: 'var(--color-warning)', fontSize: '0.88rem' }}>
                                                            This is your own request
                                                        </strong>
                                                        <p style={{ margin: '0.25rem 0 0', fontSize: '0.84rem', color: 'var(--color-text-primary)' }}>
                                                            {canApproveOwn
                                                                ? 'You may decide it, but a reason is required and the request will be permanently marked as self-approved. You can ask someone for a second opinion first.'
                                                                : 'You cannot decide your own request. An administrator can grant the Approve own drawdowns permission if you need to.'}
                                                        </p>
                                                    </div>
                                                )}

                                                <SecondOpinions
                                                    request={request}
                                                    canInvite={request.status === 'pending'}
                                                    onChanged={load}
                                                />

                                                {request.status === 'pending' && (
                                                    <div style={{ marginTop: '1.25rem' }}>
                                                        <Textarea
                                                            label={user?.id === request.user_id
                                                                ? "Reason for deciding your own request (required)"
                                                                : "Reviewer note (optional \u2014 shared with the requester)"}
                                                            value={notes[request.id] ?? ''}
                                                            onChange={(e) => setNotes((prev) => ({ ...prev, [request.id]: e.target.value }))}
                                                            rows={3}
                                                            maxLength={2000}
                                                            placeholder="Add context for your decision..."
                                                        />
                                                        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                                                            <Button
                                                                variant="primary"
                                                                onClick={() => void handleReview(request, 'approved')}
                                                                isLoading={busy}
                                                                disabled={user?.id === request.user_id
                                                                    && (!canApproveOwn || !(notes[request.id] ?? '').trim())}
                                                            >
                                                                <CheckCircle size={16} style={{ marginRight: '0.4rem' }} />
                                                                Approve
                                                            </Button>
                                                            <Button
                                                                variant="danger"
                                                                onClick={() => void handleReview(request, 'declined')}
                                                                isLoading={busy}
                                                                disabled={user?.id === request.user_id
                                                                    && (!canApproveOwn || !(notes[request.id] ?? '').trim())}
                                                            >
                                                                <XCircle size={16} style={{ marginRight: '0.4rem' }} />
                                                                Decline
                                                            </Button>
                                                        </div>
                                                    </div>
                                                )}

                                                {rowError[request.id] && (
                                                    <p className="form-error" style={{ marginTop: '0.75rem' }}>{rowError[request.id]}</p>
                                                )}
                                            </div>
                                        )}
                                    </Card>
                                );
                            })}
                        </div>
                    )}
                </div>
            </main>
            <Footer />
        </div>
    );
}

function DetailRow({ label, children }: { label: string; children: React.ReactNode }) {
    return (
        <div style={{ marginBottom: '1rem' }}>
            <div style={{
                fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em',
                color: 'var(--color-text-secondary)', marginBottom: '0.3rem',
            }}>
                {label}
            </div>
            <div style={{ fontSize: '0.9rem', color: 'var(--color-text-primary)' }}>{children}</div>
        </div>
    );
}
