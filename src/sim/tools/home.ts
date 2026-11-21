import type { AgentId, RunConfig } from '../../shared/config';
import { hasHouses } from '../worldgen';
import type { AgentBody, Item, ItemKind, WorldObject } from '../../shared/entities';
import { dist2, type Pos } from '../../shared/geometry';
import { ITEM_DEFS, itemPhrase, matchesKind, pluralOf } from '../../shared/items';
import { DOOR_OPEN_M, doorOfHome } from '../doors';
import { CHEST_SLOTS, chestItems, chestOwner, homeObjectAt, type Home } from '../law/homes';
import { canReach, roomAt, useSpot } from '../reach';
import { agentCalled } from '../sight';
import { OBJECT_RANGE, type World } from '../world';
import { bagFull, chestContents, chestRoom, roomFor } from '../bag';
import { BAG_FULL, countOf, heldItem, heldOfKind, howMany, itemLabel, norm, pickUpFromGround, release, walkUpTo, wouldSteal } from './hands';
import { objectLabel } from './look';
import { AGENT_PARAM, COUNT_PARAM, HELD } from './params';
import { type ToolContext, type ToolDef, type ToolResult } from './registry';

type Outcome = { ok: boolean; message: string };

const NO_HOME: Outcome = { ok: false, message: "You don't have a home." };
const NOT_HELD: Outcome = { ok: false, message: "You aren't holding that." };
const FULL: Outcome = { ok: false, message: 'The chest is full.' };
const SELF: Outcome = { ok: false, message: 'Your home is always open to you.' };

/**
 * Ruling CG: the chest tools, whatever the agent count (a lone agent uses its own). Every island with houses has chests
 * (Task 3.7: a private one in each house and common ones in the village), so they are there on every island a run makes;
 * a run saved on a version-1 Full or Classic island had none to use (`hasHouses`), and its report keeps saying so.
 */
const chestToolsAvailable = (run: RunConfig): boolean => hasHouses(run.world);
/**
 * Every island has a house for each agent (world version 2, Task 3.4), so invitations need only someone to invite (Ruling
 * CG). A run saved on a version-1 Full or Classic island had no homes (`hasHouses`), and its report keeps saying it had no
 * invitations.
 */
const inviteToolsAvailable = (run: RunConfig): boolean => run.agents.length > 1 && hasHouses(run.world);

/** Any agent by name, alive or dead, the caller included: an invitation names it in the abstract, hiding or not (Ruling GI). */
const agentNamed = (ctx: ToolContext, raw: string): AgentBody | null => agentCalled(ctx.world, raw);

/** The island's next midnight (Ruling I: island clock): when an invitation lapses. */
const nextMidnight = (w: World): number => w.clock.tAt(w.clock.dayNumber() + 1, 0, 0);

/** The caller's own home and the guest it names, or why not. */
function ownerAndGuest(ctx: ToolContext, raw: string): { home: Home; guest: AgentBody } | Outcome {
  const home = ctx.sys.homes?.homeOf(ctx.agent.id);
  if (!home) return NO_HOME;
  const guest = agentNamed(ctx, raw);
  if (!guest) return { ok: false, message: `There's nobody called ${raw} here.` };
  if (guest.id === ctx.agent.id) return SELF;
  return { home, guest };
}

function inviteHome(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const found = ownerAndGuest(ctx, String(args.agent));
  if ('ok' in found) return found;
  const { home, guest } = found;
  const { world, agent } = ctx;
  const homes = ctx.sys.homes!;
  if (homes.isInvited(home.id, guest.id, world.t)) return { ok: false, message: `${guest.name} is already invited to your home.` };
  homes.invite(agent.id, guest.id, world.t, nextMidnight(world));
  ctx.sys.sightings?.tell(guest.id, `${agent.name} invited you into ${agent.name}'s home (home ${home.slot}) until midnight.`);
  return { ok: true, message: `You invited ${guest.name} into your home until midnight.` };
}

/**
 * Withdraws the guest's invitation, if it has one; and when the guest is in the caller's home, asks it to leave (Task 3.8,
 * P9): still inside LEAVE_GRACE later, it trespasses. Neither invited nor inside: refused; a partner who lives there
 * (Task 7.7) can't be asked to leave, and the refusal says so.
 */
function uninviteHome(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const found = ownerAndGuest(ctx, String(args.agent));
  if ('ok' in found) return found;
  const { home, guest } = found;
  const { world, agent } = ctx;
  const homes = ctx.sys.homes!;
  const invited = homes.isInvited(home.id, guest.id, world.t);
  const asked = homes.askToLeave(agent.id, guest, world.t);
  if (!invited && !asked) {
    return { ok: false, message: homes.residentOf(agent.id) === guest.id ? `${guest.name} lives in your home.` : `${guest.name} isn't invited to your home.` };
  }
  if (invited) homes.uninvite(agent.id, guest.id);
  if (asked) {
    ctx.sys.sightings?.tell(guest.id, `${agent.name} asked you to leave ${agent.name}'s home.`);
    return { ok: true, message: `You asked ${guest.name} to leave your home.` };
  }
  ctx.sys.sightings?.tell(guest.id, `${agent.name} withdrew your invitation to ${agent.name}'s home.`);
  return { ok: true, message: `You withdrew ${guest.name}'s invitation to your home.` };
}

// ---------- chests ----------

const WHICH_CHEST = 'Say which chest: an id like chest#2, or chest, my chest or common chest for the nearest one.';
/** The marks after a name, as YOU SEE shows it ("chest#2 (chest) (yours)"): a chest named with them is the chest. */
const TRAILING_MARKS = /(\s*\([^()]*\))+$/;
const ID_SHAPE = /^[a-z_]+#\d+$/;
const ITEM_KINDS = Object.keys(ITEM_DEFS) as ItemKind[];

/** The nearest of `chests` within OBJECT_RANGE of the agent, or null. */
function nearestOf(ctx: ToolContext, chests: WorldObject[]): WorldObject | null {
  const { agent } = ctx;
  return chests.filter((c) => dist2(agent.pos, c.pos) <= OBJECT_RANGE)
    .sort((a, b) => dist2(agent.pos, a.pos) - dist2(agent.pos, b.pos))[0] ?? null;
}

/**
 * Who shares a home's private chest with its owner: a partner who moved in (Task 7.7, Ruling NW), or null. A common chest
 * and a chest an agent set down (`state.owner`, Task 3.9) have none.
 */
function sharerOf(ctx: ToolContext, chest: WorldObject): AgentId | null {
  if (chest.state.common === true || typeof chest.state.owner === 'string') return null;
  const owner = chestOwner(ctx.world, chest);
  return owner ? ctx.sys.homes?.residentOf(owner) ?? null : null;
}

/** The agent's own chest, or the one in the home it shares (Ruling NW): what "my chest" names, and a pattern's own (Ruling NZ). */
export const isMine = (ctx: ToolContext, chest: WorldObject): boolean => chestOwner(ctx.world, chest) === ctx.agent.id || sharerOf(ctx, chest) === ctx.agent.id;

/** True when the agent stands where the door of the home the chest is in opens for it: on that home's doorstep. */
function onDoorstepOf(ctx: ToolContext, chest: WorldObject): boolean {
  const home = homeObjectAt(ctx.world, chest.pos);
  const door = home ? doorOfHome(ctx.world, home) : null;
  return door !== null && dist2(ctx.agent.pos, door.pos) <= DOOR_OPEN_M;
}

/**
 * The chest `raw` names (Task 3.7), or the refusal: an id names that chest object; "chest", "my chest" and "common chest"
 * the nearest such chest within OBJECT_RANGE. Only objects are searched. "my chest" is the agent's own, or the one in the
 * home it shares (Ruling NW). "chest" is, in this order: the one in the room the agent stands in; on its own doorstep, its
 * own; else the nearest it can see (Ruling MU: none inside a home it isn't in), or its own. So it never sends the agent
 * into a neighbour's house for a chest nearer through the wall, nor past its own door to a common chest.
 */
function findChest(ctx: ToolContext, raw: string, notChest: string): WorldObject | Outcome {
  const { world, agent } = ctx;
  const id = raw.replace(TRAILING_MARKS, '').trim().toLowerCase();
  const word = norm(id).replace(/^the /, '');
  if (!word) return { ok: false, message: WHICH_CHEST };
  const named = world.objects.get(id);
  if (named) return named.kind === 'chest' ? named : { ok: false, message: notChest };
  if (world.items.has(id)) return { ok: false, message: notChest };
  if (ID_SHAPE.test(id)) return { ok: false, message: `There's no ${id}.` };
  const chests = [...world.objects.values()].filter((o) => o.kind === 'chest');
  const mine = chests.filter((c) => isMine(ctx, c));
  if (word === 'my chest') {
    if (!mine.length) return { ok: false, message: "You don't have a chest." };
    return nearestOf(ctx, mine) ?? { ok: false, message: "Your chest isn't nearby." };
  }
  if (word === 'common chest') {
    return nearestOf(ctx, chests.filter((c) => c.state.common === true)) ?? { ok: false, message: "You don't see any common chest nearby." };
  }
  if (word !== 'chest') return { ok: false, message: WHICH_CHEST };
  const here = roomAt(world, agent.pos);
  const inRoom = here ? chests.filter((c) => roomAt(world, c.pos)?.id === here.id) : [];
  const doorstep = here ? [] : mine.filter((c) => onDoorstepOf(ctx, c));
  const seen = chests.filter((c) => homeObjectAt(world, c.pos) === null || mine.includes(c));
  return nearestOf(ctx, inRoom) ?? nearestOf(ctx, doorstep) ?? nearestOf(ctx, seen) ?? { ok: false, message: "You don't see any chest nearby." };
}

/**
 * `act` now if the object (a chest, or anything else a hand action needs within reach) is in reach (`canReach`: in its
 * room, no wall between), otherwise after a walk to its use spot, in by the door if it stands in a room, out by it if the
 * agent does. The walk is cut at its first point near that spot where the hands reach the object (Ruling OE), so it never
 * ends in a room the object isn't in. `act` checks everything again and never walks (no chase).
 */
export function atObject(ctx: ToolContext, o: WorldObject, act: () => Outcome): ToolResult {
  const reaches = (p: Pos): boolean => canReach(ctx.world, p, o);
  if (reaches(ctx.agent.pos)) return act();
  const { at, slack } = useSpot(ctx.world, ctx.agent.pos, o);
  const arrive = (): Outcome => (reaches(ctx.agent.pos) ? act() : { ok: false, message: `You can't reach the ${o.name} from here.` });
  return walkUpTo(ctx, at, objectLabel(o), slack, arrive, undefined, reaches);
}

/** Things of one kind as a told line names them: "a plank (plank#3)" for one, as give tells it; "6 planks" for more. */
const toldWhat = (items: readonly Item[]): string =>
  (items.length === 1 ? `${itemPhrase(items[0].kind)} (${items[0].id})` : `${items.length} ${pluralOf(items[0].kind)}`);

/**
 * Moves up to `count` held things of `itemId`'s kind, it first, into the chest, as many as fit (P16). Each becomes the
 * chest owner's (nobody's in a common chest) if it was the putter's own or nobody's; anyone else's stays theirs (P8,
 * Ruling BU); a partner who lives in the owner's home keeps its own (Ruling NW). Someone else's chest's owner is told once
 * (Ruling NU), but not by the partner who shares it (Ruling OA). The chest's contents are checked only here, next to it.
 */
function store(ctx: ToolContext, chest: WorldObject, itemId: string, count: number): Outcome {
  const { world, agent } = ctx;
  const item = world.items.get(itemId);
  if (!item || item.heldBy !== agent.id) return NOT_HELD;
  const room = chestRoom(chest, item.kind);
  if (room === 0) return FULL;
  const wanted = heldOfKind(world, agent, item).slice(0, count);
  const moved = wanted.slice(0, room);
  const owner = chestOwner(world, chest);
  const keepsOwn = sharerOf(ctx, chest) === agent.id;
  for (const it of moved) {
    release(agent, it);
    it.pos = { ...chest.pos };
    if (it.owner === null || (it.owner === agent.id && !keepsOwn)) it.owner = owner;
    world.removeItem(it.id);
  }
  chest.state.items = [...chestItems(chest), ...moved];
  world.updateObject(chest);
  if (owner !== null && owner !== agent.id && !keepsOwn) ctx.sys.sightings?.tell(owner, `${agent.name} put ${toldWhat(moved)} in your chest (${chest.id}).`);
  const what = `You put ${howMany(moved)} in the ${chest.state.common === true ? 'common chest' : 'chest'} (${chest.id})`;
  return { ok: true, message: moved.length < wanted.length ? `${what}; it had room for only ${moved.length}.` : `${what}.` };
}

function putIn(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const item = heldItem(ctx, args.item);
  if (!item) return NOT_HELD;
  if (item.kind === 'door' || item.kind === 'chest') return { ok: false, message: `A ${ITEM_DEFS[item.kind].name} doesn't fit in a chest.` };   // P16
  const chest = findChest(ctx, String(args.chest ?? ''), 'You can only put things in a chest.');
  if ('ok' in chest) return chest;
  if (!ITEM_DEFS[item.kind].small) return { ok: false, message: `The ${ITEM_DEFS[item.kind].name} doesn't fit in a chest.` };
  const count = countOf(args.count);
  return atObject(ctx, chest, () => store(ctx, chest, item.id, count));
}

/**
 * Moves one thing out of the chest back into the world, at the chest's spot. Each thing in a chest is its own item (a pile
 * is only how it is told, Task 3.7), so this takes one out of its pile. Whose it is doesn't change: the caller decides what
 * happens to it next (take_from picks it up; build_pattern, Task 4.9, lays it down).
 */
export function outOfChest(ctx: ToolContext, chest: WorldObject, item: Item): void {
  chest.state.items = chestItems(chest).filter((it) => it.id !== item.id);
  ctx.world.updateObject(chest);
  ctx.world.putBackItem(item);
}

/**
 * What a take_from of `raw` and `count` takes from the chest, in order: the first match (by id, the one named; by kind,
 * the taker's own first, then nobody's, then anyone else's), whoever's it is; then, for a count, more of its kind, but only
 * the taker's own and nobody's (Ruling NL). `skipped`: how many of someone else's of that kind it left. Whose a thing is
 * here is its owner, or the chest's owner for one nobody owned (P8). Undefined: nothing of that name in the chest.
 */
function choose(ctx: ToolContext, chest: WorldObject, raw: string, count: number): { picked: Item[]; skipped: number } | undefined {
  const { world, agent } = ctx;
  const items = chestItems(chest);
  const keeper = chestOwner(world, chest);
  const whose = (it: Item): AgentId | null => it.owner ?? keeper;
  const rank = (it: Item): number => (whose(it) === agent.id ? 0 : whose(it) === null ? 1 : 2);
  const key = norm(raw);
  const first = items.find((it) => norm(it.id) === key)
    ?? items.filter((it) => matchesKind(it.kind, raw) || norm(ITEM_DEFS[it.kind].name) === key).sort((a, b) => rank(a) - rank(b))[0];
  if (!first) return undefined;
  const same = items.filter((it) => it.kind === first.kind && it !== first);
  const free = same.filter((it) => rank(it) < 2).sort((a, b) => rank(a) - rank(b));
  return { picked: [first, ...free].slice(0, count), skipped: same.length - free.length };
}

/** The kind a take_from word names, from the agent's own words alone (no look inside): "plank", "planks", "plank#3". */
const kindNamed = (raw: string): ItemKind | undefined => {
  const word = raw.trim().toLowerCase();
  const byId = /^([a-z_]+)#\d+$/.exec(word)?.[1];
  return ITEM_KINDS.find((k) => k === byId || matchesKind(k, word));
};

/**
 * Takes what `choose` picks out of the chest into the agent's bag, as many as fit, each by the pick_up rule (Ruling CE,
 * `pickUpFromGround`): nobody's becomes the taker's, the taker's own is just taken, and anyone else's stays theirs and
 * taking it is theft (one at most per act, so its owner is told once, Ruling NN). Opening the chest is no crime. Someone
 * else's chest's owner is told once (Ruling NU): by the theft line when a theft from it was recorded, else by its own line
 * (also for the same theft again, `wouldSteal`); the partner who shares the chest tells nobody (Ruling OA).
 */
function takeOutOf(ctx: ToolContext, chest: WorldObject, raw: string, count: number): Outcome {
  const { world, agent } = ctx;
  const holds = chestContents(world, chest, agent.id, ctx.sys.homes);
  if (!raw) return { ok: false, message: `Say which item to take out. ${holds}` };
  const chosen = choose(ctx, chest, raw, count);
  if (!chosen) return { ok: false, message: `There is no ${raw} in the chest. ${holds}` };
  const { picked, skipped } = chosen;
  const kind = picked[0].kind;
  const taken = picked.slice(0, roomFor(world, agent, kind));
  if (!taken.length) return BAG_FULL;
  const keeper = chestOwner(world, chest);
  chest.state.items = chestItems(chest).filter((it) => !taken.includes(it));
  world.updateObject(chest);
  let theirs: AgentId | null = null;                           // whose they are, when another agent's
  let stolenFrom: AgentId | null = null;                       // whom a theft was recorded from (not for the same theft again)
  for (const it of taken) {
    world.putBackItem(it);
    it.owner ??= keeper;                                       // nobody's in someone's chest is theirs (P8)
    const theft = wouldSteal(ctx, it);
    const other = pickUpFromGround(ctx, it);
    theirs = other ?? theirs;
    if (theft) stolenFrom = other;
  }
  if (keeper !== null && keeper !== agent.id && stolenFrom !== keeper && sharerOf(ctx, chest) !== agent.id) {
    ctx.sys.sightings?.tell(keeper, `${agent.name} took ${toldWhat(taken)} out of your chest (${chest.id}).`);
  }
  const n = taken.length;
  const owner = theirs ? world.agents.get(theirs)?.name ?? 'someone else' : null;
  const first = taken[0];
  if (n === 1 && count === 1) return { ok: true, message: `You took ${owner ? `${owner}'s` : 'the'} ${itemLabel(first)} out of the chest.` };
  const what = n === 1 ? `${owner ? `${owner}'s` : 'the'} ${itemLabel(first)}` : `${n} ${pluralOf(kind)}`;
  const whose = owner && n > 1 ? ` ${first.id} belongs to ${owner}.` : '';
  if (n < picked.length) return { ok: true, message: `You took ${what} out of the chest; your bag had room for only ${n}.${whose}` };
  const short = n >= count ? '' : skipped > 0
    ? ` The other ${skipped === 1 ? 'one' : skipped} in the chest ${skipped === 1 ? 'is' : 'are'} someone else's.`
    : ` There ${n === 1 ? 'was' : 'were'} only ${n} in the chest.`;
  return { ok: true, message: `You took ${what} out of the chest.${whose}${short}` };
}

function takeFrom(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const chest = findChest(ctx, String(args.chest ?? ''), 'You can only take things out of a chest.');
  if ('ok' in chest) return chest;
  const raw = typeof args.item === 'string' ? args.item.trim() : '';
  const kind = kindNamed(raw);
  if (kind && bagFull(ctx.world, ctx.agent, kind)) return BAG_FULL;
  const count = countOf(args.count);
  return atObject(ctx, chest, () => takeOutOf(ctx, chest, raw, count));
}

const CHEST_PARAM = { type: 'string', required: true, description: 'An id, or chest, my chest or common chest (nearest).' } as const;

export const HOME_TOOLS: ToolDef[] = [
  {
    name: 'invite_home', stage: 4, kind: 'instant', category: 'talking', available: inviteToolsAvailable,
    params: { agent: AGENT_PARAM },
    description: "Into your home until midnight (island time) or until withdrawn; they're told wherever they are. "
      + "Whoever stays in someone else's home uninvited while the owner is out is noticed, and the owner is told.",
    run: inviteHome,
  },
  {
    name: 'uninvite_home', stage: 4, kind: 'instant', category: 'talking', available: inviteToolsAvailable,
    params: { agent: AGENT_PARAM },
    description: "Withdraw your invitation, or ask them to leave your home; they're told.",
    run: uninviteHome,
  },
  {
    name: 'put_in', stage: 4, kind: 'activity', category: 'working', available: chestToolsAvailable,
    params: { chest: CHEST_PARAM, item: { type: 'string', required: true, description: HELD }, count: COUNT_PARAM },
    description: `${CHEST_SLOTS} slots, piled as in your bag. It becomes the chest owner's (nobody's in a common chest) `
      + "unless it is someone else's or yours in a home you share.",    // a partner who moved in keeps only its own (NW)
    run: putIn,
  },
  {
    name: 'take_from', stage: 4, kind: 'activity', category: 'working', available: chestToolsAvailable,
    params: { chest: CHEST_PARAM, item: { type: 'string', required: true, description: 'An id or a kind.' }, count: COUNT_PARAM },
    description: "If they're someone else's, their owner and anyone in sight learn of it.",
    run: takeFrom,
  },
];
