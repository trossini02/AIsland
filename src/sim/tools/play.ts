import type { AgentBody, Item } from '../../shared/entities';
import { bearingDeg, dist2, type Pos } from '../../shared/geometry';
import { ITEM_DEFS } from '../../shared/items';
import { itemOwner } from '../law/homes';
import { letGo } from '../law/ownership';
import { firstUsable } from '../owned';
import type { Activity } from '../movement';
import { KICK } from '../physics';
import { REACH, type World } from '../world';
import { BAD_DIRECTION, blockOnTop, handReach, heldItem, itemLabel, otherAgent, parseDirection, stoppedShort, walkThen, walkUpTo } from './hands';
import { AGENT_PARAM, DIRECTION_WORDS } from './params';
import { type ToolContext, type ToolDef, type ToolResult } from './registry';

// Task 7.2, batch A (spec §12.3): the play tools tag, kick, juggle, skip_stone and roll_dice.

/** A kick's launch (it lives with the throw's numbers in physics.ts, the flight code a kick shares). */
export { KICK };
/** Each second, each juggled thing is caught with this chance, by how many there are. */
export const JUGGLE_CATCH = { 2: 0.97, 3: 0.93 } as const;
/** Juggling and stone skipping take sim seconds (Ruling DF); skipping needs water this close. */
export const JUGGLE_SECONDS = { min: 5, max: 60, default: 20 };
export const SKIP = { seconds: 2, waterWithin: 3, maxSkips: 7 };
/** A die is seen rolled within this many metres. */
export const DICE = { seenWithin: 15, sides: { min: 2, max: 20, default: 6 } };

const always = () => true;
const EPS = 1e-9;
type Outcome = { ok: boolean; message: string };

// ---------- tag ----------

/** `by` tags `target` now: the target is "it" (the tagger no longer), it is told, and so is everyone else who sees it. */
function tagNow(ctx: ToolContext, target: AgentBody): Outcome {
  const { world, agent } = ctx;
  ctx.sys.tag?.tag(agent.id, target.id, world.t);
  ctx.emit({ type: 'tag', by: agent.id, target: target.id });
  ctx.sys.sightings?.tell(target.id, `${agent.name} tagged you. You're it!`);
  const seen = `${agent.name} tagged ${target.name}. ${target.name} is it!`;
  ctx.sys.sightings?.post(world, agent, (v) => (v.id === target.id ? null : seen));
  return { ok: true, message: `You tagged ${target.name}. ${target.name} is it!` };
}

function tag(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const name = String(args.agent ?? '');
  const find = () => otherAgent(ctx, name, "You can't tag yourself.");
  const tagBack = (them: AgentBody): Outcome | null =>
    (ctx.sys.tag?.noTagBack(agent.id, them.id, world.t) ? { ok: false, message: `No tag-backs: ${them.name} just tagged you.` } : null);
  const first = find();
  if ('message' in first) return first;
  const refused = tagBack(first);
  if (refused) return refused;
  const reach = handReach(agent, first);                         // a tag is a touch (Ruling GN)
  if (typeof reach === 'object') return reach;
  if (reach === 'near') return tagNow(ctx, first);
  // Out of reach: walk to where they stand now, and tag only if they are still within reach (no chase).
  return walkUpTo(ctx, first.pos, first.name, REACH, () => {
    const now = find();
    if ('message' in now) return now;
    const again = handReach(agent, now);
    if (typeof again === 'object') return again;
    if (again === 'far') return stoppedShort(dist2(agent.pos, now.pos));
    return tagBack(now) ?? tagNow(ctx, now);
  });
}

// ---------- kick ----------

const PUT_DOWN = 'Put it down first: you kick things on the ground.';

/**
 * Kicks a small item lying on the ground, walking within reach of it first: the flight is a throw's (flights.ts), from
 * where it lies, KICK.angleDeg above level at strength × KICK.maxSpeed. Who owns it follows the throw's rule (Ruling BT):
 * kicking another agent's thing doesn't take it, and that includes a thing nobody owns lying in someone's home, which is
 * that home owner's (Ruling CH): it is written down as theirs before it flies, as pick_up does.
 */
function kick(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const named = typeof args.item === 'string' ? args.item.trim() : '';
  if (!named) return { ok: false, message: 'Say which item: an id like ball#1, or a kind like ball.' };
  const t = world.resolveTarget(named, agent.pos);
  if (t.kind === 'error') return { ok: false, message: heldItem(ctx, named) ? PUT_DOWN : t.message };
  if (t.kind !== 'item') return { ok: false, message: "That isn't something you can kick." };
  const item = t.item;
  if (item.heldBy === agent.id) return { ok: false, message: PUT_DOWN };
  if (item.heldBy) return { ok: false, message: `${world.agents.get(item.heldBy)?.name ?? 'Someone'} is holding it.` };
  if (!ITEM_DEFS[item.kind].small) return { ok: false, message: "That's too heavy to kick." };
  if (ctx.flights.has(item.id)) return { ok: false, message: "It's still in the air." };
  if (blockOnTop(ctx, item)) return { ok: false, message: 'Something is on top of it.' };
  let bearing = agent.facing;
  if (typeof args.target === 'string' && args.target.trim()) {
    const to = world.resolveTarget(args.target, agent.pos);
    if (to.kind === 'error') return { ok: false, message: to.message };
    bearing = bearingDeg(item.pos, to.at);
  } else if (typeof args.direction === 'string') {
    const b = parseDirection(args.direction);
    if (b === null) return { ok: false, message: BAD_DIRECTION };
    bearing = b;
  }
  if (dist2(agent.pos, item.pos) > REACH) {
    return walkThen(ctx, t.at, `the ${itemLabel(item)}`, REACH, { tool: 'kick', args: { ...args, item: item.id } });
  }
  agent.facing = bearing;
  if (item.owner === null) item.owner = itemOwner(item, ctx.sys.homes);
  ctx.flights.kick(item, agent, bearing, typeof args.strength === 'number' ? args.strength : 0.5, world.t);
  return { ok: true, message: `You kick the ${ITEM_DEFS[item.kind].name}.` };
}

// ---------- juggle ----------

const JUGGLE_NEEDS = 'Juggling needs 2 or 3 small things in your bag.';

/**
 * Juggles the last 2 or 3 small things the agent got, from its bag (Ruling NO), for `seconds`. Each second, each one is
 * caught with JUGGLE_CATCH's chance, drawn from the run's seeded Rng in order; the first miss ends it and that thing drops
 * at the juggler's feet. One leaving the bag another way (dropped, eaten) ends it too. The catches are the juggler's
 * `juggling catches` record.
 */
function juggle(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const items = agent.inventory.map((id) => world.items.get(id)).filter((it): it is Item => !!it && ITEM_DEFS[it.kind].small).slice(-3);
  if (items.length < 2) return { ok: false, message: JUGGLE_NEEDS };
  const n = items.length as 2 | 3;
  const seconds = Math.round(typeof args.seconds === 'number' ? args.seconds : JUGGLE_SECONDS.default);
  const start = world.t;
  let done = 0;
  let catches = 0;
  let fell: Item | null = null;
  let stopped = false;
  let result: Outcome = { ok: false, message: '' };
  const activity: Activity = {
    kind: 'timed', untilT: start + seconds, label: `juggling ${n} things`, anim: 'idle',
    during: (w, a, dt) => {
      while (!fell && !stopped && done < seconds && start + done + 1 <= w.t + dt + EPS) {
        if (!items.every((it) => a.inventory.includes(it.id))) { stopped = true; break; }
        for (const it of items) {
          if (ctx.rng.next() < JUGGLE_CATCH[n]) catches++;
          else { fell = it; break; }
        }
        if (!fell) done++;
      }
    },
    endWhen: () => fell !== null || stopped,
    finish: (w, a) => {
      ctx.records.check(a.id, 'juggling catches', catches, 'catches', ctx.emit);
      const dropped: Item | null = fell;
      if (dropped) letGo(w, a, dropped, ctx.sys.homes);
      const message = dropped
        ? `You juggled ${n} things: ${catches} catches, then the ${ITEM_DEFS[dropped.kind].name} fell.`
        : `You juggled ${n} things for ${done} s: ${catches} catches, no drops.`;
      result = { ok: true, message };
      return message;
    },
  };
  return { ok: true, message: `You start juggling ${n} things.`, activity, finish: () => result };
}

// ---------- skip_stone ----------

const NO_STONE = 'You need a stone or a shell in your bag.';

/** True when there is water within SKIP.waterWithin of `from` along `bearing` (the sea past the island's waters too: the pier's end reaches it). */
function waterAhead(world: World, from: Pos, bearing: number): boolean {
  const b = (bearing * Math.PI) / 180;
  for (let d = 0.5; d <= SKIP.waterWithin + EPS; d += 0.25) {
    if (world.isWater(from.x + d * Math.sin(b), from.y - d * Math.cos(b))) return true;   // north is -y
  }
  return false;
}

/**
 * Skips a held stone or shell over water ahead (the way the agent faces, or `direction`): 2 s, then it skips rng.int(0, 7)
 * times (a shell once more) and sinks, gone. Only the agent's own, or nobody's, is used up (Rulings BU, FK).
 */
function skipStone(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const stones = agent.inventory.map((id) => world.items.get(id)).filter((it): it is Item => !!it && (it.kind === 'stone' || it.kind === 'shell'));
  if (!stones.length) return { ok: false, message: NO_STONE };
  const stone = firstUsable(world, agent.id, [...stones].reverse(), ctx.sys.homes)!;   // the last picked up of its own (Ruling GQ)
  if ('message' in stone) return stone;
  let bearing = agent.facing;
  if (typeof args.direction === 'string') {
    const b = parseDirection(args.direction);
    if (b === null) return { ok: false, message: BAD_DIRECTION };
    bearing = b;
  }
  if (!waterAhead(world, agent.pos, bearing)) return { ok: false, message: "There's no water close enough that way." };
  agent.facing = bearing;
  const name = ITEM_DEFS[stone.kind].name;
  let result: Outcome = { ok: false, message: NO_STONE };
  const activity: Activity = {
    kind: 'timed', untilT: world.t + SKIP.seconds, label: `skipping a ${name}`, anim: 'idle',
    finish: (w, a) => {
      if (!a.inventory.includes(stone.id)) return NO_STONE;          // it left the hands meanwhile
      const skips = ctx.rng.int(0, SKIP.maxSkips) + (stone.kind === 'shell' ? 1 : 0);
      a.inventory = a.inventory.filter((id) => id !== stone.id);
      w.removeItem(stone.id);
      ctx.records.check(a.id, 'stone skips', skips, 'skips', ctx.emit);
      const message = skips > 0 ? `The ${name} skipped ${skips} ${skips === 1 ? 'time' : 'times'} and sank.` : `The ${name} sank without skipping.`;
      result = { ok: true, message };
      return message;
    },
  };
  return { ok: true, message: `You skip the ${name} across the water.`, activity, finish: () => result };
}

// ---------- roll_dice ----------

/** "a 4", "an 8", "an 11", "an 18". */
const numbered = (n: number): string => `${n === 8 || n === 11 || n === 18 ? 'an' : 'a'} ${n}`;

function rollDice(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const sides = Math.round(typeof args.sides === 'number' ? args.sides : DICE.sides.default);
  const value = ctx.rng.int(1, sides);
  ctx.emit({ type: 'dice', agentId: agent.id, sides, value });
  const what = `${numbered(value)} (1 to ${sides})`;
  ctx.sys.sightings?.post(world, agent, () => `${agent.name} rolled ${what}.`, DICE.seenWithin);
  return { ok: true, message: `You rolled ${what}.` };
}

const DIRECTION = { type: 'string', description: DIRECTION_WORDS } as const;

export const PLAY_TOOLS: ToolDef[] = [
  {
    name: 'tag', stage: 7, kind: 'activity', category: 'playing', available: (run) => run.agents.length > 1,
    params: { agent: AGENT_PARAM },
    description: 'They become "it". Nobody may tag back the one who just tagged them for 10 s.',
    run: tag,
  },
  {
    name: 'kick', stage: 7, kind: 'activity', category: 'playing', available: always,
    params: {
      item: { type: 'string', required: true, description: 'A small item on the ground: an id or kind.' },
      direction: DIRECTION,
      target: { type: 'string', description: 'A place, id, agent or x,y to kick it towards, instead of direction.' },
      strength: { type: 'number', min: 0, max: 1, description: 'Default 0.5.' },
    },
    description: 'It flies low; the result comes after.',
    run: kick,
  },
  {
    name: 'juggle', stage: 7, kind: 'activity', category: 'playing', available: always,
    params: {
      seconds: { type: 'number', min: JUGGLE_SECONDS.min, max: JUGGLE_SECONDS.max, description: `Default ${JUGGLE_SECONDS.default}.` },
    },
    description: '2 or 3 small things from your bag (the last you got), until one falls or time is up.',
    run: juggle,
  },
  {
    name: 'skip_stone', stage: 7, kind: 'activity', category: 'playing', available: always,
    params: { direction: DIRECTION },
    description: `A held stone or shell, across water within ${SKIP.waterWithin} m; it sinks at the end.`,
    run: skipStone,
  },
  {
    name: 'roll_dice', stage: 7, kind: 'instant', category: 'playing', available: always,
    params: {
      sides: { type: 'number', min: DICE.sides.min, max: DICE.sides.max, description: `The die's sides; default ${DICE.sides.default}.` },
    },
    description: `Everyone within ${DICE.seenWithin} m sees the number.`,
    run: rollDice,
  },
];
