import { describe, expect, it } from 'vitest';
import { Rng } from '../sim/rng';
import { defaultAgent } from './config';
import {
  ACCESSORIES, BUILDS, HAIR_COLOURS, HAIR_PALETTE, HAIR_STYLES, HEIGHTS, OUTFITS, OUTFIT_COLOURS, OUTFIT_PALETTE, SKIN_PALETTE, SKIN_TONES,
  LOOKS_TOLD, appearanceSaved, defaultAppearance, describeLooks, isAppearance, lookPartsWords, noticedLooksLine, randomAppearance, toldLookChange,
  type Appearance,
} from './appearance';

// Task 8.0c (spec §14.1, Rulings FA, IU): each agent's looks, chosen by the owner. Data for the renderer only.

const SLOTS = [0, 1, 2, 3, 4] as const;
const TEN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

describe('the option lists (Ruling FA)', () => {
  it('has 6 skin tones, 6 hair styles in 8 colours, 5 outfits in 12 colours, 6 accessories, 3 heights and 3 builds, each named', () => {
    expect([SKIN_TONES, HAIR_STYLES.length, HAIR_COLOURS, OUTFITS.length, OUTFIT_COLOURS, ACCESSORIES.length, HEIGHTS.length, BUILDS.length])
      .toEqual([6, 6, 8, 5, 12, 6, 3, 3]);
    expect([SKIN_PALETTE.length, HAIR_PALETTE.length, OUTFIT_PALETTE.length]).toEqual([SKIN_TONES, HAIR_COLOURS, OUTFIT_COLOURS]);
    for (const p of [SKIN_PALETTE, HAIR_PALETTE, OUTFIT_PALETTE]) {
      expect(new Set(p.map((s) => s.name)).size).toBe(p.length);
      expect(new Set(p.map((s) => s.hex)).size).toBe(p.length);
    }
  });
});

describe('defaultAppearance (one look per slot)', () => {
  it('gives the five slots five clearly different looks: hair, outfit and accessory all differ', () => {
    const looks = SLOTS.map(defaultAppearance);
    for (const k of ['hair', 'outfit', 'accessory', 'outfitColour'] as const) expect(new Set(looks.map((a) => a[k])).size, k).toBe(5);
    for (const a of looks) expect(isAppearance(a)).toBe(true);
  });

  it('dresses each slot in its own agent colour, so the five stay easy to tell apart', () => {
    const names = SLOTS.map((s) => OUTFIT_PALETTE[defaultAppearance(s).outfitColour].name);
    expect(names).toEqual(['red', 'blue', 'green', 'yellow', 'purple']);
  });

  it('gives each of the ten slots its own look, dressed in its own colour', () => {
    const fields = ['skin', 'hair', 'hairColour', 'outfit', 'outfitColour', 'accessory', 'height', 'build'] as const;
    for (const i of TEN) for (const j of TEN) {
      if (i >= j) continue;
      const a = defaultAppearance(i), b = defaultAppearance(j);
      expect(fields.filter((f) => a[f] !== b[f]).length, `${i} vs ${j}`).toBeGreaterThanOrEqual(3);
    }
    for (const k of TEN) {
      expect(isAppearance(defaultAppearance(k))).toBe(true);
      expect(OUTFIT_PALETTE[defaultAppearance(k).outfitColour].name).toBe(defaultAgent(k, 'fake', 'm').color);
    }
  });

  it('returns a fresh object each time', () => {
    const a = defaultAppearance(0);
    a.skin = 5;
    expect(defaultAppearance(0).skin).not.toBe(5);
  });
});

describe('describeLooks (the fixed template 8.0d tells agents)', () => {
  it('reads "<height>, <build> build, <skin tone> skin, <hair>, <outfit>[, <accessory>]" (Ruling KB: skin tone and build too)', () => {
    const look = (change: Partial<Appearance>): string => describeLooks({ ...defaultAppearance(0), ...change });
    const brown = HAIR_PALETTE.findIndex((s) => s.name === 'brown');
    const blue = OUTFIT_PALETTE.findIndex((s) => s.name === 'blue');
    expect(look({ height: 'taller', build: 'broad', skin: 4, hair: 'long', hairColour: brown, outfit: 'dress', outfitColour: blue, accessory: 'hat' }))
      .toBe('tall, broad build, dark skin, long brown hair, blue dress, straw hat');
    expect(look({ height: 'medium', build: 'regular', skin: 1, hair: 'short', hairColour: brown, outfit: 'shirt_trousers', outfitColour: blue, accessory: 'none' }))
      .toBe('medium height, regular build, light skin, short brown hair, blue shirt and trousers');
    expect(look({ height: 'shorter', build: 'slim', skin: 0, hair: 'bun', hairColour: brown, outfit: 'overalls', outfitColour: blue, accessory: 'glasses' }))
      .toBe('short, slim build, lightest skin, brown hair in a bun, blue overalls, glasses');
    expect(look({ skin: 2, hair: 'ponytail', hairColour: brown, outfit: 'jacket', outfitColour: blue, accessory: 'scarf' }))
      .toBe('medium height, regular build, light medium skin, brown hair in a ponytail, blue jacket, scarf');
    expect(look({ skin: 5, hair: 'curly', hairColour: brown, outfit: 'robe', outfitColour: blue, accessory: 'cap' }))
      .toBe('medium height, regular build, darkest skin, curly brown hair, blue robe, cap');
    expect(look({ skin: 3, hair: 'none', outfit: 'robe', outfitColour: blue, accessory: 'flower' }))
      .toBe('medium height, regular build, medium skin, no hair, blue robe, flower behind the ear');
  });

  it("every skin tone and build has its own words, from the editor's fixed choices", () => {
    const a = defaultAppearance(0);
    expect(new Set([...Array(SKIN_TONES).keys()].map((skin) => describeLooks({ ...a, skin }))).size).toBe(SKIN_TONES);
    expect(new Set(BUILDS.map((build) => describeLooks({ ...a, build }))).size).toBe(BUILDS.length);
  });
});

describe('what agents are told of a look: one list (Task 8.0d fix round 1, Ruling KB)', () => {
  /** Every other choice of field `k` than the look's own. */
  const others = (a: Appearance, k: keyof Appearance): Appearance[] => {
    const choices: Record<keyof Appearance, readonly unknown[]> = {
      skin: [...Array(SKIN_TONES).keys()], hair: HAIR_STYLES, hairColour: [...Array(HAIR_COLOURS).keys()], outfit: OUTFITS,
      outfitColour: [...Array(OUTFIT_COLOURS).keys()], accessory: ACCESSORIES, height: HEIGHTS, build: BUILDS,
    };
    return choices[k].filter((v) => v !== a[k]).map((v) => ({ ...a, [k]: v }) as Appearance);
  };

  it('LOOKS_TOLD is exactly what describeLooks says: a change agents are told of changes the words, any other never does', () => {
    const rng = new Rng(5);
    for (let i = 0; i < 40; i++) {
      const a = randomAppearance(rng);
      for (const k of Object.keys(a) as (keyof Appearance)[]) {
        for (const b of others(a, k)) {
          expect(describeLooks(b) !== describeLooks(a), `${k}: ${JSON.stringify(a)} -> ${String(b[k])}`).toBe(toldLookChange(k, a, b));
        }
      }
    }
    // Ruling KB: every field of a look, skin tone and build included.
    expect([...LOOKS_TOLD].sort()).toEqual(['accessory', 'build', 'hair', 'hairColour', 'height', 'outfit', 'outfitColour', 'skin']);
  });

  it('hair colour is told only while there is hair to see; skin tone and build always', () => {
    const bald = { ...defaultAppearance(0), hair: 'none' as const };
    expect(toldLookChange('hairColour', bald, { ...bald, hairColour: (bald.hairColour + 1) % HAIR_COLOURS })).toBe(false);
    expect(toldLookChange('hairColour', defaultAppearance(0), { ...defaultAppearance(0), hairColour: 3 })).toBe(true);
    expect(toldLookChange('skin', defaultAppearance(0), { ...defaultAppearance(0), skin: 4 })).toBe(true);
    expect(toldLookChange('build', defaultAppearance(0), { ...defaultAppearance(0), build: 'broad' })).toBe(true);
  });

  it("the help line names the parts agents are told, in the list's order, from the same list", () => {
    expect(lookPartsWords()).toEqual(['height', 'build', 'skin tone', 'hair', 'outfit', 'accessory']);
    expect(noticedLooksLine()).toBe("Every agent is told its own and the others' height, build, skin tone, hair, outfit and accessory.");
    expect(noticedLooksLine('Red')).toBe("Every agent is told Red's height, build, skin tone, hair, outfit and accessory.");
  });
});

describe('randomAppearance', () => {
  it('always gives a valid look, the same one for the same seed, and many different ones', () => {
    const seen = new Set<string>();
    for (let seed = 1; seed <= 200; seed++) {
      const a = randomAppearance(new Rng(seed));
      expect(isAppearance(a), String(seed)).toBe(true);
      expect(randomAppearance(new Rng(seed))).toEqual(a);
      seen.add(JSON.stringify(a));
    }
    expect(seen.size).toBeGreaterThan(190);
  });

  it('reaches every option of every list', () => {
    const rng = new Rng(7);
    const all = Array.from({ length: 600 }, () => randomAppearance(rng));
    expect(new Set(all.map((a) => a.skin)).size).toBe(SKIN_TONES);
    expect(new Set(all.map((a) => a.hair)).size).toBe(HAIR_STYLES.length);
    expect(new Set(all.map((a) => a.hairColour)).size).toBe(HAIR_COLOURS);
    expect(new Set(all.map((a) => a.outfit)).size).toBe(OUTFITS.length);
    expect(new Set(all.map((a) => a.outfitColour)).size).toBe(OUTFIT_COLOURS);
    expect(new Set(all.map((a) => a.accessory)).size).toBe(ACCESSORIES.length);
    expect(new Set(all.map((a) => a.height)).size).toBe(HEIGHTS.length);
    expect(new Set(all.map((a) => a.build)).size).toBe(BUILDS.length);
  });
});

describe('isAppearance and appearanceSaved', () => {
  it('rejects anything out of range or off the lists', () => {
    const ok = defaultAppearance(1);
    expect(isAppearance(ok)).toBe(true);
    const bad: [keyof Appearance, unknown][] = [
      ['skin', SKIN_TONES], ['skin', -1], ['skin', 1.5], ['skin', '1'], ['hairColour', HAIR_COLOURS], ['outfitColour', OUTFIT_COLOURS],
      ['hair', 'mohawk'], ['outfit', 'suit'], ['accessory', 'crown'], ['height', 'giant'], ['build', 'round'],
    ];
    for (const [k, v] of bad) expect(isAppearance({ ...ok, [k]: v }), `${k}=${String(v)}`).toBe(false);
    expect(isAppearance(null)).toBe(false);
    expect(isAppearance('red')).toBe(false);
    const missing: Partial<Appearance> = { ...ok };
    delete missing.build;
    expect(isAppearance(missing)).toBe(false);
  });

  it('fills a missing look with the slot default, and each missing field from it', () => {
    expect(appearanceSaved(undefined, 3)).toEqual(defaultAppearance(3));
    expect(appearanceSaved('odd', 3)).toEqual(defaultAppearance(3));
    expect(appearanceSaved([1, 2], 3)).toEqual(defaultAppearance(3));
    expect(appearanceSaved({ hair: 'bun', skin: 2 }, 0)).toEqual({ ...defaultAppearance(0), hair: 'bun', skin: 2 });
  });

  it('brings every field the app can\'t draw back to the slot default: out of range, of an unknown kind, or of the wrong type (fix round 1, I1)', () => {
    for (const [field, values] of Object.entries(BAD) as [keyof Appearance, unknown[]][]) {
      for (const bad of values) {
        const saved = { ...defaultAppearance(1), [field]: bad };
        const fixed = appearanceSaved(saved, 3);
        expect(fixed[field], `${field}=${JSON.stringify(bad)}`).toEqual(defaultAppearance(3)[field]);
        expect(isAppearance(fixed)).toBe(true);
        expect({ ...fixed, [field]: defaultAppearance(1)[field] }).toEqual(defaultAppearance(1));    // the good fields are kept
      }
    }
  });
});

/** Values the app can't draw, for every looks field (fix round 1, I1). */
const BAD: Record<keyof Appearance, unknown[]> = {
  skin: [SKIN_TONES, -1, 1.5, '1', null, true, {}, Number.NaN, Infinity],
  hair: ['mohawk', '', 'Short', 3, null, true, {}, ['short']],
  hairColour: [HAIR_COLOURS, -1, 2.5, '2', null, false, {}, Number.NaN],
  outfit: ['suit', '', 'Dress', 0, null, true, {}],
  outfitColour: [OUTFIT_COLOURS, 99, -2, 0.5, '0', null, {}, Number.NaN],
  accessory: ['crown', '', 1, null, false, {}],
  height: ['giant', '', 2, null, {}],
  build: ['round', '', 1, null, {}],
};

describe('describeLooks never throws (fix round 1, I1)', () => {
  it('reads any field it can\'t name as the slot default\'s words, for every bad value of every field', () => {
    for (const [field, values] of Object.entries(BAD) as [keyof Appearance, unknown[]][]) {
      for (const bad of values) {
        const odd = { ...defaultAppearance(1), [field]: bad } as unknown as Appearance;
        expect(() => describeLooks(odd, 3), `${field}=${JSON.stringify(bad)}`).not.toThrow();
        expect(describeLooks(odd, 3)).toBe(describeLooks(appearanceSaved(odd, 3)));
      }
    }
    expect(describeLooks({ ...defaultAppearance(0), outfitColour: 12 })).toBe(describeLooks(defaultAppearance(0)));   // slot 0 when none is given
    expect(describeLooks(undefined as unknown as Appearance, 4)).toBe(describeLooks(defaultAppearance(4)));
  });
});
