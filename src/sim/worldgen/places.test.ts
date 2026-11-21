import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { B, isSolid } from '../../shared/blocks';
import { bigWorld, fullWorld, type WorldConfig } from '../../shared/config';
import { OBJECT_DESCRIPTIONS, type GeneratedWorld, type Item, type ObjectKind, type WorldObject } from '../../shared/entities';
import { dist2, type XY } from '../../shared/geometry';
import { NavGrid } from '../nav';
import { Rng } from '../rng';
import { CELL, type VoxelGrid } from '../voxels';
import { ALL_TOOLS } from '../tools/index';
import { makeRig, stepUntilIdle } from '../tools/testkit';
import { REACH, World, withoutTreeCells } from '../world';
import { addBigPlaces, generateBig } from './big';
import { BIG } from './bigLayout';
import { addFullPlaces, generateFull } from './full';
import { FULL } from './layout';
import { stampBush } from './structures';
import { TrackShape, polylineDist, type Rect } from './terrain';

// Task 5.1: the market, the onsen and the port on the Full and Big islands (Rulings BF, CC, EJ).

const NO: WorldConfig['places'] = { market: false, onsen: false, port: false };
const ALL: WorldConfig['places'] = { market: true, onsen: true, port: true };
const PLACE_KINDS: ObjectKind[] = ['market_counter', 'onsen_pool', 'boat'];
const FLOWERS: number[] = [B.FlowerRed, B.FlowerYellow, B.FlowerWhite];
/** What a place may replace without cutting anything (Ruling EJ): air, the ground's own blocks and flowers. */
const TERRAIN: number[] = [B.Air, B.Grass, B.Dirt, B.Sand, B.Stone, B.Rock, ...FLOWERS];

const byKind = (w: GeneratedWorld, kind: ObjectKind) => w.objects.filter((o) => o.kind === kind);
const placeNamed = (w: GeneratedWorld, name: string) => w.places.find((p) => p.name === name);
const inRect = (p: XY, r: Rect, margin = 0) => p.x >= r.x0 - margin && p.x <= r.x1 + margin && p.y >= r.y0 - margin && p.y <= r.y1 + margin;
const outside = (p: XY, r: Rect) => Math.hypot(Math.max(r.x0 - p.x, 0, p.x - r.x1), Math.max(r.y0 - p.y, 0, p.y - r.y1));

/** Block at the point (x, y, h). */
const at = (g: VoxelGrid, x: number, y: number, h: number) => g.get(...g.cellOf(x, y, h));
/** Block at the top of the column at (x, y), liquids included. */
function top(g: VoxelGrid, x: number, y: number): number {
  const [i, j] = g.cellOf(x, y, 0);
  return g.get(i, j, g.topAny(i, j));
}
/** Top face of the highest solid or liquid cell at (x, y). */
function topH(g: VoxelGrid, x: number, y: number): number {
  const [i, j] = g.cellOf(x, y, 0);
  return g.dims.h0 + (g.topAny(i, j) + 1) * CELL;
}

/** The cells whose blocks differ between two islands of the same seed. */
function differing(a: GeneratedWorld, b: GeneratedWorld): number[] {
  const out: number[] = [];
  for (let c = 0; c < a.grid.data.length; c++) if (a.grid.data[c] !== b.grid.data[c]) out.push(c);
  return out;
}

/**
 * Ruling EJ: the places cut nothing. Every object and item of the places-off island is still there unchanged, and
 * every cell that differs held only terrain, air or a flower (never a structure, the track, a path or the trail), and
 * lies within `near` of a place's footprint. Returns what broke the rule, or [].
 */
function cuts(off: GeneratedWorld, on: GeneratedWorld, footprint: (p: XY) => number, near = 1.25): string[] {
  const bad: string[] = [];
  if (JSON.stringify(on.objects.slice(0, off.objects.length)) !== JSON.stringify(off.objects)) bad.push('an object changed');
  if (JSON.stringify(on.items) !== JSON.stringify(off.items)) bad.push('the items changed');
  for (const c of differing(off, on)) {
    const [i, j, k] = off.grid.fromIndex(c);
    const p = off.grid.centerOf(i, j, k);
    if (!TERRAIN.includes(off.grid.data[c]) || off.structures?.has(c)) bad.push(`block ${off.grid.data[c]} at (${p.x}, ${p.y}, ${p.h})`);
    else if (footprint(p) > near) bad.push(`(${p.x}, ${p.y}, ${p.h}) is ${footprint(p).toFixed(2)} m from every place`);
    if (bad.length > 20) break;
  }
  return bad;
}

const discDist = (c: XY, r: number) => (p: XY) => Math.max(0, dist2(p, c) - r);
const rectDist = (r: Rect) => (p: XY) => outside(p, r);
const lineDist = (pts: readonly XY[], half: number) => (p: XY) => Math.max(0, polylineDist(p.x, p.y, pts) - half);
const union = (...fs: ((p: XY) => number)[]) => (p: XY) => Math.min(...fs.map((f) => f(p)));

const FULL_COUNTER: XY = { x: 22, y: 15.5 };
const FULL_BOATS: XY[] = [{ x: 55, y: 7 }, { x: 55, y: 11 }];
const BIG_COUNTER: XY = { x: 28, y: 38 };
const BIG_ONSEN: XY = { x: 18, y: -58 };
const BIG_BOATS: XY[] = [{ x: 106, y: 7.5 }, { x: 106, y: 15.5 }];
const HOUSE_DOOR: XY = { x: FULL.house.door.x, y: FULL.house.door.y + 0.5 };   // just outside the house door
const SQUARE_SPOT: XY = { x: 28, y: 26 };                                     // the fifth Big spawn

/** Where the Full island's places reach, for the cut check: the market and its path, the onsen, the dock and its boats. */
const FULL_FOOTPRINT = union(
  rectDist(FULL.market), lineDist([{ x: 12.67, y: 15.5 }, { x: 21, y: 15.5 }], 0.5), discDist(FULL.onsen.c, 3),
  rectDist(FULL.port), ...FULL_BOATS.map((b) => discDist(b, 1.25)),
);
const BIG_FOOTPRINT = union(
  rectDist(BIG.shop), discDist(BIG_ONSEN, 3.5), rectDist(BIG.port), ...BIG_BOATS.map((b) => discDist(b, 1.25)),
);

function expectPool(w: GeneratedWorld, c: XY, r: number, what: string): WorldObject {
  const pools = byKind(w, 'onsen_pool');
  expect(pools, what).toHaveLength(1);
  const pool = pools[0];
  expect(pool).toMatchObject({ name: expect.any(String), pos: { x: c.x, y: c.y }, radius: r });
  const g = w.grid;
  // HotWater 0.75 m deep from the pool's surface, on a solid floor.
  for (const d of [0.125, 0.375, 0.625]) expect(at(g, c.x, c.y, pool.pos.h - d), `${what} water ${d} m down`).toBe(B.HotWater);
  expect(isSolid(at(g, c.x, c.y, pool.pos.h - 0.875)), `${what} floor`).toBe(true);
  expect(topH(g, c.x, c.y)).toBe(pool.pos.h);
  // Hot water all across the pool, east and south of the centre (away from the Big island's trail), inside a stone rim.
  for (let d = 0; d <= r - 0.25; d += 0.25) {
    expect(top(g, c.x + d, c.y), `${what} at ${d} m east`).toBe(B.HotWater);
    expect(top(g, c.x, c.y + d), `${what} at ${d} m south`).toBe(B.HotWater);
  }
  expect(top(g, c.x + r + 0.25, c.y), `${what} rim`).toBe(B.StoneBrick);
  expect(topH(g, c.x + r + 0.25, c.y)).toBe(pool.pos.h + 0.25);
  expect(pool.state.cells, `${what} rim cells`).not.toHaveLength(0);
  return pool;
}

function expectDock(w: GeneratedWorld, dock: Rect, boats: readonly XY[], what: string): void {
  const g = w.grid;
  for (let x = dock.x0 + 0.125; x < dock.x1; x += 0.5) {
    for (let y = dock.y0 + 0.125; y < dock.y1; y += 0.5) {
      expect(top(g, x, y), `${what} deck at (${x}, ${y})`).toBe(B.Planks);
      expect(topH(g, x, y), `${what} deck at (${x}, ${y})`).toBe(0.75);
    }
  }
  let posts = 0;
  for (let x = dock.x0 + 0.125; x < dock.x1; x += CELL) {
    for (const y of [dock.y0 + 0.125, dock.y1 - 0.125]) if (at(g, x, y, 0.4) === B.Log) posts++;
  }
  expect(posts, `${what} posts`).toBeGreaterThanOrEqual(6);
  const found = byKind(w, 'boat');
  expect(found.map((b) => b.id)).toEqual(['boat#1', 'boat#2']);
  found.forEach((b, n) => {
    expect(b.pos, b.id).toEqual({ ...boats[n], h: 0 });
    expect(b.state, b.id).toEqual({ stop: 'port', riderId: null });
    expect(b.radius, b.id).toBeGreaterThan(0);
    expect(g.surfaceH(b.pos.x, b.pos.y), `${b.id} floats on the sea`).toBeLessThan(0);
    expect(dist2(b.pos, { x: 0, y: 0 }), b.id).toBeLessThan(w.boundaryR);
  });
}

function expectPlace(w: GeneratedWorld, name: string, aliases: string[], inside: (p: XY) => boolean): void {
  const p = placeNamed(w, name);
  expect(p, name).toBeDefined();
  expect(p!.aliases, name).toEqual(aliases);
  expect(inside(p!.center), `${name} centre`).toBe(true);
  expect(p!.radius, name).toBeGreaterThan(0);
  expect(p!.description.length, name).toBeGreaterThan(20);
}

/** Every kind of object on the island has an examine description. */
function expectDescriptions(w: GeneratedWorld): void {
  for (const kind of new Set(w.objects.map((o) => o.kind))) expect(OBJECT_DESCRIPTIONS[kind], kind).toBeTruthy();
}

/**
 * An agent sent with go_to to each place by its name and by an alias, one after another from the first spawn: each walk
 * must arrive at that place, and end on the floor, the water or the deck, never on the counter.
 */
function expectGoTo(cfg: WorldConfig, gen: GeneratedWorld, targets: [target: string, place: string, maxH: number][]): void {
  const rig = makeRig(new World(cfg, gen, 3600));
  for (const [target, name, maxH] of targets) {
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target } }], ALL_TOOLS);
    const lines = stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 600);
    expect(lines.join('\n'), target).toMatch(new RegExp(`go_to: You arrived at the ${name}\\.`));
    expect(rig.ctx.agent.pos.h, target).toBeLessThanOrEqual(maxH);
  }
}

function hashOf(w: GeneratedWorld): [string, string] {
  // A tree's cells are derived from the seed (Task 6.1, Ruling FI), so the objects are hashed without them.
  const rest = JSON.stringify({ o: w.objects.map(withoutTreeCells), i: w.items, p: w.places, s: w.spawns, b: w.boundaryR });
  return [createHash('sha256').update(w.grid.data).digest('hex'), createHash('sha256').update(rest).digest('hex')];
}

let fullOff: GeneratedWorld;
let fullOn: GeneratedWorld;
beforeAll(() => {
  fullOff = generateFull(1, NO);
  fullOn = generateFull(1, ALL);
});

describe('the Full island with the market, onsen and port (Task 5.1)', () => {
  it('builds a market stall of plank posts under a cloth awning, with the counter at (22,15.5), a "Market" sign and the place', () => {
    const counters = byKind(fullOn, 'market_counter');
    expect(counters).toHaveLength(1);
    const [counter] = counters;
    expect(counter.pos).toMatchObject(FULL_COUNTER);
    expect(counter.pos.h).toBe(1);                                          // on the market's flat ground
    const cells = counter.state.cells as number[];
    expect(cells.length).toBeGreaterThan(0);
    for (const c of cells) expect(fullOn.grid.data[c]).toBe(B.Planks);
    const g = fullOn.grid;
    // The awning: cloth over the counter, high enough to walk under (floor + 2.25 m or more).
    expect(top(g, FULL_COUNTER.x, FULL_COUNTER.y)).toBe(B.Cloth);
    let awning = 0;
    let posts = 0;
    for (let x = FULL.market.x0 + 0.125; x < FULL.market.x1; x += CELL) {
      for (let y = FULL.market.y0 + 0.125; y < FULL.market.y1; y += CELL) {
        if (top(g, x, y) === B.Cloth) {
          awning++;
          expect(topH(g, x, y) - counter.pos.h, `awning at (${x}, ${y})`).toBeGreaterThanOrEqual(2.5);
        }
        if (at(g, x, y, counter.pos.h + 1.5) === B.Planks) posts++;
      }
    }
    expect(awning).toBeGreaterThan(100);
    expect(posts).toBeGreaterThanOrEqual(4);
    // Nothing of the stall leaves the market rectangle.
    for (let x = FULL.market.x0 - 1.875; x < FULL.market.x1 + 2; x += CELL) {
      for (let y = FULL.market.y0 - 1.875; y < FULL.market.y1 + 2; y += CELL) {
        if (inRect({ x, y }, FULL.market)) continue;
        expect([B.Cloth, B.Planks], `(${x}, ${y})`).not.toContain(top(g, x, y));
      }
    }
    const signs = byKind(fullOn, 'sign');
    expect(signs).toHaveLength(1);
    expect(signs[0].state.text).toBe('Market');
    expect(inRect(signs[0].pos, FULL.market, 1)).toBe(true);
    expectPlace(fullOn, 'market', ['shop', 'stall'], (p) => inRect(p, FULL.market));
  });

  it('joins the house to the market with a dirt path', () => {
    for (let x = 13.5; x <= 19; x += 0.5) expect(top(fullOn.grid, x, 15.5), `path at x ${x}`).toBe(B.Path);
    expect(top(fullOff.grid, 17, 15.5)).not.toBe(B.Path);
  });

  it('digs the onsen at (−12,−26): hot water 2.5 m round and 0.75 m deep in a stone-brick rim, with its place', () => {
    expectPool(fullOn, FULL.onsen.c, 2.5, 'Full onsen');
    expectPlace(fullOn, 'onsen', ['hot spring', 'bath'], (p) => dist2(p, FULL.onsen.c) < 0.5);
  });

  it('builds a plank dock on log posts over x 44–57, y 8–10, with two boats moored at the port, and its place', () => {
    expectDock(fullOn, FULL.port, FULL_BOATS, 'Full dock');
    expectPlace(fullOn, 'port', ['harbour', 'harbor', 'dock'], (p) => inRect(p, FULL.port));
  });

  it('gives the three new kinds of object examine descriptions', () => {
    for (const kind of PLACE_KINDS) expect(OBJECT_DESCRIPTIONS[kind], kind).toBeTruthy();
    expectDescriptions(fullOn);
  });

  it('keeps the Task 1.4 track assertions true with every place on', () => {
    const g = fullOn.grid;
    for (let a = 0; a < 360; a += 5) {
      for (const r of [35.5, 36, 36.5]) {
        const p = { x: Math.sin((a * Math.PI) / 180) * r, y: -3 - Math.cos((a * Math.PI) / 180) * r };
        expect([B.Track, B.TrackLine, B.Planks]).toContain(top(g, p.x, p.y));
        expect(g.surfaceH(p.x, p.y)).toBeLessThan(1.3);
      }
    }
    let bearingsWithLine = 0;
    for (let a = 0; a < 360; a++) {
      if ([35.875, 36, 36.125].some((r) => top(g, Math.sin((a * Math.PI) / 180) * r, -3 - Math.cos((a * Math.PI) / 180) * r) === B.TrackLine)) bearingsWithLine++;
    }
    expect(bearingsWithLine).toBeGreaterThan(0.9 * 360);
    // Ruling D: nothing solid above the track surface within 1.5 m of its centreline, and every object and item off it.
    const bad: string[] = [];
    for (let j = 0; j < g.dims.ny; j++) {
      for (let i = 0; i < g.dims.nx; i++) {
        const c = g.centerOf(i, j, 0);
        if (Math.abs(dist2(c, FULL.track.c) - FULL.track.r) > 1.5) continue;
        if (g.dims.h0 + (g.topSolid(i, j) + 1) * CELL > 1) bad.push(`(${c.x}, ${c.y})`);
      }
    }
    expect(bad).toEqual([]);
    for (const o of [...fullOn.objects, ...fullOn.items]) {
      if (o.kind !== 'bridge') expect(Math.abs(dist2(o.pos, FULL.track.c) - FULL.track.r), o.id).toBeGreaterThan(1.25);
    }
  });

  it('reaches the counter, the onsen pool and the end of the dock from the house door', () => {
    const w = new World({ ...fullWorld(1), places: ALL }, fullOn, 3600);
    const nav = new NavGrid(w);
    const byCounter = { x: FULL_COUNTER.x - 0.75, y: FULL_COUNTER.y };
    expect(dist2(byCounter, FULL_COUNTER)).toBeLessThanOrEqual(REACH);
    const toCounter = nav.findPath(HOUSE_DOOR, byCounter)!;
    expect(toCounter.reached).toBe(true);
    expect(toCounter.points.at(-1)!.h).toBeLessThan(1.5);
    const toPool = nav.findPath(HOUSE_DOOR, FULL.onsen.c)!;
    expect(toPool.reached).toBe(true);
    const dockEnd = { x: FULL.port.x1 - 0.5, y: (FULL.port.y0 + FULL.port.y1) / 2 };
    const toDock = nav.findPath(HOUSE_DOOR, dockEnd)!;
    expect(toDock.reached).toBe(true);
    expect(toDock.points.at(-1)!.h).toBe(0.75);                 // on the deck, not swimming beside it
    expect(toDock.modes.at(-1)).toBe('walk');
  });

  it('lets an agent go_to each place by its name and an alias, ending beside the counter, in the pool and on the deck', () => {
    expectGoTo({ ...fullWorld(1), places: ALL }, fullOn, [
      ['market', 'market', 1.25], ['stall', 'market', 1.25], ['onsen', 'onsen', 1.25], ['hot spring', 'onsen', 1.25],
      ['port', 'port', 0.75], ['harbour', 'port', 0.75],
    ]);
  }, 30_000);

  it('with every place off there is no market, onsen or port', () => {
    for (const kind of [...PLACE_KINDS, 'sign' as const]) expect(byKind(fullOff, kind), kind).toEqual([]);
    for (const name of ['market', 'onsen', 'port']) expect(placeNamed(fullOff, name), name).toBeUndefined();
  });

  it('builds each place on its own, and only that one', () => {
    for (const [key, kinds, place] of [
      ['market', ['market_counter', 'sign'], 'market'], ['onsen', ['onsen_pool'], 'onsen'], ['port', ['boat'], 'port'],
    ] as const) {
      const w = generateFull(1, { ...NO, [key]: true });
      for (const kind of [...PLACE_KINDS, 'sign' as const]) {
        expect(byKind(w, kind).length > 0, `${key} only: ${kind}`).toBe((kinds as readonly string[]).includes(kind));
      }
      expect(w.places.filter((p) => ['market', 'onsen', 'port'].includes(p.name)).map((p) => p.name)).toEqual([place]);
    }
  });

  it('cuts nothing: only terrain and flowers in the places change, the rest is the places-off island (Ruling EJ)', () => {
    expect(cuts(fullOff, fullOn, FULL_FOOTPRINT)).toEqual([]);
    for (const o of fullOff.objects) {
      for (const c of Array.isArray(o.state.cells) ? (o.state.cells as number[]) : []) expect(fullOn.grid.data[c], o.id).toBe(fullOff.grid.data[c]);
    }
    expect(fullOn.places.slice(0, fullOff.places.length)).toEqual(fullOff.places);
    expect(fullOn.spawns).toEqual(fullOff.spawns);
    expect(fullOn.skipped).toEqual([]);
  });

  it('adds the places after everything else without drawing on the seed: places-off island + places = places-on island', () => {
    const later = generateFull(1, NO);
    addFullPlaces(later, ALL);
    expect(Buffer.from(later.grid.data).equals(Buffer.from(fullOn.grid.data))).toBe(true);
    expect(JSON.stringify(later.objects)).toBe(JSON.stringify(fullOn.objects));
    expect(JSON.stringify(later.places)).toBe(JSON.stringify(fullOn.places));
    expect([...later.structures!].sort()).toEqual([...fullOn.structures!].sort());
  });

  it('removes nature objects and items lying in a place or within 1 m of it, voxels and all, and nothing farther (Ruling EJ)', () => {
    const gen = generateFull(1, NO);
    const loose = (id: string, kind: Item['kind'], p: XY): Item =>
      ({ id, kind, pos: { ...p, h: gen.grid.surfaceH(p.x, p.y) }, vel: null, heldBy: null, owner: null, meta: {} });
    gen.items.push(
      loose('stone#901', 'stone', { x: 23, y: 17 }),                          // in the market
      loose('shell#901', 'shell', { x: 43.25, y: 9 }),                        // 0.75 m off the dock's land end
      loose('stick#901', 'stick', { x: -12, y: -26 + 3 + 1.5 }),              // 1.5 m off the onsen's rim: stays
    );
    const bushAt = { x: -12, y: -22.5 };                                      // its berries reach into the onsen's rim
    gen.objects.push({ id: 'bush#901', ...stampBush(gen.grid, bushAt, new Rng(7)) });
    addFullPlaces(gen, ALL);
    expect(gen.items.map((i) => i.id)).not.toContain('stone#901');
    expect(gen.items.map((i) => i.id)).not.toContain('shell#901');
    expect(gen.items.map((i) => i.id)).toContain('stick#901');
    expect(gen.objects.map((o) => o.id)).not.toContain('bush#901');
    const [ci, cj] = gen.grid.cellOf(bushAt.x, bushAt.y, 0);
    for (let j = cj - 6; j <= cj + 6; j++) {
      for (let i = ci - 6; i <= ci + 6; i++) {
        for (let k = 0; k < gen.grid.dims.nh; k++) expect(gen.grid.get(i, j, k), `cell ${i},${j},${k}`).not.toBe(B.Bush);
      }
    }
    // Everything else is the places-on island's.
    expect(JSON.stringify(gen.objects)).toBe(JSON.stringify(fullOn.objects));
  });

  it('builds the same places-on island as when the places were first added (hash pin, Ruling EJ)', () => {
    // SHA-256 of generateFull(1) with every place on: its voxels, then its objects, items, places, spawns and boundary.
    expect(hashOf(fullOn)).toEqual([
      'df91b2f5df6257cf2111ca9612e583f00630d49786fe324e4fa4e009fbd17de5',
      'cb57dc8580902c145ded9b9829b9b1a383b19bfe23f13d779e7a5b8902df9a9b',
    ]);
  });
});

describe('the Big island with the market, onsen and port (Task 5.1, Rulings BF and CC)', () => {
  let bigOff: GeneratedWorld;
  let bigOn: GeneratedWorld;
  let nav: NavGrid;
  beforeAll(() => {
    bigOff = generateBig(1, NO);
    bigOn = generateBig(1, ALL);
    nav = new NavGrid(new World({ ...bigWorld(1), places: ALL }, bigOn, 3600));
  }, 60_000);

  it('puts the market counter at (28,38) in the shop, a "Market" sign by its door, and calls the shop the market too', () => {
    const counters = byKind(bigOn, 'market_counter');
    expect(counters).toHaveLength(1);
    expect(counters[0].pos).toMatchObject({ ...BIG_COUNTER, h: 1 });       // on the shop's floor
    const cells = counters[0].state.cells as number[];
    expect(cells.length).toBeGreaterThan(0);
    for (const c of cells) expect(inRect(bigOn.grid.centerOf(...bigOn.grid.fromIndex(c)), BIG.shop)).toBe(true);
    expect(at(bigOn.grid, BIG_COUNTER.x, BIG_COUNTER.y, 1.5)).toBe(B.Planks);
    const signs = byKind(bigOn, 'sign');
    expect(signs).toHaveLength(1);
    expect(signs[0].state.text).toBe('Market');
    expect(dist2(signs[0].pos, { x: 28, y: BIG.shop.y0 })).toBeLessThan(3);
    expect(placeNamed(bigOn, 'shop')!.aliases).toEqual(['store', 'market']);
    expect(placeNamed(bigOn, 'shop')!.description).toMatch(/market/);
    expect(placeNamed(bigOn, 'market')).toBeUndefined();
    expect(placeNamed(bigOff, 'shop')!.aliases).toEqual(['store']);
  });

  it('digs the onsen at (18,−58), radius 3, where the mountain trail keeps its gravel (Ruling CC)', () => {
    expectPool(bigOn, BIG_ONSEN, 3, 'Big onsen');
    expectPlace(bigOn, 'onsen', ['hot spring', 'bath'], (p) => dist2(p, BIG_ONSEN) < 0.5);
    // The trail runs through the pool's west edge: every gravel cell of the places-off island is still gravel.
    let gravel = 0;
    const [i0, j0] = bigOff.grid.cellOf(BIG_ONSEN.x - 5, BIG_ONSEN.y - 5, 0);
    const [i1, j1] = bigOff.grid.cellOf(BIG_ONSEN.x + 5, BIG_ONSEN.y + 5, 0);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        for (let k = 0; k < bigOff.grid.dims.nh; k++) {
          if (bigOff.grid.get(i, j, k) !== B.Gravel) continue;
          gravel++;
          expect(bigOn.grid.get(i, j, k), `gravel at ${i},${j},${k}`).toBe(B.Gravel);
        }
      }
    }
    expect(gravel).toBeGreaterThan(20);
  });

  it('builds the dock over x 92–110, y 10–13 with boats moored at (106,7.5) and (106,15.5), and the port', () => {
    expectDock(bigOn, BIG.port, BIG_BOATS, 'Big dock');
    expectPlace(bigOn, 'port', ['harbour', 'harbor', 'dock'], (p) => inRect(p, BIG.port));
    expectDescriptions(bigOn);
  });

  it('keeps the track arc clear: nothing above it and every object and item off it', () => {
    const track = new TrackShape(BIG.track);
    const g = bigOn.grid;
    const bad: string[] = [];
    let checked = 0;
    const [i0, j0] = g.cellOf(-2, -5, 0);
    const [i1, j1] = g.cellOf(82, 79, 0);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const c = g.centerOf(i, j, 0);
        if (track.dist(c.x, c.y) > 1.5) continue;
        checked++;
        if (g.dims.h0 + (g.topSolid(i, j) + 1) * CELL > 1) bad.push(`(${c.x}, ${c.y})`);
      }
    }
    expect(checked).toBeGreaterThan(5000);
    expect(bad).toEqual([]);
    for (const o of [...bigOn.objects, ...bigOn.items]) expect(track.dist(o.pos.x, o.pos.y), o.id).toBeGreaterThan(1.25);
  });

  it('reaches the counter, the onsen pool and the end of the dock from the square, and the lookout still from the trail', () => {
    const byCounter = { x: BIG_COUNTER.x, y: BIG_COUNTER.y - 0.75 };
    expect(dist2(byCounter, BIG_COUNTER)).toBeLessThanOrEqual(REACH);
    const toCounter = nav.findPath(SQUARE_SPOT, byCounter)!;
    expect(toCounter.reached).toBe(true);
    expect(toCounter.points.at(-1)!.h).toBeLessThan(1.5);
    expect(nav.findPath(SQUARE_SPOT, BIG_ONSEN)!.reached).toBe(true);
    const dockEnd = { x: BIG.port.x1 - 0.5, y: (BIG.port.y0 + BIG.port.y1) / 2 };
    const toDock = nav.findPath(SQUARE_SPOT, dockEnd)!;
    expect(toDock.reached).toBe(true);
    expect(toDock.points.at(-1)!.h).toBe(0.75);
    expect(toDock.modes.at(-1)).toBe('walk');
    expect(nav.findPath(BIG.mountain.trailStart, BIG.mountain.c)!.reached).toBe(true);
  });

  it('lets an agent go_to the market (the shop), the onsen and the port by name and alias', () => {
    expectGoTo({ ...bigWorld(1), places: ALL }, bigOn, [
      ['market', 'shop', 1.25], ['shop', 'shop', 1.25], ['bath', 'onsen', 1.5], ['dock', 'port', 0.75],
    ]);
  }, 60_000);

  it('with every place off there is no market counter, onsen or port; the market alone adds only the counter and the sign', () => {
    for (const kind of [...PLACE_KINDS, 'sign' as const]) expect(byKind(bigOff, kind), kind).toEqual([]);
    for (const name of ['market', 'onsen', 'port']) expect(placeNamed(bigOff, name), name).toBeUndefined();
    const market = generateBig(1, { ...NO, market: true });
    expect([...new Set(market.objects.slice(bigOff.objects.length).map((o) => o.kind))].sort()).toEqual(['market_counter', 'sign']);
    expect(market.places.map((p) => p.name)).toEqual(bigOff.places.map((p) => p.name));
  }, 30_000);

  it('cuts nothing: only terrain and flowers in the places change (Ruling EJ)', () => {
    expect(cuts(bigOff, bigOn, BIG_FOOTPRINT)).toEqual([]);
    for (const o of bigOff.objects) {
      for (const c of Array.isArray(o.state.cells) ? (o.state.cells as number[]) : []) expect(bigOn.grid.data[c], o.id).toBe(bigOff.grid.data[c]);
    }
    expect(bigOn.places.map((p) => p.name).slice(0, bigOff.places.length)).toEqual(bigOff.places.map((p) => p.name));
    expect(bigOn.skipped).toEqual([]);
    const later = generateBig(1, NO);
    addBigPlaces(later, ALL);
    expect(Buffer.from(later.grid.data).equals(Buffer.from(bigOn.grid.data))).toBe(true);
    expect(JSON.stringify(later.objects)).toBe(JSON.stringify(bigOn.objects));
  }, 30_000);

  it('builds the same places-on island as when the places were first added (hash pin, Ruling EJ)', () => {
    // SHA-256 of generateBig(1) with every place on: its voxels, then its objects, items, places, spawns and boundary.
    expect(hashOf(bigOn)).toEqual([
      'd99c5c4033be3a26c29baf25aef4e75624abe5829b20cf6ea7a1406eb198f3bb',
      '673e37f9d3c2e859a194157c09d06d70971489588fc03c77c85e059c1163aa5a',
    ]);
  });
});
