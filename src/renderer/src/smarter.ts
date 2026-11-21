import type { LiveState } from '../../shared/live';
import type { Report } from '../../shared/report';

/** Smarter agents' parts as the report and the setup name them (Task 8.0h, Ruling FG). */
export const SMARTER_PART_NAMES = { dayPlans: 'Day plans', thinkBack: 'Thinking back', remember: 'Remembering' } as const;

/** The parts a run had on, in the setup's order: what the report header's tag lists. */
export function smarterParts(tag: NonNullable<Report['smarter']>): string[] {
  return (['dayPlans', 'thinkBack', 'remember'] as const).filter((p) => tag[p]).map((p) => SMARTER_PART_NAMES[p]);
}

/** "2 of 3 (67%)", or null when there is nothing to count (no block judged, no citation): shown as "none". */
export function shareText(part: number, of: number): string | null {
  return of > 0 ? `${part} of ${of} (${Math.round((part / of) * 100)}%)` : null;
}

/** "Red", "Red and Blue", "Red, Blue and Green". */
function joinNames(names: string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The live top bar's status line while the run goes: island time waits for the models still thinking, those looking back
 * on their day as they fall asleep (their end-of-day call, Task 2.6) said apart; nothing otherwise.
 */
export function waitingLine(live: Pick<LiveState, 'agents' | 'status'>): string {
  if (live.status !== 'running') return '';
  const waiting = live.agents.filter((a) => a.waiting && a.alive);
  const back = waiting.filter((a) => a.thinkingBack).map((a) => a.name);
  if (back.length > 0) return `Island time waits while ${joinNames(back)} ${back.length === 1 ? 'looks' : 'look'} back on the day…`;
  return waiting.length > 0 ? `Waiting for ${joinNames(waiting.map((a) => a.name))} to think…` : '';
}
