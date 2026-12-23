import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import type { Contribution, DrawdownRequest, DrawdownStatus, FundingCategory, PayrollPeriod, RateChangeRequest, TrustAccountDetail, TrustPerformance as TrustPerformanceData, TrustProjection } from '../lib/api';
import { MyContributions } from '../components/Contributions';
import { NextPayrollDeadlineBanner, PayrollScheduleTable } from '../components/PayrollSchedule';
import { GrowthProjection } from '../components/GrowthProjection';
import { TrustBalanceCard, TrustLedger } from '../components/TrustBalance';
import { TrustPerformance } from '../components/TrustPerformance';
import { MyRateChange } from '../components/RateChanges';
import { SecondOpinions } from '../components/SecondOpinions';
import { Navbar, Footer } from '../components/Layout';
import { Card, CardHeader, CardTitle, Button, Input, Textarea, LoadingSpinner, EmptyState, GuidancePanel, Badge } from '../components/ui';
import { Banknote, Plus, ShieldCheck, Lock, CheckCircle, XCircle, Clock, Info, Ban } from 'lucide-react';
import { format } from 'date-fns';
import { parseServerTime } from '../lib/serverTime';

/**
 * Trust drawdown requests for the signed-in volunteer.
 *
 * Also serves /drawdowns/:id — the deep link used by review notification
 * emails — by auto-expanding the referenced request.
 */

const MAX_SALARY = 1_000_000;

const TRUST_TABS = ['history', 'contributions', 'payroll', 'ledger', 'growth', 'rates'] as const;
type TrustTab = typeof TRUST_TABS[number];

/** Mirrors the server-side ABA check digit so typos are caught before submitting. */
function isValidAbaRouting(routing: string): boolean {
    if (!/^\d{9}$/.test(routing)) return false;
    const d = routing.split('').map(Number);
    const checksum =
        3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8]);
    return checksum % 10 === 0;
}

const digitsOnly = (value: string) => value.replace(/\D/g, '');

const formatCurrency = (amount: number) =>
    amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' });

function statusBadge(status: DrawdownStatus) {
    if (status === 'approved') return <Badge variant="reviewed">Approved</Badge>;
    if (status === 'declined') return <Badge variant="admin">Declined</Badge>;
    if (status === 'cancelled') return <Badge variant="draft">Cancelled</Badge>;
    return <Badge variant="submitted">Pending review</Badge>;
}

function StatusIcon({ status }: { status: DrawdownStatus }) {
    if (status === 'approved') return <CheckCircle size={16} style={{ color: 'var(--color-success, #16a34a)' }} />;
    if (status === 'declined') return <XCircle size={16} style={{ color: 'var(--color-error)' }} />;
    if (status === 'cancelled') return <Ban size={16} style={{ color: 'var(--color-text-muted)' }} />;
    return <Clock size={16} style={{ color: 'var(--color-text-muted)' }} />;
}

export default function DrawdownsPage() {
    const { id: routeId } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const [searchParams, setSearchParams] = useSearchParams();

    const [requests, setRequests] = useState<DrawdownRequest[]>([]);
    const [trust, setTrust] = useState<TrustAccountDetail | null>(null);
    const [contributions, setContributions] = useState<Contribution[]>([]);
    const [payroll, setPayroll] = useState<PayrollPeriod[]>([]);
    const [nextDeadline, setNextDeadline] = useState<PayrollPeriod | null>(null);
    const [projection, setProjection] = useState<TrustProjection | null>(null);
    const [performance, setPerformance] = useState<TrustPerformanceData | null>(null);
    const [rateRequests, setRateRequests] = useState<RateChangeRequest[]>([]);
    const [loading, setLoading] = useState(true);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [showForm, setShowForm] = useState(false);
    const [expandedId, setExpandedId] = useState<string | null>(routeId ?? null);

    // Form state
    const [spiritualAlignment, setSpiritualAlignment] = useState('');
    const [fundingCategory, setFundingCategory] = useState<FundingCategory>('salary');
    const [salaryAmount, setSalaryAmount] = useState('');
    const [purchaseDetails, setPurchaseDetails] = useState('');
    const [purchaseAmount, setPurchaseAmount] = useState('');
    const [routingNumber, setRoutingNumber] = useState('');
    const [accountNumber, setAccountNumber] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [submitting, setSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [cancellingId, setCancellingId] = useState<string | null>(null);
    const [cancelError, setCancelError] = useState<string | null>(null);

    const loadRequests = useCallback(async () => {
        try {
            setLoadError(null);
            // The trust is fetched alongside the requests because approving one
            // changes the other, so they must never be shown from different reads.
            const [data, account, contribs, periods, next, proj, perf, rateReqs] = await Promise.all([
                api.getMyDrawdownRequests(),
                api.getMyTrustAccount().catch(() => null),
                api.getMyContributions().catch(() => [] as Contribution[]),
                api.getPayrollPeriods().catch(() => [] as PayrollPeriod[]),
                api.getNextPayrollDeadline().catch(() => ({ period: null, has_upcoming: false })),
                api.getMyProjection().catch(() => null),
                api.getMyPerformance().catch(() => null),
                api.getMyRateChangeRequests().catch(() => [] as RateChangeRequest[]),
            ]);
            setRequests(data);
            setTrust(account);
            setContributions(contribs);
            setPayroll(periods);
            setNextDeadline(next.period);
            setProjection(proj);
            setPerformance(perf);
            setRateRequests(rateReqs);
        } catch (err) {
            setLoadError(err instanceof Error ? err.message : 'Failed to load drawdown requests.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void loadRequests();
    }, [loadRequests]);

    useEffect(() => {
        if (routeId) setExpandedId(routeId);
    }, [routeId]);

    const hasPending = useMemo(() => requests.some((r) => r.status === 'pending'), [requests]);
    const pendingRequests = useMemo(() => requests.filter((r) => r.status === 'pending'), [requests]);
    const historyRequests = useMemo(() => requests.filter((r) => r.status !== 'pending'), [requests]);
    const pendingContributions = contributions.filter((c) => c.status === 'pending').length;

    const visibleTabs = useMemo(() => {
        const all: { id: TrustTab; label: string; count?: number; show: boolean }[] = [
            { id: 'history', label: 'History', count: historyRequests.length, show: historyRequests.length > 0 },
            { id: 'contributions', label: 'Contributions', count: pendingContributions, show: !!trust },
            { id: 'payroll', label: 'Payroll schedule', show: true },
            { id: 'ledger', label: 'Ledger', show: !!trust },
            { id: 'growth', label: 'Growth', show: !!trust },
            { id: 'rates', label: 'Rates', count: rateRequests.filter((r) => r.status === 'pending').length, show: !!trust },
        ];
        return all.filter((t) => t.show);
    }, [historyRequests.length, pendingContributions, trust, rateRequests]);

    // An emailed link to a decided request opens on History so it is visible.
    const linkedTab: TrustTab | null = routeId && requests.some((r) => r.id === routeId && r.status !== 'pending')
        ? 'history'
        : null;
    const requestedTab = TRUST_TABS.find((t) => t === searchParams.get('tab')) ?? null;
    const activeTab: TrustTab = visibleTabs.some((t) => t.id === (requestedTab ?? linkedTab))
        ? (requestedTab ?? linkedTab) as TrustTab
        : visibleTabs[0]?.id ?? 'history';
    const selectTab = (tab: TrustTab) => setSearchParams({ tab }, { replace: true });
    // What a new request may ask for: the balance less anything already awaiting
    // review. The server enforces the same limit; this just says so up front.
    const availableToDraw = trust ? Math.max(trust.summary.balance_if_pending_approved, 0) : null;

    const resetForm = () => {
        setSpiritualAlignment('');
        setFundingCategory('salary');
        setSalaryAmount('');
        setPurchaseDetails('');
        setPurchaseAmount('');
        setRoutingNumber('');
        setAccountNumber('');
        setErrors({});
        setSubmitError(null);
    };

    const validate = (): boolean => {
        const next: Record<string, string> = {};

        if (!spiritualAlignment.trim()) {
            next.spiritualAlignment = 'Please share how you have put God first in this request.';
        }

        const amountError = (raw: string, missing: string): string | undefined => {
            const parsed = Number(raw);
            if (!raw.trim()) return missing;
            if (!Number.isFinite(parsed) || parsed <= 0) return 'Amount must be greater than zero.';
            if (parsed > MAX_SALARY) return `Amount may not exceed ${formatCurrency(MAX_SALARY)}.`;
            if (!/^\d+(\.\d{1,2})?$/.test(raw.trim())) return 'Use at most 2 decimal places.';
            if (availableToDraw != null && parsed > availableToDraw) {
                return `Your trust has ${formatCurrency(availableToDraw)} available to draw.`;
            }
            return undefined;
        };

        if (fundingCategory === 'salary') {
            const error = amountError(salaryAmount, 'Enter the monthly salary amount you are requesting.');
            if (error) next.salaryAmount = error;
        } else {
            if (!purchaseDetails.trim()) {
                next.purchaseDetails = 'Describe what the purchase is intended for.';
            }
            const error = amountError(purchaseAmount, 'Enter what the purchase will cost.');
            if (error) next.purchaseAmount = error;
        }

        const routing = digitsOnly(routingNumber);
        if (routing.length !== 9) {
            next.routingNumber = 'Routing number must be exactly 9 digits.';
        } else if (!isValidAbaRouting(routing)) {
            next.routingNumber = 'This routing number failed its check digit — please re-check it.';
        }

        const account = digitsOnly(accountNumber);
        if (account.length < 4 || account.length > 17) {
            next.accountNumber = 'Account number must be between 4 and 17 digits.';
        }

        setErrors(next);
        return Object.keys(next).length === 0;
    };

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setSubmitError(null);
        if (!validate()) return;

        setSubmitting(true);
        try {
            await api.createDrawdownRequest({
                spiritual_alignment: spiritualAlignment.trim(),
                funding_category: fundingCategory,
                ...(fundingCategory === 'salary'
                    ? { salary_amount: Number(salaryAmount) }
                    : { purchase_details: purchaseDetails.trim(), purchase_amount: Number(purchaseAmount) }),
                routing_number: digitsOnly(routingNumber),
                account_number: digitsOnly(accountNumber),
            });
            resetForm();
            setShowForm(false);
            await loadRequests();
        } catch (err) {
            setSubmitError(err instanceof Error ? err.message : 'Failed to submit the drawdown request.');
        } finally {
            setSubmitting(false);
        }
    };

    const handleCancel = async (id: string) => {
        setCancelError(null);
        setCancellingId(id);
        try {
            await api.cancelDrawdownRequest(id);
            await loadRequests();
        } catch (err) {
            setCancelError(err instanceof Error ? err.message : 'Failed to cancel the request.');
            // The usual cause is a reviewer deciding it first; show what happened.
            await loadRequests();
        } finally {
            setCancellingId(null);
        }
    };

    const renderRequest = (request: DrawdownRequest) => {
        const isExpanded = expandedId === request.id;
        return (
            <Card key={request.id}>
                <button
                    type="button"
                    onClick={() => {
                        const next = isExpanded ? null : request.id;
                        setExpandedId(next);
                        // Keep the URL in step so the view is shareable and the
                        // email deep link stays consistent with what is open.
                        navigate(next ? `/drawdowns/${request.id}` : '/drawdowns', { replace: true });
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
                                {request.funding_category === 'salary'
                                    ? `Salary — ${request.salary_amount != null ? formatCurrency(request.salary_amount) : 'amount unavailable'}`
                                    : `Purchase${request.purchase_amount != null ? ` — ${formatCurrency(request.purchase_amount)}` : ''}`}
                            </span>
                            <span style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                                Submitted {format(parseServerTime(request.requested_at), 'MMM d, yyyy')}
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

                        {request.funding_category === 'purchase' && request.purchase_details && (
                            <DetailRow label="Purchase details">
                                <span style={{ whiteSpace: 'pre-wrap' }}>{request.purchase_details}</span>
                            </DetailRow>
                        )}

                        <DetailRow label="Destination account">
                            Routing ••••{request.routing_number_last4} &nbsp;·&nbsp; Account ••••{request.account_number_last4}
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
                            <DetailRow label="Note">
                                This request was decided by the person who made it.
                            </DetailRow>
                        )}

                        {request.status === 'pending' && (
                            <div style={{ marginTop: '0.5rem' }}>
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    isLoading={cancellingId === request.id}
                                    onClick={() => void handleCancel(request.id)}
                                >
                                    <Ban size={15} style={{ marginRight: '0.4rem' }} />
                                    Cancel this request
                                </Button>
                                <p className="form-hint" style={{ marginTop: '0.4rem' }}>
                                    Withdraws it before anyone reviews it. You can submit a new one afterwards.
                                </p>
                                {cancelError && <p className="form-error">{cancelError}</p>}
                            </div>
                        )}

                        <SecondOpinions
                            request={request}
                            canInvite={request.status === 'pending'}
                            onChanged={loadRequests}
                        />
                    </div>
                )}
            </Card>
        );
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
                    <div className="flex-between" style={{ marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
                        <div>
                            <h1 style={{ fontSize: '1.75rem', fontWeight: 700, margin: '0 0 0.25rem 0', color: 'var(--color-text-primary)' }}>
                                Trust Drawdown Requests
                            </h1>
                            <p style={{ color: 'var(--color-text-muted)', margin: 0, fontSize: '0.9rem' }}>
                                Request a drawdown of your trust funds for salary or a purchase.
                            </p>
                        </div>
                        {!showForm && trust && !hasPending && (
                            <Button variant="primary" onClick={() => setShowForm(true)}>
                                <Plus size={18} style={{ marginRight: '0.5rem' }} />
                                New Request
                            </Button>
                        )}
                        {!showForm && trust && hasPending && (
                            <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--color-text-muted)', maxWidth: 280 }}>
                                You can make a new request once the one awaiting review is decided or cancelled.
                            </p>
                        )}
                    </div>

                    {loadError && (
                        <Card style={{ marginBottom: '1.5rem', borderLeft: '3px solid var(--color-error)' }}>
                            <p style={{ margin: 0, color: 'var(--color-error)', fontSize: '0.9rem' }}>{loadError}</p>
                        </Card>
                    )}

                    {showForm && (
                        <Card style={{ marginBottom: '2rem' }}>
                            <CardHeader>
                                <CardTitle>New Drawdown Request</CardTitle>
                            </CardHeader>
                            <GuidancePanel
                        title="Before you submit"
                        description="How trust drawdown requests are handled:"
                        items={[
                            'Every request begins with how you have put God first in asking for these funds.',
                            'Choose Salary to draw against your monthly salary figure, or Purchase for a specific item or expense.',
                            'Approving a salary request releases a single payment — it does not set up a recurring monthly transfer. Submit a new request for each period.',
                            'Your bank routing and account numbers are encrypted before they are stored and are never sent by email.',
                            'Only the last four digits are shown anywhere in the portal, including to reviewers.',
                            'You may have one request awaiting review at a time.',
                        ]}
                        icon={<ShieldCheck size={16} />}
                        tone="slate"
                        style={{ marginBottom: '1.25rem' }}
                    />
                            <form onSubmit={handleSubmit} noValidate>
                                <Textarea
                                    label="How have you put God first in your request for the funds?"
                                    value={spiritualAlignment}
                                    onChange={(e) => setSpiritualAlignment(e.target.value)}
                                    error={errors.spiritualAlignment}
                                    rows={6}
                                    maxLength={5000}
                                    placeholder="Share the prayer, counsel, and discernment behind this request..."
                                />

                                <div className="form-group">
                                    <span className="form-label" id="funding-category-label">Funding category</span>
                                    <div className="radio-group" role="radiogroup" aria-labelledby="funding-category-label">
                                        {([
                                            { value: 'salary' as const, label: 'Salary', description: 'A monthly salary figure. Each approved request releases one payment.' },
                                            { value: 'purchase' as const, label: 'Purchase', description: 'A specific item or expense.' },
                                        ]).map((option) => (
                                            <label
                                                key={option.value}
                                                className={`radio-option ${fundingCategory === option.value ? 'is-selected' : ''}`}
                                            >
                                                <input
                                                    type="radio"
                                                    name="funding_category"
                                                    value={option.value}
                                                    checked={fundingCategory === option.value}
                                                    onChange={() => {
                                                        setFundingCategory(option.value);
                                                        // Clear the other branch so a switch never submits stale detail.
                                                        if (option.value === 'salary') {
                                                            setPurchaseDetails('');
                                                            setPurchaseAmount('');
                                                        } else {
                                                            setSalaryAmount('');
                                                        }
                                                        setErrors({});
                                                    }}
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
                                </div>

                                {fundingCategory === 'salary' ? (
                                    <Input
                                        label="Monthly salary figure (USD) — one payment per approved request"
                                        type="number"
                                        inputMode="decimal"
                                        min="0.01"
                                        step="0.01"
                                        max={MAX_SALARY}
                                        value={salaryAmount}
                                        onChange={(e) => setSalaryAmount(e.target.value)}
                                        error={errors.salaryAmount}
                                        placeholder="2500.00"
                                    />
                                ) : (
                                    <>
                                        <Textarea
                                            label="What is the purchase intended for?"
                                            value={purchaseDetails}
                                            onChange={(e) => setPurchaseDetails(e.target.value)}
                                            error={errors.purchaseDetails}
                                            rows={4}
                                            maxLength={2000}
                                            placeholder="Describe the item or expense and how it serves the mission..."
                                        />
                                        <Input
                                            label="Purchase cost (USD)"
                                            type="number"
                                            inputMode="decimal"
                                            min="0.01"
                                            step="0.01"
                                            max={MAX_SALARY}
                                            value={purchaseAmount}
                                            onChange={(e) => setPurchaseAmount(e.target.value)}
                                            error={errors.purchaseAmount}
                                            placeholder="899.00"
                                        />
                                    </>
                                )}
                                {availableToDraw != null && (
                                    <p className="form-hint" style={{ marginTop: '0.5rem' }}>
                                        Available to draw: <strong>{formatCurrency(availableToDraw)}</strong>
                                        {trust && trust.summary.pending_drawdown > 0
                                            ? ' (after requests already awaiting review)'
                                            : ''}
                                    </p>
                                )}

                                <div
                                    style={{
                                        marginTop: '1.5rem',
                                        paddingTop: '1.25rem',
                                        borderTop: '1px solid var(--color-border)',
                                    }}
                                >
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.85rem' }}>
                                        <Lock size={15} style={{ color: 'var(--color-primary-gold)' }} />
                                        <span style={{ fontWeight: 700, fontSize: '0.85rem', color: 'var(--color-text-primary)' }}>
                                            Destination bank account
                                        </span>
                                    </div>
                                    <p className="form-hint" style={{ marginTop: 0, marginBottom: '1rem' }}>
                                        These numbers are encrypted before storage. Reviewers see only the last four digits
                                        unless they explicitly reveal them, and every reveal is recorded in the audit log.
                                    </p>

                                    <Input
                                        label="Bank routing number (9 digits)"
                                        inputMode="numeric"
                                        autoComplete="off"
                                        value={routingNumber}
                                        onChange={(e) => setRoutingNumber(e.target.value)}
                                        error={errors.routingNumber}
                                        placeholder="021000021"
                                        maxLength={11}
                                    />

                                    <Input
                                        label="Bank account number"
                                        inputMode="numeric"
                                        autoComplete="off"
                                        value={accountNumber}
                                        onChange={(e) => setAccountNumber(e.target.value)}
                                        error={errors.accountNumber}
                                        placeholder="000123456789"
                                        maxLength={21}
                                    />
                                </div>

                                {submitError && (
                                    <p className="form-error" style={{ marginTop: '1rem' }}>{submitError}</p>
                                )}

                                <div style={{ display: 'flex', gap: '0.75rem', marginTop: '1.5rem', flexWrap: 'wrap' }}>
                                    <Button type="submit" variant="primary" isLoading={submitting}>
                                        <Banknote size={18} style={{ marginRight: '0.5rem' }} />
                                        Submit Request
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        onClick={() => { resetForm(); setShowForm(false); }}
                                        disabled={submitting}
                                    >
                                        Cancel
                                    </Button>
                                </div>
                            </form>
                        </Card>
                    )}

                    {pendingRequests.length > 0 && (
                        <section aria-labelledby="awaiting-review-heading" style={{ marginBottom: '1.5rem' }}>
                            <h2 id="awaiting-review-heading" className="page-section-heading">Awaiting review</h2>
                            <div style={{ display: 'grid', gap: '1rem' }}>
                                {pendingRequests.map(renderRequest)}
                            </div>
                        </section>
                    )}

                    {trust && requests.length === 0 && !showForm && (
                        <EmptyState
                            icon={<Banknote size={40} />}
                            title="No drawdown requests yet"
                            description="When you need to draw funds from your trust, submit a request here for review."
                            action={<Button variant="primary" onClick={() => setShowForm(true)}>New Request</Button>}
                        />
                    )}

                    {trust ? (
                        <>
                            <TrustBalanceCard
                                summary={trust.summary}
                                title="Your Trust"
                                subtitle={`Opened ${format(parseServerTime(trust.created_at), 'MMM d, yyyy')}`}
                            />
                        </>
                    ) : (
                        <Card style={{ marginBottom: '1.5rem', display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
                            <Info size={18} style={{ color: 'var(--color-text-muted)', flexShrink: 0, marginTop: 2 }} />
                            <div>
                                <div style={{ fontWeight: 700, color: 'var(--color-text-primary)', marginBottom: '0.25rem' }}>
                                    No trust account yet
                                </div>
                                <p style={{ margin: 0, fontSize: '0.88rem', color: 'var(--color-text-muted)' }}>
                                    You do not have a trust set up, so there are no funds to draw down and no
                                    balance to show. An administrator opens trusts and records their starting
                                    amount. Contact one if you believe you should have a trust.
                                </p>
                            </div>
                        </Card>
                    )}

                    {trust && <NextPayrollDeadlineBanner period={nextDeadline} />}

                    <div className="page-tabs" role="tablist" aria-label="Trust details">
                        {visibleTabs.map((tab) => (
                            <button
                                key={tab.id}
                                type="button"
                                role="tab"
                                id={`trust-tab-${tab.id}`}
                                aria-selected={activeTab === tab.id}
                                aria-controls={`trust-panel-${tab.id}`}
                                className={`page-tab ${activeTab === tab.id ? 'is-active' : ''}`}
                                onClick={() => selectTab(tab.id)}
                            >
                                {tab.label}
                                {tab.count ? <span className="page-tab-count">{tab.count}</span> : null}
                            </button>
                        ))}
                    </div>

                    <div role="tabpanel" id={`trust-panel-${activeTab}`} aria-labelledby={`trust-tab-${activeTab}`}>
                        {activeTab === 'history' && (
                            historyRequests.length > 0 ? (
                                <div style={{ display: 'grid', gap: '1rem' }}>
                                    {historyRequests.map(renderRequest)}
                                </div>
                            ) : (
                                <p className="page-tab-empty">Decided and cancelled requests will appear here.</p>
                            )
                        )}
                        {activeTab === 'contributions' && trust && (
                            <MyContributions contributions={contributions} onChanged={loadRequests} />
                        )}
                        {activeTab === 'payroll' && (
                            payroll.length > 0
                                ? <PayrollScheduleTable periods={payroll} />
                                : <p className="page-tab-empty">No payroll schedule has been published yet.</p>
                        )}
                        {activeTab === 'ledger' && trust && (
                            <Card>
                                <CardHeader>
                                    <CardTitle>Trust Ledger</CardTitle>
                                </CardHeader>
                                <TrustLedger transactions={trust.transactions} />
                            </Card>
                        )}
                        {activeTab === 'growth' && trust && (
                            <div style={{ display: 'grid', gap: '1.5rem' }}>
                                {performance && <TrustPerformance performance={performance} />}
                                <GrowthProjection projection={projection} title="How your trust could grow" />
                            </div>
                        )}
                        {activeTab === 'rates' && trust && (
                            <MyRateChange rates={trust.rates} requests={rateRequests} onChanged={loadRequests} />
                        )}
                    </div>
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
