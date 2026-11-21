import { BLOCKS } from '../../shared/blocks';
import type { AgentId, RunConfig } from '../../shared/config';
import type { AgentBody, Item, WorldObject } from '../../shared/entities';
import { dist2, dist3, type XY } from '../../shared/geometry';
import { ITEM_DEFS } from '../../shared/items';
import { BAG_SLOTS, bagSlots } from '../bag';
import { FIRE, fireOwner, footCell, fuelObjectCells, isFuel } from '../law/fire';
import type { Homes } from '../law/homes';
import { letGo } from '../law/ownership';
import type { Activity } from '../movement';
import { CELL } from '../voxels';
import type { World } from '../world';
import { heldItem, norm, outcome, walkThen, walkUpTo } from './hands';
import { objectLabel } from './look';
import { hasTool, type ToolContext, type ToolDef, type ToolResult } from './registry';
import { feetWords, litFireNear } from './survival';
import { SPOT, cellsOf, centreOf, partsOf, structureAt, xyz } from './vandal';

type Outcome = { ok: boolean; message: string };
type Owner = AgentId | 'public' | 'nature';

/** How near (across, metres) a fire is lit or put out, and how far round the spot put_out_fire reaches. */
const FIRE_REACH = 2;
/** How far below and above its feet an agent can reach to set a block alight (as for smash). */
const REACH_H = { down: 0.5, up: 2.25 };
/** A body's chest, above its feet: the nearest burnable cell to it is the one lit. */
const CHEST_H = 1;
const PUT_OUT_SECONDS = 5;
const EPS = 1e-6;

const NO_FIRE: Outcome = { ok: false, message: 'Nothing can burn on this island.' };
const JAILED: Outcome = { ok: false, message: "You can't set fires while you're in jail." };
/** Ruling BW: one set_fire per decision, the same for every model (like one smash, one hit and one take). */
const ONCE: Outcome = { ok: false, message: 'You already set a fire this turn.' };
const RAIN: Outcome = { ok: false, message: "It's raining too hard for anything to catch fire." };
const NO_TORCH: Outcome = { ok: false, message: 'You need to hold a lit torch to set something on fire. Make one with light_torch.' };
/** The same without the pointer, in a run with light_torch switched off (Ruling GB). */
const NO_TORCH_BARE: Outcome = { ok: false, message: 'You need to hold a lit torch to set something on fire.' };
const TOO_MUCH: Outcome = { ok: false, message: 'So much is burning on the island already that nothing more catches fire.' };
const WONT_BURN: Outcome = { ok: false, message: "That won't burn." };
const BURNING: Outcome = { ok: false, message: 'It is already burning.' };
const GUIDE = 'Say what to set on fire: an id like sign#3, tree#12 or home#2, or a block as x,y or x,y,h.';

export const raining = (ctx: ToolContext): boolean => ctx.sys.mods?.raining === true;

// ---------- torches ----------

/**
 * A held stick becomes a lit torch in its place in the bag (Note D6: Stage 6's torch recipe calls this too). The torch
 * keeps the stick's owner, or is the maker's when the stick was nobody's; `meta.litT` is when it was lit. A torch takes a
 * slot of its own (Task 3.6): one lit from a pile of sticks in a full bag doesn't fit, so it is let go of at the agent's
 * feet (`letGo`, Task 3.8; `homes` for Ruling NW).
 */
export function lightTorchFrom(w: World, agent: AgentBody, stick: Item, homes?: Homes): Item {
  const torch = w.addItem('torch', stick.pos);
  torch.owner = stick.owner ?? agent.id;
  torch.heldBy = stick.heldBy;
  torch.meta = { litT: w.t };
  const at = agent.inventory.indexOf(stick.id);
  if (at >= 0) agent.inventory[at] = torch.id;
  w.removeItem(stick.id);
  if (at >= 0 && bagSlots(w, agent) > BAG_SLOTS) letGo(w, agent, torch, homes);
  return torch;
}

/** A torch that went out is a stick again, where it was, held by whoever held it, owned by its owner. */
function backToStick(w: World, torch: Item): Item {
  const stick = w.addItem('stick', torch.pos);
  stick.owner = torch.owner;
  stick.heldBy = torch.heldBy;
  const holder = torch.heldBy ? w.agents.get(torch.heldBy) : undefined;
  if (holder) {
    const at = holder.inventory.indexOf(torch.id);
    if (at >= 0) holder.inventory[at] = stick.id;
  }
  w.removeItem(torch.id);
  return stick;
}

const BURNED_OUT = 'Your torch burned out; it is just a stick now.';
const RAINED_OUT = 'The rain put your torch out; it is just a stick now.';

/**
 * Torches go out: each after an island hour, and all of them at once while it rains (a storm). One in the air is left
 * until it lands. Returns what each holder is told.
 */
export function stepTorches(w: World, rain: boolean): { holder: AgentId; line: string }[] {
  const hour = w.clock.dayLengthSec / 24;
  const out: Item[] = [];
  for (const it of w.items.values()) {
    if (it.kind !== 'torch' || it.vel !== null) continue;
    const litT = typeof it.meta.litT === 'number' ? it.meta.litT : w.t;
    if (rain || w.t >= litT + hour - EPS) out.push(it);
  }
  const told: { holder: AgentId; line: string }[] = [];
  for (const torch of out) {
    const stick = backToStick(w, torch);
    if (stick.heldBy) told.push({ holder: stick.heldBy, line: rain ? RAINED_OUT : BURNED_OUT });
  }
  return told;
}

/** Why a torch can't be lit in the rain (light_torch, and Stage 6's torch recipe). */
export const TORCH_RAIN = "It's raining too hard: a torch would go out at once.";

function lightTorch(ctx: ToolContext): ToolResult {
  const { world, agent } = ctx;
  const stick = agent.inventory.length ? heldItem(ctx, 'stick') : undefined;
  if (!stick || stick.kind !== 'stick') return { ok: false, message: 'You need to hold a stick to make a torch.' };
  if (raining(ctx)) return { ok: false, message: TORCH_RAIN };
  const fire = litFireNear(world, agent.pos);
  if (!fire) return { ok: false, message: 'You need a lit campfire or fireplace within 2 m to light a torch.' };
  const torch = lightTorchFrom(world, agent, stick, ctx.sys.homes);
  const lit = `You lit a torch (${torch.id}) at the ${objectLabel(fire)}. It burns for about an island hour.`;
  return { ok: true, message: `${lit}${feetWords(torch.heldBy === agent.id)}` };
}

// ---------- set_fire ----------

/**
 * What set_fire (or shoot_fire, Task 7.6) aims at: the cells that make it up with centres between lo and hi (metres), what
 * it is called in every line (`what(cell, owner)(whose)`), what its crime is about, the height it stands at (null: any)
 * and its walk goal. For a shot: where it is (`at`), what a shot that sets nothing alight hits (`hit`), and what the
 * power's event names (`id`: an object's id, or the spot as x,y or x,y,h).
 */
export interface FireTarget {
  cells(lo: number, hi: number): number[];
  what(cell: number, owner: Owner): (whose: string | null) => string;
  crimeTarget(cell: number): string;
  base: number | null;
  goal: string;
  at: XY; hit: string; id: string;
}

/** The cells in the columns within `r` metres of `at`, with centres between lo and hi. */
function columnsAround(w: World, at: XY, r: number, lo: number, hi: number): number[] {
  const g = w.grid;
  const { nx, ny, nh } = g.dims;
  const [i0, j0, k0] = g.cellOf(at.x - r, at.y - r, lo);
  const [i1, j1, k1] = g.cellOf(at.x + r, at.y + r, hi);
  const out: number[] = [];
  for (let k = Math.max(0, k0); k <= Math.min(nh - 1, k1); k++) {
    for (let j = Math.max(0, j0); j <= Math.min(ny - 1, j1); j++) {
      for (let i = Math.max(0, i0); i <= Math.min(nx - 1, i1); i++) {
        const c = g.centerOf(i, j, k);
        if (dist2(c, at) <= r + EPS && c.h >= lo && c.h <= hi) out.push(g.index(i, j, k));
      }
    }
  }
  return out;
}

/** An object as a target: a sign or crate burns in the cell it stands in, furniture by its cells, a building by its blocks. */
function objectTarget(w: World, o: WorldObject): FireTarget {
  const between = (cells: number[], lo: number, hi: number) => cells.filter((c) => { const h = centreOf(w, c).h; return h >= lo && h <= hi; });
  const cells = (lo: number, hi: number): number[] => {
    if (o.kind === 'sign' || o.kind === 'crate') { const c = footCell(w, o); return c === null ? [] : between([c], lo, hi); }
    if (cellsOf(o).length) return between(cellsOf(o), lo, hi);
    if (o.kind === 'home' || o.kind === 'town_hall') return partsOf(w, o, lo, hi);
    return columnsAround(w, o.pos, o.radius + CELL / 2, lo, hi);
  };
  return {
    cells, what: () => (whose) => `${whose ?? 'the'} ${objectLabel(o)}`, crimeTarget: () => o.id, base: o.pos.h, goal: objectLabel(o),
    at: { x: o.pos.x, y: o.pos.y }, hit: `the ${objectLabel(o)}`, id: o.id,
  };
}

/** A block given as x,y (any height there) or x,y,h (that cell). */
function spotTarget(w: World, x: number, y: number, h: number | null): FireTarget {
  const named = h === null ? null : w.grid.index(...w.grid.cellOf(x, y, h));
  const name = (cell: number) => BLOCKS[w.grid.data[cell]].name.toLowerCase();
  return {
    cells: (lo, hi) => (named !== null ? [named] : columnsAround(w, w.grid.centerOf(...w.grid.cellOf(x, y, 0)), 0, lo, hi))
      .filter((c) => { const ch = centreOf(w, c).h; return ch >= lo && ch <= hi; }),
    what: (cell, owner) => {
      const block = `${name(cell)} block at ${xyz(centreOf(w, cell))}`;
      return (whose) => (whose ? `${whose} ${block}` : owner === 'public' ? `a public ${block}` : `a ${block}`);
    },
    crimeTarget: (cell) => `${name(cell)} block at ${xyz(centreOf(w, cell))}`,
    base: null,
    goal: `the spot ${x},${y}`,
    at: { x, y }, hit: 'the ground', id: h === null ? `${x},${y}` : `${x},${y},${h}`,
  };
}

/** What the text names, or why it can't be set on fire (set_fire, and shoot_fire at anything but an agent or a zombie). */
export function fireTarget(ctx: ToolContext, text: string): FireTarget | Outcome {
  const { world } = ctx;
  const m = SPOT.exec(text);
  if (m) {
    const [x, y, h] = [Number(m[1]), Number(m[2]), m[3] === undefined ? null : Number(m[3])];
    if (!world.inBounds(x, y)) return { ok: false, message: "That spot is outside the island's waters." };
    const k = h === null ? 0 : world.grid.cellOf(x, y, h)[2];
    if (k < 0 || k >= world.grid.dims.nh) return WONT_BURN;
    return spotTarget(world, x, y, h);
  }
  const t = world.resolveTarget(text, ctx.agent.pos);
  switch (t.kind) {
    case 'error': return { ok: false, message: t.message };
    case 'agent': return { ok: false, message: "You can't set fire to people." };
    case 'item': return { ok: false, message: `You can't set fire to the ${ITEM_DEFS[t.item.kind].name} (${t.item.id}).` };
    case 'object': return objectTarget(world, t.obj);
    case 'place': {
      const o = structureAt(world, t.place);
      return o ? objectTarget(world, o) : { ok: false, message: GUIDE };
    }
    default: return { ok: false, message: GUIDE };
  }
}

/** Why nothing can be set on fire right now (jail, this decision's fire spent, rain, no torch, the cap), or null. */
function refusal(ctx: ToolContext): Outcome | null {
  const fire = ctx.sys.fire;
  if (!fire) return NO_FIRE;
  if (ctx.sys.jailed?.(ctx.agent.id)) return JAILED;
  if (ctx.turn?.has('set_fire')) return ONCE;
  if (raining(ctx)) return RAIN;
  const torch = ctx.agent.inventory.map((id) => ctx.world.items.get(id)).find((it) => it?.kind === 'torch');
  if (!torch) return hasTool(ctx, 'light_torch') ? NO_TORCH : NO_TORCH_BARE;
  if (fire.burningCount() >= FIRE.maxBurning) return TOO_MUCH;
  return null;
}

/** What lighting a cell says to the one who lit it (`done`), to its owner (`told`) and to anyone in sight (`seen`). */
interface FireWords { done(what: string): string; told(o: string, what: string): string; seen(o: string, what: string): string }

const SET_FIRE_WORDS: FireWords = {
  done: (what) => `You set fire to ${what}.`, told: (o, what) => `${o} set fire to ${what}.`, seen: (o, what) => `You saw ${o} set fire to ${what}.`,
};
/** shoot_fire's words (Task 7.6). */
const SHOT_WORDS: FireWords = {
  done: (what) => `You shot fire at ${what}. It's burning.`, told: (o, what) => `${o} shot fire at ${what}.`, seen: (o, what) => `You saw ${o} shoot fire at ${what}.`,
};

/**
 * Lights the cell, and records arson when it isn't solely the agent's (spec §11.3): its owner is the victim, or nobody
 * for public property and nature; the owner and anyone in sight are told. The crime is linked to the fire, whose end
 * notes the blocks burned in the crime's target. The one path for set_fire and shoot_fire (Ruling HA).
 */
function light(ctx: ToolContext, t: FireTarget, cell: number, words: FireWords): Outcome {
  const { world, agent } = ctx;
  const fire = ctx.sys.fire!;
  if (!fire.canIgnite(world, cell)) return fire.burningCount() >= FIRE.maxBurning ? TOO_MUCH : fire.isBurning(cell) ? BURNING : WONT_BURN;
  const owner = fireOwner(world, cell);
  const what = t.what(cell, owner);
  if (owner === agent.id) {
    fire.ignite(world, cell, agent.id);
    return { ok: true, message: words.done(what('your own')) };
  }
  const victim = owner === 'public' || owner === 'nature' ? null : world.agents.get(owner) ?? null;
  const theirs = owner === 'public' || owner === 'nature' ? null : `${victim?.name ?? 'someone'}'s`;
  const o = agent.name;
  const crime = ctx.sys.crimes?.record(world, 'arson', agent, victim, t.crimeTarget(cell), ctx.emit,
    (witness) => (witness.id === victim?.id ? words.told(o, what('your')) : words.seen(o, what(theirs)))) ?? null;
  fire.ignite(world, cell, agent.id, crime);
  return { ok: true, message: words.done(what(theirs)) };
}

/** The candidate cells that can catch: they burn and are not burning yet. */
function burnable(ctx: ToolContext, cells: number[]): number[] {
  const objectCells = fuelObjectCells(ctx.world);
  return cells.filter((c) => !ctx.sys.fire!.isBurning(c) && isFuel(ctx.world, c, objectCells));
}

/** The cell nearest the agent's chest. */
function nearestToChest(world: World, agent: AgentBody, cells: number[]): number {
  const chest = { ...agent.pos, h: agent.pos.h + CHEST_H };
  return cells.reduce((best, c) => (dist3(centreOf(world, c), chest) < dist3(centreOf(world, best), chest) ? c : best));
}

/**
 * Lights the burnable cell of the target nearest the agent's chest within reach (2 m across, from just below its feet to
 * above its head), after a walk up to the nearest one if none is. `walked`: the walk already got there (no chase).
 */
function tryLight(ctx: ToolContext, t: FireTarget, walked: boolean): ToolResult {
  const { world, agent } = ctx;
  const no = refusal(ctx);
  if (no) return no;
  const feet = agent.pos.h;
  const near = burnable(ctx, t.cells(feet - REACH_H.down, feet + REACH_H.up)).filter((c) => dist2(agent.pos, centreOf(world, c)) <= FIRE_REACH + EPS);
  if (near.length) {
    const lit = light(ctx, t, nearestToChest(world, agent, near), SET_FIRE_WORDS);
    if (lit.ok) ctx.turn?.add('set_fire');                       // Ruling BW is set_fire's own: a power's shot doesn't count
    return lit;
  }
  if (walked) return { ok: false, message: `You can't reach anything there that burns from here.` };
  const [lo, hi] = t.base === null ? [-Infinity, Infinity] : [t.base - REACH_H.down, t.base + REACH_H.up];
  const all = t.cells(lo, hi);
  const cells = burnable(ctx, all);
  if (!cells.length) return all.some((c) => ctx.sys.fire!.isBurning(c)) ? BURNING : WONT_BURN;
  const goal = cells.reduce((best, c) => (dist2(agent.pos, centreOf(world, c)) < dist2(agent.pos, centreOf(world, best)) ? c : best));
  return walkUpTo(ctx, centreOf(world, goal), t.goal, FIRE_REACH, () => outcome(tryLight(ctx, t, true)));
}

function setFire(ctx: ToolContext, raw: string): ToolResult {
  const no = refusal(ctx);
  if (no) return no;
  const text = raw.trim();
  if (!text) return { ok: false, message: 'Say what to set on fire.' };
  const t = fireTarget(ctx, text);
  return 'ok' in t ? t : tryLight(ctx, t, false);
}

/**
 * shoot_fire at a thing or a spot (Task 7.6, Ruling HA): from where the shooter stands, the burnable cell of `t` nearest
 * its chest catches through `light` (canIgnite, fireOwner, the arson record and the witness lines), in the shot's words.
 * Not ok, and the power not spent, only where set_fire is refused too: an island without fire, or jail (a shot could burn
 * a way out). A target that can't catch (rain, too much burning already, already burning, nothing that burns) takes the
 * shot all the same, and the result says what happened.
 */
export function shootFire(ctx: ToolContext, t: FireTarget): Outcome {
  const fire = ctx.sys.fire;
  if (!fire) return NO_FIRE;
  if (ctx.sys.jailed?.(ctx.agent.id)) return JAILED;
  const missed = (why: Outcome): Outcome => ({ ok: true, message: `You shot fire at ${t.hit}. ${why.message}` });
  if (raining(ctx)) return missed(RAIN);
  if (fire.burningCount() >= FIRE.maxBurning) return missed(TOO_MUCH);
  const all = t.cells(-Infinity, Infinity);
  const cells = burnable(ctx, all);
  if (!cells.length) return all.some((c) => fire.isBurning(c)) ? missed(BURNING) : { ok: true, message: `The fire hits ${t.hit} and goes out.` };
  const lit = light(ctx, t, nearestToChest(ctx.world, ctx.agent, cells), SHOT_WORDS);
  return lit.ok ? lit : missed(lit);
}

// ---------- put_out_fire ----------

function putOut(ctx: ToolContext, raw: string): ToolResult {
  const { world, agent } = ctx;
  const fire = ctx.sys.fire;
  if (!fire) return NO_FIRE;
  let at: XY;
  if (/^(the |a )?fire$/.test(norm(raw))) {
    const near = fire.nearest(world, agent.pos, world.clock.sightRange());
    if (!near) return { ok: false, message: "You don't see a fire." };
    at = near.at;
  } else {
    const t = world.resolveTarget(raw, agent.pos);
    if (t.kind === 'error') return { ok: false, message: t.message };
    at = t.at;
  }
  if (!fire.burningNear(world, at, FIRE_REACH).length) return { ok: false, message: "There's no fire there." };
  if (dist2(agent.pos, at) > FIRE_REACH + EPS) {
    return walkThen(ctx, at, 'the fire', FIRE_REACH, { tool: 'put_out_fire', args: { target: `${at.x},${at.y}` } });
  }
  const activity: Activity = {
    kind: 'timed', untilT: world.t + PUT_OUT_SECONDS, label: 'putting out a fire', anim: 'idle',
    finish: () => {
      const cells = fire.burningNear(world, at, FIRE_REACH);
      const others = cells.filter((c) => fireOwner(world, c) !== agent.id).length;
      const n = fire.extinguishNear(world, at, FIRE_REACH);
      if (!n) return 'The fire there had already gone out.';
      ctx.emit({ type: 'fire', action: 'out', by: agent.id, cells: n, othersCells: others });
      return `You put out the fire there (${n} burning ${n === 1 ? 'block' : 'blocks'}).`;
    },
  };
  return { ok: true, message: 'You beat at the flames.', activity, finish: (out) => ({ ok: true, message: out ?? '' }) };
}

// ---------- the tools ----------

/** Ruling AG: fire only starts from set_fire, and the fire tools come with the crime tools, whenever more than one agent lives here. */
const twoOrMore = (run: RunConfig): boolean => run.agents.length > 1;

export const FIRE_TOOLS: ToolDef[] = [
  {
    name: 'light_torch', stage: 4, kind: 'instant', category: 'working', available: twoOrMore, params: {},
    description: 'Light a stick you hold at a lit campfire or fireplace within 2 m. '
      + 'The torch burns about an island hour, then is a stick again; rain puts it out at once.',
    run: (ctx) => lightTorch(ctx),
  },
  {
    name: 'set_fire', stage: 4, kind: 'activity', category: 'working', available: twoOrMore,
    params: {
      target: {
        type: 'string', required: true,
        description: 'An id, or a block as x,y or x,y,h (metres).',
      },
    },
    description: 'With a lit torch you hold, from within 2 m: a sign, tree or bush, furniture, a building or a block. '
      + 'Fire spreads to nearby wood, leaves, cloth and dry flowers; what burns is gone once its flames die. '
      + "Stone, earth, sand and grass don't burn; rain puts every fire out. If what burns isn't only yours, "
      + 'its owner and everyone in sight learn of it, also when fire spreads to it. One fire per turn.',
    run: (ctx, args) => setFire(ctx, String(args.target)),
  },
  {
    name: 'put_out_fire', stage: 4, kind: 'activity', category: 'working', available: twoOrMore,
    params: {
      target: { type: 'string', required: true, description: '"fire" for the nearest fire you see, or a place, an id or x,y.' },
    },
    description: 'Put out the flames within 2 m of it, in a few seconds.',
    run: (ctx, args) => putOut(ctx, String(args.target)),
  },
];
