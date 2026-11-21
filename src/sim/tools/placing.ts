import { B, isSolid } from '../../shared/blocks';
import type { AgentId } from '../../shared/config';
import type { Item, WorldObject } from '../../shared/entities';
import { dist2, type Pos, type XY } from '../../shared/geometry';
import { DOORWAY_M, INWARD, doorOfHome, findRoom } from '../doors';
import { homeArea, hostOf, inRect } from '../law/homes';
import { release } from '../law/ownership';
import { navCellAt, navCellCentre } from '../nav';
import { CELL } from '../voxels';
import type { World } from '../world';
import { doorAlong, doorSpec, houseSlots } from '../worldgen/houses';
import type { ObjectSpec, Side } from '../worldgen/structures';
import type { Rect } from '../worldgen/terrain';
import { buildRefusal, edit } from './craft';
import { PLACE_REACH, walkThen } from './hands';
import type { ToolContext, ToolResult } from './registry';

// Task 3.9: what place_block does with a door or a chest an agent made. A door is hung in a doorway of the agent's own
// build (or in its own home's doorway, once its door was smashed): an object with no voxels, whose room (Task 3.5's
// findRoom) keeps zombies out while it is shut. A chest is set down on the ground: planks with a log lid, the maker's
// cells, and the maker's chest (law/homes.ts chestOwner reads `state.owner`).

/** A doorway's walls stand from its floor to at least this high, and its lintel lies between this and LINTEL_TOP (metres). */
const DOOR_H = 2.0;
const LINTEL_TOP = 3.0;
/** The most a doorway's jambs stand from its middle, so its opening is at most 1.5 m wide; and at least 0.5 m wide. */
const JAMB_M = 0.75;
const MIN_GAP_M = 0.5;
/** No door is hung within this distance of another; the agent's own home's doorway is found within it too (or in the home). */
const DOOR_GAP_M = 1.0;

const NOT_DOORWAY = "That isn't a doorway in something you built: it needs your walls on both sides and a block above it, at least 2 m up.";
const NO_WAY_THROUGH: ToolResult = { ok: false, message: 'Nobody could walk through that doorway.' };
const DOOR_THERE: ToolResult = { ok: false, message: "There's already a door there." };
const ZOMBIE_THERE: ToolResult = { ok: false, message: 'A zombie is in the way.' };
const NOT_GROUND: ToolResult = { ok: false, message: "A chest can't stand there: it needs dry, open, level ground." };
const WHERE = 'Say where: x,y coordinates, a place name or an id.';

/** Where `raw` names (x,y, a place or a thing; never a person), or the refusal. */
function spotOf(ctx: ToolContext, raw: string): XY | ToolResult {
  const t = ctx.world.resolveTarget(raw, ctx.agent.pos, ctx.agent.id, hostOf(ctx.world, ctx.sys.homes, ctx.agent.id));
  if (t.kind === 'error') return { ok: false, message: t.message };
  if (t.kind === 'agent') return { ok: false, message: WHERE };
  return t.at;
}

/** The voxel layer just above a floor at `floor` metres. */
const layerOver = (w: World, floor: number): number => Math.round((floor - w.grid.dims.h0) / CELL);

/** The axis a wall runs along; a voxel column (i, j) is (a, b) with `a` along it and `b` across it. */
type Along = 'x' | 'y';
const columnAt = (along: Along, a: number, b: number): [number, number] => (along === 'x' ? [a, b] : [b, a]);

/** A doorway found in the agent's own build: where its door hangs, and the axis its wall runs along. */
interface Doorway { pos: Pos; along: Along }

/**
 * The doorway at `p` in what the agent built (rules 2 and 3), or null. Along one axis, from p's voxel column (or the one
 * either side of it across the wall, nearest first), the first column on each side that isn't open from the floor to
 * DOOR_H is a jamb: the agent's own blocks all the way up, at most JAMB_M from the opening's middle, and a wall's end, open
 * on one side across the wall (so the space between two side walls of a narrow room is no doorway). The opening is at
 * least MIN_GAP_M wide, and over its middle the agent owns a block between DOOR_H and LINTEL_TOP (a lintel). The door hangs
 * in the middle of the opening, on the wall's line, at the floor. (The brief's probe at 0.75 m either side of the walk-map
 * cell's centre misses the jambs of a 1 m doorway on the walk map's lines, the shape a wall built at x,y spots leaves.)
 */
function builtDoorway(ctx: ToolContext, p: XY, floor: number): Doorway | null {
  const { world: w, agent } = ctx;
  const g = w.grid;
  const k0 = layerOver(w, floor);
  const [doorTop, lintelTop] = [k0 + DOOR_H / CELL, k0 + LINTEL_TOP / CELL];
  const own = (i: number, j: number, k: number): boolean => isSolid(g.get(i, j, k)) && w.cellOwner.get(g.index(i, j, k)) === agent.id;
  const open = (i: number, j: number): boolean => { for (let k = k0; k < doorTop; k++) if (isSolid(g.get(i, j, k))) return false; return true; };
  const ownWall = (i: number, j: number): boolean => { for (let k = k0; k < doorTop; k++) if (!own(i, j, k)) return false; return true; };
  const lintel = (i: number, j: number): boolean => { for (let k = doorTop; k < lintelTop; k++) if (own(i, j, k)) return true; return false; };
  const reach = Math.round((2 * JAMB_M) / CELL);
  const [pi, pj] = g.cellOf(p.x, p.y, floor);
  for (const along of ['x', 'y'] as const) {
    const [a0, b0] = along === 'x' ? [pi, pj] : [pj, pi];
    for (const b of [b0, b0 - 1, b0 + 1]) {
      const at = (a: number, across = b) => columnAt(along, a, across);
      const jamb = (a: number) => ownWall(...at(a)) && (open(...at(a, b - 1)) || open(...at(a, b + 1)));
      if (!open(...at(a0))) continue;
      let lo = a0 - 1;
      while (lo > a0 - reach && open(...at(lo))) lo--;
      let hi = a0 + 1;
      while (hi < a0 + reach && open(...at(hi))) hi++;
      const gap = (hi - lo - 1) * CELL;
      if (gap < MIN_GAP_M || gap > 2 * JAMB_M || !jamb(lo) || !jamb(hi)) continue;
      const mid = (lo + hi + 1) / 2;                                       // the opening's middle, in columns
      if (![Math.floor(mid - 0.5), Math.ceil(mid - 0.5)].some((a) => lintel(...at(a)))) continue;
      const [ci, cj] = columnAt(along, mid, b + 0.5);
      return { pos: { x: g.dims.x0 + ci * CELL, y: g.dims.y0 + cj * CELL, h: floor }, along };
    }
  }
  return null;
}

/** True when the agent lives in the home of `owner`: its own, or one it shares as a partner who moved in (Ruling NW). */
function livesIn(ctx: ToolContext, owner: unknown): boolean {
  return owner === ctx.agent.id || (typeof owner === 'string' && ctx.sys.homes?.livesIn(owner as AgentId, ctx.agent.id) === true);
}

/** The empty doorways (their doors smashed, Task 3.5) of the homes the agent lives in: each home, and its door as generated. */
function emptyDoorways(ctx: ToolContext): { home: WorldObject; door: ObjectSpec }[] {
  const w = ctx.world;
  if (w.cfg.worldgenVersion < 2) return [];                                // a version-1 home never had a door object
  const slots = houseSlots(w.cfg.island, w.cfg.homes);
  return [...w.objects.values()].flatMap((home) => {
    if (home.kind !== 'home' || !livesIn(ctx, home.state.owner) || doorOfHome(w, home)) return [];
    const k = Number(home.state.slot);
    const slot = slots[k - 1];
    return slot ? [{ home, door: doorSpec(slot.rect, slot.door, doorAlong(slot), home.pos.h, k) }] : [];
  });
}

/**
 * The empty doorway of a home the agent lives in that `p` names: within DOOR_GAP_M of it, or anywhere in that home (where
 * the agent built no doorway of its own: placeDoor asks that first).
 */
const doorwayAt = (ways: ReturnType<typeof emptyDoorways>, p: XY): ObjectSpec | null =>
  ways.find(({ home, door }) => dist2(p, door.pos) <= DOOR_GAP_M || inRect(p, homeArea(home)))?.door ?? null;

/** NOT_DOORWAY, and where the empty doorway of a home the agent lives in is, the nearest to `p`, when there is one. */
function notDoorway(ways: ReturnType<typeof emptyDoorways>, p: XY): ToolResult {
  const near = ways.map((w) => w.door.pos).sort((a, b) => dist2(p, a) - dist2(p, b))[0];
  return { ok: false, message: near ? `${NOT_DOORWAY} Your home's empty doorway is at ${near.x.toFixed(1)},${near.y.toFixed(1)}.` : NOT_DOORWAY };
}

/** A door's room on the side it closes (Task 3.5's findRoom): the closed one, the smaller if both are; else the smaller flood. */
function roomBehind(ctx: ToolContext, pos: Pos, sides: readonly Side[]): { side: Side; cells: number[]; closed: boolean } {
  const probe = { pos } as WorldObject;                                      // findRoom reads only where the door stands
  const rooms = sides.map((side) => ({ side, ...findRoom(ctx.world, ctx.nav, probe, INWARD[side], null) }));
  const bySize = (a: { cells: number[] }, b: { cells: number[] }) => a.cells.length - b.cells.length;
  return rooms.filter((r) => r.closed).sort(bySize)[0] ?? rooms.sort(bySize)[0];
}

/**
 * True while a zombie stands in the doorway at `pos` or in the room the door would close (`inRoom`): with the door hung it
 * could never take a step again (zombies never pass a doorway nor stay in a closed room, Ruling LH).
 */
function zombieIn(ctx: ToolContext, pos: XY, inRoom: (p: XY) => boolean): boolean {
  return (ctx.sys.zombies?.list() ?? []).some((z) => dist2(z.pos, pos) <= DOORWAY_M || inRoom(z.pos));
}

/**
 * Hangs a door the agent holds at `at` (Task 3.9), from within PLACE_REACH of where it hangs (it walks there first, as
 * place_block does). The spot is the empty doorway (its door smashed) of a home the agent lives in, or names that home
 * ("home", or a spot in it): the door gets that home's area, side and slot, as generated. Or it is a doorway in the agent's
 * own build (`builtDoorway`); its side is the wall whose inward normal points into the room it closes (so `refreshRooms`
 * keeps that room), and its room the cells behind it while closed. Either way the walk map passes through it, there is no
 * door within 1 m, and no zombie stands in the doorway or the room.
 */
export function placeDoor(ctx: ToolContext, item: Item, raw: string): ToolResult {
  const { world: w, agent } = ctx;
  const at = spotOf(ctx, raw);
  if ('ok' in at) return at;
  const ways = emptyDoorways(ctx);
  const floor = ctx.nav.heightAt(at.x, at.y);
  // Right at a home's empty doorway, that doorway; else a doorway the agent built at the spot, even inside a doorless home
  // of its own (H1 fix round); else, anywhere in that home, the home's own doorway (doorwayAt).
  const atWay = ways.find(({ door }) => dist2(at, door.pos) <= DOOR_GAP_M)?.door ?? null;
  const ownWay = !atWay && floor !== null ? builtDoorway(ctx, at, floor) : null;
  const home = atWay ?? (ownWay ? null : doorwayAt(ways, at));
  const spot = home ? home.pos : at;
  if (dist2(agent.pos, spot) > PLACE_REACH) return walkThen(ctx, spot, 'the spot', PLACE_REACH, { tool: 'place_block', args: { item: item.id, at: raw } });
  const doorNear = (p: XY): boolean => w.doors().some((d) => dist2(d.pos, p) <= DOOR_GAP_M);
  if (!home && doorNear(at)) return DOOR_THERE;
  const built = home ? null : ownWay;
  if (!home && !built) return notDoorway(ways, at);
  const pos = home ? home.pos : built!.pos;
  if (doorNear(pos)) return DOOR_THERE;
  if (!ctx.nav.walkable(navCellAt(w, pos.x, pos.y))) return NO_WAY_THROUGH;
  let state: Record<string, unknown>;
  if (home) {
    const side = home.state.side as Side;
    const area = home.state.area as Rect;
    const closed = findRoom(w, ctx.nav, { pos } as WorldObject, INWARD[side], area).closed;
    if (zombieIn(ctx, pos, (p) => inRect(p, area))) return ZOMBIE_THERE;
    state = { ...home.state, closed, owner: agent.id, built: true };
  } else {
    const room = roomBehind(ctx, pos, built!.along === 'x' ? ['north', 'south'] : ['west', 'east']);
    const cells = new Set(room.closed ? room.cells : []);
    if (zombieIn(ctx, pos, (p) => cells.has(navCellAt(w, p.x, p.y)))) return ZOMBIE_THERE;
    state = { open: false, closed: room.closed, side: room.side, owner: agent.id, built: true, room: room.closed ? room.cells : [] };
  }
  release(agent, item);
  w.removeItem(item.id);
  const door = w.addObject('door', 'door', pos, 0.5, state);
  return {
    ok: true,
    message: state.closed === true
      ? `You hung the door (${door.id}). With it shut, the room behind it is closed in.`
      : `You hung the door (${door.id}). The room behind it isn't closed in: walls or a roof are missing.`,
  };
}

/** Why a chest can't stand on these voxel columns of a floor at `floor`, or null: a step in the ground, or `buildRefusal`. */
function chestRefusal(ctx: ToolContext, columns: readonly XY[], floor: number): ToolResult | null {
  const w = ctx.world;
  for (const c of columns) {
    if (Math.abs(w.grid.floorBelow(c.x, c.y, floor + 0.01) - floor) > 1e-6) return NOT_GROUND;
    const k = layerOver(w, floor);
    const [i, j] = w.grid.cellOf(c.x, c.y, floor);
    for (const cell of [w.grid.index(i, j, k), w.grid.index(i, j, k + 1)]) {
      const no = buildRefusal(ctx, cell, true, true);
      if (no) return no;
    }
  }
  return null;
}

/**
 * Sets a chest the agent holds down at `at` (Task 3.9), from within PLACE_REACH (it walks there first): on the walk-map
 * cell there, dry, open and level ground, not in someone else's home (Ruling FM's words; a home it shares as a partner who
 * moved in counts as its own, Ruling NW), the track or anything an object needs (Ruling EX), nobody and nothing in the way
 * (`buildRefusal`). Its blocks are the maker's: planks, a log lid on top, over 0.75 × 0.5 m (the cell and the column east
 * of it, or west of it when the east one won't do). The chest is the maker's, empty.
 */
export function placeChest(ctx: ToolContext, item: Item, raw: string): ToolResult {
  const { world: w, agent } = ctx;
  const at = spotOf(ctx, raw);
  if ('ok' in at) return at;
  if (dist2(agent.pos, at) > PLACE_REACH) return walkThen(ctx, at, 'the spot', PLACE_REACH, { tool: 'place_block', args: { item: item.id, at: raw } });
  const host: AgentId | null = ctx.sys.homes?.lotOwnerAt(at.x, at.y) ?? null;
  if (host !== null && !livesIn(ctx, host)) return { ok: false, message: `That's ${w.agents.get(host)?.name ?? 'someone else'}'s home.` };
  const cell = navCellAt(w, at.x, at.y);
  const floor = ctx.nav.heightAt(at.x, at.y);
  if (!ctx.nav.walkable(cell) || floor === null) return NOT_GROUND;
  const mid = navCellCentre(w, cell);
  const rows = [mid.y - CELL / 2, mid.y + CELL / 2];
  const footprint = (x0: number): XY[] => [x0, x0 + CELL, x0 + 2 * CELL].flatMap((x) => rows.map((y) => ({ x, y })));
  const options = [footprint(mid.x - CELL / 2), footprint(mid.x - 3 * CELL / 2)];       // east of the cell's columns, or west
  const refusals = options.map((cols) => chestRefusal(ctx, cols, floor));
  const n = refusals.findIndex((r) => r === null);
  if (n < 0) return refusals[0]!;
  const cols = options[n];
  const k = layerOver(w, floor);
  const cells = (dk: number) => cols.map((c) => { const [i, j] = w.grid.cellOf(c.x, c.y, floor); return w.grid.index(i, j, k + dk); });
  edit(ctx, cells(0), B.Planks, agent.id);
  edit(ctx, cells(1), B.Log, agent.id);
  release(agent, item);
  w.removeItem(item.id);
  const centre = { x: (cols[0].x + cols[cols.length - 1].x) / 2, y: mid.y, h: floor };
  const chest = w.addObject('chest', 'chest', centre, 0.5, { items: [], owner: agent.id, cells: [...cells(0), ...cells(1)] });
  return { ok: true, message: `You set down your chest (${chest.id}).` };
}
