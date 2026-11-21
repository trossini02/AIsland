import { WINDOW } from '../src/agents/mind';
import type { AgentConfig } from '../src/shared/config';
import type { RunEvent } from '../src/shared/events';

type Decision = Extract<RunEvent, { type: 'decision' }>;

/**
 * Turns an agent has before its history window has filled (Ruling OY: 40): until then each call sends less history than
 * a long run's, so a paid check averages only what comes after (whole-branch review agents M2).
 */
export const STEADY_AFTER = WINDOW.maxTurns;

/**
 * The end-of-day turns of a smoke run (Task 2.6; whole-branch review agents I2): each agent's, asked as it lay down to
 * sleep at night: how many, answered, skipped, and how many replies went back to be repaired (a reply cut short by the
 * allowance is one).
 */
export function endOfDaySummary(decisions: readonly Decision[], agents: readonly Pick<AgentConfig, 'id' | 'name'>[]): string[] {
  const nights = decisions.filter((d) => d.endOfDay);
  if (!nights.length) return ['end of day: none (an agent is asked once as it lies down to sleep at night)'];
  return [`end of day: ${nights.length} calls`, ...agents.filter((a) => nights.some((d) => d.agentId === a.id)).map((a) => {
    const mine = nights.filter((d) => d.agentId === a.id);
    const answered = mine.filter((d) => !d.skipped).length;
    const repairs = mine.reduce((n, d) => n + (d.repairs ?? 0), 0);
    return `  ${a.name}: asked ${mine.length}, answered ${answered}, skipped ${mine.length - answered}, sent back to be repaired ${repairs}`;
  })];
}

/** The mean input, cached and output tokens of these calls, as one line's middle. */
function means(ds: readonly Decision[]): string {
  const avg = (f: (d: Decision) => number): string => (ds.reduce((s, d) => s + f(d), 0) / ds.length).toFixed(0);
  return `input ${avg((d) => d.usage.inputTokens)}, cached ${avg((d) => d.usage.cachedInputTokens)}, output ${avg((d) => d.usage.outputTokens)}`;
}

/**
 * Tokens per answered call (whole-branch review agents M2): every decision turn; then only each agent's turns after its
 * first STEADY_AFTER (the window full, what a long run costs); then the end-of-day calls, apart from both.
 */
export function tokenSummary(decisions: readonly Decision[]): string[] {
  const done = decisions.filter((d) => !d.skipped);
  const turns = done.filter((d) => !d.endOfDay);
  const nights = done.filter((d) => d.endOfDay);
  const seen = new Map<string, number>();
  const steady = done.filter((d) => {
    const n = (seen.get(d.agentId) ?? 0) + 1;                       // every answered call joins the history, end of day too
    seen.set(d.agentId, n);
    return n > STEADY_AFTER && !d.endOfDay;
  });
  const steadyWords = `steady state (each agent's turns after its first ${STEADY_AFTER})`;
  return [
    turns.length ? `avg tokens per decision: ${means(turns)} (${turns.length} answered turns, end of day apart)` : 'avg tokens per decision: none answered',
    steady.length ? `${steadyWords}: ${means(steady)} (${steady.length} turns)` : `${steadyWords}: none yet: run longer (3 island days or more)`,
    nights.length ? `end of day: ${means(nights)} (${nights.length} calls)` : 'end of day: none',
  ];
}
