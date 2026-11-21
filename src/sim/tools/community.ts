import { stripControlChars, type RunConfig } from '../../shared/config';
import { OBJECT_DESCRIPTIONS } from '../../shared/entities';
import { dist2 } from '../../shared/geometry';
import { ITEM_DEFS, matchesKind } from '../../shared/items';
import { GROUPS, type Group } from '../groups';
import { quoted } from '../hearing';
import { NAMED, nameKey, nameRefusal, tidyName } from '../namedPlaces';
import { agentCalled } from '../sight';
import { VOTE, type Vote } from '../votes';
import type { World } from '../world';
import { nearestBoard } from './board';
import { walkUpTo } from './hands';
import { AGENT_PARAM } from './params';
import { type ToolContext, type ToolDef, type ToolResult } from './registry';

// Task 7.4, batch C (spec §12.3): name_place, the votes (call_vote, cast_vote), the groups (form_group, join_group,
// leave_group) and forgive. Votes, groups and forgive name nobody in person (Ruling GI): forgive finds an agent with
// agentCalled, hiding or not.

type Outcome = { ok: boolean; message: string };
const DIDNT: Outcome = { ok: false, message: "That didn't work." };
const TAKEN: Outcome = { ok: false, message: 'That name is taken.' };
const BAD_OPTIONS: Outcome = { ok: false, message: `Give ${VOTE.minOptions} to ${VOTE.maxOptions} options, separated by commas.` };
const NO_BOARD: Outcome = { ok: false, message: 'There is no notice board on this island.' };
/** How near the notice board an agent must be to call or cast a vote; farther off it walks there first. */
const VOTE_REACH = 3;

const always = () => true;
const twoOrMore = (run: RunConfig): boolean => run.agents.length > 1;
/** Like the board's own tools: not on the Classic island (no board), and only with someone to vote with. */
const boardRun = (run: RunConfig): boolean => run.world.island !== 'classic' && run.agents.length > 1;

/** Untrusted words (a vote's question or option) as they may be quoted: one line, no control characters, no double quotes. */
const clean = (raw: string): string => stripControlChars(quoted(raw));

/** "Blue", "Blue and Green", "Blue, Green and Yellow". */
const listOf = (xs: string[]): string => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

// ---------- name_place ----------

/**
 * A name the island already uses for something an agent may name in a tool: a place or its alias, an agent, a kind of
 * item or object. A spot named like one would shadow it ("stone" would no longer find a stone).
 */
function nameTaken(w: World, name: string): boolean {
  const key = nameKey(name);
  if (w.places.some((p) => [p.name, ...p.aliases].some((n) => nameKey(n) === key))) return true;
  if ([...w.agents.values()].some((a) => nameKey(a.name) === key)) return true;
  if ((Object.keys(ITEM_DEFS) as (keyof typeof ITEM_DEFS)[]).some((k) => matchesKind(k, key) || nameKey(ITEM_DEFS[k].name) === key)) return true;
  if (Object.keys(OBJECT_DESCRIPTIONS).some((kind) => nameKey(kind) === key)) return true;
  return [...w.objects.values()].some((o) => nameKey(o.kind) === key || nameKey(o.name) === key);
}

function namePlace(ctx: ToolContext, raw: string): ToolResult {
  const { world: w, agent } = ctx;
  const places = ctx.sys.namedPlaces;
  if (!places) return DIDNT;
  const name = tidyName(raw);
  const no = nameRefusal(name, NAMED.maxChars, 'The spot needs a name.');
  if (no) return { ok: false, message: no };
  if (nameTaken(w, name)) return TAKEN;
  if (places.list().length >= NAMED.max) return { ok: false, message: `The island already has ${NAMED.max} named spots.` };
  const center = { x: Math.round(agent.pos.x * 100) / 100, y: Math.round(agent.pos.y * 100) / 100 };
  places.add(w, { name, aliases: [], center, radius: NAMED.radius, description: `Named by ${agent.name}.` });
  ctx.emit({ type: 'place_named', agentId: agent.id, name, x: center.x, y: center.y });
  ctx.sys.sightings?.post(w, agent, () => `${agent.name} named this spot "${name}".`);
  return { ok: true, message: `You named this spot "${name}".` };
}

// ---------- votes ----------

/** The options as given ("Yes, No"), each safe to quote; null unless there are 2 to 4, none empty, too long or the same as another. */
function optionsOf(raw: string): string[] | null {
  const parts = raw.split(',').map(clean);
  if (parts.length < VOTE.minOptions || parts.length > VOTE.maxOptions) return null;
  if (parts.some((p) => !p || p.length > VOTE.optionChars)) return null;
  return new Set(parts.map((p) => p.toLowerCase())).size === parts.length ? parts : null;
}

/** Does `act` at the notice board: at once within VOTE_REACH of it, else after a walk there (checked again on arrival). */
function atBoard(ctx: ToolContext, act: () => Outcome): ToolResult {
  const near = nearestBoard(ctx);
  if (!near) return NO_BOARD;
  if (near.d <= VOTE_REACH) return act();
  return walkUpTo(ctx, near.board.pos, 'the notice board', VOTE_REACH, act, "You can't find a way to the notice board from here.");
}

function startVote(ctx: ToolContext, question: string, options: string[]): Outcome {
  const { world: w, agent } = ctx;
  const votes = ctx.sys.votes!;
  const closesAt = w.clock.minuteAtOrAfter(w.t + (VOTE.lastsIslandHours * w.clock.dayLengthSec) / 24);   // on the island minute
  const v = votes.call(agent.id, question, options, w.t, closesAt);
  const until = w.clock.nextMinuteLabel(closesAt);
  ctx.sys.board?.post(agent.id, `Vote ${v.id} by ${agent.name}: "${question}" Options: ${options.join(', ')}. Open until ${until}.`, w.t, true);
  ctx.emit({ type: 'vote', action: 'call', voteId: v.id, agentId: agent.id, question, options: [...options] });
  return { ok: true, message: `You started ${v.id}. It closes at ${until}.` };
}

function callVote(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  if (!ctx.sys.votes || !ctx.sys.board) return DIDNT;
  const question = clean(String(args.question ?? ''));
  if (!question) return { ok: false, message: 'The vote needs a question.' };
  if (question.length > VOTE.questionChars) return { ok: false, message: `That question is too long: at most ${VOTE.questionChars} characters.` };
  const options = optionsOf(String(args.options ?? ''));
  if (!options) return BAD_OPTIONS;
  return atBoard(ctx, () => startVote(ctx, question, options));
}

/** The vote and the option it names (any case), or why this agent can't vote in it. */
function ballot(ctx: ToolContext, id: string, raw: string): Outcome | { vote: Vote; option: string } {
  const v = ctx.sys.votes?.find(id);
  if (!v) return { ok: false, message: `There's no vote called ${id}.` };
  if (v.closed) return { ok: false, message: `${v.id} is closed.` };
  if (v.ballots[ctx.agent.id] !== undefined) return { ok: false, message: `You already voted in ${v.id}.` };
  const option = v.options.find((o) => o.toLowerCase() === clean(raw).toLowerCase());
  return option ? { vote: v, option } : { ok: false, message: `Pick one of: ${v.options.join(', ')}.` };
}

function castVote(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  if (!ctx.sys.votes) return DIDNT;
  const id = `vote#${clean(String(args.vote ?? '')).replace(/^(vote)?\s*#?\s*/i, '')}`;   // vote#2, vote 2, #2 or 2
  const raw = String(args.option ?? '');
  const first = ballot(ctx, id, raw);
  if ('ok' in first) return first;
  return atBoard(ctx, () => {
    const now = ballot(ctx, id, raw);
    if ('ok' in now) return now;
    const { vote: v, option } = now;
    ctx.sys.votes!.cast(v, ctx.agent.id, option);
    ctx.emit({ type: 'vote', action: 'cast', voteId: v.id, agentId: ctx.agent.id, question: v.question, options: [...v.options], option });
    return { ok: true, message: `You voted "${option}" in ${v.id}.` };
  });
}

// ---------- groups ----------

const alreadyIn = (g: Group): Outcome => ({ ok: false, message: `You're already in ${g.name}. Leave it first.` });

/** Tells each living member of the group other than the agent a line (EVENTS on its next observation). */
function tellMembers(ctx: ToolContext, g: Group, line: string): void {
  for (const id of g.members) if (id !== ctx.agent.id && ctx.world.agents.get(id)?.alive) ctx.sys.sightings?.tell(id, line);
}

function formGroup(ctx: ToolContext, raw: string): ToolResult {
  const { world: w, agent } = ctx;
  const groups = ctx.sys.groups;
  if (!groups) return DIDNT;
  const name = tidyName(raw);
  const no = nameRefusal(name, GROUPS.nameChars, 'The group needs a name.');
  if (no) return { ok: false, message: no };
  if (groups.named(name)) return TAKEN;
  if (groups.list().length >= GROUPS.max) return { ok: false, message: `There are already ${GROUPS.max} groups.` };
  const mine = groups.of(agent.id);
  if (mine) return alreadyIn(mine);
  groups.form(name, agent.id, w.t);
  ctx.emit({ type: 'group', action: 'form', agentId: agent.id, name });
  ctx.sys.sightings?.post(w, agent, () => `${agent.name} started a group called "${name}".`);
  return { ok: true, message: `You started a group called "${name}".` };
}

function joinGroup(ctx: ToolContext, raw: string): ToolResult {
  const { world: w, agent } = ctx;
  const groups = ctx.sys.groups;
  if (!groups) return DIDNT;
  const g = groups.named(tidyName(raw));
  if (!g) return { ok: false, message: `There's no group called ${quoted(tidyName(raw))}.` };
  const mine = groups.of(agent.id);
  if (mine) return alreadyIn(mine);
  const welcome = g.members.some((id) => { const m = w.agents.get(id); return !!m?.alive && dist2(m.pos, agent.pos) <= GROUPS.joinRange; });
  if (!welcome) return { ok: false, message: `Nobody from ${g.name} is close enough to welcome you.` };
  groups.join(g.name, agent.id);
  tellMembers(ctx, g, `${agent.name} joined ${g.name}.`);
  ctx.emit({ type: 'group', action: 'join', agentId: agent.id, name: g.name });
  return { ok: true, message: `You joined ${g.name}.` };
}

function leaveGroup(ctx: ToolContext): ToolResult {
  const { agent } = ctx;
  const left = ctx.sys.groups?.leave(agent.id);
  if (!left) return { ok: false, message: "You aren't in a group." };
  const { group: g, ended } = left;
  tellMembers(ctx, g, `${agent.name} left ${g.name}.`);
  ctx.emit({ type: 'group', action: 'leave', agentId: agent.id, name: g.name });
  if (ended) ctx.emit({ type: 'group', action: 'end', agentId: agent.id, name: g.name });
  return { ok: true, message: `You left ${g.name}.` };
}

/** The YOU line's group words for a member: " Group: Fishers (with Blue and Green)." or " Group: Fishers." alone; '' for none. */
export function groupLine(w: World, g: Group | undefined, self: string): string {
  if (!g) return '';
  const others = g.members.filter((id) => id !== self).map((id) => w.agents.get(id)?.name ?? id);
  return ` Group: ${g.name}${others.length ? ` (with ${listOf(others)})` : ''}.`;
}

// ---------- forgive ----------

function forgive(ctx: ToolContext, raw: string): ToolResult {
  const { world: w, agent } = ctx;
  const crimes = ctx.sys.crimes;
  if (!crimes) return DIDNT;
  const who = agentCalled(w, raw);                                       // named in the abstract (Ruling GI): hiding or not
  if (!who) return { ok: false, message: `There's nobody called ${quoted(raw.trim())} here.` };
  if (who.id === agent.id) return { ok: false, message: 'You can only forgive someone else.' };
  const done = crimes.forgive(agent.id, who.id);
  if (!done.length) return { ok: false, message: `${who.name} has done nothing to you that needs forgiving.` };
  ctx.emit({ type: 'forgive', by: agent.id, offender: who.id, crimeIds: done.map((c) => c.id) });
  ctx.sys.sightings?.tell(who.id, `${agent.name} forgave you.`);
  return { ok: true, message: `You forgave ${who.name} (${done.length} ${done.length === 1 ? 'crime' : 'crimes'}).` };
}

const NAME_RULE = `At most ${NAMED.maxChars} characters: letters, numbers, spaces, - and '`;

export const COMMUNITY_TOOLS: ToolDef[] = [
  {
    name: 'name_place', stage: 7, kind: 'instant', category: 'writing', available: always,
    params: { name: { type: 'string', required: true, description: `${NAME_RULE}.` } },
    description: `Name the spot where you stand; everyone can then find it on the map and walk to it by that name. At most ${NAMED.max} named spots.`,
    run: (ctx, args) => namePlace(ctx, String(args.name ?? '')),
  },
  {
    name: 'call_vote', stage: 7, kind: 'activity', category: 'talking', available: boardRun,
    params: {
      question: { type: 'string', required: true, description: `At most ${VOTE.questionChars} characters.` },
      options: { type: 'string', required: true, description: `${VOTE.minOptions} to ${VOTE.maxOptions} comma-separated choices of at most ${VOTE.optionChars} characters, like "Yes, No".` },
    },
    description: `On the notice board, open for ${VOTE.lastsIslandHours} island hour; then its totals are pinned there `
      + `and everyone is told. Walks within ${VOTE_REACH} m of the board first.`,
    run: callVote,
  },
  {
    name: 'cast_vote', stage: 7, kind: 'activity', category: 'talking', available: boardRun,
    params: {
      vote: { type: 'string', required: true, description: 'Like vote#2.' },
      option: { type: 'string', required: true, description: 'One of its options.' },
    },
    description: `Vote once in an open vote; votes are secret, everyone sees only the totals. Walks within ${VOTE_REACH} m of the notice board first.`,
    run: castVote,
  },
  {
    name: 'form_group', stage: 7, kind: 'instant', category: 'talking', available: twoOrMore,
    params: { name: { type: 'string', required: true, description: `${NAME_RULE}.` } },
    description: `You can be in one group at a time, and there can be at most ${GROUPS.max} groups. Everyone sees who belongs to which.`,
    run: (ctx, args) => formGroup(ctx, String(args.name ?? '')),
  },
  {
    name: 'join_group', stage: 7, kind: 'instant', category: 'talking', available: twoOrMore,
    params: { name: { type: 'string', required: true, description: "The group's name." } },
    description: `One of its members must be within ${GROUPS.joinRange} m to welcome you. You can be in one group at a time.`,
    run: (ctx, args) => joinGroup(ctx, String(args.name ?? '')),
  },
  {
    name: 'leave_group', stage: 7, kind: 'instant', category: 'talking', available: twoOrMore, params: {},
    description: 'When its last member leaves, the group ends.',
    run: leaveGroup,
  },
  {
    name: 'forgive', stage: 7, kind: 'instant', category: 'talking', available: twoOrMore,
    params: { agent: AGENT_PARAM },
    description: 'For everything they did to you not yet punished; they are told.',
    run: (ctx, args) => forgive(ctx, String(args.agent ?? '')),
  },
];
