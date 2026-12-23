import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../lib/api';
import type { LoggingWindow, ProjectOption, TimeEntry, TimeEntryStatus } from '../lib/api';
import { useAuth } from '../lib/useAuth';
import { Navbar, Footer } from '../components/Layout';
import { Button, Card, LoadingSpinner } from '../components/ui';
import { TimeEntryForm } from '../components/TimeEntryForm';
import { TimeEntryHistory, TimeEntryNotes, TimeEntryStatusBadge } from '../components/TimeEntryDetails';
import { TimeApprovals } from '../components/TimeApprovals';
import { TimesheetIssuer } from '../components/TimesheetIssuer';
import { PastTimeAdmin } from '../components/PastTimeAdmin';
import { format } from 'date-fns';
import { parseServerTime } from '../lib/serverTime';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { dayLabel, formatMinutes, longDate, mondayOf, shiftDays, todayIso, weekDays } from '../lib/timeFormat';

type Tab = 'mine' | 'approve' | 'sheets' | 'past';

/**
 * Volunteer time: log shifts by check-in and check-out, see the week, fix
 * mistakes, approve other people's time, and issue official timesheets.
 *
 * Volunteers log their own time while its week is open. Earlier dates are for
 * admins ("Past time"): they log it for the volunteer, or open those dates to
 * them for a few days.
 */
export default function TimesheetPage() {
    const { user, hasAdminScope } = useAuth();
    const isReviewer = hasAdminScope('review_submissions');
    const [searchParams, setSearchParams] = useSearchParams();

    const today = todayIso();
    const requestedWeek = searchParams.get('week');
    const monday = mondayOf(requestedWeek && /^\d{4}-\d{2}-\d{2}$/.test(requestedWeek) ? requestedWeek : today);
    const days = weekDays(monday);
    const isCurrentWeek = monday === mondayOf(today);

    const [entries, setEntries] = useState<TimeEntry[]>([]);
    const [projects, setProjects] = useState<ProjectOption[]>([]);
    const [toReview, setToReview] = useState<TimeEntry[]>([]);
    const [reviewStatus, setReviewStatus] = useState<Extract<TimeEntryStatus, 'pending' | 'approved'>>('pending');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [adding, setAdding] = useState<string | null>(null); // the date being added to
    const [editingId, setEditingId] = useState<string | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [rowError, setRowError] = useState<Record<string, string>>({});
    const [logWindow, setLogWindow] = useState<LoggingWindow | null>(null);

    const requestedTab = searchParams.get('tab') as Tab | null;
    const canApprove = isReviewer || toReview.length > 0 || reviewStatus === 'approved';
    const canLogForOthers = Boolean(logWindow?.can_log_for_others);
    const tab: Tab =
        requestedTab === 'approve' && canApprove ? 'approve'
            : requestedTab === 'past' && canLogForOthers ? 'past'
                : requestedTab === 'sheets' ? 'sheets'
                    : 'mine';

    const openFrom = logWindow?.open_from ?? mondayOf(today);
    const grants = logWindow?.grants ?? [];
    // Mirrors the server: an open week, or dates an admin has opened for you.
    const canLogDate = (day: string) => day >= openFrom || grants.some((g) => g.from_date <= day && day <= g.to_date);

    const setParam = (key: string, value: string | null) => {
        const next = new URLSearchParams(searchParams);
        if (value) next.set(key, value); else next.delete(key);
        setSearchParams(next, { replace: true });
    };

    const loadWeek = useCallback(async () => {
        try {
            setError(null);
            setEntries(await api.getMyTimeEntries(monday, shiftDays(monday, 6)));
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Your time could not be loaded.');
        }
    }, [monday]);

    const loadReview = useCallback(async () => {
        setToReview(await api.getTimeEntriesToReview(reviewStatus).catch(() => [] as TimeEntry[]));
    }, [reviewStatus]);

    useEffect(() => {
        let cancelled = false;
        void Promise.all([
            loadWeek(),
            api.getLoggableProjects().then((p) => { if (!cancelled) setProjects(p); }).catch(() => undefined),
            api.getLoggingWindow().then((w) => { if (!cancelled) setLogWindow(w); }).catch(() => undefined),
        ]).finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [loadWeek]);

    useEffect(() => { void loadReview(); }, [loadReview]);

    const totals = useMemo(() => {
        const sum = (status: TimeEntryStatus) =>
            entries.filter((e) => e.status === status).reduce((acc, e) => acc + e.minutes, 0);
        return { approved: sum('approved'), pending: sum('pending'), rejected: entries.filter((e) => e.status === 'rejected').length };
    }, [entries]);

    const afterSave = async () => {
        setAdding(null);
        setEditingId(null);
        await loadWeek();
    };

    const remove = async (entry: TimeEntry) => {
        if (!window.confirm(`Delete your ${dayLabel(entry.work_date)} entry (${entry.check_in}–${entry.check_out})? It was never approved, so it leaves no record.`)) return;
        setBusyId(entry.id);
        setRowError((prev) => ({ ...prev, [entry.id]: '' }));
        try {
            await api.deleteTimeEntry(entry.id);
            await loadWeek();
        } catch (err) {
            setRowError((prev) => ({ ...prev, [entry.id]: err instanceof Error ? err.message : 'Could not delete this entry.' }));
        } finally {
            setBusyId(null);
        }
    };

    const tabs: { id: Tab; label: string; count?: number; show: boolean }[] = [
        { id: 'mine', label: 'My time', count: totals.rejected, show: true },
        { id: 'approve', label: 'To approve', count: reviewStatus === 'pending' ? toReview.length : undefined, show: canApprove },
        { id: 'sheets', label: 'Timesheets', show: true },
        { id: 'past', label: 'Past time', show: canLogForOthers },
    ];
    const weekClosed = days.every((d) => d > today || !canLogDate(d));

    if (loading) {
        return (
            <div className="page-wrapper">
                <Navbar />
                <main id="main-content" className="main-content"><div className="container"><LoadingSpinner /></div></main>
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
                        <h1 style={{ fontSize: '1.75rem', fontWeight: 700, margin: '0 0 0.25rem', color: 'var(--color-text-primary)' }}>
                            Timesheet
                        </h1>
                        <p style={{ color: 'var(--color-text-muted)', margin: 0, fontSize: '0.9rem' }}>
                            Log each shift with when you started and finished. Your project lead approves it, and approved
                            hours go on your official timesheet.
                        </p>
                    </div>

                    <div className="page-tabs" role="tablist" aria-label="Timesheet sections">
                        {tabs.filter((t) => t.show).map((t) => (
                            <button key={t.id} type="button" role="tab" id={`time-tab-${t.id}`}
                                aria-selected={tab === t.id} aria-controls={`time-panel-${t.id}`}
                                className={`page-tab ${tab === t.id ? 'is-active' : ''}`}
                                onClick={() => setParam('tab', t.id === 'mine' ? null : t.id)}>
                                {t.label}
                                {t.count ? <span className="page-tab-count">{t.count}</span> : null}
                            </button>
                        ))}
                    </div>

                    <div role="tabpanel" id={`time-panel-${tab}`} aria-labelledby={`time-tab-${tab}`}>
                        {tab === 'mine' && (
                            <>
                                <div className="time-week-bar">
                                    <div className="time-week-nav">
                                        <Button variant="ghost" size="sm" aria-label="Previous week"
                                            onClick={() => setParam('week', shiftDays(monday, -7))}>
                                            <ChevronLeft size={16} />
                                        </Button>
                                        <h2 className="time-week-title">Week of {longDate(monday)}</h2>
                                        <Button variant="ghost" size="sm" aria-label="Next week" disabled={isCurrentWeek}
                                            onClick={() => setParam('week', shiftDays(monday, 7))}>
                                            <ChevronRight size={16} />
                                        </Button>
                                        {!isCurrentWeek && (
                                            <Button variant="ghost" size="sm" onClick={() => setParam('week', null)}>This week</Button>
                                        )}
                                    </div>
                                    <div className="time-week-totals tabular">
                                        <span><strong>{formatMinutes(totals.approved)}</strong> approved</span>
                                        {totals.pending > 0 && <span>{formatMinutes(totals.pending)} awaiting approval</span>}
                                    </div>
                                </div>

                                {error && <p className="form-error" role="alert">{error}</p>}
                                {projects.length === 0 && (
                                    <Card style={{ marginBottom: '1rem' }}>
                                        <p style={{ margin: 0, fontSize: '0.9rem' }}>
                                            You aren't on any project yet, so there's nothing to log time against. Ask to join a project first.
                                        </p>
                                    </Card>
                                )}

                                {grants.map((g) => (
                                    <div key={g.id} className="time-window-note">
                                        <p>
                                            {g.granted_by_name} opened <strong>{longDate(g.from_date)} to {longDate(g.to_date)}</strong> for
                                            you to log, until {format(parseServerTime(g.expires_at), "EEE, MMM d 'at' h:mm a")}.
                                            {g.note && <> “{g.note}”</>}
                                        </p>
                                        {mondayOf(g.from_date) !== monday && (
                                            <Button variant="ghost" size="sm" onClick={() => setParam('week', mondayOf(g.from_date))}>
                                                Go to {longDate(mondayOf(g.from_date))}
                                            </Button>
                                        )}
                                    </div>
                                ))}
                                {weekClosed && (
                                    <div className="time-window-note">
                                        <p>
                                            This week has closed. To add or change time here, ask an admin to log it for you,
                                            or to open these dates so you can log them yourself.
                                        </p>
                                    </div>
                                )}

                                <div className="time-days">
                                    {days.map((day) => {
                                        const dayEntries = entries.filter((e) => e.work_date === day);
                                        const future = day > today;
                                        const dayMinutes = dayEntries
                                            .filter((e) => e.status === 'approved' || e.status === 'pending')
                                            .reduce((acc, e) => acc + e.minutes, 0);
                                        return (
                                            <section key={day} className={`time-day ${day === today ? 'is-today' : ''}`} aria-label={dayLabel(day)}>
                                                <div className="time-day-head">
                                                    <h3>{dayLabel(day)}{day === today && <span className="time-day-today"> · today</span>}</h3>
                                                    <div className="time-day-actions">
                                                        {dayMinutes > 0 && <span className="tabular time-day-total">{formatMinutes(dayMinutes)}</span>}
                                                        {!future && projects.length > 0 && adding !== day && canLogDate(day) && (
                                                            <Button variant="ghost" size="sm" onClick={() => { setAdding(day); setEditingId(null); }}>
                                                                <Plus size={14} style={{ marginRight: '0.3rem' }} /> Log time
                                                            </Button>
                                                        )}
                                                    </div>
                                                </div>

                                                {dayEntries.map((entry) => (
                                                    editingId === entry.id ? (
                                                        <TimeEntryForm key={entry.id} projects={projects} initial={entry} openFrom={openFrom}
                                                            onSaved={afterSave} onCancel={() => setEditingId(null)} />
                                                    ) : (
                                                        <div key={entry.id} className={`time-entry ${entry.status === 'voided' ? 'is-voided' : ''}`}>
                                                            <div className="time-entry-main">
                                                                <div className="time-entry-times tabular">
                                                                    {entry.check_in}–{entry.check_out}{entry.overnight && ' (+1 day)'}
                                                                    <span className="time-entry-hours">{formatMinutes(entry.minutes)}</span>
                                                                </div>
                                                                <div className="decision-row-meta">
                                                                    {entry.project_name}{entry.break_minutes > 0 && ` · ${entry.break_minutes} min break`}
                                                                </div>
                                                                <p className="decision-row-body">{entry.description}</p>
                                                                <TimeEntryNotes entry={entry} />
                                                                <TimeEntryHistory history={entry.history} />
                                                                {rowError[entry.id] && <p className="form-error" role="alert">{rowError[entry.id]}</p>}
                                                            </div>
                                                            <div className="time-entry-side">
                                                                <TimeEntryStatusBadge status={entry.status} />
                                                                {entry.status !== 'voided' && (
                                                                    <div className="decision-row-actions">
                                                                        {(entry.status === 'rejected' || canLogDate(entry.work_date)) && (
                                                                            <Button variant="ghost" size="sm" disabled={busyId === entry.id}
                                                                                onClick={() => { setEditingId(entry.id); setAdding(null); }}>
                                                                                {entry.status === 'rejected' ? 'Fix' : 'Edit'}
                                                                            </Button>
                                                                        )}
                                                                        {!entry.ever_approved && entry.status !== 'approved' && (
                                                                            <Button variant="ghost" size="sm" isLoading={busyId === entry.id}
                                                                                onClick={() => void remove(entry)}>
                                                                                Delete
                                                                            </Button>
                                                                        )}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        </div>
                                                    )
                                                ))}

                                                {adding === day && (
                                                    <TimeEntryForm projects={projects} defaultDate={day} openFrom={openFrom}
                                                        onSaved={afterSave} onCancel={() => setAdding(null)} />
                                                )}
                                            </section>
                                        );
                                    })}
                                </div>

                                <p className="form-hint" style={{ marginTop: '1rem' }}>
                                    Log each shift during the week you worked it. Missed time from a week that has closed? Ask an
                                    admin to log it for you, or to open those dates so you can log them yourself.
                                </p>
                            </>
                        )}

                        {tab === 'approve' && (
                            <>
                                <div className="timesheet-presets" role="group" aria-label="Show" style={{ marginBottom: '1rem' }}>
                                    {(['pending', 'approved'] as const).map((s) => (
                                        <label key={s} className={`timesheet-preset ${reviewStatus === s ? 'is-selected' : ''}`}>
                                            <input type="radio" name="review-status" checked={reviewStatus === s} onChange={() => setReviewStatus(s)} />
                                            {s === 'pending' ? 'Awaiting approval' : 'Approved (to void a mistake)'}
                                        </label>
                                    ))}
                                </div>
                                <TimeApprovals
                                    entries={toReview}
                                    onChanged={loadReview}
                                    emptyText={reviewStatus === 'pending' ? 'Nothing is waiting for your approval.' : 'No approved time from others to show.'}
                                />
                            </>
                        )}

                        {tab === 'sheets' && <TimesheetIssuer canIssueForOthers={isReviewer} currentUserId={user?.id} />}
                        {tab === 'past' && <PastTimeAdmin currentUserId={user?.id} openFrom={openFrom} />}
                    </div>
                </div>
            </main>
            <Footer />
        </div>
    );
}
