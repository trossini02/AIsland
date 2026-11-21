import { describe, expect, it } from 'vitest';
import { NIGHT_SWEEP_MS, NightSweep, sweepHour } from './nightSweep';
import { skyAt } from './sky';

// Task 2.7, Ruling ME (owner): when the night is skipped, the 3D view's light sweeps quickly from the night to dawn (about
// 2 s of real time; at once with reduced motion), then follows the island clock again.

/** Hours after `from`, going forward round the clock: 21 → 6 is 9. */
const ahead = (from: number, h: number): number => (((h - from) % 24) + 24) % 24;

describe('sweepHour', () => {
  it('goes forward from the evening through midnight to dawn, never through the day', () => {
    let last = 0;
    for (let p = 0; p <= 1.0001; p += 0.01) {
      const h = sweepHour(21.5, 6, p);
      expect(h >= 21.5 - 1e-9 || h <= 6 + 1e-9, `${h} at ${p.toFixed(2)}`).toBe(true);
      const gone = ahead(21.5, h);
      expect(gone).toBeGreaterThanOrEqual(last - 1e-9);
      last = gone;
    }
    expect(sweepHour(21.5, 6, 0)).toBeCloseTo(21.5, 9);
    expect(sweepHour(21.5, 6, 1)).toBeCloseTo(6, 9);
    expect(sweepHour(21.5, 6, 2)).toBeCloseTo(6, 9);                // held at its end
  });

  it('eases in and out: the dark hours rush by mid-sweep, the dawn comes on gently', () => {
    const middle = ahead(21, sweepHour(21, 6, 0.75)) - ahead(21, sweepHour(21, 6, 0.25));
    expect(middle).toBeGreaterThan(0.8 * 9);                      // the middle half of the time: most of the night
    expect(ahead(21, sweepHour(21, 6, 0.1))).toBeLessThan(0.5);   // slow away from the evening
    expect(ahead(sweepHour(21, 6, 0.9), 6)).toBeLessThan(0.5);    // and slow into the dawn
  });

  it('lights the island as the night gives way to dawn: the stars fade, the light only grows, and it ends as 06:00 looks', () => {
    let prev = skyAt(sweepHour(21, 6, 0));
    expect(prev).toEqual(skyAt(21));
    for (let p = 0.02; p <= 1.0001; p += 0.02) {
      const s = skyAt(sweepHour(21, 6, p));
      expect(s.night).toBeLessThanOrEqual(prev.night + 1e-9);
      expect(s.lightIntensity).toBeGreaterThanOrEqual(prev.lightIntensity - 1e-9);
      prev = s;
    }
    expect(prev).toEqual(skyAt(6));
    expect(skyAt(21).night).toBe(1);
    expect(skyAt(6).night).toBeLessThan(0.5);
  });
});

describe('NightSweep', () => {
  it('a skip done before the sweep: later clock pushes do not cut it, and it hands over to the clock at its end', () => {
    const s = new NightSweep(NIGHT_SWEEP_MS);
    expect(s.clockAt(21, false, 0)).toBe(true);                   // the light follows the clock
    expect(s.clockAt(1.5, true, 100)).toBe(false);                // the night passes: the sweep draws it
    expect(s.frame(100)).toBeCloseTo(21, 9);                      // from the hour shown, not the pushed one
    expect(s.clockAt(6, false, 300)).toBe(false);                 // the night has passed, but the sweep goes on
    expect(s.frame(1100)).toBeCloseTo(sweepHour(21, 6, 0.5), 9);  // on the very curve it began on
    expect(s.clockAt(6.1, false, 1900)).toBe(false);
    expect(s.frame(2100)).toBeCloseTo(6.1, 9);                    // it ends on the clock's hour
    expect(s.frame(2200)).toBeNull();
    expect(s.clockAt(6.2, false, 2300)).toBe(true);
  });

  it('a skip that outlasts the sweep (a long day): dawn is held, drawn once, until the night has passed', () => {
    const s = new NightSweep(NIGHT_SWEEP_MS);
    s.clockAt(22, false, 0);
    s.clockAt(23, true, 0);
    expect(s.frame(2000)).toBe(6);
    expect(s.frame(2500)).toBeNull();
    expect(s.clockAt(3, true, 5000)).toBe(false);
    expect(s.frame(5000)).toBeNull();
    s.clockAt(6, false, 9000);
    expect(s.frame(9000)).toBeNull();                             // already at 06:00: nothing to draw, and it is over
    expect(s.clockAt(6.1, false, 9100)).toBe(true);
  });

  /** Plays frames 16 ms apart from `from` to `to` (ms), adding each hour drawn with its frame's time. */
  const play = (s: NightSweep, from: number, to: number, drawn: [number, number][]): void => {
    for (let t = from; t <= to; t += 16) {
      const h = s.frame(t);
      if (h !== null) drawn.push([t, h]);
    }
  };
  /** The short way round the clock from `a` to `b`, in hours: −12 to 12. */
  const shortWay = (a: number, b: number): number => { const d = ahead(a, b); return d > 12 ? d - 24 : d; };
  /** The most the light moved between two hours drawn one after the other. */
  const biggestStep = (drawn: [number, number][]): number =>
    Math.max(...drawn.slice(1).map(([, h], i) => Math.abs(shortWay(drawn[i][1], h))));

  it("a night cut short mid-sweep (a zombie, a reset) eases from the light shown to the clock's hour, never jumping", () => {
    const s = new NightSweep(NIGHT_SWEEP_MS);
    s.clockAt(21, false, 0);
    s.clockAt(23, true, 0);
    const drawn: [number, number][] = [[0, 21]];
    play(s, 0, 1400, drawn);
    expect(ahead(21, drawn.at(-1)![1])).toBeGreaterThan(ahead(21, 1));   // past 01:00 on its way to dawn
    s.clockAt(1, false, 1400);                                    // the night stops passing at 01:00
    play(s, 1400, 3000, drawn);
    expect(drawn.at(-1)![1]).toBeCloseTo(1, 9);                  // it ends on the clock's hour
    expect(biggestStep(drawn)).toBeLessThan(0.5);                 // and never jumps on the way
    expect(s.clockAt(1.1, false, 3100)).toBe(true);
  });

  it("a night cut short after the sweep held dawn (a long day) eases back to the clock's hour in the sweep's time", () => {
    const s = new NightSweep(NIGHT_SWEEP_MS);
    s.clockAt(22, false, 0);
    s.clockAt(23, true, 0);
    const drawn: [number, number][] = [[0, 22]];
    play(s, 0, 5000, drawn);
    expect(drawn.at(-1)![1]).toBe(6);
    s.clockAt(3, false, 5000);                                    // a zombie woke someone at 03:00
    expect(s.clockAt(3, false, 5100)).toBe(false);                // the light is still on its way back
    play(s, 5000, 5000 + NIGHT_SWEEP_MS + 32, drawn);
    expect(drawn.at(-1)![1]).toBeCloseTo(3, 9);
    expect(biggestStep(drawn)).toBeLessThan(0.5);
    expect(s.clockAt(3.1, false, 7200)).toBe(true);
  });

  it('a seek (`instant`) ends a sweep at once: the light is the clock\'s, with no race round the day', () => {
    const s = new NightSweep(NIGHT_SWEEP_MS);
    s.clockAt(21, false, 0);
    s.clockAt(21.2, true, 0);
    s.clockAt(6, false, 10);                                      // a replay jumped the night
    expect(s.clockAt(20.9, false, 500, true)).toBe(true);         // and was sought back before it
    expect(s.frame(600)).toBeNull();
    expect(s.clockAt(21, false, 700)).toBe(true);
  });

  it('with reduced motion the light is at dawn at once, and follows the clock once the night has passed', () => {
    const s = new NightSweep(0);
    s.clockAt(21, false, 0);
    expect(s.clockAt(23, true, 10)).toBe(false);
    expect(s.frame(10)).toBe(6);
    expect(s.frame(20)).toBeNull();
    s.clockAt(6, false, 30);
    expect(s.frame(30)).toBeNull();
    expect(s.clockAt(6.1, false, 40)).toBe(true);
  });

  it('a view opened while the night passes sweeps from the clock it is first given', () => {
    const s = new NightSweep(NIGHT_SWEEP_MS);
    expect(s.clockAt(2, true, 0)).toBe(false);
    expect(s.frame(0)).toBeCloseTo(2, 9);
    expect(s.frame(NIGHT_SWEEP_MS)).toBe(6);
  });
});
