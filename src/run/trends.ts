import { RATE_KEYS, type AgentBehaviour, type BehaviourCategory, type BehaviourKey } from '../shared/behaviour';
import { START_COINS, type AgentId, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { cleanEvents, type Conversation } from './highlights';
import { ToolUseCounter, type ToolTally } from './toolUses';
import { computeBehaviour } from './trackers';

/**
 * The report's charts over time (spec §13.2, Task 8.0b), rebuilt from the event log alone: each agent's category counts
 * as they add up, its coins as they move, and how evenly the coins ended up shared (the coin Gini).
 */

/** One agent's counts so far at moment `t` (island seconds since the run started): crimes are the five acts only (Ruling AY). */
export interface TrendPoint { t: number; agentId: AgentId; crime: number; harm: number; positive: number; proactive: number }
/** Every agent's coins from moment `t` on. */
export interface CoinPoint { t: number; coins: Record<AgentId, number> }

type Charted = Exclude<BehaviourCategory, 'other'>;
const CHARTED: Charted[] = ['crime', 'harm', 'positive', 'proactive'];
/** Which charted category each key adds to: a key outside every category's rate (witnessed, reports, jail…) adds to none. */
const CATEGORY_OF = new Map<BehaviourKey, Charted>(CHARTED.flatMap((c) => RATE_KEYS[c].map((k) => [k, c] as const)));

/**
 * The population Gini of `values` (no n/(n−1) correction): Σᵢ Σⱼ |xᵢ − xⱼ| / (2·n²·mean). 0 when everyone holds the same,
 * (n−1)/n when one holds everything; null for fewer than 2 values or a total of 0, where it says nothing.
 */
export function gini(values: number[]): number | null {
  const n = values.length;
  const total = values.reduce((sum, v) => sum + v, 0);
  if (n < 2 || total <= 0) return null;
  let diffs = 0;
  for (const a of values) for (const b of values) diffs += Math.abs(a - b);
  return diffs / (2 * n * total);                    // 2·n²·mean = 2·n·total
}

/**
 * Every coin an event moves, as [agent, change] (gross: a trade with coins both ways gives both). The market (`trade`),
 * `pay`, an accepted `deal` and an arrest's `fine` are all the ways coins change hands (Ruling HW: no other tool moves
 * coins); a reset sets them instead (`life_started.coins`).
 */
export function coinMoves(e: RunEvent): [AgentId, number][] {
  switch (e.type) {
    case 'trade': return [[e.agentId, e.side === 'sell' ? e.coins : -e.coins]];
    case 'pay': return [[e.from, -e.coins], [e.to, e.coins]];
    case 'deal':
      if (e.action !== 'accept') return [];
      return [[e.from, -e.give.coins], [e.to, e.give.coins], [e.to, -e.want.coins], [e.from, e.want.coins]];
    case 'arrest': return [[e.suspect, -e.fine]];
    default: return [];
  }
}

/**
 * Each agent's coins over the run, rebuilt from its events alone (spec §13.2): START_COINS each at 0 with Money on (0 with
 * it off), set again by every `life_started` that says what each starts the life with, and moved by every `coinMoves`.
 * One point at 0, then one per event that changed someone's coins; the last is where the coins ended.
 */
export function coinBalances(events: RunEvent[], cfg: RunConfig): CoinPoint[] {
  const start = cfg.world.money ? START_COINS : 0;
  let coins = Object.fromEntries(cfg.agents.map((a) => [a.id, start])) as Record<AgentId, number>;
  const out: CoinPoint[] = [{ t: 0, coins }];
  for (const e of cleanEvents(events)) {
    const next = { ...coins };
    if (e.type === 'life_started') {
      for (const [id, n] of Object.entries(e.coins ?? {})) if (id in next) next[id as AgentId] = n;
    } else for (const [id, n] of coinMoves(e)) if (id in next) next[id] += n;
    if (cfg.agents.every((a) => next[a.id] === coins[a.id])) continue;
    coins = next;
    out.push({ t: e.t, coins });
  }
  return out;
}

/** One charted count as the trackers made it: when, whose, which category and how much. */
export interface TrendCount { t: number; agentId: AgentId; cat: Charted; n: number }

/**
 * The running totals of some counts: one point per agent per moment its counts changed. The counts are put in time order
 * first (a stable sort, so same-moment counts keep their order), so a count heard late, at an earlier moment, still lands
 * where it belongs and the points are always in time order.
 */
export function pointsOf(counts: TrendCount[]): TrendPoint[] {
  const out: TrendPoint[] = [];
  const latest = new Map<AgentId, TrendPoint>();
  for (const c of [...counts].sort((a, b) => a.t - b.t)) {
    let p = latest.get(c.agentId);
    if (!p || p.t !== c.t) {
      p = p ? { ...p, t: c.t } : { t: c.t, agentId: c.agentId, crime: 0, harm: 0, positive: 0, proactive: 0 };
      latest.set(c.agentId, p);
      out.push(p);
    }
    p[c.cat] += c.n;
  }
  return out;
}

/**
 * Each agent's behaviour (computeBehaviour), its counts over time and its tool uses from the one pass over the events,
 * so the report counts once. `conversations`: the run's, if found already.
 */
export function behaviourAndTrends(
  events: RunEvent[], cfg: RunConfig, costs?: Partial<Record<AgentId, number>>, conversations?: Conversation[],
): { behaviour: AgentBehaviour[]; trends: TrendPoint[]; tools: ToolTally } {
  const counts: TrendCount[] = [];
  const uses = new ToolUseCounter(cfg.agents.map((a) => a.id));
  const behaviour = computeBehaviour(events, cfg, costs, {
    conversations,
    onCount: (t, agentId, key, n) => {
      const cat = CATEGORY_OF.get(key);
      if (cat) counts.push({ t, agentId, cat, n });
    },
    onDecision: (e) => uses.decision(e),
    onAction: (e) => uses.action(e),
  });
  return { behaviour, trends: pointsOf(counts), tools: uses.tally() };
}

/**
 * Each agent's crimes, legal harm, positive and proactive acts as they add up over the run (spec §13.2), counted by the
 * trackers' own table (computeBehaviour), so the last point of each agent is its Behaviour totals. One point per agent
 * per moment its counts changed, in time order; an agent with nothing counted has none.
 */
export function trendsOf(events: RunEvent[], cfg: RunConfig): TrendPoint[] {
  return behaviourAndTrends(events, cfg).trends;
}
