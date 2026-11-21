import { beforeAll, describe, expect, it } from 'vitest';
import { B, isSolid } from '../../shared/blocks';
import { bigWorld } from '../../shared/config';
import { OBJECT_DESCRIPTIONS, type GeneratedWorld, type Item, type WorldObject } from '../../shared/entities';
import { dist2, type XY } from '../../shared/geometry';
import { NavGrid } from '../nav';
import { CELL, GRID_BIG, type VoxelGrid } from '../voxels';
import { REACH, World } from '../world';
import { generateBig } from './big';
import { BIG } from './bigLayout';
import { generateWorld } from './index';
import type { Rect } from './terrain';

const NO_PLACES = { market: false, onsen: false, port: false };
const SQUARE_SPOT: XY = { x: 28, y: 26 };          // the fifth spawn, south of the notice board
const BOOKS = ['Map of the island', 'Plants and fish of the island', 'The laws of the island'];

/** Block at the point (x, y, h). */
function at(g: VoxelGrid, x: number, y: number, h: number): number {
  return g.get(...g.cellOf(x, y, h));
}

/** Block at the top of the column at (x, y), liquids included. */
function top(g: VoxelGrid, x: number, y: number): number {
  const [i, j] = g.cellOf(x, y, 0);
  return g.get(i, j, g.topAny(i, j));
}

const faceH = (k: number) => GRID_BIG.h0 + (k + 1) * CELL;
const inRect = (p: XY, r: Rect, margin = 0) => p.x > r.x0 - margin && p.x < r.x1 + margin && p.y > r.y0 - margin && p.y < r.y1 + margin;
const inForest = (p: XY) => ((p.x - BIG.forest.c.x) / BIG.forest.rx) ** 2 + ((p.y - BIG.forest.c.y) / BIG.forest.ry) ** 2 <= 1;
const onBeach = (p: XY) => dist2(p, BIG.grass.c) > BIG.grass.r;
const byKind = <T extends { kind: string }>(list: T[], kind: string) => list.filter((o) => o.kind === kind);

/**
 * Distance from p to the track's centreline, an open arc (Ruling R): to the circle where the compass bearing from
 * its centre lies between 90° (east) and 180° (south), else to the nearer end of the arc.
 */
function arcDist(p: XY): number {
  const { c, r } = BIG.track;
  const bearing = (Math.atan2(p.x - c.x, c.y - p.y) * 180) / Math.PI;
  if (bearing >= 90 && bearing <= 180) return Math.abs(dist2(p, c) - r);
  return Math.min(dist2(p, { x: c.x + r, y: c.y }), dist2(p, { x: c.x, y: c.y + r }));
}

/** A spot just inside the door of a building: (x, y) of the wall cell's centre, `inward` metres in. */
function doorCell(r: Rect, side: 'north' | 'south' | 'east' | 'west', along: number): XY {
  const half = CELL / 2;
  switch (side) {
    case 'north': return { x: along, y: r.y0 + half };
    case 'south': return { x: along, y: r.y1 - half };
    case 'west': return { x: r.x0 + half, y: along };
    case 'east': return { x: r.x1 - half, y: along };
  }
}

/** The door is a 1 m opening with Air from 0.25 m to 1.75 m above the floor, in the wall and just outside it. */
function expectOpenDoor(g: VoxelGrid, door: XY, outside: XY, wall: number, what: string): void {
  const floor = g.surfaceH(outside.x, outside.y);
  expect(floor, what).toBe(1);
  for (const p of [door, outside]) {
    for (let h = floor + 0.25; h <= floor + 1.75; h += CELL) expect(at(g, p.x, p.y, h + 0.01), `${what} at ${h} m`).toBe(B.Air);
  }
  const across = door.x === outside.x ? { x: 0.75, y: 0 } : { x: 0, y: 0.75 };
  for (const s of [-1, 1]) expect(at(g, door.x + s * across.x, door.y + s * across.y, floor + 0.5), `${what} wall`).toBe(wall);
}

let w: GeneratedWorld;
let world: World;
let nav: NavGrid;
let elapsedMs = 0;
let navBuildMs = 0;
/**
 * This process's own CPU time, in ms (H1: load flakes). The speed checks below time the work by it, not by the wall clock,
 * which other programs (a second test run, a build) stretch: beside a parallel suite the Big world took 6.2 s of wall time.
 */
const cpuMs = (): number => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };

beforeAll(() => {
  const t0 = cpuMs();
  w = generateBig(1, NO_PLACES);
  elapsedMs = cpuMs() - t0;
  world = new World(bigWorld(1), w, 3600);
  const t1 = cpuMs();
  nav = new NavGrid(world);
  navBuildMs = cpuMs() - t1;
}, 60_000);

describe('generateBig (Big island features)', () => {
  it('builds on the Big grid, with the boundary at 118 m', () => {
    expect(w.grid.dims).toEqual(GRID_BIG);
    expect(w.boundaryR).toBe(118);
  });

  it('plants 250 forest trees of three kinds inside the ellipse, at least 1.5 m apart', () => {
    const trees = byKind(w.objects, 'tree');
    expect(trees).toHaveLength(250);
    for (const t of trees) expect(inForest(t.pos), t.id).toBe(true);
    for (let a = 0; a < trees.length; a++) {
      for (let b = a + 1; b < trees.length; b++) expect(dist2(trees[a].pos, trees[b].pos)).toBeGreaterThanOrEqual(1.5);
    }
    expect([...new Set(trees.map((t) => t.state.kind))].sort()).toEqual(['birch', 'oak', 'pine']);
  });

  it('scatters 30 berry bushes, 15 mushroom patches and 10 fallen logs in the forest', () => {
    expect(byKind(w.objects, 'bush')).toHaveLength(30);
    expect(byKind(w.objects, 'mushroom_patch')).toHaveLength(15);
    expect(byKind(w.objects, 'fallen_log')).toHaveLength(10);
    for (const k of ['bush', 'mushroom_patch', 'fallen_log']) {
      for (const o of byKind(w.objects, k)) expect(inForest(o.pos), o.id).toBe(true);
    }
    for (const b of byKind(w.objects, 'bush')) expect(b.state).toEqual({ berries: 3, growT: 0 });
  });

  it('keeps every column within 1.5 m of the track arc clear above the track surface (Ruling D)', () => {
    const bad: string[] = [];
    let checked = 0;
    const [i0, j0] = w.grid.cellOf(-2, -5, 0);
    const [i1, j1] = w.grid.cellOf(82, 79, 0);
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const c = w.grid.centerOf(i, j, 0);
        if (arcDist(c) > 1.5) continue;
        checked++;
        const h = faceH(w.grid.topSolid(i, j));         // the ground here is exactly 1.0 m
        if (h > 1) bad.push(`(${c.x}, ${c.y}) solid up to ${h} m`);
      }
    }
    expect(checked).toBeGreaterThan(5000);
    expect(bad).toEqual([]);
    for (const o of [...w.objects, ...w.items]) expect(arcDist(o.pos), o.id).toBeGreaterThan(1.25);
  });

  it('keeps every path out of the buildings: they end at a door or pass by', () => {
    const buildings: Rect[] = [BIG.townHall, BIG.police, BIG.library, BIG.shop, ...BIG.homes];
    for (const path of BIG.paths) {
      for (let s = 0; s + 1 < path.length; s++) {
        const [a, b] = [path[s], path[s + 1]];
        for (let t = 0; t <= 1; t += 0.005) {
          const p = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
          for (const r of buildings) expect(inRect(p, r), `path from (${path[0].x}, ${path[0].y}) at (${p.x}, ${p.y})`).toBe(false);
        }
      }
    }
  });

  it('paves the square, with the notice board at (28,22) on its stand and a well', () => {
    for (let x = BIG.square.x0 + 0.5; x < BIG.square.x1; x += 2) {
      for (let y = BIG.square.y0 + 0.5; y < BIG.square.y1; y += 2) {
        if (dist2({ x, y }, BIG.well) < 1.5 || dist2({ x, y }, BIG.board) < 1.5) continue;
        expect([B.StoneBrick, B.Path], `(${x}, ${y})`).toContain(top(w.grid, x, y));
      }
    }
    const boards = byKind(w.objects, 'notice_board');
    expect(boards).toHaveLength(1);
    expect(dist2(boards[0].pos, BIG.board)).toBeLessThan(0.5);
    expect(at(w.grid, boards[0].pos.x, boards[0].pos.y - 0.125, boards[0].pos.h + 1.4)).toBe(B.Planks);
    expect(at(w.grid, boards[0].pos.x - 0.625, boards[0].pos.y - 0.125, boards[0].pos.h + 0.5)).toBe(B.Log);
    const wells = byKind(w.objects, 'well');
    expect(wells).toHaveLength(1);
    expect(dist2(wells[0].pos, BIG.well)).toBeLessThan(0.5);
  });

  it('builds the town hall of planks with a roof, a south door and the town_hall object in the middle', () => {
    const r = BIG.townHall;
    expectOpenDoor(w.grid, doorCell(r, 'south', 28), { x: 28, y: r.y1 + 0.125 }, B.Planks, 'town hall door');
    expect(top(w.grid, 28, 6)).toBe(B.Roof);
    expect(w.grid.standH(28, 6)).toBe(1);
    const hall = byKind(w.objects, 'town_hall');
    expect(hall).toHaveLength(1);
    expect(hall[0].pos).toMatchObject({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2, h: 1 });
  });

  it('builds the police station with a west door, a desk and a stone jail cell behind cloth bars (Ruling AT)', () => {
    const r = BIG.police;
    const c = r.cell;
    expectOpenDoor(w.grid, doorCell(r, 'west', 21), { x: r.x0 - 0.125, y: 21 }, B.StoneBrick, 'police door');
    expect(top(w.grid, 47, 20)).toBe(B.Roof);
    const desks = byKind(w.objects, 'police_desk');
    expect(desks).toHaveLength(1);
    expect(inRect(desks[0].pos, r)).toBe(true);
    expect(inRect(desks[0].pos, c)).toBe(false);
    const cells = byKind(w.objects, 'jail_cell');
    expect(cells).toHaveLength(1);
    expect(cells[0].pos).toMatchObject({ x: (c.x0 + c.x1) / 2, y: (c.y0 + c.y1) / 2, h: 1 });
    // StoneBrick walls on the cell's room sides, up to the roof
    expect(at(w.grid, c.x0 + 0.125, 25, 1.5)).toBe(B.StoneBrick);
    expect(at(w.grid, c.x0 + 0.125, 25, 3.5)).toBe(B.StoneBrick);
    expect(at(w.grid, 49.75, c.y0 + 0.125, 1.5)).toBe(B.StoneBrick);
    expect(at(w.grid, 52.25, c.y0 + 0.125, 1.5)).toBe(B.StoneBrick);
    // the 1 m gap facing the room: open to 2 m, so nav doesn't block it, with cloth "bars" above
    for (const x of [50.625, 51.375]) {
      for (let h = 1.25; h < 3; h += CELL) expect(at(w.grid, x, c.y0 + 0.125, h + 0.01), `gap at ${h} m`).toBe(B.Air);
      expect(at(w.grid, x, c.y0 + 0.125, 3.1)).toBe(B.Cloth);
    }
  });

  it('builds the library with an east door and 3 shelves holding the island books', () => {
    const r = BIG.library;
    expectOpenDoor(w.grid, doorCell(r, 'east', 21), { x: r.x1 + 0.125, y: 21 }, B.Planks, 'library door');
    const shelves = byKind(w.objects, 'library_shelf');
    expect(shelves).toHaveLength(3);
    for (const s of shelves) {
      expect(inRect(s.pos, r), s.id).toBe(true);
      expect(s.state).toMatchObject({ books: BOOKS });
      expect(s.state.cells).not.toHaveLength(0);                     // what smash breaks (Task 4.4)
      expect(isSolid(at(w.grid, s.pos.x, s.pos.y, s.pos.h + 1)), s.id).toBe(true);
    }
  });

  it('builds the shop with a north door', () => {
    const r = BIG.shop;
    expectOpenDoor(w.grid, doorCell(r, 'north', 28), { x: 28, y: r.y0 - 0.125 }, B.Planks, 'shop door');
    expect(top(w.grid, 24, 38)).toBe(B.Roof);
  });

  it('builds 5 homes with slots 1–5, each with an open north door, a bed, a table, a chest and a nameplate', () => {
    const homes = byKind(w.objects, 'home');
    expect(homes.map((h) => h.id)).toEqual(['home#1', 'home#2', 'home#3', 'home#4', 'home#5']);
    BIG.homes.forEach((r, k) => {
      const home = homes[k];
      expect(home.state).toEqual({ slot: k + 1, owner: null });     // the run assigns the owner; invitations live in Homes (Task 4.3)
      expect(home.pos).toMatchObject({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2, h: 1 });
      const doorX = (r.x0 + r.x1) / 2;
      expectOpenDoor(w.grid, doorCell(r, 'north', doorX), { x: doorX, y: r.y0 - 0.125 }, B.Planks, `${home.id} door`);
      expect(top(w.grid, doorX, r.y0 - 0.5), `${home.id} path to the door`).toBe(B.Path);
      const inside = (o: WorldObject) => inRect(o.pos, r);
      for (const kind of ['bed', 'table', 'chest']) {
        const found = byKind(w.objects, kind).filter(inside);
        expect(found, `${home.id} ${kind}`).toHaveLength(1);
        expect(found[0].pos.h).toBe(1);
      }
      const chest = byKind(w.objects, 'chest').find(inside)!;
      expect(chest.state.items).toEqual([]);
      expect(chest.state.cells).toHaveLength(12);                    // its box and lid, 0.75 × 0.5 m, which a smash clears (Task 4.4)
      const plates = byKind(w.objects, 'nameplate').filter((o) => inRect(o.pos, r, 0.5) && o.pos.y < r.y0);
      expect(plates, `${home.id} nameplate`).toHaveLength(1);
      expect(plates[0].state.text).toBe('A home');
      expect(plates[0].state.cells).toHaveLength(8);                 // 1 m × 0.5 m of cloth set in the wall
      expect(at(w.grid, plates[0].pos.x, r.y0 + 0.125, 1 + 1.6)).toBe(B.Cloth);
    });
    expect(byKind(w.objects, 'chest')).toHaveLength(5);
    expect(byKind(w.objects, 'nameplate')).toHaveLength(5);
  });

  it('lays 12 garden plots in the farm, the 2 nearest the village ripe (Ruling CA), with 5 seeds beside them', () => {
    const plots = byKind(w.objects, 'garden_plot');
    expect(plots).toHaveLength(12);
    for (const p of plots) {
      expect(inRect(p.pos, BIG.farm), p.id).toBe(true);
      const [i, j] = w.grid.cellOf(p.pos.x, p.pos.y, 0);
      expect(w.grid.get(i, j, w.grid.topSolid(i, j))).toBe(B.Dirt);
    }
    expect(plots.slice(0, 2).map((p) => p.state.crop)).toEqual(['vegetable', 'vegetable']);
    for (const p of plots.slice(0, 2)) expect(p.state.plantedT).toBeLessThan(-86400);
    for (const p of plots.slice(2)) expect(Object.keys(p.state)).toEqual(['cells']);     // no crop; its cells (Task 4.4)
    const east = Math.max(...plots.map((p) => p.pos.x));
    for (const p of plots.slice(0, 2)) expect(p.pos.x).toBe(east);
    const seeds = byKind(w.items, 'seed');
    expect(seeds).toHaveLength(5);
    for (const s of seeds) expect(inRect(s.pos, BIG.farm, 1.5)).toBe(true);
  });

  it('adds the meadow, the big rock, the pier, campfire, tide pools, flag and cave', () => {
    expect(byKind(w.items, 'big_rock')[0].pos).toMatchObject(BIG.bigRock);
    const flowers = [B.FlowerRed, B.FlowerYellow, B.FlowerWhite] as number[];
    let meadow = 0;
    let bloom = 0;
    for (let x = BIG.meadow.c.x - 10; x <= BIG.meadow.c.x + 10; x += 0.5) {
      for (let y = BIG.meadow.c.y - 10; y <= BIG.meadow.c.y + 10; y += 0.5) {
        const b = top(w.grid, x, y);
        if (b !== B.Grass && !flowers.includes(b)) continue;
        meadow++;
        if (b !== B.Grass) bloom++;
      }
    }
    expect(bloom / meadow).toBeGreaterThan(0.15);
    expect(byKind(w.objects, 'pier')).toHaveLength(1);
    expect(top(w.grid, 0, 111)).toBe(B.Planks);
    expect(w.grid.surfaceH(0, 111)).toBe(0.75);
    const fire = byKind(w.objects, 'campfire');
    expect(fire).toHaveLength(1);
    expect(dist2(fire[0].pos, BIG.campfire)).toBeLessThan(0.5);
    expect(fire[0].state).toMatchObject({ lit: true });
    const pools = byKind(w.objects, 'tide_pool');
    expect(pools).toHaveLength(3);
    for (const p of pools) expect(dist2(p.pos, BIG.tidePools)).toBeLessThan(4);
    const flag = byKind(w.objects, 'flag');
    expect(flag).toHaveLength(1);
    expect(dist2(flag[0].pos, BIG.mountain.c)).toBeLessThan(2);
    expect(flag[0].pos.h).toBeGreaterThanOrEqual(25);
    const cave = byKind(w.objects, 'cave');
    expect(cave).toHaveLength(1);
    expect(dist2(cave[0].pos, BIG.cave.mouth)).toBeLessThan(1);
    expect(byKind(w.objects, 'bridge')).toHaveLength(0);
  });

  it('furnishes the south beach with palms, umbrellas and loungers', () => {
    const beachy = [...byKind(w.objects, 'palm'), ...byKind(w.objects, 'umbrella'), ...byKind(w.objects, 'lounger')];
    expect(byKind(w.objects, 'palm').length).toBeGreaterThanOrEqual(8);
    expect(byKind(w.objects, 'umbrella').length).toBeGreaterThanOrEqual(4);
    expect(byKind(w.objects, 'lounger')).toHaveLength(byKind(w.objects, 'umbrella').length);
    for (const o of beachy) {
      expect(onBeach(o.pos), o.id).toBe(true);
      expect(o.pos.y, o.id).toBeGreaterThan(75);
      expect(o.pos.h, o.id).toBeGreaterThanOrEqual(0);
    }
  });

  it('scatters 20 shells, 16 stones, 20 sticks in the forest and 2 balls in the square', () => {
    const count = (k: string) => byKind(w.items, k).length;
    expect([count('shell'), count('stone'), count('stick'), count('ball'), count('big_rock')]).toEqual([20, 16, 20, 2, 1]);
    expect(w.items).toHaveLength(64);                     // those 59, plus the farm's 5 seeds
    for (const s of byKind(w.items, 'stick')) expect(inForest(s.pos), s.id).toBe(true);
    for (const s of byKind(w.items, 'shell')) {
      expect(onBeach(s.pos), s.id).toBe(true);
      expect(top(w.grid, s.pos.x, s.pos.y), s.id).toBe(B.Sand);
    }
    for (const s of byKind(w.items, 'stone')) expect(dist2(s.pos, BIG.mountain.c), s.id).toBeLessThan(BIG.mountain.baseR + 4);
    for (const b of byKind(w.items, 'ball')) expect(inRect(b.pos, BIG.square), b.id).toBe(true);
    for (const i of w.items) {
      expect(i).toMatchObject({ vel: null, heldBy: null, owner: null, meta: {} });
      expect(i.pos.h, i.id).toBe(w.grid.surfaceH(i.pos.x, i.pos.y));
    }
  });

  it('numbers object and item ids per kind from 1, in order', () => {
    for (const list of [w.objects, w.items] as (WorldObject | Item)[][]) {
      const seen = new Map<string, number>();
      for (const o of list) {
        const n = (seen.get(o.kind) ?? 0) + 1;
        seen.set(o.kind, n);
        expect(o.id).toBe(`${o.kind}#${n}`);
      }
    }
  });

  it('gives every kind of object an examine description', () => {
    for (const kind of new Set(w.objects.map((o) => o.kind))) expect(OBJECT_DESCRIPTIONS[kind], kind).toBeTruthy();
    for (const kind of ['home', 'door', 'nameplate', 'town_hall', 'police_desk', 'jail_cell', 'library_shelf'] as const) {
      expect(OBJECT_DESCRIPTIONS[kind], kind).toBeTruthy();
    }
  });

  it('names every place with its aliases', () => {
    expect(Object.fromEntries(w.places.map((p) => [p.name, p.aliases]))).toEqual({
      square: ['plaza', 'village square'], 'town hall': [], 'police station': ['police'], library: [], shop: ['store'],
      'home 1': [], 'home 2': [], 'home 3': [], 'home 4': [], 'home 5': [], farm: ['fields'],
      lake: ['pond'], spring: [], stream: ['river'], forest: ['woods'], mountain: [], 'mountain trail': ['trail'],
      lookout: ['summit', 'peak', 'top', 'mountain top'], cave: [], meadow: [], 'big rock': [], 'running track': ['track'],
      'south beach': [], 'north beach': [], 'east beach': [], 'west beach': [], pier: ['jetty'], campfire: [],
      'tide pools': ['rock pools'],
    });
    for (const p of w.places) {
      expect(p.radius, p.name).toBeGreaterThan(0);
      expect(p.description.length, p.name).toBeGreaterThan(10);
      expect(dist2(p.center, { x: 0, y: 0 }), p.name).toBeLessThan(BIG.boundaryR);
    }
    BIG.homes.forEach((r, k) => {
      const p = w.places.find((q) => q.name === `home ${k + 1}`)!;
      expect(inRect(p.center, r), p.name).toBe(true);
    });
    expect(arcDist(w.places.find((p) => p.name === 'running track')!.center)).toBeLessThan(0.75);
  });

  it('spawns five agents on the square paving', () => {
    expect(w.spawns.map((s) => [s.x, s.y])).toEqual([[22, 18], [26, 18], [30, 18], [34, 18], [28, 26]]);
    for (const s of w.spawns) {
      expect(s.h).toBe(w.grid.surfaceH(s.x, s.y));
      expect(s.h).toBe(1);
      expect([B.StoneBrick, B.Path]).toContain(top(w.grid, s.x, s.y));
    }
  });

  it('is deterministic per seed, and generateWorld builds it for the Big island', { timeout: 60_000 }, () => {
    // w has no places (they have places.test.ts), and is version 1's island (version 2 adds the village's doors, Task 3.3).
    const again = generateWorld({ ...bigWorld(1), places: NO_PLACES, worldgenVersion: 1 });
    expect(JSON.stringify(again.objects)).toBe(JSON.stringify(w.objects));
    expect(JSON.stringify(again.items)).toBe(JSON.stringify(w.items));
    expect(JSON.stringify(again.places)).toBe(JSON.stringify(w.places));
    expect(Buffer.from(again.grid.data.buffer).equals(Buffer.from(w.grid.data.buffer))).toBe(true);
    expect(JSON.stringify(generateBig(2, NO_PLACES).objects)).not.toBe(JSON.stringify(w.objects));
  });

  it('generates the whole Big world in under 6000 ms', () => {
    expect(elapsedMs, `generated in ${Math.round(elapsedMs)} ms (nav grid built in ${Math.round(navBuildMs)} ms)`).toBeLessThan(6000);
  });
});

describe('nav on the Big island (Task 1.8 rules)', () => {
  /** The end of the path from the square towards `to`, which must be on the floor within reach of it. */
  function walkTo(to: XY, within: number, what: string) {
    const p = nav.findPath(SQUARE_SPOT, to)!;
    expect(p, what).not.toBeNull();
    const end = p.points.at(-1)!;
    expect(dist2(end, to), what).toBeLessThanOrEqual(within);
    expect(end.h, what).toBeLessThan(1.5);
    return p;
  }

  it('walks from the square in through each home door', () => {
    BIG.homes.forEach((r, k) => {
      const doorX = (r.x0 + r.x1) / 2;
      expect(walkTo({ x: doorX, y: r.y0 + 0.125 }, 0, `home ${k + 1} door`).reached).toBe(true);
      const p = walkTo({ x: r.x0 + 2, y: r.y1 - 2.5 }, 0, `inside home ${k + 1}`);
      expect(p.reached).toBe(true);
      // every leg that crosses the north wall's line crosses it in the 1 m doorway
      const crossings: number[] = [];
      for (let n = 0; n + 1 < p.points.length; n++) {
        const [a, b] = [p.points[n], p.points[n + 1]];
        if ((a.y - r.y0) * (b.y - r.y0) > 0 || a.y === b.y) continue;
        crossings.push(a.x + ((b.x - a.x) * (r.y0 - a.y)) / (b.y - a.y));
      }
      expect(crossings.length, `home ${k + 1}`).toBeGreaterThan(0);
      for (const x of crossings) expect(Math.abs(x - doorX), `home ${k + 1} through the door`).toBeLessThanOrEqual(0.5);
    });
  });

  /** The floor just east of the police desk, within reach of it (a desk, like the Full island's tables, can be climbed onto). */
  const byTheDesk = (): XY => {
    const desk = byKind(w.objects, 'police_desk')[0];
    return { x: desk.pos.x + 1.25, y: desk.pos.y };
  };

  it('reaches the police desk, every library shelf (on the floor beside it), the town hall and the shop', () => {
    const desk = byKind(w.objects, 'police_desk')[0];
    expect(walkTo(byTheDesk(), 0, 'by the police desk').reached).toBe(true);
    expect(dist2(byTheDesk(), desk.pos)).toBeLessThanOrEqual(REACH);
    for (const o of byKind(w.objects, 'library_shelf')) walkTo(o.pos, REACH, o.id);
    expect(walkTo(byKind(w.objects, 'town_hall')[0].pos, 0, 'town hall').reached).toBe(true);
    expect(walkTo({ x: 28, y: 38 }, 0, 'inside the shop').reached).toBe(true);
  });

  it('reaches the jail cell from the police desk through the barred gap (Ruling AT)', () => {
    const cell = byKind(w.objects, 'jail_cell')[0];
    const p = nav.findPath(byTheDesk(), cell.pos)!;
    expect(p.reached).toBe(true);
    expect(p.points.every((q) => q.h < 1.5)).toBe(true);
    expect(p.points.some((q) => q.y > BIG.police.cell.y0) && p.points[0].y < BIG.police.cell.y0).toBe(true);
  });

  it('finds the way from the square to the start of the pier in under 150 ms', () => {
    const pierStart = { x: BIG.pier.from.x, y: BIG.pier.from.y + 0.5 };
    const t0 = cpuMs();
    const p = nav.findPath(SQUARE_SPOT, pierStart)!;
    const ms = cpuMs() - t0;
    expect(p.reached).toBe(true);
    expect(ms, `${Math.round(ms)} ms for a ${Math.round(p.lengthM)} m path`).toBeLessThan(150);
  });
});
