import { B, BLOCKS, isLiquid } from '../../shared/blocks';
import { dist2, dist3, type Pos, type XY } from '../../shared/geometry';
import { walkFrom } from '../beds';
import { ownerOfCell } from '../law/crimes';
import { NAV_CELL, navCellAt } from '../nav';
import { CELL } from '../voxels';
import type { World } from '../world';
import type { Rect } from '../worldgen/terrain';
import { LOWEST_K, MINE, REACH_H, WORK_REACH, blockRefusal, standingOn } from './gatherRules';
import { pitRefusal } from './pits';
import type { ToolContext } from './registry';
import { centreOf } from './vandal';

// Task 1.5: which block `mine` takes when it is given a place, a thing, or a spot whose top is no stone. In the owner's
// 5-agent run "mine at cave" took the grass of the cave's mouth (116 of 179 mining tries failed). Review Focus 3: it takes
// nature's blocks only (beside a spot, the agent's own too: Ruling LP), so no vandalism by accident; never one something
// needs, someone stands on, or whose removal would trap anyone; and only one the agent can walk to and reach.

export const NO_BARE_ROCK = (r: number, where: string): string => `There's no bare stone or rock within ${r} m of ${where}.`;

/** At most this many candidates, nearest first, get the full checks (what needs the block, who stands on it, a trap, a stand). */
const MAX_CHECKED = 30;
/** A walk to a stand is searched within a box round the agent and the block (or the search), this much wider all round. */
const WALK_PAD = 16;
/**
 * A block that is its column's floor counts as this much farther, in metres (fix round 1, MINOR 2): a wall or a side about
 * as near is taken first, so agents mining at one place don't dig a dip in the ground there (the cave's mouth).
 */
const FLOOR_EXTRA = 1;
/**
 * Walks to a stand that fail are searched at most this often (fix round 1, MINOR 8): for one block, and for one search
 * over many. A failed walk searches its whole box, so a block shut away from the agent costs at most a few of them.
 */
const FAILED_WALKS = { block: 4, search: 12 } as const;
const EPS = 1e-6;
/** From a walk-map cell's centre to the centres of its four voxel columns. */
const COLUMNS: [dx: number, dy: number][] = [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([a, b]) => [(a * NAV_CELL) / 4, (b * NAV_CELL) / 4]);

/** By block id: 1 for a block a face can be open to, neither solid nor liquid (air, a flower). */
const OPEN = new Uint8Array(256);
/** By block id: 1 for a block a body stands on (solid, not overhead), as VoxelGrid.standH and floorCell read the floor. */
const FLOOR = new Uint8Array(256);
/** By block id: 1 for a liquid. */
const LIQUID = new Uint8Array(256);
for (const b of BLOCKS) {
  OPEN[b.id] = b.solid || b.liquid ? 0 : 1;
  FLOOR[b.id] = b.solid && !b.overhead ? 1 : 0;
  LIQUID[b.id] = b.liquid ? 1 : 0;
}
const [AIR, WATER] = [B.Air, B.Water];

/** Whether the block has an open side: a face neighbour in the grid that is neither solid nor liquid (or the sky over the grid). */
export function openSide(w: World, cell: number): boolean {
  const { data, dims: { nx, ny, nh } } = w.grid;
  const slab = nx * ny;
  const k = Math.floor(cell / slab);
  const j = Math.floor((cell - k * slab) / nx);
  const i = cell - k * slab - j * nx;
  return k + 1 >= nh || OPEN[data[cell + slab]] === 1 || (k > 0 && OPEN[data[cell - slab]] === 1)
    || (i + 1 < nx && OPEN[data[cell + 1]] === 1) || (i > 0 && OPEN[data[cell - 1]] === 1)
    || (j + 1 < ny && OPEN[data[cell + nx]] === 1) || (j > 0 && OPEN[data[cell - nx]] === 1);
}

/** Under water, as dig and mine have always read it: water right on top of the block, or its column under the sea. */
export function underWater(w: World, cell: number): boolean {
  const c = centreOf(w, cell);
  const above = cell + w.grid.dims.nx * w.grid.dims.ny;
  return w.isSea(c.x, c.y) || (above < w.grid.data.length && isLiquid(w.grid.data[above]));
}

/** A box round two spots, `pad` metres wider all round. */
const boxAround = (a: XY, b: XY, pad: number): Rect => ({
  x0: Math.min(a.x, b.x) - pad, y0: Math.min(a.y, b.y) - pad, x1: Math.max(a.x, b.x) + pad, y1: Math.max(a.y, b.y) + pad,
});

/** Whether a block whose centre is at height `h` is within reach of feet at `feet` (REACH_H). */
const reachesUpDown = (h: number, feet: number): boolean => h >= feet - REACH_H.down - EPS && h <= feet + REACH_H.up + EPS;

/**
 * Where the agent can stand to work the block: the centre of a walk-map cell, at the cell's height, that
 * - holds none of the block's own column (a body there would stand on the block, or under it);
 * - has no water in any of its four voxel columns;
 * - lies within WORK_REACH of the block's centre, with the block in reach up and down (REACH_H) from the cell's height
 *   and from the floor of the voxel column a body ends on at its centre (a cell stands at its highest column);
 * - a walk from the agent reaches (NavGrid.findPath, kept to `box`): so it is not blocked either.
 * The one nearest the agent, or null. `search` keeps, by walk-map cell, which walks were found, for a search over many
 * blocks, and how many failed: past FAILED_WALKS no more are searched.
 */
export function standFor(ctx: ToolContext, cell: number, box?: Rect, search: WalkSearch = { walks: new Map(), failed: 0 }): Pos | null {
  const { world: w, nav, agent } = ctx;
  const { x0, y0 } = w.grid.dims;
  const c = centreOf(w, cell);
  const own = navCellAt(w, c.x, c.y);
  const from = walkFrom(agent);                                     // a sleeper in a bed walks from where it gets up
  const within = box ?? boxAround(from, c, WORK_REACH + WALK_PAD);
  const stands: { at: Pos; d: number; n: number }[] = [];
  const [i0, i1] = [Math.floor((c.x - WORK_REACH - x0) / NAV_CELL), Math.floor((c.x + WORK_REACH - x0) / NAV_CELL)];
  const [j0, j1] = [Math.floor((c.y - WORK_REACH - y0) / NAV_CELL), Math.floor((c.y + WORK_REACH - y0) / NAV_CELL)];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const p = { x: x0 + (i + 0.5) * NAV_CELL, y: y0 + (j + 0.5) * NAV_CELL };
      const n = navCellAt(w, p.x, p.y);
      if (n < 0 || n === own || dist2(p, c) > WORK_REACH + EPS) continue;
      const h = nav.heightAt(p.x, p.y);
      if (h === null) continue;
      if (COLUMNS.some(([dx, dy]) => w.isWater(p.x + dx, p.y + dy))) continue;
      if (!reachesUpDown(c.h, h) || !reachesUpDown(c.h, w.grid.floorBelow(p.x, p.y, h))) continue;
      stands.push({ at: { ...p, h }, d: dist2(from, p), n });
    }
  }
  stands.sort((a, b) => a.d - b.d || a.n - b.n);
  let failed = 0;
  for (const s of stands) {
    let walked = search.walks.get(s.n);
    if (walked === undefined) {
      if (failed >= FAILED_WALKS.block || search.failed >= FAILED_WALKS.search) return null;
      walked = nav.findPath(from, s.at, within)?.reached ?? false;
      search.walks.set(s.n, walked);
      if (!walked) [failed, search.failed] = [failed + 1, search.failed + 1];
    }
    if (walked) return s.at;
  }
  return null;
}

/** What one search for stands has found so far: by walk-map cell, whether the walk there was found; and how many weren't. */
export interface WalkSearch { walks: Map<number, boolean>; failed: number }

/**
 * The block `mine` takes near a spot: of stone, rock, cave rock or stone brick (MINE.gives), in a column within `radius`
 * of `near`, above the lowest layers, with an open side, not under water, and nature's (ownerOfCell); when not
 * `natureOnly` (beside a spot named as x,y), the agent's own built ones too, but never anyone else's (Ruling LP: only a
 * block named itself is taken from someone).
 * Nearest the agent first (a column's floor FLOOR_EXTRA farther), then nearest `near`, then by cell. The first that passes
 * blockRefusal (the track, what an object needs), standingOn and pitRefusal (no trap), and has a stand (standFor) is
 * taken, with that stand. At most MAX_CHECKED candidates get these checks; null when none of them passes.
 */
export function mineableNear(ctx: ToolContext, near: XY, radius: number, natureOnly: boolean): { cell: number; stand: Pos } | null {
  const { world: w, agent } = ctx;
  const { grid } = w;
  const { data, dims: { nx, ny, nh, h0 } } = grid;
  const slab = nx * ny;
  const takes = new Uint8Array(256);
  for (const b of Object.keys(MINE.gives)) takes[Number(b)] = 1;
  const [a0, b0] = grid.cellOf(near.x - radius, near.y - radius, 0);
  const [a1, b1] = grid.cellOf(near.x + radius, near.y + radius, 0);
  const [i0, j0, i1, j1] = [Math.max(0, a0), Math.max(0, b0), Math.min(nx - 1, a1), Math.min(ny - 1, b1)];
  // The lowest open layer of each column round the search (nh when it has none): below it, and below its neighbours',
  // nothing has an open side, so the deep ground is never looked at block by block.
  const [li, lj] = [Math.max(0, i0 - 1), Math.max(0, j0 - 1)];
  const lw = Math.min(nx - 1, i1 + 1) - li + 1;
  const low = new Int32Array(lw * (Math.min(ny - 1, j1 + 1) - lj + 1));
  for (let j = lj; j <= Math.min(ny - 1, j1 + 1); j++) {
    for (let i = li; i < li + lw; i++) {
      let k = 0;
      for (let cell = i + nx * j; k < nh && OPEN[data[cell]] !== 1; k++) cell += slab;
      low[i - li + lw * (j - lj)] = k;
    }
  }
  const lowAt = (i: number, j: number): number => (i < 0 || i >= nx || j < 0 || j >= ny ? nh + 1 : low[i - li + lw * (j - lj)]);
  const found: { cell: number; d: number; e: number }[] = [];
  const start = walkFrom(agent);                                     // a sleeper in a bed: from where it gets up (H1 fix round)
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const col = grid.centerOf(i, j, 0);
      if (dist2(col, near) > radius + EPS) continue;
      // Its bare blocks with nothing liquid on top, from the lowest layer that can have an open side.
      const from = Math.max(LOWEST_K + 1, Math.min(lowAt(i, j) - 1, lowAt(i + 1, j), lowAt(i - 1, j), lowAt(i, j + 1), lowAt(i, j - 1)));
      const here: number[] = [];
      for (let k = from, cell = grid.index(i, j, k); k < nh; k++, cell += slab) {
        const b = data[cell];
        if (takes[b] === 1 && openSide(w, cell) && !(k + 1 < nh && LIQUID[data[cell + slab]] === 1)) here.push(k);
      }
      if (!here.length) continue;
      // Its highest block and its floor (the highest a body stands on, as standH reads it), from the top down.
      let topK = -1;
      let floorK = -1;
      for (let k = nh - 1, cell = grid.index(i, j, k); k >= 0 && floorK < 0; k--, cell -= slab) {
        if (topK < 0 && data[cell] !== AIR) topK = k;
        if (FLOOR[data[cell]] === 1) floorK = k;
      }
      // Under the sea, as World.isSea reads it: no water on top, and the floor below sea level.
      if (data[grid.index(i, j, topK)] !== WATER && h0 + (floorK + 1) * CELL < 0) continue;
      for (const k of here) {
        const cell = grid.index(i, j, k);
        const owner = ownerOfCell(w, cell);
        if (owner !== 'nature' && (natureOnly || owner !== agent.id)) continue;
        const c = { x: col.x, y: col.y, h: h0 + (k + 0.5) * CELL };
        found.push({ cell, d: dist3(start, c) + (k === floorK ? FLOOR_EXTRA : 0), e: dist2(c, near) });
      }
    }
  }
  found.sort((a, b) => a.d - b.d || a.e - b.e || a.cell - b.cell);
  const box = boxAround(start, near, radius + WORK_REACH + WALK_PAD);
  const search: WalkSearch = { walks: new Map(), failed: 0 };
  for (const { cell } of found.slice(0, MAX_CHECKED)) {
    if (blockRefusal(w, cell, MINE) ?? standingOn(ctx, cell) ?? pitRefusal(ctx, cell)) continue;
    const stand = standFor(ctx, cell, box, search);
    if (stand) return { cell, stand };
  }
  return null;
}
