// Wall-clock times in an IANA zone <-> UTC instants, with explicit DST rules:
// - spring-forward gap: a time that doesn't exist runs that many minutes later (2:30 -> 3:30), with a note;
// - fall-back overlap: a time that happens twice runs once, at the first occurrence.

export interface LocalDateTime {
  year: number;
  month: number;   // 1-12
  day: number;
  hour: number;
  minute: number;
}

export type DstAdjustment = 'none' | 'gap_shifted' | 'overlap_first';

export interface ZonedResult {
  utcMs: number;
  adjustment: DstAdjustment;
  /** Plain sentence for the owner when the clock change moved or disambiguated the time. */
  note?: string;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Throws RangeError for a zone name the runtime doesn't know. */
export function assertTimeZone(tz: string): void {
  formatter(tz);
}

/** The wall-clock time in `tz` at a UTC instant. */
export function utcToLocal(utcMs: number, tz: string): LocalDateTime & { second: number } {
  const parts = formatter(tz).formatToParts(new Date(utcMs));
  const get = (t: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === t)?.value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') };
}

/** Offset of `tz` from UTC at an instant, in ms (New York in winter: -5 h). */
export function offsetMs(utcMs: number, tz: string): number {
  const l = utcToLocal(utcMs, tz);
  const asUtc = Date.UTC(l.year, l.month - 1, l.day, l.hour, l.minute, l.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

const sameWall = (a: LocalDateTime, b: LocalDateTime) =>
  a.year === b.year && a.month === b.month && a.day === b.day && a.hour === b.hour && a.minute === b.minute;

const hhmm = (l: LocalDateTime) => `${l.hour}:${String(l.minute).padStart(2, '0')}`;

/** The UTC instant for a wall-clock time in `tz`, applying the DST rules above. */
export function localToUtc(local: LocalDateTime, tz: string): ZonedResult {
  const wall = Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute);
  const DAY = 86_400_000;
  const before = offsetMs(wall - DAY, tz);
  const after = offsetMs(wall + DAY, tz);
  const candidates = [...new Set([wall - before, wall - after])]
    .filter((t) => sameWall(utcToLocal(t, tz), local))
    .sort((a, b) => a - b);

  if (candidates.length === 1) return { utcMs: candidates[0]!, adjustment: 'none' };
  if (candidates.length > 1) {
    return {
      utcMs: candidates[0]!, adjustment: 'overlap_first',
      note: `${hhmm(local)} happens twice on this day because the clocks go back. It runs once, the first time.`,
    };
  }
  // The wall time falls in the gap: read it with the offset in force before the change, which lands it later.
  const utcMs = wall - before;
  const actual = utcToLocal(utcMs, tz);
  return {
    utcMs, adjustment: 'gap_shifted',
    note: `${hhmm(local)} doesn't exist on this day because the clocks go forward. It runs at ${hhmm(actual)} instead.`,
  };
}

export interface WeeklySlot {
  weekday: number; // 0 = Sunday, as in queue_slots
  hour: number;
  minute: number;
}

/** The next `count` occurrences of weekly slots after `fromMs`, in UTC, each read in the workspace zone. */
export function nextSlotTimes(slots: readonly WeeklySlot[], tz: string, fromMs: number, count: number): ZonedResult[] {
  if (slots.length === 0 || count <= 0) return [];
  const out: ZonedResult[] = [];
  const start = utcToLocal(fromMs, tz);
  let day = Date.UTC(start.year, start.month - 1, start.day);
  for (let i = 0; out.length < count && i < 370; i++, day += 86_400_000) {
    const d = new Date(day);
    const todays = slots
      .filter((s) => s.weekday === d.getUTCDay())
      .map((s) => localToUtc({ year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: s.hour, minute: s.minute }, tz))
      .filter((r) => r.utcMs > fromMs)
      .sort((a, b) => a.utcMs - b.utcMs);
    for (const r of todays) {
      if (out.length < count && !out.some((o) => o.utcMs === r.utcMs)) out.push(r);
    }
  }
  return out;
}
