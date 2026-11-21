import { B, isOverhead, isSolid } from '../shared/blocks';
import type { AgentBody, WorldObject } from '../shared/entities';
import { dist2, type Pos, type XY } from '../shared/geometry';
import { hostOf } from './law/homes';
import { NAV_CELL, type NavGrid } from './nav';
import { roomDoorAt, wallBetween } from './shelter';
import type { ToolContext } from './tools/registry';
import { CELL } from './voxels';
import { REACH, type World } from './world';

/**
 * The bed the agent sleeps in (Stage 2 Task 2.5), or null when there is none for it:
 * 1. `own`: the bed in the home it lives in, the home of the owner it moved in with (Task 7.7) or else its own;
 * 2. else the nearest bed in nobody's home that no other living sleeper lies in (its partner doesn't count as taking it).
 * Homes are read only through the run's `Homes`, so every island's houses work alike; without it every bed is nobody's.
 */
export function bedFor(ctx: ToolContext): { bed: WorldObject; own: boolean } | null {
  const { world, agent } = ctx;
  const homes = ctx.sys.homes;
  const near = (a: WorldObject, b: WorldObject): number => dist2(agent.pos, a.pos) - dist2(agent.pos, b.pos);
  const beds = [...world.objects.values()].filter((o) => o.kind === 'bed').sort(near);
  if (homes) {
    // The home it moved into first; one with no bed sends it back to its own.
    const host = hostOf(world, homes, agent.id);
    for (const home of [host ? homes.homeOf(host) : null, homes.homeOf(agent.id)]) {
      const own = home ? beds.find((b) => homes.homeAt(b.pos)?.id === home.id) : undefined;
      if (own) return { bed: own, own: true };
    }
  }
  const partner = ctx.sys.relationships?.partnerOf(agent.id) ?? null;
  const taken = (bed: WorldObject): boolean =>
    [...world.agents.values()].some((a) => a.id !== agent.id && a.id !== partner && a.alive && a.sleep?.bed === bed.id);
  const free = beds.find((b) => (homes?.ownerAt(b.pos.x, b.pos.y) ?? null) === null && !taken(b));
  return free ? { bed: free, own: false } : null;
}

/**
 * Where a walk of the agent's starts: a sleeper in a bed from where it gets up (`sleep.getUpAt`, Task 2.5), as the walk
 * cuts its sleep, which stands it there first, and a bed's top has no way off it; anyone else from where it is.
 */
export const walkFrom = (agent: AgentBody): Pos => agent.sleep?.getUpAt ?? agent.pos;

/**
 * Where a sleeper lies in the bed: the bed's own spot, on the top of the bed's highest block there, its mattress (H1). The
 * walk map's standH walks under cloth (an awning, a roof), so it would put the sleeper inside the mattress; only a bed's
 * own cloth is lain on. A bed with no cells of its own lies at standH.
 */
export function bedTop(world: World, bed: WorldObject): Pos {
  const g = world.grid;
  const own = new Set(Array.isArray(bed.state.cells) ? (bed.state.cells as number[]) : []);
  const [i, j] = g.cellOf(bed.pos.x, bed.pos.y, g.dims.h0);
  for (let k = g.dims.nh - 1; k >= 0 && own.size; k--) {
    if (own.has(g.index(i, j, k)) && isSolid(g.get(i, j, k))) return { x: bed.pos.x, y: bed.pos.y, h: g.dims.h0 + (k + 1) * CELL };
  }
  return { x: bed.pos.x, y: bed.pos.y, h: g.standH(bed.pos.x, bed.pos.y) };
}

/** How far from a bed's spot one may stand to lie down in it, a little inside REACH so a walk's end always counts. */
const BESIDE_M = REACH - 0.3;
/** A floor this far above or below the bed's own is another floor (a step, a roof, the ground outside). */
const SAME_FLOOR_M = 0.5;

/**
 * True when a body at `p` is beside `bed` (Task 2.5, review I-1): within reach of it, on its floor, in the same room
 * (Task 3.5: the room of the door the bed stands behind, `roomDoorAt`, when it stands behind one; so the walk to bed goes
 * in through the door) and with no wall between them. A spot 1 m away on the far side of the house's wall, or outside its
 * window, is not beside it.
 */
export function besideBed(world: World, p: Pos, bed: WorldObject): boolean {
  if (dist2(p, bed.pos) > REACH || Math.abs(p.h - bed.pos.h) > SAME_FLOOR_M) return false;
  const room = roomDoorAt(world, bed.pos);
  if (room && roomDoorAt(world, p) !== room) return false;
  return !wallBetween(world, p, bed.pos, bed.pos.h);
}

/**
 * Where to walk to lie down in `bed` from `from`: the open walk-map spot nearest the bed that a walk from `from` gets to
 * and that is beside it (besideBed), so the walk ends inside its building; null when there is none. Every voxel column
 * of the spot's walk-map cell is on the bed's floor: a cell holding only the bed's head (no wall) is open at the
 * headboard's height, and a walk there ends up on the bed (Task 3.4: homes 6 and 10 of a ten-house Full island).
 */
export function bedside(world: World, nav: NavGrid, from: XY, bed: WorldObject): Pos | null {
  const onFloor = (at: XY): boolean => [-CELL / 2, CELL / 2].every((dx) => [-CELL / 2, CELL / 2]
    .every((dy) => Math.abs(world.grid.standH(at.x + dx, at.y + dy) - bed.pos.h) <= SAME_FLOOR_M));
  const ok = (at: XY): boolean =>
    dist2(at, bed.pos) <= BESIDE_M && onFloor(at) && besideBed(world, { ...at, h: world.grid.standH(at.x, at.y) }, bed);
  return nav.nearestOpen(bedTop(world, bed), from, ok, BESIDE_M + NAV_CELL);   // no spot farther can be beside it
}

/** How well one sleeps on a ground: the share of a bed's rest (a bed is 1), and the words after "on". */
export interface GroundRest { rest: number; on: string }
const SOFT = 0.5, SAND = 0.7, HARD = 0.25;
/**
 * Ruling MD (the owner, 2026-11-18): sleeping off a bed rests as a share of a bed's rate, by what the sleeper lies on: grass
 * and other soft ground (dirt, a path, the running track) and a wooden floor half, sand 70%, rock and other hard ground
 * (stone, gravel, stone brick, cave rock) and snow a quarter. Keyed by block id; any other block is GROUND_REST_DEFAULT.
 */
export const GROUND_REST: Readonly<Partial<Record<number, GroundRest>>> = {
  [B.Grass]: { rest: SOFT, on: 'the grass' },
  [B.Dirt]: { rest: SOFT, on: 'the dirt' },
  [B.Path]: { rest: SOFT, on: 'the path' },
  [B.Track]: { rest: SOFT, on: 'the running track' },
  [B.TrackLine]: { rest: SOFT, on: 'the running track' },
  [B.Planks]: { rest: SOFT, on: 'the wooden floor' },
  [B.Log]: { rest: SOFT, on: 'the wood' },
  [B.Sand]: { rest: SAND, on: 'the sand' },
  [B.Stone]: { rest: HARD, on: 'the stone' },
  [B.Rock]: { rest: HARD, on: 'the rock' },
  [B.CaveRock]: { rest: HARD, on: 'the rock' },
  [B.Gravel]: { rest: HARD, on: 'the gravel' },
  [B.StoneBrick]: { rest: HARD, on: 'the stone floor' },
  [B.Snow]: { rest: HARD, on: 'the snow' },
};
export const GROUND_REST_DEFAULT: GroundRest = { rest: SOFT, on: 'the ground' };

/** The block a body at `pos` lies or stands on: the highest solid, non-overhead cell whose top is at its feet or below. */
export function groundUnder(world: World, pos: Pos): number {
  const [i, j, k0] = world.grid.cellOf(pos.x, pos.y, pos.h + 0.01);
  for (let k = k0 - 1; k >= 0; k--) {
    const b = world.grid.get(i, j, k);
    if (isSolid(b) && !isOverhead(b)) return b;
  }
  return B.Air;
}

/** How well one sleeps on the ground at `pos` (Ruling MD). */
export const groundRest = (world: World, pos: Pos): GroundRest => GROUND_REST[groundUnder(world, pos)] ?? GROUND_REST_DEFAULT;

/** The share of a bed's rest the sleeper gets now: 1 in a bed, else its ground's (Ruling MD). */
export function restShare(world: World, agent: AgentBody): number {
  return agent.sleep?.bed ? 1 : groundRest(world, agent.pos).rest;
}
