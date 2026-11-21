import { isSolid } from '../../../shared/blocks';
import type { XY } from '../../../shared/geometry';
import { CELL, type VoxelGrid } from '../../../sim/voxels';

/** The turns tried, in order: the facing itself, then a little either way, then further, then right round (degrees). */
const TURNS = [0, 45, -45, 90, -90, 135, -135, 180];
/** The strip a lying body takes: this wide (metres), from just over the floor to the top of its chest. */
const HALF_WIDTH = 0.25, LOW = 0.05, HIGH = 0.45;
/**
 * Task 5.9: floor under the strip is a solid block whose top is at most this far (metres) under the floor the body lies on,
 * so a step down of one block counts and a ledge or water does not.
 */
const FLOOR_REACH = 0.3;
/** Task 5.9: how close (metres) the middle line of a lying body may come to another body (both bodies' half widths and a little). */
const BODY_GAP = 0.45;
/** What a way must have, best first: no wall, floor all along, no other body; then no wall and no body; then no wall alone. */
const RULES = [{ floor: true, bodies: true }, { floor: false, bodies: true }, { floor: false, bodies: false }] as const;

/**
 * Which way a body lying at (x, y) on a floor at height h (asleep, dead or knocked down, Task 5.4) can lie without going
 * through a wall: it lies on its back with its feet where it stands and its head `length` metres back, opposite the way it
 * faces. Tried in turn: the facing, then ±45°, ±90°, ±135° and 180°; the first whose strip (0.5 m wide, from the feet to
 * `length` back, 0.05 to 0.45 m above h) holds no solid block wins. Task 5.9: the first that also has floor under its whole
 * length (so the head never lies over a ledge or water) and keeps 0.45 m from every point in `avoid` (other bodies: where
 * they stand, or points along a body lying there) wins over it; failing that, one clear of walls and bodies; then one clear
 * of walls. Boxed in on every side, it keeps its facing. Bearings in degrees, 0 = north (−y), 90 = east.
 */
export function lieHeading(
  grid: Pick<VoxelGrid, 'dims' | 'get'>, x: number, y: number, h: number, facing: number, length = 1.85, avoid: readonly XY[] = [],
): number {
  for (const rules of RULES) {
    for (const turn of TURNS) {
      const heading = (((facing + turn) % 360) + 360) % 360;
      if (stripClear(grid, x, y, h, heading, length, rules.floor, rules.bodies ? avoid : [])) return heading;
    }
  }
  return facing;
}

/** True when nothing solid is in the strip a body lying along `heading` takes (and, as asked, floor is under it and no body near it). */
function stripClear(
  grid: Pick<VoxelGrid, 'dims' | 'get'>, x: number, y: number, h: number, heading: number, length: number, floor: boolean, avoid: readonly XY[],
): boolean {
  const { x0, y0, h0 } = grid.dims;
  const r = (heading * Math.PI) / 180;
  const bx = -Math.sin(r), by = Math.cos(r);                         // back from the feet: the opposite of the facing
  const sx = by, sy = -bx;                                            // across the body
  const k0 = Math.floor((h + LOW - h0) / CELL), k1 = Math.floor((h + HIGH - h0) / CELL);
  const f0 = Math.floor((h - FLOOR_REACH - h0) / CELL), f1 = Math.floor((h - 0.01 - h0) / CELL);
  // Every half block along it and across it, its far end and its edges included.
  const along = Math.ceil(length / (CELL / 2)), across = Math.ceil((2 * HALF_WIDTH) / (CELL / 2));
  for (let a = 0; a <= along; a++) {
    const d = (length * a) / along;
    const mx = x + bx * d, my = y + by * d;                           // on its middle line
    if (floor) {
      const i = Math.floor((mx - x0) / CELL), j = Math.floor((my - y0) / CELL);
      let found = false;
      for (let k = f1; k >= f0 && !found; k--) found = isSolid(grid.get(i, j, k));
      if (!found) return false;
    }
    for (const p of avoid) if (Math.hypot(mx - p.x, my - p.y) < BODY_GAP) return false;
    for (let c = 0; c <= across; c++) {
      const w = -HALF_WIDTH + (2 * HALF_WIDTH * c) / across;
      const px = mx + sx * w, py = my + sy * w;
      const i = Math.floor((px - x0) / CELL), j = Math.floor((py - y0) / CELL);
      for (let k = k0; k <= k1; k++) if (isSolid(grid.get(i, j, k))) return false;
    }
  }
  return true;
}
