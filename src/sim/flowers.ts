import { B } from '../shared/blocks';
import type { Pos } from '../shared/geometry';
import { CELL } from './voxels';
import { norm, type World } from './world';

// Task 1.6: the island's flowers are blocks. YOU SEE and pick_flowers find the nearest one (nearestFlower), and one an agent
// picked grows back where it was an island day later (FlowerRegrowth, which the run steps, saves and clears).

export const FLOWER_BLOCKS: ReadonlySet<number> = new Set<number>([B.FlowerRed, B.FlowerYellow, B.FlowerWhite]);
/** Island days from picking until a flower grows back in its cell. */
export const FLOWER_REGROW_DAYS = 1;
const EPS = 1e-6;
const TIE = 1e-9;

/** A flower found: its cell and the centre of that cell. */
export interface FoundFlower { cell: number; at: Pos }

/**
 * The `n` flowers nearest `from` across (2D) within `radius` metres, nearest first, by their columns' centres, ties to the
 * lowest cell index. Only a flower under the open sky counts (its column's top block), as every flower the island grows
 * is. The columns are scanned ring by ring outwards, and the scan stops once no farther ring can be nearer than the n-th
 * found; each column is read straight from the voxel array, top down to its first block (a search of 15 m on the Full
 * island that finds none takes about 2 ms).
 */
export function nearestFlowers(w: World, from: Pos, radius: number, n: number): FoundFlower[] {
  const g = w.grid;
  const { nx, ny, nh, x0, y0 } = g.dims;
  const { data } = g;
  const slab = nx * ny;
  const [ci, cj] = g.cellOf(from.x, from.y, 0);
  const found: { cell: number; d: number }[] = [];
  const worst = (): number => (found.length < n ? Infinity : found[n - 1].d);
  const visit = (i: number, j: number): void => {
    if (i < 0 || j < 0 || i >= nx || j >= ny) return;
    const d = Math.hypot(from.x - (x0 + (i + 0.5) * CELL), from.y - (y0 + (j + 0.5) * CELL));   // dist2 to its centre
    if (d > radius || d > worst() + TIE) return;
    let cell = i + nx * j + slab * (nh - 1);
    while (cell >= 0 && data[cell] === B.Air) cell -= slab;
    if (cell < 0 || !FLOWER_BLOCKS.has(data[cell])) return;
    found.push({ cell, d });
    found.sort((p, q) => (Math.abs(p.d - q.d) <= TIE ? p.cell - q.cell : p.d - q.d));
    found.length = Math.min(found.length, n);
  };
  // A column in ring r (r cells from the start column, either way) is at least (r - 0.5) cells from `from`.
  for (let r = 0; (r - 0.5) * CELL <= Math.min(radius, worst()) + TIE; r++) {
    if (r === 0) { visit(ci, cj); continue; }
    for (let i = ci - r; i <= ci + r; i++) { visit(i, cj - r); visit(i, cj + r); }
    for (let j = cj - r + 1; j <= cj + r - 1; j++) { visit(ci - r, j); visit(ci + r, j); }
  }
  return found.map((f) => ({ cell: f.cell, at: g.centerOf(...g.fromIndex(f.cell)) }));
}

/** The flower nearest `from` within `radius` metres (nearestFlowers' first), or null: what YOU SEE shows. */
export function nearestFlower(w: World, from: Pos, radius: number): FoundFlower | null {
  return nearestFlowers(w, from, radius, 1)[0] ?? null;
}

/**
 * Whether words name the flowers growing, as YOU SEE lists them (Task 1.6, fix round 1): "flowers (growing)", "flowers",
 * "the flowers" or "flower", whatever the case, spaces or one mark in brackets after it.
 */
export function namesFlowers(text: string): boolean {
  const key = norm(text.replace(/\s*\([^()]*\)\s*$/, '')).replace(/^the /, '');
  return key === 'flowers' || key === 'flower';
}

/** A flower an agent picked: its cell, which flower it was, and when (island seconds). */
export interface PickedFlower { cell: number; block: number; t: number }

/**
 * The flowers agents picked, each waiting to grow back in its cell FLOWER_REGROW_DAYS island days later (Task 1.6). One
 * grows back, as an edit (World.setBlock, so the live view, the log and replays follow), once its day has come, while its
 * cell is Air with Grass under it; one whose grass is gone never does and is forgotten. Saved in Snapshot.extra.flowers;
 * a reset that rebuilds the island clears it.
 */
export class FlowerRegrowth {
  /** Oldest first: picks come in time order. */
  private waiting: PickedFlower[] = [];

  picked(cell: number, block: number, t: number): void {
    this.waiting = [...this.waiting.filter((p) => p.cell !== cell), { cell, block, t }];
  }

  /** The run calls it every step: what is due grows back (or waits, or is forgotten). */
  step(w: World): void {
    const due = w.t - FLOWER_REGROW_DAYS * w.clock.dayLengthSec + EPS;
    if (!this.waiting.length || this.waiting[0].t > due) return;
    this.waiting = this.waiting.filter((p) => {
      if (p.t > due) return true;
      const [i, j, k] = w.grid.fromIndex(p.cell);
      if (w.grid.get(i, j, k - 1) !== B.Grass) return false;              // its grass is gone: it never grows back
      if (w.grid.get(i, j, k) !== B.Air) return true;                     // something is in its cell: it waits
      w.setBlock(i, j, k, p.block);
      return false;
    });
  }

  serialize(): PickedFlower[] {
    return this.waiting.map((p) => ({ ...p }));
  }

  /**
   * Puts back saved picks of `w`'s grid: each a cell inside it with a cell under it. Anything else (a snapshot from before
   * Task 1.6) starts it empty.
   */
  restore(saved: unknown, w: World): void {
    const slab = w.grid.dims.nx * w.grid.dims.ny;
    const ok = (p: unknown): p is PickedFlower => {
      const q = p as Partial<PickedFlower> | null;
      return typeof q === 'object' && q !== null && Number.isInteger(q.cell) && q.cell! >= slab && q.cell! < w.grid.data.length
        && FLOWER_BLOCKS.has(q.block as number) && typeof q.t === 'number' && Number.isFinite(q.t);
    };
    this.waiting = (Array.isArray(saved) ? saved.filter(ok) : []).map((p) => ({ cell: p.cell, block: p.block, t: p.t })).sort((a, b) => a.t - b.t);
  }

  clear(): void {
    this.waiting = [];
  }
}

