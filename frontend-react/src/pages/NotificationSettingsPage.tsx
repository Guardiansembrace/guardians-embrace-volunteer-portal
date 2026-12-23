import { useEffect, useMemo, useState } from 'react';
import { Navbar, Footer } from '../components/Layout';
import { Card, LoadingSpinner } from '../components/ui';
import { api } from '../lib/api';
import type { NotificationPreferences } from '../lib/api';
import { useAuth } from '../lib/useAuth';

/**
 * Email notification preferences.
 *
 * These switches only control email. Everything still appears in the bell, so
 * turning an email off never means missing something entirely. Role and
 * account-status changes are always emailed and are not listed.
 */

type PreferenceKey = keyof NotificationPreferences;

interface PreferenceRow {
    key: PreferenceKey;
    label: string;
    description: string;
}

interface PreferenceGroup {
    title: string;
    rows: PreferenceRow[];
    /** Hide the group from people it can never apply to. */
    show: (ctx: { canReviewDrawdowns: boolean; canManageTrusts: boolean; leadsOrManagesProjects: boolean }) => boolean;
}

const GROUPS: PreferenceGroup[] = [
    {
        title: 'Your updates and projects',
        show: () => true,
        rows: [
            { key: 'notif_submission_reviewed', label: 'My weekly update is reviewed', description: 'When an admin reviews one of your submissions.' },
            { key: 'notif_admin_comment', label: 'Comments on my updates', description: 'When someone comments on one of your submissions.' },
            { key: 'notif_join_request_reviewed', label: 'My request to join a project is decided', description: 'When a project lead approves or declines your request.' },
            { key: 'notif_project_activity', label: 'Project activity', description: 'Being added to or removed from a project, and work items assigned to you or changing status.' },
        ],
    },
    {
        title: 'Projects you lead',
        show: ({ leadsOrManagesProjects }) => leadsOrManagesProjects,
        rows: [
            { key: 'notif_join_request_received', label: 'Someone asks to join', description: 'Sent to the project lead, or to admins when a project has no lead. Requests to take over as lead or delete a project also go to admins.' },
        ],
    },
    {
        title: 'Your trust',
        show: () => true,
        rows: [
            { key: 'notif_drawdown_request_reviewed', label: 'My drawdown request is decided', description: 'When a request is approved or declined.' },
            { key: 'notif_contribution_reviewed', label: 'My contribution is confirmed', description: 'When an administrator confirms or declines a contribution you recorded.' },
            { key: 'notif_rate_change_reviewed', label: 'My rate change is decided', description: 'When a request to change your monthly rate or weekly hours is approved or declined.' },
            { key: 'notif_second_opinion_responded', label: 'A second opinion comes back', description: 'When someone you asked gives their opinion on a drawdown request.' },
        ],
    },
    {
        title: 'Trust administration',
        show: ({ canReviewDrawdowns, canManageTrusts }) => canReviewDrawdowns || canManageTrusts,
        rows: [
            { key: 'notif_drawdown_request_received', label: 'A drawdown request needs review', description: 'When someone submits a request for funds.' },
            { key: 'notif_contribution_declared', label: 'A contribution needs confirming', description: 'When someone records a deposit that needs confirming.' },
            { key: 'notif_rate_change_requested', label: 'A rate change needs a decision', description: 'When someone asks to change their monthly rate or weekly hours.' },
        ],
    },
];

export default function NotificationSettingsPage() {
    const { isAdmin, isTeamLead, hasAdminScope } = useAuth();
    const [prefs, setPrefs] = useState<NotificationPreferences | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [savingKey, setSavingKey] = useState<PreferenceKey | null>(null);
    const [saveError, setSaveError] = useState<string | null>(null);
    const [savedKey, setSavedKey] = useState<PreferenceKey | null>(null);

    useEffect(() => {
        api.getNotificationPreferences()
            .then(setPrefs)
            .catch((err) => setLoadError(err instanceof Error ? err.message : 'Could not load your preferences.'));
    }, []);

    const groups = useMemo(() => {
        const ctx = {
            canReviewDrawdowns: isAdmin || hasAdminScope('review_drawdowns'),
            canManageTrusts: isAdmin || hasAdminScope('manage_trust_accounts'),
            leadsOrManagesProjects: isAdmin || isTeamLead || hasAdminScope('manage_projects'),
        };
        return GROUPS.filter((group) => group.show(ctx));
    }, [isAdmin, isTeamLead, hasAdminScope]);

    const toggle = async (key: PreferenceKey) => {
        if (!prefs) return;
        const next = !prefs[key];
        setPrefs({ ...prefs, [key]: next });
        setSavingKey(key);
        setSaveError(null);
        setSavedKey(null);
        try {
            await api.updateNotificationPreferences({ [key]: next });
            setSavedKey(key);
        } catch (err) {
            // Put the switch back so it always shows what is actually stored.
            setPrefs((current) => (current ? { ...current, [key]: !next } : current));
            setSaveError(err instanceof Error ? err.message : 'Could not save that change.');
        } finally {
            setSavingKey(null);
        }
    };

    return (
        <div className="page-wrapper">
            <Navbar />
            <main id="main-content" className="main-content">
                <div className="container" style={{ maxWidth: '800px' }}>
                    <h1 style={{ fontSize: '1.75rem', fontWeight: 700, margin: '0 0 0.25rem', color: 'var(--color-text-primary)' }}>
                        Notification settings
                    </h1>
                    <p style={{ color: 'var(--color-text-muted)', margin: '0 0 1.5rem', fontSize: '0.9rem' }}>
                        Choose which emails you receive. Everything still appears in the bell at the top of the
                        page. Changes to your role or account are always emailed.
                    </p>

                    {loadError && (
                        <Card style={{ borderLeft: '3px solid var(--color-error)' }}>
                            <p className="form-error" style={{ margin: 0 }}>{loadError}</p>
                        </Card>
                    )}
                    {!prefs && !loadError && <LoadingSpinner />}
                    {saveError && <p className="form-error" role="alert">{saveError}</p>}

                    {prefs && groups.map((group) => (
                        <Card key={group.title} style={{ marginBottom: '1.25rem' }}>
                            <h2 className="pref-group-title">{group.title}</h2>
                            {group.rows.map((row) => (
                                <div key={row.key} className="pref-row">
                                    <div>
                                        <div className="pref-label" id={`pref-${row.key}`}>{row.label}</div>
                                        <div className="pref-description">{row.description}</div>
                                    </div>
                                    <div className="pref-control">
                                        {savedKey === row.key && <span className="pref-saved" aria-live="polite">Saved</span>}
                                        <button
                                            type="button"
                                            role="switch"
                                            aria-checked={prefs[row.key]}
                                            aria-labelledby={`pref-${row.key}`}
                                            className={`pref-switch ${prefs[row.key] ? 'is-on' : ''}`}
                                            disabled={savingKey === row.key}
                                            onClick={() => void toggle(row.key)}
                                        >
                                            <span className="pref-switch-knob" />
                                            <span className="sr-only">{prefs[row.key] ? 'Email on' : 'Email off'}</span>
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </Card>
                    ))}
                </div>
            </main>
            <Footer />
        </div>
    );
}
