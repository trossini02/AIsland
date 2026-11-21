import type { AgentId } from '../shared/config';
import { oneLine } from '../shared/text';
import type { World } from './world';

/** Untrusted text on one line: every whitespace run (newlines too) becomes one space (the shared rule, review M4). */
export { oneLine };

/**
 * A place's name as a sentence names it (whole-branch review tools M1): "the pond", but a home's place name ("home 4") alone,
 * as the prompt's "Your home is home 4" has it: never "the home 4".
 */
export const placeWords = (name: string): string => (/^home \d+$/.test(name) ? name : `the ${name}`);

/**
 * Whose a thing is, as `viewer` is told it after the thing's name (spec §11.3, Ruling CH): " (yours)", " (Blue's)" (the
 * owner's name on one line), or '' for nobody's. The one wording for items, homes, garden plots and what a chest holds,
 * in the observation and in every tool.
 */
export function ownerMark(w: World, owner: AgentId | null, viewer: AgentId): string {
  if (owner === null) return '';
  if (owner === viewer) return ' (yours)';
  return ` (${oneLine(w.agents.get(owner)?.name ?? 'someone else')}'s)`;
}
