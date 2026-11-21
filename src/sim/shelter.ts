import { isOverhead, isSolid } from '../shared/blocks';
import type { AgentId } from '../shared/config';
import type { WorldObject } from '../shared/entities';
import { dist2, type Pos, type XY } from '../shared/geometry';
import { DOORWAY_M, INWARD, doorArea, doorOfHome } from './doors';
import { homeArea, inRect } from './law/homes';
import { navCellAt } from './nav';
import { CELL } from './voxels';
import type { World } from './world';
import { WINDOW_SILL_M, type Side } from './worldgen/structures';
import type { Rect } from './worldgen/terrain';

// Buildings as shelter (Task 3.5, Ruling LH): a building is a room behind a door (src/sim/doors.ts). Zombies never come
// into a building that has a door, nor near its doorway; storms don't reach indoors; an agent is safe from zombies only
// inside a closed room whose door is shut. A dead agent comes back to life in its own home (Task 3.4). Used by the
// zombies, the daily events, the beds and death/respawn.

/** A building's inside: its area less one voxel all round, so not its walls or the doorway in them. */
const insideOf = (r: Rect): Rect => ({ x0: r.x0 + CELL, x1: r.x1 - CELL, y0: r.y0 + CELL, y1: r.y1 - CELL });
/** True when the door hung by an agent (Task 3.9) has a room that holds the walk-map cell `cell`. */
const inRoom = (door: WorldObject, cell: number): boolean => Array.isArray(door.state.room) && (door.state.room as number[]).includes(cell);

/**
 * The door whose room holds `p`: a generated door whose building's inside (its area less one voxel) holds it, or a door
 * an agent hung whose room (`state.room`, its walk-map cells while closed) does. Null outdoors, and in a building whose
 * door is gone.
 */
export function roomDoorAt(w: World, p: XY): WorldObject | null {
  let cell: number | null = null;
  for (const door of w.doors()) {
    const area = doorArea(door);
    if (area ? inRect(p, insideOf(area)) : inRoom(door, (cell ??= navCellAt(w, p.x, p.y)))) return door;
  }
  return null;
}

/** Indoors (rain and wind don't reach it): inside a building with a door, or in the room of a door an agent hung. */
export const indoors = (w: World, p: XY): boolean => roomDoorAt(w, p) !== null;

/** Safe from zombies: indoors in a closed room (no hole a body walks through) whose door is shut. */
export function sheltered(w: World, p: XY): boolean {
  const door = roomDoorAt(w, p);
  return door !== null && door.state.closed === true && door.state.open !== true;
}

/** Heights above a floor where a wall would stand between two spots: above every piece of furniture, below a roof. */
const WALL_CHECK_H: readonly number[] = [1.0, 1.5];
/**
 * A zombie's hit on someone indoors (Rulings NC, NE) is checked lower too, in the wall under a window's sill (above every
 * piece of furniture, which stands at most 0.75 m high): a window is glazed, so it is a wall to a hit, while a doorway or a
 * hole a body walks through is open there.
 */
export const HIT_CHECK_H: readonly number[] = [WINDOW_SILL_M - CELL / 2, ...WALL_CHECK_H];

/**
 * True when a solid, non-roof voxel lies on the straight line from `a` to `b` (checked every 0.1 m, both ends included) at
 * any of `heights` above `floorH` (by default 1.0 and 1.5 m): a wall between them. A doorway or a hole a body walks through
 * has none. The one test for "through a wall": beside a bed (beds.ts, the default heights, where a window's opening is
 * kept out by the same-room rule) and a zombie's hit on someone indoors (zombies.ts, HIT_CHECK_H: a window is a wall).
 */
export function wallBetween(w: World, a: XY, b: XY, floorH: number, heights: readonly number[] = WALL_CHECK_H): boolean {
  const steps = Math.ceil(dist2(a, b) / 0.1);
  for (let s = 0; s <= steps; s++) {
    const x = a.x + ((b.x - a.x) * s) / Math.max(1, steps);
    const y = a.y + ((b.y - a.y) * s) / Math.max(1, steps);
    for (const dh of heights) {
      const v = w.grid.get(...w.grid.cellOf(x, y, floorH + dh));
      if (isSolid(v) && !isOverhead(v)) return true;
    }
  }
  return false;
}

/**
 * Where a zombie never goes, open door or shut (Ruling LH): inside any building with a door, walls included; in the closed
 * room of a door an agent hung; and within DOORWAY_M of any door.
 */
export function zombieBarred(w: World, p: XY): boolean {
  let cell: number | null = null;
  for (const door of w.doors()) {
    if (dist2(p, door.pos) <= DOORWAY_M) return true;
    const area = doorArea(door);
    if (area ? inRect(p, area) : door.state.closed === true && inRoom(door, (cell ??= navCellAt(w, p.x, p.y)))) return true;
  }
  return false;
}

const onFloor = (w: World, at: XY): Pos => ({ x: at.x, y: at.y, h: w.grid.standH(at.x, at.y) });

/**
 * How far in from its door a body comes back (Task 3.4): beyond Task 3.5's 1 m opening distance, so it doesn't hold its
 * own door open.
 */
const COMEBACK_IN_M = 1.5;

/** Where a dead agent comes back to life, and how its next observation says so. */
export interface Comeback { words: string; spot(): Pos }

/**
 * The one rule for where a dead agent comes back (Task 3.8 run: indoors, so a zombie waiting at the door can't kill it
 * again before its turn), which drives both the place and the words: its own home on every island (Task 3.4), 1.5 m in
 * from its door, straight in, on the floor; the middle of the home when its door object is gone. Null without a home,
 * and it comes back where it started.
 */
export function comebackPlace(w: World, agentId: AgentId): Comeback | null {
  // The home object's owner: the same source Homes reads (Homes.assign writes it).
  const home = [...w.objects.values()].find((o) => o.kind === 'home' && o.state.owner === agentId);
  if (!home) return null;
  const door = doorOfHome(w, home);
  const inward = door ? INWARD[door.state.side as Side] : undefined;
  const r = homeArea(home);
  const at = door && inward
    ? { x: door.pos.x + inward.x * COMEBACK_IN_M, y: door.pos.y + inward.y * COMEBACK_IN_M }
    : { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 };
  return { words: 'at your home', spot: () => onFloor(w, at) };
}
