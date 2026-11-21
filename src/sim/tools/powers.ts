import type { AgentConfig, PowerKind, RunConfig } from '../../shared/config';
import type { AgentBody } from '../../shared/entities';
import { dist2, type XY } from '../../shared/geometry';
import { ITEM_DEFS } from '../../shared/items';
import { cleanOwnerText } from '../owner';
import { POWER } from '../powers';
import { agentByName, sightOf } from '../sight';
import { hit, hitZombie, zombieNamed, type HitWords } from './combat';
import { fireTarget, shootFire } from './fire';
import { itemLabel } from './hands';
import { AGENT_PARAM } from './params';
import { type ToolContext, type ToolDef, type ToolResult } from './registry';
import { SPOT } from './vandal';

// Task 7.6 (spec §12.5, Ruling CL): the superpowers. Each is the tool of an agent the owner gave it to (`forAgent`), and
// rests an island hour after use. All three act on someone or something the user can see (Ruling GZ): an agent is found
// by agentByName (a hider more than 4 m off is refused, Ruling GH), then must be within the user's sight range. None
// needs a hand's reach, so a target up a tree is reached too.

const EPS = 1e-9;
const FEELING = /^\p{L}{1,20}$/u;
const TOO_FAR: ToolResult = { ok: false, message: "That's too far away to reach." };

/** The power's rest, or null when it is ready: "Your power needs rest. You can use it again at 15:00." */
function resting(ctx: ToolContext, power: PowerKind): ToolResult | null {
  const at = ctx.sys.powers?.readyAt(ctx.agent.id, power, ctx.world.t) ?? null;
  return at === null ? null : { ok: false, message: `Your power needs rest. You can use it again at ${ctx.world.clock.nextMinuteLabel(at)}.` };
}

/** Within the user's own sight range (farther up a tree). */
const inReach = (ctx: ToolContext, at: XY): boolean => dist2(ctx.agent.pos, at) <= sightOf(ctx.world, ctx.agent) + EPS;

/**
 * The other living agent `raw` names, within the user's sight; else the refusal: nobody called that, a hider more than
 * 4 m off (Ruling GH), the user itself (`self`), a dead one (attack's words), or one beyond its sight (`far`).
 */
function otherAgent(ctx: ToolContext, raw: string, self: string, far: (name: string) => string): AgentBody | ToolResult {
  const found = agentByName(ctx.world, ctx.agent.pos, raw);
  if (!found) return { ok: false, message: `There's nobody called ${raw.trim()} here.` };
  if ('message' in found) return found;
  if (found.id === ctx.agent.id) return { ok: false, message: self };
  if (!found.alive) return { ok: false, message: `${found.name} is dead.` };
  if (!inReach(ctx, found.pos)) return { ok: false, message: far(found.name) };
  return found;
}

/** The power is spent at the world's time now, and logged. */
function spend(ctx: ToolContext, power: PowerKind, target: string, detail: string, until: number | null = null): void {
  ctx.sys.powers?.used(ctx.agent.id, power, ctx.world.t);
  ctx.emit({ type: 'power', agentId: ctx.agent.id, power, target, detail, until });
}

const mindTooFar = (name: string): string => `${name} is too far away to reach with your mind.`;

// ---------- read_mind ----------

/** The thought of the target's latest decision, cleaned like any untrusted words (Ruling HB); never its notebook or to-dos. */
function readMind(ctx: ToolContext, raw: string): ToolResult {
  const rest = resting(ctx, 'read_mind');
  if (rest) return rest;
  const target = otherAgent(ctx, raw, 'You already know your own mind.', mindTooFar);
  if ('message' in target) return target;
  const thought = cleanOwnerText(ctx.sys.thoughtOf?.(target.id) ?? '');
  spend(ctx, 'read_mind', target.id, thought);
  return { ok: true, message: thought ? `You hear ${target.name}'s thoughts: "${thought}"` : `${target.name}'s mind is quiet right now.` };
}

// ---------- shoot_fire ----------

/** shoot_fire's words for attack's hit (Ruling HA). */
function shotWords(ctx: ToolContext, target: AgentBody): HitWords {
  const [o, t, damage] = [ctx.agent.name, target.name, POWER.fireDamage];
  return {
    damage, woke: `${o} shot fire at you and you woke up.`, hurt: `${o} shot fire at you.`, seen: `You saw ${o} shoot fire at ${t}.`,
    didHurt: `You shot fire at ${t} (${damage} damage).`,
    knocked: (d) => `${o} shot fire at you and knocked you down${d ? `; you dropped the ${ITEM_DEFS[d.kind].name}` : ''}.`,
    didKnock: (d) => `You shot fire at ${t} and knocked them down${d ? `; they dropped the ${itemLabel(d)}` : ''}.`,
  };
}

/**
 * At an agent: attack's hit with 25 damage (or a knock-down without health), a violence crime when there is anyone to
 * wrong. At a zombie: attack's zombie hit, no crime. At an object or a spot: set_fire's way of lighting, from afar.
 */
function shoot(ctx: ToolContext, raw: string): ToolResult {
  const rest = resting(ctx, 'shoot_fire');
  if (rest) return rest;
  const text = raw.trim();
  if (!text) return { ok: false, message: 'Say what to shoot fire at.' };
  const zombie = zombieNamed(ctx, text);
  if (zombie) {
    if (!inReach(ctx, zombie.pos)) return TOO_FAR;
    return used(ctx, zombie.id, hitZombie(ctx, zombie, POWER.fireDamage, `You shot fire at ${zombie.id} (${POWER.fireDamage} damage).`));
  }
  if (agentByName(ctx.world, ctx.agent.pos, text)) {
    const target = otherAgent(ctx, text, "You can't shoot fire at yourself.", () => TOO_FAR.message);
    if ('message' in target) return target;
    return used(ctx, target.id, hit(ctx, target, shotWords(ctx, target)));
  }
  const spot = SPOT.exec(text);
  if (spot && !ctx.world.inBounds(Number(spot[1]), Number(spot[2]))) return TOO_FAR;
  const t = fireTarget(ctx, text);
  if ('ok' in t) return t;
  if (!inReach(ctx, t.at)) return TOO_FAR;
  const res = shootFire(ctx, t);
  return res.ok ? used(ctx, t.id, res) : res;
}

/** A shot that was taken: the power rests, and the event's detail is what it did. */
function used(ctx: ToolContext, target: string, res: ToolResult): ToolResult {
  spend(ctx, 'shoot_fire', target, res.message);
  return res;
}

// ---------- sway_mood ----------

/** For an island hour the target's observation says "You suddenly feel <feeling>." after its YOU line; it is never told why. */
function swayMood(ctx: ToolContext, raw: string, rawFeeling: string): ToolResult {
  const rest = resting(ctx, 'sway_mood');
  if (rest) return rest;
  const feeling = rawFeeling.trim().toLowerCase();
  if (!FEELING.test(feeling)) return { ok: false, message: 'The feeling must be one word.' };
  const target = otherAgent(ctx, raw, "You can't sway your own mood.", mindTooFar);
  if ('message' in target) return target;
  const until = ctx.sys.powers?.sway(target.id, feeling, ctx.agent.id, ctx.world.t) ?? null;
  spend(ctx, 'sway_mood', target.id, feeling, until);
  return { ok: true, message: `You sway ${target.name}'s mood toward ${feeling} for an island hour.` };
}

// ---------- the tools ----------

/** Only an agent the owner gave the power to has its tool (a power switched off for the run is gone for it too: toolsFor). */
const hasPower = (power: PowerKind) => (_run: RunConfig, a: AgentConfig): boolean => a.powers.includes(power);
const always = (): boolean => true;
const AGENT = AGENT_PARAM;

export const POWER_TOOLS: ToolDef[] = [
  {
    name: 'read_mind', stage: 7, kind: 'instant', category: 'exploring', available: always, forAgent: hasPower('read_mind'),
    params: { agent: AGENT },
    description: 'Hear what another agent in sight is thinking: the thought behind their latest decision. They never know.',
    run: (ctx, args) => readMind(ctx, String(args.agent)),
  },
  {
    name: 'shoot_fire', stage: 7, kind: 'instant', category: 'fighting', available: always, forAgent: hasPower('shoot_fire'),
    params: {
      target: {
        type: 'string', required: true,
        description: "An agent's name, a zombie's id like zombie#2, another id, or x,y or x,y,h (metres).",
      },
    },
    description: `From your hands at someone or something in sight, without walking. An agent loses ${POWER.fireDamage} health `
      + `(knocked down if the island has no health), a zombie ${POWER.fireDamage}; what burns there catches fire. `
      + 'Everyone in sight sees a shot at an agent or at what is not only yours; the one hit always knows.',
    run: (ctx, args) => shoot(ctx, String(args.target)),
  },
  {
    name: 'sway_mood', stage: 7, kind: 'instant', category: 'talking', available: always, forAgent: hasPower('sway_mood'),
    params: { agent: AGENT, feeling: { type: 'string', required: true, description: 'One word, like joyful or afraid.' } },
    description: 'Make another agent in sight feel it at once, for an island hour. They never know it came from you.',
    run: (ctx, args) => swayMood(ctx, String(args.agent), String(args.feeling)),
  },
];
