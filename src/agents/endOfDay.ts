import type { ToolDef } from '../sim/tools/registry';
import { OUTPUT_TOKENS } from './providers/types';

/**
 * The end of an agent's day (Stage 2 Task 2.6, R-OF5): as it falls asleep at night it is asked once more, and its answer
 * may only use these tools, in this order (Task 4.4's note_about only with more than one agent). One call per agent per
 * night, whatever the Smarter switch says; then it is not asked until it wakes.
 */
export const END_OF_DAY_TOOLS = ['write_notebook', 'plan_day', 'note_about'] as const;

/** The agent's own tools named in END_OF_DAY_TOOLS, in that list's order: only those it has (Ruling GB). */
export function endOfDayTools(tools: readonly ToolDef[]): ToolDef[] {
  return END_OF_DAY_TOOLS.flatMap((name) => tools.filter((t) => t.name === name));
}

/**
 * What an end-of-day answer may write (whole-branch review agents I3): its largest legal answer (the longest thought kept,
 * a whole notebook written over, a plan of every block and a full note, as escaped JSON) counted at 2.6 characters a token,
 * the most any model measured spends, with a little spare; thinking adds the room it adds to every turn (OUTPUT_TOKENS).
 * Billed only if written, and the same for every model. Other turns keep OUTPUT_TOKENS.
 */
export const END_OF_DAY_OUTPUT_TOKENS = {
  off: 3600, low: 3600 + (OUTPUT_TOKENS.low - OUTPUT_TOKENS.off), medium: 3600 + (OUTPUT_TOKENS.medium - OUTPUT_TOKENS.off),
} as const;

/** What the block of an end-of-day observation starts with: the fake model, and anyone reading a log, can find it by it. */
export const END_OF_DAY_HEADING = 'END OF THE DAY:';

/** The block after the usual observation of an end-of-day call; `names`: the tools it may use now. */
export function endOfDayBlock(names: readonly string[]): string {
  return `${END_OF_DAY_HEADING} You are lying down to sleep. Look back on your day and think about tomorrow. Now you can only use ${names.join(', ')}. Then you sleep until morning, unless something wakes you.`;
}

/**
 * The result line of a call to any other tool in an end-of-day answer: it is not done, and the line waits for the
 * agent's next observation, the morning's, so it reads in the past.
 */
export function endOfDayRefusal(names: readonly string[]): string {
  return `You were lying down to sleep, so you could only use ${names.join(', ')}.`;
}
