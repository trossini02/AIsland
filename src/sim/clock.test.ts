import { describe, expect, it } from 'vitest';
import { BEDTIME_HOUR, DAWN_HOUR, SimClock } from './clock';

describe('SimClock', () => {
  it('labels, night and day rollover', () => {
    const c = new SimClock(3600);
    expect(c.label()).toBe('Day 1, 08:00');
    c.advance(1800);
    expect(c.isNight()).toBe(true);
    c.advance(900);
    expect(c.label()).toBe('Day 2, 02:00');
    expect(c.sightRange()).toBe(8);
  });
  it('names the first whole island minute at or after a time: the moment a retry is sure to work (Task 7.5 fix)', () => {
    const c = new SimClock(3600);                          // an island minute is 2.5 s
    expect(c.minuteAtOrAfter(157)).toBe(157.5);
    expect(c.minuteAtOrAfter(155)).toBe(155);              // already on the minute: kept
    expect(c.minuteAtOrAfter(155 + 1e-12)).toBe(155);      // float noise is no new minute
    expect(c.nextMinuteLabel(157)).toBe('09:03');
    expect(c.nextMinuteLabel(155)).toBe('09:02');
    expect(c.nextMinuteLabel(3600 * 16 / 24 + 0.1)).toBe('00:01');   // past midnight: the clock time only
  });

  it('phases and parts of day', () => {
    const c = new SimClock(2400); // 100 s per hour, starts 08:00
    expect(c.phase()).toBe('day');
    expect(c.partOfDay()).toBe('morning');
    expect(c.sightRange()).toBe(15);
    c.advance(400); // 12:00
    expect(c.partOfDay()).toBe('afternoon');
    c.advance(600); // 18:00
    expect(c.phase()).toBe('dusk');
    expect(c.partOfDay()).toBe('dusk');
    c.advance(1100); // 05:00 next day
    expect(c.phase()).toBe('dawn');
    expect(c.partOfDay()).toBe('dawn');
  });
});

describe('SimClock.inBedtime', () => {
  it('is true from 19:00 to 05:59 and false by day', () => {
    const c = new SimClock(1800);
    for (const [d, h, m, want] of [[1, 19, 0, true], [2, 5, 59, true], [1, 23, 0, true], [2, 6, 0, false], [1, 18, 59, false]] as const) {
      expect(c.inBedtime(c.tAt(d, h, m)), `Day ${d} ${h}:${m}`).toBe(want);
    }
    expect([BEDTIME_HOUR, DAWN_HOUR]).toEqual([19, 6]);
  });
});

describe('SimClock dawns and nights (Task 2.2)', () => {
  it('counts the dawns passed: dawnDay', () => {
    const c = new SimClock(1800);
    expect(c.dawnDay(c.tAt(1, 8, 0))).toBe(1);
    expect(c.dawnDay(c.tAt(2, 5, 59))).toBe(1);
    expect(c.dawnDay(c.tAt(2, 6, 0))).toBe(2);
    expect(c.dawnDay()).toBe(1);                              // defaults to the clock's own time
  });

  it('names the evening a bedtime moment belongs to: nightOf', () => {
    const c = new SimClock(1800);
    expect(c.nightOf(c.tAt(1, 23, 50))).toBe(1);
    expect(c.nightOf(c.tAt(2, 0, 10))).toBe(1);
    expect(c.nightOf(c.tAt(2, 19, 0))).toBe(2);
  });

  it('finds the first 06:00 strictly after a time: nextDawnT', () => {
    const c = new SimClock(1800);
    expect(c.nextDawnT(0)).toBe(c.tAt(2, 6, 0));
    expect(c.nextDawnT(c.tAt(2, 5, 59))).toBe(c.tAt(2, 6, 0));
    expect(c.nextDawnT(c.tAt(2, 6, 0))).toBe(c.tAt(3, 6, 0));   // exactly 06:00: the next day's
  });

  it('agrees with itself at every dawn, free of float drift', () => {
    for (const L of [1800, 3600, 10800, 86400]) {                 // the day lengths a run may have
      const c = new SimClock(L);
      for (let d = 1; d <= 100; d++) {
        const T = Math.round(c.tAt(d + 1, 6, 0) * 1000) / 1000;   // the world clock keeps t on the 1 ms grid
        expect(c.dawnDay(T), `L ${L} day ${d + 1}`).toBe(d + 1);
        expect(c.dawnDay(T - 0.1)).toBe(d);
        expect(c.nextDawnT(T - 0.1)).toBe(T);
        expect(c.nextDawnT(T)).toBeCloseTo(T + L, 6);
        expect(c.inBedtime(T)).toBe(false);
        expect(c.inBedtime(T - 0.1)).toBe(true);
        const E = Math.round(c.tAt(d + 1, 19, 0) * 1000) / 1000;
        expect(c.nightOf(E), `L ${L} evening ${d + 1}`).toBe(d + 1);
        expect(c.nightOf(E - 0.1)).toBe(d);
        expect(c.inBedtime(E)).toBe(true);
        expect(c.inBedtime(E - 0.1)).toBe(false);
      }
    }
  });
});
