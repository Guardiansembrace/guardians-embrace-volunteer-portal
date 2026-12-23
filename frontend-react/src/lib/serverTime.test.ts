import { describe, expect, it } from 'vitest';
import { parseServerTime } from './serverTime';

describe('parseServerTime', () => {
    it('reads an offset-less API timestamp as UTC, not local time', () => {
        expect(parseServerTime('2026-10-14T17:41:17.188000').toISOString()).toBe('2026-10-14T17:41:17.188Z');
        expect(parseServerTime('2026-10-14T17:41:17').toISOString()).toBe('2026-10-14T17:41:17.000Z');
    });

    it('leaves timestamps that already carry a zone untouched', () => {
        expect(parseServerTime('2026-10-14T17:41:17Z').toISOString()).toBe('2026-10-14T17:41:17.000Z');
        expect(parseServerTime('2026-10-14T13:41:17-04:00').toISOString()).toBe('2026-10-14T17:41:17.000Z');
        expect(parseServerTime('2026-10-14T19:41:17+0200').toISOString()).toBe('2026-10-14T17:41:17.000Z');
    });

    it('treats a date-only value as a local calendar date', () => {
        const day = parseServerTime('2026-10-28');
        expect([day.getFullYear(), day.getMonth(), day.getDate()]).toEqual([2026, 9, 28]);
    });
});
