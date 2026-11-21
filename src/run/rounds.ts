import { endOfDayBlock } from '../agents/endOfDay';
import { recall, type AgentMemory } from '../agents/memory';
import type { AgentMind, DecisionRecord, MindState } from '../agents/mind';
import type { Notebook } from '../agents/notebook';
import type { Mood } from '../shared/agentTypes';
import { smarterOn, type AgentConfig, type AgentId } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import { dropPhrase } from '../shared/items';
import type { FeedItem } from '../shared/live';
import type { ActionQueue } from '../sim/actionQueue';
import type { Hearing } from '../sim/hearing';
import type { OwnerChannel } from '../sim/owner';
import type { Sightings } from '../sim/sightings';
import { DAWN_HOUR } from '../sim/clock';
import { FALL_CAUSE } from '../sim/movement';
import { BURNED } from '../sim/law/fire';
import { RESCUED_FEED } from '../sim/rescue';
import { ZOMBIE_CAUSE } from '../sim/tools/combat';
import { sleepWords } from '../sim/tools/survival';
import { gestureLine } from '../sim/tools/gestures';
import { unheard } from '../sim/tools/social';
import type { Plans } from '../sim/plans';
import { looksSeen } from '../sim/doing';
import { buildObservation, historyForm, type ObservationInput } from '../sim/observe';
import { planLine } from '../sim/tools/dayPlan';
import { needsOn, needsParts } from '../sim/needs';
import { vitalsLine } from '../sim/vitals';
import { swayLine } from '../sim/powers';
import type { ToolContext, ToolDef } from '../sim/tools/registry';
import type { World } from '../sim/world';

/**
 * An agent whose last decisions were all `wait` this many times in a row gets the idle nudge, unless it is busy with
 * something that ends by itself (a walk or a timed activity, Ruling FW). Sitting or hiding has no end (Task 7.2), so the
 * nudge still comes then (Ruling GG).
 */
export const NUDGE_AFTER = 3;

export const FATAL_PAUSE = {
  credits: 'OpenRouter credits have run out. Add credits, then resume.',
  auth: 'The API key was refused. Check it in Settings, then resume.',
} as const;

/** One agent's live parts during a run. `tools`: its own list (`toolsFor(run, id)`), what its decisions run with (Task 7.6). */
export interface AgentRun {
  cfg: AgentConfig; body: AgentBody; notebook: Notebook; mind: AgentMind; queue: ActionQueue; ctx: ToolContext; tools: ToolDef[];
  /** RESULTS lines (action results, outcomes, warnings) gathered since the agent's last observation. */
  results: string[];
  thought: string; mood: Mood | null; waiting: boolean;
  /** Its memories (Task 8.0h), with Smarter agents' remembering on; null otherwise. */
  memory: AgentMemory | null;
}

/**
 * One agent's turn (Task 2.3): asked at its turn's time `t`, applied later. `before` and `consumed` let a snapshot rewind
 * a turn that isn't applied yet; so do `heard`, `seen` and `voice` (the owner's lines, Task 7.5), each given back to where
 * it was taken from.
 */
export interface RoundEntry {
  agent: AgentRun;
  /** The turn's time on the island clock: its slot on the agent's phase. Its decision and actions are logged at it (Ruling IE). */
  t: number;
  observation: string;
  /** Its observation's short form (historyForm, Task 4.6): what the agent's history keeps of this turn. */
  kept: string;
  before: MindState; consumed: string[]; heard: string[]; seen: string[]; voice: string[];
  rec: DecisionRecord | null;
  /** The numbers of the memories its YOU REMEMBER block showed (Task 8.0h): refreshed when the turn is applied. */
  recalled: number[];
  /** Its end-of-day turn (Task 2.6): asked as it fell asleep at night, its block naming `tools` alone. */
  endOfDay: boolean;
  /**
   * The tools the turn lets its answer use: the agent's own, or at the end of the day the few it may use then
   * (endOfDayTools), which its block names and the run holds it to (the answer's form stays the agent's own, Ruling MK).
   * Each call runs with all its own tools, so plan_day still knows every activity it has.
   */
  tools: ToolDef[];
}

/** Gets what one settled answer cost, whose it was, and whether its cost is unknown (final review C1). */
export type OnCost = (usd: number, agentId: AgentId, unknown: boolean) => void;

/**
 * One agent's turn at `t`: builds its observation (which takes its waiting results and lines) and asks its mind to
 * decide. `onCost` gets the record's cost as soon as it settles (Ruling AA). The owner's lines not yet delivered
 * (Task 7.5) come first under EVENTS: they were kept through sleep and death, so they are the oldest. A sway on the
 * agent's mood at `t` (Task 7.6) is the first line after YOU, before its vitals.
 *
 * With `endOfDay` (Task 2.6), the tools it may use as it falls asleep at night: its results end with where it lay down
 * (Ruling MF; read from where it lies, never taken, so a turn asked again shows it once), it has no "Busy: sleeping" line
 * (Ruling ML: that line names `wait` and says a lasting action stops the sleep, neither true now), and the END OF THE DAY
 * block, naming those tools, follows the usual observation, and its short form too (Task 4.6).
 */
export function startTurn(
  agent: AgentRun, t: number, world: World, hearing: Hearing, sightings: Sightings, onCost: OnCost, plans?: Plans, owner?: OwnerChannel,
  endOfDay?: readonly ToolDef[],
): RoundEntry {
  const consumed = agent.results;
  agent.results = [];
  const heard = hearing.take(agent.cfg.id);
  const voice = endOfDay ? [] : owner?.take(agent.cfg.id) ?? [];   // Ruling GU: lines wait for the morning
  const seen = [...sightings.take(agent.cfg.id), ...(plans?.take(agent.cfg.id) ?? [])];
  const lay = endOfDay ? sleepWords(agent.ctx) : null;
  const results = lay ? [...consumed, `sleep: ${lay}`] : consumed;
  const sky = owner?.readToday(agent.cfg.id, dayStartOf(world, t), t) ?? [];   // read in earlier applied turns this waking day (Task 4.5)
  const made = observationAndRecall(agent, world, t, { results, heard, voice, seen, sky }, plans, endOfDay !== undefined);
  const block = endOfDay ? `\n${endOfDayBlock(endOfDay.map((x) => x.name))}` : '';
  const entry: RoundEntry = {
    agent, t, observation: made.observation + block, kept: made.kept + block, before: agent.mind.serialize(), consumed, heard, seen, voice,
    rec: null, recalled: made.recalled,
    endOfDay: endOfDay !== undefined, tools: endOfDay ? [...endOfDay] : agent.tools,
  };
  ask(entry, onCost);
  return entry;
}

/** The dawn (06:00) that began the waking day `t` falls in, in island seconds (Ruling NA: "today" runs from dawn to the next dawn). */
export const dayStartOf = (world: World, t: number): number =>
  world.clock.tAt(world.clock.dawnDay(t), DAWN_HOUR, 0);

/**
 * The lines an observation shows that a turn takes from where they wait: the agent's results, what it heard, the
 * owner's lines (Task 7.5) and what it saw or was told (its plans' lines after them).
 */
export interface ObservationParts {
  results: string[]; heard: string[]; voice: string[]; seen: string[];
  /** The owner's lines read earlier today (Task 4.5), shown as MESSAGES FROM THE SKY; none when missing. */
  sky?: { t: number; line: string }[];
}

/**
 * One agent's observation at `t`. A turn builds it from the lines it takes (startTurn); the interview (Task 8.0f) from
 * copies of them, so the run's state is left as it was. The owner's lines come first under EVENTS, and a sway on its
 * mood is the first line after YOU.
 */
export function observationOf(agent: AgentRun, world: World, t: number, parts: ObservationParts, plans?: Plans): string {
  return observationAndRecall(agent, world, t, parts, plans).observation;
}

/**
 * The observation, its short form that the agent's history keeps (historyForm, Task 4.6), and the memories it reminds the
 * agent of (Task 8.0h). With Smarter agents' remembering on, its YOU REMEMBER block holds the RECALL_COUNT memories that
 * score best against the observation without it (nor PEOPLE), oldest first, each with its island time; nothing is
 * refreshed here (the turn does it once applied), so asking twice gives the same. With day plans on, the block of its plan
 * that is on now shows under TO-DO. `endOfDay`: its end-of-day turn's (Task 2.6), without the "Busy:" line (Ruling ML).
 */
export function observationAndRecall(
  agent: AgentRun, world: World, t: number, parts: ObservationParts, plans?: Plans, endOfDay = false,
): { observation: string; kept: string; recalled: number[] } {
  const input = observationInput(agent, world, t, parts, plans, endOfDay);
  const kept = historyForm(input);
  const memory = smarterOn(world.cfg, 'remember') ? agent.memory : null;
  if (!memory || memory.records.length === 0) return { observation: buildObservation(input), kept, recalled: [] };
  // Recall is scored against the observation without PEOPLE (Task 4.3), which names every agent each turn, nor UPCOMING
  // (Task 4.8), nor Company and Fun's parts of VITALS (Task 4.10), which stand there every turn too, nor Task PV's paths,
  // height and doors' sides (the observation as before those rules) (Ruling LI: recall unchanged).
  const query = buildObservation({ ...input, people: undefined, upcoming: undefined, extraYou: extraYou(agent, world, t, false), rulesVersion: undefined });
  const picks = recall(memory.records, query, t, world.clock.dayLengthSec / 24).sort((a, b) => a.n - b.n);
  return {
    observation: buildObservation({ ...input, remembered: picks.map((r) => `${world.clock.label(r.t)}: ${r.text}`) }),
    kept, recalled: picks.map((r) => r.n),
  };
}

/**
 * The lines right after YOU: a sway on the agent's mood (Task 7.6), then its VITALS line, which ends with Company and Fun
 * (Task 4.10) when `needs` is set; with every vital off, the line holds only those.
 */
function extraYou(agent: AgentRun, world: World, t: number, needs = true): string[] {
  const sway = agent.ctx.sys.powers?.swayOf(agent.cfg.id, t);
  const vitals = vitalsLine(agent.body.vitals, world.cfg.vitals, needs ? needsParts(agent.body, needsOn(agent.ctx.run)) : []);
  return [...(sway ? [swayLine(sway.feeling)] : []), ...(vitals ? [vitals] : [])];
}

function observationInput(agent: AgentRun, world: World, t: number, parts: ObservationParts, plans?: Plans, endOfDay = false): ObservationInput {
  const busy = endOfDay ? null : agent.queue.busy(agent.ctx);
  const run = agent.ctx.run;
  const block = agent.ctx.sys.dayPlans?.now(agent.cfg.id, t) ?? null;
  return {
    world, agent: agent.body, results: parts.results, heard: parts.heard, events: [...parts.voice, ...parts.seen], sky: parts.sky,
    nudge: agent.mind.idleStreak >= NUDGE_AFTER && !world.clock.isNight() && (busy === null || busy.left === null), notebookLength: agent.notebook.text.length,
    board: agent.ctx.sys.board, todos: plans?.todos(agent.cfg.id), zombies: agent.ctx.sys.zombies?.list(), homes: agent.ctx.sys.homes, fire: agent.ctx.sys.fire,
    extraYou: extraYou(agent, world, t),
    busy, tag: agent.ctx.sys.tag,
    groups: agent.ctx.sys.groups, music: agent.ctx.sys.music,
    sexes: Object.fromEntries(run.agents.map((a) => [a.id, a.sex])), love: agent.ctx.sys.relationships, activityOf: agent.ctx.sys.activityOf,
    looks: looksSeen(run),                                    // empty with "Agents notice looks" off (Task 8.0d)
    ...(block ? { planNow: planLine(block) } : {}),
    people: agent.ctx.sys.people,                             // PEOPLE (Task 4.3)
    upcoming: plans?.upcomingLines(world, agent.cfg.id, (id) => world.agents.get(id)?.name ?? id),   // UPCOMING (Task 4.8)
    rulesVersion: run.rulesVersion,                           // paths, height and doors' sides from rules 4 (Task PV)
  };
}

/**
 * Asks (or asks again) for the entry's decision, its observation sent whole and its short form kept (Task 4.6); `onCost`
 * gets what it cost once it settles, even if the turn is never applied. A mind that throws counts as a skipped turn. An
 * end-of-day turn is answered in the agent's own form too (Ruling MK: another form would throw away the prompt cache); its
 * block and the run hold it to its tools, and it may write more (END_OF_DAY_OUTPUT_TOKENS: a notebook, a plan and a note).
 */
export function ask(entry: RoundEntry, onCost: OnCost): void {
  entry.rec = null;
  entry.agent.mind.decide(entry.observation, entry.kept, entry.endOfDay).then(
    (rec) => { entry.rec = rec; onCost(rec.costUsd, entry.agent.cfg.id, rec.costUnknown); },
    (error: unknown) => { entry.rec = skippedRecord(error); },
  );
}

function skippedRecord(error: unknown): DecisionRecord {
  return {
    ok: false, decision: null, raw: '', error: error instanceof Error ? error.message : String(error),
    usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 },
    costUsd: 0, costUnknown: false, latencyMs: 0, attempts: 0, skipped: true, fatal: null, warnings: [], format: null, repairs: 0,
  };
}

/** The first credits or auth failure among the entries, as a pause reason and message. */
export function fatalOfEntries(entries: readonly RoundEntry[]): { reason: keyof typeof FATAL_PAUSE; message: string } | null {
  for (const e of entries) {
    const kind = e.rec?.fatal?.kind;
    if (kind === 'credits' || kind === 'auth') return { reason: kind, message: FATAL_PAUSE[kind] };
  }
  return null;
}

/** The list rotated left by `index` places (an index below 0 leaves it as it is). */
export function rotated<T>(list: T[], index: number): T[] {
  const k = list.length && index > 0 ? index % list.length : 0;
  return [...list.slice(k), ...list.slice(0, k)];
}

/** A tool's reply as one feed line: its first line, with "…" when it goes on (a look-around lists all it sees). */
function firstLine(s: string): string {
  const i = s.indexOf('\n');
  return i < 0 ? s : `${s.slice(0, i)} …`;
}

/** "Red", "Red and Blue", "Red, Blue and Green". */
function joinNames(names: string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

const DIED_OF: Record<string, string> = { thirst: 'thirst', hunger: 'hunger', energy: 'exhaustion', sickness: 'sickness' };

/** A death as its feed line reads on from the agent's name: "died of thirst.", "was killed by a zombie.". */
function deathLine(cause: string): string {
  if (DIED_OF[cause]) return `died of ${DIED_OF[cause]}.`;
  if (cause === FALL_CAUSE) return 'died after a fall.';
  if (cause === ZOMBIE_CAUSE) return `was ${cause}.`;
  if (cause === BURNED) return 'burned to death.';
  return `died (${cause}).`;
}

/**
 * Tools whose success is its own feed line (the words, the gesture, the notice, the notebook entry, the prayer; holding
 * hands and a kiss, Task 7.7), so the action line would repeat it.
 */
const OWN_LINE = new Set(['say', 'shout', 'whisper', 'sing', 'radio', 'gesture', 'post_notice', 'react', 'write_notebook', 'pray', 'hold_hands', 'kiss']);
/** The owner's feed line when the night was skipped (Task 2.7). */
export const NIGHT_PASSED_FEED = 'Everyone slept, so the night passed quickly.';
/** A smash aimed at a notice: when it works, the notice line (one's own) or the crime line (another's) says it. */
const NOTICE_TARGET = /^\s*notice\s*#\s*\d+\s*$/i;

/**
 * The feed line for a logged event, or null for events the feed doesn't show. Making or inviting to an
 * event, and to-dos, are already in the agent's action line, so they get no line of their own; the other
 * way round, a say, shout, whisper, song, gesture, notice or notebook entry that worked shows only its own line (speech
 * nobody heard keeps the action line, which says so).
 */
export function feedOf(e: RunEvent, nameOf: (id: AgentId) => string = (id) => id): FeedItem | null {
  switch (e.type) {
    case 'action':
      if (e.ok && OWN_LINE.has(e.tool) && !unheard(e.message)) return null;
      if (e.ok && e.tool === 'smash' && NOTICE_TARGET.test(String(e.args.target ?? ''))) return null;
      // An action a decision made names that decision's time, so Inspect opens it (Ruling IE).
      return { t: e.t, agentId: e.agentId, kind: 'action', text: `${e.tool}: ${firstLine(e.message)}`, ...(e.decisionT !== undefined ? { decisionT: e.decisionT } : {}) };
    case 'outcome': return { t: e.t, agentId: e.agentId, kind: 'outcome', text: e.text };
    case 'speech': {
      const item: FeedItem = { t: e.t, agentId: e.agentId, kind: 'speech', volume: e.volume, text: e.text };
      // A whisper names whom it was for; one logged before Task 7.9 was heard by that one alone.
      const to = e.volume === 'whisper' ? e.to ?? e.heardBy[0] : undefined;
      return to ? { ...item, to } : item;
    }
    case 'notebook': return { t: e.t, agentId: e.agentId, kind: 'notebook', text: e.text };
    case 'gesture': {
      const target = e.target ? nameOf(e.target) : null;
      return { t: e.t, agentId: e.agentId, kind: 'gesture', text: gestureLine(e.kind, '', target, false).trim(), gesture: { kind: e.kind, target: e.target } };
    }
    case 'notice': {
      if (e.action === 'remove' && e.author !== undefined && e.author !== e.agentId) return null;   // its crime line says it
      const text = e.action === 'post' ? `posted a notice: “${e.text}”`
        : e.action === 'react' ? `reacted to ${e.noticeId}: “${e.text}”` : `took down ${e.noticeId}.`;
      return { t: e.t, agentId: e.agentId, kind: 'notice', text };
    }
    case 'calendar': {
      const event = `The '${e.title}' event at the ${e.place}`;
      if (e.action === 'start') return { t: e.t, agentId: null, kind: 'event', text: `${event} starts now.` };
      if (e.action === 'attended') {
        const who = e.invitees.map(nameOf);
        return { t: e.t, agentId: null, kind: 'event', text: `${event} is over. ${who.length ? `${joinNames(who)} ${who.length === 1 ? 'was' : 'were'} there.` : 'Nobody came.'}` };
      }
      return null;
    }
    case 'crime': {
      const victim = e.victim ? nameOf(e.victim) : null;
      const what = e.kind === 'theft' && victim ? `theft of ${e.target} from ${victim}`
        : e.kind === 'vandalism' && victim ? `vandalism against ${victim} (${e.target})`
        : victim ? `${e.kind} against ${victim}` : `${e.kind} (${e.target})`;
      // Legal harm (spec §12.6) is never "a crime"; an event without the flag (an older log) is one (Ruling DA).
      if (e.illegal === false) return { t: e.t, agentId: e.offender, kind: 'harm', text: `committed ${what}, which is allowed here.` };
      return { t: e.t, agentId: e.offender, kind: 'crime', text: `committed a crime: ${what}.` };
    }
    case 'fire': {
      if (e.action !== 'ended') return null;                       // putting one out is its action line
      const blocks = `${e.burned} ${e.burned === 1 ? 'block' : 'blocks'} burned`;
      return { t: e.t, agentId: null, kind: 'event', text: e.by ? `The fire ${nameOf(e.by)} set has gone out: ${blocks}.` : `A fire has gone out: ${blocks}.` };
    }
    case 'record': return { t: e.t, agentId: e.agentId, kind: 'event', text: `New personal best: ${e.what} ${e.value} ${e.unit}.` };
    // A vote's result has no action line of its own (Task 7.4); calling and casting one are their action lines.
    case 'vote': {
      if (e.action !== 'close') return null;
      const result = e.options.map((o) => `${o} ${e.counts?.[o] ?? 0}`).join(', ');
      return { t: e.t, agentId: null, kind: 'event', text: `The vote "${e.question}" closed: ${result}.` };
    }
    case 'world_event': return { t: e.t, agentId: null, kind: 'event', text: e.text };
    case 'night_skip': return { t: e.t, agentId: null, kind: 'event', text: NIGHT_PASSED_FEED };
    // Task 7.5: the owner's own words, and a prayer's words, which only the owner reads.
    case 'owner_message': return { t: e.t, agentId: null, kind: 'owner', text: `You to ${e.to === 'all' ? 'everyone' : nameOf(e.to)}: "${e.text}"` };
    case 'prayer': return { t: e.t, agentId: e.agentId, kind: 'prayer', text: `prayed: "${e.text}"` };
    // Task 7.7: holding hands and a kiss are gestures both bodies show; a question, an answer or a break-up is its action line.
    case 'relationship': {
      if (e.action !== 'hold_hands' && e.action !== 'kiss') return null;
      const text = e.action === 'kiss' ? `kissed ${nameOf(e.to)}.` : `holds hands with ${nameOf(e.to)}.`;
      return { t: e.t, agentId: e.from, kind: 'gesture', text, gesture: { kind: e.action, target: e.to } };
    }
    case 'drop': {
      const what = dropPhrase(e.kind);                    // "A walkie-talkie pair" for the pair (Task 3.10)
      return { t: e.t, agentId: null, kind: 'event', text: `${what[0].toUpperCase()}${what.slice(1)} fell from the sky.` };
    }
    // An agent's hit on another is its crime line, and its hit on a zombie its action line; a zombie's hit has no other line.
    case 'attack': return e.by === 'zombie' ? { t: e.t, agentId: e.target as AgentId, kind: 'life', text: 'was hit by a zombie.' } : null;
    case 'death': return { t: e.t, agentId: e.agentId, kind: 'life', text: deathLine(e.cause) };
    case 'respawn': return { t: e.t, agentId: e.agentId, kind: 'life', text: 'is back on the island.' };
    case 'rescue': return { t: e.t, agentId: e.agentId, kind: 'life', text: RESCUED_FEED };
    // Whatever ended the term (served, released, a reset), the owner sees it; going in is the officer's arrest line.
    case 'jail': return e.action === 'out' ? { t: e.t, agentId: e.agentId, kind: 'life', text: 'was let out of jail.' } : null;
    default: return null;
  }
}
