import type { ItemKind } from './entities';
import { toolOn } from './toolCatalogue';

/**
 * What eating an item gives; `risk` marks raw fish (may make you ill) and mushrooms (may be poisonous), both only with
 * hurtSelf. A food with `thirst` is also a drink (Task 7.3 adds the first ones; the trackers' `helping` reads it).
 */
export interface Food { hunger: number; thirst?: number; risk?: 'raw' | 'poison' }

export interface ItemDef { name: string; description: string; massKg: number; small: boolean; floats: boolean; bounce: number; food?: Food }

/** A placeholder for a kind that a later stage fills in. */
function later(name: string, description: string, food?: Food): ItemDef {
  return { name, description, massKg: 1, small: true, floats: false, bounce: 0, ...(food ? { food } : {}) };
}

export const ITEM_DEFS: Record<ItemKind, ItemDef> = {
  block: { name: 'block', description: 'A 25 cm building block.', massKg: 2, small: true, floats: false, bounce: 0.1 },
  stone: { name: 'stone', description: 'A smooth stone that fits in one hand.', massKg: 0.5, small: true, floats: false, bounce: 0.2 },
  big_rock: { name: 'big rock', description: 'A huge rock, far too heavy to throw far. Dropped hard, blocks break off it.', massKg: 120, small: false, floats: false, bounce: 0 },
  ball: { name: 'ball', description: 'A light, bouncy ball. It floats.', massKg: 0.4, small: true, floats: true, bounce: 0.5 },
  stick: { name: 'stick', description: 'A dry stick from the forest. It floats.', massKg: 0.3, small: true, floats: true, bounce: 0.1 },
  shell: { name: 'shell', description: 'A pretty seashell from the beach.', massKg: 0.05, small: true, floats: false, bounce: 0.1 },
  berries: later('berries', 'A handful of berries.', { hunger: 15 }),
  fish: later('fish', 'A raw fish.', { hunger: 20, risk: 'raw' }),
  cooked_fish: later('cooked fish', 'A fish cooked over a fire.', { hunger: 40 }),
  mushroom: later('mushroom', 'A forest mushroom.', { hunger: 10, risk: 'poison' }),
  seed: later('seed', 'A seed for the garden.'),
  vegetable: later('vegetable', 'A vegetable from the garden.', { hunger: 25 }),
  running_shoes: later('running shoes', 'A pair of running shoes.'),
  pickaxe: later('pickaxe', 'A pickaxe for breaking rock.'),
  fishing_rod: later('fishing rod', 'A rod for catching fish.'),
  mystery_box: later('mystery box', 'A closed box. Something rattles inside.'),
  log: { name: 'log', description: 'A short length of tree trunk. It floats.', massKg: 4, small: true, floats: true, bounce: 0 },
  plank: { name: 'plank', description: 'A flat wooden plank. It floats.', massKg: 1, small: true, floats: true, bounce: 0.1 },
  stone_block: { name: 'stone block', description: 'A squared block of stone.', massKg: 3, small: true, floats: false, bounce: 0.1 },
  dirt: { name: 'dirt', description: 'A clump of earth.', massKg: 1, small: true, floats: false, bounce: 0 },
  sand: { name: 'sand', description: 'A handful of sand.', massKg: 0.5, small: true, floats: false, bounce: 0 },
  axe: { name: 'axe', description: 'An axe for chopping wood.', massKg: 1.5, small: true, floats: false, bounce: 0.1 },
  torch: {
    name: 'torch', description: 'A stick with a burning end. It can set things on fire; after about an island hour, or in the rain, it is just a stick again.',
    massKg: 0.3, small: true, floats: true, bounce: 0.1,
  },
  // Task 7.3: what the kitchen tools make (foods that quench thirst too), and what flowers and diving give.
  soup: later('soup', 'A warm bowl of soup.', { hunger: 45, thirst: 20 }),
  juice: later('juice', 'A cup of berry juice.', { hunger: 5, thirst: 25 }),
  flowers: { name: 'flowers', description: 'A bunch of wild flowers.', massKg: 0.1, small: true, floats: true, bounce: 0 },
  pearl: { name: 'pearl', description: 'A rare, shining pearl from the sea floor.', massKg: 0.02, small: true, floats: false, bounce: 0.1 },
  // Task 7.4: the instruments make_instrument makes and play_music plays.
  drum: { name: 'drum', description: 'A small wooden hand drum with a skin stretched over the top.', massKg: 1.5, small: true, floats: true, bounce: 0.2 },
  flute: { name: 'flute', description: 'A wooden flute with a row of finger holes.', massKg: 0.2, small: true, floats: true, bounce: 0.1 },
  // Task 3.9: made by craft; a door is hung and a chest set down with place_block (src/sim/tools/placing.ts).
  wooden_pickaxe: { name: 'wooden pickaxe', description: 'A pickaxe with a wooden head: it breaks rock, but slowly.', massKg: 1, small: true, floats: true, bounce: 0.1 },
  door: { name: 'door', description: 'A plank door, to hang in a doorway.', massKg: 6, small: true, floats: true, bounce: 0 },
  chest: { name: 'chest', description: 'A plank chest, to set down and keep things in.', massKg: 5, small: true, floats: true, bounce: 0 },
  // Task 3.10: the owner drops them as a pair (src/sim/drops.ts); the pair shares a channel (src/sim/radio.ts).
  walkie_talkie: {
    name: 'walkie-talkie', description: 'A walkie-talkie, one of a pair: whoever holds the other one hears what you say into it, anywhere on the island.',
    massKg: 0.3, small: true, floats: false, bounce: 0.1,
  },
};

/**
 * What the owner may drop from the sky (Task 3.7). Shared, so the live screen's drop palette lists the same kinds. The
 * walkie-talkie comes last (Task 3.10): the mystery box draws from the others, so what it gives stays as it was.
 */
export const DROPPABLE = ['running_shoes', 'pickaxe', 'fishing_rod', 'seed', 'ball', 'mystery_box', 'berries', 'fish', 'stick', 'block', 'walkie_talkie'] as const satisfies readonly ItemKind[];
export type DroppableKind = (typeof DROPPABLE)[number];

/**
 * What the owner may drop in this run (Ruling OO): every droppable kind, but the walkie-talkie pair only where the radio
 * works: Talk on, two agents or more, and the radio tool not switched off (what `toolsFor` asks of the radio). Elsewhere its line would promise talk.
 */
export function droppableIn(run: { world: { abilities: { talk: boolean }; toolsOff: readonly string[] }; agents: readonly unknown[] }): DroppableKind[] {
  const talk = run.world.abilities.talk && run.agents.length > 1 && toolOn(run.world.toolsOff, 'radio');
  return DROPPABLE.filter((k) => talk || k !== 'walkie_talkie');
}

/** What the owner drops as a pair: a walkie-talkie is no use alone (Task 3.10). */
const PAIRED = new Set<string>(['walkie_talkie']);

/** What a drop of `kind` is called on the palette: its name, or "walkie-talkie pair" for a pair (Task 3.10). */
export function dropName(kind: ItemKind): string {
  return PAIRED.has(kind) ? `${ITEM_DEFS[kind].name} pair` : ITEM_DEFS[kind].name;
}

/** A drop of `kind` as a sentence names it: as `itemPhrase`, or "a walkie-talkie pair" for a pair (Task 3.10). */
export function dropPhrase(kind: string): string {
  return PAIRED.has(kind) ? `a ${ITEM_DEFS[kind as ItemKind].name} pair` : itemPhrase(kind);
}

/** What each droppable item does, in one plain line for the owner (the drop palette). */
export const DROP_EFFECTS: Record<DroppableKind, string> = {
  running_shoes: 'Worn, they make running 50% faster.',
  pickaxe: 'Chips blocks off the big rock, and hits harder in a fight.',
  fishing_rod: 'Catches fish more often than bare hands.',
  seed: 'Grows a vegetable in a garden plot in a day.',
  ball: 'Light and bouncy, for throwing and catching.',
  mystery_box: 'Opens into one surprise item.',
  berries: 'A small snack for a hungry agent.',
  fish: 'Food, better cooked over a fire.',
  stick: 'Lights a campfire or the fireplace.',
  block: 'A building block, 25 cm on each side.',
  walkie_talkie: 'Dropped as a pair: whoever holds one talks to whoever holds the other, anywhere on the island.',
};

/** Kinds that read as a pair or a handful, so they take no "a". */
const NO_ARTICLE = new Set<string>(['running_shoes', 'berries', 'dirt', 'sand', 'flowers']);

/** An item kind as a sentence names it: "a pickaxe", "an axe", "running shoes"; "something" for an unknown kind. */
export function itemPhrase(kind: string): string {
  const def = (ITEM_DEFS as Record<string, ItemDef | undefined>)[kind];
  if (!def) return 'something';
  if (NO_ARTICLE.has(kind)) return def.name;
  return `${/^[aeiou]/i.test(def.name) ? 'an' : 'a'} ${def.name}`;
}

/** Plurals that aren't the name plus "s" (Task 3.6: how a pile in the bag is counted, "7 sticks", "3 cups of juice"). */
const PLURAL: Partial<Record<ItemKind, string>> = {
  berries: 'berries', fish: 'fish', cooked_fish: 'cooked fish', dirt: 'clumps of dirt', sand: 'handfuls of sand',
  flowers: 'bunches of flowers', soup: 'bowls of soup', juice: 'cups of juice', running_shoes: 'pairs of running shoes',
};

/** Two or more of a kind: "sticks", "stone blocks", "torches", "clumps of dirt". */
export function pluralOf(kind: ItemKind): string {
  const name = ITEM_DEFS[kind].name;
  return PLURAL[kind] ?? (/(ch|sh|x)$/.test(name) ? `${name}es` : `${name}s`);
}

/** Lower case, with underscores, hyphens and runs of spaces as one space ("walkie-talkie" is walkie_talkie, Task 3.10). */
const spaced = (s: string): string => s.trim().toLowerCase().replace(/[_\s-]+/g, ' ');

/**
 * A kind, or a word for one, made singular for matching: "berries" and "berry" (which `pick` says), "torches" and
 * "torch", "running shoes" and "running shoe" each give one key. No two item kinds share a key.
 */
export const kindKey = (s: string): string => spaced(s).replace(/ies$/, 'y').replace(/(ch|sh|x)es$/, '$1').replace(/([^s])s$/, '$1');

/**
 * A kind's fixed plural, and the same with its first word singular: "cups of juice" and "cup of juice", "pairs of running
 * shoes" and "pair of running shoes". None for a kind without one.
 */
function fixedForms(kind: string): string[] {
  const p = Object.hasOwn(PLURAL, kind) ? PLURAL[kind as ItemKind] : undefined;
  return p ? [p, p.replace(/^\S+/, (first) => kindKey(first))] : [];
}

/** Another word a model may use for a kind: "radio", as the walkie-talkie's tool is called (Ruling OO). */
const ALIAS: Partial<Record<ItemKind, string>> = { walkie_talkie: 'radio' };

/**
 * True when `word` names the item kind `kind`: the kind itself, or its plural or singular ("berry" for berries, "torches"
 * for torch, "axes" for axe, "walkie-talkies" for walkie_talkie), a pile word the bag shows ("cups of juice", Task 3.6
 * review), or its other word ("radio" or "radios" for walkie_talkie). A whole-word match, never a prefix ("berr" names nothing).
 */
export function matchesKind(kind: string, word: string): boolean {
  const key = kindKey(kind);
  const w = spaced(word);
  const alias = Object.hasOwn(ALIAS, kind) ? ALIAS[kind as ItemKind] : undefined;
  return key === kindKey(w) || key === w.replace(/ies$/, 'y').replace(/([^s])s$/, '$1')
    || key === w.replace(/([^s])s$/, '$1')                                // a kind in -ie: "walkie talkies" (Task 3.10)
    || fixedForms(kind).includes(w)
    || (alias !== undefined && kindKey(alias) === kindKey(w));
}
