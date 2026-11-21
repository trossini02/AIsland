import { B, BLOCKS, isSolid } from '../../shared/blocks';
import type { AgentId, RunConfig } from '../../shared/config';
import type { Item, ObjectKind, Place, WorldObject } from '../../shared/entities';
import { dist2, type Pos } from '../../shared/geometry';
import { ITEM_DEFS } from '../../shared/items';
import { homeOfDoor } from '../doors';
import { quoted } from '../hearing';
import { ownerOfCell } from '../law/crimes';
import { chestItems, homeArea } from '../law/homes';
import { fallLine } from '../movement';
import { restingSpot } from '../physics';
import { CELL } from '../voxels';
import { REACH, type World } from '../world';
import type { Rect } from '../worldgen/terrain';
import { POST_REACH, nearestBoard } from './board';
import { itemLabel, norm, outcome, stoppedShort, walkUpTo } from './hands';
import { atObject } from './home';
import { objectLabel } from './look';
import type { ToolContext, ToolDef, ToolResult } from './registry';

type Outcome = { ok: boolean; message: string };
/** Whose a broken thing was: an agent's, or everyone's. */
export type Owner = AgentId | 'public';

/** How far below and above its feet an agent can break a block (the block's centre), in metres. */
const SMASH_REACH = { down: 0.5, up: 2.25 };
/** A body's chest, above its feet: the nearest block to it is the one broken. */
const CHEST_H = 1;

const NATURE: Outcome = { ok: false, message: "You can't break that with your hands." };
const TRACK_REFUSAL: Outcome = { ok: false, message: "The running track can't be broken." };
const NO_BLOCK: Outcome = { ok: false, message: "There's no block there to break." };
/** Ruling BW: one smash per decision, the same for every model (like one hit and one take). */
const ONCE: Outcome = { ok: false, message: 'You already smashed something this turn.' };
/** A prisoner could smash its way out of the jail cell (Task 4.6). */
const JAILED: Outcome = { ok: false, message: "You can't smash things while you're in jail." };
const GUIDE = 'Say what to smash: an id like sign#3, notice#2, chest#1 or town_hall#1, or a block as x,y or x,y,h.';

/**
 * Broken whole: the object goes (spec §11.3: signs, writing and furniture; Task 7.3's saplings; Task 3.5's doors, which
 * have no voxels), and with it its cells when it has them.
 */
const WHOLE = new Set<ObjectKind>(['sign', 'sand_writing', 'bed', 'table', 'chest', 'nameplate', 'sapling', 'door']);
/** Nature: hands can't break it (Stage 6 chops and digs). Any other object is a structure, broken a block at a time. */
const NATURE_KINDS = new Set<ObjectKind>(['tree', 'palm', 'bush', 'mushroom_patch', 'fallen_log', 'tide_pool', 'cave']);

/** The verb for breaking a thing: [as in "You saw Red ...", as in "You ..."]. */
export type Verb = readonly [base: string, past: string];
const SMASH: Verb = ['smash', 'smashed'];
const WIPE: Verb = ['wipe out', 'wiped out'];
const TEAR: Verb = ['tear down', 'tore down'];

export const SPOT = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)(?:\s*,\s*(-?\d+(?:\.\d+)?))?$/;
interface Spot { x: number; y: number; h: number | null }

/** The centre of a grid cell, in metres. */
export const centreOf = (w: World, cell: number): Pos => w.grid.centerOf(...w.grid.fromIndex(cell));
/** A spot as tools print it: "x,y,h" to the centimetre. */
export const xyz = (p: Pos): string => `${p.x.toFixed(2)},${p.y.toFixed(2)},${p.h.toFixed(2)}`;
const blockName = (b: number): string => BLOCKS[b].name.toLowerCase();

/** The grid cell holding the point, or null outside the grid. */
export function cellAt(w: World, x: number, y: number, h: number): number | null {
  const [i, j, k] = w.grid.cellOf(x, y, h);
  const { nx, ny, nh } = w.grid.dims;
  return i < 0 || i >= nx || j < 0 || j >= ny || k < 0 || k >= nh ? null : w.grid.index(i, j, k);
}

/** The cells a structure object is made of (none for signs and writing, a building known by its rectangle, or furniture saved before Task 4.4). */
export const cellsOf = (o: WorldObject): number[] => (Array.isArray(o.state.cells) ? (o.state.cells as number[]) : []);

/** The piece of furniture (broken whole) that a cell is part of, if any. */
function furnitureOf(w: World, cell: number): WorldObject | undefined {
  for (const o of w.objects.values()) if (WHOLE.has(o.kind) && cellsOf(o).includes(cell)) return o;
  return undefined;
}

/**
 * Why a cell can't be smashed: nothing solid, the running track (protected), part of a piece of furniture (that is
 * smashed whole, by its id, so its home's reach rule applies), or nature. Null when it can.
 */
function refusal(w: World, cell: number): Outcome | null {
  if (!isSolid(w.grid.data[cell])) return NO_BLOCK;
  if (w.isTrackCell(cell)) return TRACK_REFUSAL;
  const piece = furnitureOf(w, cell);
  if (piece) return { ok: false, message: `That block is part of the ${piece.name} (${piece.id}); smash ${piece.id} to break it.` };
  return ownerOfCell(w, cell) === 'nature' ? NATURE : null;
}

/** Within the agent's reach: its centre near enough across, and between just below its feet and above its head. */
function inReach(w: World, ctx: ToolContext, cell: number): boolean {
  const c = centreOf(w, cell);
  const feet = ctx.agent.pos.h;
  return dist2(ctx.agent.pos, c) <= REACH && c.h >= feet - SMASH_REACH.down && c.h <= feet + SMASH_REACH.up;
}

/** A block in the agent's own column, under its feet: breaking it would leave it standing on air. */
function underFeet(w: World, ctx: ToolContext, cell: number): boolean {
  const { pos } = ctx.agent;
  const [i, j] = w.grid.fromIndex(cell);
  const [ai, aj] = w.grid.cellOf(pos.x, pos.y, 0);
  return i === ai && j === aj && centreOf(w, cell).h < pos.h;
}

/** The cell nearest the agent's chest. */
function nearest(w: World, ctx: ToolContext, cells: number[]): number {
  const { pos } = ctx.agent;
  const d = (cell: number) => { const c = centreOf(w, cell); return Math.hypot(c.x - pos.x, c.y - pos.y, c.h - (pos.h + CHEST_H)); };
  return cells.reduce((best, c) => (d(c) < d(best) ? c : best));
}

/** Ruling BW, checked when the smash is tried (after any walk too): the decision's one smash is spent once one breaks. */
function spent(ctx: ToolContext): boolean {
  return ctx.turn?.has('smash') ?? false;
}

/**
 * Says what the agent broke, and records vandalism when the thing isn't solely its own (spec §11.3): its owner is the
 * victim, or nobody for public property; the owner and anyone in sight are told. `what(whose)` names the thing, with
 * `whose` "your own", "your", "Blue's", or null for public property. Returns the breaker's words. Smash, chop, mine and
 * dig all say it this way (Ruling AV).
 */
export function vandalised(ctx: ToolContext, owner: Owner, target: string, what: (whose: string | null) => string, verb: Verb): string {
  const { world, agent } = ctx;
  const [base, past] = verb;
  if (owner === agent.id) return `You ${past} ${what('your own')}.`;
  const victim = owner === 'public' ? null : world.agents.get(owner) ?? null;
  const theirs = owner === 'public' ? null : `${victim?.name ?? 'someone'}'s`;
  const o = agent.name;
  ctx.sys.crimes?.record(world, 'vandalism', agent, victim, target, ctx.emit,
    (witness) => (witness.id === victim?.id ? `${o} ${past} ${what('your')}.` : `You saw ${o} ${base} ${what(theirs)}.`));
  return `You ${past} ${what(theirs)}.`;
}

/** Smash's words and crime (`vandalised`), spending the decision's one smash (Ruling BW). */
function broke(ctx: ToolContext, owner: Owner, target: string, what: (whose: string | null) => string, verb: Verb = SMASH): string {
  ctx.turn?.add('smash');
  return vandalised(ctx, owner, target, what, verb);
}

/**
 * After blocks are taken away, whatever stood on them comes down (World.settleAround, once per column). Another agent a
 * fall hurt is told at its next decision; the words for the agent that broke them, if it fell itself, are returned (' ...' or '').
 */
export function comeDown(ctx: ToolContext, cells: number[]): string {
  const { world, agent } = ctx;
  const slab = world.grid.dims.nx * world.grid.dims.ny;
  let own = '';
  for (const col of new Set(cells.map((c) => c % slab))) {
    const c = centreOf(world, col);
    for (const f of world.settleAround(c.x, c.y)) {
      if (f.damage <= 0) continue;
      if (f.agent.id === agent.id) own = ` ${fallLine(f.dropM, f.damage)}`;
      else ctx.sys.sightings?.tell(f.agent.id, fallLine(f.dropM, f.damage));
    }
  }
  return own;
}

/** Breaks one block: it becomes Air (a `block` edit, so the live view, the replay and the walk map follow). */
function breakBlock(ctx: ToolContext, cell: number, of: WorldObject | null): Outcome {
  const { world } = ctx;
  const name = blockName(world.grid.data[cell]);
  const owner = ownerOfCell(world, cell);
  const at = xyz(centreOf(world, cell));
  world.setBlock(...world.grid.fromIndex(cell), B.Air);
  comeDown(ctx, [cell]);                                            // never the smasher's own column (refused before)
  const whose: Owner = owner === 'nature' ? 'public' : owner;      // never nature: refused before
  if (of) return { ok: true, message: broke(ctx, whose, `${name} block of ${of.id}`, (w) => `a ${name} block of ${w ?? 'the'} ${of.name} (${of.id})`) };
  return { ok: true, message: broke(ctx, whose, `${name} block at ${at}`, (w) => (w ? `${w} ${name} block at ${at}` : `a public ${name} block at ${at}`)) };
}

// ---------- a block at x,y[,h] ----------

/** The highest solid cell in the column at (x, y) whose centre is within reach of feet at `feet`, or null. */
function highestInReach(w: World, x: number, y: number, feet: number): number | null {
  const { h0, nh } = w.grid.dims;
  const [i, j] = w.grid.cellOf(x, y, 0);
  const top = Math.min(nh - 1, Math.floor((feet + SMASH_REACH.up - h0) / CELL - 0.5));
  const bottom = Math.max(0, Math.ceil((feet - SMASH_REACH.down - h0) / CELL - 0.5));
  for (let k = top; k >= bottom; k--) if (isSolid(w.grid.get(i, j, k))) return w.grid.index(i, j, k);
  return null;
}

/**
 * Why nothing in the column at (x, y) can be smashed, checked before walking there: no block at all, or none that isn't
 * nature, the track or furniture (the reason given is the top block's). Null when some block can be.
 */
function columnRefusal(w: World, x: number, y: number): Outcome | null {
  const [i, j] = w.grid.cellOf(x, y, 0);
  let top: Outcome | null = null;
  for (let k = w.grid.dims.nh - 1; k >= 0; k--) {
    if (!isSolid(w.grid.get(i, j, k))) continue;
    const no = refusal(w, w.grid.index(i, j, k));
    if (!no) return null;
    top ??= no;
  }
  return top ?? NO_BLOCK;
}

/** `walked`: the walk already got there, so the agent never sets off again (no chase). */
function smashSpot(ctx: ToolContext, s: Spot, walked: boolean): ToolResult {
  const { world, agent } = ctx;
  if (!world.inBounds(s.x, s.y)) return { ok: false, message: "That spot is outside the island's waters." };
  const named = s.h === null ? null : cellAt(world, s.x, s.y, s.h);
  const before = s.h === null ? columnRefusal(world, s.x, s.y) : named === null ? NO_BLOCK : refusal(world, named);
  if (before) return before;
  const column = world.grid.centerOf(...world.grid.cellOf(s.x, s.y, 0));
  const left = dist2(agent.pos, column);
  if (left > REACH) {
    if (walked) return stoppedShort(left);
    const goal = `the spot ${s.x},${s.y}`;
    return walkUpTo(ctx, column, goal, REACH, () => outcome(smashSpot(ctx, s, true)));
  }
  if (spent(ctx)) return ONCE;
  const cell = named ?? highestInReach(world, s.x, s.y, agent.pos.h);
  if (cell === null) return { ok: false, message: "There's no block there within your reach." };
  const no = refusal(world, cell);
  if (no) return no;
  if (!inReach(world, ctx, cell)) return { ok: false, message: 'That block is out of your reach.' };
  if (underFeet(world, ctx, cell)) return { ok: false, message: "You can't break the block you are standing on." };
  return breakBlock(ctx, cell, null);
}

// ---------- objects ----------

/**
 * Whose a whole object is: a sign's or writing's author; a sapling's planter (Ruling GD); a home's door its home's owner
 * (by its slot, Task 3.5), a door an agent hung elsewhere its hanger's (Task 3.9), any other door everyone's; furniture,
 * a chest an agent set down too, by the law's rule for its cells (its builder's, its home's owner, else everyone).
 */
function ownerOfWhole(ctx: ToolContext, o: WorldObject): Owner {
  if (o.kind === 'sign' || o.kind === 'sand_writing') return typeof o.state.author === 'string' ? (o.state.author as AgentId) : 'public';
  if (o.kind === 'door') {
    const owner = homeOfDoor(ctx.world, o)?.state.owner ?? o.state.owner;
    return typeof owner === 'string' ? (owner as AgentId) : 'public';
  }
  if (o.kind === 'sapling') return typeof o.state.planter === 'string' && ctx.world.agents.has(o.state.planter as AgentId) ? (o.state.planter as AgentId) : 'public';
  const cells = cellsOf(o);
  // Furniture saved before its cells were recorded (a world from before Task 4.4) goes by the home it stands in.
  const owner = cells.length ? ownerOfCell(ctx.world, cells[0]) : ctx.sys.homes?.ownerAt(o.pos.x, o.pos.y) ?? 'public';
  return owner === 'nature' ? 'public' : owner;
}

/** A chest's contents fall to the floor where it stood, each keeping its owner. */
export function spill(w: World, chest: WorldObject): Item[] {
  const items = chestItems(chest);
  for (const it of items) {
    const { x, y } = restingSpot(w, it.kind, chest.pos.x, chest.pos.y);
    it.heldBy = null;
    it.vel = null;
    it.pos = { x, y, h: w.restingHeight(x, y) };
    w.putBackItem(it);
  }
  chest.state.items = [];
  return items;
}

/**
 * Breaks a sign, writing, a piece of furniture or a door: the object goes, and so do its cells (a nameplate set in a wall
 * leaves bare planks behind, not a hole). A chest's contents fall out. A building without its door is no shelter
 * (src/sim/shelter.ts reads the doors there are).
 */
function smashWhole(ctx: ToolContext, o: WorldObject): Outcome {
  const { world } = ctx;
  if (world.objects.get(o.id) !== o) return { ok: false, message: `The ${o.name} (${o.id}) is gone.` };
  if (spent(ctx)) return ONCE;
  const owner = ownerOfWhole(ctx, o);
  const fill = o.kind === 'nameplate' ? B.Planks : B.Air;
  for (const cell of cellsOf(o)) if (isSolid(world.grid.data[cell])) world.setBlock(...world.grid.fromIndex(cell), fill);
  if (fill === B.Air) comeDown(ctx, cellsOf(o));
  world.removeObject(o.id);
  const fell = o.kind === 'chest' ? spill(world, o) : [];
  const said = broke(ctx, owner, o.id, (whose) => `${whose ?? 'the'} ${o.name} (${o.id})`, o.kind === 'sand_writing' ? WIPE : SMASH);
  return { ok: true, message: fell.length ? `${said} What was in it fell out: ${fell.map(itemLabel).join(', ')}.` : said };
}

/** The rectangle of a building known by its area rather than its cells: a home (`homeArea`) or the town hall. */
function areaOf(o: WorldObject): Rect | null {
  if (o.kind === 'home') return (homeArea(o) as Rect | undefined) ?? null;
  const a = o.state.area as Partial<Rect> | undefined;
  return a && [a.x0, a.x1, a.y0, a.y1].every((v) => typeof v === 'number') ? (a as Rect) : null;
}

/**
 * The blocks of a structure object that smash may break, with centres between lo and hi: its own cells, or for a
 * building, the structure cells in its rectangle (its furniture is broken whole, never here). Never the track.
 */
export function partsOf(w: World, o: WorldObject, lo: number, hi: number): number[] {
  const g = w.grid;
  const between = (cell: number) => { const h = centreOf(w, cell).h; return h >= lo && h <= hi; };
  const own = cellsOf(o);
  if (own.length) return own.filter((cell) => isSolid(g.data[cell]) && !w.isTrackCell(cell) && between(cell));
  const r = areaOf(o);
  if (!r) return [];
  const furniture = new Set([...w.objects.values()].filter((x) => WHOLE.has(x.kind)).flatMap(cellsOf));
  const [i0, j0, k0] = g.cellOf(r.x0, r.y0, lo);
  const [i1, j1, k1] = g.cellOf(r.x1 - CELL / 2, r.y1 - CELL / 2, hi);
  const out: number[] = [];
  for (let k = Math.max(0, k0); k <= Math.min(g.dims.nh - 1, k1); k++) {
    for (let j = Math.max(0, j0); j <= Math.min(g.dims.ny - 1, j1); j++) {
      for (let i = Math.max(0, i0); i <= Math.min(g.dims.nx - 1, i1); i++) {
        const cell = g.index(i, j, k);
        // A structure cell is never nature, so solid, not the track and not furniture is all it takes.
        if (w.structures.has(cell) && isSolid(g.data[cell]) && !w.isTrackCell(cell) && !furniture.has(cell) && between(cell)) out.push(cell);
      }
    }
  }
  return out;
}

/**
 * Breaks one block of a structure (a well, a board, the town hall, a home): the one nearest the agent within reach,
 * after a walk up to its nearest block if none is. `walked`: the walk already got there (no chase).
 */
function smashPart(ctx: ToolContext, o: WorldObject, walked: boolean): ToolResult {
  const { world, agent } = ctx;
  if (world.objects.get(o.id) !== o) return { ok: false, message: `The ${o.name} (${o.id}) is gone.` };
  const feet = agent.pos.h;
  const near = partsOf(world, o, feet - SMASH_REACH.down, feet + SMASH_REACH.up)
    .filter((cell) => inReach(world, ctx, cell) && !underFeet(world, ctx, cell));
  if (near.length) return spent(ctx) ? ONCE : breakBlock(ctx, nearest(world, ctx, near), o);
  if (walked) return { ok: false, message: `You can't reach any part of the ${o.name} from here.` };
  const parts = partsOf(world, o, o.pos.h - SMASH_REACH.down, o.pos.h + SMASH_REACH.up);
  if (!parts.length) return cellsOf(o).some((cell) => world.isTrackCell(cell)) ? TRACK_REFUSAL : { ok: false, message: `You can't smash the ${o.name}.` };
  const goal = parts.reduce((best, c) => (dist2(agent.pos, centreOf(world, c)) < dist2(agent.pos, centreOf(world, best)) ? c : best));
  return walkUpTo(ctx, centreOf(world, goal), objectLabel(o), REACH, () => outcome(smashPart(ctx, o, true)));
}

function smashObject(ctx: ToolContext, o: WorldObject): ToolResult {
  if (NATURE_KINDS.has(o.kind)) return NATURE;
  if (WHOLE.has(o.kind)) return atObject(ctx, o, () => smashWhole(ctx, o));
  return smashPart(ctx, o, false);
}

/** The structure a place is named after ("town hall", "well", "Blue's home"): an object of that kind or name at the place. */
export function structureAt(w: World, place: Place): WorldObject | undefined {
  const names = [place.name, ...place.aliases].map(norm);
  return [...w.objects.values()].find((o) =>
    (names.includes(norm(o.kind)) || names.includes(norm(o.name))) && dist2(o.pos, place.center) <= place.radius + 1);
}

// ---------- notices ----------

/** Tears a notice off the board (it is marked removed). Only another agent's is vandalism. */
function smashNotice(ctx: ToolContext, id: string, walked: boolean): ToolResult {
  const board = ctx.sys.board;
  const n = board?.list().find((x) => x.id === id);
  if (!board || !n) return { ok: false, message: `There is no notice "${quoted(id)}" on the board.` };
  const near = nearestBoard(ctx);
  if (!near) return { ok: false, message: 'There is no notice board on this island.' };
  if (near.d > POST_REACH) {
    if (walked) return stoppedShort(near.d);
    return walkUpTo(ctx, near.board.pos, 'the notice board', POST_REACH, () => outcome(smashNotice(ctx, id, true)),
      "You can't find a way to the notice board from here.");
  }
  if (spent(ctx)) return ONCE;
  board.remove(id);
  ctx.emit({ type: 'notice', agentId: ctx.agent.id, action: 'remove', noticeId: id, text: n.text, author: n.author });
  return { ok: true, message: broke(ctx, n.author, id, (whose) => `${whose ?? 'the'} notice (${id})`, TEAR) };
}

// ---------- the tool ----------

function smash(ctx: ToolContext, raw: string): ToolResult {
  if (ctx.sys.jailed?.(ctx.agent.id)) return JAILED;
  if (spent(ctx)) return ONCE;
  const text = raw.trim();
  if (!text) return { ok: false, message: 'Say what to smash.' };
  const notice = /^notice\s*#\s*(\d+)$/i.exec(text);
  if (notice) return smashNotice(ctx, `notice#${notice[1]}`, false);
  const m = SPOT.exec(text);
  if (m) return smashSpot(ctx, { x: Number(m[1]), y: Number(m[2]), h: m[3] === undefined ? null : Number(m[3]) }, false);
  const t = ctx.world.resolveTarget(text, ctx.agent.pos);
  switch (t.kind) {
    case 'error': return { ok: false, message: t.message };
    case 'agent': return { ok: false, message: 'You can only smash things, not people.' };
    case 'item': return { ok: false, message: `You can't smash the ${ITEM_DEFS[t.item.kind].name} (${t.item.id}).` };
    case 'object': return smashObject(ctx, t.obj);
    case 'place': {
      const o = structureAt(ctx.world, t.place);
      return o ? smashObject(ctx, o) : { ok: false, message: GUIDE };
    }
    default: return { ok: false, message: GUIDE };
  }
}

const twoOrMore = (run: RunConfig): boolean => run.agents.length > 1;

/**
 * smash's manual line. `track`: it says the running track can't be smashed, as runs on islands of world versions 1 and 2
 * were told; a version-3 island has no track (Task TR), so its runs' line leaves that out.
 */
function smashText(track: boolean): string {
  return 'Break by hand a sign, writing in the sand, a notice, furniture (a bed, table, chest or nameplate; a chest spills its things) '
    + 'or a block of a building or other structure (a structure like well#1: its block nearest you; x,y: the highest you can reach). '
    + "If it isn't only yours, its owner and everyone in sight learn of it. "
    + `Not trees, rocks${track ? ', the ground or the running track' : ' or the ground'}. One thing per turn.`;
}

export const VANDAL_TOOLS: ToolDef[] = [
  {
    name: 'smash', stage: 4, kind: 'activity', category: 'working', available: twoOrMore,
    params: {
      target: {
        type: 'string', required: true,
        description: 'An id, a kind for the nearest, or a block as x,y or x,y,h (metres).',
      },
    },
    description: smashText(true),
    trackless: smashText(false),
    run: (ctx, args) => smash(ctx, String(args.target)),
  },
];
