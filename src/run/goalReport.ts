import type { RunConfig } from '../shared/config';
import type { RunEvent, RunMeta } from '../shared/events';
import { goalDef, goalParagraph, goalText } from '../shared/goals';
import type { GoalLife, GoalReport } from '../shared/report';

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;

/** A reset this many run seconds late (it waits for a pending round to land) still leaves a full life after it. */
const LATE_RESET_S = 120;

/**
 * Why the last life isn't a full try (Line A2, audit A1/A2), or null when it is: 'going' while the run can go on, 'stopped'
 * when Stop cut it short, 'short' when the run finished before the life had its planned length (a reset period, or the
 * whole run with no resets). Resets fall on the reset period's grid (the controller's lastResetT), so the life's planned
 * end is its slot on that grid plus one period. A run that ended early because everyone was gone for good finished its
 * last life: nothing more could happen in it.
 */
function lastLifeCut(cfg: RunConfig, status: RunMeta['status'], t0: number): GoalLife['cut'] {
  if (status === 'stopped') return 'stopped';
  if (status !== 'finished') return 'going';
  if (cfg.lengthHours === null) return null;
  const length = cfg.lengthHours * 3600;
  const period = cfg.resetEveryHours !== null && cfg.resetEveryHours > 0 ? cfg.resetEveryHours * 3600 : length;
  const slot = Math.floor((t0 + LATE_RESET_S) / period) * period;
  return slot + period <= length + 1e-6 ? null : 'short';
}

/** Each life's number and start, from the life_started events (life 1 starts at 0 if the log has no event for it). */
export function lifeBounds(evs: RunEvent[]): { life: number; t0: number }[] {
  const starts = evs.filter((e): e is Of<'life_started'> => e.type === 'life_started').map((s) => ({ life: s.life, t0: s.t }));
  return starts.length && starts[0].life === 1 ? starts : [{ life: 1, t0: 0 }, ...starts];
}

const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const v = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
};

/**
 * The shared goal, life by life (Task 8.0i, spec §16.1), from the log alone: each life's `goal` event, bucketed by its own
 * `life` (a reset's events share its moment), or for "Your own goal" the owner's latest tick of that life. Each life is one
 * try, and only a full try counts (Line A2, audit A1/A2): a life that ended at a reset, and the last life when the run
 * finished and that life had the whole planned length. A last life still going, cut short by Stop, or shorter than the
 * others (the run's length isn't a whole number of resets) is left out, reached or not (`cut` says which), since counting
 * only its successes would push the rate up and a shorter life is a different try. For "Your own goal" a full life counts
 * only once the owner ticked it, reached or not: one not ticked yet is unknown, not missed (Ruling JX), and `unticked` counts
 * the full lives waiting for a tick. The median time is over the counted lives that reached it. Null with no goal.
 */
export function goalOf(evs: RunEvent[], cfg: RunConfig, status: RunMeta['status'], simSeconds: number): GoalReport | null {
  const goal = cfg.goal ?? null;
  if (goal === null) return null;
  const def = goalDef(goal.id);
  const reachedAt = new Map<number, number>();
  const ticked = new Map<number, boolean>();
  for (const e of evs) {
    if (e.type !== 'goal') continue;
    if (e.action === 'reached' && def.auto && !reachedAt.has(e.life)) reachedAt.set(e.life, e.t);
    if (e.action === 'owner_mark' && !def.auto) ticked.set(e.life, e.reached);
  }
  const bounds = lifeBounds(evs);
  const lives = bounds.map((b, i): GoalLife => {
    const last = i === bounds.length - 1;
    const t1 = last ? Math.max(b.t0, simSeconds) : bounds[i + 1].t0;
    const at = reachedAt.get(b.life);
    const tick = ticked.get(b.life);
    const reached = def.auto ? at !== undefined : tick === true;
    const cut = last ? lastLifeCut(cfg, status, b.t0) : null;
    const life = { life: b.life, t0: b.t0, t1, reached, afterSeconds: at !== undefined ? at - b.t0 : null, cut };
    if (def.auto) return { ...life, counted: cut === null };
    return { ...life, counted: cut === null && tick !== undefined, ticked: tick !== undefined };
  });
  const unticked = def.auto ? 0 : lives.filter((l) => l.cut === null && l.ticked === false).length;
  const counted = lives.filter((l) => l.counted);
  const times = def.atEnd ? [] : counted.flatMap((l) => (l.reached && l.afterSeconds !== null ? [l.afterSeconds] : []));
  return {
    goal: { ...goal }, text: goalText(goal), paragraph: goalParagraph(cfg) ?? '', auto: def.auto, lives,
    reached: counted.filter((l) => l.reached).length, counted: counted.length, medianSeconds: median(times), unticked,
  };
}
