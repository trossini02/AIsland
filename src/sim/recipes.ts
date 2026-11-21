import type { AgentBody, Item, ItemKind } from '../shared/entities';
import { dist2 } from '../shared/geometry';
import { ITEM_DEFS, matchesKind } from '../shared/items';
import { itemOwner, type Homes } from './law/homes';
import { mayUse } from './owned';
import type { World } from './world';

// Stage 6, crafting (Task 6.2, spec §4.4): a small recipe table, and the counting of what an agent can use for one.

export interface Recipe { name: ItemKind; needs: Partial<Record<ItemKind, number>>; makes: number; seconds: number; nearLitFire?: boolean }

export const RECIPES: Recipe[] = [
  { name: 'plank', needs: { log: 1 }, makes: 4, seconds: 10 },
  { name: 'stone_block', needs: { stone: 2 }, makes: 1, seconds: 10 },
  { name: 'axe', needs: { stick: 2, stone: 1 }, makes: 1, seconds: 15 },
  { name: 'pickaxe', needs: { stick: 2, stone: 2 }, makes: 1, seconds: 15 },
  { name: 'wooden_pickaxe', needs: { plank: 2, stick: 2 }, makes: 1, seconds: 15 },        // Task 3.9 (P14)
  { name: 'fishing_rod', needs: { stick: 3 }, makes: 1, seconds: 15 },
  { name: 'torch', needs: { stick: 1 }, makes: 1, seconds: 5, nearLitFire: true },
  { name: 'door', needs: { plank: 4 }, makes: 1, seconds: 15 },                            // Task 3.9: hung with place_block
  { name: 'chest', needs: { plank: 4 }, makes: 1, seconds: 15 },                           // Task 3.9: set down with place_block
];

/** How far (across, metres) from the agent an item lying on the ground can still be used for a recipe. */
export const CRAFT_REACH = 2;
/** The most an item's height may differ from the agent's feet to be within reach, in metres. */
const REACH_H = 2.25;
const EPS = 1e-6;

/** The recipe a word names ("plank", "planks", "stone block", "fishing_rod"), if any (Task 5.5's matchesKind). */
export function recipeNamed(word: string): Recipe | undefined {
  return RECIPES.find((r) => matchesKind(r.name, word));
}

/** An item kind's name for `n` of it: "stick", "sticks". */
export const noun = (kind: ItemKind, n: number): string => `${ITEM_DEFS[kind].name}${n === 1 ? '' : 's'}`;

/** "plank (1 log), axe (2 sticks, 1 stone), torch (1 stick, near a lit fire)": what check_map shows after "You can craft: ". */
export function recipeLine(): string {
  return RECIPES.map((r) => {
    const needs = (Object.entries(r.needs) as [ItemKind, number][]).map(([k, n]) => `${n} ${noun(k, n)}`);
    if (r.nearLitFire) needs.push('near a lit fire');
    return `${ITEM_DEFS[r.name].name} (${needs.join(', ')})`;
  }).join(', ');
}

/** What a recipe may draw on: the items held (in the order held), and those lying within 2 m, nearest first (none in flight). */
function inReach(w: World, a: AgentBody): [held: Item[], ground: Item[]] {
  const held = a.inventory.map((id) => w.items.get(id)).filter((it): it is Item => !!it);
  const ground = [...w.items.values()]
    .filter((it) => it.heldBy === null && it.vel === null && dist2(it.pos, a.pos) <= CRAFT_REACH + EPS && Math.abs(it.pos.h - a.pos.h) <= REACH_H)
    .sort((p, q) => dist2(p.pos, a.pos) - dist2(q.pos, a.pos));
  return [held, ground];
}

/**
 * The items of `kinds` the agent may use up (Task 7.3's soup), in the order a recipe takes them: held first, then lying
 * within 2 m, nearest first; only its own or nobody's (Ruling FK).
 */
export function usableOf(w: World, a: AgentBody, kinds: readonly ItemKind[], homes?: Homes): Item[] {
  return reachableOf(w, a, kinds).filter((it) => mayUse(it, a.id, homes));
}

/** Every item of `kinds` held or lying within 2 m, whoever's, in the order a recipe takes them (Ruling GQ's refusals name another's). */
export function reachableOf(w: World, a: AgentBody, kinds: readonly ItemKind[]): Item[] {
  return inReach(w, a).flat().filter((it) => kinds.includes(it.kind));
}

export type Gathered =
  | { ok: true; itemIds: string[] }
  | { ok: false; missing: Partial<Record<ItemKind, number>>; others: Partial<Record<ItemKind, { count: number; owners: AgentBody[] }>> };

/**
 * Counts what `needs` takes, held items first (in the order held), then items lying within 2 m, nearest first.
 * Only items the agent owns or nobody owns are used (Ruling FK, itemOwner); another agent's items in reach don't count and
 * are listed in `others` by kind, with whose they are. Items in flight are not counted.
 */
export function gatherMaterials(w: World, a: AgentBody, needs: Recipe['needs'], homes?: Homes): Gathered {
  const mine = (it: Item): boolean => mayUse(it, a.id, homes);           // Ruling GQ's one check
  const [held, ground] = inReach(w, a);
  const itemIds: string[] = [];
  const missing: Partial<Record<ItemKind, number>> = {};
  const others: Partial<Record<ItemKind, { count: number; owners: AgentBody[] }>> = {};
  for (const [kind, n] of Object.entries(needs) as [ItemKind, number][]) {
    const pool = [...held, ...ground].filter((it) => it.kind === kind);
    const usable = pool.filter(mine);
    itemIds.push(...usable.slice(0, n).map((it) => it.id));
    if (usable.length >= n) continue;
    missing[kind] = n - usable.length;
    const theirs = pool.filter((it) => !mine(it));
    if (theirs.length) {
      const owners: AgentBody[] = [];
      for (const it of theirs) {
        const o = w.agents.get(itemOwner(it, homes)!);
        if (o && !owners.includes(o)) owners.push(o);
      }
      others[kind] = { count: theirs.length, owners };
    }
  }
  return Object.keys(missing).length ? { ok: false, missing, others } : { ok: true, itemIds };
}
