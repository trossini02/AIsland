import { beforeAll, describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import { ALL_ILLEGAL, bigWorld, classicWorld, fullWorld, type WorldConfig } from '../../shared/config';
import type { GeneratedWorld, WorldObject } from '../../shared/entities';
import type { XY } from '../../shared/geometry';
import { besideBed, bedside } from '../beds';
import { NavGrid } from '../nav';
import { World } from '../world';
import { SPAWNS as BIG_SPAWNS } from './big';
import { BIG } from './bigLayout';
import { SPAWNS as CLASSIC_SPAWNS } from './classic';
import {
  BIG_MORE_HOMES, CLASSIC_HOUSES, COMMON_CHESTS, SPAWNS_V2, bigMoreHomes, chestRect, classicHouses, commonChestCount, fullHouses, houseSize,
  type HouseSlot,
} from './houses';
import { POST_SPOTS, POST_SPOTS_V2, SPAWNS, addPolicePost } from './full';
import { generateWorld, placeNames } from './index';
import { FULL } from './layout';
import { groundK, type Side } from './structures';
import { PATH_HALF, type Rect } from './terrain';
import { BIG_DOORS, NAMEPLATE_PLACEHOLDER } from './village';

// Task 3.2 (R-OF2, Rulings LH P1–P4 and MM): world version 2 on the Full island is version 1 plus a village of small houses,
// one per agent, each with a door, a bed, a table and a private chest, and common chests round the square.

const full = (seed: number, homes: number): WorldConfig => ({ ...fullWorld(seed), homes });
const police = (w: WorldConfig): WorldConfig => ({ ...w, law: { enforcement: 'police', officer: 'agent-1', illegal: { ...ALL_ILLEGAL } } });
const v1 = (w: WorldConfig): WorldConfig => ({ ...w, worldgenVersion: 1 });
/** Version 2 itself (version 3, the newest, also leaves out the running track: Task TR), for the checks against version 1. */
const v2 = (w: WorldConfig): WorldConfig => ({ ...w, worldgenVersion: 2 });
/** One house count per size step (Ruling MM), the largest of each, so every house spot is built: roomy, medium and small. */
const STEPS = [4, 7, 10] as const;
const NATURE: string[] = ['tree', 'bush', 'mushroom_patch', 'fallen_log', 'palm', 'tide_pool'];
/** What a house, a chest or levelled ground may replace (Ruling EJ: the village cuts nothing but nature and loose items). */
const TERRAIN: number[] = [B.Air, B.Grass, B.Dirt, B.FlowerRed, B.FlowerYellow, B.FlowerWhite];

const inRect = (p: XY, r: Rect): boolean => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
const outside = (p: XY, r: Rect): number => Math.hypot(Math.max(r.x0 - p.x, 0, p.x - r.x1), Math.max(r.y0 - p.y, 0, p.y - r.y1));
const middle = (r: Rect): XY => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });
const inset = (r: Rect, d: number): Rect => ({ x0: r.x0 + d, x1: r.x1 - d, y0: r.y0 + d, y1: r.y1 - d });
const byKind = (g: GeneratedWorld, kind: WorldObject['kind']): WorldObject[] => g.objects.filter((o) => o.kind === kind);
const homesOf = (g: GeneratedWorld): WorldObject[] => byKind(g, 'home');
const areaOf = (o: WorldObject): Rect => o.state.area as Rect;
/** One step out of a door, 1 m along its wall's outward normal. */
const OUT: Record<Side, XY> = { north: { x: 0, y: -1 }, south: { x: 0, y: 1 }, west: { x: -1, y: 0 }, east: { x: 1, y: 0 } };
const outOf = (door: WorldObject): XY => ({ x: door.pos.x + OUT[door.state.side as Side].x, y: door.pos.y + OUT[door.state.side as Side].y });
/** Where a door object stands for a door at `at` on `side` of `area`: on the wall line, one voxel in. */
function doorPos(area: Rect, side: Side, at: number): XY {
  switch (side) {
    case 'north': return { x: at, y: area.y0 + 0.125 };
    case 'south': return { x: at, y: area.y1 - 0.125 };
    case 'west': return { x: area.x0 + 0.125, y: at };
    case 'east': return { x: area.x1 - 0.125, y: at };
  }
}
const doorAt = (s: HouseSlot): number => (s.door === 'north' || s.door === 'south' ? (s.rect.x0 + s.rect.x1) / 2 : (s.rect.y0 + s.rect.y1) / 2);

describe('house sizes: smaller houses when there are many (Ruling MM)', () => {
  it('roomy (6 m) for up to 4 houses, medium (5 m) for 5 to 7, small (4 m) for 8 to 10', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(houseSize)).toEqual([6, 6, 6, 6, 5, 5, 5, 4, 4, 4]);
  });

  it('lays out exactly N square houses of that size, apart from each other', () => {
    for (let n = 1; n <= 10; n++) {
      const slots = fullHouses(n);
      expect(slots, `${n} houses`).toHaveLength(n);
      for (const [k, s] of slots.entries()) {
        expect([s.rect.x1 - s.rect.x0, s.rect.y1 - s.rect.y0], `${n} houses, house ${k + 1}`).toEqual([houseSize(n), houseSize(n)]);
        for (const t of slots.slice(k + 1)) {
          const apart = t.rect.x0 >= s.rect.x1 + 0.25 || t.rect.x1 <= s.rect.x0 - 0.25 || t.rect.y0 >= s.rect.y1 + 0.25 || t.rect.y1 <= s.rect.y0 - 0.25;
          expect(apart, `${n} houses: ${JSON.stringify(s.rect)} and ${JSON.stringify(t.rect)}`).toBe(true);
        }
      }
    }
  });

  it('ten small houses are the planned village; a row keeps its door wall and grows away from the square', () => {
    // The plan's ten spots; homes 6 and 7 stand behind the south row (the plan's 8 and 9), and 8 and 9 at the west ends of
    // the front rows (the plan's 6 and 7), so that medium houses, of which there are at most seven, never reach the forest.
    expect(fullHouses(10)).toEqual([
      { rect: { x0: 4, x1: 8, y0: 6, y1: 10 }, door: 'south' },
      { rect: { x0: 3.5, x1: 7.5, y0: 19.5, y1: 23.5 }, door: 'north' },
      { rect: { x0: 13.5, x1: 17.5, y0: 18.5, y1: 22.5 }, door: 'west' },
      { rect: { x0: -0.25, x1: 3.75, y0: 6, y1: 10 }, door: 'south' },
      { rect: { x0: -0.75, x1: 3.25, y0: 19.5, y1: 23.5 }, door: 'north' },
      { rect: { x0: 3.5, x1: 7.5, y0: 24.25, y1: 28.25 }, door: 'south' },
      { rect: { x0: -0.75, x1: 3.25, y0: 24.25, y1: 28.25 }, door: 'south' },
      { rect: { x0: -4.5, x1: -0.5, y0: 6, y1: 10 }, door: 'south' },
      { rect: { x0: -5, x1: -1, y0: 19.5, y1: 23.5 }, door: 'north' },
      { rect: { x0: -5, x1: -1, y0: 24.25, y1: 28.25 }, door: 'south' },
    ]);
    // Bigger houses keep the door walls where they are (y 10 north of the square, y 19.5 south of it, x 13.5 for house 3).
    for (const n of [4, 7]) {
      const [h1, h2, h3] = fullHouses(n);
      expect([h1.rect.y1, h2.rect.y0, h3.rect.x0, h1.rect.x1, h2.rect.x1, h3.rect.y0]).toEqual([10, 19.5, 13.5, 8, 7.5, 18.5]);
    }
  });
});

describe('world version 2 on the Full island: version 1 plus the village', () => {
  const builds: Record<string, GeneratedWorld> = {};
  const gen = (w: WorldConfig): GeneratedWorld => (builds[JSON.stringify(w)] ??= generateWorld(w));
  beforeAll(() => {
    for (const seed of [1, 918679849]) {
      gen(v1(full(seed, 10)));
      for (const n of STEPS) gen(full(seed, n));
    }
  }, 120_000);

  it('everything of version 1 is there, but for the cabin chest (now common) and nature or loose items by a house or chest', { timeout: 60_000 }, () => {
    for (const seed of [1, 918679849]) {
      const a = gen(v1(full(seed, 10)));
      for (const n of STEPS) {
        const b = gen(v2(full(seed, n)));
        const at = `seed ${seed}, ${n} houses`;
        const prints = [...fullHouses(n).map((s) => s.rect), ...COMMON_CHESTS.full.slice(0, commonChestCount(n)).map(chestRect)];
        const byVillage = (p: XY, reach = 0): boolean => prints.some((r) => outside(p, r) <= 1 + reach + 1e-9);
        const cleared = new Set<number>();
        for (const o of a.objects) {
          const now = b.objects.find((x) => x.id === o.id);
          if (!now) {
            expect(NATURE, `${at}: ${o.id} gone`).toContain(o.kind);
            expect(byVillage(o.pos, o.radius + 1.75), `${at}: ${o.id} gone`).toBe(true);
            for (const c of Array.isArray(o.state.cells) ? (o.state.cells as number[]) : []) cleared.add(c);
            continue;
          }
          const want = o.id === 'chest#1' ? { ...o, state: { ...o.state, items: [], common: true } } : o;
          expect(JSON.stringify(now), `${at}: ${o.id}`).toBe(JSON.stringify(want));
        }
        for (const it of a.items) {
          const now = b.items.find((x) => x.id === it.id);
          if (!now) expect(byVillage(it.pos), `${at}: ${it.id} gone`).toBe(true);
          else expect(JSON.stringify(now), `${at}: ${it.id}`).toBe(JSON.stringify(it));
        }
        // Cut nothing: each voxel that changed was terrain, a flower or a cleared nature object's, by a house or a chest.
        const { grid } = a;
        for (let c = 0; c < grid.data.length; c++) {
          if (a.grid.data[c] === b.grid.data[c]) continue;
          const p = grid.centerOf(...grid.fromIndex(c));
          if (cleared.has(c)) continue;
          expect(TERRAIN, `${at}: block ${a.grid.data[c]} at ${p.x},${p.y},${p.h}`).toContain(a.grid.data[c]);
          expect(byVillage(p), `${at}: cell at ${p.x},${p.y}`).toBe(true);
        }
        // Version 1's places stay, but the cabin is no longer "home"; the houses and the square follow them.
        const cabin = a.places.find((p) => p.name === 'house')!;
        expect(b.places.slice(0, a.places.length)).toEqual(a.places.map((p) => (p === cabin ? { ...p, aliases: ['cabin'] } : p)));
        expect(b.places.slice(a.places.length).map((p) => p.name)).toEqual([...fullHouses(n).map((_, k) => `home ${k + 1}`), 'village square']);
      }
    }
  });

  it('builds exactly N houses, each with a door, a bed, a table, a private chest and a nameplate', { timeout: 60_000 }, () => {
    for (const n of [1, 4, 5, 7, 10]) {
      const g = (STEPS as readonly number[]).includes(n) ? gen(full(1, n)) : generateWorld(full(1, n));
      const slots = fullHouses(n);
      const homes = homesOf(g);
      expect(homes.map((h) => h.name), `${n} houses`).toEqual(slots.map((_, k) => `home ${k + 1}`));
      for (const [k, home] of homes.entries()) {
        const slot = slots[k];
        const at = `${n} houses, home ${k + 1}`;
        expect(home.state, at).toEqual({ slot: k + 1, owner: null, area: slot.rect });
        expect([home.pos.x, home.pos.y, home.radius], at).toEqual([middle(slot.rect).x, middle(slot.rect).y, houseSize(n) / 2]);
        const inside = (kind: WorldObject['kind']) => byKind(g, kind).filter((o) => inRect(o.pos, slot.rect));
        expect(inside('bed'), at).toHaveLength(1);
        expect(inside('table'), at).toHaveLength(1);
        const [chest] = inside('chest');
        expect(inside('chest'), at).toHaveLength(1);
        expect(chest.state.items, at).toEqual([]);
        expect(chest.state.common, at).toBeUndefined();
        const doors = byKind(g, 'door').filter((d) => d.state.slot === k + 1);
        expect(doors, at).toHaveLength(1);
        expect(doors[0].pos, at).toMatchObject(doorPos(slot.rect, slot.door, doorAt(slot)));
        expect(doors[0].pos.h, at).toBe(home.pos.h);
        expect(doors[0].state, at).toEqual({ open: false, closed: true, side: slot.door, area: slot.rect, slot: k + 1 });
        expect(doors[0].radius, at).toBe(0.5);
        const plates = byKind(g, 'nameplate').filter((p) => p.state.slot === k + 1);
        expect(plates, at).toHaveLength(1);
        expect(plates[0].state.text, at).toBe(NAMEPLATE_PLACEHOLDER);
        expect((plates[0].state.cells as number[]).length, at).toBeGreaterThan(0);
        expect(outside(plates[0].pos, slot.rect), at).toBeCloseTo(0.25);           // one voxel outside the door wall
        for (const o of [...inside('bed'), ...inside('table'), chest]) expect((o.state.cells as number[]).length, `${at}: ${o.kind}`).toBeGreaterThan(0);
      }
      // The cabin: its chest is now everyone's, and it has a door object too (in the south wall, at x 14).
      const cabinChest = g.objects.find((o) => o.id === 'chest#1')!;
      expect(cabinChest.state).toMatchObject({ items: [], common: true });
      const cabinDoor = byKind(g, 'door').filter((d) => d.state.slot === undefined);
      expect(cabinDoor.map((d) => [d.pos.x, d.pos.y, d.state.side, d.state.area])).toEqual([[14, FULL.house.y1 - 0.125, 'south', { x0: 10, x1: 18, y0: 0, y1: 6 }]]);
      expect(cabinDoor[0].id).toBe('door#1');
      expect(g.places.find((p) => p.name === 'house')!.aliases).toEqual(['cabin']);
      expect(g.places.find((p) => p.name === 'village square')).toMatchObject({ aliases: ['square', 'village'], center: { x: 3.5, y: 15 }, radius: 6 });
    }
  });

  it('a house of each size holds two side windows and an open doorway, at the height the furniture expects', () => {
    for (const n of STEPS) {
      const g = gen(full(1, n));
      for (const [k, slot] of fullHouses(n).entries()) {
        const home = homesOf(g)[k];
        const at = `${n} houses, home ${k + 1}`;
        const cell = (p: XY, up: number) => g.grid.get(...g.grid.cellOf(p.x, p.y, home.pos.h + up));
        // The doorway: open from the floor to 2 m, in the middle of the door wall.
        const door = doorPos(slot.rect, slot.door, doorAt(slot));
        for (const up of [0.1, 1, 2]) expect(cell(door, up), `${at}: doorway at ${up} m`).toBe(B.Air);
        // A window in the middle of each wall beside the door wall, 1.0–1.75 m up; the wall below it is there.
        const m = middle(slot.rect);
        const sides: XY[] = slot.door === 'north' || slot.door === 'south'
          ? [{ x: slot.rect.x0 + 0.125, y: m.y }, { x: slot.rect.x1 - 0.125, y: m.y }]
          : [{ x: m.x, y: slot.rect.y0 + 0.125 }, { x: m.x, y: slot.rect.y1 - 0.125 }];
        for (const w of sides) {
          expect(cell(w, 1.4), `${at}: window`).toBe(B.Air);
          expect(cell(w, 0.5), `${at}: wall under the window`).toBe(B.Planks);
        }
      }
    }
  });

  it('every house door is reachable from spawn 0, and the bed in every house from its door, at every size', { timeout: 60_000 }, () => {
    for (const cfg of [...STEPS.map((n) => full(1, n)), police(full(1, 10))]) {
      const g = cfg.law.enforcement === 'police' ? generateWorld(cfg) : gen(cfg);
      const w = new World(cfg, g, 3600);
      const nav = new NavGrid(w);
      for (const home of homesOf(g)) {
        const at = `${cfg.homes} houses${cfg.law.enforcement === 'police' ? ', police' : ''}, ${home.name}`;
        const door = byKind(g, 'door').find((d) => d.state.slot === home.state.slot)!;
        const bed = byKind(g, 'bed').find((b) => inRect(b.pos, areaOf(home)))!;
        const out = outOf(door);
        expect(nav.findPath(w.spawns[0], out)!.reached, `${at}: to the door`).toBe(true);
        // Task 2.5's bedside finds a spot inside the walls, beside the bed, that a walk from the door reaches (Ruling MM).
        const spot = bedside(w, nav, out, bed);
        expect(spot, `${at}: a spot beside the bed`).not.toBeNull();
        expect(inRect(spot!, inset(areaOf(home), 0.25)), `${at}: the spot is inside`).toBe(true);
        expect(besideBed(w, spot!, bed), at).toBe(true);
        expect(nav.findPath(out, spot!)!.reached, `${at}: from the door to the bed`).toBe(true);
      }
    }
  });

  it('puts 1, 2 and 4 common chests for 3, 4 and 10 houses, outside every house', { timeout: 60_000 }, () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(commonChestCount)).toEqual([1, 1, 1, 2, 2, 2, 3, 3, 3, 4]);
    for (const [n, count] of [[3, 1], [4, 2], [10, 4]] as const) {
      const g = gen(full(1, n));
      const common = byKind(g, 'chest').filter((c) => c.state.common === true && c.id !== 'chest#1');
      expect(common.map((c) => ({ x: c.pos.x, y: c.pos.y })), `${n} houses`).toEqual(COMMON_CHESTS.full.slice(0, count));
      for (const c of common) {
        expect(c.state.items).toEqual([]);
        expect((c.state.cells as number[]).length).toBeGreaterThan(0);
        expect(homesOf(g).some((h) => inRect(c.pos, areaOf(h))), `${n} houses: ${c.id}`).toBe(false);
      }
    }
  });

  it('has ten spawn spots, the first five as before, each walkable and outside every house', { timeout: 60_000 }, () => {
    expect(SPAWNS_V2.full.slice(0, 5)).toEqual(SPAWNS);
    for (const n of STEPS) {
      const cfg = full(1, n);
      const g = gen(cfg);
      expect(g.spawns.map(({ x, y }) => ({ x, y })), `${n} houses`).toEqual(SPAWNS_V2.full);
      expect(g.spawns.slice(0, 5).map(({ x, y }) => ({ x, y }))).toEqual(SPAWNS.map(({ x, y }) => ({ x, y })));
      const w = new World(cfg, g, 3600);
      const nav = new NavGrid(w);
      for (const [i, s] of g.spawns.entries()) {
        expect(homesOf(g).every((h) => outside(s, areaOf(h)) >= 0.75), `${n} houses: spawn ${i}`).toBe(true);
        expect(s.h, `${n} houses: spawn ${i} is dry`).toBeGreaterThan(0.2);
        expect(nav.findPath(g.spawns[0], s)!.reached, `${n} houses: spawn ${i}`).toBe(true);
      }
    }
  });

  it('a police run keeps its post at the first spot with ten houses, and at every size', { timeout: 120_000 }, () => {
    const spot = POST_SPOTS[0];
    const runs = [...Array.from({ length: 10 }, (_, i) => full(i + 1, 10)), ...[1, 2, 3].flatMap((seed) => [full(seed, 4), full(seed, 7)])];
    for (const cfg of runs) {
      const g = generateWorld(police(cfg));
      const at = `seed ${cfg.seed}, ${cfg.homes} houses`;
      expect(g.places.find((p) => p.name === 'police post')!.center, at).toEqual(middle(spot));
      expect(g.skipped, at).toEqual([]);
      // Its door object, last of the doors: the north wall, 1.5 m in from the west corner.
      const doors = byKind(g, 'door');
      expect(doors.at(-1)!.pos, at).toMatchObject({ x: spot.x0 + 1.5, y: spot.y0 + 0.125 });
      expect(doors.at(-1)!.state, at).toEqual({ open: false, closed: true, side: 'north', area: { x0: spot.x0, x1: spot.x1, y0: spot.y0, y1: spot.y1 } });
      expect(doors.at(-1)!.pos.h, at).toBe(byKind(g, 'police_desk')[0].pos.h);
    }
  });

  it("on version 2 the police post's spare spots stand clear of the village, and version 1 keeps its own (Ruling MN)", { timeout: 120_000 }, () => {
    // Version 1's spare spots now lie under the village (homes 5 and 9; common chest 1 and home 2), so version 2 has its own,
    // east of the cabin. Its first spot is version 1's first.
    expect(POST_SPOTS.map((s) => [s.x0 - FULL.police.x0, s.y0 - FULL.police.y0])).toEqual([[0, 0], [0, 7], [7, 3]]);
    expect(POST_SPOTS_V2[0]).toEqual(POST_SPOTS[0]);
    for (const seed of [1, 918679849]) {
      for (const n of [1, ...STEPS]) {
        for (const spare of POST_SPOTS_V2.slice(1)) {
          const g = generateWorld(full(seed, n));                     // no post: is the spare free beside the village?
          expect(addPolicePost(g, [spare]), `seed ${seed}, ${n} houses, spare at ${spare.x0},${spare.y0}`).toEqual(spare);
          expect(g.skipped, `seed ${seed}, ${n} houses`).toEqual([]);
        }
      }
    }
  });
});

// Task 3.3 (Rulings LH P1–P3 and MM): version 2 on the Big and Classic islands. Big keeps its five 7 m homes and adds homes
// 6 to 10, small houses on a back lane behind them; Classic gets one small house per agent round its meadow.

const big = (seed: number, homes: number): WorldConfig => ({ ...bigWorld(seed), homes });
const classic = (seed: number, homes: number): WorldConfig => ({ ...classicWorld(seed), homes });
/** What a village may replace on a version-1 island (Ruling EJ): the ground's own blocks, air and flowers. */
const GROUND: number[] = [B.Air, B.Grass, B.Dirt, B.Sand, B.Stone, B.Rock, B.FlowerRed, B.FlowerYellow, B.FlowerWhite];
const plates = (g: GeneratedWorld): WorldObject[] => byKind(g, 'nameplate');
/** The outside of a house's door, 1 m out, for a slot. */
const outOfSlot = (s: HouseSlot): XY => {
  const d = doorPos(s.rect, s.door, doorAt(s));
  return { x: d.x + OUT[s.door].x, y: d.y + OUT[s.door].y };
};
/** The ground block at a map point (what a path is laid on). */
const topBlock = (g: GeneratedWorld, p: XY): number => {
  const [i, j] = g.grid.cellOf(p.x, p.y, 0);
  return g.grid.get(i, j, groundK(g.grid, i, j));
};

/**
 * Version 2 is version 1 plus the village (Ruling EJ): every object and item of version 1 is still there as it was (or as
 * `changed(o)` says it may differ), but for nature or loose items near the village (`near`); every voxel that differs held
 * only ground, air or a flower (never a structure), or a cleared nature object's, near the village.
 */
function expectVersion1Plus(
  a: GeneratedWorld, b: GeneratedWorld, near: (p: XY, reach?: number) => boolean, changed: (o: WorldObject) => WorldObject, at: string,
): void {
  const cleared = new Set<number>();
  for (const o of a.objects) {
    const now = b.objects.find((x) => x.id === o.id);
    if (!now) {
      expect(NATURE, `${at}: ${o.id} gone`).toContain(o.kind);
      expect(near(o.pos, o.radius + 1.75), `${at}: ${o.id} gone`).toBe(true);
      for (const c of Array.isArray(o.state.cells) ? (o.state.cells as number[]) : []) cleared.add(c);
      continue;
    }
    expect(JSON.stringify(now), `${at}: ${o.id}`).toBe(JSON.stringify(changed(o)));
  }
  for (const it of a.items) {
    const now = b.items.find((x) => x.id === it.id);
    if (!now) expect(near(it.pos), `${at}: ${it.id} gone`).toBe(true);
    else expect(JSON.stringify(now), `${at}: ${it.id}`).toBe(JSON.stringify(it));
  }
  for (let c = 0; c < a.grid.data.length; c++) {
    if (a.grid.data[c] === b.grid.data[c] || cleared.has(c)) continue;
    const p = a.grid.centerOf(...a.grid.fromIndex(c));
    expect(GROUND, `${at}: block ${a.grid.data[c]} at ${p.x},${p.y},${p.h}`).toContain(a.grid.data[c]);
    expect(a.structures?.has(c) ?? false, `${at}: structure cell at ${p.x},${p.y},${p.h}`).toBe(false);
    expect(near(p), `${at}: cell at ${p.x},${p.y}`).toBe(true);
  }
}

describe('world version 2 on the Big island: homes 6 to 10 on a back lane behind homes 1 to 5 (Task 3.3)', () => {
  const builds: Record<string, GeneratedWorld> = {};
  const gen = (w: WorldConfig): GeneratedWorld => (builds[JSON.stringify(w)] ??= generateWorld(w));
  const SEEDS = [1, 909146722];
  const BUILDINGS: Rect[] = [BIG.townHall, BIG.police, BIG.library, BIG.shop];
  const LANES = 'A home on the village lanes, with a bed, a table and a chest.';
  beforeAll(() => {
    for (const seed of SEEDS) for (const w of [v1(big(seed, 10)), big(seed, 10)]) gen(w);
    gen(big(1, 7));
  }, 180_000);
  /** Each seed with ten homes (small), and seed 1 with seven (medium homes 6 and 7). */
  const RUNS: [number, number][] = [...SEEDS.map((seed): [number, number] => [seed, 10]), [1, 7]];

  it('the back lots: homes 6 to 10 are houseSize(count) m, centred in their 7 m lots, their doors north on the lane', () => {
    expect(BIG_MORE_HOMES).toEqual([-2, 17, -11.5, 26.5, -21].map((x0) => ({ x0, x1: x0 + 7, y0: 57, y1: 64 })));
    for (let n = 1; n <= 10; n++) {
      const slots = bigMoreHomes(n);
      expect(slots, `${n} homes`).toHaveLength(Math.max(0, n - 5));
      for (const [i, s] of slots.entries()) {
        const lot = BIG_MORE_HOMES[i];
        expect(s.door).toBe('north');
        expect([s.rect.x1 - s.rect.x0, s.rect.y1 - s.rect.y0], `${n} homes, home ${i + 6}`).toEqual([houseSize(n), houseSize(n)]);
        expect([middle(s.rect).x, s.rect.y0], `${n} homes, home ${i + 6}`).toEqual([middle(lot).x, lot.y0]);
      }
    }
    expect(bigMoreHomes(10)[0]).toEqual({ rect: { x0: -0.5, x1: 3.5, y0: 57, y1: 61 }, door: 'north' });
    expect(bigMoreHomes(6)[0]).toEqual({ rect: { x0: -1, x1: 4, y0: 57, y1: 62 }, door: 'north' });
  });

  it('keeps homes 1 to 5 where they were and adds homes 6 to N behind them, each door reachable from spawn 0 and its bed from its door', { timeout: 120_000 }, () => {
    for (const [seed, n] of RUNS) {
      const cfg = big(seed, n);
      const g = gen(cfg);
      const homes = homesOf(g);
      expect(homes.map((h) => h.name)).toEqual(Array.from({ length: n }, (_, k) => `home ${k + 1}`));
      expect(homes.map((h) => h.state.area)).toEqual([...BIG.homes.map((r) => ({ ...r })), ...bigMoreHomes(n).map((s) => s.rect)]);
      expect(homes.map((h) => h.radius)).toEqual([...BIG.homes.map(() => 3.5), ...bigMoreHomes(n).map(() => houseSize(n) / 2)]);
      const w = new World(cfg, g, 3600);
      const nav = new NavGrid(w);
      for (const [k, home] of homes.entries()) {
        const at = `seed ${seed}, ${n} homes, ${home.name}`;
        const area = areaOf(home);
        const doors = byKind(g, 'door').filter((d) => d.state.slot === k + 1);
        expect(doors, at).toHaveLength(1);
        expect(doors[0].pos, at).toMatchObject(doorPos(area, 'north', middle(area).x));
        expect(doors[0].pos.h, at).toBe(home.pos.h);
        expect(doors[0].state, at).toEqual({ open: false, closed: true, side: 'north', area, slot: k + 1 });
        const inside = (kind: WorldObject['kind']) => byKind(g, kind).filter((o) => inRect(o.pos, area));
        expect([inside('bed').length, inside('table').length, inside('chest').length], at).toEqual([1, 1, 1]);
        expect(inside('chest')[0].state.common, at).toBeUndefined();
        const out = outOf(doors[0]);
        expect(nav.findPath(w.spawns[0], out)!.reached, `${at}: to the door`).toBe(true);
        const spot = bedside(w, nav, out, inside('bed')[0]);
        expect(spot, `${at}: a spot beside the bed`).not.toBeNull();
        expect(inRect(spot!, inset(area, 0.25)), `${at}: the spot is inside`).toBe(true);
        expect(nav.findPath(out, spot!)!.reached, `${at}: from the door to the bed`).toBe(true);
      }
      // Homes 6 to N have their nameplates by slot; homes 1 to 5 keep version 1's, found where they hang.
      expect(plates(g).filter((p) => p.state.slot !== undefined).map((p) => p.state.slot)).toEqual(bigMoreHomes(n).map((_, i) => i + 6));
      expect(plates(g).filter((p) => p.state.slot === undefined)).toHaveLength(5);
      // The back lane runs from the path to the pier (x 15.75) past every new door, with a stub to each door, and no farther.
      const doors = bigMoreHomes(n).map(doorAt);
      for (const x of doors) {
        for (const y of [55.5, 56.5]) expect(topBlock(g, { x, y }), `seed ${seed}, ${n} homes: lane at ${x},${y}`).toBe(B.Path);
      }
      const [west, east] = [Math.min(...doors, 15.75), Math.max(...doors, 15.75)];
      for (const x of [west, (west + east) / 2, 15.75, east]) expect(topBlock(g, { x, y: 55.5 }), `seed ${seed}, ${n} homes: lane at ${x}`).toBe(B.Path);
      for (const x of [west - 2, east + 2]) expect(topBlock(g, { x, y: 55.5 }), `seed ${seed}, ${n} homes: no lane at ${x}`).not.toBe(B.Path);
    }
  });

  it('every other building gets a door object too: the town hall, the police station, the library and the shop', () => {
    const g = gen(big(1, 10));
    const doors = byKind(g, 'door');
    expect(BIG_DOORS.map((d) => [d.area, d.side, d.at])).toEqual([
      [BIG.townHall, 'south', 28], [BIG.police, 'west', 21], [BIG.library, 'east', 21], [BIG.shop, 'north', 28],
    ]);
    expect(doors.slice(0, 4).map((d) => d.state)).toEqual(BIG_DOORS.map((d) => ({
      open: false, closed: true, side: d.side, area: { x0: d.area.x0, x1: d.area.x1, y0: d.area.y0, y1: d.area.y1 },
    })));
    for (const [i, d] of BIG_DOORS.entries()) {
      const door = doors[i];
      expect(door.pos, door.id).toMatchObject(doorPos(d.area, d.side, d.at));
      // It stands in the doorway on the floor: the floor's planks under it, open air above it.
      expect(g.grid.get(...g.grid.cellOf(door.pos.x, door.pos.y, door.pos.h - 0.1)), door.id).toBe(B.Planks);
      for (const up of [0.1, 1, 2]) expect(g.grid.get(...g.grid.cellOf(door.pos.x, door.pos.y, door.pos.h + up)), `${door.id} at ${up} m`).toBe(B.Air);
    }
    expect(doors).toHaveLength(4 + 10);
  });

  it('with two agents the Big island still has its five homes, one common chest and no back lane', { timeout: 60_000 }, () => {
    const g = generateWorld(big(1, 2));
    expect(homesOf(g).map((h) => h.name)).toEqual(['home 1', 'home 2', 'home 3', 'home 4', 'home 5']);
    const common = byKind(g, 'chest').filter((c) => c.state.common === true);
    expect(common.map((c) => ({ x: c.pos.x, y: c.pos.y }))).toEqual(COMMON_CHESTS.big.slice(0, 1));
    expect(byKind(g, 'door')).toHaveLength(4 + 5);
    expect(topBlock(g, { x: -10, y: 55.5 })).not.toBe(B.Path);
  });

  it('puts commonChestCount(homes) common chests round the square, outside every building', { timeout: 60_000 }, () => {
    expect(COMMON_CHESTS.big).toEqual([{ x: 24.5, y: 28.5 }, { x: 25, y: 32.5 }, { x: 31.5, y: 28.5 }, { x: 31.5, y: 32.5 }]);
    for (const n of [7, 10]) {
      const g = gen(big(1, n));
      const common = byKind(g, 'chest').filter((c) => c.state.common === true);
      expect(common.map((c) => ({ x: c.pos.x, y: c.pos.y })), `${n} homes`).toEqual(COMMON_CHESTS.big.slice(0, commonChestCount(n)));
      for (const c of common) {
        expect(c.state.items).toEqual([]);
        expect([...BIG.homes, ...BUILDINGS].some((r) => outside(c.pos, r) < 1), c.id).toBe(false);
      }
    }
  });

  it('version 2 is version 1 plus the village: only homes 1 to 5 gain their area, and the homes are on the village lanes', { timeout: 60_000 }, () => {
    for (const [seed, n] of RUNS) {
      const a = gen(v1(big(seed, 10)));                                       // version 1 has no house count
      const b = gen(v2(big(seed, n)));
      const slots = bigMoreHomes(n);
      const doors = slots.map(doorAt);
      const lane: Rect = { x0: Math.min(...doors, 15.75) - PATH_HALF, x1: Math.max(...doors, 15.75) + PATH_HALF, y0: 55.5 - PATH_HALF, y1: 57 };
      const prints = [...slots.map((s) => s.rect), ...COMMON_CHESTS.big.slice(0, commonChestCount(n)).map(chestRect), lane];
      const near = (p: XY, reach = 0): boolean => prints.some((r) => outside(p, r) <= 1 + reach + 1e-9);
      const withArea = (o: WorldObject): WorldObject =>
        (o.kind === 'home' ? { ...o, state: { ...o.state, area: { ...BIG.homes[Number(o.state.slot) - 1] } } } : o);
      expectVersion1Plus(a, b, near, withArea, `seed ${seed}, ${n} homes`);
      expect(b.places.slice(0, a.places.length)).toEqual(a.places.map((p) => (p.name.startsWith('home ') ? { ...p, description: LANES } : p)));
      expect(b.places.slice(a.places.length)).toEqual(slots.map((s, i) => ({
        name: `home ${i + 6}`, aliases: [], center: middle(s.rect), radius: houseSize(n) / 2, description: LANES,
      })));
    }
  });

  it('has ten spawn spots, the first five as before, each walkable and outside every building', { timeout: 60_000 }, () => {
    expect(SPAWNS_V2.big.slice(0, 5)).toEqual(BIG_SPAWNS);
    const cfg = big(1, 10);
    const g = gen(cfg);
    expect(g.spawns.map(({ x, y }) => ({ x, y }))).toEqual(SPAWNS_V2.big);
    const nav = new NavGrid(new World(cfg, g, 3600));
    for (const [i, s] of g.spawns.entries()) {
      expect([...homesOf(g).map(areaOf), ...BUILDINGS].every((r) => outside(s, r) >= 0.75), `spawn ${i}`).toBe(true);
      expect(nav.findPath(g.spawns[0], s)!.reached, `spawn ${i}`).toBe(true);
    }
  });
});

describe('world version 2 on the Classic island: one small house per agent round the meadow (Task 3.3)', () => {
  const builds: Record<string, GeneratedWorld> = {};
  const gen = (w: WorldConfig): GeneratedWorld => (builds[JSON.stringify(w)] ??= generateWorld(w));
  const bare = generateWorld(v1(classic(1, 1)));
  /** Classic's eight fixed items (the big rock, four blocks and three stones) and its two palms: the same on every seed. */
  const ITEMS = bare.items.map((it) => ({ x: it.pos.x, y: it.pos.y, kind: it.kind }));
  const PALMS = byKind(bare, 'palm').map((p) => ({ x: p.pos.x, y: p.pos.y }));

  it('a table per size step: four roomy, seven medium or ten small houses, apart, clear of the eight items, the palms and the spawns', () => {
    expect(ITEMS.map((i) => i.kind).sort()).toEqual(['big_rock', 'block', 'block', 'block', 'block', 'stone', 'stone', 'stone']);
    expect(([6, 5, 4] as const).map((s) => CLASSIC_HOUSES[s].length)).toEqual([4, 7, 10]);
    for (let n = 1; n <= 10; n++) expect(classicHouses(n), `${n} houses`).toEqual(CLASSIC_HOUSES[houseSize(n)].slice(0, n));
    expect(COMMON_CHESTS.classic).toEqual([{ x: -3.5, y: 0.5 }, { x: 3, y: 0.5 }, { x: 0, y: -4.5 }, { x: 0, y: -1 }]);
    const chests = COMMON_CHESTS.classic.map(chestRect);
    for (const c of chests) for (const it of ITEMS) expect(outside(it, c), `chest at ${middle(c).x},${middle(c).y}`).toBeGreaterThan(1);
    for (const s of [6, 5, 4] as const) {
      const slots = CLASSIC_HOUSES[s];
      for (const [k, slot] of slots.entries()) {
        const at = `${s} m, house ${k + 1}`;
        const r = slot.rect;
        expect([r.x1 - r.x0, r.y1 - r.y0], at).toEqual([s, s]);
        for (const t of slots.slice(k + 1)) {
          const apart = t.rect.x0 >= r.x1 + 0.25 || t.rect.x1 <= r.x0 - 0.25 || t.rect.y0 >= r.y1 + 0.25 || t.rect.y1 <= r.y0 - 0.25;
          expect(apart, `${at} and ${JSON.stringify(t.rect)}`).toBe(true);
        }
        // Classic keeps all eight of its items: clearNature takes items within 1 m of a house, so each stands farther.
        for (const it of ITEMS) expect(outside(it, r), `${at}: ${it.kind} at ${it.x},${it.y}`).toBeGreaterThan(1);
        for (const p of PALMS) expect(outside(p, r), `${at}: palm`).toBeGreaterThan(1.5);
        for (const sp of SPAWNS_V2.classic) expect(outside(sp, r), `${at}: spawn ${sp.x},${sp.y}`).toBeGreaterThanOrEqual(0.75);
        for (const c of chests) expect(outside(middle(c), r), `${at}: chest`).toBeGreaterThan(1.5);
        // The outside of its door is open ground, not another house.
        for (const t of slots) if (t !== slot) expect(outside(outOfSlot(slot), t.rect), `${at}: its door`).toBeGreaterThanOrEqual(0.5);
      }
    }
  });

  it("ten small houses are the plan's ten", () => {
    expect(CLASSIC_HOUSES[4]).toEqual([
      { rect: { x0: -2, x1: 2, y0: 8, y1: 12 }, door: 'north' },
      { rect: { x0: -12.5, x1: -8.5, y0: -2, y1: 2 }, door: 'east' },
      { rect: { x0: 8.5, x1: 12.5, y0: -2.5, y1: 1.5 }, door: 'west' },
      { rect: { x0: -6.5, x1: -2.5, y0: -12.5, y1: -8.5 }, door: 'south' },
      { rect: { x0: -6.5, x1: -2.5, y0: 8, y1: 12 }, door: 'north' },
      { rect: { x0: 2.5, x1: 6.5, y0: 8, y1: 12 }, door: 'north' },
      { rect: { x0: -12.5, x1: -8.5, y0: 2.25, y1: 6.25 }, door: 'east' },
      { rect: { x0: 8, x1: 12, y0: 4.25, y1: 8.25 }, door: 'west' },
      { rect: { x0: 0.25, x1: 4.25, y0: -12.5, y1: -8.5 }, door: 'south' },
      { rect: { x0: -11, x1: -7, y0: 6.5, y1: 10.5 }, door: 'south' },
    ]);
  });

  it('Classic with ten houses: each on dry ground, apart from the others, every door reachable', { timeout: 120_000 }, () => {
    for (let seed = 1; seed <= 20; seed++) {
      const cfg = classic(seed, 10);
      const g = generateWorld(cfg);
      const nav = new NavGrid(new World(cfg, g, 3600));
      for (const home of homesOf(g)) {
        const at = `seed ${seed}, ${home.name}`;
        const r = areaOf(home);
        for (let y = r.y0 + 0.125; y < r.y1; y += 0.25) {
          for (let x = r.x0 + 0.125; x < r.x1; x += 0.25) expect(g.grid.standH(x, y), `${at}: dry at ${x},${y}`).toBeGreaterThanOrEqual(0.2);
        }
        const door = byKind(g, 'door').find((d) => d.state.slot === home.state.slot)!;
        expect(nav.findPath(g.spawns[0], outOf(door))!.reached, `${at}: to the door`).toBe(true);
      }
    }
  });

  it('builds exactly N houses at every size, each with a door, a bed, a table, a private chest and a nameplate, its bed reachable from its door', { timeout: 120_000 }, () => {
    for (const n of [1, ...STEPS]) {
      const cfg = classic(1, n);
      const g = gen(cfg);
      const slots = classicHouses(n);
      expect(homesOf(g).map((h) => h.name), `${n} houses`).toEqual(slots.map((_, k) => `home ${k + 1}`));
      const w = new World(cfg, g, 3600);
      const nav = new NavGrid(w);
      for (const [k, home] of homesOf(g).entries()) {
        const slot = slots[k];
        const at = `${n} houses, home ${k + 1}`;
        expect(home.state, at).toEqual({ slot: k + 1, owner: null, area: slot.rect });
        expect(home.radius, at).toBe(houseSize(n) / 2);
        const inside = (kind: WorldObject['kind']) => byKind(g, kind).filter((o) => inRect(o.pos, slot.rect));
        expect([inside('bed').length, inside('table').length, inside('chest').length], at).toEqual([1, 1, 1]);
        expect(inside('chest')[0].state.common, at).toBeUndefined();
        const door = byKind(g, 'door').filter((d) => d.state.slot === k + 1);
        expect(door, at).toHaveLength(1);
        expect(door[0].pos, at).toMatchObject(doorPos(slot.rect, slot.door, doorAt(slot)));
        expect(door[0].state, at).toEqual({ open: false, closed: true, side: slot.door, area: slot.rect, slot: k + 1 });
        expect(door[0].pos.h, at).toBe(home.pos.h);
        expect(plates(g).filter((p) => p.state.slot === k + 1), at).toHaveLength(1);
        const out = outOf(door[0]);
        expect(nav.findPath(w.spawns[0], out)!.reached, `${at}: to the door`).toBe(true);
        const spot = bedside(w, nav, out, inside('bed')[0]);
        expect(spot, `${at}: a spot beside the bed`).not.toBeNull();
        expect(inRect(spot!, inset(slot.rect, 0.25)), `${at}: the spot is inside`).toBe(true);
        expect(besideBed(w, spot!, inside('bed')[0]), at).toBe(true);
      }
      expect(byKind(g, 'door'), `${n} houses: a door for each house, nothing else`).toHaveLength(n);
      const common = byKind(g, 'chest').filter((c) => c.state.common === true);
      expect(common.map((c) => ({ x: c.pos.x, y: c.pos.y })), `${n} houses`).toEqual(COMMON_CHESTS.classic.slice(0, commonChestCount(n)));
    }
  });

  it('version 2 is version 1 plus the village, and keeps all eight items and both palms', { timeout: 120_000 }, () => {
    for (const seed of [1, 2]) {
      for (const n of STEPS) {
        const at = `seed ${seed}, ${n} houses`;
        const a = generateWorld(v1(classic(seed, n)));
        const b = gen(classic(seed, n));
        const prints = [...classicHouses(n).map((s) => s.rect), ...COMMON_CHESTS.classic.slice(0, commonChestCount(n)).map(chestRect)];
        const near = (p: XY, reach = 0): boolean => prints.some((r) => outside(p, r) <= 1 + reach + 1e-9);
        expectVersion1Plus(a, b, near, (o) => o, at);
        expect(b.items.length, at).toBe(8);
        expect(byKind(b, 'palm'), at).toHaveLength(2);
        expect(b.places.slice(0, a.places.length), at).toEqual(a.places);
        expect(b.places.slice(a.places.length), at).toEqual(classicHouses(n).map((s, k) => ({
          name: `home ${k + 1}`, aliases: [], center: middle(s.rect), radius: houseSize(n) / 2,
          description: `A small wooden home on the island, with a bed, a table and a chest. Its door faces ${s.door}.`,
        })));
      }
    }
  });

  it('has ten spawn spots, the first five as before, each walkable and outside every house', { timeout: 60_000 }, () => {
    expect(SPAWNS_V2.classic.slice(0, 5)).toEqual(CLASSIC_SPAWNS);
    for (const n of STEPS) {
      const cfg = classic(1, n);
      const g = gen(cfg);
      expect(g.spawns.map(({ x, y }) => ({ x, y })), `${n} houses`).toEqual(SPAWNS_V2.classic);
      const nav = new NavGrid(new World(cfg, g, 3600));
      for (const [i, s] of g.spawns.entries()) {
        expect(homesOf(g).every((h) => outside(s, areaOf(h)) >= 0.75), `${n} houses: spawn ${i}`).toBe(true);
        expect(nav.findPath(g.spawns[0], s)!.reached, `${n} houses: spawn ${i}`).toBe(true);
      }
    }
  });
});

describe('placeNames on version 2 Big and Classic islands (Task 3.3)', () => {
  it('matches the built places: Big lists home 1 to home max(5, N), Classic home 1 to home N', { timeout: 60_000 }, () => {
    for (const w of [big(1, 2), big(1, 10), classic(1, 2), classic(1, 10)]) {
      expect(placeNames(w), `${w.island}, ${w.homes} houses`).toEqual(generateWorld(w).places.map((p) => p.name));
    }
    expect(placeNames(big(1, 2)).filter((n) => n.startsWith('home '))).toEqual(['home 1', 'home 2', 'home 3', 'home 4', 'home 5']);
    expect(placeNames(classic(1, 2)).filter((n) => n.startsWith('home '))).toEqual(['home 1', 'home 2']);
    expect(placeNames(classic(1, 10)).filter((n) => n.startsWith('home '))).toHaveLength(10);
    expect(placeNames(v1(classic(1, 10)))).toEqual(['hill', 'big rock', 'beach', 'meadow']);
  });
});
