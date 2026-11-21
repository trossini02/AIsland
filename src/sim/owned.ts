import type { AgentId } from '../shared/config';
import type { Item } from '../shared/entities';
import { ITEM_DEFS } from '../shared/items';
import { itemOwner, type Homes } from './law/homes';
import type { World } from './world';

// Ruling GQ: the one check of whose an item is before an agent uses it up or turns it into something else (eat apart,
// which records a theft instead). Stolen and borrowed things keep their owner (Rulings BU, EL, FK), so whatever is made
// of them is never the maker's when the inputs weren't.

type Refusal = { ok: false; message: string };

/** Whether `agent` may use the item up or turn it into something: it is the agent's own, or nobody's (itemOwner, Ruling CH). */
export function mayUse(item: Item, agent: AgentId, homes: Homes | undefined): boolean {
  const owner = itemOwner(item, homes);
  return owner === null || owner === agent;
}

/** The refusal for another agent's item, the same words everywhere: "The fish is Blue's. You can only use your own." */
export function notYours(w: World, item: Item, homes: Homes | undefined): Refusal {
  const owner = itemOwner(item, homes);
  const name = ITEM_DEFS[item.kind].name;
  const whose = (owner !== null ? w.agents.get(owner)?.name : undefined) ?? 'someone else';
  return { ok: false, message: `The ${name} ${/s$/.test(name) ? 'are' : 'is'} ${whose}'s. You can only use your own.` };
}

/** The first of `items` (in their order) the agent may use; else the refusal for the first of them; undefined when there are none. */
export function firstUsable(w: World, agent: AgentId, items: Item[], homes: Homes | undefined): Item | Refusal | undefined {
  if (!items.length) return undefined;
  return items.find((it) => mayUse(it, agent, homes)) ?? notYours(w, items[0], homes);
}
