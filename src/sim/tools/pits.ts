import { B } from '../../shared/blocks';
import { CELL } from '../voxels';
import type { ToolContext } from './registry';

// Task 1.2 (Rulings LB and LL, reversing Ruling FL): no self-dug pits. In the owner's run Red mined the block under his
// feet 13 times, sank with it into a shaft one voxel wide, more than the 2 m climb limit below its rim, and stayed there
// for 14 island hours.

export const STANDING_ON_IT = "You're standing on that block. Step aside first.";
export const TOO_DEEP = 'Taking that block would leave a hole too deep to climb out of.';

const EPS = 1e-6;

/**
 * Why the agent can't take this block, or null (Ruling LB):
 * - it is the top of the agent's own voxel column, with the agent's feet within a voxel of its top: STANDING_ON_IT;
 * - it is its column's floor (the highest solid block that isn't overhead), and a body standing on that column once it is
 *   gone would have no way out (Ruling LL, NavGrid.hasWayOut: no walk from it gets 4 m away): TOO_DEEP. That catches a
 *   one-column shaft, and also a 2-wide one dug in turns, which "more than the climb limit below every neighbour" misses.
 *   A block that isn't its column's floor (a wall's) needs no check.
 * For the check the block is lifted out of the grid alone (no setBlock, no event) and put back, the walk map with it.
 */
export function pitRefusal(ctx: ToolContext, cell: number): { ok: false; message: string } | null {
  const { world, nav, agent } = ctx;
  const { grid } = world;
  const [i, j, k] = grid.fromIndex(cell);
  const top = grid.dims.h0 + (k + 1) * CELL;
  const [ai, aj] = grid.cellOf(agent.pos.x, agent.pos.y, 0);
  if (ai === i && aj === j && Math.abs(agent.pos.h - top) < CELL) return { ok: false, message: STANDING_ON_IT };
  const { x, y } = grid.centerOf(i, j, 0);
  if (Math.abs(grid.standH(x, y) - top) > EPS) return null;
  const b = grid.data[cell];
  let out = false;
  grid.data[cell] = B.Air;
  try {
    nav.rebuildAround(x, y);
    out = nav.hasWayOut({ x, y });
  } finally {
    grid.data[cell] = b;
    nav.rebuildAround(x, y);
  }
  return out ? null : { ok: false, message: TOO_DEEP };
}
