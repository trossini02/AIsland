import { createHash } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { B, isSolid } from '../../shared/blocks';
import type { GeneratedWorld, Item, WorldObject } from '../../shared/entities';
import { dist2, type XY } from '../../shared/geometry';
import { CELL, GRID, VoxelGrid } from '../voxels';
import { generateFull } from './full';
import { FULL } from './layout';
import { generateTerrain } from './terrain';

const STD = new VoxelGrid();

const NO_PLACES = { market: false, onsen: false, port: false };
const ALL_PLACES = { market: true, onsen: true, port: true };
const SLAB = GRID.nx * GRID.ny;
const FLOWERS: number[] = [B.FlowerRed, B.FlowerYellow, B.FlowerWhite];

/** [i, j, k] of the highest solid cell in the column at (x, y). */
function cellTop(g: VoxelGrid, x: number, y: number): [number, number, number] {
  const [i, j] = STD.cellOf(x, y, 0);
  return [i, j, g.topSolid(i, j)];
}

/** Block at the point (x, y, h). */
function at(g: VoxelGrid, x: number, y: number, h: number): number {
  return g.get(...STD.cellOf(x, y, h));
}

/** Top cell of the solid run that starts at the bottom of the column: the floor under a roof or a canopy. */
function floorK(g: VoxelGrid, i: number, j: number): number {
  let k = 0;
  while (isSolid(g.get(i, j, k))) k++;
  return k - 1;
}

const faceH = (k: number) => GRID.h0 + (k + 1) * CELL;
const inForest = (p: XY) =>
  ((p.x - FULL.forest.c.x) / FULL.forest.rx) ** 2 + ((p.y - FULL.forest.c.y) / FULL.forest.ry) ** 2 <= 1;
const onBeach = (p: XY) => dist2(p, FULL.grass.c) > FULL.grass.r;

/**
 * Breadth-first search over 0.5 m cells (2x2 columns), following the nav rules of Task 1.8: a cell's
 * height is the highest of its columns, it's blocked by any solid voxel 0.25–1.75 m above that, and
 * a step between cells is at most 0.5 m. Under a roof, measure each column from its floor so the
 * roof doesn't count; in the open, from its highest solid.
 */
function walkable(
  g: VoxelGrid, from: XY, to: XY, box: { x0: number; x1: number; y0: number; y1: number },
  measure: 'floor' | 'top' = 'floor',
): boolean {
  const NAV = 0.5;
  const nx = Math.round((box.x1 - box.x0) / NAV);
  const ny = Math.round((box.y1 - box.y0) / NAV);
  const height = new Float64Array(nx * ny).fill(NaN);
  for (let cy = 0; cy < ny; cy++) {
    for (let cx = 0; cx < nx; cx++) {
      const [i0, j0] = STD.cellOf(box.x0 + cx * NAV + 0.01, box.y0 + cy * NAV + 0.01, 0);
      const cols: [number, number][] = [[i0, j0], [i0 + 1, j0], [i0, j0 + 1], [i0 + 1, j0 + 1]];
      const h = Math.max(...cols.map(([i, j]) => faceH(measure === 'floor' ? floorK(g, i, j) : g.topSolid(i, j))));
      const [, , k0] = STD.cellOf(0, 0, h + 0.25 + 0.01);
      const blocked = cols.some(([i, j]) => {
        for (let k = k0; k < k0 + 6; k++) if (isSolid(g.get(i, j, k))) return true;
        return false;
      });
      if (!blocked) height[cx + nx * cy] = h;
    }
  }
  const cellIdx = (p: XY) => Math.floor((p.x - box.x0) / NAV) + nx * Math.floor((p.y - box.y0) / NAV);
  const start = cellIdx(from);
  const goal = cellIdx(to);
  if (Number.isNaN(height[start]) || Number.isNaN(height[goal])) return false;
  const seen = new Uint8Array(nx * ny);
  const queue = [start];
  seen[start] = 1;
  while (queue.length > 0) {
    const c = queue.shift()!;
    if (c === goal) return true;
    const cx = c % nx;
    const cy = (c - cx) / nx;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = cx + dx;
      const y = cy + dy;
      const n = x + nx * y;
      if (x < 0 || y < 0 || x >= nx || y >= ny || seen[n] || Number.isNaN(height[n])) continue;
      if (Math.abs(height[n] - height[c]) > 0.5) continue;
      seen[n] = 1;
      queue.push(n);
    }
  }
  return false;
}

/** Ruling D: every column within 1.5 m of the track centreline has nothing solid above the track surface. */
function columnsAboveTrack(w: GeneratedWorld): { checked: number; bad: string[] } {
  const bad: string[] = [];
  let checked = 0;
  for (let j = 0; j < GRID.ny; j++) {
    for (let i = 0; i < GRID.nx; i++) {
      const c = STD.centerOf(i, j, 0);
      if (Math.abs(dist2(c, FULL.track.c) - FULL.track.r) > 1.5) continue;
      checked++;
      // The ground is exactly 1.0 m here (the bridge decks too), and lower where the stream crosses.
      const top = faceH(w.grid.topSolid(i, j));
      if (top > 1) bad.push(`(${c.x}, ${c.y}) solid up to ${top} m`);
    }
  }
  return { checked, bad };
}

const byKind = <T extends { kind: string }>(list: T[], kind: string) => list.filter((o) => o.kind === kind);

let w: GeneratedWorld;
let elapsedMs = 0;
/**
 * This process's own CPU time, in ms (H1: load flakes, as in big.test.ts). The speed check times the work by it, not by the
 * wall clock, which other programs (a second test run, a build) stretch.
 */
const cpuMs = (): number => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };

beforeAll(() => {
  const t0 = cpuMs();
  w = generateFull(1, NO_PLACES);
  elapsedMs = cpuMs() - t0;
});

describe('generateFull (full island features)', () => {
  it('plants 70 forest trees of three kinds, at least 1.5 m apart', () => {
    const trees = w.objects.filter((o) => o.kind === 'tree');
    expect(trees).toHaveLength(70);
    for (const t of trees) expect(((t.pos.x + 19) / 11) ** 2 + ((t.pos.y - 10) / 14) ** 2).toBeLessThanOrEqual(1);
    for (let a = 0; a < trees.length; a++) {
      for (let b = a + 1; b < trees.length; b++) expect(dist2(trees[a].pos, trees[b].pos)).toBeGreaterThanOrEqual(1.5);
    }
    const kinds = new Set(trees.map((t) => t.state.kind));
    expect([...kinds].sort()).toEqual(['birch', 'oak', 'pine']);
    // each trunk stands on the ground and rises at least 3.5 m
    for (const t of trees) {
      const [i, j] = STD.cellOf(t.pos.x - 0.01, t.pos.y - 0.01, 0);
      expect(isSolid(w.grid.get(i, j, STD.cellOf(0, 0, t.pos.h - 0.1)[2])), t.id).toBe(true);
      expect([B.Log, B.Cloth], t.id).toContain(w.grid.get(i, j, STD.cellOf(0, 0, t.pos.h + 0.1)[2]));
      expect(faceH(w.grid.topSolid(i, j)), t.id).toBeGreaterThan(t.pos.h + 3.5);
    }
  });

  it('scatters bushes, mushroom patches and fallen logs in the forest', () => {
    expect(byKind(w.objects, 'bush')).toHaveLength(12);
    expect(byKind(w.objects, 'mushroom_patch')).toHaveLength(6);
    expect(byKind(w.objects, 'fallen_log')).toHaveLength(4);
    for (const k of ['bush', 'mushroom_patch', 'fallen_log']) {
      for (const o of byKind(w.objects, k)) expect(inForest(o.pos), `${o.id} at ${o.pos.x},${o.pos.y}`).toBe(true);
    }
    for (const o of byKind(w.objects, 'bush')) expect(at(w.grid, o.pos.x, o.pos.y, o.pos.h + 0.1)).toBe(B.Bush);
  });

  it('keeps every object and item off the running track', () => {
    for (const o of [...w.objects, ...w.items]) if (o.kind !== 'bridge')
      expect(Math.abs(dist2(o.pos, { x: 0, y: -3 }) - 36)).toBeGreaterThan(1.25);
  });

  it('keeps every column within 1.5 m of the track clear above the track surface (Ruling D)', () => {
    for (const world of [w, generateFull(1, ALL_PLACES)]) {
      const { checked, bad } = columnsAboveTrack(world);
      expect(checked).toBeGreaterThan(10000);
      expect(bad).toEqual([]);
    }
  });

  it('builds the house with plank walls, a roof and a door on the south wall', () => {
    const floor = w.grid.surfaceH(14, 6);
    expect(floor).toBe(1);
    // door opening: cells at (14, 6) for h in [surface+0.25, surface+1.75] are Air, in the wall itself too
    for (const y of [6, 5.875]) {
      for (let h = floor + 0.25; h <= floor + 1.75; h += CELL) expect(at(w.grid, 14, y, h + 0.01)).toBe(B.Air);
    }
    // the door is 1 m wide: walls either side of x 13.5–14.5, and on the other three sides
    expect(at(w.grid, 13.4, 5.875, floor + 0.5)).toBe(B.Planks);
    expect(at(w.grid, 14.6, 5.875, floor + 0.5)).toBe(B.Planks);
    expect(at(w.grid, 10.125, 1, floor + 0.5)).toBe(B.Planks);
    expect(at(w.grid, 17.875, 5, floor + 0.5)).toBe(B.Planks);
    expect(at(w.grid, 13, 0.125, floor + 0.5)).toBe(B.Planks);
    // a plank floor and a roof overhead
    expect(at(w.grid, 13, 3, floor - 0.1)).toBe(B.Planks);
    expect(w.grid.get(...cellTop(w.grid, 12, 3))).toBe(B.Roof);
    expect(w.grid.get(...cellTop(w.grid, 16, 4))).toBe(B.Roof);
    expect(w.grid.surfaceH(12, 3)).toBeGreaterThan(floor + 2.5);
  });

  it('furnishes the house with a bed, table, chest, fireplace and desk', () => {
    for (const k of ['bed', 'table', 'chest', 'fireplace', 'desk']) {
      const o = w.objects.find((o) => o.kind === k)!;
      expect(o.pos.x).toBeGreaterThan(10); expect(o.pos.x).toBeLessThan(18); expect(o.pos.y).toBeGreaterThan(0); expect(o.pos.y).toBeLessThan(6);
      expect(o.pos.h).toBe(1);
    }
    expect(byKind(w.objects, 'fireplace')[0].state).toMatchObject({ lit: false });
    for (const k of ['bed', 'table', 'chest', 'fireplace', 'desk']) expect(byKind(w.objects, k)[0].state.cells, k).not.toHaveLength(0);   // Task 4.4
  });

  it('leaves a clear walkway inside the house and out through the door', () => {
    const house = { x0: 10, x1: 18, y0: 0, y1: 6 };
    expect(walkable(w.grid, { x: 11, y: 1 }, { x: 17, y: 5 }, house)).toBe(true);
    // the walls hold: with the door's outside cut off, there's no way out to the north
    expect(walkable(w.grid, { x: 11, y: 1 }, { x: 11, y: -0.5 }, { x0: 9, x1: 19, y0: -1.5, y1: 6 })).toBe(false);
    const around = { x0: 8, x1: 20, y0: -2, y1: 12 };
    expect(walkable(w.grid, { x: 11, y: 1 }, { x: 14, y: 7 }, around)).toBe(true);
  });

  it('lays out the garden plots, the well and the big rock', () => {
    const plots = byKind(w.objects, 'garden_plot');
    expect(plots).toHaveLength(4);
    for (const p of plots) {
      expect(p.pos.x).toBeGreaterThan(FULL.garden.x0); expect(p.pos.x).toBeLessThan(FULL.garden.x1);
      expect(p.pos.y).toBeGreaterThan(FULL.garden.y0); expect(p.pos.y).toBeLessThan(FULL.garden.y1);
      expect(w.grid.get(...cellTop(w.grid, p.pos.x, p.pos.y))).toBe(B.Dirt);
    }
    const well = byKind(w.objects, 'well');
    expect(well).toHaveLength(1);
    expect(dist2(well[0].pos, FULL.well)).toBeLessThan(0.5);
    expect(at(w.grid, 20.6, 9, well[0].pos.h + 0.5)).toBe(B.StoneBrick);
    expect(at(w.grid, 20, 9, well[0].pos.h - 0.6)).toBe(B.Water);
    expect(w.items.find(i => i.kind === 'big_rock')!.pos).toMatchObject({ x: 26, y: -15 });
  });

  it('puts one notice board east of the house, built from planks on log posts', () => {
    const boards = byKind(w.objects, 'notice_board');
    expect(boards).toHaveLength(1);
    expect(dist2(boards[0].pos, FULL.board)).toBeLessThan(0.5);
    expect(at(w.grid, boards[0].pos.x, boards[0].pos.y - 0.125, boards[0].pos.h + 1.4)).toBe(B.Planks);
    expect(at(w.grid, boards[0].pos.x - 0.625, boards[0].pos.y - 0.125, boards[0].pos.h + 0.5)).toBe(B.Log);
  });

  it('plants flowers one cell above grass: about 25% of the meadow, about 2% of other grass', () => {
    const bad: string[] = [];
    for (let c = SLAB; c < w.grid.data.length; c++) {
      if (FLOWERS.includes(w.grid.data[c]) && w.grid.data[c - SLAB] !== B.Grass) bad.push(String(w.grid.fromIndex(c)));
    }
    expect(bad).toEqual([]);
    const tally = { meadow: [0, 0], other: [0, 0] };
    for (let j = 0; j < GRID.ny; j++) {
      for (let i = 0; i < GRID.nx; i++) {
        const k = w.grid.topAny(i, j);
        const b = w.grid.get(i, j, k);
        if (b !== B.Grass && !FLOWERS.includes(b)) continue;
        const t = dist2(STD.centerOf(i, j, 0), FULL.meadow.c) <= FULL.meadow.r ? tally.meadow : tally.other;
        t[0]++;
        if (b !== B.Grass) t[1]++;
      }
    }
    expect(tally.meadow[1] / tally.meadow[0]).toBeGreaterThan(0.2);
    expect(tally.meadow[1] / tally.meadow[0]).toBeLessThan(0.3);
    expect(tally.other[1] / tally.other[0]).toBeGreaterThan(0.01);
    expect(tally.other[1] / tally.other[0]).toBeLessThan(0.03);
  });

  it('furnishes the south beach and builds the pier on log posts', () => {
    expect(byKind(w.objects, 'umbrella')).toHaveLength(4);
    expect(byKind(w.objects, 'lounger')).toHaveLength(4);
    expect(byKind(w.objects, 'palm')).toHaveLength(6);
    for (const o of [...byKind(w.objects, 'umbrella'), ...byKind(w.objects, 'lounger'), ...byKind(w.objects, 'palm')]) {
      expect(onBeach(o.pos), o.id).toBe(true);
      expect(o.pos.y, o.id).toBeGreaterThan(30);
      expect(o.pos.h, o.id).toBeGreaterThanOrEqual(0);
    }
    expect(byKind(w.objects, 'pier')).toHaveLength(1);
    expect(w.grid.get(...cellTop(w.grid,0,55))).toBe(B.Planks); expect(w.grid.surfaceH(0,55)).toBeCloseTo(0.75, 0);
    expect(w.grid.surfaceH(2,55)).toBeLessThan(0);
    expect(w.grid.surfaceH(0, 59.9)).toBe(0.75);
    expect(w.grid.surfaceH(-1.4, 50.1)).toBe(0.75);
    let posts = 0;
    for (let y = 50.125; y < 60; y += CELL) {
      for (const x of [-1.375, 1.375]) {
        const [i, j, k] = cellTop(w.grid, x, y);
        if (w.grid.get(i, j, k - 1) === B.Log) posts++;
      }
    }
    expect(posts).toBeGreaterThanOrEqual(8);
    // steps lead up from the sand to the deck
    expect(walkable(w.grid, { x: 0, y: 46 }, { x: 0, y: 58 }, { x0: -3, x1: 3, y0: 44, y1: 60 }, 'top')).toBe(true);
  });

  it('adds the campfire, tide pools, summit flag, bridge and cave', () => {
    const fire = byKind(w.objects, 'campfire');
    expect(fire).toHaveLength(1);
    expect(fire[0].state).toMatchObject({ lit: true });
    expect(dist2(fire[0].pos, FULL.campfire)).toBeLessThan(0.5);
    expect(at(w.grid, -26.1, 37.9, fire[0].pos.h + 0.1)).toBe(B.Log);
    const pools = byKind(w.objects, 'tide_pool');
    expect(pools).toHaveLength(3);
    for (const p of pools) {
      expect(dist2(p.pos, FULL.tidePools)).toBeLessThan(4);
      const [i, j] = STD.cellOf(p.pos.x, p.pos.y, 0);
      expect(w.grid.get(i, j, w.grid.topAny(i, j))).toBe(B.Water);
    }
    const flag = byKind(w.objects, 'flag');
    expect(flag).toHaveLength(1);
    expect(Math.max(Math.abs(flag[0].pos.x - 3), Math.abs(flag[0].pos.y + 18))).toBeLessThan(1.5);
    expect(flag[0].pos.h).toBeGreaterThanOrEqual(14);
    expect(w.grid.surfaceH(flag[0].pos.x, flag[0].pos.y)).toBeGreaterThan(flag[0].pos.h + 2.5);
    const bridge = byKind(w.objects, 'bridge');
    expect(bridge).toHaveLength(1);
    expect(bridge[0].pos).toEqual({ x: -33.5, y: 10.5, h: 1 });
    const cave = byKind(w.objects, 'cave');
    expect(cave).toHaveLength(1);
    expect(dist2(cave[0].pos, FULL.cave.mouth)).toBeLessThan(1);
  });

  it('bridges the pond-to-forest path over the stream with planks at ground level (Ruling N)', () => {
    const terrain = generateTerrain(1);
    const path = FULL.paths[3];
    let wet = 0;
    for (let s = 0; s <= 1; s += 0.01) {
      const p = { x: path[0].x + (path[1].x - path[0].x) * s, y: path[0].y + (path[1].y - path[0].y) * s };
      const [i, j] = STD.cellOf(p.x, p.y, 0);
      if (terrain.get(i, j, terrain.topAny(i, j)) !== B.Water) continue;
      wet++;
      let k = floorK(w.grid, i, j) + 1;                 // the deck: the first solid above the water (a canopy may hang higher)
      while (!isSolid(w.grid.get(i, j, k))) k++;
      expect(w.grid.get(i, j, k)).toBe(B.Planks);
      expect(faceH(k)).toBe(1);
      expect(w.grid.get(i, j, k - 1)).toBe(B.Air);
      expect(w.grid.get(i, j, k - 2)).toBe(B.Water);
    }
    expect(wet).toBeGreaterThan(10);
    // 1.5 m wide: planks 0.6 m either side of the path centreline where it crosses the stream
    const crossing = { x: -9.91, y: 4.09 };
    const across = { x: 4 / Math.hypot(1.5, 4), y: 1.5 / Math.hypot(1.5, 4) };
    for (const d of [-0.6, 0.6]) {
      expect(at(w.grid, crossing.x + d * across.x, crossing.y + d * across.y, 0.9)).toBe(B.Planks);
    }
  });

  it('lays 5 seeds in a row just south of the garden, and gives bushes and mushroom patches something to pick', () => {
    const seeds = byKind(w.items, 'seed');
    expect(seeds).toHaveLength(5);
    for (const s of seeds) {
      expect(s.pos.x).toBeGreaterThan(FULL.garden.x0 - 1); expect(s.pos.x).toBeLessThan(FULL.garden.x1);
      expect(s.pos.y - FULL.garden.y1).toBeGreaterThan(0); expect(s.pos.y - FULL.garden.y1).toBeLessThan(2);
    }
    for (const b of byKind(w.objects, 'bush')) expect(b.state).toEqual({ berries: 3, growT: 0 });
    for (const m of byKind(w.objects, 'mushroom_patch')) expect(m.state).toEqual({ mushrooms: 2, growT: 0 });
    // Ruling CA: the two beds nearest the house start ripe, so there is food by the house from the start; the other two are empty.
    const plots = byKind(w.objects, 'garden_plot');
    expect(plots.slice(0, 2).map((p) => p.state.crop)).toEqual(['vegetable', 'vegetable']);
    for (const p of plots.slice(0, 2)) expect(p.state.plantedT).toBeLessThan(-86400);     // ripe on any day length
    for (const p of plots.slice(2)) expect(Object.keys(p.state)).toEqual(['cells']);     // no crop; its cells (Task 4.4)
  });

  it('scatters shells, stones and sticks, and puts the ball by the spawns', () => {
    const count = (k: string) => byKind(w.items, k).length;
    expect([count('shell'), count('stone'), count('stick'), count('ball'), count('big_rock')]).toEqual([10, 8, 10, 1, 1]);
    expect(w.items).toHaveLength(35);                 // those 30, plus the garden's 5 seeds
    for (const s of byKind(w.items, 'stick')) expect(inForest(s.pos), s.id).toBe(true);
    for (const s of byKind(w.items, 'shell')) {
      expect(onBeach(s.pos), s.id).toBe(true);
      expect(w.grid.get(...cellTop(w.grid, s.pos.x, s.pos.y))).toBe(B.Sand);
    }
    expect(byKind(w.items, 'ball')[0].pos).toMatchObject({ x: 16, y: 7.5 });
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
    expect(w.items.filter((i) => i.kind === 'stone').map((i) => i.id)).toEqual(
      ['stone#1', 'stone#2', 'stone#3', 'stone#4', 'stone#5', 'stone#6', 'stone#7', 'stone#8']);
    expect(w.items.find((i) => i.kind === 'ball')!.id).toBe('ball#1');
  });

  it('names every place with its aliases', () => {
    expect(w.places.map(p => p.name)).toEqual(expect.arrayContaining(['house','garden','well','pond','spring','stream','forest','mountain','mountain trail','lookout','cave','meadow','big rock','running track','bridge','south beach','north beach','east beach','west beach','pier','campfire','tide pools']));
    expect(Object.fromEntries(w.places.map((p) => [p.name, p.aliases]))).toEqual({
      house: ['home', 'cabin'], garden: [], well: [], pond: ['lake'], spring: [], stream: ['river'], forest: ['woods'],
      mountain: [], 'mountain trail': ['trail'], lookout: ['summit', 'peak', 'top', 'mountain top'], cave: [],
      meadow: ['field'], 'big rock': [], 'running track': ['track'], bridge: [], 'south beach': [], 'north beach': [],
      'east beach': [], 'west beach': [], pier: ['jetty'], campfire: [], 'tide pools': ['rock pools'],
    });
    for (const p of w.places) {
      expect(p.radius, p.name).toBeGreaterThan(0);
      expect(p.description.length, p.name).toBeGreaterThan(10);
      expect(dist2(p.center, { x: 0, y: 0 }), p.name).toBeLessThan(FULL.boundaryR);
    }
  });

  it('spawns five agents just south of the house door, with headroom', () => {
    expect(w.spawns).toHaveLength(5);
    expect(w.spawns).toEqual([13, 14, 15, 12, 17].map((x) => ({ x, y: 7.5, h: w.grid.surfaceH(x, 7.5) })));
    for (const s of w.spawns) expect(s.h).toBeCloseTo(1, 0);
    expect(w.boundaryR).toBe(58);
  });

  it('is deterministic per seed', () => {
    const again = generateFull(1, {market:false,onsen:false,port:false});
    expect(JSON.stringify(again.objects)).toBe(JSON.stringify(w.objects));
    expect(JSON.stringify(again.items)).toBe(JSON.stringify(w.items));
    expect(Buffer.from(again.grid.data.buffer).equals(Buffer.from(w.grid.data.buffer))).toBe(true);
    const other = generateFull(2, NO_PLACES);
    expect(JSON.stringify(other.objects)).not.toBe(JSON.stringify(w.objects));
  });

  it('generates in under 3000 ms', () => {
    expect(elapsedMs).toBeLessThan(3000);
  });

  it('builds the same island as before the stamps took their grid from grid.dims (Ruling AS)', () => {
    // SHA-256 of generateFull(1): its voxels, then its objects, items, places, spawns and boundary. Taken before Task 4.2.
    expect(createHash('sha256').update(w.grid.data).digest('hex'))
      .toBe('43da07e18945a224755256cf17d254f42df3aef017bf24796215bd4373f175c1');
    // Task 4.4 gave the bed, table and chest their cells (state.cells); without them the objects are as they were.
    const objects = w.objects.map((o) => { const { cells: _cells, ...state } = o.state; return { ...o, state }; });
    const rest = JSON.stringify({ o: objects, i: w.items, p: w.places, s: w.spawns, b: w.boundaryR });
    expect(createHash('sha256').update(rest).digest('hex'))
      .toBe('30a251de88cf35e7e159bd30a049d5ad52ca4537ce62002d0bcc91c855417b4a');
  });
});
