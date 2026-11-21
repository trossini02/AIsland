import type { AgentId } from '../shared/config';
import type { ObjectKind } from '../shared/entities';
import { dist2, type Pos } from '../shared/geometry';
import { CELL } from './voxels';
import type { World } from './world';

/** One build in sight: whose it is, how many blocks, how tall in metres, and the block nearest the viewer. */
export interface BuiltCluster { owner: AgentId; blocks: number; tallM: number; nearest: Pos }

/** YOU SEE lists at most this many builds (Ruling LT): the nearest, so builds never crowd out the food, items and places near. */
export const MAX_BUILD_LINES = 3;
/** Objects made of an agent's own cells that show as themselves (a sandcastle, a chest an agent set down: Task 3.9), not as a build. */
const SHOWN_AS_OBJECTS = new Set<ObjectKind>(['sandcastle', 'chest']);
/** One owner's blocks within this many cells of each other (1 m) are one build, so a gappy or smashed wall is one line. */
const JOIN_CELLS = 4;
const SPAN = 4096;                                              // bucket key radix (cells per bucket side is JOIN_CELLS)

/**
 * The builds with a block within `range` of `from` (Task 1.7): the cells agents built (`cellOwner`), grouped by owner and by
 * nearness (within 1 m of each other). A sandcastle's or a set-down chest's own cells are left out, since it shows as an
 * object. `tallM` is from the bottom of the lowest block to the top of the highest; `nearest` is the group's block nearest
 * `from`. Nearest first.
 */
export function builtClusters(w: World, from: Pos, range: number): BuiltCluster[] {
  const g = w.grid;
  const shown = new Set<number>();
  for (const o of w.objects.values()) {
    if (SHOWN_AS_OBJECTS.has(o.kind) && Array.isArray(o.state.cells)) for (const c of o.state.cells as number[]) shown.add(c);
  }
  // Every owned cell once, by owner and bucket (a bucket is JOIN_CELLS cells a side), so a flood looks only at its neighbours.
  type Cell = { cell: number; i: number; j: number; k: number; owner: AgentId; centre: Pos };
  const buckets = new Map<string, Map<number, Cell[]>>();
  const starts: Cell[] = [];
  for (const [cell, owner] of w.cellOwner) {
    if (shown.has(cell)) continue;
    const [i, j, k] = g.fromIndex(cell);
    const centre = g.centerOf(i, j, k);
    const c: Cell = { cell, i, j, k, owner, centre };
    let mine = buckets.get(owner);
    if (!mine) buckets.set(owner, (mine = new Map()));
    const key = ((Math.floor(i / JOIN_CELLS) * SPAN) + Math.floor(j / JOIN_CELLS)) * SPAN + Math.floor(k / JOIN_CELLS);
    const list = mine.get(key);
    if (list) list.push(c); else mine.set(key, [c]);
    if (dist2(from, centre) <= range) starts.push(c);
  }
  const seen = new Set<number>();
  const out: { cluster: BuiltCluster; d: number }[] = [];
  for (const start of starts) {
    if (seen.has(start.cell)) continue;
    seen.add(start.cell);
    const mine = buckets.get(start.owner)!;
    const stack = [start];
    let blocks = 0, lo = Infinity, hi = -Infinity, best = Infinity, near = start;
    while (stack.length) {
      const c = stack.pop()!;
      blocks++;
      lo = Math.min(lo, c.k);
      hi = Math.max(hi, c.k);
      const d = dist2(from, c.centre);
      if (d < best) { best = d; near = c; }
      const [bi, bj, bk] = [Math.floor(c.i / JOIN_CELLS), Math.floor(c.j / JOIN_CELLS), Math.floor(c.k / JOIN_CELLS)];
      for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (let dk = -1; dk <= 1; dk++) {
        for (const n of mine.get(((bi + di) * SPAN + (bj + dj)) * SPAN + (bk + dk)) ?? []) {
          if (seen.has(n.cell) || Math.abs(n.i - c.i) > JOIN_CELLS || Math.abs(n.j - c.j) > JOIN_CELLS || Math.abs(n.k - c.k) > JOIN_CELLS) continue;
          seen.add(n.cell);
          stack.push(n);
        }
      }
    }
    out.push({ cluster: { owner: start.owner, blocks, tallM: (hi - lo + 1) * CELL, nearest: near.centre }, d: best });
  }
  return out.sort((a, b) => a.d - b.d).map((o) => o.cluster);
}
