import { beforeAll, describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { fullWorld } from '../shared/config';
import { dist2, type XY } from '../shared/geometry';
import { NavGrid, type PathResult } from './nav';
import { Rng } from './rng';
import { makeWorld } from './testing';
import { type GridDims, VoxelGrid } from './voxels';
import { World } from './world';
import { FULL } from './worldgen/layout';

/**
 * This process's own CPU time, in ms (H1: load flakes, as in big.test.ts). The speed check times the work by it, not by the
 * wall clock, which other programs (a second test run, a build) stretch.
 */
const cpuMs = (): number => { const u = process.cpuUsage(); return (u.user + u.system) / 1000; };

const DOOR_STEP: XY = { x: 14, y: 7 };
const H = FULL.house;

/** Every result keeps one mode per leg and starts at the exact start. */
function checkShape(p: PathResult, from: XY): void {
  expect(p.modes.length).toBe(p.points.length - 1);
  expect(p.points[0]).toMatchObject({ x: from.x, y: from.y });
}

describe('NavGrid on the full island', () => {
  let w: World;
  let nav: NavGrid;
  beforeAll(() => {
    w = makeWorld('full');
    nav = new NavGrid(w);
  });

  it('walks from the house door to the big rock', () => {
    const p = nav.findPath(DOOR_STEP, FULL.bigRock)!;
    checkShape(p, DOOR_STEP);
    expect(p.reached).toBe(true);
    expect(p.points.at(-1)).toMatchObject(FULL.bigRock);
    expect(p.lengthM).toBeLessThan(1.6 * dist2(DOOR_STEP, FULL.bigRock));
    expect(p.modes.every((m) => m === 'walk')).toBe(true);
  });

  it('reaches the lookout', () => {
    const p = nav.findPath(DOOR_STEP, FULL.mountain.c)!;
    expect(p.reached).toBe(true);
    expect(p.points.some((q) => q.h >= 14)).toBe(true);
  });

  it('swims into the pond', () => {
    const p = nav.findPath(DOOR_STEP, FULL.pond.c)!;
    expect(p.reached).toBe(true);
    expect(p.modes.at(-1)).toBe('swim');
  });

  it('no path beyond boundary', () => {
    const from = { x: 0, y: 0 };
    const p = nav.findPath(from, { x: 0, y: 70 })!;
    checkShape(p, from);
    expect(p.reached).toBe(false);
    for (const q of p.points) expect(Math.hypot(q.x, q.y)).toBeLessThanOrEqual(58);
  });

  it('stays inside the house between two spots indoors', () => {
    const p = nav.findPath({ x: 11, y: 1 }, { x: 17, y: 5 })!;
    expect(p.reached).toBe(true);
    for (const q of p.points) {
      expect(q.x).toBeGreaterThanOrEqual(H.x0);
      expect(q.x).toBeLessThanOrEqual(H.x1);
      expect(q.y).toBeGreaterThanOrEqual(H.y0);
      expect(q.y).toBeLessThanOrEqual(H.y1);
    }
  });

  it('goes to the desk on the floor, never up the wall into the roof', () => {
    const desk = [...w.objects.values()].find((o) => o.kind === 'desk')!;
    const p = nav.findPath({ x: 14, y: 3 }, desk.pos)!;
    for (const q of p.points) expect(q.h).toBeLessThan(2.5);                 // the floor is 1 m, the wall tops 3.75 m and more
  });

  it('leaves the house through the south door', () => {
    const p = nav.findPath({ x: 11, y: 1 }, { x: 14, y: 10 })!;
    expect(p.reached).toBe(true);
    expect(p.points.some((q) => dist2(q, H.door) <= 0.75)).toBe(true);
  });

  it('finds 20 seeded random land-to-land paths in under 50 ms each on average', () => {
    const rng = new Rng(18);
    const land = (): XY => {
      for (;;) {
        const p = { x: rng.next() * 100 - 50, y: rng.next() * 100 - 50 };
        if (w.inBounds(p.x, p.y) && !w.isWater(p.x, p.y)) return p;
      }
    };
    const pairs = Array.from({ length: 20 }, () => [land(), land()] as const);
    const results: (PathResult | null)[] = [];
    const t0 = cpuMs();
    for (const [a, b] of pairs) results.push(nav.findPath(a, b));
    const meanMs = (cpuMs() - t0) / pairs.length;
    expect(results.every((r) => r !== null)).toBe(true);
    expect(meanMs).toBeLessThan(50);
  });
});

describe('NavGrid rules on a flat island', () => {
  /** Fills the voxel columns of [x0,x1) × [y0,y1) from height h0 up to h1 (metres) with b. */
  function fill(w: World, x0: number, x1: number, y0: number, y1: number, h0: number, h1: number, b: number): void {
    const [i0, j0, k0] = w.grid.cellOf(x0, y0, h0);
    const [i1, j1, k1] = w.grid.cellOf(x1 - 0.01, y1 - 0.01, h1 - 0.01);
    for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) w.setBlock(i, j, k, b);
  }

  it('walks a straight line as one leg, from the exact start to the exact end', () => {
    const w = makeWorld('flat');
    const p = new NavGrid(w).findPath({ x: -10.1, y: 2.3 }, { x: 10.2, y: 2.3 })!;
    expect(p.reached).toBe(true);
    expect(p.points).toEqual([{ x: -10.1, y: 2.3, h: 1 }, { x: 10.2, y: 2.3, h: 1 }]);
    expect(p.modes).toEqual(['walk']);
    expect(p.lengthM).toBeCloseTo(20.3, 5);
  });

  it("sizes itself from the world's own grid dims", () => {
    const dims: GridDims = { nx: 128, ny: 128, nh: 32, x0: -16, y0: -16, h0: -3 };   // 32 m square, all ground
    const grid = new VoxelGrid(dims);
    for (let k = 0; k < 16; k++) for (let j = 0; j < dims.ny; j++) for (let i = 0; i < dims.nx; i++) grid.set(i, j, k, B.Grass);
    const w = new World(fullWorld(1), { grid, objects: [], items: [], places: [], spawns: [{ x: 0, y: 0, h: 1 }], boundaryR: 58 }, 3600);
    const nav = new NavGrid(w);
    expect([nav.nx, nav.ny]).toEqual([64, 64]);
    expect(nav.findPath({ x: 20, y: 0 }, { x: 0, y: 0 })).toBeNull();          // on the standard grid, but not this one
    expect(nav.findPath({ x: -15.9, y: -15.9 }, { x: 15.9, y: 15.9 })!.reached).toBe(true);
  });

  it('nearestOpen looks no farther than maxM when given, and asks `ok` of nothing past it (H1: bedside)', () => {
    const nav = new NavGrid(makeWorld('flat'));
    const near = { x: 0.25, y: 0.25, h: 1 };
    const far = (at: XY) => dist2(at, near) > 5;                     // only spots more than 5 m away will do
    expect(nav.nearestOpen(near, near, far)).not.toBeNull();
    let asked = 0;
    const counted = (at: XY) => { asked++; return far(at); };
    expect(nav.nearestOpen(near, near, counted, 3)).toBeNull();
    // Every cell `ok` was asked about lies within 3 m (and the half cell a ring reaches past it).
    expect(asked).toBeGreaterThan(0);
    expect(asked).toBeLessThanOrEqual(Math.ceil(Math.PI * (3 / 0.5 + 1.5) ** 2));
    const close = (at: XY) => dist2(at, near) > 1;
    expect(nav.nearestOpen(near, near, close, 3)).toEqual(nav.nearestOpen(near, near, close));
  });

  it('returns null only when the start is off the grid', () => {
    const nav = new NavGrid(makeWorld('flat'));
    expect(nav.findPath({ x: 500, y: 0 }, { x: 0, y: 0 })).toBeNull();
    expect(nav.findPath({ x: 0, y: 0 }, { x: 500, y: 0 })).not.toBeNull();
  });

  it('climbs a 1 m ledge but not a 2.25 m wall, and sees edits after rebuild', () => {
    const w = makeWorld('flat');
    const nav = new NavGrid(w);
    fill(w, 4, 8, -2, 2, 1, 2, B.Stone);                       // a 1 m high block with the target on top
    nav.rebuild(4, -2, 8, 2);
    const up = nav.findPath({ x: 0, y: 0 }, { x: 6, y: 0 })!;
    expect(up.reached).toBe(true);
    expect(up.modes).toContain('climb');
    expect(up.points.at(-1)!.h).toBe(2);

    fill(w, 3, 9, -3, 3, 1, 3.25, B.Stone);                     // now a 2.25 m tower over it all
    nav.rebuild(3, -3, 9, 3);
    expect(nav.findPath({ x: 0, y: 0 }, { x: 6, y: 0 })!.reached).toBe(false);
  });

  it('climbs over a 1.5 m ridge instead of cutting through it', () => {
    const w = makeWorld('flat');                                // flatGenerated(60, 1): grass up to 1 m
    fill(w, -30, 30, 0, 0.5, 1, 2.5, B.Stone);                  // voxel rows j0, j0 + 1, 6 layers high: top 2.5 m
    const nav = new NavGrid(w);
    const p = nav.findPath({ x: 0.1, y: -5 }, { x: 0.1, y: 5 })!;
    expect(p.reached).toBe(true);
    expect(Math.max(...p.points.map((q) => q.h))).toBeGreaterThanOrEqual(2.5 - 1e-9);
    expect(p.modes).toContain('climb');
    p.modes.forEach((m, i) => {
      if (m === 'climb') expect(Math.hypot(p.points[i + 1].x - p.points[i].x, p.points[i + 1].y - p.points[i].y)).toBeLessThanOrEqual(0.5 * Math.SQRT2 + 1e-9);
    });
    expect(nav.heightAt(0.1, 0.25)).toBe(2.5);
    expect(nav.heightAt(0.1, -5)).toBe(1);
    expect(nav.heightAt(500, 0)).toBeNull();
  });

  it('does not stand on a ledge with a roof lying right on it', () => {
    const w = makeWorld('flat');
    const nav = new NavGrid(w);
    fill(w, 4, 8, -2, 2, 1, 2.75, B.Stone);                    // a 1.75 m ledge: low enough to climb,
    fill(w, 4, 8, -2, 2, 2.75, 3, B.Roof);                      // but a roof sits straight on top of it
    nav.rebuild(4, -2, 8, 2);
    const p = nav.findPath({ x: 0, y: 0 }, { x: 6, y: 0 })!;
    expect(p.reached).toBe(false);
    for (const q of p.points) expect(q.h).toBe(1);
  });

  it('is blocked under a slab 1 m up, but walks under one 2 m up', () => {
    const w = makeWorld('flat');
    const nav = new NavGrid(w);
    fill(w, 5, 7, -1, 1, 2, 2.25, B.Leaves);                    // canopy bottom 1 m above the ground
    nav.rebuild(5, -1, 7, 1);
    expect(nav.findPath({ x: 0, y: 0 }, { x: 6, y: 0 })!.reached).toBe(false);

    fill(w, 5, 7, -1, 1, 2, 2.25, B.Air);
    fill(w, 5, 7, -1, 1, 3, 3.25, B.Leaves);                    // 2 m up
    nav.rebuild(5, -1, 7, 1);
    const p = nav.findPath({ x: 0, y: 0 }, { x: 6, y: 0 })!;
    expect(p.reached).toBe(true);
    expect(p.points.at(-1)!.h).toBe(1);
  });

  it('from a free voxel column beside a tall one in the same 0.5 m cell, plans from the feet, never across the tall column', () => {
    const w = makeWorld('flat');
    const nav = new NavGrid(w);
    fill(w, 0.25, 0.5, 0.5, 0.75, 1, 3.25, B.Dirt);             // a 2.25 m pillar in the cell's second column
    nav.rebuild(0, 0.5, 0.5, 1);
    const from = { x: 0.1, y: 0.6 };                            // on the grass in the same cell
    const inPillar = (p: XY) => p.x >= 0.25 && p.x < 0.5 && p.y >= 0.5 && p.y < 0.75;
    /** Samples every leg every 2 cm. */
    const crosses = (p: PathResult) => p.points.slice(1).some((q, n) => {
      const a = p.points[n];
      const steps = Math.ceil(Math.hypot(q.x - a.x, q.y - a.y) / 0.02);
      return Array.from({ length: steps + 1 }, (_, s) => ({ x: a.x + ((q.x - a.x) * s) / steps, y: a.y + ((q.y - a.y) * s) / steps })).some(inPillar);
    });
    for (const to of [{ x: -4, y: 0.6 }, { x: 4, y: 0.6 }, { x: 0.375, y: 4 }]) {
      const p = nav.findPath(from, to)!;
      checkShape(p, from);
      expect(p.reached, `${to.x},${to.y}`).toBe(true);
      expect(p.points[0].h).toBe(1);                             // its own feet, not the pillar's top
      expect(p.points.every((q) => q.h === 1), `${to.x},${to.y}`).toBe(true);
      expect(crosses(p), `${to.x},${to.y}`).toBe(false);
    }
    expect(nav.findPath(from, { x: 0.375, y: 0.625 })!.reached).toBe(false);   // the pillar's own column
    expect(nav.findPath({ x: -1.9, y: 0.6 }, { x: 4, y: 0.6 })!.reached).toBe(true);   // an ordinary start is as before
  });

  // Housekeeping part 2 (H1 item 45): a goal on another column of a split start's own cell is reached when the body can
  // step onto that column, straight or round the corner through the one beside it, never across the tall column.
  it('from a split start, reaches the other free columns of its own cell, round the tall one, but not the tall one', () => {
    const w = makeWorld('flat');
    const nav = new NavGrid(w);
    fill(w, 0.25, 0.5, 0.5, 0.75, 1, 3.25, B.Dirt);             // a 2.25 m pillar in the cell's second column
    fill(w, 0, 0.25, 0.75, 1, 1, 1.5, B.Dirt);                   // a 0.5 m step in the column north of the start
    nav.rebuild(0, 0.5, 0.5, 1);
    const from = { x: 0.1, y: 0.6 };
    const inPillar = (p: XY) => p.x >= 0.25 && p.x < 0.5 && p.y >= 0.5 && p.y < 0.75;
    const beside = nav.findPath(from, { x: 0.15, y: 0.85 })!;    // the step beside it: up onto it
    expect(beside.reached).toBe(true);
    expect(beside.points).toEqual([{ x: 0.1, y: 0.6, h: 1 }, { x: 0.15, y: 0.85, h: 1.5 }]);
    expect(beside.modes).toEqual(['walk']);
    const corner = nav.findPath(from, { x: 0.4, y: 0.9 })!;      // across the cell's corner, through the step, not the pillar
    expect(corner.reached).toBe(true);
    expect(corner.points.map((p) => p.h)).toEqual([1, 1.5, 1]);
    expect(corner.points.slice(1).some(inPillar)).toBe(false);
    expect(corner.lengthM).toBeGreaterThan(0.25);
    expect(nav.findPath(from, { x: 0.375, y: 0.625 })!.reached).toBe(false);   // the pillar is still too tall to climb
  });
});
