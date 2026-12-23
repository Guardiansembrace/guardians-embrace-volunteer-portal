import { addDays, format, parseISO, startOfWeek } from 'date-fns';
import type { Timesheet, TimesheetRow } from './api';

/** 450 -> "7h 30m"; 0 -> "0h 00m". */
export function formatMinutes(minutes: number): string {
    const sign = minutes < 0 ? '-' : '';
    const m = Math.abs(minutes);
    return `${sign}${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}

/** 450 -> "7.50", the form payroll and school offices expect. */
export const decimalHours = (minutes: number) => (minutes / 60).toFixed(2);

export const isoDate = (d: Date) => format(d, 'yyyy-MM-dd');
export const todayIso = () => isoDate(new Date());

/** Monday of the week containing the date, as YYYY-MM-DD. */
export function mondayOf(iso: string): string {
    return isoDate(startOfWeek(parseISO(iso), { weekStartsOn: 1 }));
}

export function weekDays(mondayIso: string): string[] {
    const monday = parseISO(mondayIso);
    return Array.from({ length: 7 }, (_, i) => isoDate(addDays(monday, i)));
}

export const shiftDays = (iso: string, days: number) => isoDate(addDays(parseISO(iso), days));
export const dayLabel = (iso: string) => format(parseISO(iso), 'EEE, MMM d');
export const longDate = (iso: string) => format(parseISO(iso), 'MMMM d, yyyy');

const toMinutes = (hhmm: string) => {
    const [h, m] = hhmm.split(':').map(Number);
    return h * 60 + m;
};

export type ShiftPreview =
    | { ok: true; minutes: number; overnight: boolean }
    | { ok: false; message: string };

/** The same arithmetic the server does, so the volunteer sees the result as they type. */
export function previewShift(checkIn: string, checkOut: string, breakMinutes: number): ShiftPreview | null {
    if (!/^\d{2}:\d{2}$/.test(checkIn) || !/^\d{2}:\d{2}$/.test(checkOut)) return null;
    const start = toMinutes(checkIn);
    const end = toMinutes(checkOut);
    if (start === end) return { ok: false, message: "Check-in and check-out can't be the same time." };
    const overnight = end < start;
    const span = overnight ? end + 1440 - start : end - start;
    if (!Number.isFinite(breakMinutes) || breakMinutes < 0) return { ok: false, message: 'The break must be zero or more minutes.' };
    if (breakMinutes >= span) return { ok: false, message: 'The break must be shorter than the shift.' };
    return { ok: true, minutes: span - breakMinutes, overnight };
}

// --- CSV ------------------------------------------------------------------

/** Quote a cell, and defuse anything a spreadsheet would run as a formula. */
function csvCell(value: string | number | boolean | null | undefined): string {
    let text = value == null ? '' : String(value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\n\r]/.test(text) || text !== text.trim() ? `"${text.replace(/"/g, '""')}"` : text;
}

function rowCells(r: TimesheetRow, status: string): (string | number)[] {
    return [
        r.work_date,
        format(parseISO(r.work_date), 'EEEE'),
        r.check_in,
        r.check_out + (r.overnight ? ' (+1 day)' : ''),
        r.break_minutes,
        decimalHours(r.minutes),
        r.project_name,
        r.description,
        status,
        r.approved_by_name ?? '',
    ];
}

export function timesheetCsv(sheet: Timesheet): string {
    const header = [
        'Date', 'Day', 'Check-in', 'Check-out', 'Break (min)', 'Hours', 'Project', 'Work done',
        'Status', 'Approved by',
    ];
    const lines = [
        header,
        ...sheet.rows.map((r) => rowCells(r, 'Approved')),
        ...sheet.pending_rows.map((r) => rowCells(r, 'Awaiting approval (not counted)')),
        [],
        ['Total approved hours', '', '', '', '', decimalHours(sheet.total_minutes)],
        ['Verification code', sheet.verification_code],
        ['Verify at', sheet.verify_url],
    ];
    return lines.map((cells) => cells.map(csvCell).join(',')).join('\r\n');
}

export function timesheetFileName(sheet: Timesheet, ext: string): string {
    const slug = sheet.user_name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return `timesheet-${slug}-${sheet.start_date}-to-${sheet.end_date}.${ext}`;
}
