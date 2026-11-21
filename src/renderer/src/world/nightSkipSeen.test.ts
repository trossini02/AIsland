import { describe, expect, it } from 'vitest';
import { NightSkipSeen } from './nightSkipSeen';
import { NIGHT_SWEEP_MS, NightSweep } from './nightSweep';

// Task 2.8 (Ruling NF): a night skipped between two throttled pushes is still shown and still sweeps the light.

const skip = (seq: number) => ({ seq, from: 100, to: 900, fromHour: 20.5 });
const push = (seq: number, passing = false) => ({ nightPassing: passing, ...(seq ? { lastNightSkip: skip(seq) } : {}) });

describe('NightSkipSeen', () => {
  it('shows a night it only learns of after it ended, once, and sweeps from where it began', () => {
    const seen = new NightSkipSeen();
    expect(seen.push(push(0))).toBeNull();                          // baseline: before the night
    expect(seen.push(push(1))).toEqual({ banner: true, sweepFromHour: 20.5 });
    expect(seen.push(push(1))).toBeNull();                          // later pushes still carry it: not shown again
    expect(seen.push(push(1))).toBeNull();
    expect(seen.push(push(2))?.sweepFromHour).toBe(20.5);           // a second night is a new one
  });

  it('does not restart a sweep that a push saying the night was passing already started', () => {
    const seen = new NightSkipSeen();
    seen.push(push(0));
    expect(seen.push(push(0, true))).toBeNull();
    expect(seen.push(push(1))).toEqual({ banner: true, sweepFromHour: null });
  });

  it('does not replay a night from before the screen opened', () => {
    const seen = new NightSkipSeen();
    expect(seen.push(push(3))).toBeNull();
    expect(seen.push(push(3))).toBeNull();
    expect(seen.push(push(4))).not.toBeNull();
  });

  it('the light sweeps from the start hour to dawn, even though nightPassing was never seen', () => {
    const seen = new NightSkipSeen();
    const sweep = new NightSweep(NIGHT_SWEEP_MS);
    seen.push(push(0));
    sweep.clockAt(20.4, false, 0);
    const s = seen.push(push(1))!;                                   // the push that finally tells of it: the clock is at dawn
    expect(sweep.clockAt(s.sweepFromHour!, true, 1000)).toBe(false);
    expect(sweep.clockAt(6, false, 1000)).toBe(false);
    const first = sweep.frame(1000)!;
    expect(Math.abs(first - 20.5)).toBeLessThan(0.6);               // starts on the evening's light, not at dawn
    const mid = sweep.frame(1000 + NIGHT_SWEEP_MS / 2)!;
    expect(mid > 21 || mid < 5.5).toBe(true);                       // in the night, on its way
    expect(sweep.frame(1000 + NIGHT_SWEEP_MS + 50)).toBe(6);        // ends on the clock's hour
    expect(sweep.clockAt(6.1, false, 4000)).toBe(true);             // then the light follows the clock
  });
});
