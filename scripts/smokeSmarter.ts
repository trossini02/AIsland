import type { RunConfig } from '../src/shared/config';
import type { RunEvent } from '../src/shared/events';
import { smarterCounts } from '../src/run/smarterReport';

const PARTS = [['dayPlans', 'day plans'], ['remember', 'remembering']] as const;

/**
 * Smarter agents in a smoke run (Task 8.0hB), from its events alone and with the report's own measures (smarterCounts):
 * the parts that were on, and each agent's plans, kept blocks and re-plans. Thinking back is retired (Ruling LG): no new
 * run has it, so nothing of it is said (whole-branch review agents I2); the end-of-day turns are `endOfDaySummary`'s.
 */
export function smarterSummary(events: RunEvent[], cfg: RunConfig, endT: number): string[] {
  const s = cfg.world.smarter;
  if (!s?.on) return ['smarter agents: off'];
  const lines = [`smarter agents: on (${PARTS.filter(([k]) => s[k]).map(([, words]) => words).join(', ')})`];
  for (const a of cfg.agents) {
    const c = smarterCounts(events, a.id, cfg.dayLengthMinutes * 60, endT, cfg.rulesVersion);
    lines.push(`  ${a.name}: plans ${c.plans}, blocks judged ${c.blocks}, kept ${c.kept}, re-plans ${c.replans}`);
  }
  return lines;
}
