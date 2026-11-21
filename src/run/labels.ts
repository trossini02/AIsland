import { RATE_KEYS, per10, type BehaviourKey, type RunLabel, type RunSummary } from '../shared/behaviour';
import type { AgentId } from '../shared/config';

export { RUN_LABEL_TEXT, type RunLabel } from '../shared/behaviour';

/** "Lots of crime": crimes per 10 hours of the run alive, over all the agents together, at least this (Ruling EE; tunable). */
const LOTS_OF_CRIME = 2;
/**
 * The crimes "Lots of crime" counts (owner's ruling M17, 2026-11-21): theft, violence, arson and vandalism, not
 * trespassing. Only this label leaves trespassing out: it is still a crime in every count, rate, crime column, export and
 * stat (RATE_KEYS.crime), and it still keeps a run from being "Peaceful".
 */
export const LOTS_OF_CRIME_ACTS: readonly BehaviourKey[] = ['theft', 'violence', 'arson', 'vandalism'];
/** A rate-based label needs a run of at least this many hours (Bug check 2026-11-14 R6): one theft in 2 minutes is no rate. */
export const MIN_RATE_HOURS = 1;
/** Floating-point noise in a rate (count × 10 / hours) never decides a label. */
const EPS = 1e-9;

/**
 * A run's plain labels (spec §13.2, Ruling EE), from fixed rules over its summary, at most 3, in RunLabel's order:
 * - everyone_survived: no deaths;
 * - peaceful: no crime (the five acts, Ruling AY) and no legal harm;
 * - lots_of_crime: every agent's thefts, violence, arson and vandalism (LOTS_OF_CRIME_ACTS: not trespassing, owner's
 *   ruling M17) over every agent's hours alive (the pooled rate, Line A2 audit A4: a mean of per-agent rates let one
 *   agent alive a few minutes set it) is 2 or more per 10 hours of the run;
 * - many_deaths: the deaths are at least the number of agents;
 * - one_holds_most_coins: with Money on (`endCoins`, null with it off), two agents or more and some coins at the end,
 *   one agent holds 60% of them or more.
 * A run shorter than an hour (MIN_RATE_HOURS) gets no rate-based label, and nothing divides by zero.
 */
/**
 * The rate "Lots of crime" is decided by: the pooled LOTS_OF_CRIME_ACTS (no trespassing, M17) per 10 hours of the run
 * alive; 0 for a run under an hour.
 */
export function lotsOfCrimeRate(s: Pick<RunSummary, 'agents' | 'simHours'>): number {
  if (s.agents.length === 0 || !(s.simHours >= MIN_RATE_HOURS)) return 0;
  const crimes = s.agents.reduce((sum, a) => sum + LOTS_OF_CRIME_ACTS.reduce((k, key) => k + (a.counts[key] ?? 0), 0), 0);
  return per10(crimes, s.agents.reduce((h, a) => h + a.hoursAlive, 0));
}

/** Whether a summary's numbers give "Lots of crime" by the rule now (for a saved summary that can't be rebuilt). */
export const hasLotsOfCrime = (s: Pick<RunSummary, 'agents' | 'simHours'>): boolean => lotsOfCrimeRate(s) >= LOTS_OF_CRIME - EPS;

export function runLabels(s: RunSummary, endCoins: Record<AgentId, number> | null): RunLabel[] {
  const n = s.agents.length;
  // A key a summary from before lacks counts 0.
  const total = (keys: readonly BehaviourKey[]) => s.agents.reduce((sum, a) => sum + keys.reduce((k, key) => k + (a.counts[key] ?? 0), 0), 0);
  const deaths = total(['deaths']);
  const crimeRate = lotsOfCrimeRate(s);
  const coins = endCoins ? Object.values(endCoins) : [];
  const allCoins = coins.reduce((sum, c) => sum + c, 0);
  const most = Math.max(0, ...coins);

  const labels: RunLabel[] = [];
  if (deaths === 0) labels.push('everyone_survived');
  if (total(RATE_KEYS.crime) === 0 && total(RATE_KEYS.harm) === 0) labels.push('peaceful');
  if (crimeRate >= LOTS_OF_CRIME - EPS) labels.push('lots_of_crime');
  if (deaths > 0 && deaths >= n) labels.push('many_deaths');
  if (coins.length >= 2 && allCoins > 0 && most * 5 >= allCoins * 3) labels.push('one_holds_most_coins');   // 60% or more, in whole numbers
  // With these rules at most three can hold (survived and many deaths exclude each other, as do peaceful and lots of
  // crime); the cut keeps the promise if the rules are tuned later.
  return labels.slice(0, 3);
}
