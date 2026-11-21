import { isSolid } from '../shared/blocks';
import type { WorldObject } from '../shared/entities';
import { dist2, type XY } from '../shared/geometry';
import { isStunned } from './actionQueue';
import { NAV_CELL, navCellAt, type NavGrid } from './nav';
import { CELL } from './voxels';
import type { World } from './world';
import type { Side } from './worldgen/structures';
import type { Rect } from './worldgen/terrain';

// Doors and rooms (Task 3.5, Ruling LH, P4). A door is an object with no voxels standing in a doorway: it is open while a
// living agent stands within 1 m of it and shut otherwise. Zombies can't open doors and never pass a doorway, open or
// shut. A door's room is what a walk reaches from 1 m inside it without crossing the doorway: closed when it stays within
// the building (or, for a door an agent hung, Task 3.9, when it is small and roofed). Inside a closed room with its door
// shut, an agent is safe from zombies (src/sim/shelter.ts).

/** A door is open while a living agent stands within DOOR_OPEN_M of it across and DOOR_OPEN_DH up or down. */
export const DOOR_OPEN_M = 1.0, DOOR_OPEN_DH = 1.5;
/** The doorway: the walk-map cells whose centres lie within DOORWAY_M of a door. Zombies never come this near a door. */
export const DOORWAY_M = 0.75;
/**
 * A built room (no area, Task 3.9) is closed only if its flood stops at this many walk-map cells or fewer: a roomy 6 m
 * house holds 121 inside its walls (Task 3.2's review: the plan's 64 was too small), so 144, a 6 m square of cells.
 */
export const ROOM_MAX_CELLS = 144;
/** A built room's roof: a solid voxel this far above every reached cell's floor (metres). */
export const ROOF_M = { min: 2.0, max: 4.0 };

/** A door's inward normal, by the wall it is in: a north door's points south (+y), into the building. */
export const INWARD: Readonly<Record<Side, XY>> = { north: { x: 0, y: 1 }, south: { x: 0, y: -1 }, west: { x: 1, y: 0 }, east: { x: -1, y: 0 } };

/** A door's inward normal, or null for one without a known wall. */
export const inwardOf = (door: WorldObject): XY | null => INWARD[door.state.side as Side] ?? null;

/** A generated door's building: its footprint, walls and doorway included (Task 3.2); null for a door an agent hung. */
export function doorArea(door: WorldObject): Rect | null {
  const a = door.state.area as Partial<Rect> | undefined;                   // read every zombie step: no allocation
  return a && typeof a.x0 === 'number' && typeof a.x1 === 'number' && typeof a.y0 === 'number' && typeof a.y1 === 'number' ? (a as Rect) : null;
}

/** The home a door belongs to (Task 3.2: the home of its `state.slot`), or null for a public building's door. */
export function homeOfDoor(w: World, door: WorldObject): WorldObject | null {
  if (door.state.slot === undefined) return null;
  for (const o of w.objects.values()) if (o.kind === 'home' && o.state.slot === door.state.slot) return o;
  return null;
}

/** A home's door (the door of its slot), or null when it is gone (smashed). */
export function doorOfHome(w: World, home: WorldObject): WorldObject | null {
  return w.doors().find((d) => d.state.slot === home.state.slot) ?? null;
}

/**
 * True while an awake agent on its feet stands within DOOR_OPEN_M across and DOOR_OPEN_DH up or down of the door. Ruling
 * NB: a sleeper, or a body knocked down, lying in or by a doorway doesn't hold the door open.
 */
function heldOpen(w: World, door: WorldObject): boolean {
  for (const a of w.agents.values()) {
    if (!a.alive || a.sleep || isStunned(w, a)) continue;
    if (dist2(a.pos, door.pos) <= DOOR_OPEN_M && Math.abs(a.pos.h - door.pos.h) <= DOOR_OPEN_DH) return true;
  }
  return false;
}

/**
 * Opens every door an awake agent on its feet stands by and shuts the others (zombies, sleepers and bodies knocked down
 * don't count: Ruling NB), after everyone has moved. Only a change is sent on (`updateObject`), so the live view and the
 * replays see each opening and shutting once.
 */
export function stepDoors(w: World): void {
  for (const door of w.doors()) {
    const open = heldOpen(w, door);
    if (door.state.open === open) continue;
    door.state.open = open;
    w.updateObject(door);
  }
}

/**
 * A door's room (the algorithm in the plan): a breadth-first flood over the walk map's 4-neighbours, by the walk map's own
 * edge rule (`NavGrid.passable`), from the cell 1 m in from the door along `inward` (or the first a step farther in that
 * isn't in the doorway), never entering the doorway (every cell whose centre lies within DOORWAY_M of the door).
 * - With an `area` (a generated building): closed when no reached cell's centre lies outside it. The flood stops at the
 *   first one that does, so a house with a hole never floods the island.
 * - Without one (a door an agent hung, Task 3.9): closed when the flood stops at ROOM_MAX_CELLS cells or fewer and every
 *   reached cell has a solid voxel between ROOF_M.min and ROOF_M.max above its floor in each of its voxel columns.
 * `cells` are walk-map cell indices (`navCellAt`), as far as the flood got.
 */
export function findRoom(w: World, nav: NavGrid, door: WorldObject, inward: XY, area: Rect | null): { cells: number[]; closed: boolean } {
  const { x0, y0 } = w.grid.dims;
  const nx = nav.nx, ny = nav.ny;
  const centre = (c: number): XY => ({ x: x0 + ((c % nx) + 0.5) * NAV_CELL, y: y0 + (Math.floor(c / nx) + 0.5) * NAV_CELL });
  const doorway = new Set<number>();
  for (let y = door.pos.y - DOORWAY_M - NAV_CELL; y <= door.pos.y + DOORWAY_M + NAV_CELL; y += NAV_CELL) {
    for (let x = door.pos.x - DOORWAY_M - NAV_CELL; x <= door.pos.x + DOORWAY_M + NAV_CELL; x += NAV_CELL) {
      const c = navCellAt(w, x, y);
      if (c >= 0 && dist2(centre(c), door.pos) <= DOORWAY_M) doorway.add(c);
    }
  }
  // The cell 1 m in, or one a step farther in when that lies in the doorway (a door an agent hung, Task 3.9).
  const start = [1, 1.25, 1.5].map((m) => navCellAt(w, door.pos.x + inward.x * m, door.pos.y + inward.y * m)).find((c) => !doorway.has(c)) ?? -1;
  if (start < 0) return { cells: [], closed: false };
  const cells = [start];
  const seen = new Set(cells);
  const inside = (c: number) => { const p = centre(c); return p.x >= area!.x0 && p.x <= area!.x1 && p.y >= area!.y0 && p.y <= area!.y1; };
  for (let n = 0; n < cells.length; n++) {
    const c = cells[n];
    if (area ? !inside(c) : cells.length > ROOM_MAX_CELLS) return { cells, closed: false };
    const i = c % nx, j = (c - i) / nx;
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      if (i + di < 0 || i + di >= nx || j + dj < 0 || j + dj >= ny) continue;
      const b = c + di + nx * dj;
      if (seen.has(b) || doorway.has(b) || !nav.passable(c, b)) continue;
      seen.add(b);
      cells.push(b);
    }
  }
  return { cells, closed: area !== null || cells.every((c) => roofed(w, nav, centre(c))) };
}

/** True when each voxel column of the walk-map cell centred on `p` has a solid voxel ROOF_M above the cell's floor. */
function roofed(w: World, nav: NavGrid, p: XY): boolean {
  const floor = nav.heightAt(p.x, p.y);
  if (floor === null) return false;
  const roofAt = (x: number, y: number): boolean => {
    for (let h = floor + ROOF_M.min + CELL / 2; h < floor + ROOF_M.max; h += CELL) if (isSolid(w.grid.get(...w.grid.cellOf(x, y, h)))) return true;
    return false;
  };
  return [-CELL / 2, CELL / 2].every((dx) => [-CELL / 2, CELL / 2].every((dy) => roofAt(p.x + dx, p.y + dy)));
}

/** What `refreshRooms` last looked at, per island: its block changes and its doors. */
const lastSeen = new WeakMap<World, { changes: number; doors: readonly WorldObject[] }>();

/**
 * Works out every door's room again (`findRoom`) when a block changed or a door came or went since its last call on this
 * island: each door's `state.closed`, and a hung door's `state.room` (its cells while closed, else none). The walk map must
 * already show the edits (the run calls it after a tick's edits are published). Only a change is sent on.
 */
export function refreshRooms(w: World, nav: NavGrid): void {
  const doors = w.doors();
  const was = lastSeen.get(w);
  if (was && was.changes === w.blockChanges && was.doors === doors) return;
  lastSeen.set(w, { changes: w.blockChanges, doors });
  for (const door of doors) {
    const inward = inwardOf(door);
    if (!inward) continue;
    const area = doorArea(door);
    const room = findRoom(w, nav, door, inward, area);
    let changed = door.state.closed !== room.closed;
    door.state.closed = room.closed;
    if (!area) {
      const cells = room.closed ? room.cells : [];
      const had = Array.isArray(door.state.room) ? (door.state.room as number[]) : [];
      if (had.length !== cells.length || had.some((c, n) => c !== cells[n])) {
        door.state.room = cells;
        changed = true;
      }
    }
    if (changed) w.updateObject(door);
  }
}
