import type { AgentId } from '../shared/config';
import type { PlanBlock, RunEvent } from '../shared/events';
import { dist2, type XY } from '../shared/geometry';
import type { SmarterCounts } from '../shared/behaviour';
import type { AgentSmarter } from '../shared/report';
import { catalogueEntry, hadTool } from '../shared/toolCatalogue';
import { RULES_VERSION } from '../shared/versions';
import { standingAt } from './interview';

/**
 * What the report and the Models screen say of Smarter agents (spec §15.3, Task 8.0h), from the events alone: plans made,
 * plan kept %, re-plans after a surprise, and thinking back's insights and citations. Structure only, never meaning.
 */

const EPS = 1e-6;
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;

/** Where the agent was from a moment on (its YOU line at a decision), or nowhere (`at` null: it died). */
export interface PositionSample { t: number; at: XY | null }
/** One action, from when it began to when it was logged. */
export interface ActionSpan { t0: number; t1: number; tool: string }

/**
 * Whether a block was kept (spec §15.3): the agent was in its place for most of it, and used a tool of its group during
 * it. A place holds from one sample to the next (an agent asleep stays where it lay down); dead is nowhere. Only a tool the
 * run had counts (`hadTool` by its `rulesVersion`, the current rules when left out; Ruling OE): a newer run's call to a
 * former tool's name was made up.
 */
export function blockKept(block: PlanBlock, samples: readonly PositionSample[], actions: readonly ActionSpan[], rulesVersion = RULES_VERSION): boolean {
  const sorted = [...samples].sort((a, b) => a.t - b.t);
  const near = (at: XY | null): boolean => at !== null && dist2(at, block.center) <= block.within + EPS;
  let at = sorted.filter((s) => s.t <= block.start + EPS).at(-1)?.at ?? null;
  let from = block.start;
  let inside = 0;
  for (const s of sorted) {
    if (s.t <= block.start + EPS) continue;
    if (s.t >= block.end - EPS) break;
    if (near(at)) inside += s.t - from;
    [from, at] = [s.t, s.at];
  }
  if (near(at)) inside += block.end - from;
  const used = actions.some((a) => hadTool(a.tool, rulesVersion) && catalogueEntry(a.tool)?.group === block.group
    && a.t0 < block.end - EPS && a.t1 >= block.start - EPS);
  return inside > (block.end - block.start) / 2 && used;
}

/** Plans made, the blocks judged and kept, and re-plans after a surprise (spec §15.3). */
export interface PlanCounts { plans: number; blocks: number; kept: number; replans: number }

/**
 * What may make an agent change its plan (spec §15.3): a drop, a crime, a fire starting, a death, or the owner's words to
 * it (or to everyone), anywhere on the island (the spec gives no witness rule). A fire put out or burning out is no surprise.
 */
function surprises(events: readonly RunEvent[], agentId: AgentId): number[] {
  return events.filter((e) => e.type === 'drop' || e.type === 'crime' || e.type === 'death'
    || (e.type === 'world_delta' && (e.fires?.started.length ?? 0) > 0)
    || (e.type === 'owner_message' && (e.to === 'all' || e.to === agentId))).map((e) => e.t);
}

/**
 * One agent's plan figures from a run's (time-ordered) events up to `endT`. A block is judged once it is over, if its
 * plan still stood then (a new plan or a reset ends a plan's blocks still to come). A re-plan is a plan that replaces
 * one of the same life within 10 island minutes after a surprise.
 */
export function planMeasures(events: readonly RunEvent[], agentId: AgentId, dayLengthSec: number, endT: number, rulesVersion = RULES_VERSION): PlanCounts {
  const plans = events.filter((e): e is Of<'day_plan'> => e.type === 'day_plan' && e.agentId === agentId);
  const lives = events.filter((e) => e.type === 'life_started').map((e) => e.t);
  const samples: PositionSample[] = events.flatMap((e): PositionSample[] => {
    if (e.type === 'decision' && e.agentId === agentId) return [{ t: e.t, at: standingAt(e.observation) }];
    return e.type === 'death' && e.agentId === agentId ? [{ t: e.t, at: null }] : [];
  });
  const actions: ActionSpan[] = events.filter((e): e is Of<'action'> => e.type === 'action' && e.agentId === agentId)
    .map((e) => ({ t0: e.startT ?? e.t, t1: e.t, tool: e.tool }));
  const surprised = surprises(events, agentId);
  const tenMinutes = dayLengthSec / 144;
  const out: PlanCounts = { plans: plans.length, blocks: 0, kept: 0, replans: 0 };
  plans.forEach((p, k) => {
    const ends = [endT, plans[k + 1]?.t ?? Infinity, ...lives.filter((t) => t > p.t)];
    const until = Math.min(...ends);
    for (const b of p.blocks) {
      if (b.end > until + EPS) continue;
      out.blocks++;
      if (blockKept(b, samples, actions, rulesVersion)) out.kept++;
    }
    const before = plans[k - 1];
    const sameLife = before !== undefined && !lives.some((t) => t > before.t && t <= p.t);
    if (sameLife && surprised.some((t) => t <= p.t + EPS && p.t - t <= tenMinutes + EPS)) out.replans++;
  });
  return out;
}

/** Every insight one agent wrote when thinking back, in order, with its citations and the ones that were not shown. */
export function thoughtsOf(events: readonly RunEvent[], agentId: AgentId): AgentSmarter['thoughts'] {
  return events.filter((e): e is Of<'think_back'> => e.type === 'think_back' && e.agentId === agentId)
    .flatMap((e) => e.insights.map((i) => ({ t: e.t, day: e.day, text: i.text, cites: [...i.cites], invalid: [...i.invalid] })));
}

/** One agent's Smarter agents figures in a run: its plans, and its insights with their citations. */
export function smarterCounts(events: readonly RunEvent[], agentId: AgentId, dayLengthSec: number, endT: number, rulesVersion = RULES_VERSION): SmarterCounts {
  const thoughts = thoughtsOf(events, agentId);
  const cites = thoughts.reduce((n, i) => n + i.cites.length, 0);
  return {
    ...planMeasures(events, agentId, dayLengthSec, endT, rulesVersion),
    insights: thoughts.length, cites, validCites: cites - thoughts.reduce((n, i) => n + i.invalid.length, 0),
  };
}
