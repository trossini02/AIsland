import type { AgentId } from '../../shared/config';
import { nextBest, spreadWindow, type SpreadRule } from '../../shared/highlightSpread';
import type { Highlight } from '../../shared/report';

/** How many highlights the report shows before "Show all". */
export const TOP_HIGHLIGHTS = 8;

/**
 * How the top few are spread (launch, 2026-11-21): one within a 2·TOP_HIGHLIGHTS-th of the highlights' span of one already
 * shown loses up to `crowd` points, and each one of its kind already shown costs `sameKind`, so the top few tell the
 * whole run, not its first minutes, and no one kind fills them. Never under a minute's window.
 */
export const TOP_SPREAD: Omit<SpreadRule, 'window'> = { crowd: 30, sameKind: 8 };
const LEAST_WINDOW = 60;

const byTime = (a: Highlight, b: Highlight): number => a.t - b.t;

export interface ArrangedHighlights {
  /** The ones that matter most, up to TOP_HIGHLIGHTS, in time order, so they still read as a story. */
  top: Highlight[];
  /** Every highlight but the first times, in time order: what "Show all" lists. */
  all: Highlight[];
  /** The first times, one fold per agent (in `order`; one with no agent last), each in time order. */
  firsts: { agentId: AgentId | null; items: Highlight[] }[];
}

/**
 * The top few highlights: one at a time, the best by the builder's score (src/run/highlights.ts: deaths and crimes first,
 * then couples, forgiving, songs, trades and the like, routine ones last) less its crowding by those already taken
 * (TOP_SPREAD), the earliest on a tie. A report from before the launch's story moments scores by kind alone, and still
 * spreads.
 */
export function topHighlights(main: readonly Highlight[], top = TOP_HIGHLIGHTS): Highlight[] {
  if (main.length === 0) return [];
  const ts = main.map((h) => h.t);
  const rule: SpreadRule = { ...TOP_SPREAD, window: spreadWindow(Math.max(...ts) - Math.min(...ts), 2 * top, LEAST_WINDOW) };
  const left = [...main];
  const picked: Highlight[] = [];
  while (picked.length < top && left.length > 0) picked.push(left.splice(nextBest(left, picked, rule), 1)[0]);
  return picked.sort(byTime);
}

/**
 * The report's highlights as it shows them: the top few (topHighlights), and the first times apart, by agent. Nothing is
 * dropped: every highlight is in `all` or in a fold.
 */
export function arrangeHighlights(highlights: readonly Highlight[], order: readonly AgentId[] = [], top = TOP_HIGHLIGHTS): ArrangedHighlights {
  const main = highlights.filter((h) => h.kind !== 'first');
  const groups = new Map<AgentId | null, Highlight[]>();
  for (const h of highlights) {
    if (h.kind !== 'first') continue;
    const who = h.agentIds[0] ?? null;
    groups.set(who, [...(groups.get(who) ?? []), h]);
  }
  const at = (id: AgentId | null): number => {
    if (id === null) return Number.MAX_SAFE_INTEGER;
    const i = order.indexOf(id);
    return i < 0 ? order.length : i;
  };
  return {
    top: topHighlights(main, top),
    all: [...main].sort(byTime),
    firsts: [...groups.entries()].sort(([a], [b]) => at(a) - at(b)).map(([agentId, items]) => ({ agentId, items: [...items].sort(byTime) })),
  };
}
