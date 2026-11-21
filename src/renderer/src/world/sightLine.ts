import { B, isSolid } from '../../../shared/blocks';
import { CELL, type VoxelGrid } from '../../../sim/voxels';

/**
 * Whether a name tag is out of sight (Task 8.1, a deferred minor from Task 1.27): tags are drawn over the canvas, so without
 * this an agent inside the house showed its name floating over the roof. A tag hides when a wall, a roof, rock or the
 * ground stands between the camera and the agent's head. Leaves and bushes don't hide it (light comes through a canopy, and
 * an agent among trees would lose its tag at every step), nor do water, flowers or the air.
 */
const SEE_THROUGH = new Set<number>([B.Leaves, B.PalmLeaves, B.Bush]);
const blocks = (b: number): boolean => isSolid(b) && !SEE_THROUGH.has(b);

interface Point { x: number; y: number; z: number }

/**
 * True if a block that hides things lies on the straight line from `from` (the camera) to `to` (over a head), both in
 * three.js metres. It walks the grid cell by cell along the line (Amanatides and Woo), so it costs a few hundred cell reads
 * at most, never a ray cast against the island's meshes. The camera's own cell and the head's are not looked at. A cell
 * `ignore` gives true for hides nothing (Task 5.8: a roof that is cut, so a tag inside its house shows).
 */
export function lineBlocked(
  grid: Pick<VoxelGrid, 'dims' | 'get'>, from: Point, to: Point, ignore?: (i: number, j: number, k: number) => boolean,
): boolean {
  const { x0, y0, h0 } = grid.dims;
  const px = (from.x - x0) / CELL, py = (from.y - h0) / CELL, pz = (from.z - y0) / CELL;
  const dx = (to.x - x0) / CELL - px, dy = (to.y - h0) / CELL - py, dz = (to.z - y0) / CELL - pz;
  let i = Math.floor(px), k = Math.floor(py), j = Math.floor(pz);
  const ei = Math.floor(px + dx), ek = Math.floor(py + dy), ej = Math.floor(pz + dz);
  const si = Math.sign(dx), sk = Math.sign(dy), sj = Math.sign(dz);
  // How far along the line (0..1) the next cell boundary is on each axis, and how far apart those boundaries are.
  const next = (p: number, c: number, s: number, d: number): number => (s === 0 ? Infinity : ((s > 0 ? c + 1 : c) - p) / d);
  let ti = next(px, i, si, dx), tk = next(py, k, sk, dy), tj = next(pz, j, sj, dz);
  const di = si === 0 ? Infinity : si / dx, dk = sk === 0 ? Infinity : sk / dy, dj = sj === 0 ? Infinity : sj / dz;
  for (;;) {
    if (ti <= tk && ti <= tj) { if (ti > 1) return false; i += si; ti += di; }
    else if (tk <= tj) { if (tk > 1) return false; k += sk; tk += dk; }
    else { if (tj > 1) return false; j += sj; tj += dj; }
    if (i === ei && k === ek && j === ej) return false;
    if (blocks(grid.get(i, j, k)) && !ignore?.(i, j, k)) return true;
  }
}

/**
 * One tag's sight, looked at every so often: it changes between seen and hidden only when two looks in a row agree, so a
 * tag at a doorway or a wall's edge doesn't flicker. `look` takes whether the line is blocked and gives whether to hide.
 */
export class TagSight {
  private hidden = false;
  private last = false;

  look(blocked: boolean): boolean {
    if (blocked === this.last) this.hidden = blocked;
    this.last = blocked;
    return this.hidden;
  }
}
