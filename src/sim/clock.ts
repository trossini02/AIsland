export type Phase = 'night' | 'dawn' | 'day' | 'dusk';
export type PartOfDay = 'night' | 'dawn' | 'morning' | 'afternoon' | 'dusk';

/** Bedtime starts at 19:00 and dawn is at 06:00 (Stage 2: one pair of constants for sleep, the reshuffle and the night skip). */
export const BEDTIME_HOUR = 19, DAWN_HOUR = 6;

const CROSS_EPS = 1e-6;
/** Float drift forgiven at 06:00 and 19:00, in days: far below one 0.1 s tick even on a 1440-minute day. */
const DAY_EPS = 1e-9;

/** The part of the day an hour (0–24) falls in: night 20:00–04:59, dawn to 06:59, day to 17:59, then dusk. */
export function phaseAt(hour: number): Phase {
  if (hour >= 20 || hour < 5) return 'night';
  if (hour < 7) return 'dawn';
  if (hour < 18) return 'day';
  return 'dusk';
}

/** True when the clock moved past a multiple of `period` going from `prev` to `t` (float drift forgiven). */
export const crossed = (prev: number, t: number, period: number): boolean =>
  Math.floor(t / period + CROSS_EPS) > Math.floor(prev / period + CROSS_EPS);

/** Island clock. `t` is island seconds since the run started; a day lasts `dayLengthSec`. */
export class SimClock {
  t = 0;

  constructor(readonly dayLengthSec: number, private readonly startHour = 8) {}

  advance(dt: number): void {
    this.t += dt;
  }

  private totalHours(t = this.t): number {
    return this.startHour + (t / this.dayLengthSec) * 24;
  }

  hourOfDay(t = this.t): number {
    return ((this.totalHours(t) % 24) + 24) % 24;
  }

  /** 1-based; increments at midnight. */
  dayNumber(): number {
    return Math.floor(this.totalHours() / 24) + 1;
  }

  label(t = this.t): string {
    const total = Math.floor(this.totalHours(t) * 60 + 1e-6);
    const minuteOfDay = ((total % 1440) + 1440) % 1440;
    const hh = Math.floor(minuteOfDay / 60);
    const mm = minuteOfDay % 60;
    return `Day ${Math.floor(this.totalHours(t) / 24) + 1}, ${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
  }

  /**
   * The first whole island minute at or after `t` (island seconds). A time an agent is told it may try again (a vote's
   * close, a tend, a prayer, a power's rest) is rounded up to it, so a retry at that minute always works.
   */
  minuteAtOrAfter(t: number): number {
    const minute = this.dayLengthSec / 1440;
    return Math.ceil(t / minute - 1e-9) * minute;
  }

  /** "14:30": the island clock at `minuteAtOrAfter(t)`. */
  nextMinuteLabel(t: number): string {
    return this.label(this.minuteAtOrAfter(t)).slice(-5);
  }

  /** Island seconds at the given day (1-based) and clock time. */
  tAt(day: number, hour: number, minute: number): number {
    return (((day - 1) * 24 + hour + minute / 60 - this.startHour) / 24) * this.dayLengthSec;
  }

  /** True from 19:00 to 05:59: a sleep that starts now is a night's sleep. */
  inBedtime(t = this.t): boolean {
    const h = this.hourOfDay(t);
    return h >= BEDTIME_HOUR || h < DAWN_HOUR;
  }

  /** The day whose 06:00 came last: Day 1 08:00 → 1, Day 2 05:59 → 1, Day 2 06:00 → 2. Turn order changes with it. */
  dawnDay(t = this.t): number {
    return Math.floor((this.totalHours(t) - DAWN_HOUR) / 24 + DAY_EPS) + 1;
  }

  /** The day of the evening a bedtime moment belongs to: Day 1 23:50 → 1, Day 2 00:10 → 1, Day 2 19:00 → 2. */
  nightOf(t = this.t): number {
    return Math.floor((this.totalHours(t) - BEDTIME_HOUR) / 24 + DAY_EPS) + 1;
  }

  /** The first 06:00 strictly after `t`, on the world clock's 1 ms grid. */
  nextDawnT(t = this.t): number {
    return Math.round(this.tAt(this.dawnDay(t) + 1, DAWN_HOUR, 0) * 1000) / 1000;
  }

  phase(): Phase {
    return phaseAt(this.hourOfDay());
  }

  partOfDay(): PartOfDay {
    const p = this.phase();
    if (p !== 'day') return p;
    return this.hourOfDay() < 12 ? 'morning' : 'afternoon';
  }

  isNight(): boolean {
    return this.phase() === 'night';
  }

  /** The smallest sight range today's events allow (storm, fog); null when none is on. The daily events set it. */
  eventSight: number | null = null;

  /** How far an agent sees: night, the events' cap and `override` all apply, and the smallest wins. */
  sightRange(override?: number): number {
    const caps = [this.isNight() ? 8 : 15, this.eventSight, override].filter((n): n is number => typeof n === 'number');
    return Math.min(...caps);
  }
}
