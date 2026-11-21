/**
 * Uncertainty for the shares the report and the Models screen show (Line A2). Textbook methods only.
 */

/** The 97.5th percentile of the standard normal: a two-sided 95% interval. */
export const Z95 = 1.959963984540054;

/**
 * The Wilson score interval for a share of x out of n (Wilson 1927; R's prop.test(x, n, correct = FALSE)$conf.int, scipy's
 * binomtest(x, n).proportion_ci(method = 'wilson')), 95% by default. It stays inside 0..1 and behaves at 0 of n and n of
 * n, where the simple ± formula doesn't. Null with n = 0: no share, no interval. It treats the n tries as independent,
 * which lives in one run are not quite (see experiments.ts linkedText).
 */
export function wilson(x: number, n: number, z = Z95): { low: number; high: number } | null {
  if (![x, n].every((v) => Number.isInteger(v) && v >= 0) || x > n) throw new RangeError('wilson needs whole counts, x at most n.');
  if (n === 0) return null;
  const p = x / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { low: x === 0 ? 0 : Math.max(0, centre - half), high: x === n ? 1 : Math.min(1, centre + half) };
}
