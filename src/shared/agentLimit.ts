/**
 * How many agents a run can have, and so how many houses its island has. A leaf module, importing nothing, so the island
 * generator and shared/goals read them without an import cycle through shared/config, which re-exports both (Task 3.3, from
 * Task 3.2's review).
 */

/** The most agents a run can have (R-OF3), and so New run's cap (Task 3.11). */
export const AGENT_LIMIT = 10;

/** How many houses a run with these agents has (Task 3.2, P1): one per agent, at least one, at most AGENT_LIMIT. */
export function homeCount(agents: readonly unknown[]): number {
  return Math.min(AGENT_LIMIT, Math.max(1, agents.length));
}
