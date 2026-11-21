import type { AgentId } from '../shared/config';
import type { AgentBody, Item } from '../shared/entities';
import { chestItems } from './law/homes';
import type { World } from './world';

// Task 3.10 (P11): walkie-talkies come in pairs that share a channel. Whoever holds one hears whatever is said into any
// other walkie-talkie of that channel, anywhere on the island; nobody else does.

const channelOf = (it: Item): number | null => (it.kind === 'walkie_talkie' && typeof it.meta.channel === 'number' ? it.meta.channel : null);

/**
 * A channel no walkie-talkie has had yet: one more than the larger of the saved counter (`idCounters.channel`, saved with
 * the world) and every walkie-talkie's channel, on the island, in a bag or in a chest. The counter keeps the new one.
 */
export function nextChannel(w: World): number {
  let top = w.idCounters.channel ?? 0;
  const kept = [...w.objects.values()].filter((o) => o.kind === 'chest').flatMap(chestItems);
  for (const it of [...w.items.values(), ...kept]) top = Math.max(top, channelOf(it) ?? 0);
  w.idCounters.channel = top + 1;
  return top + 1;
}

/** The channels of the walkie-talkies in the agent's bag, smallest first, each once. Ones on the ground or in a chest don't count. */
export function channelsHeld(w: World, a: AgentBody): number[] {
  const held = a.inventory.map((id) => w.items.get(id)).map((it) => (it ? channelOf(it) : null));
  return [...new Set(held.filter((c): c is number => c !== null))].sort((x, y) => x - y);
}

/** Who, other than `a`, holds a walkie-talkie of one of these channels: alive or not, awake or not, in slot order. */
export function holdersOf(w: World, channels: readonly number[], a: AgentId): AgentId[] {
  if (!channels.length) return [];
  return [...w.agents.values()].filter((b) => b.id !== a && channelsHeld(w, b).some((c) => channels.includes(c))).map((b) => b.id);
}

/** Two different living agents that hold walkie-talkies of a shared channel: each hears the other at once (Stage 2's apply rule). */
export function radioLinked(w: World, a: AgentId, b: AgentId): boolean {
  if (a === b) return false;
  const [x, y] = [w.agents.get(a), w.agents.get(b)];
  if (!x?.alive || !y?.alive) return false;
  const mine = channelsHeld(w, x);
  return mine.length > 0 && channelsHeld(w, y).some((c) => mine.includes(c));
}
