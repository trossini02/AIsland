import type { AgentId } from '../shared/config';
import type { AgentBody, Item, ItemKind, WorldObject } from '../shared/entities';
import { pluralOf } from '../shared/items';
import { CHEST_SLOTS, chestItems, chestOwner, itemOwner, type Homes } from './law/homes';
import { oneLine, ownerMark } from './text';
import type { World } from './world';

// Task 3.6 (owner, spec §12): an agent carries a bag of five slots. A slot holds a pile of one kind of material or food,
// up to 10, or one tool or other thing; a big rock fills the bag on its own. Items stay one object each (ids, owners and
// theft per item don't change): the slots are a count derived from what is held.

export const BAG_SLOTS = 5;

/** How many of a kind one slot holds. */
export const PILE: Record<ItemKind, number> = {
  block: 10, stone: 10, stick: 10, shell: 10, berries: 10, fish: 10, cooked_fish: 10, mushroom: 10, seed: 10, vegetable: 10,
  log: 10, plank: 10, stone_block: 10, dirt: 10, sand: 10, soup: 10, juice: 10, flowers: 10, pearl: 10,
  big_rock: 1, ball: 1, running_shoes: 1, pickaxe: 1, fishing_rod: 1, mystery_box: 1, axe: 1, torch: 1, drum: 1, flute: 1,
  wooden_pickaxe: 1, door: 1, chest: 1, walkie_talkie: 1,
};

/** The slots these things fill: each kind's piles of PILE[kind], rounded up; the whole bag when one is a big rock. */
export function slotsFor(kinds: readonly ItemKind[]): number {
  if (kinds.includes('big_rock')) return BAG_SLOTS;
  const counts = new Map<ItemKind, number>();
  for (const k of kinds) counts.set(k, (counts.get(k) ?? 0) + 1);
  let slots = 0;
  for (const [k, n] of counts) slots += Math.ceil(n / PILE[k]);
  return slots;
}

const heldKinds = (w: World, a: AgentBody): ItemKind[] =>
  a.inventory.map((id) => w.items.get(id)?.kind).filter((k): k is ItemKind => k !== undefined);

/** The slots the agent's bag has in use. */
export function bagSlots(w: World, a: AgentBody): number {
  return slotsFor(heldKinds(w, a));
}

/**
 * How many more of `kind` fit beside things of `kinds` in `slots` slots: what the last pile of that kind still takes, then
 * a pile per free slot. A big rock fits only where nothing is, and nothing fits beside one. The bag's rule (`roomFor`), and
 * a chest's (`chestRoom`, Task 3.7, P16).
 */
export function roomAmong(kinds: readonly ItemKind[], kind: ItemKind, slots: number): number {
  if (kinds.includes('big_rock')) return 0;
  if (kind === 'big_rock') return kinds.length === 0 ? 1 : 0;
  const pile = PILE[kind];
  const have = kinds.filter((k) => k === kind).length;
  const topUp = (pile - (have % pile)) % pile;
  return topUp + Math.max(0, slots - slotsFor(kinds)) * pile;
}

/** How many more of `kind` fit in the agent's bag (`roomAmong` over its BAG_SLOTS). */
export function roomFor(w: World, a: AgentBody, kind: ItemKind): number {
  return roomAmong(heldKinds(w, a), kind, BAG_SLOTS);
}

/** True when not one more of `kind` fits in the agent's bag. */
export function bagFull(w: World, a: AgentBody, kind: ItemKind): boolean {
  return roomFor(w, a, kind) === 0;
}

/** The things as piles: one per kind, in the order first held, each with its things in the order held. */
export function pilesOf(items: readonly Item[]): [ItemKind, Item[]][] {
  const byKind = new Map<ItemKind, Item[]>();
  for (const it of items) byKind.set(it.kind, [...(byKind.get(it.kind) ?? []), it]);
  return [...byKind];
}

/**
 * What `viewer` is told the things hold, one entry per kind in the order first held: one thing by its id and whose it is
 * (as before the bag: the viewer's own unmarked), two or more as "7 sticks", then for each other owner "(stick#3 is
 * Blue's)" or "(stick#4 and stick#5 are Green's)". Nobody's things and `plain`'s are not marked: the viewer's own in its
 * bag; in a chest, its owner's, whose the chest says it is (Task 3.7), and then the viewer's own read "(stick#3 is yours)".
 * Each walkie-talkie is a thing of its own, with its channel: "walkie_talkie#4 (channel 2)" (Task 3.10).
 */
export function pileWords(w: World, items: readonly Item[], viewer: AgentId, homes?: Homes, plain: AgentId | null = viewer): string[] {
  const ownerOf = (it: Item): AgentId | null => (it.owner === viewer ? viewer : itemOwner(it, homes));
  const whose = (owner: AgentId): string => (owner === viewer ? 'yours' : `${oneLine(w.agents.get(owner)?.name ?? 'someone else')}'s`);
  const one = (it: Item): string => {
    const owner = ownerOf(it);
    const channel = it.kind === 'walkie_talkie' ? ` (channel ${String(it.meta.channel)})` : '';
    return `${it.id}${channel}${owner === plain ? '' : ownerMark(w, owner, viewer)}`;
  };
  return pilesOf(items).flatMap(([kind, pile]): string[] => {
    if (pile.length === 1 || kind === 'walkie_talkie') return pile.map(one);
    const others = new Map<AgentId, string[]>();
    for (const it of pile) {
      const owner = ownerOf(it);
      if (owner !== null && owner !== plain) others.set(owner, [...(others.get(owner) ?? []), it.id]);
    }
    const marks = [...others].map(([owner, ids]) => ` (${ids.join(' and ')} ${ids.length === 1 ? 'is' : 'are'} ${whose(owner)})`);
    return [`${pile.length} ${pluralOf(kind)}${marks.join('')}`];
  });
}

/** The YOU line's "Holding: …" words: "nothing", or the piles and things and the slots they fill. */
export function holdingWords(w: World, a: AgentBody, homes?: Homes): string {
  const items = a.inventory.map((id) => w.items.get(id)).filter((it): it is Item => !!it);
  if (!items.length) return 'nothing';
  return `${pileWords(w, items, a.id, homes).join(', ')}; ${bagSlots(w, a)} of ${BAG_SLOTS} bag slots used`;
}

// ---------- chests (Task 3.7, P16: a chest holds CHEST_SLOTS slots, piled as in the bag) ----------

const kindsOf = (items: readonly Item[]): ItemKind[] => items.map((it) => it.kind);

/** How many more of `kind` fit in the chest. */
export function chestRoom(chest: WorldObject, kind: ItemKind): number {
  return roomAmong(kindsOf(chestItems(chest)), kind, CHEST_SLOTS);
}

/**
 * What a chest holds, as `viewer` is told it next to it: "holds 6 planks, shell#3 (yours) (2 of 10 slots)", or "empty".
 * Its owner's things are not marked (the chest says whose it is); anyone else's are, as in the bag (`pileWords`).
 */
export function chestWords(w: World, chest: WorldObject, viewer: AgentId, homes?: Homes): string {
  const items = chestItems(chest);
  if (!items.length) return 'empty';
  return `holds ${pileWords(w, items, viewer, homes, chestOwner(w, chest)).join(', ')} (${slotsFor(kindsOf(items))} of ${CHEST_SLOTS} slots)`;
}

/** The same as a sentence (examine, and take_from's refusals): "It holds 6 planks (1 of 10 slots)." or "It is empty." */
export function chestContents(w: World, chest: WorldObject, viewer: AgentId, homes?: Homes): string {
  const words = chestWords(w, chest, viewer, homes);
  return words === 'empty' ? 'It is empty.' : `It ${words}.`;
}
