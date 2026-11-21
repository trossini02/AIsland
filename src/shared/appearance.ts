/**
 * An agent's looks (spec §14.1, Task 8.0c, Ruling FA): chosen by the owner per agent, drawn by the renderer only. Ruling IU:
 * looks live in `AgentConfig.appearance` and the renderer; they never reach the sim, the events, the prompts or the
 * observations (Task 8.0d's "Agents notice looks" is the one switch that tells agents, with `describeLooks`, every field
 * of `LOOKS_TOLD`).
 */

export const SKIN_TONES = 6;
export const HAIR_STYLES = ['short', 'long', 'bun', 'curly', 'ponytail', 'none'] as const;
export const HAIR_COLOURS = 8;
export const OUTFITS = ['shirt_trousers', 'dress', 'overalls', 'jacket', 'robe'] as const;
export const OUTFIT_COLOURS = 12;
export const ACCESSORIES = ['none', 'hat', 'cap', 'glasses', 'scarf', 'flower'] as const;
/** About 7.5, 8 and 8.5 blocks tall; the sim's body is the same for all three (Ruling FA). */
export const HEIGHTS = ['shorter', 'medium', 'taller'] as const;
export const BUILDS = ['slim', 'regular', 'broad'] as const;

export type HairStyle = typeof HAIR_STYLES[number];
export type Outfit = typeof OUTFITS[number];
export type Accessory = typeof ACCESSORIES[number];
export type Height = typeof HEIGHTS[number];
export type Build = typeof BUILDS[number];

export interface Appearance {
  /** 0..SKIN_TONES-1, lightest first (SKIN_PALETTE). */
  skin: number;
  hair: HairStyle;
  /** 0..HAIR_COLOURS-1 (HAIR_PALETTE). */
  hairColour: number;
  outfit: Outfit;
  /** 0..OUTFIT_COLOURS-1 (OUTFIT_PALETTE). */
  outfitColour: number;
  accessory: Accessory;
  height: Height;
  build: Build;
}

/** One colour choice: its name (lower case, as it reads in a sentence) and its sRGB colour. */
export interface Swatch { name: string; hex: number }

/** An original set of skin tones, lightest first. */
export const SKIN_PALETTE: readonly Swatch[] = [
  { name: 'lightest', hex: 0xf6d7c0 }, { name: 'light', hex: 0xf0c7a2 }, { name: 'light medium', hex: 0xd9a57c },
  { name: 'medium', hex: 0xb07a52 }, { name: 'dark', hex: 0x8a5a3c }, { name: 'darkest', hex: 0x5f3d2a },
];
export const HAIR_PALETTE: readonly Swatch[] = [
  { name: 'black', hex: 0x1d1a1c }, { name: 'dark brown', hex: 0x4a2c1d }, { name: 'brown', hex: 0x7a4b2a }, { name: 'auburn', hex: 0x8e3a1f },
  { name: 'ginger', hex: 0xc4622d }, { name: 'blonde', hex: 0xe0c070 }, { name: 'silver', hex: 0xb9bcc2 }, { name: 'pink', hex: 0xe07aa8 },
];
/** Outfit colours. The ten agents' own colours (red, blue, green, yellow, purple, orange, pink, teal, brown, grey) are here, so the slot defaults match the badges; brown and grey come last so saved indices keep their meaning. */
export const OUTFIT_PALETTE: readonly Swatch[] = [
  { name: 'red', hex: 0xe0473c }, { name: 'orange', hex: 0xe8833a }, { name: 'yellow', hex: 0xf2c230 }, { name: 'green', hex: 0x3fae5a },
  { name: 'teal', hex: 0x009084 }, { name: 'blue', hex: 0x3d7be0 }, { name: 'purple', hex: 0x9a5ad8 }, { name: 'pink', hex: 0xe58fb4 },
  { name: 'white', hex: 0xece8df }, { name: 'black', hex: 0x34363d }, { name: 'brown', hex: 0x8b5a3c }, { name: 'grey', hex: 0x5f6873 },
];

/** What each choice is called on screen (the Looks editor, and a comparison's "What changed"). */
export const HAIR_NAMES: Record<HairStyle, string> = { short: 'Short', long: 'Long', bun: 'Bun', curly: 'Curly', ponytail: 'Ponytail', none: 'None' };
export const OUTFIT_NAMES: Record<Outfit, string> = {
  shirt_trousers: 'Shirt and trousers', dress: 'Dress', overalls: 'Overalls', jacket: 'Jacket', robe: 'Robe',
};
export const ACCESSORY_NAMES: Record<Accessory, string> = {
  none: 'None', hat: 'Straw hat', cap: 'Cap', glasses: 'Glasses', scarf: 'Scarf', flower: 'Flower',
};
export const HEIGHT_NAMES: Record<Height, string> = { shorter: 'Shorter', medium: 'Medium', taller: 'Taller' };
export const BUILD_NAMES: Record<Build, string> = { slim: 'Slim', regular: 'Regular', broad: 'Broad' };

/** The ten slots' own looks (Red, Blue, Green, Yellow, Purple, Orange, Pink, Teal, Brown, Grey): clearly different, each dressed in its agent's colour. */
const DEFAULTS: readonly Appearance[] = [
  { skin: 1, hair: 'short', hairColour: 1, outfit: 'shirt_trousers', outfitColour: 0, accessory: 'none', height: 'medium', build: 'regular' },
  { skin: 4, hair: 'curly', hairColour: 0, outfit: 'overalls', outfitColour: 5, accessory: 'cap', height: 'taller', build: 'broad' },
  { skin: 2, hair: 'ponytail', hairColour: 4, outfit: 'jacket', outfitColour: 3, accessory: 'glasses', height: 'shorter', build: 'slim' },
  { skin: 5, hair: 'bun', hairColour: 0, outfit: 'dress', outfitColour: 2, accessory: 'flower', height: 'medium', build: 'slim' },
  { skin: 0, hair: 'long', hairColour: 5, outfit: 'robe', outfitColour: 6, accessory: 'scarf', height: 'taller', build: 'regular' },
  { skin: 3, hair: 'short', hairColour: 4, outfit: 'overalls', outfitColour: 1, accessory: 'hat', height: 'shorter', build: 'broad' },
  { skin: 1, hair: 'long', hairColour: 7, outfit: 'dress', outfitColour: 7, accessory: 'none', height: 'medium', build: 'slim' },
  { skin: 4, hair: 'bun', hairColour: 1, outfit: 'jacket', outfitColour: 4, accessory: 'scarf', height: 'taller', build: 'regular' },
  { skin: 2, hair: 'curly', hairColour: 2, outfit: 'shirt_trousers', outfitColour: 10, accessory: 'glasses', height: 'medium', build: 'broad' },
  { skin: 5, hair: 'none', hairColour: 6, outfit: 'robe', outfitColour: 11, accessory: 'cap', height: 'shorter', build: 'regular' },
];

/** The look of slot 0..9 (agent-1..agent-10), a fresh copy; any other number wraps round. */
export function defaultAppearance(slot: number): Appearance {
  const n = DEFAULTS.length;
  return { ...DEFAULTS[((Math.trunc(slot) % n) + n) % n] };
}

/** A random look: every option of every list equally likely. */
export function randomAppearance(rng: { next(): number }): Appearance {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(rng.next() * list.length)];
  const index = (n: number): number => Math.floor(rng.next() * n);
  return {
    skin: index(SKIN_TONES), hair: pick(HAIR_STYLES), hairColour: index(HAIR_COLOURS), outfit: pick(OUTFITS), outfitColour: index(OUTFIT_COLOURS),
    accessory: pick(ACCESSORIES), height: pick(HEIGHTS), build: pick(BUILDS),
  };
}

const HEIGHT_WORDS: Record<Height, string> = { shorter: 'short', medium: 'medium height', taller: 'tall' };
const ACCESSORY_WORDS: Record<Exclude<Accessory, 'none'>, string> = {
  hat: 'straw hat', cap: 'cap', glasses: 'glasses', scarf: 'scarf', flower: 'flower behind the ear',
};

function hairWords(style: HairStyle, colour: string): string {
  switch (style) {
    case 'none': return 'no hair';
    case 'bun': return `${colour} hair in a bun`;
    case 'ponytail': return `${colour} hair in a ponytail`;
    default: return `${style} ${colour} hair`;
  }
}

function outfitWords(outfit: Outfit, colour: string): string {
  return outfit === 'shirt_trousers' ? `${colour} shirt and trousers` : `${colour} ${outfit}`;
}

/**
 * The look in a few words, on one fixed template for every agent and model:
 * "<height>, <build> build, <skin tone> skin, <hair>, <outfit>[, <accessory>]", e.g. "tall, broad build, dark skin, long
 * brown hair, blue dress, straw hat". Every word is one of the editor's fixed choices, never free text. With "Agents notice
 * looks" on (Task 8.0d) agents are told these words: every field of LOOKS_TOLD, skin tone and build included (Ruling KB).
 * It never throws: a field it can't name reads as slot `slot`'s default (Task 8.0c fix round 1, I1).
 */
export function describeLooks(look: Appearance, slot = 0): string {
  const a = appearanceSaved(look, slot);
  const parts = [
    HEIGHT_WORDS[a.height], `${a.build} build`, `${SKIN_PALETTE[a.skin].name} skin`, hairWords(a.hair, HAIR_PALETTE[a.hairColour].name),
    outfitWords(a.outfit, OUTFIT_PALETTE[a.outfitColour].name),
  ];
  if (a.accessory !== 'none') parts.push(ACCESSORY_WORDS[a.accessory]);
  return parts.join(', ');
}

/**
 * The fields of a look agents are told with "Agents notice looks" on (Task 8.0d, Rulings KA, KB), in `describeLooks`'s
 * order: the one list "What changed" and the help lines follow, so what is said to count is what agents are told.
 */
export const LOOKS_TOLD: readonly (keyof Appearance)[] = ['height', 'build', 'skin', 'hair', 'hairColour', 'outfit', 'outfitColour', 'accessory'];

/** Each field as part of a look in plain words: a colour belongs with what it colours ("hair", "outfit"). */
const PART_WORDS: Record<keyof Appearance, string> = {
  height: 'height', build: 'build', skin: 'skin tone', hair: 'hair', hairColour: 'hair', outfit: 'outfit', outfitColour: 'outfit',
  accessory: 'accessory',
};

/**
 * Whether agents are told of a change to field `k` between looks `a` and `b`: one of LOOKS_TOLD, and a hair colour only
 * while either look has hair to see ("no hair" names no colour).
 */
export function toldLookChange(k: keyof Appearance, a: Partial<Appearance> | undefined, b: Partial<Appearance> | undefined): boolean {
  if (!LOOKS_TOLD.includes(k)) return false;
  return k !== 'hairColour' || a?.hair !== 'none' || b?.hair !== 'none';
}

/** The parts of a look agents are told, in plain words, once each and in LOOKS_TOLD's order: "height", "build", "skin tone", … */
export function lookPartsWords(): string[] {
  return [...new Set(LOOKS_TOLD.map((k) => PART_WORDS[k]))];
}

/**
 * What the help lines say agents are told with "Agents notice looks" on, from LOOKS_TOLD: "Every agent is told its own and
 * the others' height, build, …", or of one agent ("Every agent is told Red's height, …").
 */
export function noticedLooksLine(name?: string): string {
  const parts = lookPartsWords();
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts.join('');
  return `Every agent is told ${name === undefined ? "its own and the others'" : `${name}'s`} ${list}.`;
}

const isIndex = (v: unknown, n: number): boolean => Number.isInteger(v) && (v as number) >= 0 && (v as number) < n;
const isOneOf = <T extends string>(v: unknown, list: readonly T[]): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);

/** Each field of a look, and whether a value is one of its choices. */
const FIELDS: { [K in keyof Appearance]: (v: unknown) => boolean } = {
  skin: (v) => isIndex(v, SKIN_TONES), hair: (v) => isOneOf(v, HAIR_STYLES), hairColour: (v) => isIndex(v, HAIR_COLOURS),
  outfit: (v) => isOneOf(v, OUTFITS), outfitColour: (v) => isIndex(v, OUTFIT_COLOURS), accessory: (v) => isOneOf(v, ACCESSORIES),
  height: (v) => isOneOf(v, HEIGHTS), build: (v) => isOneOf(v, BUILDS),
};
const KEYS = Object.keys(FIELDS) as (keyof Appearance)[];

/** Every field is there and one of its choices. */
export function isAppearance(v: unknown): v is Appearance {
  if (!v || typeof v !== 'object') return false;
  const a = v as Record<string, unknown>;
  return KEYS.every((k) => FIELDS[k](a[k]));
}

/**
 * A look the app can always describe and draw (normalizeRunConfig, Ruling IU; fix round 1, I1): none at all (a run from
 * before Task 8.0c) is the slot's default, and each field that is missing or isn't one of its choices (out of range, of an
 * unknown kind, of the wrong type: a config.json edited by hand, or from a newer version) reads as the slot default's.
 */
export function appearanceSaved(saved: unknown, slot: number): Appearance {
  const base = defaultAppearance(slot);
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return base;
  const s = saved as Record<string, unknown>;
  const out = { ...base } as Record<keyof Appearance, unknown>;
  for (const k of KEYS) if (FIELDS[k](s[k])) out[k] = s[k];
  return out as unknown as Appearance;
}
