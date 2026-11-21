import type { ToolCall } from '../../shared/agentTypes';
import type { AgentBody, Item, WorldObject } from '../../shared/entities';
import { dist2 } from '../../shared/geometry';
import { ITEM_DEFS } from '../../shared/items';
import { board, boatOf, boatsOf, dropRider, findStop, isRiding, leaving, nearestStop, seaStops, STOP_REACH, tripSecondsLeft, voyageOf, WALK_TO_STOP } from '../boats';
import { buyableKind, buyPrice, COUNTER_REACH, coinsText, MARKET_LISTS, sellPrice } from '../economy';
import { itemOwner } from '../law/homes';
import { mayUse } from '../owned';
import type { Activity } from '../movement';
import type { World } from '../world';
import { heldItem, walkThen, walkUpTo } from './hands';
import type { ToolContext, ToolDef, ToolResult } from './registry';
import { receive } from './survival';

type Places = { world: { places: { market: boolean; onsen: boolean; port: boolean } } };
const marketOn = (run: Places): boolean => run.world.places.market;
const onsenOn = (run: Places): boolean => run.world.places.onsen;
const portOn = (run: Places): boolean => run.world.places.port;
const EPS = 1e-9;
const NO_COUNTER: ToolResult = { ok: false, message: "There's no market counter here." };

/** The market counter nearest the agent. A run saved before the market was stamped has the place but no counter. */
function counterOf(ctx: ToolContext): WorldObject | undefined {
  const all = [...ctx.world.objects.values()].filter((o) => o.kind === 'market_counter');
  return all.sort((a, b) => dist2(ctx.agent.pos, a.pos) - dist2(ctx.agent.pos, b.pos))[0];
}

/**
 * Goes to the counter and does `deal` there. `deal` checks everything and returns the refusal or does the trade; it runs
 * once now when the agent is already in reach (and before walking, so a refusal costs no walk), and again on arrival.
 */
function atCounter(ctx: ToolContext, deal: () => ToolResult | null, finish: () => ToolResult): ToolResult {
  const counter = counterOf(ctx);
  if (!counter) return NO_COUNTER;
  if (dist2(ctx.agent.pos, counter.pos) <= COUNTER_REACH) return deal() ?? finish();
  const refusal = deal();
  if (refusal) return refusal;
  return walkUpTo(ctx, counter.pos, 'the market counter', COUNTER_REACH, () => {
    const now = counterOf(ctx);
    if (!now) return NO_COUNTER;
    return deal() ?? finish();
  });
}

function sell(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const name = String(args.item ?? '');
  let item: Item | undefined;
  let price = 0;
  if (!name.trim()) return { ok: false, message: 'Say which item to sell.' };
  const check = (): ToolResult | null => {
    item = heldItem(ctx, name);
    if (!item) return { ok: false, message: `You aren't holding ${name}.` };
    const def = ITEM_DEFS[item.kind];
    const paid = sellPrice(item.kind);
    if (paid === null) return { ok: false, message: `The market doesn't buy ${def.name}. ${MARKET_LISTS.buys}` };
    if (!mayUse(item, agent.id, ctx.sys.homes)) {                       // Ruling GQ's one check, in the market's words
      const whose = world.agents.get(itemOwner(item, ctx.sys.homes)!)?.name ?? 'someone else';
      return { ok: false, message: `The ${def.name} is ${whose}'s. The market buys only your own things.` };
    }
    price = paid;
    return null;
  };
  return atCounter(ctx, check, () => {
    const sold = item!;
    agent.inventory = agent.inventory.filter((id) => id !== sold.id);
    world.removeItem(sold.id);
    agent.coins += price;
    ctx.emit({ type: 'trade', agentId: agent.id, side: 'sell', itemKind: sold.kind, coins: price });
    return { ok: true, message: `You sold ${ITEM_DEFS[sold.kind].name} for ${coinsText(price)}.` };
  });
}

function buy(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const text = String(args.item_kind ?? '');
  const kind = buyableKind(text);
  const check = (): ToolResult | null => {
    if (!kind) return { ok: false, message: `The market doesn't sell ${text.trim() || 'that'}. ${MARKET_LISTS.sells}` };
    const price = buyPrice(kind)!;
    if (agent.coins < price) return { ok: false, message: `You need ${coinsText(price)}; you have ${agent.coins}.` };
    return null;
  };
  return atCounter(ctx, check, () => {
    const price = buyPrice(kind!)!;
    agent.coins -= price;
    const { item } = receive(ctx, kind!);
    if (kind === 'torch') item.meta = { litT: world.t };          // a torch from the market is lit, as one lit from a stick is
    ctx.emit({ type: 'trade', agentId: agent.id, side: 'buy', itemKind: kind!, coins: price });
    return { ok: true, message: `You bought ${ITEM_DEFS[kind!].name} for ${coinsText(price)}.` };
  });
}

// ---------- the onsen ----------

/** A bath, in island time (Ruling I): health and energy given back per island hour, and the minutes that cure food poisoning (Ruling AN). */
const BATH = { minutes: 30, healthPerHour: 30, energyPerHour: 60, cureMinutes: 10 };
/** What a bath reports when it changes nothing the agent could be told of (the vitals off). */
export const SOAK = 'You soak in the hot water.';
const NO_POOL: ToolResult = { ok: false, message: "There's no onsen pool on this island." };
/** How far inside the pool's edge a bather is: in the water, off the rim. */
const IN_POOL = 0.25;

/** The onsen pool nearest the agent. A run saved before the onsen was built has the place but no pool. */
function poolOf(ctx: ToolContext): WorldObject | undefined {
  const all = [...ctx.world.objects.values()].filter((o) => o.kind === 'onsen_pool');
  return all.sort((a, b) => dist2(ctx.agent.pos, a.pos) - dist2(ctx.agent.pos, b.pos))[0];
}

/** "health +15 (now 55/100)". */
function change(name: string, now: number, was: number): string {
  const d = Math.round(now) - Math.round(was);
  return `${name} ${d >= 0 ? '+' : ''}${d} (now ${Math.round(now)}/100)`;
}

/** What the bath did, for the vitals that are on; SOAK when that is nothing. */
function bathReport(w: World, a: AgentBody, minutes: number, before: { health: number; energy: number } | null, cured: boolean): string {
  const v = a.vitals;
  const parts: string[] = [];
  if (v && before && w.cfg.vitals.health) parts.push(change('health', v.health, before.health));
  if (v && before && w.cfg.vitals.sleep) parts.push(change('energy', v.energy, before.energy));
  if (!parts.length && !cured) return SOAK;
  const what = parts.length ? `: ${parts.join(', ')}` : '';
  return `You soaked in the hot water for ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}${what}.${cured ? ' The food poisoning is gone.' : ''}`;
}

/**
 * A soak of `minutes` island minutes (anim swim). Over each step it gives back health and energy (the vitals that are on),
 * and once 10 bath minutes have passed it ends food poisoning (`illUntil`, Ruling AN): the vitals step then finds the
 * agent well unless an empty vital still makes it sick. Cut short, it keeps what it gave so far.
 */
function bathActivity(ctx: ToolContext, minutes: number): Activity {
  const hour = ctx.world.clock.dayLengthSec / 24;
  const startT = ctx.world.t;
  const untilT = startT + (minutes / 60) * hour;
  const cureT = startT + (BATH.cureMinutes / 60) * hour;
  const v0 = ctx.agent.vitals;
  const before = v0 ? { health: v0.health, energy: v0.energy } : null;
  let cured = false;
  return {
    kind: 'timed', untilT, label: 'bathing', anim: 'swim',
    during: (w, a, dt) => {
      const v = a.vitals;
      if (!v) return;
      const hours = Math.max(0, Math.min(dt, untilT - w.t)) / hour;
      if (w.cfg.vitals.health) v.health = Math.min(100, v.health + BATH.healthPerHour * hours);
      if (w.cfg.vitals.sleep) v.energy = Math.min(100, v.energy + BATH.energyPerHour * hours);
      if (v.illUntil !== null && w.t + dt >= cureT - EPS) {
        if (v.illUntil > w.t) cured = true;
        v.illUntil = null;
      }
    },
    finish: (w, a) => bathReport(w, a, minutes, before, cured),
  };
}

function bathe(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { agent } = ctx;
  if (ctx.sys.jailed?.(agent.id)) return { ok: false, message: "You can't bathe while you're in jail." };
  const pool = poolOf(ctx);
  if (!pool) return NO_POOL;
  const minutes = typeof args.minutes === 'number' ? args.minutes : BATH.minutes;
  if (dist2(agent.pos, pool.pos) > pool.radius - IN_POOL) {
    return walkThen(ctx, pool.pos, 'the onsen pool', pool.radius - 2 * IN_POOL, { tool: 'bathe', args: { minutes } });
  }
  return { ok: true, message: 'You get into the hot water.', activity: bathActivity(ctx, minutes), finish: (outcome) => ({ ok: true, message: outcome ?? SOAK }) };
}

// ---------- the port ----------

/** The trip to `to` the agent is on: it lasts until its boat comes in (or it is off the boat some other way). */
function sailResult(to: string): ToolResult {
  let ashore = false;
  const activity: Activity = {
    kind: 'timed', untilT: Infinity, label: `sailing to the ${to}`, anim: 'idle',
    endWhen: (w, a) => !isRiding(w, a),
    secondsLeft: tripSecondsLeft,
    finish: (w, a) => {
      const land = seaStops(w).find((s) => s.name === to)?.land;
      ashore = !!land && dist2(a.pos, land) < 1;
      return ashore ? `You sailed to the ${to} and stepped ashore.` : `Your boat trip to the ${to} ended early.`;
    },
  };
  return { ok: true, message: `You get into a boat and set sail for the ${to}.`, activity, finish: (outcome) => ({ ok: ashore, message: outcome ?? '' }) };
}

/** Where boats are moored now, for an agent at a stop without one. */
function noBoatHere(w: World, boats: WorldObject[]): string {
  const at = seaStops(w).map((s) => s.name).filter((n) => boats.some((b) => b.state.stop === n));
  return at.length ? `There's no boat at this stop. Boats are at: ${at.join(', ')}.` : "There's no boat at this stop. No boat is moored at any stop right now.";
}

/**
 * Takes a boat moored at the stop the agent stands at (within STOP_REACH of its landing point) round to `destination`.
 * An agent near a stop (within WALK_TO_STOP) walks to its landing point first, and everything is checked again when it
 * gets there (Ruling EQ); a refusal costs no walk. Boats are public: anyone may take a free one. A boat carries one
 * agent; one that just set off from here with its rider is "already taken", and once it is away there is no boat here.
 */
function sail(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  if (ctx.sys.jailed?.(agent.id)) return { ok: false, message: "You can't sail while you're in jail." };
  const boats = boatsOf(world);
  if (!boats.length) return { ok: false, message: 'There are no boats on this island.' };
  const raw = String(args.destination ?? '').trim();
  const stops = seaStops(world).map((s) => s.name).join(', ');
  const to = findStop(world, raw);
  if (!to) return { ok: false, message: `There's no boat stop called "${raw}". Stops: ${stops}.` };
  const { stop: here, dist } = nearestStop(world, agent.pos);
  if (dist > WALK_TO_STOP) {
    return {
      ok: false,
      message: `You aren't at a boat stop. The nearest is the ${here.name}, at ${here.land.x},${here.land.y}, ${Math.round(dist)} m away. Stops: ${stops}.`,
    };
  }
  if (here.name === to.name) return { ok: false, message: `You're already at the ${here.name}.` };
  const boat = boats.find((b) => b.state.stop === here.name);
  if (!boat) return { ok: false, message: boats.some((b) => leaving(b, here)) ? 'Someone is already in that boat.' : noBoatHere(world, boats) };
  if (dist > STOP_REACH) return walkThen(ctx, here.land, `the ${here.name}`, 1, { tool: 'sail', args: { destination: to.name } });
  board(world, boat, agent, here, to);
  return sailResult(to.name);
}

/**
 * Puts a living rider's trip back after a resume (the action queue is not saved): the call to report it as, and its
 * activity. Null ashore. A rider that died in the tick the snapshot was taken (vitals come after the boats) is no longer
 * in its boat: the boat sails on empty and moors (Ruling ER), and there is no trip to put back.
 */
export function resumeSail(ctx: ToolContext): { call: ToolCall; result: ToolResult } | null {
  const boat = boatOf(ctx.world, ctx.agent.id);
  const v = boat ? voyageOf(boat) : null;
  if (!boat || !v) return null;
  if (!ctx.agent.alive) {
    dropRider(ctx.world, boat);
    return null;
  }
  return { call: { tool: 'sail', args: { destination: v.to } }, result: sailResult(v.to) };
}

export const PLACE_TOOLS: ToolDef[] = [
  {
    name: 'sell', stage: 5, kind: 'activity', category: 'working', available: marketOn,
    params: { item: { type: 'string', required: true, description: 'An id or kind you hold that is yours.' } },
    description: 'Sell it at the market counter for coins, at a fixed price; walks there first.',
    run: sell,
  },
  {
    name: 'buy', stage: 5, kind: 'activity', category: 'working', available: marketOn,
    params: { item_kind: { type: 'string', required: true, description: 'Like "seed" or "running_shoes".' } },
    description: 'Buy one at the market counter for coins, at a fixed price; walks there first.',
    run: buy,
  },
  {
    name: 'bathe', stage: 5, kind: 'activity', category: 'resting', available: onsenOn,
    params: { minutes: { type: 'number', min: 5, max: 60, description: 'Island minutes; default 30.' } },
    description: "Soak in the onsen's hot pool (walks there first): it gives back health and energy, and 10 minutes cure sickness from bad food.",
    run: bathe,
  },
  {
    name: 'sail', stage: 5, kind: 'activity', category: 'exploring', available: portOn,
    params: { destination: { type: 'string', required: true, description: 'Port, pier, campfire beach, west beach, north beach or tide pools.' } },
    description: "A free boat round the island from the stop you're at to another, where you step ashore. Within 15 m of a stop, walks to it first. One person per boat. At sea you can still talk, look around and use your notebook.",
    run: sail,
  },
];
