import { describe, expect, it, vi } from 'vitest';
import { B, BLOCKS, isSolid } from '../../../shared/blocks';
import { fullWorld } from '../../../shared/config';
import { CELL, VoxelGrid, type GridDims } from '../../../sim/voxels';
import { generateWorld } from '../../../sim/worldgen';
import { stampSmallHome } from '../../../sim/worldgen/houses';
import { StructureGrid, stampBuilding, stampWell } from '../../../sim/worldgen/structures';
import { buildingsOf } from './buildings';
import { CHUNK } from './mesher';
import { chunksTouchedBy, decorChunk, type Decor } from './decor';
import { zoneOf } from './roofCut';

// Task 8.0e (spec §14.4, Ruling FB): decorations drawn from the grid alone, so the same island always gets the same ones,
// and only where the ground allows them. They are pictures only: nothing here reaches world generation or the sim.

// Task 5.12 (from housekeeping part 1): generating an island takes about a second, so under two full suites at once a test
// that made three of them ran past the 5 s default (6.0 s). The read-only tests share one Full island, and each test here
// gets 20 s, as runs.test does (H1: load flakes).
vi.setConfig({ testTimeout: 20_000 });
let full1: VoxelGrid | null = null;
/** The Full island's grid, seed 1, made once for the tests that only read it. */
const fullGrid = (): VoxelGrid => (full1 ??= generateWorld(fullWorld(1)).grid);

const DIMS: GridDims = { nx: 64, ny: 64, nh: 40, x0: 0, y0: 0, h0: 0 };
const GROUND = 3;

/** A flat test island: `ground` at level GROUND everywhere, air above. */
function flat(ground: number = B.Grass): VoxelGrid {
  const g = new VoxelGrid(DIMS);
  for (let j = 0; j < DIMS.ny; j++) for (let i = 0; i < DIMS.nx; i++) for (let k = 0; k <= GROUND; k++) g.set(i, j, k, k === GROUND ? ground : B.Dirt);
  return g;
}

/** Every decoration of every chunk of the grid. */
function allDecor(g: VoxelGrid): Decor[] {
  const out: Decor[] = [];
  for (let cy = 0; cy < Math.ceil(g.dims.ny / CHUNK); cy++) for (let cx = 0; cx < Math.ceil(g.dims.nx / CHUNK); cx++) out.push(...decorChunk(g, cx, cy));
  return out;
}

/** The grid cell holding a point (three.js metres: x east, y up, z south). */
function cellAt(g: VoxelGrid, x: number, y: number, z: number): [number, number, number] {
  const { x0, y0, h0 } = g.dims;
  return [Math.floor((x - x0) / CELL), Math.floor((z - y0) / CELL), Math.floor((y - h0) / CELL)];
}

const ofKind = (d: Decor[], kind: Decor['kind']): Decor[] => d.filter((x) => x.kind === kind);

describe('decorations are deterministic per seed', () => {
  it('the same seed gives the very same decorations, and another seed different ones', () => {
    const a = fullGrid();
    const b = generateWorld(fullWorld(1)).grid;                      // made again: the same seed, the very same decorations
    const c = generateWorld(fullWorld(2)).grid;
    const chunks: [number, number][] = [[6, 8], [7, 7], [8, 8], [9, 6]];
    for (const [cx, cy] of chunks) expect(decorChunk(b, cx, cy)).toEqual(decorChunk(a, cx, cy));
    expect(chunks.some(([cx, cy]) => JSON.stringify(decorChunk(c, cx, cy)) !== JSON.stringify(decorChunk(a, cx, cy)))).toBe(true);
    expect(chunks.reduce((n, [cx, cy]) => n + ofKind(decorChunk(a, cx, cy), 'tuft').length, 0)).toBeGreaterThan(20);
  });

  it('never changes the grid it reads', () => {
    const g = fullGrid();
    const before = g.data.slice();
    allDecor(g);
    expect(g.data.findIndex((b, n) => b !== before[n])).toBe(-1);
  });
});

describe('decorations sit only where the ground allows them', () => {
  it('grass tufts grow only on open grass: none on paths, the track, sand, gravel or water', () => {
    const g = flat();
    const strips: number[] = [B.Grass, B.Path, B.Track, B.TrackLine, B.Sand, B.Gravel, B.Water, B.HotWater];
    for (let j = 0; j < DIMS.ny; j++) for (let i = 0; i < DIMS.nx; i++) g.set(i, j, GROUND, strips[Math.floor(i / 8)]);
    const tufts = ofKind(allDecor(g), 'tuft');
    expect(tufts.length).toBeGreaterThan(10);
    for (const t of tufts) {
      const [i, j, k] = cellAt(g, t.x, t.y, t.z);
      expect(k).toBe(GROUND + 1);                                   // it stands in the air cell just over the ground
      expect(g.get(i, j, GROUND), `a tuft over block ${g.get(i, j, GROUND)}`).toBe(B.Grass);
      expect(t.y - t.sy / 2).toBeCloseTo((GROUND + 1) * CELL, 6);  // its foot on the grass's top face
    }
  });

  it('no tuft where something already stands on the grass (a flower, a block), and none on covered grass', () => {
    const g = flat();
    for (let j = 0; j < DIMS.ny; j++) for (let i = 0; i < DIMS.nx; i++) g.set(i, j, GROUND + 1, (i + j) % 2 ? B.FlowerRed : B.Planks);
    expect(ofKind(allDecor(g), 'tuft')).toEqual([]);
  });

  it('on the Full island every tuft is on grass with air over it', () => {
    const g = fullGrid();
    const tufts = ofKind(allDecor(g), 'tuft');
    expect(tufts.length).toBeGreaterThan(500);
    for (const t of tufts) {
      const [i, j, k] = cellAt(g, t.x, t.y, t.z);
      expect(g.get(i, j, k - 1)).toBe(B.Grass);
      expect(g.get(i, j, k)).toBe(B.Air);
    }
  });

  it('leaves hang only under a canopy block with air below it', () => {
    const g = fullGrid();
    const leaves = ofKind(allDecor(g), 'leaf');
    expect(leaves.length).toBeGreaterThan(100);
    const canopy: number[] = [B.Leaves, B.PalmLeaves, B.Bush];
    for (const l of leaves) {
      const [i, j, k] = cellAt(g, l.x, l.y, l.z);
      expect(g.get(i, j, k)).toBe(B.Air);
      expect(canopy).toContain(g.get(i, j, k + 1));
    }
  });

  it("no decoration's centre is inside a solid block", () => {
    const g = fullGrid();
    for (const d of allDecor(g)) {
      const [i, j, k] = cellAt(g, d.x, d.y, d.z);
      expect(isSolid(g.get(i, j, k)), `${d.kind} at ${d.x},${d.y},${d.z}`).toBe(false);
    }
  });
});

describe('window and door frames, and the roof edges', () => {
  /** A 3 m × 2 m house: its door in the north wall, one window in the south wall. */
  function house(wall: number = B.Planks): { g: VoxelGrid; d: Decor[] } {
    const g = flat();
    stampBuilding(g, { rect: { x0: 4, x1: 7, y0: 4, y1: 6 }, door: { side: 'north', at: 5.5 }, windows: [{ side: 'south', from: 1 }], wall });
    return { g, d: allDecor(g) };
  }

  it('frames the window: two sides and a top as trim, and a sill under it', () => {
    const { g, d } = house();
    const south = (x: Decor) => x.z > 5.5;                                        // the south wall is at y 5.75–6 m
    const trim = ofKind(d, 'trim').filter(south), sill = ofKind(d, 'sill');
    expect(sill).toHaveLength(4);                                                 // a 1 m window is four cells wide
    expect(trim).toHaveLength(3 + 3 + 4);                                         // two 0.75 m sides and the 1 m top
    for (const s of sill) {
      expect(s.x).toBeGreaterThan(5 - 1e-6);
      expect(s.x).toBeLessThan(6 + 1e-6);
      expect(s.sz).toBeGreaterThan(CELL);                                         // it sticks out of the wall on both sides
      const [i, j, k] = cellAt(g, s.x, s.y, s.z);
      expect(g.get(i, j, k)).toBe(B.Air);
      expect(g.get(i, j, k - 1)).toBe(B.Planks);
    }
  });

  it('frames the door: two tall sides and a top, and no sill on the floor', () => {
    const { d } = house();
    const north = ofKind(d, 'trim').filter((x) => x.z < 4.5);
    expect(north).toHaveLength(9 + 9 + 4);                                        // a 2.25 m door, a 1 m opening
    expect(ofKind(d, 'sill').filter((x) => x.z < 4.5)).toEqual([]);
  });

  it('frames a stone-brick wall with pale stone, a plank wall with dark wood', () => {
    const wood = ofKind(house(B.Planks).d, 'trim').map((x) => x.colour);
    const stone = ofKind(house(B.StoneBrick).d, 'trim').map((x) => x.colour);
    expect(new Set(wood).size).toBe(1);
    expect(new Set(stone).size).toBe(1);
    expect(wood[0]).not.toBe(stone[0]);
  });

  it('gives a plain wall, a wall end and a counter no frame', () => {
    const g = flat();
    for (let i = 8; i < 24; i++) for (let k = GROUND + 1; k <= GROUND + 11; k++) g.set(i, 10, k, B.Planks);   // a free-standing wall
    for (let i = 8; i < 20; i++) for (let k = GROUND + 1; k <= GROUND + 4; k++) g.set(i, 20, k, B.Planks);    // a 1 m counter
    for (let k = GROUND + 1; k <= GROUND + 8; k++) g.set(30, 30, k, B.Planks);                                // a post
    const d = allDecor(g);
    expect(ofKind(d, 'trim')).toEqual([]);
    expect(ofKind(d, 'sill')).toEqual([]);
  });

  it('runs an edge along the eaves and the gable ends of the roof, and none inside it', () => {
    const { g, d } = house();
    const eaves = ofKind(d, 'eave');
    const [i0, i1, j0, j1] = [16, 27, 16, 23];                                    // the house's cells: x 4–7 m, y 4–6 m
    const side = (e: Decor) => {
      const [i, j] = cellAt(g, e.x, e.y, e.z);
      return j < j0 ? 'north' : j > j1 ? 'south' : i < i0 ? 'west' : i > i1 ? 'east' : 'inside';
    };
    const count = (s: string) => eaves.filter((e) => side(e) === s).length;
    expect(count('inside')).toBe(0);
    expect(count('north')).toBe(12);
    expect(count('south')).toBe(12);
    expect(count('west')).toBe(8);
    expect(count('east')).toBe(8);
    for (const e of eaves) {
      const [i, j, k] = cellAt(g, e.x, e.y, e.z);
      expect(g.get(i, j, k)).toBe(B.Air);
      const touching = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([di, dj]) => g.get(i + di, j + dj, k) === B.Roof);
      expect(touching).toBe(true);
    }
  });
});

describe('Task 8.0e fix round 1: what an edit touches', () => {
  it('a grid whose width is not a multiple of four gets the same decorations as one that is', () => {
    const narrow: GridDims = { ...DIMS, nx: 64 }, odd: GridDims = { ...DIMS, nx: 66 };
    const [a, b] = [narrow, odd].map((dims) => {
      const g = new VoxelGrid(dims);
      for (let j = 0; j < dims.ny; j++) for (const i of [30, 31]) g.set(i, j, 10, B.Leaves);
      return decorChunk(g, 0, 0);
    });
    expect(a.length).toBeGreaterThan(10);
    expect(b).toEqual(a);
  });

  it("an edit remeshes every chunk whose frames can reach it: a window's far side across a chunk border", () => {
    const keys = (i: number, j: number) => chunksTouchedBy(i, j, 128, 128).map(([cx, cy]) => `${cx},${cy}`).sort();
    expect(keys(37, 40)).toEqual(['0,1', '1,1']);                  // 5 cells into chunk 1: a frame in chunk 0 can reach it
    expect(keys(38, 40)).toEqual(['1,1']);                         // 6 cells in: none can
    expect(keys(26, 40)).toEqual(['0,1', '1,1']);
    expect(keys(37, 37)).toEqual(['0,0', '0,1', '1,0', '1,1']);
    expect(keys(0, 0)).toEqual(['0,0']);                           // never a chunk off the grid
    expect(keys(50, 50)).toEqual(['1,1']);
  });

  it('a frame really depends on its far side: closing it in the next chunk takes the near frame away', () => {
    const g = flat();
    // A 1 m window from x 7.5 to 8.5 m in a long wall: its west side (cell 29) is in chunk 0, its east side (cell 34) in chunk 1.
    for (let i = 20; i < 44; i++) for (let k = GROUND + 1; k <= GROUND + 11; k++) g.set(i, 10, k, B.Planks);
    for (let i = 30; i < 34; i++) for (let k = GROUND + 5; k <= GROUND + 7; k++) g.set(i, 10, k, B.Air);
    const before = ofKind(decorChunk(g, 0, 0), 'trim').length;
    expect(before).toBeGreaterThan(0);
    // Widen the opening eastwards inside chunk 1 (cells 34–37): 8 cells is no window, so chunk 0's west side loses its frame.
    for (let i = 34; i < 38; i++) for (let k = GROUND + 5; k <= GROUND + 7; k++) g.set(i, 10, k, B.Air);
    expect(ofKind(decorChunk(g, 0, 0), 'trim').length).toBeLessThan(before);
    for (const i of [34, 35, 36, 37]) expect(chunksTouchedBy(i, 10, g.dims.nx, g.dims.ny).map(([cx]) => cx)).toContain(0);
  });
});

describe('houses that look built (Task 5.10): glass, overhanging eaves, barge boards and the ridge', () => {
  /** A 3 m × 2 m house (as above): its ridge runs east-west, its eaves on the north and south walls, its gables west and east. */
  function house(): { g: VoxelGrid; d: Decor[] } {
    const g = flat();
    stampBuilding(g, { rect: { x0: 4, x1: 7, y0: 4, y1: 6 }, door: { side: 'north', at: 5.5 }, windows: [{ side: 'south', from: 1 }] });
    return { g, d: allDecor(g) };
  }
  const lo = (d: Decor, a: 'x' | 'y' | 'z') => d[a] - d[a === 'x' ? 'sx' : a === 'y' ? 'sy' : 'sz'] / 2;
  const hi = (d: Decor, a: 'x' | 'y' | 'z') => d[a] + d[a === 'x' ? 'sx' : a === 'y' ? 'sy' : 'sz'] / 2;
  /** True when two boxes share some volume (touching faces don't count). */
  const overlap = (a: Decor, b: Decor) => (['x', 'y', 'z'] as const).every((k) => Math.min(hi(a, k), hi(b, k)) - Math.max(lo(a, k), lo(b, k)) > 1e-6);
  const channels = (c: number) => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
  const lightness = (c: number) => (Math.max(...channels(c)) + Math.min(...channels(c))) / 2;

  it('every window opening gets one glass pane; a doorway gets none', () => {
    const g = flat();
    // A small home 4 m square, its door in the middle of the south wall, a window in the west wall and one in the east.
    stampSmallHome(g, new StructureGrid(g, new Set()), { rect: { x0: 4, x1: 8, y0: 4, y1: 8 }, door: 'south' }, 1);
    const floorH = (GROUND + 1) * CELL;
    const glass = ofKind(allDecor(g), 'glass');
    expect(glass).toHaveLength(2);
    for (const p of glass) {
      expect(p.colour).toBe(0xbcd9e6);
      expect(p.sx).toBeCloseTo(0.04, 6);                                           // across the wall,
      expect(p.sz).toBeCloseTo(1, 6);                                              // the 1 m opening along it,
      expect(p.sy).toBeCloseTo(0.75, 6);                                           // from 1 m to 1.75 m over the floor
      expect(lo(p, 'y')).toBeCloseTo(floorH + 1, 6);
      expect(p.z).toBeCloseTo(6, 6);
    }
    expect(glass.map((p) => p.x).sort((a, b) => a - b).map((x) => x.toFixed(3))).toEqual(['4.125', '7.875']);   // mid-wall
    // The house above: one window, one pane, and none in its doorway (the north wall).
    const { d } = house();
    expect(ofKind(d, 'glass')).toHaveLength(1);
    expect(ofKind(d, 'glass')[0].z).toBeCloseTo(5.875, 6);
  });

  it('eaves reach 0.3 m past the roof, and the ridge gets a cap', () => {
    const { g, d } = house();
    const eaves = ofKind(d, 'eave');
    const north = eaves.filter((e) => hi(e, 'z') <= 4 + 1e-6), south = eaves.filter((e) => lo(e, 'z') >= 6 - 1e-6);
    const west = eaves.filter((e) => hi(e, 'x') <= 4 + 1e-6), east = eaves.filter((e) => lo(e, 'x') >= 7 - 1e-6);
    expect([north.length, south.length, west.length, east.length]).toEqual([12, 12, 8, 8]);
    const wallTop = (GROUND + 1 + 11) * CELL;
    for (const e of north) {
      expect(lo(e, 'z')).toBeCloseTo(4 - 0.3, 6);                                 // the overhang reaches 0.3 m out,
      expect(e.sy).toBeCloseTo(0.12, 6);                                           // 0.12 m thick, at the eaves' row
      expect(lo(e, 'y')).toBeCloseTo(wallTop - 0.03, 6);
    }
    for (const e of south) expect(hi(e, 'z')).toBeCloseTo(6 + 0.3, 6);
    // The barge boards stand on the gable ends' roof cells, each as tall as its step and a little over.
    for (const e of [...west, ...east]) {
      expect(e.sx).toBeCloseTo(0.06, 6);
      expect(e.sy).toBeCloseTo(CELL + 0.06, 6);
    }
    // The corners are closed: the overhang runs on under the barge boards, so the eaves span the gables' boards too.
    expect(Math.min(...north.map((e) => lo(e, 'x')))).toBeCloseTo(4 - 0.06, 6);
    expect(Math.max(...north.map((e) => hi(e, 'x')))).toBeCloseTo(7 + 0.06, 6);
    for (const a of eaves) for (const b of eaves) if (a !== b) expect(overlap(a, b), `${a.x},${a.y},${a.z} and ${b.x},${b.y},${b.z}`).toBe(false);
    // The ridge: a dark cap over each cell of the roof's top row (4 cells across, the house's 12 long), on top of it.
    const ridge = ofKind(d, 'ridge');
    expect(ridge).toHaveLength(48);
    const top = (GROUND + 1 + 11 + 2) * CELL;
    for (const r of ridge) {
      expect(lo(r, 'y')).toBeCloseTo(top, 6);
      expect(r.sy).toBeCloseTo(0.06, 6);
      expect(lightness(r.colour)).toBeLessThan(lightness(BLOCKS[B.Roof].color));
      const [i, j, k] = cellAt(g, r.x, r.y, r.z);
      expect(g.get(i, j, k - 1)).toBe(B.Roof);
    }
    expect(Math.min(...ridge.map((r) => lo(r, 'z')))).toBeCloseTo(4.5 - 0.03, 6);   // over the steps' edges either side
    expect(Math.max(...ridge.map((r) => hi(r, 'z')))).toBeCloseTo(5.5 + 0.03, 6);
  });

  it("where the ground outside rises within a body's height of the eave, it gets no overhang (fix round 1: a head is 0.54 m wide)", () => {
    const g = flat();
    stampBuilding(g, { rect: { x0: 4, x1: 7, y0: 4, y1: 6 }, door: { side: 'north', at: 5.5 }, windows: [] });
    // Ground 1.25 m over the floor along the south wall, as beside a house on a slope: 1.47 m under its overhang.
    for (let i = 10; i < 34; i++) for (const j of [24, 25]) for (let k = GROUND + 1; k <= GROUND + 5; k++) g.set(i, j, k, B.Dirt);
    const eaves = ofKind(allDecor(g), 'eave');
    const south = eaves.filter((e) => lo(e, 'z') >= 6 - 1e-6), north = eaves.filter((e) => hi(e, 'z') <= 4 + 1e-6);
    expect([south.length, north.length]).toEqual([0, 12]);
    for (const e of north) expect(lo(e, 'z')).toBeCloseTo(4 - 0.3, 6);              // the open side keeps its 0.3 m
    // The gable ends' boards beside the high ground go too (a head there reaches them); those by the open side stay.
    const boards = eaves.filter((e) => e.sx < 0.1 && (hi(e, 'x') <= 4 + 1e-6 || lo(e, 'x') >= 7 - 1e-6));
    expect(boards.length).toBeGreaterThan(0);
    for (const e of boards) expect(hi(e, 'z'), `a board at ${e.x},${e.y},${e.z}`).toBeLessThanOrEqual(6 - 3 * CELL + 1e-6);
  });

  // Housekeeping part 2 (Task 5.11's review): on the 0.25 m grid an eave's underside stands 1.72, 1.97 or 2.22 m over the
  // ground beside it. A medium agent (1.85 m with its hair) clears 1.97, but the tallest drawn body, a taller agent in a hat,
  // stands 2.16 m and walks to 2.18 m: it would meet an overhang 1.97 m up, so that eave gets none.
  it('where the ground outside sits 1.97 m under the eave, it gets no overhang: the tallest body, a taller agent in a hat, would meet it', () => {
    const g = flat();
    stampBuilding(g, { rect: { x0: 4, x1: 7, y0: 4, y1: 6 }, door: { side: 'north', at: 5.5 }, windows: [] });
    // Ground 0.75 m over the floor along the south wall: 1.97 m under its overhang.
    for (let i = 10; i < 34; i++) for (const j of [24, 25]) for (let k = GROUND + 1; k <= GROUND + 3; k++) g.set(i, j, k, B.Dirt);
    const eaves = ofKind(allDecor(g), 'eave');
    const south = eaves.filter((e) => lo(e, 'z') >= 6 - 1e-6), north = eaves.filter((e) => hi(e, 'z') <= 4 + 1e-6);
    expect([south.length, north.length]).toEqual([0, 12]);
  });

  it("an overhang beside the high ground goes too: a head on it reaches 0.27 m round its walk-map cell's middle", () => {
    const g = flat();
    stampBuilding(g, { rect: { x0: 4, x1: 7, y0: 4, y1: 6 }, door: { side: 'north', at: 5.5 }, windows: [] });
    // Ground 1.25 m over the floor along the south wall's east half only, from x 5.5 m (cell 22) on.
    for (let i = 22; i < 34; i++) for (const j of [24, 25]) for (let k = GROUND + 1; k <= GROUND + 5; k++) g.set(i, j, k, B.Dirt);
    const south = ofKind(allDecor(g), 'eave').filter((e) => lo(e, 'z') >= 6 - 1e-6);
    const at = (i: number) => south.find((e) => Math.floor(e.x / CELL) === i);
    for (let i = 16; i <= 18; i++) expect(hi(at(i)!, 'z') - 6, `cell ${i}`).toBeCloseTo(0.3, 6);
    for (let i = 19; i <= 27; i++) expect(at(i), `cell ${i}`).toBeUndefined();     // within three cells of the high ground
  });

  it("two houses gable to gable 0.25 m apart: each one's boards keep to its half of the gap", () => {
    const g = flat();
    for (const x0 of [4, 7.25]) stampBuilding(g, { rect: { x0, x1: x0 + 3, y0: 4, y1: 6 }, door: { side: 'north', at: x0 + 1.5 }, windows: [] });
    const pieces = allDecor(g).filter((p) => p.kind === 'eave' || p.kind === 'ridge');
    const gap = 7.125;
    for (const p of pieces) expect(lo(p, 'x') < gap && hi(p, 'x') > gap, `a piece across the gap's middle at ${p.x},${p.y},${p.z}`).toBe(false);
    expect(pieces.filter((p) => p.kind === 'eave' && lo(p, 'x') >= 7 - 1e-6 && hi(p, 'x') <= 7.25 + 1e-6).length).toBeGreaterThan(0);
    for (const a of pieces) for (const b of pieces) if (a !== b) expect(overlap(a, b)).toBe(false);
  });

  it("toadstools, a flat roof and the well's roof keep the old edge: no overhang, no barge board, no ridge cap", () => {
    const g = flat();
    g.set(30, 30, GROUND + 1, B.Roof);                                             // a toadstool's cap on the grass
    g.set(33, 30, GROUND + 1, B.Cloth);                                            // a stem and a cap
    g.set(33, 30, GROUND + 2, B.Roof);
    // A room 2 m square with 1 m plank walls and a flat roof on them.
    for (let i = 8; i < 16; i++) {
      for (let j = 40; j < 48; j++) {
        const edge = i === 8 || i === 15 || j === 40 || j === 47;
        for (let k = GROUND + 1; k <= GROUND + 4; k++) if (edge) g.set(i, j, k, B.Planks);
        g.set(i, j, GROUND + 5, B.Roof);
      }
    }
    // The well: a roof of two rows on posts, the top row lying on the lower one, its ends over open air.
    stampWell(g, { x: 10, y: 5 });
    const d = allDecor(g);
    expect(ofKind(d, 'ridge')).toEqual([]);
    const eaves = ofKind(d, 'eave');
    expect(eaves.length).toBeGreaterThan(0);
    for (const e of eaves) {
      expect(Math.min(e.sx, e.sz), `${e.x},${e.y},${e.z}`).toBeCloseTo(0.1, 6);   // 0.1 m out, one cell along
      expect(Math.max(e.sx, e.sz)).toBeCloseTo(CELL, 6);
      expect(e.sy).toBeCloseTo(0.1, 6);
    }
    expect(eaves.some((e) => Math.abs(e.x - 30.5 * CELL) < 0.5 && Math.abs(e.z - 30.5 * CELL) < 0.5)).toBe(false);   // none on a toadstool
    expect(eaves.some((e) => Math.abs(e.x - 33.5 * CELL) < 0.5 && Math.abs(e.z - 30.5 * CELL) < 0.5)).toBe(false);
  });

  it("on the Full island with ten homes, no eave or ridge piece of one building meets another's, and each fades with its own roof", () => {
    const gen = generateWorld({ ...fullWorld(1), homes: 10 });
    const buildings = buildingsOf(gen.objects);
    const zones = zoneOf(buildings, gen.grid.dims);
    const pieces = allDecor(gen.grid).filter((p) => p.kind === 'eave' || p.kind === 'ridge');
    /** The buildings a piece is put on: those whose walls it touches or stands over (none for the well's or a sign's). */
    const ownerOf = (p: Decor): number[] => buildings.flatMap((b, n) => (lo(p, 'x') <= b.area.x1 + 0.01 && hi(p, 'x') >= b.area.x0 - 0.01
      && lo(p, 'z') <= b.area.y1 + 0.01 && hi(p, 'z') >= b.area.y0 - 0.01 && lo(p, 'y') >= b.floorH + 2 ? [n] : []));
    const owned: [Decor, number][] = [];
    for (const p of pieces) {
      const own = ownerOf(p);
      if (!own.length) continue;
      expect(own, `a piece at ${p.x},${p.y},${p.z} touches two buildings`).toHaveLength(1);
      expect(zones.at(p.x, p.y, p.z), `the piece at ${p.x},${p.y},${p.z} fades with its own roof`).toBe(own[0]);
      owned.push([p, own[0]]);
    }
    expect(new Set(owned.map(([, n]) => n)).size).toBe(buildings.length);
    expect(owned.length).toBeGreaterThan(1000);
    for (const [a, na] of owned) {
      for (const [b, nb] of owned) {
        if (na !== nb && overlap(a, b)) throw new Error(`${a.kind} at ${a.x},${a.y},${a.z} meets ${b.kind} at ${b.x},${b.y},${b.z}`);
      }
    }
  });
});
