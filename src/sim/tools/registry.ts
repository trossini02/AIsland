import type { Notebook } from '../../agents/notebook';
import type { ToolCall } from '../../shared/agentTypes';
import type { AgentConfig, AgentId, RunConfig } from '../../shared/config';
import type { AgentBody } from '../../shared/entities';
import { toolOn } from '../../shared/toolCatalogue';
import { cleanText } from '../../shared/text';
import type { ActivityCategory, RunEventBody } from '../../shared/events';
import type { Activity } from '../movement';
import type { NavGrid } from '../nav';
import type { FlightTracker } from '../flights';
import type { FlowerRegrowth } from '../flowers';
import type { Cooldowns } from '../cooldowns';
import type { Hearing } from '../hearing';
import type { Deals } from '../deals';
import type { Groups } from '../groups';
import type { Music } from '../music';
import type { NamedPlaces } from '../namedPlaces';
import type { Votes } from '../votes';
import type { CrimeBook } from '../law/crimes';
import type { Fire } from '../law/fire';
import type { Homes } from '../law/homes';
import type { Police } from '../law/police';
import type { NoticeBoard } from '../noticeBoard';
import type { OwnerChannel } from '../owner';
import type { People } from '../people';
import type { Plans } from '../plans';
import type { DayPlans } from './dayPlan';
import type { Powers } from '../powers';
import type { Relationships } from '../relationships';
import type { StuckWatch } from '../rescue';
import type { Sightings } from '../sightings';
import type { Tag } from '../tag';
import type { ZombieDirector } from '../zombies';
import type { Rng } from '../rng';
import type { World } from '../world';

export type { RunEventBody };

/**
 * A tool's parameter. An `array` (Task 8.0h's plan_day) is a list of objects with the fields in `items`, at most `maxItems`
 * of them; each field is checked by the tool itself.
 */
export interface ParamSpec {
  type: 'string' | 'number' | 'boolean' | 'array'; description: string; required?: boolean; enum?: string[]; min?: number; max?: number;
  items?: Record<string, ParamSpec>; maxItems?: number;
}

/** Systems that only some runs have; later stages add theirs here. */
export interface ToolSystems {
  hearing?: Hearing; sightings?: Sightings; board?: NoticeBoard; plans?: Plans;
  /** The island's record of crimes (Task 3.4): every theft and hit on another agent goes through it. */
  crimes?: CrimeBook;
  /** The Big island's homes (Task 4.3): who owns which, invitations, and whose a chest is. */
  homes?: Homes;
  /**
   * The run's kill path for an agent another one killed (a deadly hit): it dies at once, its queue cleared. Without it
   * the death waits for the next vitals step, which still names the same cause (`Vitals.hurtBy`).
   */
  kill?: (a: AgentBody, cause: string) => void;
  /** The night's zombies (Task 3.5): an attack may name one. */
  zombies?: ZombieDirector;
  /**
   * Chips the rock at a spot with a pickaxe: the run wires `mineAt` (Task 6.1) here, so `use pickaxe` is `mine(at)` itself
   * (Ruling AR). Without it, or with building off, a pickaxe on Rock or Stone says chipping needs building abilities.
   */
  mine?: (ctx: ToolContext, at: { x: number; y: number }) => ToolResult;
  /**
   * What today's events do (Task 3.6 supplies it): the fishing chance and thirst are multiplied, and while it rains
   * (a storm) nothing catches fire and no torch can be lit (Task 4.5).
   */
  mods?: { fishMult?: number; thirstMult?: number; raining?: boolean };
  /** The island's fires (Task 4.5): what burns, set_fire and put_out_fire. */
  fire?: Fire;
  /**
   * True while the agent is in jail (the police, Task 4.6). What could break a way out of the cell refuses a jailed
   * agent: set_fire, smash, a pickaxe's chipping, and Stage 6's chop, mine and dig.
   */
  jailed?: (id: AgentId) => boolean;
  /** The police of a police run with more than one agent (Task 4.6): reports, arrests and jail, and the walks a prisoner may take. */
  police?: Police;
  /**
   * Stops what another agent is doing at once (an arrest moves it into the jail cell): its current action ends
   * unfinished with `why`, and the rest of its decision is dropped. The run clears that agent's action queue.
   */
  interrupt?: (id: AgentId, why: string) => void;
  /** The open trade offers between agents (Task 5.2a), in a run with Money on and more than one agent. */
  deals?: Deals;
  /** The game of tag (Task 7.2): who is "it". */
  tag?: Tag;
  /** What may be done only so often (Task 7.3): tending each other agent, and forage finds. */
  cooldowns?: Cooldowns;
  /** The island's votes (Task 7.4): called and cast at the notice board, closed by the run. */
  votes?: Votes;
  /** The island's groups (Task 7.4). */
  groups?: Groups;
  /** The spots agents named (Task 7.4), also among the island's places. */
  namedPlaces?: NamedPlaces;
  /** Who is playing music now (Task 7.4). */
  music?: Music;
  /** The owner's channel (Task 7.5): the prayers, and the owner's lines not yet delivered. */
  owner?: OwnerChannel;
  /** The superpowers' rests and the sways on agents' moods (Task 7.6). */
  powers?: Powers;
  /** The thought of the agent's latest decision, as the run keeps it ('' before its first and after a reset): what read_mind hears (Task 7.6). */
  thoughtOf?: (id: AgentId) => string;
  /** What an agent is in the middle of, from its action queue (ActionQueue.activity), as others see it (Ruling HY). */
  activityOf?: (id: AgentId) => string | null;
  /** The couples and the questions between agents (Task 7.7). */
  relationships?: Relationships;
  /** Each agent's day plan (Task 8.0h): only in a run with Smarter agents' day plans. */
  dayPlans?: DayPlans;
  /** Told of each cell the build tool places (Task 8.0i, Ruling JU): the tower goal measures this life's own cells. */
  built?: (cell: number) => void;
  /** The run's rescue watch (Task 1.3): the action queue tells it how walks end, and it lifts an agent with no way out. */
  stuck?: StuckWatch;
  /** The flowers picked, waiting to grow back (Task 1.6): pick_flowers tells it each one. */
  flowers?: FlowerRegrowth;
  /**
   * Each agent's own sightings of the others (Task 4.3): go_to an agent out of sight walks to where it was last seen.
   * Without it (unit tests), go_to walks to the agent wherever it is, as before.
   */
  people?: People;
}

export interface ToolContext {
  world: World; agent: AgentBody; run: RunConfig; nav: NavGrid; notebook: Notebook; rng: Rng;
  emit: (e: RunEventBody) => void; records: RecordBook; flights: FlightTracker; sys: ToolSystems;
  /**
   * What the decision this call belongs to has already done that a decision may do only once (Ruling BW: one hit,
   * one try at taking). The action queue sets it while it runs or finishes a call; outside the queue there is none, and no limit.
   */
  turn?: Set<string>;
  /**
   * True while the action queue runs a walk-first call on its walk's arrival (Task 7.3): a tool whose target may have
   * moved meanwhile refuses rather than set off again (no endless chase).
   */
  afterWalk?: boolean;
}

/**
 * `activity` makes the call last: the queue steps it until it is done. `finish` turns the activity's
 * generic outcome text into the tool's own result, and decides whether a walk's `then` call runs.
 */
export interface ToolResult {
  ok: boolean; message: string; activity?: Activity;
  /**
   * `arrived`: a walk that got where it was going although the call failed (go_to a name not found there, Ruling MS): the
   * rescue watch counts it as arrived, never as a failed walk.
   */
  finish?: (outcome: string | null) => { ok: boolean; message: string; arrived?: true };
  /** The call ends what the agent is doing and what was left of its old plan (`stop`, Ruling FX); the action queue does it. */
  stops?: true;
}

export interface ToolDef {
  name: string; stage: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8; kind: 'instant' | 'activity'; category: ActivityCategory;
  /** The manual line's text with every tool on. A description that names another tool also has `describe`. */
  description: string; params: Record<string, ParamSpec>; available(run: RunConfig): boolean;
  /**
   * The manual line for a run whose tools are `has` (Ruling GB): it names another tool only while the run offers it.
   * With every tool offered it is `description`.
   */
  describe?(has: (tool: string) => boolean): string;
  /**
   * The manual line on an island of world version 3 or later, where it is not `description` (Task TR, Ruling PF): those
   * islands have no running track, so the line names none. A run on an older island keeps `description`, as it was told.
   */
  trackless?: string;
  /**
   * Only some agents get this tool (Task 7.6's superpowers, Task 7.7's relationship tools; spec §12.11's owner-set
   * differences): true for those. A tool without it is the same for every agent of the run.
   */
  forAgent?(run: RunConfig, agent: AgentConfig): boolean;
  /**
   * The rules version (RULES_VERSION) this tool came with, from this build on (R-OF8): the report of a run made with older
   * rules leaves it out of the tools never used, so an old run's report stays as it was. Absent: older than versions.
   */
  sinceRules?: number;
  /** `tools`: the agent's own list this call was run from (plan_day's activities are the groups it has tools in). */
  run(ctx: ToolContext, args: Record<string, unknown>, tools?: ToolDef[]): ToolResult;
}

/**
 * Whether this run has a tool switched on (Task 7.1). Ruling GB: a result line, hint or observation names another tool
 * only then; otherwise the sentence goes, or says it without the tool's name.
 */
export const hasTool = (ctx: ToolContext, name: string): boolean => toolOn(ctx.run.world.toolsOff, name);

type Checked = { ok: true; args: Record<string, unknown> } | { ok: false; message: string };

function checkParam(name: string, spec: ParamSpec, raw: unknown): { ok: true; value: unknown } | { ok: false; message: string } {
  if (spec.type === 'string') {
    if (typeof raw !== 'string') return { ok: false, message: `${name} must be text.` };
    if (spec.enum && !spec.enum.includes(raw)) return { ok: false, message: `${name} must be one of: ${spec.enum.join(', ')}.` };
    return { ok: true, value: raw };
  }
  if (spec.type === 'array') return Array.isArray(raw) ? { ok: true, value: raw } : { ok: false, message: `${name} must be a list.` };
  if (spec.type === 'boolean') {
    if (typeof raw === 'boolean') return { ok: true, value: raw };
    if (raw === 'true' || raw === 'false') return { ok: true, value: raw === 'true' };
    return { ok: false, message: `${name} must be true or false.` };
  }
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof n !== 'number' || !Number.isFinite(n)) return { ok: false, message: `${name} must be a number.` };
  const { min, max } = spec;
  if (min !== undefined && max !== undefined && (n < min || n > max)) return { ok: false, message: `${name} must be between ${min} and ${max}.` };
  if (min !== undefined && n < min) return { ok: false, message: `${name} must be at least ${min}.` };
  if (max !== undefined && n > max) return { ok: false, message: `${name} must be at most ${max}.` };
  return { ok: true, value: n };
}

/** The params a tool takes, as its manual line marks them ("it takes: target, run?"), or that it takes none. */
function takes(def: ToolDef): string {
  const names = Object.entries(def.params).map(([n, s]) => `${n}${s.required ? '' : '?'}`);
  return names.length > 0 ? `it takes: ${names.join(', ')}` : 'it takes no parameters';
}

/** A placeholder for a param's value in an example: "..." for words, <number>, <true or false>, [...] for a list. */
const PLACEHOLDER: Record<ParamSpec['type'], string> = { string: '"..."', number: '<number>', boolean: '<true or false>', array: '[...]' };

/** The shape of a tool's args, from its first param ({"target": "..."}), or {} for a tool that takes none. Neutral: no values. */
function argsExample(def: ToolDef): string {
  const first = Object.entries(def.params)[0];
  return first ? `{"${first[0]}": ${PLACEHOLDER[first[1].type]}}` : '{}';
}

/** What a call is told whose args were not a JSON object (Ruling LN), in the same words for every model. */
const notAnObject = (def: ToolDef): string => `its args must be a JSON object, like ${argsExample(def)} (${takes(def)}).`;

/** What a call is told whose params were written beside its args (Ruling LS): where they go, and the keys it found. */
const outsideArgs = (def: ToolDef, keys: string[]): string =>
  `put its parameters inside "args", like {"tool": "${def.name}", "args": "${argsExample(def).replace(/"/g, '\\"')}"} `
  + `(found: ${keys.map((k) => cleanText(k, 40)).join(', ')}).`;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * What a call asking for more things than a `count` allows (COUNT_PARAM: 10) is told after the range, so it can do it in
 * parts (2026-11-21: in the demo run an agent asked 38 times to drop 11 to 13 bunches of flowers at once, and was told
 * only "count must be between 1 and 10."): " You can drop at most 10 at a time: call drop with count 10, then with count
 * 2." A whole number over the limit only; anything else wrong with a count keeps the plain line. Nothing in the tool's
 * manual line or schema changes: only this refusal's words.
 */
function inParts(def: ToolDef, spec: ParamSpec, raw: unknown): string {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  const max = spec.max;
  if (typeof n !== 'number' || !Number.isInteger(n) || max === undefined || !(max >= 1) || n <= max) return '';
  const full = Math.floor(n / max);
  const rest = n % max;
  const fulls = full === 1 ? `count ${max}` : `count ${max}, ${full} times`;
  return ` You can ${def.name} at most ${max} at a time: call ${def.name} with ${fulls}${rest > 0 ? `, then with count ${rest}` : ''}.`;
}

/**
 * Checks args against the tool's params, and refuses, saying why, args that are not an object, names the tool doesn't
 * take (all of them, before anything else), a required param left out and a value of the wrong kind (Ruling LN: nothing
 * wrong is passed over or replaced by a default). A null is a param left out. Returns the params given, numbers and
 * booleans coerced.
 */
export function validateArgs(def: ToolDef, args: unknown): Checked {
  if (!isRecord(args)) return { ok: false, message: notAnObject(def) };
  const unknown = Object.keys(args).filter((k) => !Object.hasOwn(def.params, k)).map((k) => `"${cleanText(k, 40)}"`);
  if (unknown.length > 0) return { ok: false, message: `unknown parameter${unknown.length > 1 ? 's' : ''} ${unknown.join(', ')} (${takes(def)}).` };
  const out: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(def.params)) {
    const raw = args[name];
    if (raw === undefined || raw === null) {
      if (spec.required) return { ok: false, message: `${def.name} needs "${name}".` };
      continue;
    }
    const r = checkParam(name, spec, raw);
    if (!r.ok) return name === 'count' ? { ok: false, message: r.message + inParts(def, spec, raw) } : r;
    out[name] = r.value;
  }
  return { ok: true, args: out };
}

/**
 * A call's args checked (validateArgs). Refused first: params the model wrote beside its args (`outsideArgs`, Ruling LS),
 * then args that held no JSON object (`argsText`, Ruling LN).
 */
export function checkCall(def: ToolDef, call: ToolCall): Checked {
  if (call.outsideArgs?.length) return { ok: false, message: outsideArgs(def, call.outsideArgs) };
  return call.argsText !== undefined ? { ok: false, message: notAnObject(def) } : validateArgs(def, call.args ?? {});
}

export type ToolErrorLogger = (tool: string, error: unknown) => void;
let logToolError: ToolErrorLogger = (tool, error) => console.error(`Tool "${tool}" threw:`, error);

/** Replaces where tool exceptions are logged (tests use this to stay quiet). Returns the previous logger. */
export function setToolErrorLogger(fn: ToolErrorLogger): ToolErrorLogger {
  const old = logToolError;
  logToolError = fn;
  return old;
}

export function executeCall(ctx: ToolContext, call: ToolCall, tools: ToolDef[]): ToolResult {
  const def = tools.find((t) => t.name === call.tool);
  if (!def) return { ok: false, message: `There is no tool called "${call.tool}".` };
  const checked = checkCall(def, call);
  if (!checked.ok) return { ok: false, message: checked.message };
  try {
    return def.run(ctx, checked.args, tools);
  } catch (error) {
    logToolError(def.name, error);
    return { ok: false, message: "That didn't work." };
  }
}

/** Each agent's best marks (throw distance and the like). Only beating an earlier best is news. */
export class RecordBook {
  best: Record<string, Record<string, number>> = {};
  check(agentId: AgentId, what: string, value: number, unit: string, emit: (e: RunEventBody) => void): void {
    const mine = (this.best[agentId] ??= {});
    const old = mine[what];
    if (old !== undefined && value <= old) return;
    mine[what] = value;
    if (old !== undefined) emit({ type: 'record', agentId, what, value, unit });
  }
}
