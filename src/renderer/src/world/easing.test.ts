import { describe, expect, it } from 'vitest';
import { cubicBezier, easeInOut, easeOut } from './easing';

// Task 8.0d fix round 1 (review minor 3): one cubic-Bézier solver for the face's ease and the Looks preview's turn.

describe('cubicBezier', () => {
  it('runs from 0 to 1 and never goes back', () => {
    for (const f of [easeOut, easeInOut, cubicBezier(0.25, 0.1, 0.25, 1)]) {
      expect(f(0)).toBeCloseTo(0, 6);
      expect(f(1)).toBeCloseTo(1, 6);
      let last = -1;
      for (let t = 0; t <= 1; t += 0.01) {
        const v = f(t);
        expect(v).toBeGreaterThanOrEqual(last - 1e-9);
        last = v;
      }
    }
  });

  it('the strong ease-out is well past half way at a quarter of the time; the strong ease-in-out starts and ends slowly', () => {
    expect(easeOut(0.25)).toBeGreaterThan(0.75);
    expect(easeInOut(0.1)).toBeLessThan(0.05);
    expect(easeInOut(0.9)).toBeGreaterThan(0.95);
  });

  it('the Looks preview turns exactly as before the move (its own solver, Task 8.0c)', () => {
    const before = (t: number): number => {
      const bez = (a: number, b: number, s: number): number => 3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
      let lo = 0, hi = 1;
      for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (bez(0.77, 0.175, mid) < t) lo = mid; else hi = mid; }
      return bez(0, 1, (lo + hi) / 2);
    };
    for (let t = 0; t <= 1; t += 0.05) expect(easeInOut(t)).toBeCloseTo(before(t), 12);
  });

  it('a straight line is the identity', () => {
    const linear = cubicBezier(1 / 3, 1 / 3, 2 / 3, 2 / 3);
    for (const t of [0.1, 0.37, 0.8]) expect(linear(t)).toBeCloseTo(t, 5);
  });
});
