import type { AgentBody } from '../shared/entities';
import { dist2, type XY } from '../shared/geometry';
import type { World } from './world';

// Ruling GH: the one place that decides whether an agent is in sight, and the one by-name agent lookup.

/** Hiding (Task 7.2): a hider is seen only by agents within `seenWithin` m; its cover must be within `coverWithin` m. */
export const HIDE = { seenWithin: 4, coverWithin: 2 };

/** True when `other` is hiding (anim `crouch`) further than HIDE.seenWithin from `viewer`. */
export function hiddenFrom(viewer: XY, other: AgentBody): boolean {
  return other.anim === 'crouch' && dist2(viewer, other.pos) > HIDE.seenWithin;
}

/** Metres of extra sight while up a tree (Task 7.3's climb_tree). */
export const TREE_VIEW_BONUS = 15;

/** How far this agent sees now: the island's sight range (night, fog, a storm), and TREE_VIEW_BONUS more up a tree. */
export function sightOf(w: World, a: AgentBody): number {
  return w.clock.sightRange() + (a.upIn ? TREE_VIEW_BONUS : 0);
}

/**
 * Whether `other` is in sight from `viewer`: within the viewer's own sight (sightOf: farther up a tree, Ruling GO) and not
 * hiding from it (Ruling GH). The one test for an agent being in sight: YOU SEE, look_around, examine, follow, look_at and
 * every line others see an agent's act by (Sightings.post) ask it. Crime witnesses and zombies never ask (Rulings CS,
 * DG): hiding fools neither.
 */
export function inSight(w: World, viewer: AgentBody, other: AgentBody): boolean {
  return dist2(viewer.pos, other.pos) <= sightOf(w, viewer) && !hiddenFrom(viewer.pos, other);
}

/** A tool's refusal, returned as it is. */
export interface Refusal { ok: false; message: string }

/** A name as it is matched: lower case, with underscores and runs of spaces as one space. */
const nameKey = (s: string): string => s.trim().toLowerCase().replace(/[_\s]+/g, ' ');

/**
 * The agent called `name` that `match` allows (alive or dead, the caller included, unless `match` says otherwise), or
 * null: a plain name match, hiding or not. Only for naming an agent in the abstract (Ruling GI): see agentByName.
 */
export function agentCalled(w: World, name: string, match: (a: AgentBody) => boolean = () => true): AgentBody | null {
  const key = nameKey(name);
  return [...w.agents.values()].find((a) => match(a) && nameKey(a.name) === key) ?? null;
}

/**
 * The by-name agent lookup for every tool that acts on an agent in person (Rulings GH, GI): walking to it, handing it
 * something, touching it, looking or pointing at it, whispering to it, following it, attacking it, paying it, offering it
 * a trade, a gesture. One hiding more than HIDE.seenWithin from `viewer` can't be named that way: every such tool gives
 * the same refusal, "You can't see Blue from here." An agent merely out of sight is found as ever. Exception (Task 4.3):
 * in a run with a people book, go_to an agent out of sight, a far hider included, walks to where the walker last saw it
 * (move.ts `lastSeenSpot`), so a hider is not told apart from anyone else out of sight.
 *
 * A tool that only names an agent in the abstract uses agentCalled instead and finds a hider like anyone else: the
 * suspect of report_crime, a calendar invite, invite_home and uninvite_home, release. A new tool (Stage 7's forgive, say)
 * picks one of the two by the same test: does it act on the agent in person? Crime witnesses and zombies use neither
 * (Ruling CS): hiding never fools them.
 */
export function agentByName(w: World, viewer: XY, name: string, match: (a: AgentBody) => boolean = () => true): AgentBody | Refusal | null {
  const found = agentCalled(w, name, match);
  if (!found) return null;
  return hiddenFrom(viewer, found) ? { ok: false, message: `You can't see ${found.name} from here.` } : found;
}
