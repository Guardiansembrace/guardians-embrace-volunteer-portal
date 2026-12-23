# Portal User Guide

This guide explains what people can do in the Guardian's Embrace Volunteer Management Portal, how permissions work, and how to use the main features day to day.

This guide reflects the current portal behavior as of June 16, 2026.

## Recent Updates (June 2026)

**Project boards are now tabbed.** Each project page opens on a **Board** tab, with **Team**, **Files**, and (for project leads/managers) **Requests** tabs. The selected tab is saved in the URL, so links and refreshes keep their place. The header is more compact with an at-a-glance stats strip (team, work items, pending requests).

**Project leads can manage deletion requests.** The lead of a project can now approve or decline requests to delete that project, not just access/leadership requests. Approving permanently deletes the project and asks for confirmation first; the requester is notified if their request is declined.

**Projects directory has view options.** The Projects page now offers **Grid**, **Compact**, and **List** views, a **Sort** control (recently updated, name, status, team size), and **Group by status** (collapsible sections) in List view. Your preference is remembered.

**Notifications fixed and improved.** Clicking a notification (bell or email) now reliably opens the right page — "new request" notifications open the project's Requests tab directly. The bell marks a notification read when you open it and has a "Mark all read" action.

**New CRM workspace.** A CRM area (donor, partner, and contact relationships, backed by EspoCRM) is available to admins and anyone granted the new `manage_crm` delegated scope. The CRM nav link only appears if you have access.

## What The Portal Is For

The portal is the shared place where Guardian's Embrace volunteers and leaders can:

- submit weekly work updates
- browse projects and see what is happening across teams
- request access to projects
- manage project work items and assignments
- review work when the right access has been granted
- track operational tasks without losing context between volunteers and leaders

## Getting Started

1. Sign in with your approved Google account.
2. If this is your first login, complete your display name.
3. Open the main areas you need:
   - `Dashboard` for your overview
   - `Submissions` for weekly updates
   - `Projects` for project boards and work items
   - `Admin` only if you have full admin access or delegated admin privileges

If you were invited but have not logged in yet, your account may appear in the system as `Pending login` until you complete your first sign-in.

## How Permissions Work

Portal permissions come from two places:

- Your main role:
  - `Volunteer`
  - `Team Lead`
  - `Admin`
- Optional delegated admin scopes:
  - extra privileges granted by an admin without making someone a full admin

Important:

- Not every team lead automatically gets the full admin portal.
- Admin portal screens are controlled by delegated scopes unless the user is a full `Admin`.
- Two people with the same main role may still see different tools if one of them has delegated access.

## What Volunteers Can Do

Volunteers can:

- sign in and complete their profile
- view their dashboard and submission history
- create weekly updates
- save drafts and submit updates for review
- view their own submission comments and reply in their own thread
- browse all projects and see boards, work items, and members
- create new projects
- request access to a project they want to help with
- request to become the lead of a project
- request deletion of a project
- contribute to project work after being added to that project
- submit trust drawdown requests and track their status, **if they hold a trust account**

Volunteers cannot, unless separately granted access:

- open the admin portal
- manage users, roles, or invites
- review all submissions
- change global settings
- view audit logs
- review anyone's trust drawdown requests, including their own

## What Team Leads Can Do

Team leads can do everything volunteers can do, plus project operations inside the project area.

Team leads can:

- create new projects
- update project details
- add and remove project members
- assign or reassign project work items
- assign one work item to multiple teammates
- approve or decline project access requests
- approve or decline project lead requests
- approve or decline project deletion requests
- help organize work on project boards

Team leads do not automatically get full admin portal access. If a team lead needs extra tools like submission review, reminders, user management, or settings access, an admin should grant delegated scopes.

## What Admins Can Do

Admins have full access across the portal.

Admins can:

- do everything volunteers and team leads can do
- access the admin portal
- view users and user statistics
- edit user profiles
- activate or deactivate users
- promote or demote users between volunteer, team lead, and admin roles
- create, resend, and revoke invitations
- review submissions
- send reminder emails
- manage projects
- edit forms, weekly update settings, tags, and global settings
- view audit logs
- grant or revoke delegated admin access

## What Delegated Access Means

Admins can grant limited admin access to a volunteer or team lead without making them a full admin.

Delegated access can be given for one or more of these scopes:

- `View users`
  - Open the user directory and inspect accounts.
- `Edit user profiles`
  - Update user names and team assignments without changing access.
- `Manage account status`
  - Activate or deactivate user accounts.
- `Manage user roles`
  - Promote or demote volunteers and team leads.
- `Review submissions`
  - Open the submission queue and mark weekly reports reviewed.
- `Send reminders`
  - Check email status and send reminder emails.
- `Manage invites`
  - Create, resend, and revoke invitations.
- `Manage projects`
  - Create project boards, manage assignments, and review join requests.
- `Forms & settings`
  - Edit submission forms, schedules, and global portal settings.
- `View audit logs`
  - Inspect tracked admin and security activity.
- `View delegated access`
  - See who currently has delegated admin access.
- `Manage delegated access`
  - Create, update, and revoke delegated access grants.

Notes:

- Delegated access can expire automatically if an expiry date is set.
- Delegated access can be revoked at any time by an admin.
- Delegated access is scoped. It does not turn someone into a full admin unless their main role is changed.

## Weekly Submission Tutorial

Use this flow for your weekly update:

1. Open `Dashboard` or `Submissions`.
2. Click `New Submission`.
3. Review the current week and any scheduling notice.
4. Fill in your work:
   - past work
   - present work
   - future work
   - blockers
   - notes
   - files, if needed
5. Save a draft if you are not ready yet.
6. Submit when the update is complete.
7. Return later to view comments or review history.

Submission statuses:

- `Draft`
  - You started the update but have not submitted it yet.
- `Submitted`
  - You sent it for review.
- `Reviewed`
  - It has been reviewed and is treated as final.

Helpful notes:

- The portal can show whether the weekly submission window is open.
- Late submissions may still be allowed, depending on the current settings.
- If a reviewed submission is locked, you may need an admin to help if changes are required.

## Project And Work Item Tutorial

Everyone who is signed in can view projects and see what is happening on project boards.

### If You Want To Join A Project

1. Open `Projects`.
2. Open the project you want.
3. Click `Request Access` if you are not already part of the team.
4. Add a short message about how you want to help.
5. Wait for a project manager, team lead, or someone with project-management access to approve it.

### If You Are Already On The Project

You can:

- view project updates and work items
- create work items if you are a project contributor
- join an existing work item
- work on assigned tasks
- collaborate with other assigned teammates when a work item has multiple assignees

### If You Manage Project Work

You can:

- create and edit project boards
- assign members
- create work items
- assign a work item to one or more people
- review join requests
- keep bugs, improvements, and handoffs visible on the board

## Timesheet Tutorial

Every volunteer has a `Timesheet` page for logging the hours they work, shift by shift.

### Logging A Shift

1. Open `Timesheet`. The current week is shown, Monday to Sunday.
2. On the day you worked, click `Log time`.
3. Choose the project, then enter your check-in time, check-out time and any break in minutes.
   The hours are worked out as you type. If you finished after midnight, enter the real
   check-out time; it is counted as the next morning.
4. Say briefly what you worked on, then click `Log time`.

The entry waits for approval by the project's lead or a submissions reviewer. You can never
approve your own time.

The portal refuses an entry that is in the future, hasn't finished yet, overlaps another of
your shifts, or would put more than 24 hours on one day.

### Missed Weeks

You log your own time while its week is open: the current week, and last week until its
update deadline. Once a week has closed, its days no longer offer `Log time`. To add time
there, ask an admin. They can either:

- log it for you. The entry is yours, shows who logged it, and you get a notification; or
- open those dates to you for a few days (for example, everything since July). You get a
  notification, the Timesheet page shows which dates are open and until when, and you log
  the shifts yourself. The window closes by itself, and an admin can close it early. Time
  you already logged through it stays.

Either way, time for a closed week needs a short reason, which the approver sees, and it
needs approving like any other time. The entry's history and the audit log keep the real
date it was entered; the portal never changes that date. The official timesheet shows only
the day worked, the times, the hours and who approved them, so late and on-time entries look
the same on it.

If time from a closed week is sent back to you, you can still fix it on the same day without
asking for access. Moving it to a different closed date needs the dates opened.

### Logging Past Time For Someone (Admins)

Admins with `review_submissions` see `Timesheet > Past time`:

- `Log time for someone`: choose the volunteer and log the shift as they describe it. Only
  their projects are offered. You can't approve time you logged for someone; another admin or
  the project lead does.
- `Let someone log past dates`: choose the volunteer, the first and last date, and how long
  to keep the window open (1 to 30 days), with an optional note to them. `Open now` lists the
  windows still open, with `Close now`.

Admins can't open past dates for themselves; another admin has to.

### Changing Or Deleting Time

- Entries that have not been approved yet can be edited or deleted freely while their
  week is open.
- Changing approved time needs a reason and sends it back for approval. The originally
  approved times stay in the entry's history.
- Approved time can't be deleted. If it was a mistake, the project lead or a reviewer
  voids it with a reason; it stays visible, struck through, and stops counting.
- If an entry is sent back to you, you get a notification with the reason. Fix it and it
  goes back for approval.

### Approving Time

Project leads see their project's time under `Timesheet > To approve`. Submissions
reviewers see everyone's. Each entry shows its late reason, if any, and its full history.
You can approve it, send it back with a note, or void it. When someone has entered several
missed weeks at once, `Approve all` approves every entry for that person after you have
checked them.

### Official Timesheets

Under `Timesheet > Timesheets`, choose a period (this week, last week, this month, last
month or your own dates) and click `Issue timesheet`. Submissions reviewers can issue one for
any volunteer.

- Only approved hours count. Time still awaiting approval is listed separately and
  is not added to the total.
- It shows each shift's date, check-in, check-out, break, hours, project and work, who
  approved it, weekly subtotals and the period total. It doesn't show when entries were
  typed in, so late and on-time entries look the same.
- Use `Print or save as PDF` to produce a document, or `Download CSV` for a spreadsheet.
- Every timesheet carries a verification code. Anyone, such as a school official, can
  enter it at `/verify` without an account. They see the copy that was issued, and whether
  the approved records for that period have changed since. If they have, ask for a newly
  issued timesheet.

### Correcting Your Name

Open your account menu (top right) and choose `Edit Name`. Use your legal name, because it
appears on official timesheets. The change applies straight away and is recorded in the
audit log. Timesheets issued before the change keep the name they were issued under.

## Trust Drawdown Tutorial

If you have a trust, you can request a drawdown of those funds from `Drawdowns`.

The `Drawdowns` link only appears if you hold a trust account, or if you review or
administer them. An administrator opens trusts, so opening one is what grants access
to request funds — there is no separate permission to hand out.

### Submitting A Request

1. Open `Drawdowns` and click `New Request`.
2. Answer how you have put God first in your request for the funds.
3. Choose the funding category:
   - `Salary` — then enter your monthly salary figure. Approving the request releases a
     single payment; it does not create a recurring monthly transfer, so submit a new
     request for each period.
   - `Purchase` — then describe what the purchase is intended for.
4. Enter the destination bank routing number (9 digits) and account number.
5. Submit. Reviewers are notified immediately, in the portal and by email.

You can have one request awaiting review at a time. Once it is approved or declined you
can submit another.

### How Your Bank Details Are Protected

- Routing and account numbers are encrypted before they are stored.
- Only the last four digits are displayed anywhere in the portal, including to reviewers.
- Notification emails never contain your bank numbers — they link into the portal instead.
- A reviewer can reveal the full numbers only by an explicit action, and every reveal is
  recorded in the audit trail against their account.

### If You Review Drawdowns

Full admins and anyone granted the `review_drawdowns` scope can open `Admin > Trust Drawdowns`
to approve or decline requests, optionally with a note that is shared with the requester.
You can decide your own request only if you hold the `approve_own_drawdown` scope; a reason
is then required and the request is permanently marked as self-approved.

### Asking For A Second Opinion

While a request is pending, the requester or any reviewer can ask someone else to read it,
including someone outside the organisation who has no portal account.

1. Open the request and click `Ask for a second opinion`.
2. Enter their name, email and an optional note.
3. They receive an email with a private link. It works once and expires after 14 days.
   If email is not set up on the portal, the link is shown to you to send yourself.
4. They read the request (amount, category, purchase details and how God was put first;
   never bank details or the trust balance) and answer `I support this request` or
   `I have concerns`, with a comment.
5. The requester and whoever invited them are notified of the reply.

A second opinion is advice only; it never approves or declines a request. Up to five
invitations can be open at once, and an unanswered invitation can be withdrawn.

### Asking To Change Your Rate

Your agreed monthly rate (with the weekly and daily figures worked out from it) and your
expected weekly hours are on the `Rates` tab of `Drawdowns`. Click `Ask for a change`, enter
the new monthly rate, the new weekly hours, or both, and say why. Trust managers are notified
and approve or decline it under `Admin > Trust Accounts`; approving updates your trust
straight away. You can have one rate change pending at a time and can cancel it until it is
decided.

### Investment Returns And Growth

Each month a trust manager records the investment return from the statement, as a
percentage, under `Admin > Trust Accounts > Record a monthly investment return`. Every active
trust is credited its balance at the end of that month times the percentage (a negative
percentage records a loss). Re-recording the same month skips trusts that already have it.

The `Growth` tab of `Drawdowns` then shows your return since inception, your average monthly
return, and a chart of your month-end balance. The long-range projection uses your trust's
actual average monthly return once any returns are recorded, and the assumed rate from
settings until then.

## How To Report Bugs Or Improvement Ideas

If something breaks, feels confusing, or should be improved, use both of these systems when appropriate:

- GitHub issues for engineering tracking
- Portal work items for team coordination

### GitHub Issue Workflow

Open an issue in the Guardian's Embrace repository:

- Repository: `https://github.com/Guardiansembrace/guardians-embrace-volunteer-portal`

When you raise an issue, include:

- a clear title
- what you expected
- what actually happened
- steps to reproduce it
- screenshots or screen recordings if helpful
- your role in the portal
- browser or device details if relevant

### Portal Work Item Workflow

If the issue belongs to an active project:

1. Open the relevant project board in the portal.
2. Create a work item for the bug, fix, or improvement.
3. Add the GitHub issue link in the description if one exists.
4. Assign the work item to one or more teammates.

This keeps the engineering issue in GitHub and the operational follow-through visible in the portal.

## If You Want To Fix A Bug Yourself

If you or another contributor want to implement the fix:

1. Open or claim the GitHub issue.
2. Add or update a related project work item in the portal.
3. Follow the repo guidance in [CONTRIBUTING.md](/c:/Guardian's%20Embrace%20Dev/guardians-volunteer-portal/CONTRIBUTING.md).
4. Work in a branch, keep the change focused, and avoid editing shared hotspot files without coordination.

## Common Situations

### I Can Sign In But I Cannot Access The Admin Portal

That usually means:

- you are not a full admin
- or you have not been granted delegated admin scopes yet

Ask an admin to verify your access level.

### I Can See A Project But I Cannot Work On It

That usually means you can view the board, but you are not yet a project member.

Use `Request Access` on the project page or ask a project lead/admin to add you.

### My Work Submission Is Locked

Possible reasons:

- the submission window is closed
- late submissions are disabled for that week
- the submission has already been reviewed

Ask an admin if the week needs to be reopened or clarified.

### I Was Invited But I Do Not Show As Fully Active Yet

That usually means your account exists, but you still need to complete your first login.

### I Need A Different Level Of Access

Ask an admin whether you need:

- a role change
- project membership
- or a delegated admin scope

## Recommended Day-To-Day Use

### Volunteers

- Check your dashboard.
- Submit your weekly update on time.
- Browse projects and request access where you want to help.
- Use project work items to stay aligned with the team.

### Team Leads

- Keep project boards current.
- Assign work clearly.
- Review join requests quickly.
- Use shared work items when multiple people are collaborating.
- Ask admins for delegated access only when you need broader tools.

### Admins

- Keep users, invites, and delegated access clean.
- Review submissions regularly.
- Use reminders when needed.
- Keep forms and weekly schedule settings aligned with current operations.
- Watch audit logs for important admin and security activity.

## Related References

- Role matrix: [ROLE_PERMISSION_MATRIX.md](/c:/Guardian's%20Embrace%20Dev/guardians-volunteer-portal/docs/ROLE_PERMISSION_MATRIX.md)
- Contributor workflow: [CONTRIBUTING.md](/c:/Guardian's%20Embrace%20Dev/guardians-volunteer-portal/CONTRIBUTING.md)
- Collaboration roadmap: [COLLABORATION_FEATURE_PLAN.md](/c:/Guardian's%20Embrace%20Dev/guardians-volunteer-portal/docs/COLLABORATION_FEATURE_PLAN.md)
