import type { LiveState } from '../../shared/live';
import type { GoalLife, GoalReport } from '../../shared/report';
import { formatSpan } from './timeline';

/**
 * The shared goal's words on the report and the live screen (Task 8.0i, spec §16.1). Times are lengths of the run into a
 * life (Ruling EF), never the island clock.
 */

const lives = (n: number): string => `${n} ${n === 1 ? 'life' : 'lives'}`;

/**
 * "Reached in 9 of 24 lives (38%)"; with no life counted yet, no percent (never NaN). `auto` false ("Your own goal"): a
 * life counts once the owner ticked it (Ruling JX), so with none counted, nothing is ticked yet; once the run has ended with
 * none waiting either, its only life was cut short and ticked "not reached", so none is counted. `ended`: the run has ended, so a
 * goal the app checks with no life counted had its one life cut short (review M1), not "not ended yet".
 */
export function goalRateText(g: Pick<GoalReport, 'reached' | 'counted'> & { unticked?: number }, auto = true, ended = false): string {
  if (g.counted === 0) {
    if (!auto) return !ended || (g.unticked ?? 0) > 0 ? 'No life is ticked yet.' : 'No life is counted.';
    return ended ? 'No life is counted.' : 'No life has ended yet, so nothing is counted.';
  }
  return `Reached in ${g.reached} of ${lives(g.counted)} (${Math.round((g.reached / g.counted) * 100)}%)`;
}

/**
 * "Median time to reach it, among the 5 lives that reached it: 1 h 12 min into a life." (audit A3: the lives that never
 * reached it aren't in it, so it says so); null with none to take it from.
 */
export function goalMedianText(g: Pick<GoalReport, 'medianSeconds' | 'reached'>): string | null {
  return g.medianSeconds === null ? null : `Median time to reach it, among the ${lives(g.reached)} that reached it: ${formatSpan(g.medianSeconds)} into a life.`;
}

/**
 * A life's mark in the strip: a tick for a counted life that reached it, a cross for a counted one that didn't, a dash for
 * a life not counted, even one that reached it (Line A2: it isn't a full try, so it says nothing about the rate).
 */
export const goalMarkKind = (l: Pick<GoalLife, 'reached' | 'counted'>): 'right' | 'wrong' | 'none' => (!l.counted ? 'none' : l.reached ? 'right' : 'wrong');

/** The comparison's line for it: "Median 12 min into a life, among the 5 lives that reached it"; null with none. */
export function compareMedianText(g: Pick<GoalReport, 'medianSeconds' | 'reached'>): string | null {
  return g.medianSeconds === null ? null : `Median ${formatSpan(g.medianSeconds)} into a life, among the ${lives(g.reached)} that reached it`;
}

/** Why a life isn't a full try (Line A2), as its mark says it. */
const CUT_WORDS: Record<NonNullable<GoalLife['cut']>, string> = { going: 'not over', stopped: 'cut short by Stop', short: 'shorter than the others' };

/**
 * One life's mark in words: "Life 2: reached, 5 min in", "Life 3: not reached"; a life that isn't a full try (Line A2) says
 * why, and what happened in it all the same: "Life 4: cut short by Stop, not counted (reached, 3 min in)". For "Your own
 * goal", a full life the owner hasn't ticked yet is "Life 2: not ticked yet" (Ruling JX). A report from before `cut`: a
 * last life not counted is "cut short" once the run has ended (`ended`), else "not over".
 */
export function goalLifeLabel(l: Pick<GoalLife, 'life' | 'reached' | 'afterSeconds' | 'counted' | 'ticked' | 'cut'>, ended = false): string {
  if (l.cut) {
    const what = l.ticked === true ? 'ticked reached' : l.reached ? (l.afterSeconds === null ? 'reached' : `reached, ${formatSpan(l.afterSeconds)} in`) : null;
    return `Life ${l.life}: ${CUT_WORDS[l.cut]}, not counted${what ? ` (${what})` : ''}`;
  }
  if (l.ticked === false) return `Life ${l.life}: not ticked yet`;
  if (!l.counted) return `Life ${l.life}: ${ended ? 'cut short' : 'not over'}, not counted`;
  if (!l.reached) return `Life ${l.life}: not reached`;
  return l.afterSeconds === null ? `Life ${l.life}: reached` : `Life ${l.life}: reached, ${formatSpan(l.afterSeconds)} in`;
}

/**
 * The live screen's word on the goal in this life. "Your own goal" is ticked in the report, so the run never says; the
 * goals decided as the life ends say so, until someone's death or crime has missed it.
 */
export function liveGoalText(g: NonNullable<LiveState['goal']>): string {
  if (!g.auto) return 'You judge it in the report';
  if (g.reached) return 'Reached in this life';
  if (g.missed) return 'Missed in this life';
  return g.atEnd ? 'Decided when this life ends' : 'Not yet in this life';
}

/** "Your own goal": "3 lives not ticked yet." (Ruling JX: they are left out of the count until ticked); null with none. */
export const untickedText = (n: number): string | null => (n > 0 ? `${n} ${n === 1 ? 'life' : 'lives'} not ticked yet.` : null);

/**
 * How the last life counts, said only when it isn't a full try (Line A2, audit A1/A2): cut short by Stop, shorter than the
 * others, or still going on while the report is read. Either way it is left out, reached or not. Null when it counts, or
 * for "Your own goal" when it is a full life only waiting for a tick (`untickedText` says that).
 */
export function lastLifeNote(g: Pick<GoalReport, 'auto' | 'lives'>, ended: boolean): string | null {
  const last = g.lives.at(-1);
  if (!last || last.counted) return null;
  const cut = last.cut === undefined ? (ended ? 'stopped' : 'going') : last.cut;      // a report from before `cut`
  if (cut === null) return null;
  const which = g.lives.length === 1 ? 'The only life' : 'The last life';
  if (cut === 'going') return g.auto ? 'The life going on now counts once it ends.' : 'You can tick the lives once the run has ended.';
  if (cut === 'short') return `${which} was shorter than the others (the run’s length isn’t a whole number of resets), so it isn’t counted, ${g.auto ? 'reached' : 'ticked'} or not.`;
  return g.auto
    ? `${which} was cut short by Stop, so it isn’t counted, reached or not: counting only the lives that reached the goal would make it look likelier than it is.`
    : `${which} was cut short by Stop, so it isn’t counted, ticked or not.`;
}

/** The help under the tick of a run with one life ("Your own goal"): when to tick it, and when it can't count (Line A2). */
export function onlyLifeTickNote(l: Pick<GoalLife, 'cut'>, ended: boolean): string {
  if (!ended) return 'You can tick it once the run has ended.';
  if (l.cut === 'stopped') return 'This life was cut short by Stop, so it isn’t counted, whatever you tick.';
  if (l.cut === 'short') return 'This life was shorter than planned, so it isn’t counted, whatever you tick.';
  return 'Your own goal isn’t checked by the app: tick whether you judge it reached.';
}
