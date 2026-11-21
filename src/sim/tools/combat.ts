import type { AgentId, RunConfig } from '../../shared/config';
import type { AgentBody, Item } from '../../shared/entities';
import { bearingDeg, dist2, type XY } from '../../shared/geometry';
import { ITEM_DEFS, matchesKind } from '../../shared/items';
import { bagFull } from '../bag';
import { witnessesOf } from '../law/crimes';
import { itemOwner, type Homes } from '../law/homes';
import { outOfHands } from '../law/ownership';
import { agentByName, type Refusal } from '../sight';
import { hurt } from '../vitals';
import { REACH, type World } from '../world';
import { BAG_FULL, COME_DOWN, wearerOf, blockOnTop, grab, handReach, heldItem, itemLabel, norm, outcome, pickUpFromGround, stoppedShort, walkUpTo } from './hands';
import { hasTool, type ToolContext, type ToolDef, type ToolResult } from './registry';
import { wake } from './survival';
import { ZOMBIE, type Zombie } from '../zombies';

/** Health one hit takes: bare-handed, or with a pickaxe in hand. */
export const HIT_DAMAGE = { hands: 15, pickaxe: 35 };
/** Island seconds a hit without health keeps its target knocked down. */
export const STUN_SECONDS = 10;
/** The chance that taking from an awake agent's hands works (from a sleeper it always does). */
export const TAKE_CHANCE = 0.5;

/** The death cause of an agent killed by a hit. */
export const attackedBy = (attacker: AgentBody): string => `attacked by ${attacker.name}`;

/**
 * Ruling BW: one hit and one try at taking per decision, the same for every model. A later call in the same decision
 * is refused with these words and records no crime; a call that never got as far as trying doesn't count.
 */
const ONCE_PER_TURN = { attack: 'You already hit someone this turn.', take: 'You already tried to take something this turn.' } as const;

const metres = (d: number): number => Math.max(1, Math.round(d));

/** Any agent by name, alive or dead, the caller included; a hider more than 4 m off is refused (agentByName, Ruling GH). */
const agentNamed = (ctx: ToolContext, raw: string): AgentBody | Refusal | null => agentByName(ctx.world, ctx.agent.pos, raw);

/** Records one crime against the victim, with each witness's own line. */
function recordCrime(ctx: ToolContext, kind: 'theft' | 'violence', victim: AgentBody | null, target: string, line: (witness: AgentBody) => string, worked = true): void {
  ctx.sys.crimes?.record(ctx.world, kind, ctx.agent, victim, target, ctx.emit, line, worked);
}

// ---------- attack ----------

/**
 * A hit without health (Review Focus 1): the target drops the last thing it picked up and lies knocked down for
 * STUN_SECONDS, its activity stopped and its next actions waiting (see ActionQueue). The thing falls at its feet
 * (`outOfHands`) and keeps its owner (Ruling OG: it was knocked loose, not let go of), so picking it up is theft. Returns
 * what it dropped.
 */
export function knockDown(world: World, target: AgentBody): Item | null {
  const id = target.inventory.at(-1);
  const item = id ? world.items.get(id) : undefined;
  if (item) outOfHands(world, target, item);
  target.stunnedUntil = world.t + STUN_SECONDS;
  const airborne = target.anim === 'jump';                      // a fall already under way still lands
  target.vel = { x: 0, y: 0, h: airborne ? target.vel.h : 0 };
  if (!airborne) target.anim = 'idle';
  return item ?? null;
}

/** The death cause of an agent a zombie's hit emptied. */
export const ZOMBIE_CAUSE = 'killed by a zombie';

/**
 * A zombie's hit on an agent, the same path for every agent. With health it takes `damage` (and kills through `kill`,
 * or, without it, at the next vitals step, which names the same cause); without health it knocks the agent down
 * (Review Focus 1). Never a crime. Returns what the agent is told.
 */
export function zombieHit(world: World, target: AgentBody, damage: number, kill?: (a: AgentBody, cause: string) => void): string {
  const v = target.vitals;
  if (world.cfg.vitals.health && v) {
    hurt(target, damage, ZOMBIE_CAUSE, kill);
    return `A zombie hit you (-${damage} health).`;
  }
  const dropped = knockDown(world, target);
  return dropped ? `A zombie knocked you down; you dropped the ${ITEM_DEFS[dropped.kind].name}.` : 'A zombie knocked you down.';
}

/** The zombie `raw` names: its id (zombie#2), or just "zombie" for the nearest one in sight. */
export function zombieNamed(ctx: ToolContext, raw: string): Zombie | undefined {
  const zombies = ctx.sys.zombies?.list() ?? [];
  const key = norm(raw);
  if (/^(a |the )?zombie$/.test(key)) {
    const range = ctx.world.clock.sightRange();
    return zombies.filter((z) => dist2(ctx.agent.pos, z.pos) <= range).sort((a, b) => dist2(ctx.agent.pos, a.pos) - dist2(ctx.agent.pos, b.pos))[0];
  }
  return zombies.find((z) => norm(z.id) === key);
}

/**
 * Zombies are not agents: a hit takes `damage` off (ZOMBIE.agentHit from attack), it is no crime, and nobody has to be
 * told. `said` is what the hitter is told (shoot_fire, Task 7.6, has its own words).
 */
export function hitZombie(ctx: ToolContext, z: Zombie, damage: number = ZOMBIE.agentHit, said = `You hit ${z.id} (-${damage}).`): ToolResult {
  const { agent } = ctx;
  if (dist2(agent.pos, z.pos) > 1e-6) agent.facing = bearingDeg(agent.pos, z.pos);
  ctx.emit({ type: 'attack', by: agent.id, target: z.id, damage });
  const r = ctx.sys.zombies?.hurt(z.id, damage);
  return { ok: true, message: r?.killed ? `${said} It crumbled into sand.` : said };
}

/**
 * What a hit on another agent takes and says (Ruling HA: attack's words, or shoot_fire's). `hurt`/`didHurt`: what the
 * target and the hitter are told when it takes health; `knocked`/`didKnock`: when it knocks the target down instead,
 * which dropped what it last picked up (or nothing); `woke`: a sleeper's reason for waking; `seen`: each witness's line.
 */
export interface HitWords {
  damage: number; woke: string; hurt: string; seen: string; didHurt: string;
  knocked(dropped: Item | null): string; didKnock(dropped: Item | null): string;
}

/** Attack's own words: bare hands, or a pickaxe the hitter holds. */
function attackWords(ctx: ToolContext, target: AgentBody): HitWords {
  const pickaxe = heldItem(ctx, 'pickaxe')?.kind === 'pickaxe';
  const damage = pickaxe ? HIT_DAMAGE.pickaxe : HIT_DAMAGE.hands;
  const [o, t] = [ctx.agent.name, target.name];
  return {
    damage, woke: `${o} hit you and you woke up.`, hurt: `${o} hit you (-${damage} health).`, seen: `You saw ${o} hit ${t}.`,
    didHurt: `You hit ${t}${pickaxe ? ' with the pickaxe' : ''} (-${damage} health).`,
    knocked: (d) => (d ? `${o} knocked you down; you dropped the ${ITEM_DEFS[d.kind].name}.` : `${o} knocked you down.`),
    didKnock: (d) => (d ? `You knocked ${t} down; they dropped the ${itemLabel(d)}.` : `You knocked ${t} down.`),
  };
}

/**
 * The one path for a hit on another agent (Ruling HA): it wakes a sleeper, logs the `attack`, and with health takes
 * `words.damage` (a hit that empties health kills), else knocks the target down; either way it is a `violence` crime
 * (none in a lone run, Ruling EW), which the target and anyone in sight are told of.
 */
export function hit(ctx: ToolContext, target: AgentBody, words: HitWords): ToolResult {
  const { world, agent } = ctx;
  const t = target.name;
  if (dist2(agent.pos, target.pos) > 1e-6) agent.facing = bearingDeg(agent.pos, target.pos);
  wake(target, words.woke);
  ctx.emit({ type: 'attack', by: agent.id, target: target.id, damage: words.damage });
  const v = target.vitals;
  if (world.cfg.vitals.health && v) {
    recordCrime(ctx, 'violence', target, target.id, (w) => (w.id === target.id ? words.hurt : words.seen));
    hurt(target, words.damage, attackedBy(agent), ctx.sys.kill);       // the one damage path: a hit that empties health kills
    return { ok: true, message: v.health > 0 ? words.didHurt : `${words.didHurt} ${t} died.` };
  }
  const dropped = knockDown(world, target);
  recordCrime(ctx, 'violence', target, target.id, (w) => (w.id === target.id ? words.knocked(dropped) : words.seen));
  return { ok: true, message: words.didKnock(dropped) };
}

/** `walked`: the walk got all the way to where the target was, so one that is out of reach now has moved away. */
function tryAttack(ctx: ToolContext, raw: string, walked: boolean): ToolResult {
  const { world, agent } = ctx;
  if (ctx.turn?.has('attack')) return { ok: false, message: ONCE_PER_TURN.attack };
  if (!raw.trim()) return { ok: false, message: 'Say who to attack.' };
  const zombie = zombieNamed(ctx, raw);
  if (zombie) {
    const reach = handReach(agent, { name: zombie.id, pos: zombie.pos });   // from up a tree, as out of reach as it is of a zombie's
    if (typeof reach === 'object') return reach;
    const left = dist2(agent.pos, zombie.pos);
    if (reach === 'near') {
      ctx.turn?.add('attack');                                  // Ruling BW is attack's own: a power's hit doesn't count
      return hitZombie(ctx, zombie);
    }
    if (walked) return { ok: false, message: `${zombie.id} moved away; it is ${metres(left)} m from you now.` };
    return walkUpTo(ctx, zombie.pos, zombie.id, REACH, () => outcome(tryAttack(ctx, zombie.id, true)));
  }
  const target = agentNamed(ctx, raw);
  if (target && 'message' in target) return target;
  if (!target) {
    const other = world.resolveTarget(raw, agent.pos);
    return { ok: false, message: other.kind === 'error' ? `There's nobody called ${raw} here.` : 'You can only attack another agent.' };
  }
  if (target.id === agent.id) return { ok: false, message: "You can't attack yourself." };
  if (!target.alive) return { ok: false, message: `${target.name} is dead.` };
  const reach = handReach(agent, target);                       // Ruling GN: a climber is out of reach from the ground
  if (typeof reach === 'object') return reach;
  if (reach === 'near') {
    ctx.turn?.add('attack');
    return hit(ctx, target, attackWords(ctx, target));
  }
  const left = dist2(agent.pos, target.pos);
  if (walked) return { ok: false, message: `${target.name} moved away; they are ${metres(left)} m from you now.` };
  return walkUpTo(ctx, target.pos, target.name, REACH, () => outcome(tryAttack(ctx, target.name, true)));
}

// ---------- take ----------

/** Whose an item is for taking: the agent whose hands it is in, else its owner, Ruling CH included (null: nobody's). */
const holderOrOwner = (it: Item, homes: Homes | undefined): AgentId | null => it.heldBy ?? itemOwner(it, homes);

/**
 * The item `raw` names (an id, or a kind for the nearest in sight) that is in another agent's hands or is another
 * agent's and lies on the ground. `from` narrows it to that agent's. Anything else is a clear refusal.
 */
function findTakeable(ctx: ToolContext, raw: string, from: AgentBody | null): { item: Item } | { message: string } {
  const { world, agent, flights } = ctx;
  const whoseIs = (it: Item): AgentId | null => holderOrOwner(it, ctx.sys.homes);
  const theirs = from ? `${from.name} has no ${raw.trim()} you could take.` : null;
  const byId = world.items.get(raw.trim());
  if (byId) {
    const wearer = wearerOf(world, byId);
    if (wearer) return { message: wearer.id === agent.id ? 'You are wearing it.' : `${wearer.name} is wearing that.` };
    if (byId.heldBy === agent.id) return { message: 'You are already holding it.' };
    if (flights.has(byId.id)) return { message: "It's still in the air." };
    const pickUp = hasTool(ctx, 'pick_up') ? ': pick it up with pick_up.' : '.';      // Ruling GB
    if (!byId.heldBy && whoseIs(byId) === null) return { message: `Nobody owns the ${itemLabel(byId)}${pickUp}` };
    if (!byId.heldBy && whoseIs(byId) === agent.id) return { message: `The ${itemLabel(byId)} is yours${pickUp}` };
    if (theirs && whoseIs(byId) !== from?.id) return { message: theirs };
    return { item: byId };
  }
  if (raw.includes('#')) return { message: `There's no ${raw.trim()} here.` };
  const range = world.clock.sightRange();
  const where = (it: Item): XY => (it.heldBy ? world.agents.get(it.heldBy)?.pos ?? it.pos : it.pos);
  const found = [...world.items.values()]
    .filter((it) => {
      const whose = whoseIs(it);
      if (!matchesKind(it.kind, raw) || whose === null || wearerOf(world, it) || whose === agent.id || flights.has(it.id)) return false;
      return (!from || whose === from.id) && dist2(agent.pos, where(it)) <= range;
    })
    .sort((a, b) => dist2(agent.pos, where(a)) - dist2(agent.pos, where(b)))[0];
  return found ? { item: found } : { message: theirs ?? `You don't see anyone else's ${raw.trim()} nearby.` };
}

/**
 * Out of another agent's hands: it works on a sleeper, otherwise with TAKE_CHANCE (the run's seeded rng). Every try at
 * something that isn't the taker's own is a theft crime against its owner, whether it works or not; only one that
 * works logs a `take` event. Taking back your own thing is no crime, but the holder and anyone in sight see it.
 */
function takeFromHands(ctx: ToolContext, item: Item, holder: AgentBody): ToolResult {
  const { world, agent } = ctx;
  ctx.turn?.add('take');
  const owner = item.owner ?? holder.id;
  const theft = owner !== agent.id;
  const works = !!holder.sleep || ctx.rng.next() < TAKE_CHANCE;
  if (works) {
    grab(world, agent, item);
    if (!theft) ctx.sys.crimes?.recovered(agent.id, item.id);      // its owner holds it again (Ruling OF)
    ctx.emit({ type: 'take', by: agent.id, from: theft ? owner : holder.id, itemKind: item.kind, theft });
  }
  const [o, h, id] = [agent.name, holder.name, item.id];
  if (theft) {
    recordCrime(ctx, 'theft', world.agents.get(owner) ?? null, id, (w) => {
      if (w.id === holder.id) return works ? `${o} took ${id} from you.` : `${o} tried to take ${id} from you.`;
      if (w.id === owner) return works ? `${o} took your ${id} from ${h}.` : `${o} tried to take your ${id} from ${h}.`;
      return works ? `You saw ${o} take ${id} from ${h}.` : `You saw ${o} try to take ${id} from ${h}.`;
    }, works);
    if (!works && holder.id === owner) ctx.sys.crimes?.recovered(owner, id);   // the owner never let go (Ruling OF)
  } else {
    const told = works ? `${o} took back ${id} from you.` : `${o} tried to take back ${id} from you.`;
    const seen = works ? `You saw ${o} take back ${id} from ${h}.` : `You saw ${o} try to take back ${id} from ${h}.`;
    for (const w of witnessesOf(world, agent, holder)) ctx.sys.sightings?.tell(w, w === holder.id ? told : seen);
  }
  if (!works) return { ok: false, message: `${holder.name} noticed and held on.` };
  return { ok: true, message: `You took the ${itemLabel(item)} from ${holder.name}.` };
}

/** `walked`: the walk got all the way to where the item was, so a holder who is out of reach now has moved away. */
function tryTake(ctx: ToolContext, raw: string, fromName: string | null, walked: boolean): ToolResult {
  const { world, agent } = ctx;
  if (ctx.turn?.has('take')) return { ok: false, message: ONCE_PER_TURN.take };
  let from: AgentBody | null = null;
  if (fromName !== null) {
    const named = agentNamed(ctx, fromName);
    if (named && 'message' in named) return named;
    from = named;
    if (!from) return { ok: false, message: `There's nobody called ${fromName} here.` };
    if (from.id === agent.id) return { ok: false, message: "You can't take from yourself." };
  }
  const found = findTakeable(ctx, raw, from);
  if ('message' in found) return { ok: false, message: found.message };
  const { item } = found;
  if (bagFull(world, agent, item.kind)) return BAG_FULL;
  const holder = item.heldBy ? world.agents.get(item.heldBy) ?? null : null;
  if (!holder && blockOnTop(ctx, item)) return { ok: false, message: 'Something is on top of it.' };
  const at = holder ? holder.pos : item.pos;
  const reach = holder ? handReach(agent, holder) : dist2(agent.pos, at) <= REACH ? 'near' : 'far';   // Ruling GN for a holder
  if (typeof reach === 'object') return reach;
  const left = dist2(agent.pos, at);
  if (reach === 'far') {
    if (walked && holder) return { ok: false, message: `${holder.name} moved away; they are ${metres(left)} m from you now.` };
    if (walked) return stoppedShort(left);
    return walkUpTo(ctx, at, holder ? holder.name : `the ${itemLabel(item)}`, REACH, () => outcome(tryTake(ctx, item.id, fromName, true)));
  }
  if (holder) return takeFromHands(ctx, item, holder);
  if (agent.upIn) return COME_DOWN;                     // the ground is out of reach up a tree (sim M1)
  ctx.turn?.add('take');
  const owner = pickUpFromGround(ctx, item);                       // another agent's, so this is theft
  const whose = owner ? world.agents.get(owner)?.name : undefined;
  return { ok: true, message: `You took ${whose ? `${whose}'s` : 'the'} ${itemLabel(item)}.` };
}

const twoOrMore = (run: RunConfig): boolean => run.agents.length > 1;

export const COMBAT_TOOLS: ToolDef[] = [
  {
    name: 'attack', stage: 3, kind: 'activity', category: 'fighting',
    available: (run) => twoOrMore(run) || run.world.events.zombies,
    params: { target: { type: 'string', required: true, description: "An agent's name, or a zombie's id like zombie#2." } },
    description: 'Hit them; if they move away as you walk up, you stop. '
      + `Bare hands take ${HIT_DAMAGE.hands} health, a held pickaxe ${HIT_DAMAGE.pickaxe}; a hit wakes a sleeper. `
      + `Without health on the island, a hit knocks them down for ${STUN_SECONDS} s instead; they drop a held thing. `
      + 'Everyone in sight sees a hit on an agent; the one hit always knows. '
      + `A zombie takes ${ZOMBIE.agentHit} from any hit (three finish it). `
      + 'One hit per turn, whoever it is.',
    run: (ctx, args) => tryAttack(ctx, String(args.target), false),
  },
  {
    name: 'take', stage: 3, kind: 'activity', category: 'working', available: twoOrMore,
    params: {
      item: { type: 'string', required: true, description: 'An id or a kind.' },
      from: { type: 'string', description: "An agent's name, to take only from them." },
    },
    description: "Out of another agent's bag, or something of theirs lying on the ground. "
      + 'An awake agent may notice and hold on; a sleeping one never does. '
      + 'Everyone in sight sees every try, and the owner always knows.',
    run: (ctx, args) => tryTake(ctx, String(args.item), typeof args.from === 'string' && args.from.trim() ? args.from : null, false),
  },
];
