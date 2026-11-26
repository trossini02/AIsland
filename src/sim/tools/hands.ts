import type { ToolCall } from '../../shared/agentTypes';
import type { AgentId } from '../../shared/config';
import type { AgentBody, Item, ItemKind } from '../../shared/entities';
import type { AnimState } from '../../shared/events';
import { bearingDeg, compass8, dist2, type Pos, type XY } from '../../shared/geometry';
import { ITEM_DEFS, kindKey, matchesKind, pluralOf } from '../../shared/items';
import { bagFull } from '../bag';
import { walkFrom } from '../beds';
import { doorOfHome, inwardOf } from '../doors';
import type { PathResult } from '../nav';
import { ITEM_USE } from '../itemUse';
import { itemOwner } from '../law/homes';
import { letGo, release } from '../law/ownership';
import { inJail } from '../law/police';
import { type Activity, GRAVITY } from '../movement';
import { breakBigRock, THROW } from '../physics';
import { agentByName, agentCalled, type Refusal } from '../sight';
import { ITEM_RANGE, REACH, REACH_UP, type Target, type World } from '../world';
import { buildAt, materialNamed } from './craft';
import { MATERIAL_WORDS, buildsWith } from './materials';
import { placeChest, placeDoor } from './placing';
import { COUNT_PARAM, DIRECTION_WORDS, HELD } from './params';
import { hasTool, type ToolContext, type ToolDef, type ToolResult } from './registry';

const always = () => true;
/** How near (across, metres) place_block sets a block down, hangs a door or sets down a chest: the walk there stops this close. */
export const PLACE_REACH = 2;
/** A name as typed, for matching: lower case, with underscores and runs of spaces as one space. */
export const norm = (s: string): string => s.trim().toLowerCase().replace(/[_\s]+/g, ' ');
/** "shell (shell#3)". */
export const itemLabel = (it: Item): string => `${ITEM_DEFS[it.kind].name} (${it.id})`;
const NOT_HELD: ToolResult = { ok: false, message: "You aren't holding that." };
/** What a tool says when the thing doesn't fit in the agent's bag (Task 3.6). */
export const BAG_FULL: ToolResult = { ok: false, message: 'Your bag is full.' };
/** Up a tree, the ground is out of reach (Ruling GO's words, as forage and dive say them; sim M1 for picking things up). */
export const COME_DOWN: ToolResult = { ok: false, message: 'Come down from the tree first.' };

/** A tool's result as a plain outcome (what a walk's arrival hands back). */
export const outcome = (r: ToolResult): { ok: boolean; message: string } => ({ ok: r.ok, message: r.message });

export { kindKey, matchesKind };

/**
 * The held items a name names, in the order held: the one with that id (stone#3), else every one of that kind (stone), in
 * the singular or the plural. With no name, the last one picked up. A tool that uses things up picks among them (Ruling GQ).
 */
export function heldNamed(ctx: ToolContext, name: unknown): Item[] {
  const held = ctx.agent.inventory.map((id) => ctx.world.items.get(id)).filter((it): it is Item => !!it);
  if (typeof name !== 'string' || !name.trim()) return held.slice(-1);
  const key = norm(name);
  const byId = held.filter((it) => norm(it.id) === key);
  return byId.length ? byId : held.filter((it) => matchesKind(it.kind, name));
}

/** A held item named by its id (stone#3) or its kind (stone), in the singular or the plural. With no name, the last one picked up. */
export function heldItem(ctx: ToolContext, name: unknown): Item | undefined {
  return heldNamed(ctx, name)[0];
}

/** An item the agent wears, named by id or kind (worn items are not in its hands). */
export function wornItem(ctx: ToolContext, name: unknown): Item | undefined {
  if (typeof name !== 'string' || !name.trim()) return undefined;
  const key = norm(name);
  const worn = ctx.agent.wearing.map((id) => ctx.world.items.get(id)).filter((it): it is Item => !!it);
  return worn.find((it) => norm(it.id) === key) ?? worn.find((it) => matchesKind(it.kind, name));
}

/** The agent who wears this item, if anyone does. */
export function wearerOf(world: World, item: Item): AgentBody | undefined {
  const a = item.heldBy ? world.agents.get(item.heldBy) : undefined;
  return a?.wearing.includes(item.id) ? a : undefined;
}

export { release };

/** How many a `count` param asks for (Task 3.6): a whole number, at least 1; 1 when it is left out. */
export const countOf = (raw: unknown): number => (typeof raw === 'number' && Number.isFinite(raw) ? Math.max(1, Math.floor(raw)) : 1);

/** Things of one kind as a result line names them: "the stick (stick#3)" for one, as before the bag; "4 sticks" for more. */
export const howMany = (items: readonly Item[]): string =>
  (items.length === 1 ? `the ${itemLabel(items[0])}` : `${items.length} ${pluralOf(items[0].kind)}`);

/** The held things of `first`'s kind, `first` first, then the others in the order held. */
export function heldOfKind(world: World, agent: AgentBody, first: Item): Item[] {
  const rest = agent.inventory.map((id) => world.items.get(id)).filter((it): it is Item => !!it && it.kind === first.kind && it.id !== first.id);
  return [first, ...rest];
}

/** Puts the item in the agent's hands, out of anyone else's. Who owns it is not touched. */
export function grab(world: World, agent: AgentBody, item: Item): void {
  const holder = item.heldBy && item.heldBy !== agent.id ? world.agents.get(item.heldBy) : undefined;
  if (holder) holder.inventory = holder.inventory.filter((id) => id !== item.id);
  item.heldBy = agent.id;
  item.vel = null;
  item.pos = { x: agent.pos.x, y: agent.pos.y, h: agent.pos.h + THROW.handHeight };
  agent.inventory.push(item.id);
}

/**
 * Whether picking up `item` now would be a new theft: it is another agent's (`itemOwner`, Ruling CH included), and this
 * agent's theft of it isn't on record since its owner last held it (Task 3.8: picking up again what the agent already
 * stole is the same theft, `stoleBefore`; Ruling OF: once the owner got it back, taking it again is a new one).
 */
export function wouldSteal(ctx: ToolContext, item: Item): boolean {
  const owner = itemOwner(item, ctx.sys.homes);
  return owner !== null && owner !== ctx.agent.id && !ctx.sys.crimes?.stoleBefore(ctx.agent.id, owner, item.id);
}

/**
 * Picks up an item lying on the ground (spec §11.3: everything picked up is owned). An unowned item becomes the
 * agent's own, and its own is just picked up (its owner holds it again: Ruling OF). One that belongs to another agent,
 * alive or dead, stays theirs and taking it is theft: a `take` event from the owner and a theft crime, unless it is the
 * same theft again (`wouldSteal`). Ruling CH: nobody's thing lying in an owned home is that home owner's, so it becomes
 * theirs either way. Returns whose it is when that is another agent (a theft, or the same one again), else null.
 */
export function pickUpFromGround(ctx: ToolContext, item: Item): AgentId | null {
  const { world, agent } = ctx;
  const owner = itemOwner(item, ctx.sys.homes);
  const theft = wouldSteal(ctx, item);
  grab(world, agent, item);
  if (owner === null || owner === agent.id) {
    item.owner = agent.id;
    ctx.sys.crimes?.recovered(agent.id, item.id);
    return null;
  }
  item.owner = owner;
  if (theft) {
    ctx.emit({ type: 'take', by: agent.id, from: owner, itemKind: item.kind, theft: true });
    ctx.sys.crimes?.record(world, 'theft', agent, world.agents.get(owner) ?? null, item.id, ctx.emit);
  }
  return owner;
}

/**
 * The path cut at its first point within `slack` of `at` where `ok` holds too, so the walk ends beside the goal, not on
 * it. `ok`: what the arrival needs of the spot besides being near (Ruling OE: a walk to use an object is cut where the
 * hands reach it, in its room with no wall between, not merely near it). A cut walk or swim leg ends at the floor's height
 * along it; a cut climb ends at the height of the leg's end it stops nearer, never part-way up the rock face.
 */
export function stopWithin(path: PathResult, at: { x: number; y: number }, slack: number, ok: (p: Pos) => boolean = () => true): PathResult {
  const limit = slack - 0.3;
  const fits = (p: Pos): boolean => dist2(p, at) <= limit && ok(p);
  const i = path.points.findIndex((p, n) => n > 0 && fits(p));
  if (i < 0) return path;
  const from = path.points[i - 1];
  const to = path.points[i];
  let lo = 0;                                     // fraction along the leg: lo doesn't fit, hi does
  let hi = 1;
  for (let n = 0; n < 30; n++) {
    const mid = (lo + hi) / 2;
    const p = { x: from.x + (to.x - from.x) * mid, y: from.y + (to.y - from.y) * mid, h: from.h + (to.h - from.h) * mid };
    if (fits(p)) hi = mid; else lo = mid;
  }
  const h = path.modes[i - 1] === 'climb' ? (hi <= 0.5 ? from.h : to.h) : from.h + (to.h - from.h) * hi;
  const end = { x: from.x + (to.x - from.x) * hi, y: from.y + (to.y - from.y) * hi, h };
  return { points: [...path.points.slice(0, i), end], modes: path.modes.slice(0, i), reached: true, lengthM: path.lengthM };
}

const NO_WAY = "You can't find a way there from here.";

/**
 * How far out from a door its doorstep is (whole-branch review sim I-1): beyond the door's opening distance (DOOR_OPEN_M,
 * 1 m), so someone waiting there doesn't hold the door open for the zombies.
 */
const DOORSTEP_M = 1.5;

/**
 * The doorstep of the home whose inside holds `seen`, when that is another agent's home the walker doesn't live in
 * (whole-branch review sim I-1: sight goes through walls, so a sighting can lie in someone's bed, and walking there would
 * be trespassing): DOORSTEP_M out from its door, straight out; with its door gone, the spot DOORSTEP_M outside its
 * footprint nearest `seen`. `whose`: "Green's". Null when the spot is in no home, in a home nobody owns, or in one the
 * walker lives in.
 */
export function doorstepOf(ctx: ToolContext, seen: XY): { at: XY; whose: string } | null {
  const { world, agent, sys } = ctx;
  const home = sys.homes?.homeAt(seen);
  if (!home || home.owner === null || sys.homes!.livesIn(home.owner, agent.id)) return null;
  const whose = `${world.agents.get(home.owner)?.name ?? 'someone'}'s`;
  const obj = world.objects.get(home.id);
  const door = obj ? doorOfHome(world, obj) : null;
  const inward = door ? inwardOf(door) : null;
  if (door && inward) return { at: { x: door.pos.x - inward.x * DOORSTEP_M, y: door.pos.y - inward.y * DOORSTEP_M }, whose };
  const r = home.area;
  const x = Math.min(r.x1, Math.max(r.x0, seen.x)), y = Math.min(r.y1, Math.max(r.y0, seen.y));
  const out = [{ x: r.x0 - DOORSTEP_M, y }, { x: r.x1 + DOORSTEP_M, y }, { x, y: r.y0 - DOORSTEP_M }, { x, y: r.y1 + DOORSTEP_M }];
  return { at: out.sort((a, b) => dist2(a, seen) - dist2(b, seen))[0], whose };
}

/**
 * A walk activity's `doorstep` (the owner, 2026-11-26: no trespassing by mistake): where its way ends in another agent's
 * home, that home's doorstep, where the action queue stops it while going in would be trespassing (Homes.trespassAt).
 */
export function doorstepFor(ctx: ToolContext, path: PathResult): { doorstep?: { at: XY; whose: string } } {
  const doorstep = doorstepOf(ctx, path.points[path.points.length - 1]);
  return doorstep ? { doorstep } : {};
}

/**
 * The way from the agent to `at` for a walk that counts as arrived within `slack`, or the words why there is none
 * (`noWay` when there is no path at all). A prisoner's way keeps inside its jail cell (Task 4.6), and one that can't
 * end within `slack` of `at` is refused in the jail's words ("You're in jail until Day 2, 03:00."): no walk leads out.
 * A sleeper in a bed plans from where it gets up (walkFrom).
 */
export function wayTo(ctx: ToolContext, at: XY, slack: number, noWay = NO_WAY): PathResult | { message: string } {
  const police = ctx.sys.police;
  const cell = police?.cellOf(ctx.agent.id) ?? null;
  const path = ctx.nav.findPath(walkFrom(ctx.agent), at, cell ?? undefined);
  if (!path) return { message: noWay };
  if (cell && !path.reached && dist2(path.points[path.points.length - 1], at) > slack) {
    return { message: inJail(ctx.world, police!.jailedUntil(ctx.agent.id)!) };
  }
  return path;
}

/**
 * A living agent other than the caller, by name (Task 7.2's follow, whisper and tag), or the refusal: `self` when the name
 * is the caller's own, agentByName's for a hider (Ruling GH), else "There's nobody called … here.". `deadToo`: a dead agent
 * is found as well, for a tool that says so itself (Task 7.3's care tools: "Green isn't alive."). `abstract`: the tool
 * only names the agent (Ruling GI), so it is found by agentCalled, a hider too (Task 7.7's answers and break_up).
 */
export function otherAgent(ctx: ToolContext, name: string, self: string, deadToo = false, abstract = false): AgentBody | Refusal {
  if (norm(name) === norm(ctx.agent.name)) return { ok: false, message: self };
  const match = (a: AgentBody): boolean => a.id !== ctx.agent.id && (deadToo || a.alive);
  const found = abstract ? agentCalled(ctx.world, name, match) : agentByName(ctx.world, ctx.agent.pos, name, match);
  return found ?? { ok: false, message: `There's nobody called ${name} here.` };
}

/** What a timed activity may have besides its time and pose (Task 7.7's hold): an early end, and what being cut short says. */
type TimedExtras = Partial<Pick<Extract<Activity, { kind: 'timed' }>, 'endWhen' | 'cut' | 'holds' | 'work'>>;

/**
 * An activity of `seconds` whose end does `act`, which checks everything again; the call's result is what `act` said (the
 * timed tools of Stage 6 and Task 7.3: chop, mine, dig, craft, build, forage, dive, the kitchen's, tend…). `more`: an
 * `endWhen` that ends it early (then `act` says how), a `cut` (Task 7.7's hold) and whose hand it `holds` (for the island) and its `work` kind (for the island).
 */
export function timed(
  ctx: ToolContext, seconds: number, label: string, act: () => { ok: boolean; message: string }, anim: AnimState = 'idle', more: TimedExtras = {},
): ToolResult {
  let done = { ok: false, message: '' };
  const activity: Activity = {
    kind: 'timed', untilT: ctx.world.t + seconds, label, anim,
    ...(more.endWhen ? { endWhen: more.endWhen } : {}), ...(more.cut ? { cut: more.cut } : {}), ...(more.holds ? { holds: more.holds } : {}), ...(more.work ? { work: more.work } : {}),
    finish: () => { done = act(); return done.message; },
  };
  return { ok: true, message: `You start ${label}.`, activity, finish: () => done };
}

/** What handReach needs of a body: an agent, or a zombie as `{ name: its id, pos }`. */
export type Reacher = Pick<AgentBody, 'name' | 'pos' | 'upIn'>;

/**
 * The one reach test of every hand-to-hand act on another agent (Ruling GN): attack, take from its hands, give, feed, tend,
 * wake_up, help_up, pay, a trade's swap, a hug or a high five, tag, arrest. Across, `to` must be within REACH: 'near', or
 * 'far' (the tool walks up first, or says it moved away). Up and down, between an agent up a tree and one that isn't up
 * the same tree, it must be within REACH_UP, the height that stops a zombie's hit; else no walk mends it and this is the
 * refusal. Two climbers in the same tree reach each other as anyone does. Talking, looking and pointing never ask. A
 * zombie (`to` named by its id) is reached the same way: one that can't hit a climber can't be hit by it either.
 */
export function handReach(from: Reacher, to: Reacher): 'near' | 'far' | Refusal {
  const apart = (from.upIn || to.upIn) && from.upIn !== to.upIn;
  if (apart && Math.abs(from.pos.h - to.pos.h) > REACH_UP + 1e-9) {
    return { ok: false, message: to.upIn ? `${to.name} is up in a tree, out of reach.` : `You're up in a tree; ${to.name} is out of reach.` };
  }
  return dist2(from.pos, to.pos) <= REACH ? 'near' : 'far';
}

/** The standard words for a walk that ended `left` metres short of where it was going. */
export function stoppedShort(left: number): { ok: false; message: string } {
  return { ok: false, message: `You can't get all the way there; you stopped ${Math.max(1, Math.round(left))} m away.` };
}

/**
 * A walk towards `at`, then `then`. It counts as arrived within `slack` metres. `fits`: why `then` couldn't be done from
 * where the walk will end (`end`, its last point, at the height the agent will stand), or null; then it never sets off.
 */
export function walkThen(
  ctx: ToolContext, at: { x: number; y: number }, goal: string, slack: number, then: ToolCall,
  fits?: (end: Pos) => { ok: false; message: string } | null,
): ToolResult {
  const way = wayTo(ctx, at, slack);
  if ('message' in way) return { ok: false, message: way.message };
  const path = stopWithin(way, at, slack);
  const unfit = fits?.(path.points[path.points.length - 1]);
  if (unfit) return unfit;
  const activity: Activity = { kind: 'walk', path, idx: 1, run: false, goal, then, plannedAt: ctx.world.blockChanges, ...doorstepFor(ctx, path) };
  return {
    ok: true, message: `You set off for ${goal} (about ${Math.round(path.lengthM)} m).`, activity,
    finish: () => {
      const left = dist2(ctx.agent.pos, at);
      if (path.reached || left <= slack) return { ok: true, message: `You reached ${goal}.` };
      return stoppedShort(left);
    },
  };
}

/**
 * A walk up to within `slack` of where `at` is now (someone who moves on is not followed), then `act` on arrival. A walk
 * that ends short of that spot fails in the standard words; otherwise `act` checks everything again, since whoever it
 * was for may have moved away meanwhile, and it never starts another walk (no endless chase). `noWay`: the words when
 * there is no path at all. `ok`: what else the spot the walk is cut at needs (stopWithin).
 */
export function walkUpTo(
  ctx: ToolContext, at: { x: number; y: number }, goal: string, slack: number, act: () => { ok: boolean; message: string }, noWay = NO_WAY,
  ok?: (p: Pos) => boolean,
): ToolResult {
  const spot = { x: at.x, y: at.y };
  const way = wayTo(ctx, spot, slack, noWay);
  if ('message' in way) return { ok: false, message: way.message };
  const path = stopWithin(way, spot, slack, ok);
  const activity: Activity = { kind: 'walk', path, idx: 1, run: false, goal, then: null, plannedAt: ctx.world.blockChanges, ...doorstepFor(ctx, path) };
  return {
    ok: true, message: `You set off for ${goal} (about ${Math.round(path.lengthM)} m).`, activity,
    finish: () => {
      const left = dist2(ctx.agent.pos, spot);
      return left > slack ? stoppedShort(left) : act();
    },
  };
}

/** True for a block with another block resting on top of it (only the top one can be picked up). */
export function blockOnTop(ctx: ToolContext, item: Item): boolean {
  if (item.kind !== 'block') return false;
  const { grid } = ctx.world;
  const [ci, cj] = grid.cellOf(item.pos.x, item.pos.y, 0);
  return [...ctx.world.items.values()].some((o) => {
    if (o.id === item.id || o.kind !== 'block' || o.heldBy !== null || o.pos.h <= item.pos.h + 0.01) return false;
    const [i, j] = grid.cellOf(o.pos.x, o.pos.y, 0);
    return i === ci && j === cj;
  });
}

/** What pick_up says when no item is named (Task 6.4B): its param's own words, not go_to's "Say where". */
const WHICH_ITEM = 'Say which item: an id like stone#3, or a kind like stone.';

/**
 * "door" or "chest" names the object first (resolveTarget, Task 3.9), but pick_up takes only items: for such a kind word it
 * means a made one lying loose, the nearest within ITEM_RANGE (a chest crafted into a full bag lies at the feet). An id
 * still names the object, which can't be picked up.
 */
function lyingToo(ctx: ToolContext, named: string, t: Target): Target {
  if (t.kind !== 'object' || named.includes('#') || !(t.obj.kind in ITEM_DEFS)) return t;
  const { world, agent } = ctx;
  const item = [...world.items.values()]
    .filter((it) => it.heldBy === null && it.kind === t.obj.kind && dist2(agent.pos, it.pos) <= ITEM_RANGE)
    .sort((a, b) => dist2(agent.pos, a.pos) - dist2(agent.pos, b.pos))[0];
  return item ? { kind: 'item', item, at: { x: item.pos.x, y: item.pos.y } } : t;
}

function pickUp(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const named = typeof args.item === 'string' ? args.item.trim() : '';
  if (!named) return { ok: false, message: WHICH_ITEM };
  const t = lyingToo(ctx, named, world.resolveTarget(named, agent.pos));
  if (t.kind === 'error') return { ok: false, message: t.message };
  if (t.kind !== 'item') return { ok: false, message: "That isn't something you can pick up." };
  const item = t.item;
  if (item.heldBy === agent.id) return { ok: false, message: 'You are already holding it.' };
  if (item.heldBy) return { ok: false, message: `${world.agents.get(item.heldBy)?.name ?? 'Someone'} is holding it.` };
  if (ctx.flights.has(item.id)) return { ok: false, message: "It's still in the air." };
  if (blockOnTop(ctx, item)) return { ok: false, message: 'Something is on top of it.' };
  const count = countOf(args.count);
  if (bagFull(world, agent, item.kind)) return BAG_FULL;
  if (dist2(agent.pos, item.pos) > REACH) {
    return walkThen(ctx, t.at, `the ${itemLabel(item)}`, REACH, { tool: 'pick_up', args: { item: item.id, ...(count > 1 ? { count } : {}) } });
  }
  if (agent.upIn) return COME_DOWN;                     // under the crown, but the ground is metres below
  const theirs = pickUpFromGround(ctx, item);                    // another agent's: a theft, or the same one again
  const got = [item];
  const others = count > 1 ? othersInReach(ctx, item) : { free: [], skipped: 0 };
  let full = false;
  for (const it of others.free) {
    if (got.length >= count) break;
    if (bagFull(world, agent, item.kind)) { full = true; break; }
    pickUpFromGround(ctx, it);
    got.push(it);
  }
  const n = got.length;
  const owner = theirs ? world.agents.get(theirs)?.name ?? 'someone else' : '';
  const whose = theirs ? ` ${n === 1 ? 'It' : item.id} belongs to ${owner}.` : '';
  const left = others.skipped;
  const short = n >= count ? '' : full ? ' Your bag has no room for more.'
    : left > 0 ? ` The other ${left === 1 ? 'one' : left} within reach ${left === 1 ? 'is' : 'are'} someone else's.`
      : ` There ${n === 1 ? 'was' : 'were'} only ${n} within reach.`;
  return { ok: true, message: `You picked up ${howMany(got)}.${whose}${short}` };
}

/**
 * The other things of `item`'s kind lying within reach that pick_up takes with it for a count (Task 3.6), nearest first:
 * only nobody's and the agent's own, so a count never takes someone else's thing the agent didn't name (Ruling LP's rule);
 * `skipped`: how many of someone else's it left (Ruling NL). Within reach is across and, unlike the one named, up and down
 * too (REACH_UP), so a count gathers nothing from a roof above or down a pit (Ruling NL).
 */
function othersInReach(ctx: ToolContext, item: Item): { free: Item[]; skipped: number } {
  const { world, agent } = ctx;
  const mayTake = (it: Item): boolean => { const owner = itemOwner(it, ctx.sys.homes); return owner === null || owner === agent.id; };
  const lying = [...world.items.values()]
    .filter((it) => it.kind === item.kind && it.id !== item.id && it.heldBy === null && it.vel === null && !ctx.flights.has(it.id)
      && dist2(agent.pos, it.pos) <= REACH && Math.abs(it.pos.h - agent.pos.h) <= REACH_UP + 1e-9 && !blockOnTop(ctx, it))
    .sort((a, b) => dist2(agent.pos, a.pos) - dist2(agent.pos, b.pos));
  const free = lying.filter(mayTake);
  return { free, skipped: lying.length - free.length };
}

function drop(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  if (!agent.inventory.length) return { ok: false, message: 'You are not holding anything.' };
  const item = heldItem(ctx, args.item);
  if (!item) return NOT_HELD;
  const down = heldOfKind(world, agent, item).slice(0, countOf(args.count));
  for (const it of down) letGo(world, agent, it, ctx.sys.homes);
  if (item.kind === 'big_rock') {
    const n = breakBigRock(world, item, 1.0, ctx.rng).length;
    if (n > 0) return { ok: true, message: `You dropped the ${itemLabel(item)}, and ${n} ${n === 1 ? 'block' : 'blocks'} broke off.` };
  }
  return { ok: true, message: `You dropped ${howMany(down)}.` };
}

const DIRECTIONS: Record<string, number> = {
  n: 0, north: 0, ne: 45, northeast: 45, e: 90, east: 90, se: 135, southeast: 135,
  s: 180, south: 180, sw: 225, southwest: 225, w: 270, west: 270, nw: 315, northwest: 315,
};

/** What a direction that is neither a compass word nor degrees gets (throw, and Task 7.2's kick and skip_stone). */
export const BAD_DIRECTION = 'direction must be a compass word like north-east, or degrees (0 is north, 90 is east).';

/** A compass word (north, south-east, ne) or degrees (0 north, 90 east); null when it is neither. */
export function parseDirection(raw: string): number | null {
  const key = raw.trim().toLowerCase().replace(/[-_\s]+/g, '');
  if (key in DIRECTIONS) return DIRECTIONS[key];
  const deg = Number(raw);
  return raw.trim() !== '' && Number.isFinite(deg) ? ((deg % 360) + 360) % 360 : null;
}

/** The strength 0..1 that carries an item `distance` metres from hand height at `angleDeg`. */
function strengthFor(distance: number, angleDeg: number, heavy: boolean): number {
  const a = (angleDeg * Math.PI) / 180;
  const reach = (v: number) => {
    const up = v * Math.sin(a);
    return v * Math.cos(a) * ((up + Math.sqrt(up * up + 2 * GRAVITY * THROW.handHeight)) / GRAVITY);
  };
  let lo = 0;
  let hi = 200;
  for (let n = 0; n < 60; n++) {
    const mid = (lo + hi) / 2;
    if (reach(mid) < distance) lo = mid; else hi = mid;
  }
  const speed = lo / (heavy ? THROW.heavyFactor : 1);
  return Math.min(1, Math.max(0, (speed - THROW.minSpeed) / (THROW.maxSpeed - THROW.minSpeed)));
}

function throwItem(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const item = heldItem(ctx, args.item);
  if (!item) return NOT_HELD;
  const angle = typeof args.angle === 'number' ? args.angle : 45;
  let bearing = agent.facing;
  let distance: number | null = null;
  if (typeof args.target === 'string') {
    const t = world.resolveTarget(args.target, agent.pos);
    if (t.kind === 'error') return { ok: false, message: t.message };
    bearing = bearingDeg(agent.pos, t.at);
    distance = dist2(agent.pos, t.at);
  } else if (typeof args.direction === 'string') {
    const b = parseDirection(args.direction);
    if (b === null) return { ok: false, message: BAD_DIRECTION };
    bearing = b;
  }
  const strength = typeof args.strength === 'number' ? args.strength
    : distance !== null ? strengthFor(distance, angle, item.kind === 'big_rock') : 0.6;
  release(agent, item);
  ctx.flights.start(item, agent, { bearing, elevation: angle, strength }, world.t);
  return { ok: true, message: `You throw the ${itemLabel(item)} ${compass8(bearing)}.` };
}

/** The kind of building material a name names: a lying item's id (plank#4), or a kind word (plank, stone block). The toy block is no material. */
function materialKind(ctx: ToolContext, name: unknown): ItemKind | undefined {
  if (typeof name !== 'string' || !name.trim()) return undefined;
  const word = name.trim();
  const kind = ctx.world.items.get(word)?.kind ?? materialNamed(word);
  return kind && kind !== 'block' && buildsWith(kind) ? kind : undefined;
}

const CANT_PLACE = 'Only a block can be placed.';
const CANT_PLACE_BUILD = `Only a block can be placed, or a ${MATERIAL_WORDS} to build with.`;

function placeBlock(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const item = heldItem(ctx, args.item);
  // Task 3.9: a door the agent made is hung in a doorway, a chest it made set down on the ground (placing.ts).
  if (item?.kind === 'door') return placeDoor(ctx, item, String(args.at));
  if (item?.kind === 'chest') return placeChest(ctx, item, String(args.at));
  // With building on, a building material is built with, as `build` does it (Task 1.7): the one way to build.
  const building = ctx.run.world.abilities.buildCraft && hasTool(ctx, 'build');
  if (building && item?.kind !== 'block') {
    const kind = item ? (buildsWith(item.kind) ? item.kind : undefined) : materialKind(ctx, args.item);
    if (kind) return buildAt(ctx, kind, String(args.at), null);
  }
  if (!item) return NOT_HELD;
  if (item.kind !== 'block') return { ok: false, message: building ? CANT_PLACE_BUILD : CANT_PLACE };
  const t = world.resolveTarget(String(args.at), agent.pos);
  if (t.kind === 'error') return { ok: false, message: t.message };
  if (dist2(agent.pos, t.at) > PLACE_REACH) {
    return walkThen(ctx, t.at, 'the spot', PLACE_REACH, { tool: 'place_block', args: { item: item.id, at: String(args.at) } });
  }
  const [i, j] = world.grid.cellOf(t.at.x, t.at.y, 0);
  const c = world.grid.centerOf(i, j, 0);
  if (!world.inBounds(c.x, c.y)) return { ok: false, message: "That spot is outside the island's waters." };
  letGo(world, agent, item, ctx.sys.homes, c);
  return { ok: true, message: `You placed the ${itemLabel(item)} at ${c.x.toFixed(2)},${c.y.toFixed(2)}.` };
}

function use(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const item = heldItem(ctx, args.item) ?? wornItem(ctx, args.item);
  if (!item) return NOT_HELD;
  const handler = ITEM_USE[item.kind];
  if (handler) return handler(ctx, item, typeof args.target === 'string' ? args.target : undefined);
  return { ok: true, message: 'Nothing special happens.' };
}

/**
 * place_block's manual line; the building-material sentence is there only while the run has build (Ruling GB), and the door
 * and chest words only while it has craft, which makes them (Task 3.9).
 */
const placeText = (builds: boolean, crafts: boolean): string =>
  'Set a held block down there, on the ground or on blocks'
  + (crafts ? ', a door you made into a doorway you built, or a chest you made onto the ground' : '')
  + ', from within 2 m.'
  + (builds ? ` With ${MATERIAL_WORDS} it builds one block there, from within 3 m.` : '');

export const HAND_TOOLS: ToolDef[] = [
  {
    name: 'pick_up', stage: 1, kind: 'activity', category: 'working', available: always,
    params: { item: { type: 'string', required: true, description: 'An id or a kind.' }, count: COUNT_PARAM },
    description: 'A count takes more within reach. Your bag: 5 slots, each up to 10 of one kind of material or food, '
      + 'or one tool or other thing; a big rock fills it alone.',
    run: pickUp,
  },
  {
    name: 'drop', stage: 1, kind: 'instant', category: 'working', available: always,
    params: { item: { type: 'string', description: `${HELD} Default: the last one you picked up.` }, count: COUNT_PARAM },
    description: 'Put it down at your feet.',
    run: drop,
  },
  {
    name: 'throw', stage: 1, kind: 'instant', category: 'playing', available: always,
    params: {
      item: { type: 'string', required: true, description: HELD },
      direction: { type: 'string', description: DIRECTION_WORDS },
      target: { type: 'string', description: 'A place, id, agent or x,y to throw at, instead of direction.' },
      strength: { type: 'number', min: 0, max: 1, description: 'Default 0.6, or enough to reach the target at 45 degrees.' },
      angle: { type: 'number', min: 0, max: 90, description: 'Degrees up from flat; default 45.' },
    },
    description: 'It flies a moment; the result comes after. Heavy things fly much shorter.',
    run: throwItem,
  },
  {
    name: 'place_block', stage: 1, kind: 'activity', category: 'building', available: always,
    params: {
      item: { type: 'string', required: true, description: 'One you hold: an id or kind.' },
      at: { type: 'string', required: true, description: 'x,y, a place or an id.' },
    },
    description: placeText(true, true),
    describe: (has) => placeText(has('build'), has('craft')),
    run: placeBlock,
  },
  {
    name: 'use', stage: 1, kind: 'instant', category: 'working', available: always,
    params: {
      item: { type: 'string', required: true, description: HELD },
      target: { type: 'string', description: 'What to use it on, if anything.' },
    },
    description: 'Use a held item.',
    run: use,
  },
];
