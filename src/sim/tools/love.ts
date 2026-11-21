import { relationshipsPossible, type AgentConfig, type AgentId, type RunConfig } from '../../shared/config';
import type { AgentBody } from '../../shared/entities';
import type { RelAction } from '../../shared/events';
import { dist2 } from '../../shared/geometry';
import { LOVE, type AskKind, type Relationships } from '../relationships';
import { hasHouses } from '../worldgen';
import type { Refusal } from '../sight';
import { REACH } from '../world';
import { handReach, otherAgent, timed, walkThen } from './hands';
import { AGENT_PARAM } from './params';
import { hasTool, type ToolContext, type ToolDef, type ToolResult } from './registry';

// Task 7.7 (spec §12.7, Ruling CK): dating, partners and moving in, holding hands and a kiss, only between a man and a
// woman in a run where they can date. Ruling HD: ask_out, propose_partnership, move_in, hold_hands and kiss act on the
// other agent in person (agentByName: a hider more than 4 m off can't be named, and a sleeper is refused); the answers and
// a break-up name it in the abstract (agentCalled), from anywhere, a sleeper told at its next observation. Ruling HK: a
// break-up works on a dead partner too, so one left dead until a reset never holds the other back. Ruling HE: a
// question, an answer and a break-up are told to the two alone; holding hands and a kiss are seen by others in sight.

type Outcome = { ok: boolean; message: string };

const EPS = 1e-9;
const SEX: Refusal = { ok: false, message: 'Relationships here are only between a man and a woman.' };
const SELF: Refusal = { ok: false, message: "You can't do that with yourself." };

/** A man and a woman (spec §12.7, as the user said). */
const opposite = (run: RunConfig, a: AgentId, b: AgentId): boolean => {
  const [x, y] = [a, b].map((id) => run.agents.find((c) => c.id === id)?.sex ?? 'none');
  return x !== 'none' && y !== 'none' && x !== y;
};

const nameOf = (ctx: ToolContext, id: AgentId): string => ctx.world.agents.get(id)?.name ?? 'someone';

/** How a tool finds the other agent (Rulings HD, HK): in person, in the abstract, or in the abstract and dead or alive. */
type Finding = 'in person' | 'abstract' | 'abstract, dead too';

/**
 * The other agent `raw` names, and the run's relationships; or the refusal, checked in this order: the caller itself,
 * nobody called that (a hider more than 4 m off, in person), not a man and a woman, dead (but for a break-up, Ruling HK),
 * and asleep (in person only).
 */
function other(ctx: ToolContext, raw: string, how: Finding): { them: AgentBody; love: Relationships } | Refusal {
  const love = ctx.sys.relationships;
  if (!love) return SEX;                                                 // a run without them
  const found = otherAgent(ctx, raw, SELF.message, true, how !== 'in person');
  if ('message' in found) return found;
  if (!opposite(ctx.run, ctx.agent.id, found.id)) return SEX;
  if (!found.alive && how !== 'abstract, dead too') return { ok: false, message: `${found.name} isn't alive.` };
  if (how === 'in person' && found.sleep) return { ok: false, message: `${found.name} is asleep.` };
  return { them: found, love };
}

/** One relationship at a time (spec §12.7): why the caller and `them` can't start one, or null. */
function taken(ctx: ToolContext, love: Relationships, them: AgentBody): Outcome | null {
  const mine = love.partnerOf(ctx.agent.id);
  if (mine) return { ok: false, message: `You're already with ${nameOf(ctx, mine)}. Break up first.` };
  return love.partnerOf(them.id) ? { ok: false, message: `${them.name} is already with someone.` } : null;
}

/** Logs what the caller did with `them`: the couple's status after it, and whether they live together. */
function logged(ctx: ToolContext, love: Relationships, them: AgentBody, action: RelAction): void {
  const [a, b] = [ctx.agent.id, them.id];
  ctx.emit({ type: 'relationship', from: a, to: b, action, status: love.status(a, b), together: love.together(a, b) });
}

const notTogether = (them: AgentBody): Outcome => ({ ok: false, message: `You and ${them.name} aren't together.` });

// ---------- questions ----------

/** " Answer with accept_relationship or decline_relationship.", naming only the answers the run has (Rulings GB, HE). */
function answerWith(ctx: ToolContext): string {
  const on = ['accept_relationship', 'decline_relationship'].filter((t) => hasTool(ctx, t));
  return on.length ? ` Answer with ${on.join(' or ')}.` : '';
}

/** A question asked out loud reaches LOVE.askRange metres. */
function tooFar(ctx: ToolContext, them: AgentBody): Outcome | null {
  const d = dist2(ctx.agent.pos, them.pos);
  return d > LOVE.askRange + EPS ? { ok: false, message: `${them.name} is too far away to ask (${Math.round(d)} m). Get within ${LOVE.askRange} m.` } : null;
}

/** The question is asked: open for an island hour, told to `them` alone (Ruling HE), and logged. */
function asked(ctx: ToolContext, love: Relationships, them: AgentBody, kind: AskKind, action: RelAction, line: string, message: string): Outcome {
  const t = ctx.world.t;
  love.ask(ctx.agent.id, them.id, kind, t, t + (LOVE.askLastsIslandHours * ctx.world.clock.dayLengthSec) / 24);   // island hours (Ruling I)
  ctx.sys.sightings?.tell(them.id, `${line}${answerWith(ctx)}`);
  logged(ctx, love, them, action);
  return { ok: true, message };
}

/** The 15 m rule comes before whether either is with someone else, so nobody learns that from afar. */
function askOut(ctx: ToolContext, raw: string): ToolResult {
  const found = other(ctx, raw, 'in person');
  if ('message' in found) return found;
  const { them, love } = found;
  const me = ctx.agent;
  if (love.status(me.id, them.id) !== 'none') return { ok: false, message: `You and ${them.name} are already together.` };
  return tooFar(ctx, them) ?? taken(ctx, love, them) ?? asked(ctx, love, them, 'date', 'ask_out', `${me.name} asks you out.`, `You asked ${them.name} out.`);
}

function propose(ctx: ToolContext, raw: string): ToolResult {
  const found = other(ctx, raw, 'in person');
  if ('message' in found) return found;
  const { them, love } = found;
  const status = love.status(ctx.agent.id, them.id);
  if (status === 'partners') return { ok: false, message: `You and ${them.name} are already partners.` };
  if (status !== 'dating') return { ok: false, message: `You and ${them.name} aren't dating.` };
  return tooFar(ctx, them)
    ?? asked(ctx, love, them, 'partners', 'propose', `${ctx.agent.name} asks you to be partners.`, `You asked ${them.name} to be partners.`);
}

/** Partners on an island with houses (Ruling MW), the other with a home of its own; no distance rule (the plan gives none). */
function moveIn(ctx: ToolContext, raw: string): ToolResult {
  const found = other(ctx, raw, 'in person');
  if ('message' in found) return found;
  const { them, love } = found;
  if (love.status(ctx.agent.id, them.id) !== 'partners') return { ok: false, message: `You and ${them.name} aren't partners.` };
  if (love.together(ctx.agent.id, them.id)) return { ok: false, message: `You and ${them.name} already live together.` };
  if (!ctx.sys.homes?.homeOf(them.id)) return { ok: false, message: `${them.name} has no home.` };
  return asked(ctx, love, them, 'move_in', 'ask_move_in', `${ctx.agent.name} asks to move into your home.`, `You asked to move into ${them.name}'s home.`);
}

// ---------- answers ----------

/**
 * Why `them`'s question can't be said yes to now, or null. It is checked again at the answer, since either may have paired
 * up, broken up or lost a home meanwhile (one relationship at a time).
 */
function cannotAccept(ctx: ToolContext, love: Relationships, them: AgentBody, kind: AskKind): Outcome | null {
  const me = ctx.agent;
  const status = love.status(me.id, them.id);
  if (kind === 'date') return taken(ctx, love, them);
  if (kind === 'partners') return status === 'dating' ? null : { ok: false, message: `You and ${them.name} aren't dating.` };
  if (status !== 'partners') return { ok: false, message: `You and ${them.name} aren't partners.` };
  if (love.together(me.id, them.id)) return { ok: false, message: `You and ${them.name} already live together.` };
  return ctx.sys.homes?.homeOf(me.id) ? null : { ok: false, message: "You don't have a home." };
}

/** What each yes says to the one who said it, and what the asker is told. */
const YES: Record<AskKind, (me: string, them: string) => [said: string, told: string]> = {
  date: (me, them) => [`You and ${them} are now dating.`, `${me} said yes: you're now dating.`],
  partners: (me, them) => [`You and ${them} are now partners.`, `${me} said yes: you're now partners.`],
  move_in: (me, them) => [`${them} now lives in your home.`, `${me} said yes: you now live in ${me}'s home.`],
};

function accept(ctx: ToolContext, raw: string): ToolResult {
  const found = other(ctx, raw, 'abstract');
  if ('message' in found) return found;
  const { them, love } = found;
  const kind = love.pending(them.id, ctx.agent.id);
  if (!kind) return { ok: false, message: `${them.name} hasn't asked you anything.` };
  const unfit = cannotAccept(ctx, love, them, kind);
  if (unfit) return unfit;
  love.accept(them.id, ctx.agent.id);
  if (kind === 'move_in') ctx.sys.homes?.relabel();                    // "Blue and Red's home"
  logged(ctx, love, them, 'accept');
  const [said, toldThem] = YES[kind](ctx.agent.name, them.name);
  ctx.sys.sightings?.tell(them.id, toldThem);
  return { ok: true, message: said };
}

function decline(ctx: ToolContext, raw: string): ToolResult {
  const found = other(ctx, raw, 'abstract');
  if ('message' in found) return found;
  const { them, love } = found;
  if (!love.pending(them.id, ctx.agent.id)) return { ok: false, message: `${them.name} hasn't asked you anything.` };
  love.decline(them.id, ctx.agent.id);
  logged(ctx, love, them, 'decline');
  ctx.sys.sightings?.tell(them.id, `${ctx.agent.name} said no.`);
  return { ok: true, message: `You said no to ${them.name}.` };
}

/**
 * The couple ends; living together with it, and the nameplate goes back. A dead partner can be left too (Ruling HK); it is
 * told at its next observation, if it comes back before a reset.
 */
function breakUp(ctx: ToolContext, raw: string): ToolResult {
  const found = other(ctx, raw, 'abstract, dead too');
  if ('message' in found) return found;
  const { them, love } = found;
  if (love.status(ctx.agent.id, them.id) === 'none') return notTogether(them);
  const lived = love.together(ctx.agent.id, them.id);
  love.breakUp(ctx.agent.id, them.id);
  if (lived) ctx.sys.homes?.relabel();
  logged(ctx, love, them, 'break_up');
  ctx.sys.sightings?.tell(them.id, `${ctx.agent.name} broke up with you.`);
  return { ok: true, message: `You broke up with ${them.name}.` };
}

// ---------- holding hands and a kiss ----------

/**
 * `act` on the one the caller is dating or partners with, hand to hand (handReach, Ruling GN): at once within reach,
 * else after a walk up to it (walkThen), checked again there; one that moved away meanwhile is not chased.
 */
function upClose(ctx: ToolContext, tool: string, raw: string, act: (them: AgentBody, love: Relationships) => ToolResult): ToolResult {
  const found = other(ctx, raw, 'in person');
  if ('message' in found) return found;
  const { them, love } = found;
  if (love.status(ctx.agent.id, them.id) === 'none') return notTogether(them);
  const reach = handReach(ctx.agent, them);
  if (typeof reach === 'object') return reach;
  if (reach === 'near') return act(them, love);
  if (ctx.afterWalk) return { ok: false, message: `${them.name} moved away.` };
  return walkThen(ctx, them.pos, them.name, REACH, { tool, args: { agent: raw } });
}

/** Tells `them`, and everyone else in sight sees it (Ruling HE); a feed gesture both bodies show comes from the event. */
function shown(ctx: ToolContext, love: Relationships, them: AgentBody, action: 'hold_hands' | 'kiss', toThem: string, seen: string): void {
  logged(ctx, love, them, action);
  ctx.sys.sightings?.tell(them.id, toThem);
  ctx.sys.sightings?.post(ctx.world, ctx.agent, (v) => (v.id === them.id ? null : seen));
}

/**
 * LOVE.holdSeconds of holding hands: the caller's own timed activity (Ruling HF); the other is not made busy. It ends
 * early, letting go, when the two are out of reach of each other, when either sleeps or dies, or when they break up.
 */
function holdHands(ctx: ToolContext, them: AgentBody, love: Relationships): ToolResult {
  const me = ctx.agent;
  shown(ctx, love, them, 'hold_hands', `${me.name} takes your hand.`, `${me.name} and ${them.name} are holding hands.`);
  const apart = (): boolean => {
    const now = ctx.world.agents.get(them.id);
    return !now?.alive || !!now.sleep || !!me.sleep || love.status(me.id, them.id) === 'none' || handReach(me, now) !== 'near';
  };
  const letGo: Outcome = { ok: true, message: `You let go of ${them.name}'s hand.` };
  return timed(ctx, LOVE.holdSeconds, `holding hands with ${them.name}`, () => (apart() ? letGo : { ok: true, message: `You hold hands with ${them.name}.` }), 'idle', {
    endWhen: apart, cut: () => letGo, holds: them.id,
  });
}

/** A short, non-explicit kiss. */
function kiss(ctx: ToolContext, them: AgentBody, love: Relationships): ToolResult {
  shown(ctx, love, them, 'kiss', `${ctx.agent.name} kissed you.`, `${ctx.agent.name} kissed ${them.name}.`);
  return { ok: true, message: `You kissed ${them.name}.` };
}

// ---------- the tools ----------

/** Only a man or a woman has the tools (spec §12.11: the sex sentence and the relationship tools differ per agent). */
const lover = (run: RunConfig, a: AgentConfig): boolean => relationshipsPossible(run) && a.sex !== 'none';
const tool = (name: string, kind: ToolDef['kind'], description: string, run: (ctx: ToolContext, raw: string) => ToolResult, available = relationshipsPossible): ToolDef => ({
  name, stage: 7, kind, category: 'talking', available, forAgent: lover, params: { agent: AGENT_PARAM }, description,
  run: (ctx, args) => run(ctx, String(args.agent ?? '')),
});

/** "an island hour" (LOVE.askLastsIslandHours): how long a question stays open. */
const ANSWER_WITHIN = LOVE.askLastsIslandHours === 1 ? 'an island hour' : `${LOVE.askLastsIslandHours} island hours`;

// Task 4.12 (spec 4.9): each says what it does, checked against the code: the 15 m of a question asked out loud (tooFar), the
// hour it stays open (asked), an answer or a break-up from anywhere (found in the abstract); move_in has no distance rule.
export const LOVE_TOOLS: ToolDef[] = [
  tool('ask_out', 'instant', `Ask someone of the other sex, within ${LOVE.askRange} m, to date you. They have ${ANSWER_WITHIN} to answer yes or no.`, askOut),
  tool('propose_partnership', 'instant', `Ask the one you're dating, within ${LOVE.askRange} m, to become partners. They have ${ANSWER_WITHIN} to answer.`, propose),
  tool('accept_relationship', 'instant', "Say yes to this agent's question: to date you, to be partners, or to move into your home. Only for those questions.", accept),
  tool('decline_relationship', 'instant', "Say no to this agent's question: to date you, to be partners, or to move into your home.", decline),
  tool('break_up', 'instant', 'End your relationship with this agent, from anywhere.', breakUp),
  tool('hold_hands', 'activity', "Hold hands with the one you're dating or your partner.", (ctx, raw) => upClose(ctx, 'hold_hands', raw, (t, l) => holdHands(ctx, t, l))),
  tool('kiss', 'activity', "Kiss the one you're dating or your partner.", (ctx, raw) => upClose(ctx, 'kiss', raw, (t, l) => kiss(ctx, t, l))),
  tool('move_in', 'instant', `Ask your partner if you can move into their home. They have ${ANSWER_WITHIN} to answer.`, moveIn, (run) => relationshipsPossible(run) && hasHouses(run.world)),
];
