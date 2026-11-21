import type { AgentId } from '../../shared/config';
import type { AgentBody, Item } from '../../shared/entities';
import type { XY } from '../../shared/geometry';
import { restingSpot } from '../physics';
import type { World } from '../world';
import { homeOwnerAt, type Homes } from './homes';

// Task 3.8 (spec §3.5, P7): the one release rule. Anything its owner lets go of outside its own home belongs to nobody: a
// drop, a spill when the bag is full, a death, a reset, a market or trade overflow. Things borrowed or stolen keep their
// owner. Three exits keep their own rule: a throw, decided on landing (Ruling BT, flights.ts); and what a burning or
// smashed chest spills (vandal.ts) and what a knock-down knocks loose (Ruling OG, combat.ts knockDown), which nobody let go
// of, so they keep their owner. Putting things in a chest isn't letting go (Task 3.7's chest rules).

/**
 * Whose a thing is once `by` lets go of it at a spot in `homeOwner`'s home (null: outdoors, or a home nobody owns), the
 * owner's rule (P7): nobody's, when it was `by`'s own or nobody's and the spot isn't in `by`'s own home; else as it was.
 * So in its own home `by`'s own stays its own, and a borrowed or stolen thing keeps its owner everywhere (Rulings BU, GQ).
 * In someone else's home Ruling CH (`itemOwner`) then makes a thing nobody owns that home owner's.
 */
export function releasedOwner(item: Item, by: AgentId, homeOwner: AgentId | null): AgentId | null {
  return (item.owner === by || item.owner === null) && homeOwner !== by ? null : item.owner;
}

/** The item leaves the agent's hands, lying still (it is put where the caller puts it). Who owns it is not touched. */
export function release(agent: AgentBody, item: Item): void {
  item.heldBy = null;
  item.vel = null;
  agent.inventory = agent.inventory.filter((id) => id !== item.id);
}

/**
 * The item out of the agent's hands and at rest at `at` (its feet when left out; a block in the middle of its cell), at
 * height `h` (when left out, on the floor and any blocks lying there). Who owns it is not touched: `letGo` then judges
 * that, and a thing knocked loose keeps its owner (Ruling OG).
 */
export function outOfHands(w: World, agent: AgentBody, item: Item, at: XY = agent.pos, h?: number): void {
  release(agent, item);
  const { x, y } = restingSpot(w, item.kind, at.x, at.y);
  item.pos = { x, y, h: h ?? w.restingHeight(x, y) };
}

/**
 * The one choke point for a thing an agent lets go of that comes to rest on the ground (P7): out of its hands and at rest
 * (`outOfHands`), and whose it is by `releasedOwner` at the spot where it rests. A partner who lives in the home (Ruling
 * NW, from `homes`) lets go there as in its own: its own things stay its own.
 */
export function letGo(w: World, agent: AgentBody, item: Item, homes?: Homes, at: XY = agent.pos, h?: number): void {
  outOfHands(w, agent, item, at, h);
  const host = homeOwnerAt(w, item.pos);
  const atHome = host !== null && (host === agent.id || homes?.residentOf(host) === agent.id);
  item.owner = releasedOwner(item, agent.id, atHome ? agent.id : host);
}
