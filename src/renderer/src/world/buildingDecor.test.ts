import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ACCESSORIES, HAIR_STYLES, defaultAppearance } from '../../../shared/appearance';
import { B, BLOCKS } from '../../../shared/blocks';
import { bigWorld, classicWorld, fullWorld, type WorldConfig } from '../../../shared/config';
import type { GeneratedWorld } from '../../../shared/entities';
import { NavGrid, navCellAt } from '../../../sim/nav';
import { CELL, VoxelGrid } from '../../../sim/voxels';
import { World } from '../../../sim/world';
import { generateWorld } from '../../../sim/worldgen';
import { FULL } from '../../../sim/worldgen/layout';
import { AGENT_COLOURS } from './agentColours';
import { AgentModel } from './agentModel';
import { buildingDecor, BuildingLooks } from './buildingDecor';
import { WALL_TOP_M, buildingsOf, type Building } from './buildings';
import { TALLEST_BODY, decorChunk, type Decor } from './decor';
import { CHUNK } from './mesher';
import { zoneOf } from './roofCut';

// Task 5.10: the pieces that make a generated building look built (footings, corner posts, a band under the eaves,
// shutters and, on a home, a chimney), drawn from the building and the grid. Pictures only: nothing here is a block.

const RED = AGENT_COLOURS.red;
/** Shutters on a building nobody owns: plain dark wood. */
const PLAIN = 0x6b4a2e;

const islands = new Map<string, GeneratedWorld>();
/** A generated island, made once per test file. */
function island(name: string, cfg: WorldConfig): GeneratedWorld {
  let gen = islands.get(name);
  if (!gen) islands.set(name, (gen = generateWorld(cfg)));
  return gen;
}
const ISLANDS: [string, WorldConfig][] = [
  ['Full with 3 homes', { ...fullWorld(1), homes: 3 }],
  ['Full with 5 homes', { ...fullWorld(1), homes: 5 }],
  ['Full with 10 homes', { ...fullWorld(1), homes: 10 }],
  ['Big with 10 homes', { ...bigWorld(1), homes: 10 }],
  ['Classic with 7 homes', { ...classicWorld(1), homes: 7 }],
  ['Classic with 10 homes', { ...classicWorld(1), homes: 10 }],
];
const full3 = (): GeneratedWorld => island(...ISLANDS[0]);

const ofKind = (d: Decor[], kind: Decor['kind']): Decor[] => d.filter((x) => x.kind === kind);
const lo = (d: Decor, a: 'x' | 'y' | 'z'): number => d[a] - d[a === 'x' ? 'sx' : a === 'y' ? 'sy' : 'sz'] / 2;
const hi = (d: Decor, a: 'x' | 'y' | 'z'): number => d[a] + d[a === 'x' ? 'sx' : a === 'y' ? 'sy' : 'sz'] / 2;
type Box = Record<'x' | 'y' | 'z', [number, number]>;
const boxOf = (d: Decor): Box => ({ x: [lo(d, 'x'), hi(d, 'x')], y: [lo(d, 'y'), hi(d, 'y')], z: [lo(d, 'z'), hi(d, 'z')] });
/** True when two boxes share some volume (touching faces don't count). */
const overlap = (a: Box, b: Box): boolean =>
  (['x', 'y', 'z'] as const).every((k) => Math.min(a[k][1], b[k][1]) - Math.max(a[k][0], b[k][0]) > 1e-6);
const channels = (c: number): number[] => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
const lightness = (c: number): number => (Math.max(...channels(c)) + Math.min(...channels(c))) / 2;
/** The length a set of intervals covers, merged. */
function covered(spans: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [a, b] of [...spans].sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1] + 1e-6) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out.map(([a, b]) => [Number(a.toFixed(4)), Number(b.toFixed(4))]);
}

/** The door's opening of a building: 1 m along its wall, 2.25 m up from the floor, through the wall and 0.5 m either side. */
function doorway(b: Building): Box {
  const { x0, x1, y0, y1 } = b.area;
  const y: [number, number] = [b.floorH, b.floorH + 2.25];
  const along = (c: number): [number, number] => [c - 0.5, c + 0.5];
  switch (b.door.side) {
    case 'north': return { x: along(b.door.x), y, z: [y0 - 0.5, y0 + CELL + 0.5] };
    case 'south': return { x: along(b.door.x), y, z: [y1 - CELL - 0.5, y1 + 0.5] };
    case 'west': return { x: [x0 - 0.5, x0 + CELL + 0.5], y, z: along(b.door.y) };
    case 'east': return { x: [x1 - CELL - 0.5, x1 + 0.5], y, z: along(b.door.y) };
  }
}

/** Every decoration of the grid's chunks that reach within `m` metres of a building. */
function decorNear(grid: VoxelGrid, b: Building, m: number): Decor[] {
  const { x0, y0 } = grid.dims;
  const chunk = (v: number, o: number) => Math.max(0, Math.floor((v - o) / CELL / CHUNK));
  const out: Decor[] = [];
  for (let cy = chunk(b.area.y0 - m, y0); cy <= chunk(b.area.y1 + m, y0); cy++) {
    for (let cx = chunk(b.area.x0 - m, x0); cx <= chunk(b.area.x1 + m, x0); cx++) out.push(...decorChunk(grid, cx, cy));
  }
  return out.filter((d) => d.x >= b.area.x0 - m && d.x <= b.area.x1 + m && d.z >= b.area.y0 - m && d.z <= b.area.y1 + m);
}

describe('buildingDecor (Task 5.10): houses that look built', () => {
  it("a small home gets four posts, a footing on four sides with a gap at the door, a band, two shutters a window in its owner's colour, and one chimney", () => {
    const gen = full3();
    const buildings = buildingsOf(gen.objects);
    const b = buildings.find((x) => x.home === 1)!;
    expect(b.area).toEqual({ x0: 2, x1: 8, y0: 4, y1: 10 });                          // 6 m square, its door south at x 5
    expect(b.door).toEqual({ side: 'south', x: 5, y: 10 - CELL / 2 });
    const d = buildingDecor(gen.grid, b, RED);
    const { x0, x1, y0, y1 } = b.area;
    const floor = b.floorH, top = floor + WALL_TOP_M;

    // Four corner posts, 0.3 m square and 0.05 m proud, from the floor to the walls' top.
    const posts = ofKind(d, 'post');
    expect(posts).toHaveLength(4);
    for (const p of posts) {
      expect(p.colour).toBe(0x4a3020);
      expect([p.sx, p.sz].map((s) => s.toFixed(3))).toEqual(['0.300', '0.300']);
      expect(lo(p, 'y')).toBeCloseTo(floor, 6);
      expect(Math.abs(hi(p, 'y') - top)).toBeLessThan(0.02);
    }
    expect(posts.map((p) => `${lo(p, 'x').toFixed(2)},${lo(p, 'z').toFixed(2)}`).sort())
      .toEqual([`${(x0 - 0.05).toFixed(2)},${(y0 - 0.05).toFixed(2)}`, `${(x0 - 0.05).toFixed(2)},${(y1 - 0.25).toFixed(2)}`,
        `${(x1 - 0.25).toFixed(2)},${(y0 - 0.05).toFixed(2)}`, `${(x1 - 0.25).toFixed(2)},${(y1 - 0.25).toFixed(2)}`].sort());

    // A stone footing round the outside, 0.06 m proud, from under the floor to 0.3 m over it, open at the door.
    const footing = ofKind(d, 'footing');
    for (const f of footing) {
      expect(f.colour).toBe(0x8d8f96);
      expect(lo(f, 'y')).toBeCloseTo(floor - CELL, 6);
      expect(hi(f, 'y')).toBeCloseTo(floor + 0.3, 6);
    }
    const side = (s: 'north' | 'south' | 'west' | 'east') => footing.filter((f) =>
      s === 'north' ? hi(f, 'z') <= y0 + 1e-6 : s === 'south' ? lo(f, 'z') >= y1 - 1e-6 : s === 'west' ? hi(f, 'x') <= x0 + 1e-6 : lo(f, 'x') >= x1 - 1e-6);
    for (const f of side('north')) expect(lo(f, 'z')).toBeCloseTo(y0 - 0.06, 6);
    for (const f of side('west')) expect(lo(f, 'x')).toBeCloseTo(x0 - 0.06, 6);
    expect(covered(side('north').map((f) => [lo(f, 'x'), hi(f, 'x')]))).toEqual([[x0 - 0.06, x1 + 0.06]]);
    expect(covered(side('south').map((f) => [lo(f, 'x'), hi(f, 'x')]))).toEqual([[x0 - 0.06, 4.5], [5.5, x1 + 0.06]]);
    expect(covered(side('west').map((f) => [lo(f, 'z'), hi(f, 'z')]))).toEqual([[y0, y1]]);
    expect(covered(side('east').map((f) => [lo(f, 'z'), hi(f, 'z')]))).toEqual([[y0, y1]]);
    expect(footing).toHaveLength(side('north').length + side('south').length + side('west').length + side('east').length);

    // A dark band 0.15 m tall round the walls' top, under the eaves.
    const band = ofKind(d, 'band');
    expect(band.length).toBeGreaterThanOrEqual(4);
    for (const s of band) {
      expect(s.sy).toBeCloseTo(0.15, 6);
      expect(hi(s, 'y')).toBeCloseTo(top, 6);
      expect(lightness(s.colour)).toBeLessThan(lightness(BLOCKS[B.Planks].color));
    }
    expect(covered(band.filter((s) => hi(s, 'z') <= y0 + 1e-6).map((s) => [lo(s, 'x'), hi(s, 'x')]))[0][1] - x0).toBeGreaterThan(x1 - x0 - 1e-6);

    // Two shutters beside each window (one in the west wall, one in the east, from y 6.5 to 7.5), in the owner's colour,
    // 0.3 m wide, as tall as the window, on the wall's outside.
    const shutters = ofKind(d, 'shutter');
    expect(shutters).toHaveLength(4);
    for (const s of shutters) {
      expect(s.colour).toBe(RED);
      expect(s.sz).toBeCloseTo(0.3, 6);
      expect(s.sy).toBeCloseTo(0.75, 6);
      expect(lo(s, 'y')).toBeCloseTo(floor + 1, 6);
      expect(hi(s, 'x') <= x0 + 1e-6 || lo(s, 'x') >= x1 - 1e-6).toBe(true);
    }
    expect(shutters.map((s) => `${lo(s, 'x') < x0 ? 'west' : 'east'} ${lo(s, 'z').toFixed(2)}`).sort())
      .toEqual(['east 6.20', 'east 7.50', 'west 6.20', 'west 7.50']);
    for (const s of ofKind(buildingDecor(gen.grid, b, null), 'shutter')) expect(s.colour).toBe(PLAIN);

    // One chimney: stone, 0.5 m square, on the ridge line 0.75 m in from the east gable end (the door is in the middle of
    // the south wall, as far from either: the east one is taken), from the roof up to 0.6 m over the ridge, with a dark cap.
    const [chimney] = ofKind(d, 'chimney'), caps = ofKind(d, 'cap');
    expect(ofKind(d, 'chimney')).toHaveLength(1);
    expect(caps).toHaveLength(1);
    expect(chimney.colour).toBe(0x8d8f96);
    expect([chimney.sx, chimney.sz].map((s) => s.toFixed(3))).toEqual(['0.500', '0.500']);
    expect(chimney.x).toBeCloseTo(x1 - 0.75, 6);
    expect(chimney.z).toBeCloseTo((y0 + y1) / 2, 6);
    const ridge = gen.grid.surfaceH(chimney.x, chimney.z);
    expect(gen.grid.get(...gen.grid.cellOf(chimney.x - 0.1, chimney.z - 0.1, ridge - 0.1))).toBe(B.Roof);
    expect(lo(chimney, 'y')).toBeLessThanOrEqual(ridge);
    expect(lo(chimney, 'y')).toBeGreaterThan(ridge - CELL);
    expect(Math.max(hi(chimney, 'y'), hi(caps[0], 'y'))).toBeCloseTo(ridge + 0.6, 6);
    expect(lightness(caps[0].colour)).toBeLessThan(lightness(chimney.colour));
    expect(Math.abs(caps[0].x - chimney.x) + Math.abs(caps[0].z - chimney.z)).toBeLessThan(1e-6);
    // It fades with its own roof, and the walls' pieces stay when the roof is cut.
    const zones = zoneOf(buildings, gen.grid.dims);
    const own = buildings.indexOf(b);
    for (const p of [chimney, caps[0]]) expect(zones.at(p.x, p.y, p.z)).toBe(own);
    for (const p of [...posts, ...footing, ...band, ...shutters]) expect(zones.at(p.x, p.y, p.z)).toBe(-1);
  });

  it('the Full cabin gets no second chimney', () => {
    const gen = full3();
    const cabin = buildingsOf(gen.objects).find((b) => b.area.x0 === FULL.house.x0 && b.area.y0 === FULL.house.y0)!;
    expect(cabin.home).toBeNull();
    expect(ofKind(buildingDecor(gen.grid, cabin, null), 'chimney')).toEqual([]);
    // Even drawn as a home, its own stone chimney through the roof stands for the one a home gets.
    const asHome = buildingDecor(gen.grid, { ...cabin, home: 1 }, RED);
    expect(ofKind(asHome, 'chimney')).toEqual([]);
    expect(ofKind(asHome, 'cap')).toEqual([]);
    expect(ofKind(asHome, 'post')).toHaveLength(4);
    expect(ofKind(asHome, 'shutter').length).toBeGreaterThan(0);
  });

  it('nothing stands in a doorway', () => {
    for (const [name, cfg] of ISLANDS) {
      const gen = island(name, cfg);
      const buildings = buildingsOf(gen.objects);
      expect(buildings.length, name).toBeGreaterThan(3);
      const pieces = buildings.flatMap((b) => buildingDecor(gen.grid, b, b.home === null ? null : RED));
      expect(pieces.length, name).toBeGreaterThan(buildings.length * 10);
      for (const b of buildings) {
        const door = doorway(b);
        for (const p of pieces) if (overlap(boxOf(p), door)) throw new Error(`${name}: a ${p.kind} at ${p.x},${p.y},${p.z} in ${b.id}'s doorway`);
      }
    }
  }, 60_000);

  it('nobody walks through any of it', () => {
    for (const [name, cfg] of ISLANDS) {
      const gen = generateWorld(cfg);
      const buildings = buildingsOf(gen.objects);
      const world = new World(cfg, gen, 3600);
      const nav = new NavGrid(world);
      const { x0, y0 } = gen.grid.dims;
      let open = 0;
      for (const b of buildings) {
        // Its own pieces, and the overhangs, ridge caps and glass round it.
        const pieces = [...buildingDecor(gen.grid, b, RED), ...decorNear(gen.grid, b, 1).filter((d) => ['eave', 'ridge', 'glass'].includes(d.kind))];
        const first = (v: number, o: number) => o + 0.25 + 0.5 * Math.ceil((v - o - 0.25) / 0.5);
        for (let y = first(b.area.y0 - 1.5, y0); y <= b.area.y1 + 1.5; y += 0.5) {
          for (let x = first(b.area.x0 - 1.5, x0); x <= b.area.x1 + 1.5; x += 0.5) {
            const c = navCellAt(world, x, y);
            if (!nav.walkable(c)) continue;
            const h = nav.heightAt(x, y)!;
            open++;
            // A walk-map cell's middle lies on a voxel line, where two pieces along a wall meet: on a piece's edge counts.
            for (const p of pieces) {
              const inside = x >= lo(p, 'x') - 1e-9 && x <= hi(p, 'x') + 1e-9 && y >= lo(p, 'z') - 1e-9 && y <= hi(p, 'z') + 1e-9
                && Math.min(hi(p, 'y'), h + 1.8) - Math.max(lo(p, 'y'), h) > 1e-6;
              if (inside) throw new Error(`${name}: a ${p.kind} at ${p.x},${p.y},${p.z} over the walk at ${x},${y} (${h} m)`);
            }
          }
        }
      }
      expect(open, name).toBeGreaterThan(buildings.length * 20);
    }
  }, 60_000);

  // The head boxes below are TALLEST_BODY tall and 0.6 m wide: the hat's crown (0.56 m) and the hair (0.54 m) of a taller
  // body, drawn 8.5/8 the size of a medium one (agentModel: HEIGHT_SCALE).
  it('TALLEST_BODY is as tall as the tallest body drawn, standing or walking: a taller agent in a hat', () => {
    let top = 0;
    for (const hair of HAIR_STYLES) {
      for (const accessory of ACCESSORIES) {
        const m = new AgentModel('agent-1', 'red', false, { ...defaultAppearance(0), hair, accessory, height: 'taller' });
        for (const anim of ['idle', 'walk'] as const) {
          for (let n = 0; n < 12; n++) {
            m.pose(anim, 0.1 + n * 0.05);
            m.root.updateMatrixWorld(true);
            m.root.traverseVisible((o) => { if (o instanceof THREE.Mesh) top = Math.max(top, new THREE.Box3().setFromObject(o, true).max.y); });
          }
        }
      }
    }
    expect(top).toBeGreaterThan(2.1);
    expect(top).toBeLessThanOrEqual(TALLEST_BODY);
  });

  it('no roof piece meets a head under it: the tallest body, 0.6 m wide and 2.2 m tall, at any walk-map cell (5.10 fix round 1, housekeeping part 2)', () => {
    // A body stands at a walk-map cell's middle, as tall as the tallest drawn: a taller agent in a hat stands 2.16 m and
    // walks to 2.18 m (TALLEST_BODY, checked against the drawn bodies above), its hat's crown 0.6 m wide; a medium agent
    // with its hair is about 1.85 m tall and 0.54 m wide. The box it fills: ±HALF round the cell's middle, from its feet up.
    const HALF = 0.3, TALL = TALLEST_BODY;
    for (const [name, cfg] of ISLANDS) {
      const gen = generateWorld(cfg);
      const buildings = buildingsOf(gen.objects);
      const world = new World(cfg, gen, 3600);
      const nav = new NavGrid(world);
      const { x0, y0 } = gen.grid.dims;
      const first = (v: number, o: number) => o + 0.25 + 0.5 * Math.ceil((v - o - 0.25) / 0.5);
      let heads = 0;
      for (const b of buildings) {
        // Every edge in and round it: a book on a library shelf had the old 0.1 m roof edge until housekeeping part 2.
        const eaves = decorNear(gen.grid, b, 1).filter((d) => d.kind === 'eave');
        for (let y = first(b.area.y0 - 1.5, y0); y <= b.area.y1 + 1.5; y += 0.5) {
          for (let x = first(b.area.x0 - 1.5, x0); x <= b.area.x1 + 1.5; x += 0.5) {
            if (!nav.walkable(navCellAt(world, x, y))) continue;
            const h = nav.heightAt(x, y)!;
            const head: Box = { x: [x - HALF, x + HALF], y: [h, h + TALL], z: [y - HALF, y + HALF] };
            heads++;
            for (const p of eaves) if (overlap(boxOf(p), head)) throw new Error(`${name}: an eave at ${p.x},${p.y},${p.z} meets a head at ${x},${y} (${h} m)`);
          }
        }
      }
      expect(heads, name).toBeGreaterThan(buildings.length * 20);
    }
  }, 60_000);

  // Task 5.12 (from Task 5.10's review): an old run's island (version 1: no door objects, so no buildings and none of their
  // pieces) through the new decor. Its houses' roofs get 5.10's overhangs, barge boards and ridge caps from the grid alone,
  // and none meets the tallest body's head at any walk-map cell. Task 8.0e's older 0.1 m edges on toadstools and wells are
  // left out (Task 5.10 kept them by design; a library shelf's books have none since housekeeping part 2), and both
  // islands' versions have the very same ones.
  it('a version-1 island gets the new roof pieces from its grid, no building pieces, and none meets a head', () => {
    const HALF = 0.3, TALL = TALLEST_BODY;
    const oldEdge = (d: Decor): boolean => Math.abs(d.sy - 0.1) < 1e-6 && Math.abs(Math.min(d.sx, d.sz) - 0.1) < 1e-6;
    for (const cfg of [{ ...fullWorld(1), worldgenVersion: 1 }, { ...bigWorld(1), worldgenVersion: 1 }] as WorldConfig[]) {
      const gen = generateWorld(cfg);
      expect(buildingsOf(gen.objects), cfg.island).toEqual([]);
      const world = new World(cfg, gen, 3600);
      const nav = new NavGrid(world);
      const { nx, ny, x0, y0 } = gen.grid.dims;
      const pieces: Decor[] = [];
      for (let cy = 0; cy < Math.ceil(ny / CHUNK); cy++) for (let cx = 0; cx < Math.ceil(nx / CHUNK); cx++) pieces.push(...decorChunk(gen.grid, cx, cy));
      const roof = pieces.filter((d) => (d.kind === 'eave' || d.kind === 'ridge') && !oldEdge(d));
      const overhangs = roof.filter((d) => d.kind === 'eave' && d.sy > 0.1 + 1e-6 && Math.max(d.sx, d.sz) >= 0.3 - 1e-6);
      expect(overhangs.length, `${cfg.island}: overhangs`).toBeGreaterThan(5);
      expect(roof.filter((d) => d.kind === 'ridge').length, `${cfg.island}: ridge caps`).toBeGreaterThan(50);
      const first = (v: number, o: number) => o + 0.25 + 0.5 * Math.ceil((v - o - 0.25) / 0.5);
      let heads = 0;
      for (const p of roof) {
        for (let y = first(lo(p, 'z') - HALF, y0); y <= hi(p, 'z') + HALF; y += 0.5) {
          for (let x = first(lo(p, 'x') - HALF, x0); x <= hi(p, 'x') + HALF; x += 0.5) {
            if (!nav.walkable(navCellAt(world, x, y))) continue;
            const h = nav.heightAt(x, y)!;
            heads++;
            const head: Box = { x: [x - HALF, x + HALF], y: [h, h + TALL], z: [y - HALF, y + HALF] };
            if (overlap(boxOf(p), head)) throw new Error(`${cfg.island} v1: a ${p.kind} at ${p.x},${p.y},${p.z} meets a head at ${x},${y} (${h} m)`);
          }
        }
      }
      expect(heads, cfg.island).toBeGreaterThan(100);
    }
  }, 60_000);

  it("a home that changes hands is drawn again in its new owner's colours, and an edit by a building redraws it", () => {
    const gen = full3();
    const buildings = buildingsOf(gen.objects);
    const looks = new BuildingLooks(buildings);
    const b1 = buildings.find((b) => b.home === 1)!;
    expect(looks.note(gen.objects)).toEqual([]);                                    // a new island: nobody owns a home
    expect(looks.colour(b1)).toBeNull();
    const home1 = gen.objects.find((o) => o.kind === 'home' && o.state.slot === 1)!;
    const toBlue = { ...home1, state: { ...home1.state, owner: 'agent-2' } };
    expect(looks.note([toBlue])).toEqual([b1.id]);
    expect(looks.colour(b1)).toBe(AGENT_COLOURS.blue);
    for (const s of ofKind(buildingDecor(gen.grid, b1, looks.colour(b1)), 'shutter')) expect(s.colour).toBe(AGENT_COLOURS.blue);
    expect(looks.note([toBlue])).toEqual([]);                                       // the same owner: nothing to draw again
    for (const b of buildings) if (b !== b1) expect(looks.colour(b)).toBeNull();
    // A block changed in its wall or just outside it draws it again; one across the square doesn't.
    expect(looks.near(b1.area.x0 + 0.1, b1.area.y0 + 1)).toEqual([b1.id]);
    expect(looks.near(b1.area.x0 - 0.4, b1.area.y0 + 1)).toEqual([b1.id]);
    expect(looks.near(30, 30)).toEqual([]);
  });

  it('a smashed corner loses its post, a hole at the foot of a wall breaks the footing, and a home with its roof gone has no chimney', () => {
    const gen = full3();
    const b = buildingsOf(gen.objects).find((x) => x.home === 1)!;
    const grid = new VoxelGrid(gen.grid.dims, gen.grid.data.slice());
    const [i0, j0, f] = grid.cellOf(b.area.x0 + CELL / 2, b.area.y0 + CELL / 2, b.floorH + CELL / 2);
    grid.set(i0, j0, f + 3, B.Air);                                                 // the north-west corner, 0.75 m up
    for (const i of [i0 + 8, i0 + 9]) grid.set(i, j0, f, B.Air);                   // a hole at the foot of the north wall
    for (let j = 0; j < grid.dims.ny; j++) {
      for (let i = 0; i < grid.dims.nx; i++) {
        const [x, y] = [grid.dims.x0 + (i + 0.5) * CELL, grid.dims.y0 + (j + 0.5) * CELL];
        if (x < b.area.x0 || x > b.area.x1 || y < b.area.y0 || y > b.area.y1) continue;
        for (let k = 0; k < grid.dims.nh; k++) if (grid.get(i, j, k) === B.Roof) grid.set(i, j, k, B.Air);   // the roof burnt
      }
    }
    const d = buildingDecor(grid, b, RED);
    expect(ofKind(d, 'post')).toHaveLength(3);
    expect(ofKind(d, 'post').some((p) => lo(p, 'x') < b.area.x0 && lo(p, 'z') < b.area.y0)).toBe(false);
    const north = ofKind(d, 'footing').filter((p) => hi(p, 'z') <= b.area.y0 + 1e-6);
    expect(covered(north.map((p) => [lo(p, 'x'), hi(p, 'x')]))).toEqual([[b.area.x0 - 0.06, b.area.x0 + 2], [b.area.x0 + 2.5, b.area.x1 + 0.06]]);
    expect(ofKind(d, 'chimney')).toEqual([]);
    expect(ofKind(d, 'cap')).toEqual([]);
  });
});
