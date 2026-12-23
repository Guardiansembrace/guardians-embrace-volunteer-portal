import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../lib/useAuth';
import { api } from '../lib/api';
import { openPortalAwareLink } from '../lib/fileLinks';
import type { WeekInfo, WorkEntry, Submission, AdminSettings, FormSection, SelectableSubmissionWeek, Project, ProjectWorkItem } from '../lib/api';
import FileUpload from '../components/FileUpload';
import CommentSection from '../components/CommentSection';

import { Navbar, Footer } from '../components/Layout';
import { Card, CardHeader, CardTitle, Button, Input, Textarea, LoadingSpinner, InfoTooltip } from '../components/ui';
import { ArrowLeft, Plus, Trash2, Save, Send, Link as LinkIcon, Clock, CheckCircle, Edit3, ExternalLink, Tag, Zap, ChevronDown } from 'lucide-react';
import { format, parseISO } from 'date-fns';

interface FormEntry {
    id: string;
    description: string;
    hours: number;
    drive_link: string;
    tags: string[];
    work_item_id?: string;
    work_item_status_update?: 'pending' | 'active' | 'blocked' | 'finished';
}

interface SubmissionAutosaveSnapshot {
    version: 1;
    savedAt: number;
    pastWork: FormEntry[];
    presentWork: FormEntry[];
    futureWork: FormEntry[];
    blockers: string;
    notes: string;
    moodRating: number | null;
    quickMode: boolean;
    quickSummary: string;
    quickHours: number;
    customResponses: Record<string, FormEntry[]>;
    goalsApplied: boolean;
}

type EntrySetter = React.Dispatch<React.SetStateAction<FormEntry[]>>;

const AUTOSAVE_VERSION = 1;
const AUTOSAVE_DELAY_MS = 1200;
const MAX_WEEKLY_HOURS = 168;

const createEntry = (): FormEntry => ({
    id: Math.random().toString(36).slice(2, 11),
    description: '',
    hours: 0,
    drive_link: '',
    tags: [],
});

const workEntryToFormEntry = (entry: WorkEntry): FormEntry => ({
    id: Math.random().toString(36).slice(2, 11),
    description: entry.description,
    hours: entry.hours || 0,
    drive_link: entry.drive_link || '',
    tags: entry.tags || [],
    work_item_id: entry.work_item_id,
    work_item_status_update: entry.work_item_status_update,
});

const parseHoursInput = (value: string): number => {
    const parsed = Number.parseFloat(value);
    if (!Number.isFinite(parsed)) {
        return 0;
    }
    return Math.min(MAX_WEEKLY_HOURS, Math.max(0, parsed));
};

const getDescriptionAsHoursHint = (sectionLabel: string, entries: FormEntry[]): string | null => {
    for (const entry of entries) {
        const trimmed = entry.description.trim();
        if (trimmed && entry.hours === 0) {
            const parsed = Number.parseFloat(trimmed);
            if (Number.isFinite(parsed) && parsed > 0 && String(parsed) === trimmed) {
                return `"${trimmed}" in ${sectionLabel} looks like a number — did you mean to enter it as hours? Use the clock field (⏱) next to the description for hours.`;
            }
        }
    }
    return null;
};

const getEntryHoursValidationMessage = (sectionLabel: string, entries: FormEntry[]): string | null => {
    for (const [index, entry] of entries.entries()) {
        const hours = entry.hours || 0;
        if (!Number.isFinite(hours)) {
            return `${sectionLabel} entry ${index + 1} hours must be a valid number.`;
        }
        if (hours < 0) {
            return `${sectionLabel} entry ${index + 1} hours cannot be negative.`;
        }
        if (hours > MAX_WEEKLY_HOURS) {
            return `${sectionLabel} entry ${index + 1} hours cannot exceed ${MAX_WEEKLY_HOURS}.`;
        }
    }
    return null;
};

const sumEntryHours = (entries: FormEntry[]): number => (
    entries.reduce((sum, entry) => sum + (entry.hours || 0), 0)
);

export default function NewSubmissionPage() {
    const navigate = useNavigate();
    const { id: submissionId } = useParams<{ id: string }>();
    const [searchParams] = useSearchParams();
    const { user, isAuthenticated, isLoading: authLoading, refreshUser, canManageOperations } = useAuth();
    const requestedWeekId = searchParams.get('week')?.trim() || undefined;

    const [weekInfo, setWeekInfo] = useState<WeekInfo | null>(null);
    const [selectableWeeks, setSelectableWeeks] = useState<SelectableSubmissionWeek[]>([]);
    const [projects, setProjects] = useState<Project[]>([]);
    const [selectedProjectId, setSelectedProjectId] = useState('');
    const [submission, setSubmission] = useState<Submission | null>(null);
    const [pastWork, setPastWork] = useState<FormEntry[]>([createEntry()]);
    const [presentWork, setPresentWork] = useState<FormEntry[]>([createEntry()]);
    const [futureWork, setFutureWork] = useState<FormEntry[]>([createEntry()]);
    const [blockers, setBlockers] = useState('');
    const [notes, setNotes] = useState('');
    const [moodRating, setMoodRating] = useState<number | null>(null);
    const [quickMode, setQuickMode] = useState(false);
    const [quickSummary, setQuickSummary] = useState('');
    const [quickHours, setQuickHours] = useState(0);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isDeleting, setIsDeleting] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [saveSuccess, setSaveSuccess] = useState(false);
    const [isLoading, setIsLoading] = useState(true);

    // Dynamic Form Capabilities
    const [settings, setSettings] = useState<AdminSettings | null>(null);
    const [customResponses, setCustomResponses] = useState<Record<string, FormEntry[]>>({});

    // View vs Edit mode
    const [isEditing, setIsEditing] = useState(!submissionId); // new submissions start in edit mode

    // Work categories
    const [categories, setCategories] = useState<string[]>([]);
    // Carry-forward from last week
    const [lastWeekGoals, setLastWeekGoals] = useState<{ goals: WorkEntry[]; from_week: string } | null>(null);
    const [goalsApplied, setGoalsApplied] = useState(false);

    const [pendingRecovery, setPendingRecovery] = useState<SubmissionAutosaveSnapshot | null>(null);
    const [recoveryChecked, setRecoveryChecked] = useState(false);

    // Assigned work items for the selected project (used to suggest entries)
    const [assignedWorkItems, setAssignedWorkItems] = useState<ProjectWorkItem[]>([]);
    const [lastAutosavedAt, setLastAutosavedAt] = useState<number | null>(null);
    const [persistedSnapshot, setPersistedSnapshot] = useState<string | null>(null);
    const [showTips, setShowTips] = useState(false);

    const autosaveScope = submissionId
        ? `submission:${submissionId}`
        : weekInfo?.week_id
            ? `week:${weekInfo.week_id}:project:${selectedProjectId || 'unassigned'}`
            : null;
    const autosaveKey = user && autosaveScope
        ? `submission-autosave:${user.id}:${autosaveScope}`
        : null;

    // Legacy file-access expiry no longer blocks volunteers from editing or attaching files.
    const canEdit = Boolean(user);

    // Check if submission is editable (draft or submitted within window)
    const canEditSubmission = canEdit && (!submission || submission.status !== 'reviewed');
    const selectedProject = projects.find((project) => project.id === selectedProjectId) || null;

    // The week's logged shifts for this project, shown beside the weekly
    // update's hours so the two can be compared at a glance.
    const timesheetWeek = weekInfo ? weekInfo.week_start.slice(0, 10) : null;
    const [timesheetHours, setTimesheetHours] = useState<{ key: string; approved: number; pending: number } | null>(null);
    useEffect(() => {
        if (!timesheetWeek || !selectedProjectId || !weekInfo) return;
        let cancelled = false;
        const key = `${timesheetWeek}:${selectedProjectId}`;
        api.getMyTimeEntries(timesheetWeek, weekInfo.week_end.slice(0, 10))
            .then((entries) => {
                if (cancelled) return;
                const mine = entries.filter((e) => e.project_id === selectedProjectId);
                const sum = (status: string) => mine.filter((e) => e.status === status).reduce((acc, e) => acc + e.minutes, 0);
                setTimesheetHours({ key, approved: sum('approved'), pending: sum('pending') });
            })
            .catch(() => { /* the timesheet is a reference here; the update works without it */ });
        return () => { cancelled = true; };
    }, [timesheetWeek, selectedProjectId, weekInfo]);
    const currentTimesheetHours = timesheetHours && timesheetHours.key === `${timesheetWeek}:${selectedProjectId}` ? timesheetHours : null;

    // Fetch all non-finished project board items whenever the project changes (edit mode only)
    useEffect(() => {
        if (!selectedProjectId || !isEditing) {
            setAssignedWorkItems([]);
            return;
        }
        let cancelled = false;
        api.getProjectWorkItems(selectedProjectId)
            .then(items => {
                if (!cancelled) setAssignedWorkItems(items.filter(i => i.status !== 'finished'));
            })
            .catch(() => { if (!cancelled) setAssignedWorkItems([]); });
        return () => { cancelled = true; };
    }, [selectedProjectId, isEditing]);

    const targetWeekId = submission?.week_id || weekInfo?.week_id || '';
    const isCurrentWeekContext = Boolean(weekInfo?.week_id && targetWeekId === weekInfo.week_id);
    const submissionWindowStart = isCurrentWeekContext && weekInfo
        ? parseISO(weekInfo.submission_window_start)
        : null;
    const submissionDeadline = isCurrentWeekContext && weekInfo
        ? parseISO(weekInfo.submission_deadline)
        : null;
    const scheduleNow = new Date();
    const isBeforeSubmissionWindow = Boolean(
        isCurrentWeekContext
        && weekInfo
        && !weekInfo.is_submission_window_open
        && submissionWindowStart
        && scheduleNow < submissionWindowStart
    );
    const isClosedAfterDeadline = Boolean(
        isCurrentWeekContext
        && weekInfo
        && !weekInfo.is_submission_window_open
        && submissionDeadline
        && scheduleNow > submissionDeadline
        && !weekInfo.allow_late_submissions
    );
    const isLateSubmissionMode = Boolean(
        isCurrentWeekContext
        && weekInfo
        && !weekInfo.is_submission_window_open
        && submissionDeadline
        && scheduleNow > submissionDeadline
        && weekInfo.allow_late_submissions
    );
    const isSubmissionWindowLocked = isBeforeSubmissionWindow || isClosedAfterDeadline;
    const canPersistSubmission = canEditSubmission && !isSubmissionWindowLocked;

    const resetFormState = useCallback(() => {
        setSubmission(null);
        setPastWork([createEntry()]);
        setPresentWork([createEntry()]);
        setFutureWork([createEntry()]);
        setBlockers('');
        setNotes('');
        setMoodRating(null);
        setQuickMode(false);
        setQuickSummary('');
        setQuickHours(0);
        setCustomResponses({});
        setLastWeekGoals(null);
        setGoalsApplied(false);
        setPendingRecovery(null);
        setRecoveryChecked(false);
        setLastAutosavedAt(null);
        setPersistedSnapshot(null);
    }, []);

    const applySubmissionState = useCallback((sub: Submission) => {
        const restoredPastWork = sub.past_work.length > 0 ? sub.past_work.map(workEntryToFormEntry) : [createEntry()];
        const restoredPresentWork = sub.present_work.length > 0 ? sub.present_work.map(workEntryToFormEntry) : [createEntry()];
        const restoredFutureWork = sub.future_work.length > 0 ? sub.future_work.map(workEntryToFormEntry) : [createEntry()];
        const restoredCustomResponses = Object.fromEntries(
            Object.entries(sub.custom_responses || {}).map(([key, value]) => [
                key,
                Array.isArray(value) ? (value as WorkEntry[]).map(workEntryToFormEntry) : [],
            ]),
        );

        setSubmission(sub);
        setSelectedProjectId(sub.project_id);
        setPastWork(restoredPastWork);
        setPresentWork(restoredPresentWork);
        setFutureWork(restoredFutureWork);
        setBlockers(sub.blockers || '');
        setNotes(sub.notes || '');
        setMoodRating(sub.mood_rating ?? null);
        setQuickMode(false);
        setQuickSummary('');
        setQuickHours(0);
        setCustomResponses(restoredCustomResponses);

        const persistedServerSnapshot: SubmissionAutosaveSnapshot = {
            version: AUTOSAVE_VERSION,
            savedAt: 0,
            pastWork: restoredPastWork,
            presentWork: restoredPresentWork,
            futureWork: restoredFutureWork,
            blockers: sub.blockers || '',
            notes: sub.notes || '',
            moodRating: sub.mood_rating ?? null,
            quickMode: false,
            quickSummary: '',
            quickHours: 0,
            customResponses: restoredCustomResponses,
            goalsApplied: false,
        };
        setPersistedSnapshot(JSON.stringify(persistedServerSnapshot));
    }, []);

    useEffect(() => {
        if (!authLoading && !isAuthenticated) {
            navigate('/login');
        }
    }, [authLoading, isAuthenticated, navigate]);

    // Load settings shared by every submission view.
    useEffect(() => {
        if (!isAuthenticated) {
            return;
        }

        api.getSettings().then((settingsData) => {
            setSettings(settingsData);
            setCategories(settingsData.tags);
        }).catch(console.error);
    }, [isAuthenticated]);

    useEffect(() => {
        if (!isAuthenticated || !user) {
            return;
        }

        api.getProjects()
            .then((allProjects) => {
                const availableProjects = canManageOperations
                    ? allProjects
                    : allProjects.filter((project) => (
                        project.lead?.id === user.id
                        || project.members.some((member) => member.id === user.id)
                    ));
                setProjects(availableProjects);

                if (!submissionId && availableProjects.length === 1) {
                    setSelectedProjectId(availableProjects[0].id);
                }
            })
            .catch(console.error);
    }, [isAuthenticated, submissionId, user, canManageOperations]);

    // Load the active submission context for either a selected week or an existing submission.
    useEffect(() => {
        if (!isAuthenticated) {
            return;
        }

        let cancelled = false;

        const loadSubmissionContext = async () => {
            setIsLoading(true);
            setError(null);
            setSaveSuccess(false);
            setSelectableWeeks([]);
            setWeekInfo(null);
            setIsEditing(!submissionId);
            resetFormState();

            try {
                if (submissionId) {
                    const sub = await api.getSubmission(submissionId);
                    if (cancelled) {
                        return;
                    }

                    applySubmissionState(sub);

                    const [info, weeks] = await Promise.all([
                        api.getCurrentWeekInfo(sub.week_id, sub.project_id),
                        api.getSelectableSubmissionWeeks(sub.week_id, sub.project_id),
                    ]);

                    if (cancelled) {
                        return;
                    }

                    setWeekInfo(info);
                    setSelectableWeeks(weeks);
                } else {
                    const [info, weeks, goals] = await Promise.all([
                        api.getCurrentWeekInfo(requestedWeekId, selectedProjectId || undefined),
                        api.getSelectableSubmissionWeeks(requestedWeekId, selectedProjectId || undefined),
                        api.getLastWeekGoals(requestedWeekId, selectedProjectId || undefined),
                    ]);

                    if (cancelled) {
                        return;
                    }

                    setWeekInfo(info);
                    setSelectableWeeks(weeks);
                    setLastWeekGoals(goals);

                    if (selectedProjectId && info.has_submission && info.submission_id) {
                        navigate(`/submissions/${info.submission_id}`, { replace: true });
                        return;
                    }
                }
            } catch (err) {
                if (!cancelled) {
                    setError(err instanceof Error ? err.message : 'Failed to load this submission week.');
                }
            } finally {
                if (!cancelled) {
                    setIsLoading(false);
                }
            }
        };

        void loadSubmissionContext();

        return () => {
            cancelled = true;
        };
    }, [applySubmissionState, isAuthenticated, navigate, requestedWeekId, resetFormState, selectedProjectId, submissionId]);

    useEffect(() => {
        setPendingRecovery(null);
        setRecoveryChecked(false);
        setLastAutosavedAt(null);
        setPersistedSnapshot(null);
    }, [autosaveKey]);

    useEffect(() => {
        if (!autosaveKey || isLoading || !isEditing || !canEditSubmission || recoveryChecked) {
            return;
        }

        const savedDraft = window.localStorage.getItem(autosaveKey);
        if (!savedDraft) {
            setRecoveryChecked(true);
            return;
        }

        try {
            const parsed = JSON.parse(savedDraft) as SubmissionAutosaveSnapshot;
            if (parsed.version !== AUTOSAVE_VERSION || !hasSnapshotContent(parsed)) {
                window.localStorage.removeItem(autosaveKey);
                setLastAutosavedAt(null);
            } else {
                setPendingRecovery(parsed);
                setLastAutosavedAt(parsed.savedAt);
            }
        } catch {
            window.localStorage.removeItem(autosaveKey);
            setLastAutosavedAt(null);
        } finally {
            setRecoveryChecked(true);
        }
    }, [autosaveKey, canEditSubmission, isEditing, isLoading, recoveryChecked]);

    const buildAutosaveSnapshot = useCallback((savedAt = Date.now()): SubmissionAutosaveSnapshot => ({
        version: AUTOSAVE_VERSION,
        savedAt,
        pastWork,
        presentWork,
        futureWork,
        blockers,
        notes,
        moodRating,
        quickMode,
        quickSummary,
        quickHours,
        customResponses,
        goalsApplied,
    }), [
        blockers,
        customResponses,
        futureWork,
        goalsApplied,
        moodRating,
        notes,
        pastWork,
        presentWork,
        quickHours,
        quickMode,
        quickSummary,
    ]);

    useEffect(() => {
        if (!autosaveKey || !recoveryChecked || pendingRecovery || !isEditing || !canEditSubmission) {
            return;
        }

        const snapshot = buildAutosaveSnapshot();
        const serializedSnapshot = JSON.stringify({ ...snapshot, savedAt: 0 });

        if (!hasSnapshotContent(snapshot)) {
            window.localStorage.removeItem(autosaveKey);
            setLastAutosavedAt(null);
            return;
        }

        if (serializedSnapshot === persistedSnapshot) {
            window.localStorage.removeItem(autosaveKey);
            setLastAutosavedAt(null);
            return;
        }

        const timeoutId = window.setTimeout(() => {
            window.localStorage.setItem(autosaveKey, JSON.stringify(snapshot));
            setLastAutosavedAt(snapshot.savedAt);
        }, AUTOSAVE_DELAY_MS);

        return () => window.clearTimeout(timeoutId);
    }, [
        autosaveKey,
        blockers,
        buildAutosaveSnapshot,
        canEditSubmission,
        customResponses,
        futureWork,
        goalsApplied,
        isEditing,
        moodRating,
        notes,
        pastWork,
        pendingRecovery,
        presentWork,
        quickHours,
        quickMode,
        quickSummary,
        recoveryChecked,
        persistedSnapshot,
    ]);

    const calculateCreditedHours = () => sumEntryHours(pastWork);
    const calculateReportedHours = () => {
        const customReportedHours = Object.values(customResponses).reduce(
            (sum, entries) => sum + sumEntryHours(entries),
            0,
        );
        return sumEntryHours(pastWork) + sumEntryHours(presentWork) + customReportedHours;
    };

    const draftReportedHours = quickMode ? (quickHours || 0) : calculateReportedHours();
    const draftCreditedHours = quickMode ? (quickHours || 0) : calculateCreditedHours();
    const displayedReportedHours = isEditing
        ? draftReportedHours
        : submission
            ? (submission.reported_hours ?? submission.total_hours)
            : draftReportedHours;
    const displayedCreditedHours = isEditing
        ? draftCreditedHours
        : submission
            ? (submission.credited_hours ?? submission.reported_hours ?? submission.total_hours)
            : draftCreditedHours;
    const customSectionHoursValidationMessage = settings?.form_sections
        .filter((section) => !['past', 'present', 'future'].includes(section.id) && section.showHours)
        .map((section) => getEntryHoursValidationMessage(section.title, customResponses[section.id] || []))
        .find((message): message is string => Boolean(message)) ?? null;
    const hoursValidationMessage = quickMode
        ? (
            !Number.isFinite(quickHours)
                ? 'Total hours must be a valid number.'
                : quickHours < 0
                    ? 'Total hours cannot be negative.'
                    : quickHours > MAX_WEEKLY_HOURS
                        ? `Total weekly hours cannot exceed ${MAX_WEEKLY_HOURS}.`
                        : quickHours > 0 && !quickSummary.trim()
                            ? 'Add a short summary when logging hours in quick check-in mode.'
                        : null
        )
        : getEntryHoursValidationMessage('Past work', pastWork)
            ?? getEntryHoursValidationMessage('Present work', presentWork)
            ?? customSectionHoursValidationMessage
            ?? (draftReportedHours > MAX_WEEKLY_HOURS
                ? `Total weekly hours cannot exceed ${MAX_WEEKLY_HOURS}.`
                : null);

    const descriptionAsHoursHint = !quickMode && settings
        ? settings.form_sections
            .filter((section) => section.id !== 'future' && section.showHours)
            .map((section) => {
                const entries = section.id === 'past' ? pastWork
                    : section.id === 'present' ? presentWork
                    : customResponses[section.id] || [];
                return getDescriptionAsHoursHint(section.title, entries);
            })
            .find((hint): hint is string => Boolean(hint)) ?? null
        : null;

    const handleEntryChange = (
        id: string,
        field: keyof FormEntry,
        value: string | number,
        setter: React.Dispatch<React.SetStateAction<FormEntry[]>>
    ) => {
        const nextValue = field === 'hours' && typeof value === 'number'
            ? Math.min(MAX_WEEKLY_HOURS, Math.max(0, value))
            : value;
        setter(prev => prev.map(e => e.id === id ? { ...e, [field]: nextValue } : e));
    };

    const prepareEntries = (entries: FormEntry[]): WorkEntry[] => {
        return entries
            .filter(e => e.description.trim())
            .map(e => ({
                description: e.description,
                hours: e.hours || 0,
                drive_link: e.drive_link || undefined,
                tags: e.tags || [],
                work_item_id: e.work_item_id || undefined,
                work_item_status_update: e.work_item_status_update || undefined,
            }));
    };

    const prepareCustomResponses = () => {
        const payload: Record<string, WorkEntry[]> = {};
        for (const [key, entries] of Object.entries(customResponses)) {
            payload[key] = prepareEntries(entries);
        }
        return payload;
    };

    const clearAutosave = () => {
        if (!autosaveKey) {
            return;
        }
        setPersistedSnapshot(JSON.stringify(buildAutosaveSnapshot(0)));
        window.localStorage.removeItem(autosaveKey);
        setPendingRecovery(null);
        setLastAutosavedAt(null);
        setRecoveryChecked(true);
    };

    const applyRecoveredDraft = (snapshot: SubmissionAutosaveSnapshot) => {
        setPastWork(snapshot.pastWork.length > 0 ? snapshot.pastWork : [createEntry()]);
        setPresentWork(snapshot.presentWork.length > 0 ? snapshot.presentWork : [createEntry()]);
        setFutureWork(snapshot.futureWork.length > 0 ? snapshot.futureWork : [createEntry()]);
        setBlockers(snapshot.blockers);
        setNotes(snapshot.notes);
        setMoodRating(snapshot.moodRating);
        setQuickMode(snapshot.quickMode);
        setQuickSummary(snapshot.quickSummary);
        setQuickHours(snapshot.quickHours);
        setCustomResponses(snapshot.customResponses);
        setGoalsApplied(snapshot.goalsApplied);
        setPendingRecovery(null);
        setLastAutosavedAt(snapshot.savedAt);
    };

    const persistAutosaveNow = useCallback(() => {
        if (!autosaveKey || !isEditing) {
            return;
        }

        const snapshot = buildAutosaveSnapshot();
        if (!hasSnapshotContent(snapshot)) {
            return;
        }

        window.localStorage.setItem(autosaveKey, JSON.stringify(snapshot));
        setLastAutosavedAt(snapshot.savedAt);
    }, [autosaveKey, buildAutosaveSnapshot, isEditing]);

    const syncWeekStateAfterSave = useCallback((savedSubmission: Submission) => {
        setWeekInfo((current) => {
            if (!current || current.week_id !== savedSubmission.week_id) {
                return current;
            }

            return {
                ...current,
                has_submission: true,
                submission_id: savedSubmission.id,
                submission_status: savedSubmission.status,
            };
        });

        setSelectableWeeks((current) => current.map((week) => (
            week.week_id === savedSubmission.week_id
                ? {
                    ...week,
                    has_submission: true,
                    submission_id: savedSubmission.id,
                    submission_status: savedSubmission.status,
                }
                : week
        )));
    }, []);

    const handleWeekSelectionChange = (nextWeekId: string) => {
        const selectedWeek = selectableWeeks.find((week) => week.week_id === nextWeekId);
        if (!selectedWeek) {
            return;
        }

        persistAutosaveNow();

        if (selectedProjectId && selectedWeek.submission_id) {
            navigate(`/submissions/${selectedWeek.submission_id}`);
            return;
        }

        const currentWeekOption = selectableWeeks.find((week) => week.is_current);
        const destination = currentWeekOption && selectedWeek.week_id === currentWeekOption.week_id
            ? '/submissions/new'
            : `/submissions/new?week=${encodeURIComponent(selectedWeek.week_id)}`;

        navigate(destination);
    };

    const handleDeleteSubmission = async () => {
        if (!submissionId || !submission) return;
        const label = submission.status === 'submitted' ? 'submitted' : 'draft';
        if (!window.confirm(`Delete this ${label} submission for ${submission.week_id}? This cannot be undone.`)) return;
        setIsDeleting(true);
        try {
            await api.deleteSubmission(submissionId);
            await refreshUser();
            navigate('/submissions');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to delete submission.');
        } finally {
            setIsDeleting(false);
        }
    };

    const handleSaveDraft = async () => {
        setSaveSuccess(false);
        if (!selectedProjectId) {
            setError('Choose a project before saving this submission.');
            return;
        }
        if (hoursValidationMessage) {
            setError(hoursValidationMessage);
            return;
        }
        setIsSubmitting(true);
        setError(null);
        try {
            const payload = quickMode
                ? {
                    project_id: selectedProjectId,
                    week_id: targetWeekId,
                    past_work: quickSummary.trim() ? [{ description: quickSummary, hours: quickHours || 0 }] : [],
                    present_work: [] as WorkEntry[],
                    future_work: [] as WorkEntry[],
                    blockers: blockers || undefined,
                    notes: notes || undefined,
                }
                : {
                    project_id: selectedProjectId,
                    week_id: targetWeekId,
                    past_work: prepareEntries(pastWork),
                    present_work: prepareEntries(presentWork),
                    future_work: prepareEntries(futureWork),
                    blockers: blockers || undefined,
                    notes: notes || undefined,
                    custom_responses: prepareCustomResponses(),
                };
            const result = await api.createOrUpdateSubmission(payload);
            setSubmission(result);
            syncWeekStateAfterSave(result);
            await refreshUser();
            clearAutosave();
            setSaveSuccess(true);
            setTimeout(() => setSaveSuccess(false), 3000);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to save');
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleAutoSaveForUpload = async (): Promise<string | null> => {
        if (!selectedProjectId) return null;
        if (submission?.id) return submission.id;
        try {
            const payload = quickMode
                ? {
                    project_id: selectedProjectId,
                    week_id: targetWeekId,
                    past_work: quickSummary.trim() ? [{ description: quickSummary, hours: quickHours || 0 }] : [],
                    present_work: [] as WorkEntry[],
                    future_work: [] as WorkEntry[],
                    blockers: blockers || undefined,
                    notes: notes || undefined,
                }
                : {
                    project_id: selectedProjectId,
                    week_id: targetWeekId,
                    past_work: prepareEntries(pastWork),
                    present_work: prepareEntries(presentWork),
                    future_work: prepareEntries(futureWork),
                    blockers: blockers || undefined,
                    notes: notes || undefined,
                    custom_responses: prepareCustomResponses(),
                };
            const result = await api.createOrUpdateSubmission(payload);
            setSubmission(result);
            syncWeekStateAfterSave(result);
            void refreshUser();
            clearAutosave();
            return result.id;
        } catch {
            return null;
        }
    };

    const handleSubmit = async () => {
        if (!selectedProjectId) {
            setError('Choose a project before submitting this update.');
            return;
        }
        if (hoursValidationMessage) {
            setError(hoursValidationMessage);
            return;
        }
        setIsSubmitting(true);
        setError(null);
        try {
            const payload = quickMode
                ? {
                    project_id: selectedProjectId,
                    week_id: targetWeekId,
                    past_work: quickSummary.trim() ? [{ description: quickSummary, hours: quickHours || 0 }] : [],
                    present_work: [] as WorkEntry[],
                    future_work: [] as WorkEntry[],
                    blockers: blockers || undefined,
                    notes: notes || undefined,
                    mood_rating: moodRating ?? undefined,
                }
                : {
                    project_id: selectedProjectId,
                    week_id: targetWeekId,
                    past_work: prepareEntries(pastWork),
                    present_work: prepareEntries(presentWork),
                    future_work: prepareEntries(futureWork),
                    blockers: blockers || undefined,
                    notes: notes || undefined,
                    mood_rating: moodRating ?? undefined,
                    custom_responses: prepareCustomResponses(),
                };
            const sub = await api.createOrUpdateSubmission(payload);
            await api.submitSubmission(sub.id);
            await refreshUser();
            clearAutosave();
            navigate('/dashboard');
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to submit');
        } finally {
            setIsSubmitting(false);
        }
    };


    if (authLoading || isLoading) {
        return (
            <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <LoadingSpinner size={50} />
            </div>
        );
    }

    const displayWeekId = targetWeekId;
    const selectedWeekOption = selectableWeeks.find((week) => week.week_id === displayWeekId) || null;
    const weekReference = selectedWeekOption?.is_current
        ? 'this week'
        : displayWeekId || 'this submission week';
    const displayDateRange = submission
        ? `${format(parseISO(submission.week_start), 'MMM d')} - ${format(parseISO(submission.week_end), 'MMM d, yyyy')}`
        : weekInfo
            ? `${format(parseISO(weekInfo.week_start), 'MMM d')} - ${format(parseISO(weekInfo.week_end), 'MMM d, yyyy')}`
            : '';
    const submissionWindowNotice = isBeforeSubmissionWindow && submissionWindowStart
        ? {
            tone: 'info' as const,
            message: `${weekReference.charAt(0).toUpperCase()}${weekReference.slice(1)} opens ${format(submissionWindowStart, 'EEE, MMM d')} at ${format(submissionWindowStart, 'p')}. You can draft ideas here, but saving and submitting stay disabled until the window opens.`,
        }
        : isClosedAfterDeadline && submissionDeadline
            ? {
                tone: 'warning' as const,
                message: `The ${displayWeekId} submission window closed on ${format(submissionDeadline, 'EEE, MMM d')} at ${format(submissionDeadline, 'p')}. Contact an admin if it needs to be reopened.`,
            }
            : isLateSubmissionMode && submissionDeadline
                ? {
                    tone: 'info' as const,
                    message: `The regular deadline for ${displayWeekId} passed on ${format(submissionDeadline, 'EEE, MMM d')} at ${format(submissionDeadline, 'p')}, but late submissions are still allowed right now.`,
                }
                : null;
    const actionHelperText = isSubmissionWindowLocked
        ? 'This submission week is currently view-only, so saving and submitting are disabled.'
        : isLateSubmissionMode
            ? 'Late submissions are currently allowed. Save a draft or submit when this update is ready.'
            : 'Save a draft to keep working later, or submit when this update looks complete.';
    const detailedSectionEntries = settings?.form_sections.map((section) => {
        if (section.id === 'past') return pastWork;
        if (section.id === 'present') return presentWork;
        if (section.id === 'future') return futureWork;
        return customResponses[section.id] || [createEntry()];
    }) || [];
    const completionSummary = quickMode
        ? {
            completed: [
                Boolean(quickSummary.trim() || quickHours > 0),
                Boolean(blockers.trim() || notes.trim()),
                moodRating !== null,
            ].filter(Boolean).length,
            total: 3,
        }
        : {
            completed:
                detailedSectionEntries.filter(hasFilledEntries).length
                + (blockers.trim() || notes.trim() ? 1 : 0)
                + (moodRating !== null ? 1 : 0),
            total: detailedSectionEntries.length + 2,
        };
    const progressPercent = completionSummary.total > 0
        ? Math.round((completionSummary.completed / completionSummary.total) * 100)
        : 0;
    const sectionCompletions = !quickMode && settings
        ? settings.form_sections.map((section, i) => ({
            id: section.id,
            icon: section.icon || '',
            title: section.title,
            done: hasFilledEntries(detailedSectionEntries[i] || []),
        }))
        : [];
    const submissionGuidelines = [
        'Reported hours include Past Work, Present Work, and any timed custom sections. Credited hours only come from Past Work.',
        'Use the week picker to catch up on a recent missed week without leaving this form.',
        'Choose the project carefully because project members can view the full submission and its notes once it is saved or submitted.',
        'Use Quick check-in mode for a short summary and total hours. Use the detailed view when you want to break work into past, present, and future sections.',
        'Save Draft keeps the update editable. Submit for Review when you are ready for a reviewer to see it.',
        'Use blockers for anything waiting on help, approval, missing access, or missing information.',
    ];

    return (
        <div className="page-wrapper">
            <Navbar />
            <main id="main-content" className="main-content">
                <div className="container" style={{ maxWidth: '900px' }}>
                    {/* Header */}
                    <div style={{ marginBottom: '2rem' }}>
                        <Link to="/dashboard" className="flex items-center gap-2" style={{ color: 'var(--color-text-muted)', marginBottom: '1.25rem', fontSize: '0.875rem' }}>
                            <ArrowLeft size={16} /> Back to Dashboard
                        </Link>

                        {/* Title row */}
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
                            <div>
                                <h1 style={{ marginBottom: '0.4rem' }}>
                                    {isEditing ? 'Weekly Update' : 'Submission Details'}
                                </h1>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                                    <span style={{ color: 'var(--color-text-muted)', fontSize: '0.95rem' }}>
                                        {displayWeekId} • {displayDateRange}
                                    </span>
                                    {submission && (
                                        <span style={{
                                            padding: '0.15rem 0.6rem', borderRadius: '1rem',
                                            fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em',
                                            background: submission.status === 'submitted' ? '#dbeafe' : submission.status === 'reviewed' ? '#dcfce7' : '#f3f4f6',
                                            color: submission.status === 'submitted' ? '#1d4ed8' : submission.status === 'reviewed' ? '#15803d' : '#6b7280',
                                        }}>
                                            {submission.status}
                                        </span>
                                    )}
                                    {!canEditSubmission && submission?.status === 'reviewed' && (
                                        <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                                            Reviewed — view only
                                        </span>
                                    )}
                                </div>
                            </div>
                            {!isEditing && canPersistSubmission && (
                                <Button variant="secondary" onClick={() => setIsEditing(true)}>
                                    <Edit3 size={16} /> Edit
                                </Button>
                            )}
                        </div>

                        {/* Hours bar */}
                        <div style={{
                            display: 'flex', alignItems: 'center', gap: '1rem', padding: '0.7rem 1.1rem',
                            background: 'var(--color-bg-secondary)', borderRadius: 'var(--radius-md)',
                            border: '1px solid var(--color-border)', marginBottom: '1rem', flexWrap: 'wrap',
                        }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem' }}>
                                <Clock size={15} style={{ color: 'var(--color-primary-gold, #b45309)', flexShrink: 0 }} />
                                <span style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--color-text-primary)', lineHeight: 1 }}>
                                    {displayedReportedHours.toFixed(1)}h
                                </span>
                                <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                    Reported
                                </span>
                            </div>
                            <span style={{ color: 'var(--color-border)', fontSize: '1.1rem', lineHeight: 1 }}>|</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                <span style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--color-text-secondary)', lineHeight: 1 }}>
                                    {displayedCreditedHours.toFixed(1)}h
                                </span>
                                <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                    Credited
                                </span>
                                <InfoTooltip content="Only completed work (Past Work) is credited toward your total. In-progress hours are credited once you log them as done in a later week." />
                            </div>
                            {currentTimesheetHours && timesheetWeek && (
                                <>
                                    <span style={{ color: 'var(--color-border)', fontSize: '1.1rem', lineHeight: 1 }}>|</span>
                                    <Link to={`/timesheet?week=${timesheetWeek}`} style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', fontVariantNumeric: 'tabular-nums' }}>
                                        Timesheet: {(currentTimesheetHours.approved / 60).toFixed(1)}h approved
                                        {currentTimesheetHours.pending > 0 && `, ${(currentTimesheetHours.pending / 60).toFixed(1)}h awaiting approval`}
                                    </Link>
                                </>
                            )}
                            {isEditing && hoursValidationMessage && (
                                <span style={{ marginLeft: 'auto', fontSize: '0.78rem', fontWeight: 600, color: 'var(--color-error)', background: 'var(--color-error-bg)', padding: '0.2rem 0.55rem', borderRadius: '0.25rem' }}>
                                    {hoursValidationMessage}
                                </span>
                            )}
                            {isEditing && !hoursValidationMessage && descriptionAsHoursHint && (
                                <span style={{ marginLeft: 'auto', fontSize: '0.78rem', fontWeight: 600, color: '#b45309', background: '#fef3c7', border: '1px solid #fde68a', padding: '0.2rem 0.55rem', borderRadius: '0.25rem' }}>
                                    {descriptionAsHoursHint}
                                </span>
                            )}
                            {(!isEditing || (!hoursValidationMessage && !descriptionAsHoursHint)) && (
                                <span style={{ marginLeft: 'auto', fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>
                                    Reported = all hours logged · Credited = completed work only
                                </span>
                            )}
                        </div>

                        {/* Setup: Week + Project combined */}
                        <div style={{
                            display: 'grid',
                            gridTemplateColumns: selectableWeeks.length > 0 ? 'repeat(2, 1fr)' : '1fr',
                            gap: '1rem',
                            padding: '1rem 1.1rem',
                            background: 'white',
                            border: '1px solid var(--color-border)',
                            borderRadius: 'var(--radius-md)',
                            boxShadow: 'var(--shadow-sm, 0 2px 8px rgba(15,23,42,0.05))',
                        }}>
                            {selectableWeeks.length > 0 && (
                                <div>
                                    <label htmlFor="submission-week-select" style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '0.4rem' }}>
                                        Week
                                    </label>
                                    <select
                                        id="submission-week-select"
                                        className="form-select"
                                        value={displayWeekId}
                                        onChange={(event) => handleWeekSelectionChange(event.target.value)}
                                        disabled={isSubmitting}
                                        style={{ width: '100%', background: 'white', marginBottom: '0.3rem' }}
                                    >
                                        {selectableWeeks.map((week) => (
                                            <option key={week.week_id} value={week.week_id}>
                                                {formatSelectableWeekLabel(week)}
                                            </option>
                                        ))}
                                    </select>
                                    {selectedWeekOption && (
                                        <p style={{ margin: 0, fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                                            {describeSelectableWeek(selectedWeekOption)}
                                        </p>
                                    )}
                                </div>
                            )}
                            <div>
                                <label htmlFor="submission-project-select" style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '0.4rem' }}>
                                    Project
                                </label>
                                <select
                                    id="submission-project-select"
                                    className="form-select"
                                    value={selectedProjectId}
                                    onChange={(event) => setSelectedProjectId(event.target.value)}
                                    disabled={isSubmitting || Boolean(submissionId)}
                                    style={{ width: '100%', background: 'white', marginBottom: '0.3rem' }}
                                >
                                    <option value="">Select a project</option>
                                    {projects.map((project) => (
                                        <option key={project.id} value={project.id}>
                                            {project.name}
                                        </option>
                                    ))}
                                </select>
                                <p style={{ margin: 0, fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                                    {selectedProject
                                        ? `Visible to ${selectedProject.name} members.`
                                        : 'Choose the project this update belongs to.'}
                                </p>
                            </div>
                        </div>
                    </div>

                    {error && (
                        <div style={{ background: 'var(--color-error-bg)', color: 'var(--color-error)', padding: '1rem', borderRadius: 'var(--radius-md)', marginBottom: '1.5rem' }}>
                            {error}
                        </div>
                    )}

                    {saveSuccess && (
                        <div style={{ background: 'var(--color-success-bg)', color: 'var(--color-success)', padding: '1rem', borderRadius: 'var(--radius-md)', marginBottom: '1.5rem' }} className="flex items-center gap-2">
                            <CheckCircle size={18} /> Draft saved successfully!
                        </div>
                    )}

                    {submissionWindowNotice && (
                        <div
                            style={{
                                background: submissionWindowNotice.tone === 'warning' ? 'var(--color-warning-bg, #FEF3C7)' : '#EFF6FF',
                                color: submissionWindowNotice.tone === 'warning' ? 'var(--color-text-primary)' : '#1D4ED8',
                                padding: '1rem 1.25rem',
                                borderRadius: 'var(--radius-md)',
                                marginBottom: '1.5rem',
                                border: submissionWindowNotice.tone === 'warning'
                                    ? '1px solid var(--color-warning, #F59E0B)'
                                    : '1px solid #BFDBFE',
                            }}
                        >
                            <p style={{ margin: 0, fontWeight: 600 }}>
                                {submissionWindowNotice.message}
                            </p>
                        </div>
                    )}

                    {/* ── Carry-Forward Goals Banner ──────────────── */}
                    {/* Collapsible tips */}
                    <div style={{ marginBottom: '1.5rem', border: '1px solid #fde68a', borderRadius: 'var(--radius-md)', overflow: 'hidden' }}>
                        <button
                            type="button"
                            onClick={() => setShowTips(!showTips)}
                            style={{
                                width: '100%', padding: '0.6rem 1rem', border: 'none', cursor: 'pointer',
                                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                                background: showTips ? '#fef3c7' : 'white',
                                fontWeight: 600, fontSize: '0.85rem', color: 'var(--color-text-secondary)',
                                transition: 'background 0.15s',
                            }}
                        >
                            <span style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                <Zap size={14} style={{ color: 'var(--color-primary-gold, #b45309)' }} />
                                Weekly Update Tips
                            </span>
                            <ChevronDown size={15} style={{ transform: showTips ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s', color: 'var(--color-text-muted)', flexShrink: 0 }} />
                        </button>
                        {showTips && (
                            <ul style={{ margin: 0, padding: '0.75rem 1rem 0.75rem 2rem', background: '#fffdf7', borderTop: '1px solid #fde68a', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                                {submissionGuidelines.map((tip, i) => (
                                    <li key={i} style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', lineHeight: 1.5 }}>{tip}</li>
                                ))}
                            </ul>
                        )}
                    </div>

                    {pendingRecovery && (
                        <div
                            style={{
                                background: 'var(--color-warning-bg, #FEF3C7)',
                                color: 'var(--color-text-primary)',
                                padding: '1rem 1.25rem',
                                borderRadius: 'var(--radius-md)',
                                marginBottom: '1rem',
                                border: '1px solid var(--color-warning, #F59E0B)',
                            }}
                        >
                            <div className="flex justify-between items-center" style={{ gap: '1rem', flexWrap: 'wrap' }}>
                                <div>
                                    <p style={{ margin: 0, fontWeight: 600 }}>Local draft found</p>
                                    <p style={{ margin: '0.25rem 0 0', fontSize: '0.875rem', color: 'var(--color-text-secondary)' }}>
                                        Restore your unsaved changes from {format(new Date(pendingRecovery.savedAt), 'MMM d, yyyy h:mm a')} or discard them.
                                    </p>
                                </div>
                                <div className="flex gap-2">
                                    <Button variant="secondary" size="sm" type="button" onClick={() => applyRecoveredDraft(pendingRecovery)}>
                                        Restore draft
                                    </Button>
                                    <Button variant="ghost" size="sm" type="button" onClick={clearAutosave}>
                                        Discard
                                    </Button>
                                </div>
                            </div>
                        </div>
                    )}

                    {isEditing && !pendingRecovery && (
                        <Card style={{ marginBottom: '1.25rem', background: 'linear-gradient(180deg, #fffdf7 0%, #ffffff 100%)', border: '1px solid rgba(219,169,40,0.2)' }}>
                            <div style={{ padding: '0.85rem 1.25rem' }}>
                                <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginBottom: '0.65rem' }}>
                                    {sectionCompletions.map(s => (
                                        <span key={s.id} style={{
                                            fontSize: '0.7rem', fontWeight: 700, padding: '0.2rem 0.5rem',
                                            borderRadius: '1rem', display: 'flex', alignItems: 'center', gap: '0.25rem',
                                            background: s.done ? '#dcfce7' : 'var(--color-bg-secondary)',
                                            color: s.done ? '#15803d' : 'var(--color-text-muted)',
                                            border: `1px solid ${s.done ? '#bbf7d0' : 'var(--color-border)'}`,
                                        }}>
                                            {s.icon} {s.title} {s.done ? '✓' : ''}
                                        </span>
                                    ))}
                                    <span style={{
                                        fontSize: '0.7rem', fontWeight: 700, padding: '0.2rem 0.5rem', borderRadius: '1rem',
                                        display: 'flex', alignItems: 'center', gap: '0.25rem',
                                        background: (blockers.trim() || notes.trim()) ? '#dcfce7' : 'var(--color-bg-secondary)',
                                        color: (blockers.trim() || notes.trim()) ? '#15803d' : 'var(--color-text-muted)',
                                        border: `1px solid ${(blockers.trim() || notes.trim()) ? '#bbf7d0' : 'var(--color-border)'}`,
                                    }}>
                                        📝 Notes {(blockers.trim() || notes.trim()) ? '✓' : ''}
                                    </span>
                                    <span style={{
                                        fontSize: '0.7rem', fontWeight: 700, padding: '0.2rem 0.5rem', borderRadius: '1rem',
                                        display: 'flex', alignItems: 'center', gap: '0.25rem',
                                        background: moodRating !== null ? '#dcfce7' : 'var(--color-bg-secondary)',
                                        color: moodRating !== null ? '#15803d' : 'var(--color-text-muted)',
                                        border: `1px solid ${moodRating !== null ? '#bbf7d0' : 'var(--color-border)'}`,
                                    }}>
                                        😊 Mood {moodRating !== null ? '✓' : ''}
                                    </span>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                                    <div style={{ flex: 1, height: '0.4rem', borderRadius: '999px', background: 'var(--color-bg-secondary)', overflow: 'hidden' }}>
                                        <div style={{ width: `${progressPercent}%`, height: '100%', background: 'var(--gradient-gold)', borderRadius: '999px', transition: 'width 0.4s ease' }} />
                                    </div>
                                    <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>{progressPercent}%</span>
                                    <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>
                                        {lastAutosavedAt ? `Autosaved ${format(new Date(lastAutosavedAt), 'h:mm a')}` : 'Autosave pending'}
                                    </span>
                                    {lastAutosavedAt && (
                                        <button type="button" onClick={clearAutosave} style={{ border: 'none', background: 'none', color: 'var(--color-text-muted)', fontSize: '0.72rem', cursor: 'pointer', padding: 0, whiteSpace: 'nowrap' }}>
                                            · Clear
                                        </button>
                                    )}
                                </div>
                            </div>
                        </Card>
                    )}

                    {isEditing && !submissionId && lastWeekGoals && lastWeekGoals.goals.length > 0 && !goalsApplied && (
                        <div style={{
                            background: 'linear-gradient(135deg, #FEF3C7, #FDE68A)',
                            border: '1px solid var(--color-primary-gold)',
                            padding: '1rem 1.25rem',
                            borderRadius: 'var(--radius-md)',
                            marginBottom: '1.5rem',
                        }}>
                            <div className="flex justify-between items-center">
                                <div>
                                    <p style={{ margin: 0, fontWeight: 600, fontSize: '0.9rem', color: 'var(--color-text-primary)' }}>
                                        🎯 You had {lastWeekGoals.goals.length} planned goal{lastWeekGoals.goals.length > 1 ? 's' : ''} from {lastWeekGoals.from_week}
                                    </p>
                                    <p style={{ margin: '0.25rem 0 0', fontSize: '0.8rem', color: 'var(--color-text-secondary)' }}>
                                        {lastWeekGoals.goals.map(g => g.description).join(' • ')}
                                    </p>
                                </div>
                                <div className="flex gap-2">
                                    <Button variant="primary" size="sm" onClick={() => {
                                        const carried = lastWeekGoals.goals.map(g => ({
                                            id: Math.random().toString(36).slice(2, 11),
                                            description: g.description,
                                            hours: 0,
                                            drive_link: g.drive_link || '',
                                            tags: g.tags || [],
                                        }));
                                        setPastWork(prev => {
                                            const hasContent = prev.some(e => e.description.trim());
                                            return hasContent ? [...prev, ...carried] : carried;
                                        });
                                        setGoalsApplied(true);
                                    }}>
                                        Add to Past Work
                                    </Button>
                                    <Button variant="ghost" size="sm" onClick={() => setGoalsApplied(true)} style={{ color: 'var(--color-text-muted)' }}>
                                        Dismiss
                                    </Button>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* ── Assigned Work Item Suggestions ───────────── */}
                    {isEditing && !quickMode && selectedProjectId && (() => {
                        const usedIds = new Set(
                            [...pastWork, ...presentWork, ...futureWork]
                                .map(e => e.work_item_id)
                                .filter(Boolean) as string[]
                        );
                        const statusColors: Record<string, { dot: string }> = {
                            pending: { dot: '#94a3b8' },
                            active:  { dot: '#059669' },
                            blocked: { dot: '#ea580c' },
                        };
                        return (
                            <div style={{
                                marginBottom: '1.5rem',
                                padding: '1rem 1.25rem',
                                background: '#f8fafc',
                                border: '1px solid #e2e8f0',
                                borderRadius: 'var(--radius-md)',
                            }}>
                                <p style={{ margin: '0 0 0.75rem 0', fontSize: '0.8rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                                    📋 Board items — click to add to Past Work
                                </p>
                                {assignedWorkItems.length === 0 ? (
                                    <p style={{ margin: 0, fontSize: '0.82rem', color: '#94a3b8' }}>
                                        No open board items in this project yet.
                                    </p>
                                ) : (
                                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                                        {assignedWorkItems.map(item => {
                                            const alreadyAdded = usedIds.has(item.id);
                                            const dot = (statusColors[item.status] ?? statusColors.pending).dot;
                                            return (
                                                <button
                                                    key={item.id}
                                                    type="button"
                                                    disabled={alreadyAdded}
                                                    onClick={() => {
                                                        const newEntry: FormEntry = {
                                                            id: Math.random().toString(36).slice(2, 11),
                                                            description: item.title,
                                                            hours: 0,
                                                            drive_link: '',
                                                            tags: [],
                                                            work_item_id: item.id,
                                                            work_item_status_update: 'finished',
                                                        };
                                                        setPastWork(prev => {
                                                            const hasContent = prev.some(e => e.description.trim());
                                                            return hasContent ? [...prev, newEntry] : [newEntry];
                                                        });
                                                    }}
                                                    style={{
                                                        display: 'inline-flex',
                                                        alignItems: 'center',
                                                        gap: '0.4rem',
                                                        padding: '0.35rem 0.75rem',
                                                        borderRadius: '999px',
                                                        border: `1px solid ${alreadyAdded ? '#e2e8f0' : '#cbd5e1'}`,
                                                        background: alreadyAdded ? '#f8fafc' : 'white',
                                                        color: alreadyAdded ? '#94a3b8' : '#1e293b',
                                                        fontSize: '0.8rem',
                                                        fontWeight: 600,
                                                        cursor: alreadyAdded ? 'default' : 'pointer',
                                                        opacity: alreadyAdded ? 0.55 : 1,
                                                        transition: 'all 0.15s',
                                                    }}
                                                >
                                                    <span style={{ width: 7, height: 7, borderRadius: '50%', background: dot, flexShrink: 0 }} />
                                                    {item.title}
                                                    {alreadyAdded && <span style={{ fontSize: '0.7rem', color: '#94a3b8' }}>✓</span>}
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    })()}

                    {/* ── Quick Check-in Toggle ──────────────────── */}
                    {isEditing && !submissionId && (
                        <div style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: '0.75rem 1rem',
                            background: quickMode ? 'linear-gradient(135deg, #FEF3C7, #FDE68A)' : 'var(--color-bg-secondary)',
                            borderRadius: 'var(--radius-md)',
                            border: quickMode ? '1px solid var(--color-primary-gold)' : '1px solid var(--color-border)',
                            marginBottom: '1.5rem',
                            transition: 'all 0.2s ease',
                        }}>
                            <div className="flex items-center gap-2">
                                <Zap size={18} style={{ color: quickMode ? 'var(--color-primary-gold)' : 'var(--color-text-muted)' }} />
                                <div>
                                    <p style={{ margin: 0, fontWeight: 600, fontSize: '0.85rem' }}>Quick Check-in</p>
                                    <p style={{ margin: 0, fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>
                                        Just log total hours &amp; a summary — skip the detailed breakdown
                                    </p>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setQuickMode(!quickMode)}
                                style={{
                                    width: 44,
                                    height: 24,
                                    borderRadius: 12,
                                    border: 'none',
                                    background: quickMode ? 'var(--color-primary-gold)' : 'var(--color-border)',
                                    position: 'relative',
                                    cursor: 'pointer',
                                    transition: 'background 0.2s ease',
                                    flexShrink: 0,
                                }}
                            >
                                <span style={{
                                    position: 'absolute',
                                    top: 2,
                                    left: quickMode ? 22 : 2,
                                    width: 20,
                                    height: 20,
                                    borderRadius: '50%',
                                    background: 'white',
                                    boxShadow: '0 1px 3px rgba(0,0,0,0.2)',
                                    transition: 'left 0.2s ease',
                                }} />
                            </button>
                        </div>
                    )}

                    {/* ── Quick Check-in Form ─────────────────────── */}
                    {isEditing && quickMode && (
                        <Card style={{ marginBottom: '1.5rem' }}>
                            <CardHeader>
                                <CardTitle style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                                    <Zap size={18} style={{ color: 'var(--color-primary-gold)' }} /> Quick Summary
                                </CardTitle>
                            </CardHeader>
                            <div style={{ padding: '0 1rem 1rem' }}>
                                <div className="flex gap-3" style={{ marginBottom: '0.75rem' }}>
                                    <div style={{ flex: 1 }}>
                                        <Textarea
                                            label="What did you work on this week?"
                                            placeholder="Brief summary of your volunteer work..."
                                            value={quickSummary}
                                            onChange={(e) => setQuickSummary(e.target.value)}
                                        />
                                    </div>
                                </div>
                                <div className="flex items-center gap-3">
                                    <Clock size={18} style={{ color: 'var(--color-text-muted)' }} />
                                    <div style={{ width: 140 }}>
                                        <input
                                            type="number"
                                            min="0"
                                            max={MAX_WEEKLY_HOURS}
                                            step="0.5"
                                            placeholder="Total hours"
                                            value={quickHours || ''}
                                            onChange={(e) => setQuickHours(parseHoursInput(e.target.value))}
                                            className="form-input"
                                            style={{ padding: '0.5rem', fontSize: '1rem', fontWeight: 600 }}
                                        />
                                    </div>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>hours this week</span>
                                </div>
                            </div>
                        </Card>
                    )}

                    {/* ── Dynamic Form Sections (Admin Controllable Architecture) ──── */}
                    {!quickMode && settings && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem', marginBottom: '1.5rem' }}>
                            {settings.form_sections.map((section: FormSection) => {
                                let stateProps: FormEntry[] = [];
                                let setProps: EntrySetter = () => undefined;

                                if (section.id === 'past') {
                                    stateProps = pastWork;
                                    setProps = setPastWork;
                                } else if (section.id === 'present') {
                                    stateProps = presentWork;
                                    setProps = setPresentWork;
                                } else if (section.id === 'future') {
                                    stateProps = futureWork;
                                    setProps = setFutureWork;
                                } else {
                                    stateProps = customResponses[section.id] || [createEntry()];
                                    setProps = (valOrUpdater) => setCustomResponses(prev => ({
                                        ...prev,
                                        [section.id]: typeof valOrUpdater === 'function' ? valOrUpdater(prev[section.id] || [createEntry()]) : valOrUpdater
                                    }));
                                }

                                const sectionShowsHours = section.id !== 'future' && section.showHours;
                                const sectionHours = sectionShowsHours ? sumEntryHours(stateProps) : null;

                                return (
                                    <Card key={section.id} style={{ border: '1px solid var(--color-border)', boxShadow: 'var(--shadow-md)', borderRadius: 'var(--radius-lg)', overflow: 'hidden' }}>
                                        <div style={{ background: 'var(--color-bg-secondary)', padding: '1rem 1.5rem', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                                            <span style={{ fontSize: '1.25rem' }}>{section.icon}</span>
                                            <div style={{ flex: 1 }}>
                                                <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: 'var(--color-text-primary)' }}>{section.title}</h3>
                                                <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--color-text-muted)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{section.subtitle}</p>
                                            </div>
                                            {sectionHours !== null && (
                                                <span style={{
                                                    fontSize: '0.85rem',
                                                    fontWeight: 700,
                                                    color: sectionHours > 0 ? 'var(--color-primary-gold, #b45309)' : 'var(--color-text-muted)',
                                                    background: sectionHours > 0 ? 'var(--color-primary-gold-light, #fef3c7)' : 'var(--color-border)',
                                                    border: `1px solid ${sectionHours > 0 ? '#fde68a' : 'var(--color-border)'}`,
                                                    borderRadius: '1rem',
                                                    padding: '0.2rem 0.65rem',
                                                    display: 'flex',
                                                    alignItems: 'center',
                                                    gap: '0.3rem',
                                                    whiteSpace: 'nowrap',
                                                }}>
                                                    <Clock size={13} />
                                                    {sectionHours > 0 ? `${sectionHours}h` : 'No hours yet'}
                                                </span>
                                            )}
                                        </div>
                                        <div style={{ padding: '1.5rem' }}>
                                            {isEditing ? (
                                                <WorkEntryList entries={stateProps} setEntries={setProps} showHours={section.id !== 'future' && section.showHours} onChange={handleEntryChange} categories={categories} />
                                            ) : (
                                                <ReadOnlyEntries entries={stateProps} showHours={section.id !== 'future' && section.showHours} />
                                            )}
                                        </div>
                                    </Card>
                                );
                            })}

                            <Card style={{ border: '1px solid var(--color-border)', boxShadow: 'var(--shadow-md)', borderRadius: 'var(--radius-lg)', overflow: 'hidden' }}>
                                <div style={{ background: 'var(--color-bg-secondary)', padding: '1rem 1.5rem', borderBottom: '1px solid var(--color-border)', display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                                    <span style={{ fontSize: '1.25rem' }}>📝</span>
                                    <div>
                                        <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: 'var(--color-text-primary)' }}>Additional Information</h3>
                                        <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--color-text-muted)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em' }}>Blockers & Variables</p>
                                    </div>
                                </div>
                                <div style={{ padding: '1.5rem' }}>
                                    {isEditing ? (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                                            <div>
                                                <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 600, marginBottom: '0.5rem', color: 'var(--color-text-secondary)' }}>Blockers (if any)</label>
                                                <Textarea placeholder="Are there any obstacles preventing your progress?" value={blockers} onChange={(e) => setBlockers(e.target.value)} />
                                            </div>
                                            <div>
                                                <label style={{ display: 'block', fontSize: '0.875rem', fontWeight: 600, marginBottom: '0.5rem', color: 'var(--color-text-secondary)' }}>Notes</label>
                                                <Textarea placeholder="Any other notes, thoughts, or ideas?" value={notes} onChange={(e) => setNotes(e.target.value)} />
                                            </div>
                                        </div>
                                    ) : (
                                        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
                                            {blockers && (
                                                <div style={{ background: 'var(--color-error-bg)', padding: '1rem', borderRadius: 'var(--radius-md)', borderLeft: '4px solid var(--color-error)' }}>
                                                    <p style={{ margin: '0 0 0.5rem 0', fontSize: '0.8rem', fontWeight: 700, color: 'var(--color-error)', textTransform: 'uppercase' }}>Blockers</p>
                                                    <p style={{ margin: 0, color: 'var(--color-text-primary)' }}>{blockers}</p>
                                                </div>
                                            )}
                                            {notes && (
                                                <div style={{ background: 'var(--color-info-bg)', padding: '1rem', borderRadius: 'var(--radius-md)', borderLeft: '4px solid var(--color-info)' }}>
                                                    <p style={{ margin: '0 0 0.5rem 0', fontSize: '0.8rem', fontWeight: 700, color: '#1d4ed8', textTransform: 'uppercase' }}>Notes</p>
                                                    <p style={{ margin: 0, color: 'var(--color-text-primary)' }}>{notes}</p>
                                                </div>
                                            )}
                                            {!blockers && !notes && (
                                                <div style={{ textAlign: 'center', padding: '2rem 0', color: 'var(--color-text-muted)' }}>
                                                    No additional notes provided.
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            </Card>
                        </div>
                    )}

                    {/* ── Files Section ─────────────────────────── */}
                    <Card style={{ marginBottom: '1.5rem' }}>
                        <CardHeader>
                            <CardTitle>📁 Files & Attachments</CardTitle>
                        </CardHeader>
                        <div style={{ padding: '0 1rem 1rem' }}>
                            {/* Upload form — only in edit mode */}
                            {isEditing && (
                                <>
                                    <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)', marginBottom: '1rem' }}>
                                        Upload supporting documents for this week. Safe document, spreadsheet, image, and PDF files work best.
                                    </p>
                                    <FileUpload
                                        weekId={submission?.week_id || weekInfo?.week_id}
                                        projectId={selectedProjectId || undefined}
                                        submissionId={submission?.id}
                                        sourceType="submission"
                                        disabled={!selectedProjectId}
                                        disabledMessage="Select a project above before attaching files."
                                        onBeforeUpload={selectedProjectId && !submission?.id ? handleAutoSaveForUpload : undefined}
                                    />
                                </>
                            )}
                        </div>
                    </Card>

                    {/* ── Mood Rating ─────────────────────────── */}
                    <Card style={{ marginBottom: '1.5rem' }}>
                        <CardHeader><CardTitle>😊 How was your week?</CardTitle></CardHeader>
                        <div style={{ padding: '0 1rem 1rem' }}>
                            {isEditing ? (
                                <div>
                                    <p style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', marginBottom: '0.75rem' }}>
                                        Rate your overall experience this week
                                    </p>
                                    <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center' }}>
                                        {[
                                            { value: 1, emoji: '😞', label: 'Tough' },
                                            { value: 2, emoji: '😐', label: 'Meh' },
                                            { value: 3, emoji: '🙂', label: 'Okay' },
                                            { value: 4, emoji: '😊', label: 'Good' },
                                            { value: 5, emoji: '🤩', label: 'Great' },
                                        ].map(({ value, emoji, label }) => (
                                            <button
                                                key={value}
                                                type="button"
                                                onClick={() => setMoodRating(moodRating === value ? null : value)}
                                                style={{
                                                    display: 'flex',
                                                    flexDirection: 'column',
                                                    alignItems: 'center',
                                                    gap: '0.25rem',
                                                    padding: '0.75rem 1rem',
                                                    borderRadius: 'var(--radius-md)',
                                                    border: moodRating === value ? '2px solid var(--color-primary-gold)' : '1px solid var(--color-border)',
                                                    background: moodRating === value ? 'var(--color-primary-gold-light, #F5E6B8)' : 'transparent',
                                                    cursor: 'pointer',
                                                    transition: 'all 0.15s ease',
                                                    minWidth: '60px',
                                                }}
                                            >
                                                <span style={{ fontSize: '1.5rem' }}>{emoji}</span>
                                                <span style={{ fontSize: '0.65rem', color: 'var(--color-text-muted)' }}>{label}</span>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            ) : (
                                <div style={{ textAlign: 'center', padding: '0.5rem 0' }}>
                                    {moodRating ? (
                                        <span style={{ fontSize: '2rem' }}>
                                            {['😞', '😐', '🙂', '😊', '🤩'][moodRating - 1]}
                                        </span>
                                    ) : (
                                        <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>No mood recorded.</p>
                                    )}
                                </div>
                            )}
                        </div>
                    </Card>

                    {/* ── Comments ─────────────────────────────── */}
                    {submission && (
                        <Card style={{ marginBottom: '1.5rem' }}>
                            <CardHeader><CardTitle>💬 Discussion</CardTitle></CardHeader>
                            <div style={{ padding: '0 1rem 1rem' }}>
                                <CommentSection submissionId={submission.id} />
                            </div>
                        </Card>
                    )}

                    {/* ── Action Buttons ─────────────────────────── */}
                    {isEditing && (
                        <div style={{ position: 'sticky', bottom: '1rem', zIndex: 20, padding: '1rem 1.5rem', background: 'white', borderRadius: 'var(--radius-lg)', boxShadow: '0 -2px 12px rgba(0,0,0,0.07), var(--shadow-md)', border: '1px solid var(--color-border)' }}>
                            <div className="flex justify-between items-center" style={{ gap: '1rem', flexWrap: 'wrap' }}>
                                <div>
                                    <p style={{ margin: 0, fontWeight: 700, fontSize: '0.95rem' }}>Ready when you are</p>
                                    <p style={{ margin: '0.25rem 0 0', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
                                        {actionHelperText}
                                    </p>
                                </div>
                                {submissionId && submission && submission.status !== 'reviewed' && (
                                    <Button
                                        variant="ghost"
                                        onClick={handleDeleteSubmission}
                                        disabled={isSubmitting || isDeleting}
                                        isLoading={isDeleting}
                                        style={{ color: '#ef4444', marginRight: 'auto' }}
                                    >
                                        <Trash2 size={16} /> Delete
                                    </Button>
                                )}
                                <Button variant="ghost" onClick={() => submissionId ? setIsEditing(false) : navigate('/dashboard')} disabled={isSubmitting || isDeleting}>
                                    Cancel
                                </Button>
                            </div>
                            <div className="flex gap-3" style={{ justifyContent: 'flex-end', marginTop: '1rem', flexWrap: 'wrap' }}>
                                <Button variant="secondary" onClick={handleSaveDraft} disabled={isSubmitting || !canPersistSubmission || Boolean(hoursValidationMessage)} isLoading={isSubmitting}>
                                    <Save size={18} /> Save Draft
                                </Button>
                                <Button variant="primary" onClick={handleSubmit} disabled={isSubmitting || !canPersistSubmission || Boolean(hoursValidationMessage)} isLoading={isSubmitting}>
                                    <Send size={18} /> Submit for Review
                                </Button>
                            </div>
                        </div>
                    )}
                </div>
            </main>
            <Footer />
        </div>
    );
}

// ── Read-Only Entries ───────────────────────────────────────────────────

function formatSelectableWeekLabel(week: SelectableSubmissionWeek) {
    const dateRange = `${format(parseISO(week.week_start), 'MMM d')} - ${format(parseISO(week.week_end), 'MMM d')}`;
    const statusSuffix = week.has_submission && week.submission_status
        ? ` • ${week.submission_status}`
        : week.is_current
            ? ' • Current week'
            : ' • Missed week';

    return `${week.week_id} (${dateRange})${statusSuffix}`;
}

function describeSelectableWeek(week: SelectableSubmissionWeek) {
    const dateRange = `${format(parseISO(week.week_start), 'MMM d')} - ${format(parseISO(week.week_end), 'MMM d, yyyy')}`;

    if (week.has_submission && week.submission_status) {
        return `${week.week_id} covers ${dateRange}. A ${week.submission_status} submission already exists for this week.`;
    }

    if (week.is_current) {
        return `${week.week_id} covers ${dateRange}. Start here for your current weekly update.`;
    }

    return `${week.week_id} covers ${dateRange}. Use it to backfill a missed weekly update.`;
}

function hasFilledEntries(entries: FormEntry[]) {
    return entries.some((entry) => {
        return Boolean(
            entry.description.trim() ||
            entry.hours > 0 ||
            entry.drive_link.trim() ||
            entry.tags.length > 0
        );
    });
}

function hasSnapshotContent(snapshot: SubmissionAutosaveSnapshot) {
    if (snapshot.quickMode && (snapshot.quickSummary.trim() || snapshot.quickHours > 0)) {
        return true;
    }

    return [
        hasFilledEntries(snapshot.pastWork),
        hasFilledEntries(snapshot.presentWork),
        hasFilledEntries(snapshot.futureWork),
        Object.values(snapshot.customResponses).some(hasFilledEntries),
        Boolean(snapshot.blockers.trim()),
        Boolean(snapshot.notes.trim()),
        snapshot.moodRating !== null,
    ].some(Boolean);
}

function ReadOnlyEntries({ entries, showHours }: { entries: FormEntry[]; showHours: boolean }) {
    const filledEntries = entries.filter(e => e.description.trim());

    if (filledEntries.length === 0) {
        return (
            <div style={{ padding: '1rem', textAlign: 'center' }}>
                <p style={{ fontSize: '0.875rem', color: 'var(--color-text-muted)' }}>No entries.</p>
            </div>
        );
    }

    return (
        <div style={{ padding: '0 1rem 1rem' }}>
            {filledEntries.map((entry) => (
                <div
                    key={entry.id}
                    style={{
                        padding: '0.75rem 1rem',
                        background: 'var(--color-bg-secondary)',
                        borderRadius: 'var(--radius-md)',
                        marginBottom: '0.5rem',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: '1rem',
                    }}
                >
                    <div style={{ flex: 1 }}>
                        <p style={{ margin: 0, fontSize: '0.9rem' }}>{entry.description}</p>
                        {entry.tags && entry.tags.length > 0 && (
                            <div style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap', marginTop: '0.35rem' }}>
                                {entry.tags.map((tag) => (
                                    <span key={tag} style={{
                                        fontSize: '0.65rem',
                                        padding: '0.1rem 0.45rem',
                                        borderRadius: '1rem',
                                        background: 'var(--color-primary-gold-light, #F5E6B8)',
                                        color: 'var(--color-text-secondary)',
                                        fontWeight: 500,
                                    }}>{tag}</span>
                                ))}
                            </div>
                        )}
                        {entry.drive_link && (
                            <a
                                href={entry.drive_link}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(event) => {
                                    event.preventDefault();
                                    void openPortalAwareLink(entry.drive_link);
                                }}
                                style={{ fontSize: '0.75rem', color: 'var(--color-primary-gold)', display: 'flex', alignItems: 'center', gap: '0.25rem', marginTop: '0.25rem' }}
                            >
                                <LinkIcon size={12} /> Drive Link <ExternalLink size={10} />
                            </a>
                        )}
                    </div>
                    {showHours && (
                        <span style={{
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            color: entry.hours > 0 ? 'var(--color-primary-gold, #b45309)' : 'var(--color-text-muted)',
                            background: entry.hours > 0 ? 'var(--color-primary-gold-light, #fef3c7)' : 'var(--color-bg-secondary)',
                            border: `1px solid ${entry.hours > 0 ? '#fde68a' : 'var(--color-border)'}`,
                            borderRadius: '1rem',
                            padding: '0.15rem 0.5rem',
                            whiteSpace: 'nowrap',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '0.25rem',
                            flexShrink: 0,
                        }}>
                            <Clock size={13} /> {entry.hours > 0 ? `${entry.hours}h` : '0h'}
                        </span>
                    )}
                </div>
            ))}
        </div>
    );
}

// ── Editable Work Entry List ────────────────────────────────────────────

function WorkEntryList({
    entries,
    setEntries,
    showHours,
    onChange,
    categories = [],
}: {
    entries: FormEntry[];
    setEntries: React.Dispatch<React.SetStateAction<FormEntry[]>>;
    showHours: boolean;
    onChange: (id: string, field: keyof FormEntry, value: string | number, setter: React.Dispatch<React.SetStateAction<FormEntry[]>>) => void;
    categories?: string[];
}) {
    const toggleTag = (entryId: string, tag: string) => {
        setEntries(prev => prev.map(e => {
            if (e.id !== entryId) return e;
            const has = e.tags.includes(tag);
            return { ...e, tags: has ? e.tags.filter(t => t !== tag) : [...e.tags, tag] };
        }));
    };

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
            {showHours && (
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', paddingBottom: '0.25rem' }}>
                    <div style={{ flex: '1 1 250px' }}>
                        <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Description</span>
                    </div>
                    <div style={{ width: '100px', flexShrink: 0 }}>
                        <span style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--color-primary-gold, #b45309)', textTransform: 'uppercase', letterSpacing: '0.06em', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                            <Clock size={11} /> Hours
                        </span>
                    </div>
                    {entries.length > 1 && <div style={{ width: '34px', flexShrink: 0 }} />}
                </div>
            )}
            {entries.map((entry, index) => (
                <div key={entry.id} style={{ paddingBottom: index < entries.length - 1 ? '1.25rem' : '0', borderBottom: index < entries.length - 1 ? '1px solid var(--color-border)' : 'none' }}>
                    <div className="flex items-start" style={{ gap: '0.75rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
                        <div style={{ flex: '1 1 250px' }}>
                            <Input
                                placeholder="Describe what you worked on..."
                                value={entry.description}
                                onChange={(e) => onChange(entry.id, 'description', e.target.value, setEntries)}
                            />
                        </div>
                        {showHours && (
                            <div style={{ width: '100px', flexShrink: 0 }}>
                                <div style={{ position: 'relative' }}>
                                    <Clock size={16} style={{ position: 'absolute', left: '0.65rem', top: '50%', transform: 'translateY(-50%)', color: entry.hours > 0 ? 'var(--color-primary-gold, #b45309)' : 'var(--color-text-muted)' }} />
                                    <input
                                        type="number"
                                        min="0"
                                        max={MAX_WEEKLY_HOURS}
                                        step="0.5"
                                        placeholder="0"
                                        value={entry.hours || ''}
                                        onChange={(e) => onChange(entry.id, 'hours', parseHoursInput(e.target.value), setEntries)}
                                        className="form-input"
                                        style={{
                                            padding: '0.5rem 0.5rem 0.5rem 2.25rem',
                                            fontWeight: 700,
                                            width: '100%',
                                            borderColor: entry.hours > 0 ? 'var(--color-primary-gold, #b45309)' : undefined,
                                            background: entry.hours > 0 ? 'var(--color-primary-gold-light, #fef3c7)' : undefined,
                                        }}
                                    />
                                </div>
                            </div>
                        )}
                        {entries.length > 1 && (
                            <Button variant="ghost" onClick={() => setEntries(prev => prev.filter(e => e.id !== entry.id))} style={{ padding: '0.5rem', color: 'var(--color-error)' }}>
                                <Trash2 size={18} />
                            </Button>
                        )}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
                        <LinkIcon size={16} style={{ color: 'var(--color-text-muted)' }} />
                        <input
                            type="url"
                            placeholder="Link to Drive file, Docs, or external resource (optional)"
                            value={entry.drive_link}
                            onChange={(e) => onChange(entry.id, 'drive_link', e.target.value, setEntries)}
                            className="form-input"
                            style={{ padding: '0.4rem 0.5rem', fontSize: '0.85rem', flex: 1 }}
                        />
                    </div>
                    {/* Linked work item indicator + status update */}
                    {entry.work_item_id && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
                            <span style={{ fontSize: '0.75rem', color: '#0ea5e9', fontWeight: 600, display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                                📌 Linked to board item
                            </span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                                <span style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>Mark as:</span>
                                <select
                                    value={entry.work_item_status_update || ''}
                                    onChange={e => setEntries(prev => prev.map(en =>
                                        en.id === entry.id
                                            ? { ...en, work_item_status_update: e.target.value as FormEntry['work_item_status_update'] }
                                            : en
                                    ))}
                                    style={{ fontSize: '0.75rem', padding: '0.2rem 0.4rem', borderRadius: '0.375rem', border: '1px solid var(--color-border)', background: 'white', color: 'var(--color-text-primary)', cursor: 'pointer' }}
                                >
                                    <option value="">— no change —</option>
                                    <option value="active">Active (still in progress)</option>
                                    <option value="blocked">Blocked</option>
                                    <option value="finished">Finished ✓</option>
                                </select>
                            </div>
                        </div>
                    )}

                    {/* Category Tags */}
                    {categories.length > 0 && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                            {categories.map((cat) => {
                                const isSelected = entry.tags.includes(cat);
                                return (
                                    <button
                                        key={cat}
                                        type="button"
                                        onClick={() => toggleTag(entry.id, cat)}
                                        style={{
                                            fontSize: '0.72rem',
                                            padding: '0.2rem 0.6rem',
                                            borderRadius: '999px',
                                            border: isSelected ? '1px solid var(--color-primary-gold)' : '1px solid var(--color-border)',
                                            background: isSelected ? 'var(--color-primary-gold-light, #FDF4D9)' : 'white',
                                            color: isSelected ? 'var(--color-text-primary)' : 'var(--color-text-secondary)',
                                            fontWeight: isSelected ? 600 : 500,
                                            cursor: 'pointer',
                                            transition: 'all 0.15s ease',
                                        }}
                                    >
                                        <Tag size={10} style={{ display: 'inline', marginRight: '0.2rem' }} />
                                        {cat}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                </div>
            ))}
            <div style={{ display: 'flex', justifyContent: 'center', marginTop: '0.5rem' }}>
                <Button variant="outline" onClick={() => setEntries(prev => [...prev, createEntry()])} style={{ borderRadius: '999px', padding: '0.4rem 1.2rem', fontSize: '0.8rem' }}>
                    <Plus size={16} style={{ marginRight: '0.4rem' }} /> Add Another Entry
                </Button>
            </div>
        </div>
    );
}

// ── Helpers ──────────────────────────────────────────────────────────────
