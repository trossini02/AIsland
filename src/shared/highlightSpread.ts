import type { Highlight } from './report';

/**
 * Picking highlights spread over the run (launch, 2026-11-21: the demo run's top highlights were all greetings and first
 * times from its first 2 minutes). A highlight near one already picked loses up to `crowd` points for each one near it:
 * all of them at the same moment, falling away with the square of the distance to nothing `window` seconds away (so, of
 * equal ones, the middle of a gap between two picks goes first); with `sameKind` it also loses that much for
 * each one of its kind already picked. Presentation only: no count or rate reads it. Deterministic: the same highlights
 * give the same pick, the earliest on a tie, then the first in the list.
 */
export interface SpreadRule { window: number; crowd: number; sameKind: number }

/** How much `h` loses beside those already picked. */
export function crowding(h: Pick<Highlight, 't' | 'kind'>, picked: readonly Pick<Highlight, 't' | 'kind'>[], rule: SpreadRule): number {
  let loss = 0;
  for (const p of picked) {
    const d = Math.abs(h.t - p.t);
    if (d < rule.window) loss += rule.crowd * (1 - d / rule.window) ** 2;
    if (p.kind === h.kind) loss += rule.sameKind;
  }
  return loss;
}

/** Where in `from` the one to take next is: the best score less its crowding by `picked`; -1 when `from` is empty. */
export function nextBest(from: readonly Highlight[], picked: readonly Highlight[], rule: SpreadRule): number {
  let best = -1;
  let bestValue = -Infinity;
  from.forEach((h, i) => {
    const value = h.score - crowding(h, picked, rule);
    if (best < 0 || value > bestValue + 1e-9 || (Math.abs(value - bestValue) <= 1e-9 && h.t < from[best].t)) {
      best = i;
      bestValue = value;
    }
  });
  return best;
}

/** A window for `n` picks among highlights spanning `span` seconds: an n-th of the span, or `least` seconds at the least. */
export const spreadWindow = (span: number, n: number, least: number): number => Math.max(least, n > 0 ? span / n : span);
