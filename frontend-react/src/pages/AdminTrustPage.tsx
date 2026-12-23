import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api, SIGNED_TRANSACTION_TYPES } from '../lib/api';
import { useAuth } from '../lib/useAuth';
import type { Contribution, OrgTrustSummary, PayrollPeriod, RateChangeRequest, TrustAccount, TrustAccountDetail, TrustPerformance as TrustPerformanceData, TrustTransaction, User } from '../lib/api';
import { ContributionsToConfirm } from '../components/Contributions';
import { PayrollScheduleTable } from '../components/PayrollSchedule';
import { Navbar, Footer } from '../components/Layout';
import { Card, CardHeader, CardTitle, Button, Input, Textarea, LoadingSpinner, EmptyState, GuidancePanel, Badge } from '../components/ui';
import { TrustBalanceCard, TrustLedger, TrustRateReference, formatMoney } from '../components/TrustBalance';
import { RateChangeQueue } from '../components/RateChanges';
import { MonthlyReturnPanel } from '../components/MonthlyReturn';
import { TrustPerformance } from '../components/TrustPerformance';
import { Wallet, Plus, Info, Users } from 'lucide-react';

/**
 * Trust administration — where starting balances and donor additions are
 * entered by hand. The portal is the source of truth for balances; nothing is
 * imported from a bank or a spreadsheet.
 */

const MAX_AMOUNT = 100_000_000;

type ManualEntryType = 'addition' | 'adjustment' | 'investment_return';

function validAmount(raw: string, { allowNegative = false, allowZero = false } = {}): string | null {
    if (!raw.trim()) return 'Enter an amount.';
    const n = Number(raw);
    if (!Number.isFinite(n)) return 'Enter a valid number.';
    if (!allowZero && n === 0) return 'Amount must not be zero.';
    if (!allowNegative && n < 0) return 'Amount must be greater than zero.';
    if (Math.abs(n) > MAX_AMOUNT) return `Amount may not exceed ${formatMoney(MAX_AMOUNT)}.`;
    if (!/^-?\d+(\.\d{1,2})?$/.test(raw.trim())) return 'Use at most 2 decimal places.';
    return null;
}

export default function AdminTrustPage() {
    const { user, isAdmin, hasAdminScope } = useAuth();
    const location = useLocation();
    const canManageTrusts = isAdmin || hasAdminScope('manage_trust_accounts');
    const [rateRequests, setRateRequests] = useState<RateChangeRequest[] | null>(null);
    const [openPerformance, setOpenPerformance] = useState<TrustPerformanceData | null>(null);
    const [accounts, setAccounts] = useState<TrustAccount[]>([]);
    const [org, setOrg] = useState<OrgTrustSummary | null>(null);
    const [users, setUsers] = useState<User[]>([]);
    const [contributions, setContributions] = useState<Contribution[]>([]);
    const [payroll, setPayroll] = useState<PayrollPeriod[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);

    const [openDetail, setOpenDetail] = useState<TrustAccountDetail | null>(null);
    const [detailLoading, setDetailLoading] = useState<string | null>(null);

    // Open-a-trust form
    const [showOpen, setShowOpen] = useState(false);
    const [newUserId, setNewUserId] = useState('');
    const [openingBalance, setOpeningBalance] = useState('');
    const [openNote, setOpenNote] = useState('');
    const [openMonthlyRate, setOpenMonthlyRate] = useState('');
    const [openWeeklyHours, setOpenWeeklyHours] = useState('');
    const [openErrors, setOpenErrors] = useState<Record<string, string>>({});
    const [opening, setOpening] = useState(false);

    // Add-money form, keyed by user id
    const [txUserId, setTxUserId] = useState<string | null>(null);
    const [txType, setTxType] = useState<ManualEntryType>('addition');
    const [txAmount, setTxAmount] = useState('');
    const [txSource, setTxSource] = useState('');
    const [txDescription, setTxDescription] = useState('');
    const [txErrors, setTxErrors] = useState<Record<string, string>>({});
    const [savingTx, setSavingTx] = useState(false);

    // Correcting an existing ledger entry
    const [editingTx, setEditingTx] = useState<TrustTransaction | null>(null);
    const [editAmount, setEditAmount] = useState('');
    const [editError, setEditError] = useState<string | null>(null);
    const [ledgerBusyId, setLedgerBusyId] = useState<string | null>(null);

    const load = useCallback(async () => {
        try {
            setError(null);
            const [accountList, orgSummary, userList, contribs, periods, rateReqs] = await Promise.all([
                api.getTrustAccounts(),
                api.getOrgTrustSummary().catch(() => null),
                api.getAllUsersComplete().catch(() => [] as User[]),
                api.getAllContributions().catch(() => [] as Contribution[]),
                api.getPayrollPeriods().catch(() => [] as PayrollPeriod[]),
                // Null when this person cannot decide rate changes, so the queue is hidden.
                api.getAllRateChangeRequests().catch(() => null),
            ]);
            setAccounts(accountList);
            setOrg(orgSummary);
            setUsers(Array.isArray(userList) ? userList : []);
            setContributions(contribs);
            setPayroll(periods);
            setRateRequests(rateReqs);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load trust accounts.');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        void load();
    }, [load]);

    // Emailed links point at #rate-changes; the section only exists after loading.
    useEffect(() => {
        if (loading || !location.hash) return;
        document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' });
    }, [loading, location.hash]);

    const usersWithoutTrust = useMemo(() => {
        const taken = new Set(accounts.map((a) => a.user_id));
        return users.filter((u) => !taken.has(u.id) && u.is_active);
    }, [users, accounts]);

    const openAccount = async (userId: string) => {
        if (openDetail?.user_id === userId) {
            setOpenDetail(null);
            setOpenPerformance(null);
            return;
        }
        setDetailLoading(userId);
        try {
            const [detail, perf] = await Promise.all([
                api.getTrustAccountForUser(userId),
                api.getPerformanceForUser(userId).catch(() => null),
            ]);
            setOpenDetail(detail);
            setOpenPerformance(perf);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to load the ledger.');
        } finally {
            setDetailLoading(null);
        }
    };

    const handleOpenTrust = async (e: React.FormEvent) => {
        e.preventDefault();
        const errs: Record<string, string> = {};
        if (!newUserId) errs.user = 'Choose a person.';
        // Zero is allowed here: a trust can exist before it is funded.
        const amountErr = validAmount(openingBalance, { allowZero: true });
        if (amountErr) errs.amount = amountErr;
        setOpenErrors(errs);
        if (Object.keys(errs).length) return;

        setOpening(true);
        try {
            await api.createTrustAccount({
                user_id: newUserId,
                opening_balance: Number(openingBalance),
                note: openNote.trim() || undefined,
                monthly_rate: openMonthlyRate.trim() ? Number(openMonthlyRate) : undefined,
                expected_weekly_hours: openWeeklyHours.trim() ? Number(openWeeklyHours) : undefined,
            });
            setNewUserId(''); setOpeningBalance(''); setOpenNote('');
            setOpenMonthlyRate(''); setOpenWeeklyHours('');
            setOpenErrors({}); setShowOpen(false);
            await load();
        } catch (err) {
            setOpenErrors({ form: err instanceof Error ? err.message : 'Failed to open the trust.' });
        } finally {
            setOpening(false);
        }
    };

    const handleAddTransaction = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!txUserId) return;
        const errs: Record<string, string> = {};
        const amountErr = validAmount(txAmount, { allowNegative: SIGNED_TRANSACTION_TYPES.has(txType) });
        if (amountErr) errs.amount = amountErr;
        setTxErrors(errs);
        if (Object.keys(errs).length) return;

        setSavingTx(true);
        try {
            await api.addTrustTransaction(txUserId, {
                type: txType,
                amount: Number(txAmount),
                source: txSource.trim() || undefined,
                description: txDescription.trim() || undefined,
            });
            setTxAmount(''); setTxSource(''); setTxDescription('');
            setTxErrors({}); setTxUserId(null);
            await load();
            if (openDetail?.user_id === txUserId) {
                await refreshOpenLedger(txUserId);
            }
        } catch (err) {
            setTxErrors({ form: err instanceof Error ? err.message : 'Failed to record the entry.' });
        } finally {
            setSavingTx(false);
        }
    };

    const refreshOpenLedger = async (userId: string) => {
        await load();
        const [detail, perf] = await Promise.all([
            api.getTrustAccountForUser(userId),
            api.getPerformanceForUser(userId).catch(() => null),
        ]);
        setOpenDetail(detail);
        setOpenPerformance(perf);
    };

    const startCorrection = (tx: TrustTransaction) => {
        setEditingTx(tx);
        // Signed entries keep their sign, or correcting a loss would silently turn it into a gain.
        setEditAmount(String(SIGNED_TRANSACTION_TYPES.has(tx.type) ? tx.amount : Math.abs(tx.amount)));
        setEditError(null);
    };

    const saveCorrection = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!editingTx || !openDetail) return;
        const err = validAmount(editAmount, {
            allowNegative: SIGNED_TRANSACTION_TYPES.has(editingTx.type),
            allowZero: editingTx.type === 'opening_balance',
        });
        if (err) { setEditError(err); return; }

        setLedgerBusyId(editingTx.id);
        try {
            await api.correctTrustTransaction(openDetail.user_id, editingTx.id, {
                amount: Number(editAmount),
            });
            setEditingTx(null);
            await refreshOpenLedger(openDetail.user_id);
        } catch (ex) {
            setEditError(ex instanceof Error ? ex.message : 'Failed to correct the entry.');
        } finally {
            setLedgerBusyId(null);
        }
    };

    const removeEntry = async (tx: TrustTransaction) => {
        if (!openDetail) return;
        const label = tx.type.replace('_', ' ');
        if (!window.confirm(
            `Void this ${label} of ${formatMoney(Math.abs(tx.amount))}? `
            + 'It stays in the ledger struck through, stops counting toward every total, '
            + 'and cannot be un-voided. If it came from a confirmed contribution, that '
            + 'contribution is marked reversed.'
        )) return;

        setLedgerBusyId(tx.id);
        setError(null);
        try {
            await api.voidTrustTransaction(openDetail.user_id, tx.id);
            await refreshOpenLedger(openDetail.user_id);
        } catch (ex) {
            setError(ex instanceof Error ? ex.message : 'Failed to remove the entry.');
        } finally {
            setLedgerBusyId(null);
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
                    <div className="flex-between" style={{ marginBottom: '1.5rem', flexWrap: 'wrap', gap: '1rem' }}>
                        <div>
                            <h1 style={{ fontSize: '1.75rem', fontWeight: 700, margin: '0 0 0.25rem 0', color: 'var(--color-text-primary)' }}>
                                Trust Accounts
                            </h1>
                            <p style={{ color: 'var(--color-text-muted)', margin: 0, fontSize: '0.9rem' }}>
                                Enter starting balances and record additions. Drawdowns are deducted automatically on approval.
                            </p>
                        </div>
                        {!showOpen && (
                            <Button variant="primary" onClick={() => setShowOpen(true)}>
                                <Plus size={18} style={{ marginRight: '0.5rem' }} />
                                Open a Trust
                            </Button>
                        )}
                    </div>

                    {org && (
                        <Card style={{ marginBottom: '1.5rem' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '1rem' }}>
                                <Users size={18} style={{ color: 'var(--color-primary-gold)' }} />
                                <span style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>
                                    Across all trusts
                                </span>
                            </div>
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '1rem' }}>
                                <OrgFigure label="Trusts" value={String(org.account_count)} />
                                <OrgFigure label="Total received" value={formatMoney(org.total_received)} />
                                <OrgFigure label="Total deployed" value={formatMoney(org.total_deployed)} />
                                <OrgFigure label="Total remaining" value={formatMoney(org.total_remaining)} />
                                <OrgFigure label="Pending requests" value={formatMoney(org.pending_drawdown)} />
                                <OrgFigure label="General Fund" value={formatMoney(org.general_fund ?? 0)} />
                                <OrgFigure label="Investment returns" value={formatMoney(org.total_returns ?? 0)} />
                            </div>
                            <p style={{ margin: '1rem 0 0', fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                                Investment returns are the monthly figures recorded below. Total remaining includes them;
                                total received does not.
                            </p>
                        </Card>
                    )}

                    {rateRequests && (
                        <RateChangeQueue
                            requests={rateRequests}
                            currentUserId={user?.id}
                            isAdmin={isAdmin}
                            onChanged={load}
                        />
                    )}

                    <ContributionsToConfirm contributions={contributions} onChanged={load} />

                    {canManageTrusts && accounts.length > 0 && (
                        <MonthlyReturnPanel onApplied={async () => {
                            if (openDetail) await refreshOpenLedger(openDetail.user_id);
                            else await load();
                        }} />
                    )}

                    <PayrollScheduleTable periods={payroll} onChanged={load} canManage />

                    <GuidancePanel
                        title="How balances work"
                        description="Where these numbers come from:"
                        items={[
                            'Balances are entered by hand here — nothing is imported from a bank or spreadsheet.',
                            'The opening balance is recorded as the first ledger entry, so the balance always equals the sum of the ledger.',
                            'Additions are for money the holder or a donor pays in. Use the source field to name the donor.',
                            'Approving a drawdown request automatically posts a deduction — do not enter those by hand.',
                            'To fix a wrong entry, edit or void it in the ledger below \u2014 that recalculates every total, including lifetime paid in.',
                            'A voided entry stays visible, struck through, so a balance never changes without a visible reason.',
                            'Use an adjustment only for a genuine change in value, not to cancel out a mistyped entry.',
                            'Investment returns are recorded once a month for every trust at once, from the statement percentage. They count toward the balance but not toward lifetime paid in.',
                            'A salary request deducts once when approved. Recurring monthly payroll is not modelled yet.',
                        ]}
                        icon={<Info size={16} />}
                        tone="slate"
                        style={{ marginBottom: '1.5rem' }}
                    />

                    {error && (
                        <Card style={{ marginBottom: '1.5rem', borderLeft: '3px solid var(--color-error)' }}>
                            <p style={{ margin: 0, color: 'var(--color-error)', fontSize: '0.9rem' }}>{error}</p>
                        </Card>
                    )}

                    {showOpen && (
                        <Card style={{ marginBottom: '2rem' }}>
                            <CardHeader><CardTitle>Open a Trust</CardTitle></CardHeader>
                            <form onSubmit={handleOpenTrust} noValidate>
                                <div className="form-group">
                                    <label className="form-label" htmlFor="trust-user">Person</label>
                                    <select
                                        id="trust-user"
                                        className="form-select"
                                        value={newUserId}
                                        onChange={(e) => setNewUserId(e.target.value)}
                                    >
                                        <option value="">Select a person…</option>
                                        {usersWithoutTrust.map((u) => (
                                            <option key={u.id} value={u.id}>{u.name} — {u.email}</option>
                                        ))}
                                    </select>
                                    {openErrors.user && <p className="form-error">{openErrors.user}</p>}
                                    {usersWithoutTrust.length === 0 && (
                                        <p className="form-hint">Everyone active already has a trust.</p>
                                    )}
                                </div>

                                <Input
                                    label="Starting amount (USD)"
                                    type="number" step="0.01" min="0" inputMode="decimal"
                                    value={openingBalance}
                                    onChange={(e) => setOpeningBalance(e.target.value)}
                                    error={openErrors.amount}
                                    placeholder="25000.00"
                                />

                                <Input
                                    label="Monthly rate (USD, optional)"
                                    type="number" step="0.01" min="0" inputMode="decimal"
                                    value={openMonthlyRate}
                                    onChange={(e) => setOpenMonthlyRate(e.target.value)}
                                    placeholder="2500.00"
                                />
                                <p className="form-hint" style={{ marginTop: '-0.5rem' }}>
                                    What their support is quoted at. Weekly and daily rates are worked
                                    out from this, so the three always agree.
                                </p>

                                <Input
                                    label="Expected weekly hours (optional)"
                                    type="number" step="0.5" min="0" max="168" inputMode="decimal"
                                    value={openWeeklyHours}
                                    onChange={(e) => setOpenWeeklyHours(e.target.value)}
                                    placeholder="22"
                                />

                                <Textarea
                                    label="Note (optional)"
                                    value={openNote}
                                    onChange={(e) => setOpenNote(e.target.value)}
                                    rows={2}
                                    maxLength={1000}
                                    placeholder="Where this trust came from, any conditions on it…"
                                />

                                {openErrors.form && <p className="form-error">{openErrors.form}</p>}

                                <div style={{ display: 'flex', gap: '0.75rem', marginTop: '1rem', flexWrap: 'wrap' }}>
                                    <Button type="submit" variant="primary" isLoading={opening}>
                                        <Wallet size={17} style={{ marginRight: '0.5rem' }} />
                                        Open Trust
                                    </Button>
                                    <Button type="button" variant="ghost" disabled={opening}
                                        onClick={() => { setShowOpen(false); setOpenErrors({}); }}>
                                        Cancel
                                    </Button>
                                </div>
                            </form>
                        </Card>
                    )}

                    {accounts.length === 0 ? (
                        <EmptyState
                            icon={<Wallet size={40} />}
                            title="No trusts yet"
                            description="Open a trust for someone to start tracking their balance."
                            action={<Button variant="primary" onClick={() => setShowOpen(true)}>Open a Trust</Button>}
                        />
                    ) : (
                        <div style={{ display: 'grid', gap: '1rem' }}>
                            {accounts.map((account) => {
                                const isOpen = openDetail?.user_id === account.user_id;
                                const overdrawn = account.summary.remaining_cents < 0;
                                return (
                                    <Card key={account.id}>
                                        <div className="flex-between" style={{ gap: '1rem', flexWrap: 'wrap' }}>
                                            <div>
                                                <div style={{ fontWeight: 700, color: 'var(--color-text-primary)' }}>
                                                    {account.user_name}
                                                </div>
                                                <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)' }}>
                                                    {account.user_email}
                                                </div>
                                            </div>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '1rem', flexWrap: 'wrap' }}>
                                                <div style={{ textAlign: 'right' }}>
                                                    <div style={{
                                                        fontSize: '1.25rem', fontWeight: 800,
                                                        color: overdrawn ? 'var(--color-error)' : 'var(--color-text-primary)',
                                                    }}>
                                                        {formatMoney(account.summary.remaining)}
                                                    </div>
                                                    <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                                                        left to use
                                                    </div>
                                                </div>
                                                {account.summary.pending_drawdown_cents > 0 && (
                                                    <Badge variant="submitted">
                                                        {formatMoney(account.summary.pending_drawdown)} pending
                                                    </Badge>
                                                )}
                                                <Button
                                                    variant="ghost" size="sm"
                                                    onClick={() => { setTxUserId(txUserId === account.user_id ? null : account.user_id); setTxErrors({}); }}
                                                >
                                                    Add money
                                                </Button>
                                                <Button
                                                    variant="ghost" size="sm"
                                                    isLoading={detailLoading === account.user_id}
                                                    onClick={() => void openAccount(account.user_id)}
                                                >
                                                    {isOpen ? 'Hide ledger' : 'View ledger'}
                                                </Button>
                                            </div>
                                        </div>

                                        {txUserId === account.user_id && (
                                            <form
                                                onSubmit={handleAddTransaction}
                                                noValidate
                                                style={{ marginTop: '1.25rem', paddingTop: '1.25rem', borderTop: '1px solid var(--color-border)' }}
                                            >
                                                <div className="form-group">
                                                    <label className="form-label" htmlFor={`tx-type-${account.id}`}>Entry type</label>
                                                    <select
                                                        id={`tx-type-${account.id}`}
                                                        className="form-select"
                                                        value={txType}
                                                        onChange={(e) => setTxType(e.target.value as ManualEntryType)}
                                                    >
                                                        <option value="addition">Addition — money paid in</option>
                                                        <option value="adjustment">Adjustment — correct a mistake</option>
                                                        <option value="investment_return">Investment return — gain or loss for this trust only</option>
                                                    </select>
                                                    {txType === 'investment_return' && (
                                                        <p className="form-hint">
                                                            For a trust invested on its own. For the usual month-end figure, use
                                                            &ldquo;Record a monthly investment return&rdquo; above so every trust gets it.
                                                        </p>
                                                    )}
                                                </div>

                                                <Input
                                                    label={SIGNED_TRANSACTION_TYPES.has(txType) ? 'Amount (USD, may be negative)' : 'Amount (USD)'}
                                                    type="number" step="0.01" inputMode="decimal"
                                                    value={txAmount}
                                                    onChange={(e) => setTxAmount(e.target.value)}
                                                    error={txErrors.amount}
                                                    placeholder="1000.00"
                                                />

                                                {txType === 'addition' && (
                                                    <Input
                                                        label="Source (optional) — who paid it in"
                                                        value={txSource}
                                                        onChange={(e) => setTxSource(e.target.value)}
                                                        maxLength={200}
                                                        placeholder="Donor name, or the holder"
                                                    />
                                                )}

                                                <Input
                                                    label="Description (optional)"
                                                    value={txDescription}
                                                    onChange={(e) => setTxDescription(e.target.value)}
                                                    maxLength={1000}
                                                    placeholder="What this entry is for"
                                                />

                                                {txErrors.form && <p className="form-error">{txErrors.form}</p>}

                                                <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                                                    <Button type="submit" variant="primary" size="sm" isLoading={savingTx}>
                                                        Record Entry
                                                    </Button>
                                                    <Button type="button" variant="ghost" size="sm" disabled={savingTx}
                                                        onClick={() => { setTxUserId(null); setTxErrors({}); }}>
                                                        Cancel
                                                    </Button>
                                                </div>
                                            </form>
                                        )}

                                        {isOpen && openDetail && (
                                            <div style={{ marginTop: '1.5rem' }}>
                                                <TrustBalanceCard
                                                    summary={openDetail.summary}
                                                    title={`${openDetail.user_name}'s Trust`}
                                                    subtitle={openDetail.note || undefined}
                                                />
                                                <TrustRateReference rates={openDetail.rates} />
                                                {openPerformance && openPerformance.months_with_returns > 0 && (
                                                    <div style={{ margin: '1.5rem 0' }}>
                                                        <TrustPerformance performance={openPerformance} />
                                                    </div>
                                                )}
                                                {editingTx && (
                                                    <form
                                                        onSubmit={saveCorrection}
                                                        style={{
                                                            margin: '0 0 1rem', padding: '1rem',
                                                            border: '1px solid var(--color-primary-gold)',
                                                            borderRadius: 'var(--radius-sm)',
                                                            background: 'var(--color-primary-gold-light)',
                                                        }}
                                                    >
                                                        <div style={{ fontWeight: 700, fontSize: '0.9rem', marginBottom: '0.5rem' }}>
                                                            Correct this {editingTx.type.replace('_', ' ')}
                                                        </div>
                                                        <p className="form-hint" style={{ marginTop: 0 }}>
                                                            Fixing the entry itself keeps every total right. Posting an offsetting
                                                            adjustment instead would leave &ldquo;lifetime paid in&rdquo; overstated.
                                                        </p>
                                                        <Input
                                                            label="Correct amount (USD)"
                                                            type="number" step="0.01" inputMode="decimal"
                                                            value={editAmount}
                                                            onChange={(ev) => setEditAmount(ev.target.value)}
                                                            error={editError ?? undefined}
                                                        />
                                                        <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap' }}>
                                                            <Button type="submit" variant="primary" size="sm"
                                                                isLoading={ledgerBusyId === editingTx.id}>
                                                                Save correction
                                                            </Button>
                                                            <Button type="button" variant="ghost" size="sm"
                                                                onClick={() => setEditingTx(null)}>
                                                                Cancel
                                                            </Button>
                                                        </div>
                                                    </form>
                                                )}
                                                <TrustLedger
                                                    transactions={openDetail.transactions}
                                                    onCorrect={startCorrection}
                                                    onRemove={(tx) => void removeEntry(tx)}
                                                    busyId={ledgerBusyId}
                                                />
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

function OrgFigure({ label, value }: { label: string; value: string }) {
    return (
        <div>
            <div style={{
                fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase',
                letterSpacing: '0.04em', color: 'var(--color-text-secondary)', marginBottom: '0.2rem',
            }}>
                {label}
            </div>
            <div style={{ fontSize: '1.15rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>
                {value}
            </div>
        </div>
    );
}
