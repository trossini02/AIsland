import type { AgentId } from '../../shared/config';
import type { AgentBody, Item } from '../../shared/entities';
import { dist2 } from '../../shared/geometry';
import { itemPhrase, pluralOf } from '../../shared/items';
import { bagFull, roomFor } from '../bag';
import { cleanLine, cutWithDots } from '../../shared/text';
import { HEARING, quoted } from '../hearing';
import { itemOwner } from '../law/homes';
import { agentByName, hiddenFrom, type Refusal } from '../sight';
import { REACH, type World } from '../world';
import { countOf, handReach, heldItem, heldNamed, heldOfKind, howMany, otherAgent, stoppedShort, walkUpTo } from './hands';
import { AGENT_PARAM, COUNT_PARAM, HELD } from './params';
import { type ToolContext, type ToolDef, type ToolResult } from './registry';
import { wakeNamed } from './survival';

/** What a speaker is told when nobody is in range (the live feed keeps this line). */
export const NOBODY_HEARD = 'Nobody is close enough to hear you.';
/** What a singer is told after "You sing." when nobody is in range (Task 7.2; the live feed keeps this line too). */
export const SUNG_ALONE = 'You sing. Nobody is close enough to hear.';
/** Characters of one's own words echoed back in a result; longer words are cut with "…" (Task 4.2). */
export const ECHO_MAX = 160;
/** What a radio result ends with when nobody holding one of the pair heard it (the live feed keeps this line). */
export const RADIO_UNHEARD = 'Nobody heard you on the radio.';
/**
 * Whether a say, shout, sing or radio result says that nobody heard (the feed keeps the action line for these). Only what
 * follows the echoed words is read: they have no double quote inside (echo), so they end at the second one.
 */
export const unheard = (message: string): boolean => {
  const after = message.slice(message.indexOf('"', message.indexOf('"') + 1) + 1);
  return after.includes(NOBODY_HEARD) || message === SUNG_ALONE || message.endsWith(RADIO_UNHEARD);
};
/** The longest say, and the longest line into a walkie-talkie (Task 3.10's radio). */
export const SAY_MAX = 300;
const SHOUT_MAX = 120;
const WHISPER_MAX = 200;
const SING_MAX = 200;

/** One's own words in double quotes, inner quotes made single, cut to ECHO_MAX characters with "…". */
export function echo(text: string): string {
  return `"${cutWithDots(quoted(text), ECHO_MAX)}"`;
}

/** A result's words and, when anyone is named, who heard them (heardWords): never a space at the end. */
const withHearers = (said: string, who: string): string => (who ? `${said} ${who}` : said);

/** "Blue", "Blue and Green", "Blue, Green and Yellow". */
function list(names: readonly string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The sentences after one's echoed words: who heard (hiders never named), who was within `range` but asleep, and who was
 * too far away. Agents in slot order; the dead, the speaker and hiders appear in no list (Ruling LI, P6).
 */
export function heardWords(w: World, speaker: AgentBody, heardBy: readonly AgentId[], range: number): string {
  const heard: string[] = [];
  const asleep: string[] = [];
  const far: string[] = [];
  for (const a of w.agents.values()) {
    if (a.id === speaker.id || !a.alive || hiddenFrom(speaker.pos, a)) continue;
    if (heardBy.includes(a.id)) heard.push(a.name);
    else if (a.sleep && dist2(a.pos, speaker.pos) <= range) asleep.push(a.name);
    else far.push(a.name);
  }
  const parts: string[] = [];
  if (!heardBy.length) parts.push(NOBODY_HEARD);
  else if (heard.length) parts.push(`${list(heard)} heard you.`);
  if (asleep.length) parts.push(`${list(asleep)} ${asleep.length > 1 ? 'are' : 'is'} asleep.`);
  if (far.length) parts.push(`${list(far)} ${far.length > 1 ? 'are' : 'is'} too far away to hear.`);
  return parts.join(' ');
}

/**
 * The radio tool's result (Task 3.10): its words echoed, and the names of those holding one of the pair who heard (in
 * slot order), in the same wording as a say.
 */
export function radioResult(text: string, heard: readonly string[]): string {
  return `You said on the radio: ${echo(text)} ${heard.length ? `${list(heard)} heard you.` : RADIO_UNHEARD}`;
}

type Talk = { world: { abilities: { talk: boolean } }; agents: unknown[] };
export const talkAvailable = (run: Talk) => run.world.abilities.talk && run.agents.length > 1;

/**
 * The words to speak, on one line with no control characters (agents-shared M7: what is logged is what is heard), or why
 * they can't be spoken: `empty` names the tool's own verb (Ruling GB: no tool points at say).
 */
export function words(raw: unknown, max: number, empty: string): { text: string } | { ok: false; message: string } {
  const text = cleanLine(String(raw ?? ''));
  if (!text) return { ok: false, message: empty };
  if (text.length > max) return { ok: false, message: `That is too long: at most ${max} characters.` };
  return { text };
}

function speak(volume: 'say' | 'shout', max: number) {
  return (ctx: ToolContext, args: Record<string, unknown>): ToolResult => {
    const said = words(args.text, max, volume === 'say' ? 'Say something.' : 'Shout something.');
    if ('message' in said) return said;
    const { text } = said;
    if (volume === 'shout') wakeNamed(ctx.world, ctx.agent, text);   // a sleeper shouted for by name close by wakes, and hears it (Task 2.5)
    const heardBy = ctx.sys.hearing?.post(ctx.world, ctx.agent, text, volume) ?? [];
    ctx.emit({ type: 'speech', agentId: ctx.agent.id, volume, text, heardBy });
    return { ok: true, message: withHearers(`You ${volume === 'say' ? 'said' : 'shouted'}: ${echo(text)}`, heardWords(ctx.world, ctx.agent, heardBy, HEARING[volume])) };
  };
}

/** Sings (Task 7.2): heard within HEARING.sing, never a talk or part of a conversation in the report (Ruling DI). */
function sing(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const said = words(args.text, SING_MAX, 'Sing something.');
  if ('message' in said) return said;
  const heardBy = ctx.sys.hearing?.post(ctx.world, ctx.agent, said.text, 'sing') ?? [];
  ctx.emit({ type: 'speech', agentId: ctx.agent.id, volume: 'sing', text: said.text, heardBy });
  return { ok: true, message: withHearers(`You sang: ${echo(said.text)}`, heardWords(ctx.world, ctx.agent, heardBy, HEARING.sing)) };
}

/**
 * Whispers to `to`, who is within HEARING.whisper and awake: only it hears the words (Stage 7 Review Focus 2); everyone
 * else in sight sees a whisper, never what was said. It counts as a talk, like say (Ruling DI).
 */
function whisperNow(ctx: ToolContext, to: AgentBody, text: string): { ok: boolean; message: string } {
  const { world, agent } = ctx;
  if (to.sleep) return { ok: false, message: `${to.name} is asleep and doesn't hear you.` };
  const heardBy = ctx.sys.hearing?.post(world, agent, text, 'whisper', to.id) ?? [];
  ctx.emit({ type: 'speech', agentId: agent.id, volume: 'whisper', text, heardBy, to: to.id });
  const seen = `${agent.name} whispers something to ${to.name}.`;
  ctx.sys.sightings?.post(world, agent, (v) => (v.id === to.id ? null : seen));
  return { ok: true, message: `You whispered to ${to.name}: ${echo(text)}` };
}

/** Walks within HEARING.whisper of the other agent first (where it stands now: no chase), then whispers. */
function whisper(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const said = words(args.text, WHISPER_MAX, 'Whisper something.');
  if ('message' in said) return said;
  const name = String(args.agent ?? '');
  const find = () => otherAgent(ctx, name, "You can't whisper to yourself.");
  const first = find();
  if ('message' in first) return first;
  if (first.sleep) return whisperNow(ctx, first, said.text);
  if (dist2(ctx.agent.pos, first.pos) <= HEARING.whisper) return whisperNow(ctx, first, said.text);
  return walkUpTo(ctx, first.pos, first.name, HEARING.whisper, () => {
    const now = find();
    if ('message' in now) return now;
    const left = dist2(ctx.agent.pos, now.pos);
    return left > HEARING.whisper ? stoppedShort(left) : whisperNow(ctx, now, said.text);
  });
}

/** A living agent other than the giver, by name; a hider more than 4 m off is refused (agentByName, Ruling GH). */
const findTarget = (ctx: ToolContext, name: string): AgentBody | Refusal | null =>
  agentByName(ctx.world, ctx.agent.pos, name, (a) => a.id !== ctx.agent.id && a.alive);

/**
 * Moves the held item into the target's bag and logs it. What was the giver's (or nobody's) becomes the
 * receiver's; a stolen thing stays its owner's, since nobody can give away what isn't theirs, and given back to its owner
 * it is that owner's in hand again (Ruling OF).
 */
function handOver(ctx: ToolContext, target: AgentBody, item: Item): void {
  const { agent } = ctx;
  agent.inventory = agent.inventory.filter((id) => id !== item.id);
  target.inventory.push(item.id);
  item.heldBy = target.id;
  if (item.owner === null || item.owner === agent.id) item.owner = target.id;
  if (item.owner === target.id) ctx.sys.crimes?.recovered(target.id, item.id);
  const v = target.vitals;
  ctx.emit({ type: 'give', from: agent.id, to: target.id, itemKind: item.kind, receiverVitals: v ? { hunger: v.hunger, thirst: v.thirst } : null });
}

/**
 * Hands over up to `count` of the held item's kind (Task 3.6), the item first, as many as fit in the target's bag, each by
 * handOver (one `give` event each). The target is told once (Ruling MB): one thing as lend tells it, more by their count.
 */
function giveAll(ctx: ToolContext, target: AgentBody, item: Item, count: number): ToolResult {
  const { agent, world } = ctx;
  const room = roomFor(world, target, item.kind);
  if (room === 0) return { ok: false, message: `${target.name}'s bag is full.` };
  const wanted = heldOfKind(world, agent, item).slice(0, count);
  const given = wanted.slice(0, room);
  for (const it of given) handOver(ctx, target, it);
  const told = given.length === 1 ? `${itemPhrase(item.kind)} (${item.id})` : `${given.length} ${pluralOf(item.kind)}`;
  ctx.sys.sightings?.tell(target.id, `${agent.name} gave you ${told}.`);
  const what = `You gave ${howMany(given)} to ${target.name}`;
  if (given.length < wanted.length) return { ok: true, message: `${what}; ${target.name}'s bag had room for only ${given.length}.` };
  return { ok: true, message: `${what}.` };
}

function give(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { agent } = ctx;
  const to = String(args.to);
  const target = findTarget(ctx, to);
  if (target && 'message' in target) return target;
  if (!target) return { ok: false, message: `There's nobody called ${to} here.` };
  const item = heldItem(ctx, args.item);
  if (!item || typeof args.item !== 'string' || !args.item.trim()) {
    return { ok: false, message: `You aren't holding ${String(args.item)}.` };
  }
  const count = countOf(args.count);
  if (bagFull(ctx.world, target, item.kind)) return { ok: false, message: `${target.name}'s bag is full.` };
  const reach = handReach(agent, target);                       // Ruling GN: a climber is out of reach from the ground
  if (typeof reach === 'object') return reach;
  if (reach === 'near') return giveAll(ctx, target, item, count);

  // Out of reach: walk to where they stand now, then hand over only if they are still close (no endless chase).
  return walkUpTo(ctx, target.pos, target.name, REACH, () => {
    const now = findTarget(ctx, to);
    if (now && 'message' in now) return now;
    if (!now) return { ok: false, message: `There's nobody called ${to} here.` };
    const again = handReach(agent, now);
    if (typeof again === 'object') return again;
    if (again === 'far') return stoppedShort(dist2(agent.pos, now.pos));
    if (!agent.inventory.includes(item.id)) return { ok: false, message: `You aren't holding ${item.id}.` };
    return giveAll(ctx, now, item, count);
  });
}

/**
 * Lends the held item (Task 7.4): it goes into the target's hands and stays the lender's, so the lender may take it back
 * and anyone else taking it is a theft from the lender; the borrower can't sell, trade or use it up (Rulings BU, EL, FK).
 */
function lendNow(ctx: ToolContext, target: AgentBody, item: Item): { ok: boolean; message: string } {
  const { agent } = ctx;
  agent.inventory = agent.inventory.filter((id) => id !== item.id);
  target.inventory.push(item.id);
  item.heldBy = target.id;
  ctx.emit({ type: 'lend', from: agent.id, to: target.id, itemKind: item.kind });
  ctx.sys.sightings?.tell(target.id, `${agent.name} lent you ${item.id}. It's still ${agent.name}'s.`);
  return { ok: true, message: `You lent ${item.id} to ${target.name}. It's still yours.` };
}

/** Why the held item can't be lent to `target` now: it isn't held, isn't the lender's own, or the target's bag is full. */
function lendRefusal(ctx: ToolContext, target: AgentBody, item: Item): { ok: false; message: string } | null {
  if (!ctx.agent.inventory.includes(item.id)) return { ok: false, message: `You aren't holding ${item.id}.` };
  if (itemOwner(item, ctx.sys.homes) !== ctx.agent.id) return { ok: false, message: `${item.id} isn't yours to lend.` };
  return bagFull(ctx.world, target, item.kind) ? { ok: false, message: `${target.name}'s bag is full.` } : null;
}

/** In person, like give (Ruling GH): walks within reach of where the other agent stands now, then lends (no chase). */
function lend(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { agent } = ctx;
  const name = String(args.agent ?? '');
  const find = () => otherAgent(ctx, name, "You can't lend to yourself.");
  const target = find();
  if ('message' in target) return target;
  const named = typeof args.item === 'string' && args.item.trim() ? heldNamed(ctx, args.item) : [];
  const item = named.find((it) => itemOwner(it, ctx.sys.homes) === agent.id) ?? named[0];   // of a kind, its own first
  if (!item) return { ok: false, message: `You aren't holding ${String(args.item)}.` };
  const no = lendRefusal(ctx, target, item);
  if (no) return no;
  const reach = handReach(agent, target);                       // Ruling GN
  if (typeof reach === 'object') return reach;
  if (reach === 'near') return lendNow(ctx, target, item);
  return walkUpTo(ctx, target.pos, target.name, REACH, () => {
    const now = find();
    if ('message' in now) return now;
    const again = handReach(agent, now);
    if (typeof again === 'object') return again;
    if (again === 'far') return stoppedShort(dist2(agent.pos, now.pos));
    return lendRefusal(ctx, now, item) ?? lendNow(ctx, now, item);
  });
}

export const SOCIAL_TOOLS: ToolDef[] = [
  {
    name: 'say', stage: 2, kind: 'instant', category: 'talking', available: (run) => talkAvailable(run),
    params: { text: { type: 'string', required: true, description: `Up to ${SAY_MAX} characters.` } },
    description: 'Only agents within 15 m hear it.',
    run: speak('say', SAY_MAX),
  },
  {
    name: 'shout', stage: 2, kind: 'instant', category: 'talking', available: (run) => talkAvailable(run),
    params: { text: { type: 'string', required: true, description: `Up to ${SHOUT_MAX} characters.` } },
    description: 'Agents within 60 m hear it.',
    run: speak('shout', SHOUT_MAX),
  },
  {
    name: 'give', stage: 2, kind: 'activity', category: 'talking', available: (run) => run.agents.length > 1,
    params: {
      item: { type: 'string', required: true, description: HELD },
      to: { type: 'string', required: true, description: "An agent's name." },
      count: COUNT_PARAM,
    },
    description: 'They need room in their bag.',
    run: give,
  },
  {
    name: 'whisper', stage: 7, kind: 'activity', category: 'talking', available: (run) => talkAvailable(run),
    params: {
      agent: AGENT_PARAM,
      text: { type: 'string', required: true, description: `Up to ${WHISPER_MAX} characters.` },
    },
    description: `Walks within ${HEARING.whisper} m first. Only they hear the words; others in sight see you whisper.`,
    run: whisper,
  },
  {
    name: 'sing', stage: 7, kind: 'instant', category: 'playing', available: (run) => run.world.abilities.talk,
    params: { text: { type: 'string', required: true, description: `Up to ${SING_MAX} characters.` } },
    description: `Agents within ${HEARING.sing} m hear it.`,
    run: sing,
  },
  {
    name: 'lend', stage: 7, kind: 'activity', category: 'talking', available: (run) => run.agents.length > 1,
    params: {
      agent: AGENT_PARAM,
      item: { type: 'string', required: true, description: 'An id or kind you hold that is yours.' },
    },
    description: 'It goes into their bag but stays yours, so you may have it back. They need room in their bag.',
    run: lend,
  },
];
