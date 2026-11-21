import { describe, expect, it } from 'vitest';
import { wilson } from './stats';

// Line A2: the Wilson score interval for a share, x of n (Wilson 1927; the interval R's prop.test gives without its
// continuity correction). Reference values from scipy 1.18 (scipy.stats.binomtest(x, n).proportion_ci(0.95, 'wilson')).
const SCIPY: [number, number, number, number][] = [
  [9, 24, 0.2115936756, 0.5729003756],
  [4, 24, 0.0667867633, 0.3585307065],
  [38, 100, 0.2909759925, 0.4779024470],
  [1, 20, 0.0088814488, 0.2361311934],
  [0, 10, 0, 0.2775327999],
  [10, 10, 0.7224672001, 1],
  [1, 1, 0.2065493144, 1],
  [0, 1, 0, 0.7934506856],
];

describe('wilson (95%)', () => {
  it('matches scipy to 1e-9, including 0 of n and n of n', () => {
    for (const [x, n, low, high] of SCIPY) {
      const ci = wilson(x, n)!;
      expect(Math.abs(ci.low - low), `${x}/${n} low`).toBeLessThan(1e-9);
      expect(Math.abs(ci.high - high), `${x}/${n} high`).toBeLessThan(1e-9);
    }
  });

  it('is exactly 0 or 1 at the ends, and holds the share', () => {
    expect(wilson(0, 10)!.low).toBe(0);
    expect(wilson(10, 10)!.high).toBe(1);
    for (const [x, n] of [[3, 7], [50, 51], [1, 1000]]) {
      const ci = wilson(x, n)!;
      expect(ci.low).toBeLessThanOrEqual(x / n);
      expect(ci.high).toBeGreaterThanOrEqual(x / n);
    }
  });

  it('has none with nothing counted, and refuses what is no count', () => {
    expect(wilson(0, 0)).toBeNull();
    expect(() => wilson(3, 2)).toThrow(RangeError);
    expect(() => wilson(1.5, 4)).toThrow(RangeError);
  });
});
