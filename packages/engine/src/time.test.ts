import { describe, expect, it } from 'vitest';
import { localToUtc, nextSlotTimes, offsetMs, utcToLocal } from './time';

const NY = 'America/New_York';
const iso = (ms: number) => new Date(ms).toISOString();

describe('localToUtc', () => {
  it('ordinary times map one to one', () => {
    expect(iso(localToUtc({ year: 2026, month: 7, day: 1, hour: 9, minute: 0 }, NY).utcMs)).toBe('2026-07-01T13:00:00.000Z');
    expect(iso(localToUtc({ year: 2026, month: 12, day: 1, hour: 9, minute: 0 }, NY).utcMs)).toBe('2026-12-01T14:00:00.000Z');
    expect(localToUtc({ year: 2026, month: 12, day: 1, hour: 9, minute: 0 }, NY).adjustment).toBe('none');
  });

  it('spring-forward gap: 2:30 on 14 Mar 2027 runs at 3:30 local, with a note', () => {
    const r = localToUtc({ year: 2027, month: 3, day: 14, hour: 2, minute: 30 }, NY);
    expect(r.adjustment).toBe('gap_shifted');
    expect(iso(r.utcMs)).toBe('2027-03-14T07:30:00.000Z');
    const local = utcToLocal(r.utcMs, NY);
    expect([local.hour, local.minute]).toEqual([3, 30]);
    expect(r.note).toContain('2:30');
    expect(r.note).toContain('3:30');
  });

  it('fall-back overlap: 1:30 on 1 Nov 2026 runs once, at the first occurrence', () => {
    const r = localToUtc({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, NY);
    expect(r.adjustment).toBe('overlap_first');
    expect(iso(r.utcMs)).toBe('2026-11-01T05:30:00.000Z'); // 1:30 EDT, not 1:30 EST (06:30Z)
    expect(r.note).toContain('first time');
  });

  it('times just outside the change are untouched', () => {
    expect(localToUtc({ year: 2027, month: 3, day: 14, hour: 1, minute: 59 }, NY).adjustment).toBe('none');
    expect(localToUtc({ year: 2027, month: 3, day: 14, hour: 3, minute: 0 }, NY).adjustment).toBe('none');
    expect(localToUtc({ year: 2026, month: 11, day: 1, hour: 0, minute: 59 }, NY).adjustment).toBe('none');
    expect(localToUtc({ year: 2026, month: 11, day: 1, hour: 2, minute: 0 }, NY).adjustment).toBe('none');
  });

  it('works for a southern-hemisphere zone and a half-hour zone', () => {
    // Sydney springs forward on 4 Oct 2026 at 2:00 -> 3:00.
    expect(localToUtc({ year: 2026, month: 10, day: 4, hour: 2, minute: 15 }, 'Australia/Sydney').adjustment).toBe('gap_shifted');
    expect(iso(localToUtc({ year: 2026, month: 6, day: 1, hour: 12, minute: 0 }, 'Asia/Kolkata').utcMs)).toBe('2026-06-01T06:30:00.000Z');
  });

  it('UTC never shifts', () => {
    expect(localToUtc({ year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, 'UTC')).toEqual({ utcMs: Date.UTC(2026, 10, 1, 1, 30), adjustment: 'none' });
  });

  it('offsetMs reports standard and daylight offsets', () => {
    expect(offsetMs(Date.UTC(2026, 0, 15), NY)).toBe(-5 * 3_600_000);
    expect(offsetMs(Date.UTC(2026, 6, 15), NY)).toBe(-4 * 3_600_000);
  });
});

describe('nextSlotTimes', () => {
  it('a daily 9:00 slot stays at 9:00 local across the fall-back change', () => {
    const slots = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, hour: 9, minute: 0 }));
    const from = Date.UTC(2026, 9, 30, 14); // Fri 30 Oct 2026, 10:00 New York: today's slot has passed
    const times = nextSlotTimes(slots, NY, from, 4).map((r) => iso(r.utcMs));
    expect(times).toEqual([
      '2026-10-31T13:00:00.000Z', // Sat, EDT
      '2026-11-01T14:00:00.000Z', // Sun, EST from 2:00 that morning
      '2026-11-02T14:00:00.000Z',
      '2026-11-03T14:00:00.000Z',
    ]);
  });

  it('a 2:30 Sunday slot shifts on the spring-forward day only', () => {
    const r = nextSlotTimes([{ weekday: 0, hour: 2, minute: 30 }], NY, Date.UTC(2027, 2, 8), 2);
    expect(r[0]!.adjustment).toBe('gap_shifted');
    expect(iso(r[0]!.utcMs)).toBe('2027-03-14T07:30:00.000Z');
    expect(r[1]!.adjustment).toBe('none');
    expect(iso(r[1]!.utcMs)).toBe('2027-03-21T06:30:00.000Z');
  });

  it('a 1:30 Sunday slot runs once on the fall-back day', () => {
    const r = nextSlotTimes([{ weekday: 0, hour: 1, minute: 30 }], NY, Date.UTC(2026, 9, 26), 2);
    expect(r.map((x) => iso(x.utcMs))).toEqual(['2026-11-01T05:30:00.000Z', '2026-11-08T06:30:00.000Z']);
  });

  it('returns nothing without slots', () => {
    expect(nextSlotTimes([], NY, 0, 3)).toEqual([]);
  });
});
