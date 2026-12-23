/**
 * API Client for Guardians Portal
 */

import { API_URL } from './config';

// Types
export interface User {
    id: string;
    email: string;
    name: string;
    picture?: string;
    role: 'volunteer' | 'team_lead' | 'admin';
    team?: string;
    is_active: boolean;
    invited_only?: boolean;
    total_hours: number;
    total_submissions: number;
    submission_streak: number;
    created_at: string;
    last_login: string | null;
    profile_complete: boolean;
    file_access_expires?: string;
    admin_access: AdminAccessSummary;
}

export type AdminAccessScope =
    | 'view_users'
    | 'edit_users'
    | 'manage_user_status'
    | 'manage_user_roles'
    | 'manage_users'
    | 'review_submissions'
    | 'send_reminders'
    | 'manage_invites'
    | 'manage_projects'
    | 'manage_crm'
    | 'review_drawdowns'
    | 'manage_trust_accounts'
    | 'approve_own_drawdown'
    | 'manage_settings'
    | 'view_audit_logs'
    | 'view_admin_access'
    | 'manage_admin_access';

export interface AdminAccessSummary {
    can_access_portal: boolean;
    is_delegated: boolean;
    scopes: AdminAccessScope[];
    grant_id?: string;
    granted_by_email?: string;
    expires_at?: string;
}

export interface AdminAccessGrant {
    id: string;
    user_id: string;
    user_email: string;
    user_name: string;
    granted_by_user_id: string;
    granted_by_email: string;
    granted_by_name: string;
    scopes: AdminAccessScope[];
    note?: string;
    expires_at?: string;
    is_active: boolean;
    created_at: string;
    updated_at: string;
    revoked_at?: string;
    revoked_by_user_id?: string;
    revoked_by_email?: string;
}

export interface AdminAccessGrantCreate {
    user_id: string;
    scopes: AdminAccessScope[];
    note?: string | null;
    expires_at?: string | null;
}

export interface AuditLogEntry {
    id: string;
    event_type: 'request' | 'security' | 'admin_access';
    actor_user_id?: string;
    actor_email?: string;
    actor_name?: string;
    actor_role?: string;
    is_admin: boolean;
    is_delegated: boolean;
    delegated_grant_id?: string;
    delegated_by_user_id?: string;
    delegated_by_email?: string;
    action: string;
    resource_type: string;
    resource_id?: string;
    summary: string;
    method?: string;
    path?: string;
    status_code?: number;
    success: boolean;
    request_id?: string;
    ip_address?: string;
    user_agent?: string;
    metadata: Record<string, unknown>;
    created_at: string;
}

export interface WorkEntry {
    description: string;
    hours: number;
    drive_link?: string;
    tags?: string[];
    work_item_id?: string;
    work_item_status_update?: 'pending' | 'active' | 'blocked' | 'finished';
}

export interface Submission {
    id: string;
    user_id: string;
    user_email: string;
    user_name: string;
    project_id: string;
    project_name?: string;
    visibility?: string;
    week_id: string;
    week_start: string;
    week_end: string;
    past_work: WorkEntry[];
    present_work: WorkEntry[];
    future_work: WorkEntry[];
    reported_hours: number;
    credited_hours: number;
    total_hours: number;
    blockers?: string;
    notes?: string;
    mood_rating?: number;
    custom_responses?: Record<string, WorkEntry[]>;
    is_late?: boolean;
    status: 'draft' | 'submitted' | 'reviewed';
    reviewed_by?: string;
    reviewed_at?: string;
    admin_notes?: string;
    created_at: string;
    updated_at: string;
    submitted_at?: string;
}

export interface SubmissionSummary {
    id: string;
    user_id: string;
    user_name: string;
    project_id: string;
    project_name?: string;
    week_id: string;
    reported_hours: number;
    credited_hours: number;
    total_hours: number;
    status: 'draft' | 'submitted' | 'reviewed';
    submitted_at?: string;
    has_blockers: boolean;
    is_late?: boolean;
}

export interface Comment {
    id: string;
    submission_id: string;
    user_id: string;
    user_name: string;
    is_admin: boolean;
    content: string;
    parent_id?: string;
    is_edited: boolean;
    created_at: string;
    updated_at: string;
    replies: Comment[];
}

export interface WeekInfo {
    week_id: string;
    week_start: string;
    week_end: string;
    submission_window_start: string;
    submission_deadline: string;
    is_submission_window_open: boolean;
    allow_late_submissions: boolean;
    has_submission: boolean;
    submission_status?: string;
    submission_id?: string;
}

export type NotificationType =
    | 'submission_reviewed'
    | 'admin_comment'
    | 'join_request_reviewed'
    | 'join_request_received'
    | 'project_activity'
    | 'member_added'
    | 'member_removed'
    | 'work_item_assigned'
    | 'work_item_status_changed'
    | 'role_changed'
    | 'account_status_changed'
    | 'drawdown_request_received'
    | 'drawdown_request_reviewed'
    | 'contribution_declared'
    | 'contribution_reviewed'
    | 'rate_change_requested'
    | 'rate_change_reviewed'
    | 'second_opinion_responded'
    | 'time_entry_reviewed'
    | 'time_entry_added'
    | 'backfill_access_granted';

export interface AppNotification {
    id: string;
    type: NotificationType;
    title: string;
    body: string;
    link?: string;
    read: boolean;
    created_at: string;
}

export interface NotificationPreferences {
    notif_submission_reviewed: boolean;
    notif_admin_comment: boolean;
    notif_join_request_reviewed: boolean;
    notif_join_request_received: boolean;
    notif_project_activity: boolean;
    notif_drawdown_request_received: boolean;
    notif_drawdown_request_reviewed: boolean;
    notif_contribution_declared: boolean;
    notif_contribution_reviewed: boolean;
    notif_rate_change_requested: boolean;
    notif_rate_change_reviewed: boolean;
    notif_second_opinion_responded: boolean;
}

export type DrawdownStatus = 'pending' | 'approved' | 'declined' | 'cancelled';
export type FundingCategory = 'salary' | 'purchase';

export interface DrawdownRequest {
    id: string;
    user_id: string;
    user_email: string;
    user_name: string;
    spiritual_alignment: string;
    funding_category: FundingCategory;
    salary_amount_cents?: number | null;
    salary_amount?: number | null;
    purchase_details?: string | null;
    purchase_amount_cents?: number | null;
    purchase_amount?: number | null;
    /** What approval takes out of the trust, whichever category. 0 for legacy purchases. */
    amount_cents?: number;
    routing_number_last4: string;
    account_number_last4: string;
    status: DrawdownStatus;
    requested_at: string;
    reviewed_at?: string | null;
    reviewed_by_id?: string | null;
    reviewed_by_name?: string | null;
    review_note?: string | null;
    /** True when the reviewer was also the requester. */
    self_approved?: boolean;
    second_opinions?: SecondOpinion[];
}

export type SecondOpinionVerdict = 'support' | 'concerns';
export type SecondOpinionState = 'awaiting' | 'responded' | 'expired' | 'revoked';

/** Advice from someone the requester or a reviewer chose — it never decides the request. */
export interface SecondOpinion {
    id: string;
    reviewer_name: string;
    reviewer_email: string;
    message?: string | null;
    invited_by_name?: string | null;
    invited_at: string;
    expires_at: string;
    state: SecondOpinionState;
    verdict?: SecondOpinionVerdict | null;
    verdict_label?: string | null;
    comment?: string | null;
    responded_at?: string | null;
}

export interface SecondOpinionInviteResult {
    opinion: SecondOpinion;
    email_sent: boolean;
    /** Only returned when email is not configured, so the inviter can pass it on. */
    review_url?: string | null;
}

/** What the person holding an invitation link sees. No bank details, no balance. */
export interface SecondOpinionPublicView {
    reviewer_name: string;
    invited_by_name?: string | null;
    message?: string | null;
    requester_name: string;
    funding_category: FundingCategory;
    amount_cents: number;
    purchase_details?: string | null;
    spiritual_alignment: string;
    requested_at: string;
    request_status: DrawdownStatus;
    expires_at: string;
    state: SecondOpinionState;
    verdict?: SecondOpinionVerdict | null;
    comment?: string | null;
    responded_at?: string | null;
}

export type RateChangeStatus = 'pending' | 'approved' | 'declined' | 'cancelled';

export interface RateChangeRequest {
    id: string;
    user_id: string;
    user_email: string;
    user_name: string;
    /** Monthly, weekly and daily before and after, so the change reads in the team's terms. */
    current: TrustRates;
    requested: TrustRates;
    requested_monthly_rate_cents?: number | null;
    requested_weekly_hours?: number | null;
    reason: string;
    status: RateChangeStatus;
    requested_at: string;
    reviewed_at?: string | null;
    reviewed_by_name?: string | null;
    review_note?: string | null;
}

export interface RateChangeRequestCreate {
    requested_monthly_rate?: number;
    requested_weekly_hours?: number;
    reason: string;
}

export interface BalanceHistoryPoint {
    month: string;
    balance_cents: number;
    returns_cents: number;
}

/** Computed from investment-return entries only. Percentages are null until any exist. */
export interface TrustPerformance {
    inception?: string | null;
    total_returns_cents: number;
    total_returns: number;
    months_with_returns: number;
    return_since_inception_percent?: number | null;
    average_monthly_return_percent?: number | null;
    annualised_return_percent?: number | null;
    history: BalanceHistoryPoint[];
}

export interface MonthlyReturnResult {
    period: string;
    return_percent: number;
    applied_count: number;
    total_cents: number;
    total: number;
    skipped: { user_name: string; reason: string }[];
}

export interface DrawdownRequestCreate {
    spiritual_alignment: string;
    funding_category: FundingCategory;
    salary_amount?: number;
    purchase_details?: string;
    purchase_amount?: number;
    routing_number: string;
    account_number: string;
}

/** Decrypted bank details — only ever returned by the audited reveal endpoint. */
export interface DrawdownBankDetails {
    id: string;
    routing_number: string;
    account_number: string;
}

export interface ProjectionPoint {
    year: number;
    no_change_cents: number;
    with_drawdown_cents: number;
    with_additions_cents: number;
}

/** Arithmetic under an assumed rate, never a forecast. */
export interface TrustProjection {
    has_assumption: boolean;
    assumed_annual_return_percent: number;
    /** "actual": the trust's own average monthly return; "assumed": the admin's figure. */
    rate_source?: 'actual' | 'assumed' | 'none';
    average_monthly_return_percent?: number | null;
    years: number;
    starting_cents: number;
    pending_drawdown_cents: number;
    annual_addition_cents: number;
    points: ProjectionPoint[];
}

export type PayrollPeriodType = 'regular' | 'special';
export type PayrollPeriodStatus = 'open' | 'closed';

/**
 * One payroll run. `request_by` is derived server-side as the Friday before the
 * due date, so it can never drift out of step with it.
 */
export interface PayrollPeriod {
    id: string;
    period_type: PayrollPeriodType;
    due_date: string;
    check_date: string;
    pay_period_start: string;
    pay_period_end: string;
    request_by: string;
    status: PayrollPeriodStatus;
    note?: string | null;
    is_upcoming: boolean;
    days_until_request_by?: number | null;
}

export interface NextPayrollDeadline {
    period: PayrollPeriod | null;
    has_upcoming: boolean;
}

export interface PayrollScheduleGenerate {
    start_year: number;
    start_month: number;
    months?: number;
    due_day?: number;
    check_offset_days?: number;
}

/** `reversed`: confirmed, then undone because its ledger entry was voided. */
export type ContributionStatus = 'pending' | 'confirmed' | 'declined' | 'cancelled' | 'reversed';

/**
 * Money a trust holder says they have paid in. Declaring it changes nothing —
 * an administrator confirms once the deposit lands, and only then is the trust
 * portion credited.
 */
export interface Contribution {
    id: string;
    user_id: string;
    user_email: string;
    user_name: string;
    total_cents: number;
    general_fund_cents: number;
    trust_cents: number;
    total_amount: number;
    general_fund_amount: number;
    trust_amount: number;
    source?: string | null;
    reference?: string | null;
    note?: string | null;
    contributed_on?: string | null;
    status: ContributionStatus;
    declared_at: string;
    reviewed_at?: string | null;
    reviewed_by_name?: string | null;
    review_note?: string | null;
    reversed_at?: string | null;
    reversed_by_name?: string | null;
}

export interface ContributionCreate {
    total_amount: number;
    general_fund_amount?: number;
    source?: string;
    reference?: string;
    note?: string;
}

/** Maxwell's rule: suggest $100 to the General Fund on anything over $1,000. */
export function suggestedGeneralFund(totalAmount: number): number {
    return totalAmount > 1000 ? 100 : 0;
}

export type TrustTransactionType = 'opening_balance' | 'addition' | 'drawdown' | 'adjustment' | 'investment_return';

/** Entry types whose amount may be negative. */
export const SIGNED_TRANSACTION_TYPES: ReadonlySet<TrustTransactionType> = new Set(['adjustment', 'investment_return']);

export interface TrustTransaction {
    id: string;
    type: TrustTransactionType;
    amount_cents: number;
    amount: number;
    description?: string | null;
    source?: string | null;
    drawdown_request_id?: string | null;
    /** "YYYY-MM" for a monthly return applied across every trust. */
    return_period?: string | null;
    occurred_at: string;
    created_by_name?: string | null;
    /** Set when the entry was voided; it stays visible but stops counting. */
    voided_at?: string | null;
    voided_by_name?: string | null;
    void_reason?: string | null;
}

/** The figures Maxwell asked for, in his terms. `remaining` is the minimum bar. */
export interface TrustBalanceSummary {
    starting_cents: number;
    total_additions_cents: number;
    total_drawdowns_cents: number;
    total_adjustments_cents: number;
    total_returns_cents?: number;
    lifetime_inflow_cents: number;
    remaining_cents: number;
    pending_drawdown_cents: number;
    balance_if_pending_approved_cents: number;
    starting: number;
    total_additions: number;
    total_drawdowns: number;
    total_adjustments: number;
    total_returns?: number;
    lifetime_inflow: number;
    remaining: number;
    pending_drawdown: number;
    balance_if_pending_approved: number;
}

/** The same support figure expressed three ways, derived from the monthly rate. */
export interface TrustRates {
    monthly_cents?: number | null;
    weekly_cents?: number | null;
    daily_cents?: number | null;
    monthly?: number | null;
    weekly?: number | null;
    daily?: number | null;
    expected_weekly_hours?: number | null;
}

export interface TrustAccount {
    id: string;
    user_id: string;
    user_email: string;
    user_name: string;
    is_active: boolean;
    note?: string | null;
    created_at: string;
    created_by_name?: string | null;
    rates?: TrustRates;
    summary: TrustBalanceSummary;
}

export interface TrustAccountDetail extends TrustAccount {
    transactions: TrustTransaction[];
}

export interface TrustAccountCreate {
    user_id: string;
    opening_balance: number;
    note?: string;
    monthly_rate?: number;
    expected_weekly_hours?: number;
}

export interface TrustAccountUpdate {
    monthly_rate?: number | null;
    expected_weekly_hours?: number | null;
    note?: string | null;
}

export interface TrustTransactionCreate {
    type: 'addition' | 'adjustment' | 'investment_return';
    amount: number;
    description?: string;
    source?: string;
}

export interface OrgTrustSummary {
    account_count: number;
    total_returns_cents?: number;
    total_returns?: number;
    general_fund_cents: number;
    general_fund: number;
    total_received_cents: number;
    total_deployed_cents: number;
    total_remaining_cents: number;
    pending_drawdown_cents: number;
    total_received: number;
    total_deployed: number;
    total_remaining: number;
    pending_drawdown: number;
}

export interface SelectableSubmissionWeek {
    week_id: string;
    week_start: string;
    week_end: string;
    is_current: boolean;
    has_submission: boolean;
    submission_id?: string;
    submission_status?: 'draft' | 'submitted' | 'reviewed';
}

export interface AuthResponse {
    access_token: string;
    token_type: string;
    user: User;
}

export interface HoursTrendPoint {
    week_id: string;
    total_hours: number;
    submitted: boolean;
}

export interface AttendanceCell {
    week_id: string;
    status: 'none' | 'draft' | 'submitted' | 'reviewed';
    total_hours: number;
    is_current: boolean;
}

export interface AttendanceData {
    grid: AttendanceCell[];
    total_weeks: number;
    submitted_weeks: number;
    attendance_rate: number;
}

export interface ReminderResult {
    success: boolean;
    total_volunteers: number;
    already_submitted: number;
    reminders_sent: number;
    errors: { email: string; error: string }[];
    message: string;
}

export interface UploadedFile {
    file_id: string;
    filename: string;
    mime_type: string;
    drive_link: string;
    uploaded_at: string;
    storage_type?: string;
    project_file_id?: string;
    project_id?: string;
    project_name?: string;
    submission_id?: string;
    work_item_id?: string;
    source_type?: 'submission' | 'project' | 'work_item';
    uploaded_by_name?: string;
    week_id?: string;
    size_bytes?: number;
}

export interface PresignedUploadResponse extends UploadedFile {
    upload_url: string;
    method: string;
    headers?: Record<string, string>;
}

export interface FileUploadContext {
    week_id?: string;
    project_id?: string;
    submission_id?: string;
    work_item_id?: string;
    source_type?: 'submission' | 'project' | 'work_item';
}

export interface FileInfo {
    id: string;
    name: string;
    mime_type?: string;
    web_link?: string;
    size?: string;
    created_time?: string;
}

export interface FormSection {
    id: string;
    title: string;
    subtitle?: string;
    icon?: string;
    type: string;
    showHours: boolean;
    required: boolean;
    fields?: Array<Record<string, unknown>>;
}

export interface WeeklyUpdateSettings {
    window_mode: 'always_open' | 'scheduled';
    submissions_open_day: 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';
    submissions_open_hour: number;
    submissions_open_minute: number;
    deadline_day: 'monday' | 'tuesday' | 'wednesday' | 'thursday' | 'friday' | 'saturday' | 'sunday';
    deadline_hour: number;
    deadline_minute: number;
    allow_late_submissions: boolean;
    timezone: string;
}

export interface AdminSettings {
    settings_id: string;
    /** Assumed annual return for growth projections. 0 means "not set". */
    assumed_annual_return_percent?: number;
    tags: string[];
    active_projects: string[];
    form_sections: FormSection[];
    weekly_updates: WeeklyUpdateSettings;
}

const DEFAULT_WEEKLY_UPDATE_SETTINGS: WeeklyUpdateSettings = {
    window_mode: 'always_open',
    submissions_open_day: 'friday',
    submissions_open_hour: 0,
    submissions_open_minute: 0,
    deadline_day: 'sunday',
    deadline_hour: 23,
    deadline_minute: 59,
    allow_late_submissions: true,
    timezone: 'America/New_York',
};

interface CacheEntry {
    expiresAt: number;
    value: unknown;
}

const SHORT_LIVED_CACHE_TTL_MS = 5_000;
const DEFAULT_GET_CACHE_TTL_MS = 15_000;
const LONG_LIVED_CACHE_TTL_MS = 5 * 60_000;

function normalizeWeekInfo(data: WeekInfo): WeekInfo {
    return {
        ...data,
        submission_window_start: data.submission_window_start ?? data.week_start,
        submission_deadline: data.submission_deadline ?? data.week_end,
        is_submission_window_open: data.is_submission_window_open ?? true,
        allow_late_submissions: data.allow_late_submissions ?? true,
    };
}

function normalizeAdminSettings(data: AdminSettings): AdminSettings {
    return {
        ...data,
        tags: data.tags ?? [],
        active_projects: data.active_projects ?? [],
        form_sections: data.form_sections ?? [],
        weekly_updates: {
            ...DEFAULT_WEEKLY_UPDATE_SETTINGS,
            ...(data.weekly_updates ?? {}),
        },
    };
}

export interface ProjectUserSummary {
    id: string;
    email: string;
    name: string;
    picture?: string;
    role: 'volunteer' | 'team_lead' | 'admin';
    team?: string;
    invited_only?: boolean;
}

export interface Project {
    id: string;
    name: string;
    description: string;
    status: 'active' | 'completed' | 'on_hold' | 'planned';
    tags?: string[];
    banner_image?: string;
    lead?: ProjectUserSummary;
    members: ProjectUserSummary[];
    created_at: string;
    updated_at: string;
}

export interface ProjectCreate {
    name: string;
    description: string;
    status?: 'active' | 'completed' | 'on_hold' | 'planned';
    tags?: string[];
    banner_image?: string;
    lead_id?: string;
    member_ids?: string[];
}

export interface ChecklistItem {
    id: string;
    text: string;
    checked: boolean;
    created_at: string;
}

export interface ActivityEntry {
    user_id: string;
    user_name: string;
    action: string;
    created_at: string;
}

export interface ProjectWorkItem {
    id: string;
    project_id: string;
    title: string;
    description?: string;
    item_type: string;
    status: 'pending' | 'active' | 'blocked' | 'finished';
    priority: 'low' | 'medium' | 'high' | 'urgent';
    assignee_id?: string;
    assignee_name?: string;
    assignee_ids?: string[];
    assignee_names?: string[];
    checklist: ChecklistItem[];
    activity_log: ActivityEntry[];
    watcher_ids: string[];
    blocked_by_ids: string[];
    created_by_id: string;
    created_by_name: string;
    updated_by_id: string;
    updated_by_name: string;
    due_date?: string;
    created_at: string;
    updated_at: string;
}

export interface ProjectWorkItemCreate {
    title: string;
    description?: string | null;
    item_type: string;
    status?: 'pending' | 'active' | 'blocked' | 'finished';
    priority?: 'low' | 'medium' | 'high' | 'urgent';
    assignee_id?: string | null;
    assignee_ids?: string[] | null;
    due_date?: string | null;
    checklist?: ChecklistItem[] | null;
    blocked_by_ids?: string[] | null;
}

export interface ProjectJoinRequest {
    id: string;
    project_id: string;
    user_id: string;
    user_email: string;
    user_name: string;
    request_type: 'access' | 'lead' | 'delete';
    message?: string;
    status: 'pending' | 'approved' | 'declined';
    requested_at: string;
    reviewed_at?: string;
    reviewed_by_id?: string;
    reviewed_by_name?: string;
}

export interface ProjectJoinRequestCreate {
    request_type?: 'access' | 'lead' | 'delete';
    message?: string | null;
}

export interface AllowedEmail {
    id?: string;
    email: string;
    role: 'volunteer' | 'team_lead' | 'admin';
    invited_by?: string;
    created_at: string;
    portal_status?: 'pending_login' | 'access_record';
    has_logged_in?: boolean;
    user_name?: string;
    user_last_login?: string | null;
}

export interface InviteCreate {
    email: string;
    role: 'volunteer' | 'team_lead' | 'admin';
}

export interface CRMStatus {
    configured: boolean;
    provider: 'espocrm';
    message: string;
}

export interface CRMContact {
    id: string;
    name: string;
    role: string;
    organization: string;
    email: string;
    phone: string;
    stage: string;
    owner: string;
    last_touch: string;
    next_step: string;
    tags: string[];
    score: number;
}

export interface CRMOrganization {
    id: string;
    name: string;
    type: string;
    email: string;
    phone: string;
    owner: string;
    last_touch: string;
}

export interface CRMTask {
    id: string;
    title: string;
    status: string;
    due: string;
    owner: string;
    related_name: string;
    done: boolean;
}

export interface CRMPipelineItem {
    label: string;
    count: number;
    color: string;
}

export interface CRMDashboard {
    status: CRMStatus;
    contacts: CRMContact[];
    organizations: CRMOrganization[];
    tasks: CRMTask[];
    pipeline: CRMPipelineItem[];
    totals: {
        relationships?: number;
        follow_ups?: number;
        partners?: number;
    };
}

export interface CRMContactCreate {
    first_name: string;
    last_name: string;
    email?: string;
    phone?: string;
    role?: string;
}

export interface CRMContactUpdate {
    first_name?: string;
    last_name?: string;
    email?: string;
    phone?: string;
    role?: string;
}

export interface CRMNote {
    id: string;
    type: string;
    text: string;
    created_by: string;
    created_at: string;
}

export interface CRMContactDetail {
    contact: CRMContact;
    activity: CRMNote[];
}

export interface CRMTaskCreate {
    title: string;
    due?: string;
    contact_id?: string;
}

export interface CRMOrganizationCreate {
    name: string;
    type?: string;
    email?: string;
    phone?: string;
}


export class ApiClient {
    private token: string | null = null;
    private readonly onUnauthorized: (path: string) => void;
    private readonly responseCache = new Map<string, CacheEntry>();
    private readonly inFlightRequests = new Map<string, Promise<unknown>>();
    private cacheRevision = 0;

    constructor(onUnauthorized: (path: string) => void = (path) => window.location.assign(path)) {
        this.onUnauthorized = onUnauthorized;
    }

    setToken(token: string) {
        if (this.token !== token) {
            this.resetCaches();
        }
        this.token = token;
        localStorage.setItem('auth_token', token);
    }

    getToken(): string | null {
        if (this.token) return this.token;
        this.token = localStorage.getItem('auth_token');
        return this.token;
    }

    clearToken() {
        this.token = null;
        localStorage.removeItem('auth_token');
        this.resetCaches();
    }

    private redirectToLogin() {
        // Public pages (an invited reviewer's link) must not be bounced to sign-in
        // just because a stale session in this browser was rejected.
        if (typeof window !== 'undefined' && PUBLIC_PATH_PREFIXES.some((p) => window.location.pathname.startsWith(p))) return;
        this.onUnauthorized('/login');
    }

    private resetCaches() {
        this.responseCache.clear();
        this.inFlightRequests.clear();
        this.cacheRevision += 1;
    }

    private getCacheKey(endpoint: string, method = 'GET') {
        return `${method.toUpperCase()} ${endpoint}`;
    }

    private invalidateCacheByPrefix(...prefixes: string[]) {
        if (prefixes.length === 0) {
            return;
        }

        const cachePrefixes = prefixes.map((prefix) => this.getCacheKey(prefix));

        for (const key of Array.from(this.responseCache.keys())) {
            if (cachePrefixes.some((prefix) => key.startsWith(prefix))) {
                this.responseCache.delete(key);
            }
        }

        for (const key of Array.from(this.inFlightRequests.keys())) {
            if (cachePrefixes.some((prefix) => key.startsWith(prefix))) {
                this.inFlightRequests.delete(key);
            }
        }

        this.cacheRevision += 1;
    }

    private async request<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
        const token = this.getToken();

        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
            ...(options.headers as Record<string, string>),
        };

        if (token) {
            headers['Authorization'] = `Bearer ${token}`;
        }

        const response = await fetch(`${API_URL}${endpoint}`, {
            ...options,
            headers,
        });

        if (!response.ok) {
            if (response.status === 401) {
                this.clearToken();
                this.redirectToLogin();
            }
            const error = await response.json().catch(() => ({ detail: 'Request failed' }));
            throw new Error(error.detail || 'Request failed');
        }

        if (response.status === 204) {
            return {} as T;
        }

        return response.json();
    }

    private async cachedGet<T>(endpoint: string, cacheTtlMs = DEFAULT_GET_CACHE_TTL_MS): Promise<T> {
        const cacheKey = this.getCacheKey(endpoint);
        const now = Date.now();
        const cached = this.responseCache.get(cacheKey);

        if (cached && cached.expiresAt > now) {
            return cached.value as T;
        }

        const inFlight = this.inFlightRequests.get(cacheKey);
        if (inFlight) {
            return inFlight as Promise<T>;
        }

        const revisionAtStart = this.cacheRevision;
        const requestPromise = this.request<T>(endpoint)
            .then((data) => {
                if (cacheTtlMs > 0 && revisionAtStart === this.cacheRevision) {
                    this.responseCache.set(cacheKey, {
                        value: data,
                        expiresAt: Date.now() + cacheTtlMs,
                    });
                }
                return data;
            })
            .finally(() => {
                this.inFlightRequests.delete(cacheKey);
            });

        this.inFlightRequests.set(cacheKey, requestPromise);
        return requestPromise;
    }

    // Auth
    async loginWithGoogle(accessToken: string): Promise<AuthResponse> {
        const response = await this.request<AuthResponse>('/auth/google', {
            method: 'POST',
            body: JSON.stringify({ access_token: accessToken }),
        });
        this.setToken(response.access_token);
        return response;
    }

    logout() {
        this.clearToken();
    }

    // Users
    async getCurrentUser(): Promise<User> {
        return this.cachedGet<User>('/users/me', DEFAULT_GET_CACHE_TTL_MS);
    }

    async setName(fullName: string): Promise<User> {
        const response = await this.request<User>('/users/me/set-name', {
            method: 'POST',
            body: JSON.stringify({ full_name: fullName }),
        });
        this.invalidateCacheByPrefix('/users');
        return response;
    }

    /**
     * Every user, following pagination to the end.
     *
     * `getAllUsers` hits an endpoint that caps `limit` at 100 and defaults to 50,
     * so a plain call silently truncates once the portal passes 50 people — which
     * is exactly why newly added members stopped appearing in the trust picker.
     */
    async getAllUsersComplete(params?: Record<string, string | number | boolean | undefined>): Promise<User[]> {
        const pageSize = 100;
        const all: User[] = [];
        for (let skip = 0; ; skip += pageSize) {
            const page = await this.getAllUsers({ ...params, skip, limit: pageSize });
            all.push(...page);
            if (page.length < pageSize) break;
            if (all.length > 5000) break; // safety valve against an endless loop
        }
        return all;
    }

    async getAllUsers(params?: Record<string, string | number | boolean | undefined>): Promise<User[]> {
        const queryParams = new URLSearchParams();
        if (params) {
            Object.entries(params).forEach(([key, value]) => {
                if (value !== undefined) queryParams.append(key, String(value));
            });
        }
        return this.cachedGet<User[]>(`/users?${queryParams}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async getUserStats() {
        return this.cachedGet<{
            total_users: number;
            active_users: number;
            inactive_users: number;
            volunteers: number;
            team_leads: number;
            admins: number;
        }>('/users/stats/overview', DEFAULT_GET_CACHE_TTL_MS);
    }

    async updateUser(userId: string, data: {
        name?: string;
        team?: string;
        role?: 'volunteer' | 'team_lead' | 'admin';
        is_active?: boolean;
    }): Promise<User> {
        const response = await this.request<User>(`/users/${userId}`, {
            method: 'PATCH',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/users', '/projects');
        return response;
    }

    // Invites
    async getInvites(): Promise<AllowedEmail[]> {
        return this.cachedGet<AllowedEmail[]>('/invites', DEFAULT_GET_CACHE_TTL_MS);
    }

    async inviteUser(data: InviteCreate): Promise<AllowedEmail> {
        const response = await this.request<AllowedEmail>('/invites', {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/invites', '/users');
        return response;
    }

    async revokeInvite(email: string): Promise<void> {
        const response = await this.request<void>(`/invites/${email}`, {
            method: 'DELETE',
        });
        this.invalidateCacheByPrefix('/invites', '/users');
        return response;
    }

    async resendInvite(email: string): Promise<void> {
        const response = await this.request<void>(`/invites/${email}/resend`, {
            method: 'POST',
        });
        this.invalidateCacheByPrefix('/invites');
        return response;
    }

    // Submissions
    async getCurrentWeekInfo(weekId?: string, projectId?: string): Promise<WeekInfo> {
        const queryParams = new URLSearchParams();
        if (weekId) queryParams.append('week_id', weekId);
        if (projectId) queryParams.append('project_id', projectId);
        const data = await this.cachedGet<WeekInfo>(`/submissions/current-week${queryParams.toString() ? `?${queryParams.toString()}` : ''}`, DEFAULT_GET_CACHE_TTL_MS);
        return normalizeWeekInfo(data);
    }

    async getSelectableSubmissionWeeks(includeWeekId?: string, projectId?: string): Promise<SelectableSubmissionWeek[]> {
        const queryParams = new URLSearchParams();
        if (includeWeekId) queryParams.append('include_week_id', includeWeekId);
        if (projectId) queryParams.append('project_id', projectId);
        const response = await this.cachedGet<{
            current_week_id: string;
            max_backfill_weeks: number;
            weeks: SelectableSubmissionWeek[];
        }>(`/submissions/selectable-weeks${queryParams.toString() ? `?${queryParams.toString()}` : ''}`, DEFAULT_GET_CACHE_TTL_MS);
        return response.weeks;
    }

    async getWorkCategories(): Promise<string[]> {
        const res = await this.cachedGet<{ categories: string[] }>('/submissions/categories', LONG_LIVED_CACHE_TTL_MS);
        return res.categories;
    }

    async getLastWeekGoals(weekId?: string, projectId?: string): Promise<{ goals: WorkEntry[]; from_week: string }> {
        const queryParams = new URLSearchParams();
        if (weekId) queryParams.append('week_id', weekId);
        if (projectId) queryParams.append('project_id', projectId);
        return this.cachedGet<{ goals: WorkEntry[]; from_week: string }>(`/submissions/last-week-goals${queryParams.toString() ? `?${queryParams.toString()}` : ''}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async getHoursTrend(weeks = 8): Promise<HoursTrendPoint[]> {
        const res = await this.cachedGet<{ trend: HoursTrendPoint[] }>(`/submissions/hours-trend?weeks=${weeks}`, DEFAULT_GET_CACHE_TTL_MS);
        return res.trend;
    }

    async getAttendance(weeks = 12): Promise<AttendanceData> {
        return this.cachedGet<AttendanceData>(`/submissions/attendance?weeks=${weeks}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async getMySubmissions(): Promise<SubmissionSummary[]> {
        return this.cachedGet<SubmissionSummary[]>('/submissions/my', DEFAULT_GET_CACHE_TTL_MS);
    }

    async getSubmission(submissionId: string): Promise<Submission> {
        return this.cachedGet<Submission>(`/submissions/${submissionId}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async getProjectSubmissions(projectId: string): Promise<SubmissionSummary[]> {
        return this.cachedGet<SubmissionSummary[]>(`/projects/${projectId}/submissions`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async getProjectSubmission(projectId: string, submissionId: string): Promise<Submission> {
        return this.cachedGet<Submission>(`/projects/${projectId}/submissions/${submissionId}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async getAllSubmissions(params?: Record<string, string | number | boolean | undefined>): Promise<SubmissionSummary[]> {
        const queryParams = new URLSearchParams();
        if (params) {
            Object.entries(params).forEach(([key, value]) => {
                if (value !== undefined) queryParams.append(key, String(value));
            });
        }
        return this.cachedGet<SubmissionSummary[]>(`/submissions?${queryParams}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async createOrUpdateSubmission(data: {
        project_id: string;
        week_id?: string;
        past_work: WorkEntry[];
        present_work: WorkEntry[];
        future_work: WorkEntry[];
        blockers?: string;
        notes?: string;
        mood_rating?: number;
    }): Promise<Submission> {
        const response = await this.request<Submission>('/submissions', {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/submissions', '/users/me', '/submissions/selectable-weeks', `/projects/${data.project_id}/submissions`);
        return response;
    }

    async submitSubmission(submissionId: string): Promise<Submission> {
        const response = await this.request<Submission>(`/submissions/${submissionId}/submit`, {
            method: 'POST',
        });
        this.invalidateCacheByPrefix('/submissions', '/users/me', '/submissions/selectable-weeks');
        return response;
    }

    async reviewSubmission(submissionId: string, adminNotes?: string): Promise<Submission> {
        const response = await this.request<Submission>(`/submissions/${submissionId}/review`, {
            method: 'POST',
            body: JSON.stringify({ admin_notes: adminNotes }),
        });
        this.invalidateCacheByPrefix('/submissions');
        return response;
    }

    async deleteSubmission(submissionId: string): Promise<void> {
        await this.request<void>(`/submissions/${submissionId}`, { method: 'DELETE' });
        this.invalidateCacheByPrefix('/submissions', '/users/me');
    }

    async getSubmissionStats(weekId?: string) {
        const queryParams = weekId ? `?week_id=${weekId}` : '';
        return this.cachedGet<{
            week_id: string;
            this_week: {
                total_drafts: number;
                total_submitted: number;
                total_hours: number;
                blockers_count: number;
            };
            all_time: { total_submissions: number };
        }>(`/submissions/stats/overview${queryParams}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    // Comments
    async getComments(submissionId: string): Promise<Comment[]> {
        return this.cachedGet<Comment[]>(`/comments/submission/${submissionId}`, SHORT_LIVED_CACHE_TTL_MS);
    }

    async createComment(submissionId: string, content: string, parentId?: string): Promise<Comment> {
        const response = await this.request<Comment>(`/comments/submission/${submissionId}`, {
            method: 'POST',
            body: JSON.stringify({ content, parent_id: parentId }),
        });
        this.invalidateCacheByPrefix(`/comments/submission/${submissionId}`);
        return response;
    }

    // Files / Google Drive
    async getDriveStatus(): Promise<{ configured: boolean; message: string; storage_type: 'shared_drive' | 's3' | 'local'; folder_name?: string }> {
        return this.cachedGet<{ configured: boolean; message: string; storage_type: 'shared_drive' | 's3' | 'local'; folder_name?: string }>('/files/drive-status', LONG_LIVED_CACHE_TTL_MS);
    }

    async uploadFile(file: File, context?: FileUploadContext): Promise<UploadedFile> {
        const token = this.getToken();
        const status = await this.getDriveStatus();

        if (status.storage_type === 's3') {
            const uploadPlanResponse = await fetch(`${API_URL}/files/upload-url`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    filename: file.name,
                    content_type: file.type || 'application/octet-stream',
                    size: file.size,
                    week_id: context?.week_id,
                    project_id: context?.project_id,
                    submission_id: context?.submission_id,
                    work_item_id: context?.work_item_id,
                    source_type: context?.source_type,
                }),
            });

            if (!uploadPlanResponse.ok) {
                const error = await uploadPlanResponse.json().catch(() => ({ detail: 'Upload failed' }));
                throw new Error(error.detail || 'Upload failed');
            }

            const uploadPlan = await uploadPlanResponse.json() as PresignedUploadResponse;
            const uploadResponse = await fetch(uploadPlan.upload_url, {
                method: uploadPlan.method || 'PUT',
                headers: uploadPlan.headers ?? { 'Content-Type': file.type || 'application/octet-stream' },
                body: file,
            });

            if (!uploadResponse.ok) {
                throw new Error('Direct upload to S3 failed');
            }

            const finalized = await this.request<UploadedFile>('/files/upload-complete', {
                method: 'POST',
                body: JSON.stringify({
                    file_id: uploadPlan.file_id,
                    filename: uploadPlan.filename,
                    mime_type: uploadPlan.mime_type,
                    uploaded_at: uploadPlan.uploaded_at,
                    storage_type: uploadPlan.storage_type,
                    size: file.size,
                    week_id: context?.week_id,
                    project_id: context?.project_id,
                    submission_id: context?.submission_id,
                    work_item_id: context?.work_item_id,
                    source_type: context?.source_type,
                }),
            });

            this.invalidateCacheByPrefix('/files');
            if (context?.project_id) {
                this.invalidateCacheByPrefix(`/projects/${context.project_id}/files`);
            }
            if (context?.submission_id) {
                this.invalidateCacheByPrefix(`/submissions/${context.submission_id}/files`);
            }
            return finalized;
        }

        const formData = new FormData();
        formData.append('file', file);
        if (context?.week_id) formData.append('week_id', context.week_id);
        if (context?.project_id) formData.append('project_id', context.project_id);
        if (context?.submission_id) formData.append('submission_id', context.submission_id);
        if (context?.work_item_id) formData.append('work_item_id', context.work_item_id);
        if (context?.source_type) formData.append('source_type', context.source_type);

        const response = await fetch(`${API_URL}/files/upload`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
            },
            body: formData,
        });

        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: 'Upload failed' }));
            throw new Error(error.detail || 'Upload failed');
        }

        const result = await response.json();
        this.invalidateCacheByPrefix('/files');
        if (context?.project_id) {
            this.invalidateCacheByPrefix(`/projects/${context.project_id}/files`);
        }
        if (context?.submission_id) {
            this.invalidateCacheByPrefix(`/submissions/${context.submission_id}/files`);
        }
        return result;
    }

    async uploadMultipleFiles(files: File[], context?: FileUploadContext): Promise<UploadedFile[]> {
        const uploads: UploadedFile[] = [];
        for (const file of files) {
            uploads.push(await this.uploadFile(file, context));
        }
        return uploads;
    }

    async getFolderLink(weekId?: string): Promise<{ folder_link: string | null; week_id?: string }> {
        const queryParams = weekId ? `?week_id=${weekId}` : '';
        return this.cachedGet<{ folder_link: string | null; week_id?: string }>(`/files/folder-link${queryParams}`, SHORT_LIVED_CACHE_TTL_MS);
    }

    async uploadProjectImage(file: File): Promise<{ url: string; filename: string }> {
        const token = this.getToken();
        const formData = new FormData();
        formData.append('file', file);

        const response = await fetch(`${API_URL}/files/public/upload`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
            },
            body: formData,
        });

        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: 'Upload failed' }));
            throw new Error(error.detail || 'Upload failed');
        }

        return response.json();
    }

    async getFileDownloadLink(fileId: string): Promise<{ url: string }> {
        return this.request<{ url: string }>(`/files/download-link/${encodeURIComponent(fileId)}`);
    }

    // File listing
    async listFiles(params?: { week_id?: string; volunteer_name?: string }): Promise<FileInfo[]> {
        const queryParams = new URLSearchParams();
        if (params?.week_id) queryParams.append('week_id', params.week_id);
        if (params?.volunteer_name) queryParams.append('volunteer_name', params.volunteer_name);
        const qs = queryParams.toString();
        return this.cachedGet<FileInfo[]>(`/files/list${qs ? `?${qs}` : ''}`, SHORT_LIVED_CACHE_TTL_MS);
    }

    async listSubmissionFiles(submissionId: string): Promise<UploadedFile[]> {
        return this.cachedGet<UploadedFile[]>(`/submissions/${submissionId}/files`, SHORT_LIVED_CACHE_TTL_MS);
    }

    async listProjectFiles(projectId: string): Promise<UploadedFile[]> {
        return this.cachedGet<UploadedFile[]>(`/projects/${projectId}/files`, SHORT_LIVED_CACHE_TTL_MS);
    }

    // File download (returns blob URL for browser download)
    async downloadFile(fileId: string): Promise<Blob> {
        const token = this.getToken();
        const response = await fetch(`${API_URL}/files/download/${fileId}`, {
            headers: {
                'Authorization': `Bearer ${token}`,
            },
        });

        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: 'Download failed' }));
            throw new Error(error.detail || 'Download failed');
        }

        return response.blob();
    }

    // File deletion
    async deleteFile(fileId: string): Promise<{ success: boolean; message: string }> {
        const response = await this.request<{ success: boolean; message: string }>(`/files/${fileId}`, {
            method: 'DELETE',
        });
        this.invalidateCacheByPrefix('/files');
        return response;
    }

    // Notifications
    async getEmailStatus(): Promise<{ configured: boolean; message: string }> {
        return this.cachedGet<{ configured: boolean; message: string }>('/notifications/email-status', LONG_LIVED_CACHE_TTL_MS);
    }

    async sendReminders(weekId?: string): Promise<ReminderResult> {
        const qs = weekId ? `?week_id=${weekId}` : '';
        const response = await this.request<ReminderResult>(`/notifications/send-reminders${qs}`, {
            method: 'POST',
        });
        this.invalidateCacheByPrefix('/notifications', '/submissions');
        return response;
    }

    // Projects
    async getProjects(status?: string): Promise<Project[]> {
        const qs = status ? `?status=${status}` : '';
        return this.cachedGet<Project[]>(`/projects${qs}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async getProject(projectId: string): Promise<Project> {
        return this.cachedGet<Project>(`/projects/${projectId}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async createProject(data: ProjectCreate): Promise<Project> {
        const response = await this.request<Project>('/projects', {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    async updateProject(projectId: string, data: Partial<ProjectCreate>): Promise<Project> {
        const response = await this.request<Project>(`/projects/${projectId}`, {
            method: 'PATCH',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    async addProjectMember(projectId: string, userId: string): Promise<Project> {
        const response = await this.request<Project>(`/projects/${projectId}/members/${userId}`, {
            method: 'POST',
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    async removeProjectMember(projectId: string, userId: string): Promise<Project> {
        const response = await this.request<Project>(`/projects/${projectId}/members/${userId}`, {
            method: 'DELETE',
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    async deleteProject(projectId: string): Promise<void> {
        const response = await this.request<void>(`/projects/${projectId}`, {
            method: 'DELETE',
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    async getProjectWorkItems(projectId: string): Promise<ProjectWorkItem[]> {
        return this.cachedGet<ProjectWorkItem[]>(`/projects/${projectId}/work-items`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async getMyAssignedWorkItems(projectId: string): Promise<ProjectWorkItem[]> {
        return this.cachedGet<ProjectWorkItem[]>(`/projects/${projectId}/work-items/my-assigned`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async createProjectWorkItem(projectId: string, data: ProjectWorkItemCreate): Promise<ProjectWorkItem> {
        const response = await this.request<ProjectWorkItem>(`/projects/${projectId}/work-items`, {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    async updateProjectWorkItem(projectId: string, workItemId: string, data: Partial<ProjectWorkItemCreate>): Promise<ProjectWorkItem> {
        const response = await this.request<ProjectWorkItem>(`/projects/${projectId}/work-items/${workItemId}`, {
            method: 'PATCH',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    async deleteProjectWorkItem(projectId: string, workItemId: string): Promise<void> {
        const response = await this.request<void>(`/projects/${projectId}/work-items/${workItemId}`, {
            method: 'DELETE',
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    async watchWorkItem(projectId: string, workItemId: string): Promise<ProjectWorkItem> {
        const response = await this.request<ProjectWorkItem>(`/projects/${projectId}/work-items/${workItemId}/watch`, {
            method: 'POST',
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    async unwatchWorkItem(projectId: string, workItemId: string): Promise<ProjectWorkItem> {
        const response = await this.request<ProjectWorkItem>(`/projects/${projectId}/work-items/${workItemId}/watch`, {
            method: 'DELETE',
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    async moveWorkItem(projectId: string, workItemId: string, targetProjectId: string): Promise<ProjectWorkItem> {
        const response = await this.request<ProjectWorkItem>(`/projects/${projectId}/work-items/${workItemId}/move`, {
            method: 'POST',
            body: JSON.stringify({ target_project_id: targetProjectId }),
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    async getProjectJoinRequests(projectId: string): Promise<ProjectJoinRequest[]> {
        return this.cachedGet<ProjectJoinRequest[]>(`/projects/${projectId}/join-requests`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async requestProjectAccess(projectId: string, data: ProjectJoinRequestCreate): Promise<ProjectJoinRequest> {
        const response = await this.request<ProjectJoinRequest>(`/projects/${projectId}/join-requests`, {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    async reviewProjectJoinRequest(
        projectId: string,
        joinRequestId: string,
        status: 'approved' | 'declined'
    ): Promise<ProjectJoinRequest> {
        const response = await this.request<ProjectJoinRequest>(`/projects/${projectId}/join-requests/${joinRequestId}`, {
            method: 'PATCH',
            body: JSON.stringify({ status }),
        });
        this.invalidateCacheByPrefix('/projects');
        return response;
    }

    // Trust drawdowns
    async getMyDrawdownRequests(): Promise<DrawdownRequest[]> {
        return this.cachedGet<DrawdownRequest[]>('/drawdowns', DEFAULT_GET_CACHE_TTL_MS);
    }

    async getAllDrawdownRequests(status?: DrawdownStatus): Promise<DrawdownRequest[]> {
        const query = status ? `&status=${status}` : '';
        return this.cachedGet<DrawdownRequest[]>(`/drawdowns?all=true${query}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async getDrawdownRequest(drawdownId: string): Promise<DrawdownRequest> {
        return this.cachedGet<DrawdownRequest>(`/drawdowns/${drawdownId}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async createDrawdownRequest(data: DrawdownRequestCreate): Promise<DrawdownRequest> {
        const response = await this.request<DrawdownRequest>('/drawdowns', {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/drawdowns');
        return response;
    }

    async reviewDrawdownRequest(
        drawdownId: string,
        status: 'approved' | 'declined',
        reviewNote?: string
    ): Promise<DrawdownRequest> {
        const response = await this.request<DrawdownRequest>(`/drawdowns/${drawdownId}`, {
            method: 'PATCH',
            body: JSON.stringify({ status, review_note: reviewNote || null }),
        });
        // Approval posts a deduction to the ledger, so cached balances are now stale.
        this.invalidateCacheByPrefix('/drawdowns', '/trust');
        return response;
    }

    /**
     * Reveal the full routing and account numbers. Reviewer-only, and every call
     * is audit-logged server side — deliberately uncached so each reveal is a
     * distinct, attributable request.
     */
    async getDrawdownBankDetails(drawdownId: string): Promise<DrawdownBankDetails> {
        return this.request<DrawdownBankDetails>(`/drawdowns/${drawdownId}/bank-details`);
    }

    /** Withdraw your own request before anyone has decided it. */
    async cancelDrawdownRequest(drawdownId: string): Promise<DrawdownRequest> {
        const response = await this.request<DrawdownRequest>(`/drawdowns/${drawdownId}/cancel`, {
            method: 'POST',
        });
        this.invalidateCacheByPrefix('/drawdowns', '/trust');
        return response;
    }

    /** Ask someone, inside or outside the organisation, for a second opinion. */
    async inviteSecondOpinion(
        drawdownId: string,
        data: { reviewer_name: string; reviewer_email: string; message?: string }
    ): Promise<SecondOpinionInviteResult> {
        const response = await this.request<SecondOpinionInviteResult>(`/drawdowns/${drawdownId}/second-opinions`, {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/drawdowns');
        return response;
    }

    async revokeSecondOpinion(drawdownId: string, opinionId: string): Promise<void> {
        await this.request<void>(`/drawdowns/${drawdownId}/second-opinions/${opinionId}`, { method: 'DELETE' });
        this.invalidateCacheByPrefix('/drawdowns');
    }

    /**
     * The invited reviewer's view, reached from an emailed link with no account.
     * Sent without credentials and never redirects to sign-in: the token in the
     * path is the only credential, and a stale session must not interfere.
     */
    async getSecondOpinionByToken(token: string): Promise<SecondOpinionPublicView> {
        return this.publicRequest<SecondOpinionPublicView>(`/second-opinions/${encodeURIComponent(token)}`);
    }

    async submitSecondOpinion(
        token: string,
        data: { verdict: SecondOpinionVerdict; comment?: string }
    ): Promise<SecondOpinionPublicView> {
        return this.publicRequest<SecondOpinionPublicView>(`/second-opinions/${encodeURIComponent(token)}`, {
            method: 'POST',
            body: JSON.stringify(data),
        });
    }

    private async publicRequest<T>(endpoint: string, options: RequestInit = {}): Promise<T> {
        const response = await fetch(`${API_URL}${endpoint}`, {
            ...options,
            headers: { 'Content-Type': 'application/json' },
        });
        if (!response.ok) {
            const error = await response.json().catch(() => ({ detail: 'Request failed' }));
            throw new Error(error.detail || 'Request failed');
        }
        return response.json();
    }

    // Rate change requests
    async getMyRateChangeRequests(): Promise<RateChangeRequest[]> {
        return this.cachedGet<RateChangeRequest[]>('/rate-change-requests', DEFAULT_GET_CACHE_TTL_MS);
    }

    async getAllRateChangeRequests(): Promise<RateChangeRequest[]> {
        return this.cachedGet<RateChangeRequest[]>('/rate-change-requests?all=true', DEFAULT_GET_CACHE_TTL_MS);
    }

    async createRateChangeRequest(data: RateChangeRequestCreate): Promise<RateChangeRequest> {
        const response = await this.request<RateChangeRequest>('/rate-change-requests', {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/rate-change-requests');
        return response;
    }

    async reviewRateChangeRequest(
        id: string,
        status: 'approved' | 'declined',
        reviewNote?: string
    ): Promise<RateChangeRequest> {
        const response = await this.request<RateChangeRequest>(`/rate-change-requests/${id}/review`, {
            method: 'POST',
            body: JSON.stringify({ status, review_note: reviewNote || null }),
        });
        // Approval rewrites the trust's rates.
        this.invalidateCacheByPrefix('/rate-change-requests', '/trust');
        return response;
    }

    async cancelRateChangeRequest(id: string): Promise<RateChangeRequest> {
        const response = await this.request<RateChangeRequest>(`/rate-change-requests/${id}/cancel`, {
            method: 'POST',
        });
        this.invalidateCacheByPrefix('/rate-change-requests');
        return response;
    }

    // Investment performance
    async getMyPerformance(): Promise<TrustPerformance> {
        return this.cachedGet<TrustPerformance>('/trust/me/performance', DEFAULT_GET_CACHE_TTL_MS);
    }

    async getPerformanceForUser(userId: string): Promise<TrustPerformance> {
        return this.cachedGet<TrustPerformance>(`/trust/accounts/${userId}/performance`, DEFAULT_GET_CACHE_TTL_MS);
    }

    /** Apply one month's return, as a percentage, to every active trust. Safe to re-run. */
    async applyMonthlyReturn(data: { period: string; return_percent: number; note?: string }): Promise<MonthlyReturnResult> {
        const response = await this.request<MonthlyReturnResult>('/trust/returns', {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/trust');
        return response;
    }

    /** Long-range growth projection for the signed-in user's trust. */
    async getMyProjection(years = 200, annualAddition = 0): Promise<TrustProjection> {
        return this.cachedGet<TrustProjection>(
            `/trust/me/projection?years=${years}&annual_addition=${annualAddition}`,
            DEFAULT_GET_CACHE_TTL_MS
        );
    }

    // Payroll schedule
    async getPayrollPeriods(upcomingOnly = false): Promise<PayrollPeriod[]> {
        const q = upcomingOnly ? '?upcoming=true' : '';
        return this.cachedGet<PayrollPeriod[]>(`/payroll-periods${q}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    /** The one deadline a requester needs — null when nothing is open. */
    async getNextPayrollDeadline(): Promise<NextPayrollDeadline> {
        return this.cachedGet<NextPayrollDeadline>('/payroll-periods/next', DEFAULT_GET_CACHE_TTL_MS);
    }

    async generatePayrollSchedule(spec: PayrollScheduleGenerate): Promise<PayrollPeriod[]> {
        const response = await this.request<PayrollPeriod[]>('/payroll-periods/generate', {
            method: 'POST',
            body: JSON.stringify(spec),
        });
        this.invalidateCacheByPrefix('/payroll-periods');
        return response;
    }

    async deletePayrollPeriod(id: string): Promise<void> {
        await this.request<void>(`/payroll-periods/${id}`, { method: 'DELETE' });
        this.invalidateCacheByPrefix('/payroll-periods');
    }

    // Contributions
    async getMyContributions(): Promise<Contribution[]> {
        return this.cachedGet<Contribution[]>('/contributions', DEFAULT_GET_CACHE_TTL_MS);
    }

    async getAllContributions(status?: ContributionStatus): Promise<Contribution[]> {
        const query = status ? `&status=${status}` : '';
        return this.cachedGet<Contribution[]>(`/contributions?all=true${query}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async declareContribution(data: ContributionCreate): Promise<Contribution> {
        const response = await this.request<Contribution>('/contributions', {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/contributions', '/trust');
        return response;
    }

    async reviewContribution(
        id: string,
        status: 'confirmed' | 'declined',
        reviewNote?: string
    ): Promise<Contribution> {
        const response = await this.request<Contribution>(`/contributions/${id}/review`, {
            method: 'POST',
            body: JSON.stringify({ status, review_note: reviewNote || null }),
        });
        // Confirming credits the ledger, so cached balances are stale.
        this.invalidateCacheByPrefix('/contributions', '/trust');
        return response;
    }

    async cancelContribution(id: string): Promise<Contribution> {
        const response = await this.request<Contribution>(`/contributions/${id}/cancel`, {
            method: 'POST',
        });
        this.invalidateCacheByPrefix('/contributions', '/trust');
        return response;
    }

    // Trust accounts
    /** Returns null when the signed-in user has no trust — an ordinary state, not an error. */
    async getMyTrustAccount(): Promise<TrustAccountDetail | null> {
        return this.cachedGet<TrustAccountDetail | null>('/trust/me', DEFAULT_GET_CACHE_TTL_MS);
    }

    async getTrustAccounts(): Promise<TrustAccount[]> {
        return this.cachedGet<TrustAccount[]>('/trust/accounts', DEFAULT_GET_CACHE_TTL_MS);
    }

    async getTrustAccountForUser(userId: string): Promise<TrustAccountDetail> {
        return this.cachedGet<TrustAccountDetail>(`/trust/accounts/${userId}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async getOrgTrustSummary(): Promise<OrgTrustSummary> {
        return this.cachedGet<OrgTrustSummary>('/trust/org-summary', DEFAULT_GET_CACHE_TTL_MS);
    }

    async createTrustAccount(data: TrustAccountCreate): Promise<TrustAccount> {
        const response = await this.request<TrustAccount>('/trust/accounts', {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/trust');
        return response;
    }

    async addTrustTransaction(userId: string, data: TrustTransactionCreate): Promise<TrustTransaction> {
        const response = await this.request<TrustTransaction>(`/trust/accounts/${userId}/transactions`, {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/trust');
        return response;
    }

    /** Update the reference details on a trust — rate, weekly hours, note. */
    async updateTrustAccount(userId: string, data: TrustAccountUpdate): Promise<TrustAccount> {
        const response = await this.request<TrustAccount>(`/trust/accounts/${userId}`, {
            method: 'PATCH',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/trust');
        return response;
    }

    /** Correct a ledger entry that was recorded wrongly, so every total recomputes. */
    async correctTrustTransaction(
        userId: string,
        transactionId: string,
        data: { amount: number; description?: string; source?: string }
    ): Promise<TrustTransaction> {
        const response = await this.request<TrustTransaction>(
            `/trust/accounts/${userId}/transactions/${transactionId}`,
            { method: 'PATCH', body: JSON.stringify(data) }
        );
        this.invalidateCacheByPrefix('/trust');
        return response;
    }

    /** Void a ledger entry that should never have existed. It stays in the ledger. */
    async voidTrustTransaction(userId: string, transactionId: string): Promise<void> {
        await this.request<void>(`/trust/accounts/${userId}/transactions/${transactionId}`, {
            method: 'DELETE',
        });
        this.invalidateCacheByPrefix('/trust');
    }

    // Settings
    async getSettings(): Promise<AdminSettings> {
        const data = await this.cachedGet<AdminSettings>('/settings', LONG_LIVED_CACHE_TTL_MS);
        return normalizeAdminSettings(data);
    }

    async updateSettings(data: AdminSettings): Promise<{ success: boolean; settings: AdminSettings }> {
        const response = await this.request<{ success: boolean; settings: AdminSettings }>('/settings', {
            method: 'PUT',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/settings', '/submissions/current-week', '/submissions/selectable-weeks');
        return {
            ...response,
            settings: normalizeAdminSettings(response.settings),
        };
    }

    // Delegated admin access
    async getAdminAccessGrants(): Promise<AdminAccessGrant[]> {
        return this.cachedGet<AdminAccessGrant[]>('/admin-access/grants', DEFAULT_GET_CACHE_TTL_MS);
    }

    async createAdminAccessGrant(data: AdminAccessGrantCreate): Promise<AdminAccessGrant> {
        const response = await this.request<AdminAccessGrant>('/admin-access/grants', {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/admin-access', '/users');
        return response;
    }

    async revokeAdminAccessGrant(grantId: string): Promise<void> {
        const response = await this.request<void>(`/admin-access/grants/${grantId}`, {
            method: 'DELETE',
        });
        this.invalidateCacheByPrefix('/admin-access', '/users');
        return response;
    }

    // CRM / EspoCRM bridge
    async getCRMStatus(): Promise<CRMStatus> {
        return this.cachedGet<CRMStatus>('/crm/status', SHORT_LIVED_CACHE_TTL_MS);
    }

    async getCRMDashboard(limit = 50): Promise<CRMDashboard> {
        return this.cachedGet<CRMDashboard>(`/crm/dashboard?limit=${limit}`, SHORT_LIVED_CACHE_TTL_MS);
    }

    async createCRMContact(data: CRMContactCreate): Promise<CRMContact> {
        const response = await this.request<CRMContact>('/crm/contacts', {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/crm');
        return response;
    }

    async getCRMContactDetail(contactId: string): Promise<CRMContactDetail> {
        return this.request<CRMContactDetail>(`/crm/contacts/${encodeURIComponent(contactId)}`);
    }

    async updateCRMContact(contactId: string, data: CRMContactUpdate): Promise<CRMContact> {
        const response = await this.request<CRMContact>(`/crm/contacts/${encodeURIComponent(contactId)}`, {
            method: 'PATCH',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/crm');
        return response;
    }

    async addCRMContactNote(contactId: string, text: string): Promise<CRMNote> {
        return this.request<CRMNote>(`/crm/contacts/${encodeURIComponent(contactId)}/notes`, {
            method: 'POST',
            body: JSON.stringify({ text }),
        });
    }

    async createCRMTask(data: CRMTaskCreate): Promise<CRMTask> {
        const response = await this.request<CRMTask>('/crm/tasks', {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/crm');
        return response;
    }

    async updateCRMTask(taskId: string, data: { status?: string; done?: boolean }): Promise<CRMTask> {
        const response = await this.request<CRMTask>(`/crm/tasks/${encodeURIComponent(taskId)}`, {
            method: 'PATCH',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/crm');
        return response;
    }

    async createCRMOrganization(data: CRMOrganizationCreate): Promise<CRMOrganization> {
        const response = await this.request<CRMOrganization>('/crm/organizations', {
            method: 'POST',
            body: JSON.stringify(data),
        });
        this.invalidateCacheByPrefix('/crm');
        return response;
    }

    async getAuditLogs(params?: {
        limit?: number;
        actor_user_id?: string;
        resource_type?: string;
        event_type?: AuditLogEntry['event_type'];
        success?: boolean;
        action?: string;
        is_delegated?: boolean;
    }): Promise<AuditLogEntry[]> {
        const queryParams = new URLSearchParams();
        if (params?.limit !== undefined) queryParams.append('limit', String(params.limit));
        if (params?.actor_user_id) queryParams.append('actor_user_id', params.actor_user_id);
        if (params?.resource_type) queryParams.append('resource_type', params.resource_type);
        if (params?.event_type) queryParams.append('event_type', params.event_type);
        if (params?.success !== undefined) queryParams.append('success', String(params.success));
        if (params?.action) queryParams.append('action', params.action);
        if (params?.is_delegated !== undefined) queryParams.append('is_delegated', String(params.is_delegated));
        const qs = queryParams.toString();
        return this.cachedGet<AuditLogEntry[]>(`/admin-access/audit-logs${qs ? `?${qs}` : ''}`, SHORT_LIVED_CACHE_TTL_MS);
    }

    // -------------------------------------------------------------------------
    // Notifications
    // -------------------------------------------------------------------------

    async getNotifications(limit = 30): Promise<{ notifications: AppNotification[]; unread_count: number }> {
        return this.request<{ notifications: AppNotification[]; unread_count: number }>(
            `/notifications?limit=${limit}`
        );
    }

    async markNotificationRead(notificationId: string): Promise<AppNotification> {
        return this.request<AppNotification>(`/notifications/${notificationId}/read`, { method: 'PATCH' });
    }

    async markAllNotificationsRead(): Promise<void> {
        await this.request<void>('/notifications/read-all', { method: 'POST' });
    }

    async getNotificationPreferences(): Promise<NotificationPreferences> {
        return this.request<NotificationPreferences>('/notifications/preferences');
    }

    async updateNotificationPreferences(prefs: Partial<NotificationPreferences>): Promise<void> {
        await this.request<void>('/notifications/preferences', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(prefs),
        });
    }

    // Profile
    /** Change your name after first sign-in (set-name only works once). */
    async updateMyName(name: string): Promise<User> {
        const response = await this.request<User>('/users/me', {
            method: 'PATCH',
            body: JSON.stringify({ name }),
        });
        this.invalidateCacheByPrefix('/users', '/trust');
        return response;
    }

    // Time entries
    async getLoggableProjects(userId?: string): Promise<ProjectOption[]> {
        const query = userId ? `?user_id=${encodeURIComponent(userId)}` : '';
        return this.cachedGet<ProjectOption[]>(`/time-entries/projects${query}`, DEFAULT_GET_CACHE_TTL_MS);
    }

    async getLoggingWindow(): Promise<LoggingWindow> {
        return this.request<LoggingWindow>('/time-entries/logging-window');
    }

    async getBackfillGrants(includeClosed = false): Promise<BackfillGrant[]> {
        return this.request<BackfillGrant[]>(`/time-entries/backfill-access${includeClosed ? '?include_closed=true' : ''}`);
    }

    async createBackfillGrant(data: BackfillGrantInput): Promise<BackfillGrant> {
        return this.request<BackfillGrant>('/time-entries/backfill-access', { method: 'POST', body: JSON.stringify(data) });
    }

    async revokeBackfillGrant(id: string): Promise<BackfillGrant> {
        return this.request<BackfillGrant>(`/time-entries/backfill-access/${encodeURIComponent(id)}`, { method: 'DELETE' });
    }

    async getMyTimeEntries(start: string, end: string): Promise<TimeEntry[]> {
        return this.request<TimeEntry[]>(`/time-entries/me?start=${start}&end=${end}`);
    }

    async getTimeEntriesToReview(status: TimeEntryStatus = 'pending'): Promise<TimeEntry[]> {
        return this.request<TimeEntry[]>(`/time-entries/review?status=${status}`);
    }

    async createTimeEntry(data: TimeEntryInput): Promise<TimeEntry> {
        return this.request<TimeEntry>('/time-entries', { method: 'POST', body: JSON.stringify(data) });
    }

    async updateTimeEntry(id: string, data: TimeEntryInput, revision: number): Promise<TimeEntry> {
        return this.request<TimeEntry>(`/time-entries/${id}?revision=${revision}`, {
            method: 'PATCH',
            body: JSON.stringify(data),
        });
    }

    async deleteTimeEntry(id: string): Promise<void> {
        await this.request<void>(`/time-entries/${id}`, { method: 'DELETE' });
    }

    async reviewTimeEntry(id: string, status: 'approved' | 'rejected', revision: number, note?: string): Promise<TimeEntry> {
        return this.request<TimeEntry>(`/time-entries/${id}/review`, {
            method: 'POST',
            body: JSON.stringify({ status, note: note || null, revision }),
        });
    }

    async voidTimeEntry(id: string, reason: string): Promise<TimeEntry> {
        return this.request<TimeEntry>(`/time-entries/${id}/void`, {
            method: 'POST',
            body: JSON.stringify({ reason }),
        });
    }

    // Timesheets
    async createTimesheet(data: { start_date: string; end_date: string; user_id?: string }): Promise<Timesheet> {
        return this.request<Timesheet>('/timesheets', { method: 'POST', body: JSON.stringify(data) });
    }

    async getTimesheets(userId?: string): Promise<TimesheetSummary[]> {
        return this.request<TimesheetSummary[]>(`/timesheets${userId ? `?user_id=${userId}` : ''}`);
    }

    async getTimesheet(id: string): Promise<Timesheet> {
        return this.request<Timesheet>(`/timesheets/${id}`);
    }

    /** Public: anyone holding a printed timesheet can check it. */
    async verifyTimesheet(code: string): Promise<TimesheetVerification> {
        return this.publicRequest<TimesheetVerification>(`/timesheets/verify/${encodeURIComponent(code)}`);
    }

}

// ---------------------------------------------------------------------------
// Time entries and timesheets
// ---------------------------------------------------------------------------

/** Pages reached without signing in; a stale session must never bounce them to /login. */
export const PUBLIC_PATH_PREFIXES = ['/second-opinion/', '/verify'];

export type TimeEntryStatus = 'pending' | 'approved' | 'rejected' | 'voided';

export interface TimeEntryRevision {
    at: string;
    by_id: string;
    by_name: string;
    action: 'created' | 'edited' | 'approved' | 'rejected' | 'voided';
    /** field -> [old, new] */
    changes: Record<string, [unknown, unknown]>;
    reason?: string | null;
}

export interface TimeEntry {
    id: string;
    user_id: string;
    user_email: string;
    user_name: string;
    project_id: string;
    project_name: string;
    work_date: string;
    check_in: string;
    check_out: string;
    overnight: boolean;
    break_minutes: number;
    minutes: number;
    hours: number;
    description: string;
    status: TimeEntryStatus;
    entered_at: string;
    updated_at: string;
    is_late: boolean;
    late_reason?: string | null;
    ever_approved: boolean;
    reviewed_by_name?: string | null;
    reviewed_at?: string | null;
    review_note?: string | null;
    history: TimeEntryRevision[];
    revision: number;
    /** Set when an admin logged the time on the volunteer's behalf. */
    entered_by_name?: string | null;
    can_review: boolean;
}

export interface TimeEntryInput {
    /** Admins only: log the time for this volunteer. */
    user_id?: string;
    project_id: string;
    work_date: string;
    check_in: string;
    check_out: string;
    break_minutes: number;
    description: string;
    reason?: string;
}

export interface ProjectOption {
    id: string;
    name: string;
}

export interface TimesheetRow {
    entry_id: string;
    work_date: string;
    check_in: string;
    check_out: string;
    overnight: boolean;
    break_minutes: number;
    minutes: number;
    project_name: string;
    description: string;
    approved_by_name?: string | null;
}

export interface WeekTotal {
    week_start: string;
    minutes: number;
}

export interface Timesheet {
    id: string;
    user_id: string;
    user_name: string;
    user_email: string;
    start_date: string;
    end_date: string;
    rows: TimesheetRow[];
    weekly_totals: WeekTotal[];
    total_minutes: number;
    total_hours: number;
    pending_rows: TimesheetRow[];
    pending_minutes: number;
    organisation: string;
    timezone: string;
    generated_at: string;
    generated_by_name: string;
    verification_code: string;
    verify_url: string;
    content_hash: string;
}

export interface TimesheetSummary {
    id: string;
    user_name: string;
    start_date: string;
    end_date: string;
    total_minutes: number;
    generated_at: string;
    generated_by_name: string;
    verification_code: string;
}

export interface TimesheetVerification {
    user_name: string;
    organisation: string;
    start_date: string;
    end_date: string;
    rows: TimesheetRow[];
    weekly_totals: WeekTotal[];
    total_minutes: number;
    timezone: string;
    generated_at: string;
    verification_code: string;
    content_hash: string;
    matches_current_records: boolean;
}

export interface BackfillGrant {
    id: string;
    user_id: string;
    user_name: string;
    user_email: string;
    from_date: string;
    to_date: string;
    expires_at: string;
    note?: string | null;
    granted_by_name: string;
    granted_at: string;
    revoked_at?: string | null;
    revoked_by_name?: string | null;
    active: boolean;
}

export interface BackfillGrantInput {
    user_id: string;
    from_date: string;
    to_date: string;
    days_open: number;
    note?: string;
}

export interface LoggingWindow {
    /** The earliest date whose week is still open. */
    open_from: string;
    grants: BackfillGrant[];
    can_log_for_others: boolean;
}

export const api = new ApiClient();
