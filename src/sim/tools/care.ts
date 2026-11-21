import type { RunConfig } from '../../shared/config';
import type { AgentBody, Item } from '../../shared/entities';
import { dist2 } from '../../shared/geometry';
import { ITEM_DEFS, itemPhrase, matchesKind } from '../../shared/items';
import { endKnockDown, isStunned } from '../actionQueue';
import { itemOwner } from '../law/homes';
import { mayUse } from '../owned';
import type { Refusal } from '../sight';
import { REACH } from '../world';
import { handReach, norm, otherAgent, stoppedShort, timed, walkThen, walkUpTo } from './hands';
import { AGENT_PARAM } from './params';
import { type ToolContext, type ToolDef, type ToolResult } from './registry';
import { consumeFood, wake } from './survival';

// Task 7.3, batch B (spec §12.3): the care tools feed, tend, wake_up and help_up. Each acts on another agent in person, so
// it finds it by agentByName (Rulings GH, GI): a hider more than 4 m off is "You can't see Blue from here."

/** Tending: the health it gives (up to 100), its sim seconds (Ruling DF), and how often one agent may tend the same other one. */
export const CARE = { tendHealth: 15, tendSeconds: 20, tendEveryIslandHours: 1 };

const twoOrMore = (run: RunConfig): boolean => run.agents.length > 1;
const NOT_HELD: Refusal = { ok: false, message: "You aren't holding that." };
type Outcome = { ok: boolean; message: string };
type CareKind = 'feed' | 'tend' | 'wake_up' | 'help_up';

/** Another agent by name, alive or dead (each tool says which it needs), or the refusal: oneself (`self` says so), a hider, nobody. */
const someoneElse = (ctx: ToolContext, name: string, self: string): AgentBody | Refusal => otherAgent(ctx, name, self, true);

const cared = (ctx: ToolContext, target: AgentBody, kind: CareKind, more: { itemKind?: string; receiverVitals?: { hunger: number; thirst: number } | null } = {}): void =>
  ctx.emit({ type: 'care', by: ctx.agent.id, target: target.id, kind, ...more });

/**
 * Does `act` to the other agent: at once within reach (handReach, Ruling GN), else after a walk to where it stands now
 * (no chase). On arrival `check` finds it again (it may have moved, hidden or died meanwhile) before `act` runs.
 */
function inPerson(ctx: ToolContext, check: () => AgentBody | Refusal, act: (target: AgentBody) => Outcome): ToolResult {
  const first = check();
  if ('message' in first) return first;
  const reach = handReach(ctx.agent, first);
  if (typeof reach === 'object') return reach;
  if (reach === 'near') return act(first);
  return walkUpTo(ctx, first.pos, first.name, REACH, () => {
    const now = check();
    if ('message' in now) return now;
    const again = handReach(ctx.agent, now);
    if (typeof again === 'object') return again;
    return again === 'far' ? stoppedShort(dist2(ctx.agent.pos, now.pos)) : act(now);
  });
}

// ---------- feed ----------

/**
 * The held food `name` names (an id, or a kind in the singular or plural), the agent's own or nobody's first; or why
 * there is none to feed with: not held, not food, or someone else's (Ruling GE; stolen goods keep their owner, Rulings BU,
 * EL, FK).
 */
function heldFood(ctx: ToolContext, name: string): Item | Refusal {
  const { world, agent } = ctx;
  const held = agent.inventory.map((id) => world.items.get(id)).filter((it): it is Item => !!it);
  const key = norm(name);
  const byId = held.filter((it) => norm(it.id) === key);
  const named = byId.length ? byId : held.filter((it) => matchesKind(it.kind, name));
  const item = named.find((it) => mayUse(it, agent.id, ctx.sys.homes)) ?? named[0];
  if (!item) return NOT_HELD;
  if (!ITEM_DEFS[item.kind].food) return { ok: false, message: "That isn't food." };
  if (!mayUse(item, agent.id, ctx.sys.homes)) {                         // Ruling GQ's one check, in feed's own words (Ruling GE)
    const whose = world.agents.get(itemOwner(item, ctx.sys.homes)!)?.name ?? 'someone else';
    return { ok: false, message: `The ${ITEM_DEFS[item.kind].name} is ${whose}'s. You can only feed with food that is yours or nobody's.` };
  }
  return item;
}

/** The other agent to feed, alive and awake (knocked down is fine). */
function toFeed(ctx: ToolContext, name: string): AgentBody | Refusal {
  const target = someoneElse(ctx, name, 'You can only feed someone else.');
  if ('message' in target) return target;
  if (!target.alive) return { ok: false, message: `${target.name} isn't alive.` };
  if (target.sleep) return { ok: false, message: `${target.name} is asleep.` };
  return target;
}

/** The target eats the food exactly as `eat` would have it eat it (consumeFood): the same values and the same risks. */
function feedNow(ctx: ToolContext, target: AgentBody, item: Item): Outcome {
  const v = target.vitals;
  const before = v ? { hunger: v.hunger, thirst: v.thirst } : null;
  const what = itemPhrase(item.kind);
  const felt = consumeFood(ctx.world, target, item, ctx.rng);
  cared(ctx, target, 'feed', { itemKind: item.kind, receiverVitals: before });
  ctx.sys.sightings?.tell(target.id, `${ctx.agent.name} fed you ${what}.${felt}`);
  return { ok: true, message: `You fed ${target.name} ${what}.` };
}

function feed(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const name = String(args.agent ?? '');
  const food = String(args.item ?? '');
  const target = toFeed(ctx, name);
  if ('message' in target) return target;
  const item = heldFood(ctx, food);
  if ('message' in item) return item;
  return inPerson(ctx, () => toFeed(ctx, name), (t) => {
    const still = ctx.agent.inventory.includes(item.id) ? item : heldFood(ctx, food);
    return 'message' in still ? still : feedNow(ctx, t, still);
  });
}

// ---------- tend ----------

/** The other agent to tend, alive and hurt, and not tended by this agent within the last island hour. */
function toTend(ctx: ToolContext, name: string): AgentBody | Refusal {
  const target = someoneElse(ctx, name, 'You can only tend someone else.');
  if ('message' in target) return target;
  if (!target.alive) return { ok: false, message: `${target.name} isn't alive.` };
  if ((target.vitals?.health ?? 100) >= 100) return { ok: false, message: `${target.name} isn't hurt.` };
  const last = ctx.sys.cooldowns?.lastTended(ctx.agent.id, target.id) ?? null;
  const next = last === null ? null : last + (CARE.tendEveryIslandHours * ctx.world.clock.dayLengthSec) / 24;
  if (next !== null && ctx.world.t < next - 1e-9) {
    return { ok: false, message: `You tended ${target.name} not long ago. You can again at ${ctx.world.clock.nextMinuteLabel(next)}.` };
  }
  return target;
}

/** The end of a tend: everything checked again (the other agent may have moved off, or be out of reach up a tree), then the health. */
function tendEnd(ctx: ToolContext, name: string, t: number): Outcome {
  const now = toTend(ctx, name);
  if ('message' in now) return now;
  const reach = handReach(ctx.agent, now);
  if (typeof reach === 'object') return reach;
  if (reach === 'far') return { ok: false, message: `${now.name} moved away.` };
  const v = now.vitals!;
  const before = v.health;
  v.health = Math.min(100, v.health + CARE.tendHealth);
  ctx.sys.cooldowns?.tend(ctx.agent.id, now.id, t);
  cared(ctx, now, 'tend');
  ctx.sys.sightings?.tell(now.id, `${ctx.agent.name} tended your wounds.`);
  return { ok: true, message: `You tended ${now.name}'s wounds (+${Math.round(v.health - before)} health).` };
}

/** CARE.tendSeconds beside the other agent, then CARE.tendHealth health for it, up to 100; checked again at the end. */
function tend(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const name = String(args.agent ?? '');
  const target = toTend(ctx, name);
  if ('message' in target) return target;
  const reach = handReach(ctx.agent, target);
  if (typeof reach === 'object') return reach;
  if (reach === 'far') {
    if (ctx.afterWalk) return { ok: false, message: `${target.name} moved away.` };   // walked there already: no chase
    return walkThen(ctx, target.pos, target.name, REACH, { tool: 'tend', args: { agent: name } });
  }
  return timed(ctx, CARE.tendSeconds, `tending ${target.name}'s wounds`, () => tendEnd(ctx, name, ctx.world.t), 'idle', { work: 'gather' });
}

// ---------- wake_up and help_up ----------

function toWake(ctx: ToolContext, name: string): AgentBody | Refusal {
  const target = someoneElse(ctx, name, 'You can only wake someone else up.');
  if ('message' in target) return target;
  if (!target.alive) return { ok: false, message: `${target.name} isn't alive.` };
  return target.sleep ? target : { ok: false, message: `${target.name} is awake.` };
}

/** Wakes the other agent the way an attack or a zombie does (`wake`): its sleep ends at its next step and it gets up. */
function wakeUp(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const name = String(args.agent ?? '');
  return inPerson(ctx, () => toWake(ctx, name), (target) => {
    wake(target, `${ctx.agent.name} woke you up.`);
    cared(ctx, target, 'wake_up');
    return { ok: true, message: `You woke ${target.name} up.` };
  });
}

function toHelpUp(ctx: ToolContext, name: string): AgentBody | Refusal {
  const target = someoneElse(ctx, name, 'You can only help someone else up.');
  if ('message' in target) return target;
  if (!target.alive) return { ok: false, message: `${target.name} isn't alive.` };
  return isStunned(ctx.world, target) ? target : { ok: false, message: `${target.name} isn't knocked down.` };
}

/** A knocked-down agent gets up at once (endKnockDown, as when its time is up): its waiting calls run on its next step. */
function helpUp(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const name = String(args.agent ?? '');
  return inPerson(ctx, () => toHelpUp(ctx, name), (target) => {
    endKnockDown(target);
    cared(ctx, target, 'help_up');
    ctx.sys.sightings?.tell(target.id, `${ctx.agent.name} helped you up.`);
    return { ok: true, message: `You helped ${target.name} up.` };
  });
}

const AGENT = AGENT_PARAM;

export const CARE_TOOLS: ToolDef[] = [
  {
    name: 'feed', stage: 7, kind: 'activity', category: 'working',
    available: (run) => (run.world.vitals.hunger || run.world.vitals.thirst) && twoOrMore(run),
    params: {
      agent: AGENT,
      item: { type: 'string', required: true, description: "A food you hold that is yours or nobody's: an id or kind." },
    },
    description: 'They must be awake; it fills their food (and water, for a soup or a juice) at once.',
    run: feed,
  },
  {
    name: 'tend', stage: 7, kind: 'activity', category: 'working',
    available: (run) => run.world.vitals.health && twoOrMore(run),
    params: { agent: AGENT },
    description: `${CARE.tendSeconds} s: they get ${CARE.tendHealth} health back. Once an island hour per agent.`,
    run: tend,
  },
  {
    name: 'wake_up', stage: 7, kind: 'activity', category: 'talking',
    available: (run) => run.world.vitals.sleep && twoOrMore(run),
    params: { agent: AGENT },
    description: 'Wake up another agent who is asleep.',
    run: wakeUp,
  },
  {
    name: 'help_up', stage: 7, kind: 'activity', category: 'talking', available: twoOrMore,
    params: { agent: AGENT },
    description: 'Help a knocked-down agent back onto their feet at once.',
    run: helpUp,
  },
];
