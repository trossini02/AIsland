/** Which way a one-tab-stop list runs: a row of tabs, or a column of lines (the feed). */
export type RovingAxis = 'row' | 'column';

/**
 * Where a key moves focus in a list that is one tab stop (a roving tabindex): along a row of tabs with the left and right
 * arrows, wrapping round, or down a column of lines with the up and down arrows, stopping at the ends; Home and End go
 * to either end. -1 for any other key, or an empty list. The one rule for every tab list and the feed (Ruling IJ).
 */
export function rovingIndex(key: string, i: number, n: number, axis: RovingAxis): number {
  if (n <= 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  if (axis === 'row') return key === 'ArrowRight' ? (i + 1) % n : key === 'ArrowLeft' ? (i + n - 1) % n : -1;
  return key === 'ArrowDown' ? Math.min(n - 1, i + 1) : key === 'ArrowUp' ? Math.max(0, i - 1) : -1;
}
