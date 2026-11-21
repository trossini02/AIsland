import type { WorldObject } from '../shared/entities';
import { dist2, type Pos, type XY } from '../shared/geometry';
import { doorArea } from './doors';
import { homeArea, homeObjectAt } from './law/homes';
import { navCellCentre } from './nav';
import { roomDoorAt, wallBetween } from './shelter';
import { REACH, type World } from './world';

// What an agent's hands reach (Task 3.7, Ruling NV): an object within reach and in the same room, so nobody reaches
// through a wall, into a room or out of one. The chest tools, smash, YOU SEE and examine all go by it.

/** How close to an object's use spot (`useSpot`) a walk has to end when the spot is a step from the object. */
export const SPOT_SLACK = 0.75;
const EPS = 1e-6;

/**
 * The room a spot is in: the door whose room holds it (shelter.ts `roomDoorAt`: a building with a door, or the room of a
 * door an agent hung), or else the home whose inside holds it (a home whose door is gone, or a version-1 Big home, which
 * has no door object); null outdoors, in a doorway or in a wall.
 */
export function roomAt(w: World, p: XY): WorldObject | null {
  return roomDoorAt(w, p) ?? homeObjectAt(w, p);
}

const sameRoom = (a: WorldObject | null, b: WorldObject | null): boolean => (a?.id ?? null) === (b?.id ?? null);

/**
 * Within reach of the object, and in its room (Ruling NV): nobody reaches into a chest, or smashes a bed, through a wall,
 * nor out of a room to something outside it. A door is reached from either side of its doorway: from its own room or from
 * outdoors. Anything else also needs no wall on the line to it (Ruling OE: the shared `wallBetween` ray, from the higher of
 * the two floors, so a building whose door is gone, and so has no room, still keeps hands out through its walls, and a
 * thing downhill is still in reach). What a chest holds shows only from here (spec §3.4: next to it), in YOU SEE and
 * examine as in the chest tools.
 */
export function canReach(w: World, from: Pos, o: WorldObject): boolean {
  if (dist2(from, o.pos) > o.radius + REACH) return false;
  const here = roomAt(w, from);
  if (o.kind === 'door') return here === null || here.id === o.id;
  return sameRoom(here, roomAt(w, o.pos)) && !wallBetween(w, from, o.pos, Math.max(from.h, o.pos.h));
}

/** A room's middle: its building's (a generated door's area, or a home's footprint), or that of a hung door's room cells. */
function middleOf(w: World, room: WorldObject): XY | null {
  const area = room.kind === 'home' ? homeArea(room) : doorArea(room);
  if (area) return { x: (area.x0 + area.x1) / 2, y: (area.y0 + area.y1) / 2 };
  const cells = Array.isArray(room.state.room) ? (room.state.room as number[]).map((c) => navCellCentre(w, c)) : [];
  if (!cells.length) return null;
  return { x: cells.reduce((s, p) => s + p.x, 0) / cells.length, y: cells.reduce((s, p) => s + p.y, 0) / cells.length };
}

/** A step of `m` metres from `from` towards `to` (at most as far as `to`), or away from it when `m` is negative. */
function stepFrom(from: XY, to: XY, m: number): XY {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const d = Math.hypot(dx, dy);
  const k = d > EPS ? (m > 0 ? Math.min(m, d) : m) / d : 0;
  return { x: from.x + dx * k, y: from.y + dy * k };
}

/**
 * Where an agent at `from` stands to use an object it can't reach yet, and how near that spot its walk has to end (Ruling
 * NV): a step from the object towards the middle of its room, so the walk goes in by the door. For an object outdoors
 * that the agent is within reach of from inside a room (through the wall): a step from it away from the middle of that
 * room, so the walk goes out by the door rather than end where it began (`outdoorsBeside`: never into the next house). A
 * door, or anything else outdoors: within reach of it (a walk from farther off goes out by the door on its way, and ends
 * outside).
 */
export function useSpot(w: World, from: XY, o: WorldObject): { at: XY; slack: number } {
  const plain = { at: o.pos, slack: o.radius + REACH };
  if (o.kind === 'door') return plain;
  const there = roomAt(w, o.pos);
  const mid = there ? middleOf(w, there) : null;
  if (mid) return { at: stepFrom(o.pos, mid, 1), slack: SPOT_SLACK };
  const here = !there && dist2(from, o.pos) <= o.radius + REACH ? roomAt(w, from) : null;
  const away = here ? middleOf(w, here) : null;
  const at = away ? outdoorsBeside(w, o, away) : null;
  return at ? { at, slack: SPOT_SLACK } : plain;
}

/** A step's eight directions round an object (unit vectors, north first). */
const ROUND = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => ({ x: Math.sin((n * Math.PI) / 4), y: Math.cos((n * Math.PI) / 4) }));

/**
 * The spot a step from the outdoor object `o` that an agent reaching through a wall from a room whose middle is `away`
 * walks to: away from that middle. When that step falls inside another room (the next house, on the Classic island 1.5 m
 * off: H2 fix round 1, where the walk went into it, could be logged trespassing there, and still didn't reach), a step
 * away from that room's middle instead, else the first step round the object that is outdoors with no wall between it and
 * the object; null if none is.
 */
function outdoorsBeside(w: World, o: WorldObject, away: XY): XY | null {
  const first = stepFrom(o.pos, away, -1);
  const inside = roomAt(w, first);
  if (!inside) return first;
  const other = middleOf(w, inside);
  const tries = [...(other ? [stepFrom(o.pos, other, -1)] : []), ...ROUND.map((d) => ({ x: o.pos.x + d.x, y: o.pos.y + d.y }))];
  return tries.find((p) => roomAt(w, p) === null && canReach(w, { ...p, h: w.floorH(p.x, p.y) }, o)) ?? null;
}
