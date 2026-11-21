import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { fullWorld } from '../shared/config';
import { dist2, type XY } from '../shared/geometry';
import { FLOWER_BLOCKS, FLOWER_REGROW_DAYS, FlowerRegrowth, nearestFlower } from './flowers';
import { flatGenerated, makeWorld } from './testing';
import { CELL } from './voxels';
import { World } from './world';

// Task 1.6: flowers are found (nearestFlower: YOU SEE and pick_flowers), and a picked flower grows back after an island day.

const DAY = 600;
/** A flat grass square (top at h 1) with a 600 s island day. */
const flat = (): World => new World(fullWorld(1), flatGenerated(), DAY);

/** A flower set on top of the grass at (x, y), as the island's own are: the cell straight above the top grass block. */
function plant(w: World, x: number, y: number, b: number = B.FlowerRed): number {
  const [i, j] = w.grid.cellOf(x, y, 0);
  const k = w.grid.topSolid(i, j) + 1;
  w.grid.set(i, j, k, b);
  return w.grid.index(i, j, k);
}

/** Picks the flower at `cell` as pick_flowers does: the block becomes Air (an edit), and the regrowth is told. */
function pick(w: World, r: FlowerRegrowth, cell: number): void {
  const b = w.grid.data[cell];
  w.setBlock(...w.grid.fromIndex(cell), B.Air);
  r.picked(cell, b, w.t);
}

/** The nearest flower by a scan of every cell within `radius` (the slow way), ties to the lowest cell index. */
function bruteNearest(w: World, from: XY, radius: number): { cell: number; d: number } | null {
  const g = w.grid;
  const n = Math.ceil(radius / CELL) + 1;
  const [ci, cj] = g.cellOf(from.x, from.y, 0);
  let best: { cell: number; d: number } | null = null;
  for (let j = cj - n; j <= cj + n; j++) {
    for (let i = ci - n; i <= ci + n; i++) {
      const d = dist2(from, g.centerOf(i, j, 0));
      if (d > radius) continue;
      for (let k = 0; k < g.dims.nh; k++) {
        const cell = g.index(i, j, k);
        if (!FLOWER_BLOCKS.has(g.get(i, j, k))) continue;
        if (!best || d < best.d - 1e-9 || (Math.abs(d - best.d) <= 1e-9 && cell < best.cell)) best = { cell, d };
      }
    }
  }
  return best;
}

describe('nearestFlower', () => {
  it('is the 2D-nearest flower within the radius, with its spot, or null', () => {
    const w = flat();
    expect(nearestFlower(w, { x: 0, y: 0, h: 1 }, 15)).toBeNull();
    const far = plant(w, 10, 0);
    const near = plant(w, -4, 3, B.FlowerWhite);
    const found = nearestFlower(w, { x: 0, y: 0, h: 1 }, 15)!;
    expect(found.cell).toBe(near);
    expect(dist2(found.at, { x: -4, y: 3 })).toBeLessThan(CELL);
    expect(found.at.h).toBeCloseTo(w.grid.centerOf(...w.grid.fromIndex(near)).h, 6);
    expect(nearestFlower(w, { x: 9, y: 0, h: 1 }, 15)!.cell).toBe(far);
    expect(nearestFlower(w, { x: 0, y: 0, h: 1 }, 4)).toBeNull();          // 5 m away: out of a 4 m radius
  });

  it('finds the same flower as a scan of every cell does, on the Full island', { timeout: 30_000 }, () => {
    const w = makeWorld('full');
    const spots: XY[] = [
      ...w.places.map((p) => p.center),
      { x: 21.2, y: 15.2 }, { x: 0, y: 45 }, { x: 3, y: -8 }, { x: -30, y: 30 }, { x: 40, y: -10 },
    ];
    for (const at of spots) {
      for (const r of [2, 8, 15]) {
        const want = bruteNearest(w, at, r);
        const got = nearestFlower(w, { ...at, h: 0 }, r);
        expect(got?.cell ?? null, `${at.x},${at.y} r ${r}`).toBe(want?.cell ?? null);
      }
    }
  });
});

describe('FlowerRegrowth', () => {
  it('regrows a picked flower after one island day, not before', () => {
    expect(FLOWER_REGROW_DAYS).toBe(1);
    const w = flat();
    const r = new FlowerRegrowth();
    const cell = plant(w, 3, 3, B.FlowerYellow);
    w.clock.t = 100;
    pick(w, r, cell);
    w.takeDelta();
    w.clock.t = 100 + DAY - 0.1;
    r.step(w);
    expect(w.grid.data[cell]).toBe(B.Air);
    expect(w.takeDelta().blocks).toEqual([]);
    w.clock.t = 100 + DAY;
    r.step(w);
    expect(w.grid.data[cell]).toBe(B.FlowerYellow);
    expect(w.takeDelta().blocks).toEqual([[cell, B.FlowerYellow]]);      // an edit: the live view, the log and replays follow
    expect(w.cellOwner.has(cell)).toBe(false);                            // nature's again
    expect(r.serialize()).toEqual([]);
  });

  it('waits while something is in the cell, and forgets a flower whose grass is gone', () => {
    const w = flat();
    const r = new FlowerRegrowth();
    const covered = plant(w, 2, 0);
    const dug = plant(w, -2, 0);
    pick(w, r, covered);
    pick(w, r, dug);
    w.grid.data[covered] = B.Planks;                                    // a block was put where it grew
    const [i, j, k] = w.grid.fromIndex(dug);
    w.grid.set(i, j, k - 1, B.Dirt);                                    // its grass dug away
    w.clock.t = DAY + 1;
    r.step(w);
    expect(w.grid.data[covered]).toBe(B.Planks);
    expect(w.grid.data[dug]).toBe(B.Air);
    expect(r.serialize()).toEqual([{ cell: covered, block: B.FlowerRed, t: 0 }]);
    w.grid.data[covered] = B.Air;
    r.step(w);
    expect(w.grid.data[covered]).toBe(B.FlowerRed);
  });

  it('regrows after a save and restore, and forgets everything on clear()', () => {
    const w = flat();
    const r = new FlowerRegrowth();
    const cells = [plant(w, 1, 1), plant(w, 1, 2, B.FlowerWhite)];
    w.clock.t = 50;
    for (const c of cells) pick(w, r, c);
    const saved = JSON.parse(JSON.stringify(r.serialize())) as unknown;
    const back = new FlowerRegrowth();
    back.restore(saved, w);
    expect(back.serialize()).toEqual(r.serialize());
    w.clock.t = 50 + DAY;
    back.step(w);
    expect(cells.map((c) => w.grid.data[c])).toEqual([B.FlowerRed, B.FlowerWhite]);

    for (const c of cells) pick(w, back, c);
    back.clear();
    expect(back.serialize()).toEqual([]);
    w.clock.t += 2 * DAY;
    back.step(w);
    expect(cells.map((c) => w.grid.data[c])).toEqual([B.Air, B.Air]);
  });

  it('restores nothing from a snapshot without it, or from anything that is not a list of picked flowers on this grid', () => {
    const w = flat();
    const size = w.grid.data.length;
    const slab = w.grid.dims.nx * w.grid.dims.ny;
    const junks: unknown[] = [undefined, null, {}, 'x', [{ cell: 'a', block: B.FlowerRed, t: 0 }], [{ cell: 1, block: B.Stone, t: 0 }],
      [{ cell: size, block: B.FlowerRed, t: 0 }], [{ cell: slab - 1, block: B.FlowerRed, t: 0 }]];   // past the grid; no cell under it
    for (const junk of junks) {
      const r = new FlowerRegrowth();
      r.restore(junk, w);
      expect(r.serialize(), JSON.stringify(junk)).toEqual([]);
    }
  });
});
