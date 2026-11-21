import type { SimClock } from '../sim/clock';
import type { CallEntry } from './calls';

/** How often the agents were asked (Task 2.1): what scripts/measure-calls.ts prints, before and after the new turns. */
export interface CallCounts {
  /** Island days the calls span: the last call's island time over the day's length. */
  islandDays: number;
  total: number;
  /** Calls per agent per island day. */
  perAgentPerDay: number;
  /** Calls whose island time falls outside bedtime (06:00 to 18:59), and inside it (19:00 to 05:59). */
  day: number;
  bedtime: number;
  byPurpose: Record<string, number>;
}

export function countCalls(calls: readonly CallEntry[], clock: SimClock, agents: number): CallCounts {
  let day = 0, bedtime = 0, last = 0;
  const byPurpose: Record<string, number> = {};
  for (const c of calls) {
    if (clock.inBedtime(c.t)) bedtime++; else day++;
    byPurpose[c.purpose] = (byPurpose[c.purpose] ?? 0) + 1;
    last = Math.max(last, c.t);
  }
  const islandDays = last / clock.dayLengthSec;
  return { islandDays, total: calls.length, perAgentPerDay: islandDays > 0 && agents > 0 ? calls.length / agents / islandDays : 0, day, bedtime, byPurpose };
}
