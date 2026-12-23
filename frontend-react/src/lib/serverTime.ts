import { parseISO } from 'date-fns';

const HAS_ZONE = /(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Parse an event timestamp from the API (created_at, submitted_at, ...).
 *
 * The backend stores these as UTC but sends them without a zone marker, e.g.
 * "2026-10-14T17:41:17", which the browser reads as local time — so an event
 * from a moment ago showed as "in 4 hours" in US Eastern, and evening events
 * landed on the next day.
 *
 * Only for event timestamps. Week boundaries and deadlines are deliberately
 * local wall times and must keep using parseISO. Date-only values ("2026-10-28")
 * are passed through unchanged.
 */
export function parseServerTime(value: string): Date {
    const needsUtcMarker = value.includes('T') && !HAS_ZONE.test(value);
    return parseISO(needsUtcMarker ? `${value}Z` : value);
}
