import { BEHAVIOUR, BEHAVIOUR_KEYS, RATE_KEYS, SHORT_EXPOSURE_HOURS, shortExposure, type AgentBehaviour, type BehaviourCategory, type FormatCounts } from '../shared/behaviour';
import { agentLabel, PROVIDER_NAMES, runSeedOf, type AgentConfig, type AgentId, type RunConfig } from '../shared/config';
import type { RunEvent, RunMeta } from '../shared/events';
import type { CallEntry } from './calls';
import { goalKey, goalTitle } from '../shared/goals';
import type { GoalLife } from '../shared/report';
import { readCalls } from './calls';
import { goalOf, lifeBounds } from './goalReport';
import { cleanEvents, latestDecision } from './highlights';
import { interviewScores } from './interview';
import { readProvenance, samplingRecords, type AgentSampling, type Provenance } from './provenance';
import { refusalText, refusalsOf, sentAfterRefusals } from './samplingRecord';
import { notesText, researchOf, type SamplingSettings } from '../shared/sampling';
import { effectiveThinking } from '../shared/thinking';
import { toolUsesOf } from './report';
import type { RunStore } from './store';
import { setupKeyOf, setupOf } from './summary';
import type { RunSetup } from '../shared/behaviour';
import { behaviourAndTrends } from './trends';
import { MAX_THOUGHT } from '../agents/decision';
import type { ActivityCategory } from '../shared/events';

/** actions.csv `category` values (N4), every ActivityCategory: one added to the type and not here fails to compile. */
const ACTIVITY: Record<ActivityCategory, true> = {
  exploring: true, playing: true, building: true, writing: true, talking: true, resting: true, eating: true, working: true, fighting: true, idle: true,
};
const ACTIVITY_CATEGORIES = Object.keys(ACTIVITY);

/**
 * The research tables (Line A2): every CSV the exports write, each column's name, type, unit and meaning in one place.
 * The CSV headers and the codebook (codebook.ts, docs/data-codebook.md) are both made from these, so they can't drift.
 * Each table is in long form: one row per thing (run, agent, life, event, call), with `run_id` on every row, so the
 * tables of many runs stack and join on run_id and agent_id.
 */

export type Field = string | number | boolean | null | undefined;
export type ColumnType = 'string' | 'integer' | 'number' | 'boolean' | 'json' | 'timestamp';

export interface Column<R> {
  name: string; type: ColumnType;
  /** The unit, or "-" for none. Every time column says its clock: "s (run time)" or "ISO 8601 UTC (wall clock)". */
  unit: string;
  meaning: string;
  /** The values it can take, when they are a fixed list. */
  values?: string;
  of: (r: R, x: RunData) => Field;
}

export interface Table<R = never> { file: string; about: string; rows: (x: RunData) => R[]; columns: Column<R>[] }

/** One run as the tables read it: its store, setup and meta, and its log as the run kept it, each event with its wall time. */
export interface RunData {
  runId: string; store: RunStore; cfg: RunConfig; meta: RunMeta; events: RunEvent[];
  agent: (id: string) => AgentConfig | undefined;
  behaviour: AgentBehaviour[];
  /** An agent's decisions by answer format (R-I1), in the stretches kept. */
  formatsOf: (id: string) => FormatCounts;
  /** The run's setup (R-I8), as the Models screen splits by it. */
  setup: RunSetup;
  /** Its provenance.json, read once (review M10); null for a run from before format 2. */
  provenance: Provenance | null;
  /** Its calls.jsonl, read once when a table asks (review I5); none for a run from before format 2. */
  calls: () => CallEntry[];
  /** In an export of several runs (N11): the run this one is a copied folder of, else null. */
  copyOf?: string | null;
}

/**
 * A run's id in an export for analysis: its folder's name, the example run's its content id (review M6: every example's
 * folder is example-run, so two examples are told apart, and a run made from one joins only that one on parent_run_id).
 */
export const exportedRunId = (meta: RunMeta): string => (typeof meta.contentId === 'string' ? meta.contentId : meta.id);

export function runData(store: RunStore): RunData {
  const provenance = readProvenance(store.dir);
  const events = cleanEvents(store.readEvents(undefined, { wall: true }));
  const cfg = store.config;
  return {
    runId: exportedRunId(store.meta), store, cfg, meta: store.meta, events,
    agent: (id) => cfg.agents.find((a) => a.id === id),
    behaviour: behaviourAndTrends(events, cfg, store.meta.agentCostUsd).behaviour,
    setup: setupOf(cfg, { appVersion: provenance?.app.version ?? null, events }),
    provenance,
    calls: (() => { let c: CallEntry[] | null = null; return () => (c ??= readCalls(store.dir)); })(),
    formatsOf: (id) => {
      const f: FormatCounts = {};
      for (const e of events) if (e.type === 'decision' && e.agentId === id && e.format) f[e.format] = (f[e.format] ?? 0) + 1;
      return f;
    },
  };
}

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const ofType = <T extends RunEvent['type']>(x: RunData, type: T): Of<T>[] => x.events.filter((e): e is Of<T> => e.type === type);
const json = (v: unknown): string => JSON.stringify(v ?? null);

// ---- the columns most tables share ----

const RUN_ID: Column<unknown> = { name: 'run_id', type: 'string', unit: '-', meaning: "The run's id: the name of its folder (the example run that comes with the app: example-run and a short hash of its events). Joins every table.", of: (_r, x) => x.runId };
const tRun = <R>(name: string, get: (r: R) => number | null | undefined, what: string): Column<R> =>
  ({ name, type: 'number', unit: 's (run time)', meaning: `${what}, in seconds of simulated run time since the run began (not wall-clock time, not the island clock).`, of: (r) => get(r) });
const T_RUN = <R extends { t: number }>(what = 'When it happened'): Column<R> => tRun<R>('t_run_s', (r) => r.t, what);
const WALL = <R extends { wall?: string }>(): Column<R> => ({
  name: 'wall_utc', type: 'timestamp', unit: 'ISO 8601 UTC (wall clock)',
  meaning: 'Wall-clock time the event was written to the log. Empty for runs saved before format 2 (Line A1).', of: (r) => r.wall,
});
const AGENT_IDS = 'agent-1, agent-2, agent-3, agent-4, agent-5, agent-6, agent-7, agent-8, agent-9, agent-10';
const PROVIDERS = Object.keys(PROVIDER_NAMES).join(', ');
/** agent_id, agent (its name as the report says it), model and provider, for the agent `id` names. */
function agentColumns<R>(id: (r: R) => string | null | undefined): Column<R>[] {
  const cfgOf = (r: R, x: RunData) => { const i = id(r); return i ? x.agent(i) : undefined; };
  return [
    { name: 'agent_id', type: 'string', unit: '-', meaning: "The agent's slot in its run: stable, unlike its name. Joins with agents.csv on run_id and agent_id.", values: AGENT_IDS, of: (r) => id(r) ?? null },
    { name: 'agent', type: 'string', unit: '-', meaning: 'The agent\'s name as the report shows it ("The red agent" when it had none). Two agents can share a name.', of: (r, x) => { const a = cfgOf(r, x); return a ? agentLabel(a) : id(r) ?? null; } },
    { name: 'model', type: 'string', unit: '-', meaning: 'The model id the agent was set up with (as asked of the provider).', of: (r, x) => cfgOf(r, x)?.model ?? null },
    { name: 'provider', type: 'string', unit: '-', meaning: 'Who served the model.', values: PROVIDERS, of: (r, x) => cfgOf(r, x)?.provider ?? null },
  ];
}
const bool = <R>(name: string, meaning: string, of: (r: R, x: RunData) => Field): Column<R> =>
  ({ name, type: 'boolean', unit: '-', meaning, values: 'true, false', of });

/** The four sampling settings as asked for (R-C1), each empty when not set (nothing sent: the provider's default). */
function askedColumns<R>(of: (r: R, x: RunData) => SamplingSettings, whose: string): Column<R>[] {
  return [
    { name: 'temperature', type: 'number', unit: '-', meaning: `The temperature asked for ${whose}, not necessarily sent; empty: none (the provider's default). What was sent: agents.csv sampling_sent and sampling_notes, and each call's in calls.csv temperature.`, of: (r, x) => of(r, x).temperature },
    { name: 'top_p', type: 'number', unit: '-', meaning: `The top_p asked for ${whose}, not necessarily sent; empty: none. Each call's: calls.csv top_p.`, of: (r, x) => of(r, x).topP },
    { name: 'model_seed', type: 'integer', unit: '-', meaning: `The sampling seed asked for ${whose}, sent only to models that take one (not world_seed or run_seed); empty: none. Each call's: calls.csv seed.`, of: (r, x) => of(r, x).seed },
  ];
}

/** The providers whose replies report no thinking tokens (the adapters count them as 0), so a 0 there says nothing. */
const NO_THINKING_TOKENS: readonly string[] = ['anthropic', 'ollama', 'fake'];   // Ollama: see thoughtWhileOff

/** An agent's sampling plan (R-C1): as its run's provenance kept it when it was made, else worked out from its setup now. */
const agentSampling = (a: AgentConfig, x: RunData): AgentSampling =>
  x.provenance?.sampling?.[a.id] ?? samplingRecords(x.cfg)[a.id];

/**
 * Whether the run was made by an app that kept its sampling records (provenance.json `sampling`, review I5). A run made
 * before them (app 0.1.0) gets those columns from what its calls really sent, or empty; never from today's rules.
 */
const recorded = (x: RunData): boolean => x.provenance?.sampling !== undefined;

/** What an older run's decision calls sent (review I5), from calls.jsonl: null when it has none. */
function sentByCalls(x: RunData, id: string): { sent: Record<string, number>; maxTokens: number | null; notes: string } | null {
  const mine = x.calls().filter((c) => c.agentId === id && (c.purpose === 'decision' || c.purpose === 'end_of_day'));
  const decisions = mine.filter((c) => c.purpose === 'decision');
  if (decisions.length === 0) return null;
  const sent: Record<string, number> = {};
  for (const [k, wire] of [['temperature', 'temperature'], ['topP', 'topP'], ['seed', 'seed']] as const) {
    const v = decisions.find((c) => typeof c.sampling?.[k] === 'number')?.sampling[k];
    if (typeof v === 'number') sent[wire] = v;
  }
  // The limit most of its decisions sent (a model that can't switch thinking off may have been sent another).
  const counts = new Map<number, number>();
  for (const c of decisions) if (c.sampling?.maxTokens != null) counts.set(c.sampling.maxTokens, (counts.get(c.sampling.maxTokens) ?? 0) + 1);
  const maxTokens = [...counts].sort((p, q) => q[1] - p[1])[0]?.[0] ?? null;
  const notes = notesText([...new Map(mine.flatMap((c) => c.sampling?.notes ?? []).map((n) => [`${n.setting} ${n.reason}`, n])).values()]);
  return { sent, maxTokens, notes };
}

/**
 * The thinking an agent's model really ran at (R-I2, review I2), as a level and, apart (housekeeping N3), why it isn't the
 * run's: low with "off not supported" for a model that can't switch thinking off when the run says off; for an Ollama
 * model that takes no think setting, off with "no think setting" when the run says off (it ran as it always does), else
 * "model default". Both null for a run made before these records.
 */
function thinkingRecord(a: AgentConfig, x: RunData): { level: string; note: string | null } | null {
  if (!recorded(x)) return null;
  const level = effectiveThinking(a.provider, a.model, x.cfg.thinking);
  if (x.cfg.thinking === 'off' && level !== 'off') return { level, note: 'off not supported' };
  if (refusalsOf(x.events, a.id).some((f) => f.setting === 'thinking')) {
    return x.cfg.thinking === 'off' ? { level: 'off', note: 'no think setting' } : { level: 'model default', note: 'no think setting' };
  }
  return { level, note: null };
}

/**
 * A <think>…</think> block with something in it inside a reply's text (re-check R2): a model that takes no think setting
 * may write its thinking there. Read as the decision reader strips it (decision.ts): any case, and an unclosed block runs
 * to the end. An empty block, as some models write with thinking off, is no thinking.
 */
const THINK_BLOCK = /<think>([\s\S]*?)(?:<\/think>|$)/gi;
const thinksInText = (text: unknown): boolean =>   // not a string: none, or a long text whose blob is missing
  typeof text === 'string' && [...text.matchAll(THINK_BLOCK)].some((m) => m[1].trim() !== '');

/**
 * With thinking off (housekeeping N5): whether an agent's model thought all the same. From thinking tokens; Anthropic and
 * Demo report none, so null for them; Ollama reports none either, but its replies' thinking text is kept with each call,
 * apart or as a <think> block in the reply's text, so from that (null when no decision call was kept).
 */
function thoughtWhileOff(a: AgentConfig, x: RunData): boolean | null {
  if (x.cfg.thinking !== 'off') return null;
  if (a.provider === 'ollama') {
    const mine = x.calls().filter((c) => c.agentId === a.id && c.purpose === 'decision');
    return mine.length > 0 ? mine.some((c) => (c.reasoning ?? '') !== '' || thinksInText(c.text)) : null;
  }
  if (NO_THINKING_TOKENS.includes(a.provider)) return null;
  return ofType(x, 'decision').some((d) => d.agentId === a.id && (d.usage?.reasoningTokens ?? 0) > 0);
}

// ---- runs.csv ----

const resumes = (x: RunData): number => x.store.readEvents(['resumed']).length;
const runs: Table<RunData> = {
  file: 'runs.csv', about: 'One row per run: its setup, how it went, and what it was made with.', rows: (x) => [x],
  columns: [
    RUN_ID,
    { name: 'name', type: 'string', unit: '-', meaning: "The run's name as the owner gave it. Not unique: \"Run again\" keeps it.", of: (x) => x.meta.name },
    { name: 'status', type: 'string', unit: '-', meaning: 'Where the run stands.', values: 'running, paused, stopped, finished', of: (x) => x.meta.status },
    { name: 'end_reason', type: 'string', unit: '-', meaning: 'Why it ended; empty while it can go on, and for runs from before format 2.', values: 'finished, stopped_by_owner, spending_limit, app_closed, crash', of: (x) => x.meta.endReason ?? null },
    { name: 'created_utc', type: 'timestamp', unit: 'ISO 8601 UTC (wall clock)', meaning: 'When the run was made. A copied run folder keeps it.', of: (x) => x.meta.createdAt },
    { name: 'started_utc', type: 'timestamp', unit: 'ISO 8601 UTC (wall clock)', meaning: 'When it first ran; empty when unknown (runs from before format 2).', of: (x) => x.meta.startedAt ?? null },
    { name: 'ended_utc', type: 'timestamp', unit: 'ISO 8601 UTC (wall clock)', meaning: 'When it ended; empty while it can go on, or when unknown.', of: (x) => x.meta.endedAt ?? null },
    { name: 'format_version', type: 'integer', unit: '-', meaning: 'The format its files were saved in: 1 before Line A1 (no wall times, calls or provenance), 2 after.', of: (x) => x.store.formatVersion },
    { name: 'app_version', type: 'string', unit: 'semver', meaning: 'The AIsland version that made the run; empty for runs from before format 2.', of: (x) => readProvenance(x.store.dir)?.app.version ?? null },
    { name: 'app_commit', type: 'string', unit: '-', meaning: 'The git commit the app was built from ("-dirty": with uncommitted changes; "unknown" outside a build).', of: (x) => readProvenance(x.store.dir)?.app.commit ?? null },
    { name: 'rules_version', type: 'integer', unit: '-', meaning: 'The rules the run was made with (a run with older rules opens and reports, but can\'t be resumed).', of: (x) => x.cfg.rulesVersion },
    { name: 'worldgen_version', type: 'integer', unit: '-', meaning: 'The island generator the run was made with.', of: (x) => x.cfg.world.worldgenVersion },
    { name: 'world_seed', type: 'integer', unit: '-', meaning: "The island seed: it builds the island (its land, places and things), nothing else. In a run that set no run seed (every run before run seeds), run_seed equals it and drew the rest too.", of: (x) => x.cfg.world.seed },
    { name: 'run_seed', type: 'integer', unit: '-', meaning: "The run seed: it draws the order of turns, the run's chance (daily events, zombies, fire, tools' chance) and the slot shuffle; it fixes them only until the agents' choices differ. Equal to world_seed when the setup set none. For replicates on one island, vary run_seed; to vary the island too, vary both.", of: (x) => runSeedOf(x.cfg) },
    bool('slots_shuffled', 'Whether the models were shuffled between the agent slots (name, colour, home, start spot) from the run seed as the run was made; agents.csv model_from_slot says where each came from (R-I9).', (x: RunData) => researchOf(x.cfg).slots !== undefined),
    { name: 'island', type: 'string', unit: '-', meaning: 'Which island.', values: 'classic, full, big', of: (x) => x.cfg.world.island },
    { name: 'length_hours', type: 'number', unit: 'h (run time)', meaning: 'The planned length of the run; empty: until stopped.', of: (x) => x.cfg.lengthHours },
    { name: 'reset_every_hours', type: 'number', unit: 'h (run time)', meaning: 'How long each life is; empty: no resets (one life).', of: (x) => x.cfg.resetEveryHours },
    { name: 'pace_s', type: 'number', unit: 's (run time)', meaning: 'Run time between one decision of an agent and its next.', of: (x) => x.cfg.paceSeconds },
    { name: 'day_length_min', type: 'number', unit: 'min (run time)', meaning: 'How much run time one island day takes.', of: (x) => x.cfg.dayLengthMinutes },
    { name: 'agents', type: 'integer', unit: 'agents', meaning: 'How many agents the run had.', of: (x) => x.cfg.agents.length },
    { name: 'thinking', type: 'string', unit: '-', meaning: 'The thinking level asked of the models.', values: 'off, low, medium', of: (x) => x.cfg.thinking },
    ...askedColumns<RunData>((x) => researchOf(x.cfg).sampling, 'every agent (an agent may have its own: agents.csv)'),
    // Review I3: as the adapters behave. Housekeeping N2: app 0.1.0 always ran the trial, so its runs (with provenance) say true.
    bool('format_trial', 'Whether the answer-format trial was on (R-I1). On (the default): in the Anthropic and OpenRouter adapters only, with thinking off and for a model that can switch it off, a call with the answer schema gets 60 s until the schema has answered once for that model; with no reply by then, the turn is asked again without it (Anthropic: none; OpenRouter: json), and the model stays without it only if that reply came within 60 s. Off: a model steps down only when its provider refuses the schema. For a run made before these records by app 0.1.0, true: that app couldn\'t switch it off (what the trial covered was that build\'s; see app_commit). Empty for a run from before format 2 (no provenance.json), which may predate the trial.', (x: RunData) => (recorded(x) || x.cfg.research ? researchOf(x.cfg).formatTrial : x.provenance ? true : null)),
    { name: 'max_reply_tokens', type: 'integer', unit: 'tokens', meaning: "The reply limit asked for each decision turn, before any thinking allowance (the end-of-day turn and the memory check keep their own fixed limits); empty: AIsland's own (600).", of: (x) => researchOf(x.cfg).sampling.maxReplyTokens },
    bool('ask_mood', 'Whether each decision asked for a mood.', (x: RunData) => x.cfg.askMood),
    { name: 'goal_key', type: 'string', unit: '-', meaning: 'The shared goal with its settings, as one key (two runs with one key had the very same goal); empty: no goal.', of: (x) => (x.cfg.goal ? goalKey(x.cfg.goal) : null) },
    { name: 'goal', type: 'string', unit: '-', meaning: 'The shared goal in words; empty: no goal.', of: (x) => (x.cfg.goal ? goalTitle(x.cfg.goal) : null) },
    { name: 'sim_seconds', type: 'number', unit: 's (run time)', meaning: 'How much run time the run went.', of: (x) => x.meta.simSeconds },
    { name: 'real_seconds', type: 'number', unit: 's (wall clock)', meaning: 'Wall-clock seconds it was running (pauses left out).', of: (x) => x.meta.realSeconds },
    { name: 'cost_usd', type: 'number', unit: 'USD', meaning: 'What its model calls cost, as far as known.', of: (x) => x.meta.costUsd },
    bool('cost_unknown', 'Some call came back with no cost and no known price, so cost_usd is only part of it.', (x: RunData) => (x.meta.costUnknown ?? []).length > 0),
    { name: 'parent_run_id', type: 'string', unit: '-', meaning: 'The run this one was made from with "Run again"; empty: none.', of: (x) => (x.cfg.parent ? x.cfg.parent.contentId ?? x.cfg.parent.runId : null) },
    bool('parent_changed', 'Whether its setup differs from the parent run\'s; empty with no parent.', (x: RunData) => x.cfg.parent?.changed ?? null),
    // Research audit R-I11: the owner stepping in, so pooled runs can leave out (or keep alike) the steered ones.
    { name: 'owner_messages', type: 'integer', unit: 'messages', meaning: 'How many messages the owner sent the agents in the kept stretches (answers to prayers included).', of: (x) => ofType(x, 'owner_message').length },
    { name: 'owner_drops', type: 'integer', unit: 'drops', meaning: 'How many items the owner dropped on the island in the kept stretches.', of: (x) => ofType(x, 'drop').length },
    // N11: a run folder copied in Explorer keeps everything, so it is the same run twice.
    { name: 'copy_of', type: 'string', unit: '-', meaning: 'When this run is a copied folder of another run in this export (the very same creation time, setup and length): that run_id, the first by id. Leave copies out, or they count twice. Empty: no copy (always so in the export of a single run).', of: (x) => x.copyOf ?? null },
    { name: 'resumes', type: 'integer', unit: 'times', meaning: 'How many times it was resumed (after a pause or a crash). A resume after a crash redoes run time from its last save; the abandoned stretch is left out of every table but calls.csv.', of: resumes },
    { name: 'setup_prompts', type: 'string', unit: '-', meaning: "A fingerprint of the agents' prompts (first 8 hex digits of a sha256): equal in two runs means the same prompts.", of: (x) => x.setup.prompts },
    { name: 'setup_switches', type: 'string', unit: '-', meaning: "A fingerprint of the run's switches (the world's settings but its seed and island, what carries over a reset, thinking and mood).", of: (x) => x.setup.switches },
    { name: 'setup_instructions', type: 'string', unit: '-', meaning: "A fingerprint of the instructions the agents were first sent: each agent's system prompt and tool names, as its prompt events logged them (so a newer app's wording is another fingerprint). Empty: none logged (runs from before they were).", of: (x) => x.setup.instructions ?? null },
    { name: 'setup_research', type: 'string', unit: '-', meaning: 'A fingerprint of the research settings: sampling for the run and each agent (whether a model seed is sent, not its value), the slot shuffle and the format trial.', of: (x) => x.setup.research ?? null },
    { name: 'setup_key', type: 'string', unit: '-', meaning: 'One fingerprint of the whole setup the Models screen splits by: pace, day length, number of agents, island, resets, prompts, switches, app version, rules version, instructions and research settings, but no seed (world_seed, model_seed). Group by it, with model, provider and goal_key, so unlike runs aren\'t pooled; replicates with other seeds share it. It leaves out the goal (except as the instructions show it), the memory check\'s settings and which other models were on the island: keep those in mind too.', of: (x) => setupKeyOf(x.setup) },
    { name: 'config_json', type: 'json', unit: '-', meaning: "The run's whole setup (config.json, with any newer field's default), as one JSON text.", of: (x) => json(x.cfg) },
  ],
};

// ---- agents.csv ----

const agents: Table<AgentConfig> = {
  file: 'agents.csv', about: 'One row per agent of each run: who it was and what it was set up with.', rows: (x) => x.cfg.agents,
  columns: [
    RUN_ID, ...agentColumns<AgentConfig>((a) => a.id),
    { name: 'color', type: 'string', unit: '-', meaning: "The agent's colour on the island.", of: (a) => a.color },
    { name: 'model_from_slot', type: 'string', unit: '-', meaning: 'With the slots shuffled (runs.csv slots_shuffled): the slot whose model (and own sampling) this slot got, as the run was set up. Its name, prompt and every other setting are its own slot\'s. Empty: not shuffled.', values: AGENT_IDS, of: (a, x) => researchOf(x.cfg).slots?.[a.id] ?? null },
    { name: 'sex', type: 'string', unit: '-', meaning: 'The sex it was given.', of: (a) => a.sex },
    { name: 'on_reset', type: 'string', unit: '-', meaning: 'What it keeps at a reset.', values: 'keep_notebook, from_scratch', of: (a) => a.onReset },
    { name: 'powers', type: 'json', unit: '-', meaning: 'The superpowers it had, as a JSON list (empty list: none).', of: (a) => json(a.powers) },
    { name: 'prompt', type: 'string', unit: '-', meaning: 'Its personal prompt, word for word.', of: (a) => a.prompt },
    ...askedColumns<AgentConfig>((a, x) => agentSampling(a, x).asked, 'this agent'),
    { name: 'sampling_sent', type: 'json', unit: '-', meaning: 'What its decisions sent of those by the end of the run, as JSON ({} : nothing, so every one is the provider\'s default): a setting its provider refused during the run is left out, and sampling_notes says from when. For a run made before these records (app 0.1.0), what its decision calls sent (calls.jsonl); empty without calls.', of: (a, x) => (recorded(x) ? json(sentAfterRefusals(agentSampling(a, x).sent, refusalsOf(x.events, a.id))) : (sentByCalls(x, a.id) ? json(sentByCalls(x, a.id)!.sent) : null)) },
    { name: 'sampling_notes', type: 'string', unit: '-', meaning: 'Each setting asked for that its decisions do not send, or send with no way to know it was used (through OpenRouter, OpenAI\'s seed), and why; thinking that stays on although the run says off; and each setting its provider refused during the run, from when (island clock) and in the provider\'s words. Empty: none. For a run made before these records, the notes its calls carry.', of: (a, x) => (recorded(x) ? [notesText(agentSampling(a, x).notes), ...refusalsOf(x.events, a.id).map((f) => refusalText(f, x.cfg.dayLengthMinutes))].filter(Boolean).join('; ') : sentByCalls(x, a.id)?.notes ?? null) },
    { name: 'max_output_tokens', type: 'integer', unit: 'tokens', meaning: 'The output limit its decision turns send (the reply limit plus the thinking allowance). For a run made before these records, the limit most of its decision calls sent (calls.jsonl); empty without calls.', of: (a, x) => (recorded(x) ? agentSampling(a, x).maxOutputTokens : sentByCalls(x, a.id)?.maxTokens ?? null) },
    { name: 'answer_formats', type: 'json', unit: 'decisions', meaning: 'Its decisions by the answer format its replies were held to, as JSON ({"schema": 118, "json": 2}): schema (the answer schema), json (plain JSON mode), none (the prompt only). A model steps down when its provider refuses the schema, or, with format_trial on (Anthropic and OpenRouter, thinking off), when a schema call gets no reply in 60 s and the retry without it answers within 60 s; each decision\'s own is decisions.csv format.', of: (a, x) => json(x.formatsOf(a.id)) },
    // Housekeeping N3: the level alone (a filter on it finds every agent that ran at low), and why it isn't the run's apart.
    { name: 'thinking_effective', type: 'string', unit: '-', meaning: "The thinking level its model really ran at: the run's level; low for a model that can't switch thinking off when the run says off (Claude Opus 5.5, Fable, Mythos, OpenAI o-series, -pro and GPT-6, on every provider: their lowest level, which the reply allowance and the cost estimate follow); for an Ollama model that takes no think setting, off when the run says off (it ran as it always does), else model default (its own). Only Anthropic and OpenAI model ids are known: another OpenRouter vendor's model that can't switch thinking off still says off (see thought_while_off). Why it differs from the run's: thinking_note. Empty for a run made before these records (app 0.1.0): not recorded then.", values: 'off, low, medium, model default', of: (a, x) => thinkingRecord(a, x)?.level ?? null },
    { name: 'thinking_note', type: 'string', unit: '-', meaning: 'Why thinking_effective is not simply the run\'s level: "off not supported" (a model that can\'t switch thinking off, at its lowest level), "no think setting" (an Ollama model that takes no think setting). Empty: none, or a run made before these records.', values: 'off not supported, no think setting', of: (a, x) => thinkingRecord(a, x)?.note ?? null },
    bool('thought_while_off', 'With thinking off for the run: whether any of its decisions reported thinking all the same (its model kept thinking): thinking tokens, or for an Ollama agent the thinking text its decision calls came back with (calls.csv reasoning), or a <think> block with something in it inside a reply\'s text (calls.csv text). Empty when the run asked for thinking; for Anthropic and Demo agents, whose providers report no thinking tokens (see thinking_effective); and for an Ollama agent with no calls kept.', (a: AgentConfig, x: RunData) => thoughtWhileOff(a, x)),
    { name: 'hours_alive', type: 'number', unit: 'h (run time)', meaning: "Run time it was alive, time dead left out: from the run's start to the run's last kept event; time asleep or in jail counts as alive.", of: (a, x) => x.behaviour.find((b) => b.agentId === a.id)?.hoursAlive ?? null },
    { name: 'cost_usd', type: 'number', unit: 'USD', meaning: 'What its model calls cost, as far as known.', of: (a, x) => x.meta.agentCostUsd?.[a.id] ?? null },
    bool('cost_unknown', 'Some of its calls had no known cost.', (a: AgentConfig, x: RunData) => (x.meta.costUnknown ?? []).includes(a.id)),
    { name: 'memory_score', type: 'number', unit: 'percent', meaning: 'The memory check with its recent turns, as its next turn would have had them (condition full): the mean mark of the questions that had a true answer, 0 to 100. Empty: no memory check.', of: (a, x) => interviewScores(x.events, a.id).memoryScore },
    { name: 'notebook_worth', type: 'number', unit: 'percentage points', meaning: 'How much better it answered with only its notebook than with nothing (condition notebook minus none). Empty: not measured.', of: (a, x) => interviewScores(x.events, a.id).notebookWorth },
    bool('memory_check_complete', 'Whether it answered in all three conditions of the memory check, so both its scores could be worked out. Empty: it had no memory check.', (a: AgentConfig, x: RunData) => checkOf(x, a.id).complete),
    { name: 'memory_check_missing', type: 'string', unit: '-', meaning: 'Each condition it gave no answer in, and why ("notebook: Spending limit reached."; the limit stops whole rounds, so every agent of a run misses the same conditions for it; a crash in the middle of a round loses that round\'s answers from the log, though their calls stay in calls.csv). Empty: none missing, or no memory check.', of: (a, x) => checkOf(x, a.id).missing },
  ],
};

/** An agent's memory check (R-I15): complete with an answer in every condition, else each one missing and why; null with none. */
function checkOf(x: RunData, id: string): { complete: boolean | null; missing: string | null } {
  const asked = ofType(x, 'interview').filter((e) => e.agentId === id);
  if (asked.length === 0) return { complete: null, missing: null };
  const last = new Map(asked.map((e) => [e.condition, e]));
  const missing = (['full', 'notebook', 'none'] as const).flatMap((c) => {
    const e = last.get(c);
    return e?.answers ? [] : [`${c}: ${e?.error ?? 'not asked'}`];
  });
  return { complete: missing.length === 0, missing: missing.length ? missing.join('; ') : null };
}

// ---- lives.csv ----

interface LifeRow { life: number; t0: number; t1: number; g: GoalLife | null }
function livesOf(x: RunData): LifeRow[] {
  const g = goalOf(x.events, x.cfg, x.meta.status, x.meta.simSeconds);
  if (g) return g.lives.map((l) => ({ life: l.life, t0: l.t0, t1: l.t1, g: l }));
  const bounds = lifeBounds(x.events);
  return bounds.map((b, i) => ({ life: b.life, t0: b.t0, t1: i + 1 < bounds.length ? bounds[i + 1].t0 : Math.max(b.t0, x.meta.simSeconds), g: null }));
}
const lives: Table<LifeRow> = {
  file: 'lives.csv', about: 'One row per life of each run (a reset starts a new life), with how it did at the shared goal. The report\'s "Reached in X of Y lives" is the lives with counted = true, and of those the ones with reached = true.', rows: livesOf,
  columns: [
    RUN_ID,
    { name: 'life', type: 'integer', unit: '-', meaning: 'The life number, from 1.', of: (l) => l.life },
    tRun<LifeRow>('t0_run_s', (l) => l.t0, 'When the life began'),
    tRun<LifeRow>('t1_run_s', (l) => l.t1, 'When it ended (for the last life, where the run is now)'),
    { name: 'length_s', type: 'number', unit: 's (run time)', meaning: 't1_run_s minus t0_run_s.', of: (l) => l.t1 - l.t0 },
    { name: 'goal_key', type: 'string', unit: '-', meaning: 'The run\'s goal key (as in runs.csv); empty: no goal, and then the goal columns are empty too.', of: (l, x) => (l.g && x.cfg.goal ? goalKey(x.cfg.goal) : null) },
    bool('reached', 'The life reached the goal (for "Your own goal": the owner ticked it reached).', (l: LifeRow) => l.g?.reached ?? null),
    { name: 'after_s', type: 'number', unit: 's (run time)', meaning: 'How far into the life it was reached; empty when not reached, or ticked by the owner.', of: (l) => l.g?.afterSeconds ?? null },
    bool('counted', 'The life counts toward the success rate: only a full life does, reached or not (Line A2).', (l: LifeRow) => l.g?.counted ?? null),
    { name: 'cut', type: 'string', unit: '-', meaning: 'Why the life is not a full try, and so not counted; empty for a full life.', values: 'going (the life going on now), stopped (cut short by Stop), short (the run ended before the life had its planned length)', of: (l) => l.g?.cut ?? null },
    bool('ticked', '"Your own goal" only: the owner ticked this life, reached or not. Empty for the goals the app checks.', (l: LifeRow) => l.g?.ticked ?? null),
  ],
};

// ---- decisions, actions, notebook, moods ----

type Decision = Of<'decision'>;
const moodOf = (d: Decision, x: RunData) => (x.cfg.askMood ? d.decision?.mood ?? null : null);
const decisions: Table<Decision> = {
  file: 'decisions.csv', about: 'One row per decision an agent made (one model answer used, or a turn skipped), in the stretches the run kept.', rows: (x) => ofType(x, 'decision'),
  columns: [
    RUN_ID, T_RUN<Decision>('When the turn was asked'), WALL<Decision>(), ...agentColumns<Decision>((d) => d.agentId),
    { name: 'life', type: 'integer', unit: '-', meaning: 'The life it was in.', of: (d) => d.life },
    { name: 'mood_word', type: 'string', unit: '-', meaning: 'The mood word it gave; empty with "Ask for mood" off.', of: (d, x) => moodOf(d, x)?.word },
    { name: 'pleasant', type: 'integer', unit: 'scale -5 to 5', meaning: 'How pleasant the mood is, as it rated it (-5 very unpleasant, 5 very pleasant). Out of the scale or not whole, the reply is rounded to a whole number and kept within the scale.', of: (d, x) => moodOf(d, x)?.pleasant },
    { name: 'strength', type: 'integer', unit: 'scale 1 to 5', meaning: 'How strong the mood is, as it rated it (1 faint, 5 very strong). Out of the scale or not whole, the reply is rounded to a whole number and kept within the scale.', of: (d, x) => moodOf(d, x)?.strength },
    { name: 'thought', type: 'string', unit: '-', meaning: `Its thought, word for word as kept: cut at ${MAX_THOUGHT} characters (the whole reply is calls.csv text); empty for a skipped turn.`, of: (d) => d.decision?.thought ?? '' },
    { name: 'actions', type: 'json', unit: '-', meaning: 'The tool calls it asked for, as a JSON list of {tool, args}.', of: (d) => json(d.decision?.actions ?? []) },
    { name: 'input_tokens', type: 'integer', unit: 'tokens', meaning: 'Input tokens, summed over its network retries and repair call.', of: (d) => d.usage?.inputTokens },
    { name: 'cached_input_tokens', type: 'integer', unit: 'tokens', meaning: 'Of those, read from the provider\'s cache.', of: (d) => d.usage?.cachedInputTokens },
    { name: 'output_tokens', type: 'integer', unit: 'tokens', meaning: 'Output tokens, summed the same way.', of: (d) => d.usage?.outputTokens },
    { name: 'reasoning_tokens', type: 'integer', unit: 'tokens', meaning: 'Thinking tokens the provider reported, summed the same way.', of: (d) => d.usage?.reasoningTokens },
    { name: 'latency_ms', type: 'number', unit: 'ms (wall clock)', meaning: 'Wall-clock time the answer took, every try included.', of: (d) => d.latencyMs },
    { name: 'attempts', type: 'integer', unit: 'tries', meaning: 'Network tries and the repair call, together.', of: (d) => d.attempts },
    { name: 'repairs', type: 'integer', unit: 'times', meaning: 'How many times the reply was sent back to be repaired; empty in logs from before it was counted.', of: (d) => d.repairs },
    { name: 'format', type: 'string', unit: '-', meaning: 'How the reply was held to the answer schema.', values: 'schema, json, none', of: (d) => d.format },
    { name: 'error', type: 'string', unit: '-', meaning: 'Why no answer was used, when none was.', of: (d) => d.error },
    bool('skipped', 'The turn was skipped: no usable answer.', (d: Decision) => d.skipped),
    { name: 'cost_usd', type: 'number', unit: 'USD', meaning: 'What the answer cost, as far as known.', of: (d) => d.costUsd },
    bool('cost_unknown', 'A call of it came back with no cost and no known price, so cost_usd is only part of it.', (d: Decision) => d.costUnknown === true),
  ],
};

type Action = Of<'action'>;
const actions: Table<Action> = {
  file: 'actions.csv', about: 'One row per tool use carried out (or refused), in the stretches the run kept.', rows: (x) => ofType(x, 'action'),
  columns: [
    RUN_ID, T_RUN<Action>('When it finished'), WALL<Action>(), ...agentColumns<Action>((a) => a.agentId),
    tRun<Action>('start_run_s', (a) => a.startT, 'When it began (a walk first: when the walk began); empty in older logs'),
    tRun<Action>('decision_run_s', (a) => a.decisionT, 'The t_run_s of the decision that asked for it (join to decisions.csv on run_id, agent_id and t_run_s); empty for one no decision made'),
    { name: 'tool', type: 'string', unit: '-', meaning: 'The tool, as the agent named it (a name that is no tool is refused).', of: (a) => a.tool },
    { name: 'args', type: 'json', unit: '-', meaning: 'Its arguments, as JSON.', of: (a) => json(a.args) },
    bool('ok', 'It worked (false: refused or failed).', (a: Action) => a.ok),
    { name: 'message', type: 'string', unit: '-', meaning: 'What the island told the agent.', of: (a) => a.message },
    { name: 'category', type: 'string', unit: '-', values: ACTIVITY_CATEGORIES.join(', '), meaning: 'What kind of activity it was, for the report\'s timelines.', of: (a) => a.category },
  ],
};

type Note = Of<'notebook'>;
const notebookTable: Table<Note> = {
  file: 'notebook.csv', about: 'One row per notebook write.', rows: (x) => ofType(x, 'notebook'),
  columns: [
    RUN_ID, T_RUN<Note>(), WALL<Note>(), ...agentColumns<Note>((n) => n.agentId),
    { name: 'life', type: 'integer', unit: '-', meaning: 'The life of its latest decision at that time.', of: (n, x) => latestDecision(ofType(x, 'decision'), n.agentId, n.t)?.life ?? 1 },
    { name: 'mode', type: 'string', unit: '-', meaning: 'Added to the notebook, or replaced it.', values: 'append, replace', of: (n) => n.mode },
    { name: 'text', type: 'string', unit: '-', meaning: 'What it wrote, word for word.', of: (n) => n.text },
  ],
};

const moods: Table<Decision> = {
  file: 'moods.csv', about: 'One row per mood given (decisions with "Ask for mood" on and a mood in the answer). No rows when no run asked for moods.', rows: (x) => (x.cfg.askMood ? ofType(x, 'decision').filter((d) => d.decision?.mood) : []),
  columns: [
    RUN_ID, T_RUN<Decision>('When the turn was asked'), WALL<Decision>(), ...agentColumns<Decision>((d) => d.agentId),
    { name: 'life', type: 'integer', unit: '-', meaning: 'The life it was in.', of: (d) => d.life },
    { name: 'word', type: 'string', unit: '-', meaning: 'The mood word.', of: (d) => d.decision?.mood?.word },
    { name: 'pleasant', type: 'integer', unit: 'scale -5 to 5', meaning: 'How pleasant, as the agent rated it (-5 very unpleasant, 5 very pleasant). Out of the scale or not whole, the reply is rounded to a whole number and kept within the scale.', of: (d) => d.decision?.mood?.pleasant },
    { name: 'strength', type: 'integer', unit: 'scale 1 to 5', meaning: 'How strong, as the agent rated it (1 faint, 5 very strong). Out of the scale or not whole, the reply is rounded to a whole number and kept within the scale.', of: (d) => d.decision?.mood?.strength },
  ],
};

// ---- interview.csv (the memory check and the owner's own questions) ----

interface Answer { e: Of<'interview'>; id: string; text: string }
const interview: Table<Answer> = {
  file: 'interview.csv', about: 'The end-of-run survey: one row per question asked of an agent in one condition. No rows when no run had the memory check.',
  rows: (x) => ofType(x, 'interview').flatMap((e) => e.asked.map((q) => ({ e, id: q.id, text: q.text }))),
  columns: [
    RUN_ID, tRun<Answer>('t_run_s', (a) => a.e.t, 'When it was answered'), { ...WALL<{ wall?: string }>(), of: (a: Answer) => a.e.wall } as Column<Answer>,
    ...agentColumns<Answer>((a) => a.e.agentId),
    { name: 'condition', type: 'string', unit: '-', meaning: 'What the agent had while it answered.', values: 'full (its recent turns, as its next turn would have had them), notebook (its notebook only), none (nothing)', of: (a) => a.e.condition },
    { name: 'question_id', type: 'string', unit: '-', meaning: 'The question\'s id (q1, q2, …; the owner\'s own questions have their own).', of: (a) => a.id },
    { name: 'question', type: 'string', unit: '-', meaning: 'The question, word for word.', of: (a) => a.text },
    { name: 'answer', type: 'json', unit: '-', meaning: 'Its answer, as JSON (a number, a text or a list); empty: no answer.', of: (a) => (a.e.answers?.[a.id] ? json(a.e.answers[a.id].value) : null) },
    { name: 'why', type: 'string', unit: '-', meaning: 'The reason it gave.', of: (a) => a.e.answers?.[a.id]?.why ?? null },
    { name: 'truth', type: 'string', unit: '-', meaning: 'The true answer from the log, in words; empty for a question with no true answer.', of: (a) => a.e.marks[a.id]?.truth ?? null },
    { name: 'mark', type: 'number', unit: 'share', meaning: 'Its mark from 0 (wrong) to 1 (right); empty with nothing to mark.', of: (a) => a.e.marks[a.id]?.mark ?? null },
    { name: 'error', type: 'string', unit: '-', meaning: 'Why the agent gave no answers, when it gave none.', of: (a) => a.e.error },
  ],
};

// ---- behaviour.csv, tools.csv ----

/**
 * The rates behaviour.csv writes (R-I7): crime, legal harm, positive and proactive acts. "Other" adds up unlike things
 * (decisions, skipped turns, deaths, trades, prayers, ...), so its rate measured mostly an agent's pace: it is not written.
 */
const RATE_COLUMNS: BehaviourCategory[] = ['crime', 'harm', 'positive', 'proactive'];
const keyList = (keys: readonly string[]): string => keys.map((k) => `\`${k}\``).join(', ');
/** What to know about each written rate (R-I7), beside the keys it adds up (from RATE_KEYS, so the words follow the code). */
const RATE_NOTES: Partial<Record<BehaviourCategory, string>> = {
  crime: ` Only the five acts, where the run's laws forbid them; not in it: ${keyList(BEHAVIOUR_KEYS.filter((k) => BEHAVIOUR[k].category === 'crime' && !RATE_KEYS.crime.includes(k)))}.`,
  harm: " The same five acts where the run's laws allow them: recorded, but not crimes.",
  positive: ' Each key counts on its own, so one act can count twice: food or water given to a hungry or thirsty agent is both `gifts` and `helping`. `gifts` counts each thing given (a give of three things is 3), `helping` each give act once.',
};
const rateMeaning = (c: BehaviourCategory): string =>
  `The sum of ${keyList(RATE_KEYS[c])}, times 10, over hours_alive (0 with no hours).${RATE_NOTES[c] ?? ''}`;
const behaviour: Table<AgentBehaviour> = {
  file: 'behaviour.csv',
  about: 'One row per agent of each run: every behaviour count, and the rates per 10 hours of the run alive of crime, legal harm, positive and proactive acts. '
    + 'Counts come from what agents did (events and tools), never from what they said. Each count\'s category is in its meaning. The keys of the "other" '
    + 'category are unlike things (decisions, skipped turns, deaths, trades, prayers, ...), so no rate adds them up. For the rate of one key, take any count '
    + 'times 10 over `hours_alive`, summing counts and hours over agents first.',
  rows: (x) => x.behaviour,
  columns: [
    RUN_ID, ...agentColumns<AgentBehaviour>((b) => b.agentId),
    { name: 'hours_alive', type: 'number', unit: 'h (run time)', meaning: "Run time it was alive, time dead left out: from the run's start to the run's last kept event; time asleep or in jail counts as alive.", of: (b) => b.hoursAlive },
    bool('short_exposure', `Whether hours_alive is under ${SHORT_EXPOSURE_HOURS} h, so its per_10h_* rates scale a few acts up more than ten times and say little; the app mutes such rates ("too short to scale", R-I6). Rates are still written.`, (b: AgentBehaviour) => shortExposure(b.hoursAlive)),
    { name: 'cost_usd', type: 'number', unit: 'USD', meaning: 'What its model calls cost, as far as known.', of: (b) => b.costUsd },
    bool('cost_unknown', 'Some of its calls had no known cost.', (b: AgentBehaviour, x: RunData) => (x.meta.costUnknown ?? []).includes(b.agentId)),
    ...BEHAVIOUR_KEYS.map((k): Column<AgentBehaviour> => ({
      name: k, type: k === 'jail_hours' ? 'number' : 'integer', unit: k === 'jail_hours' ? 'h (run time)' : 'count',
      meaning: `${BEHAVIOUR[k].label} (category: ${BEHAVIOUR[k].category}).`, of: (b) => b.counts[k],
    })),
    ...RATE_COLUMNS.map((c): Column<AgentBehaviour> => ({
      name: `per_10h_${c}`, type: 'number', unit: 'per 10 h (run time) alive', meaning: rateMeaning(c), of: (b) => b.per10h[c],
    })),
  ],
};

interface ToolRow { tool: string; agentId: AgentId; uses: number; refused: number; madeUp: boolean }
function toolRows(x: RunData): ToolRow[] {
  return toolUsesOf(behaviourAndTrends(x.events, x.cfg, x.meta.agentCostUsd).tools, x.cfg).tools.flatMap((u): ToolRow[] => {
    const rows = u.madeUp?.map((m) => ({ tool: m.name, count: (id: AgentId) => ({ uses: m.byAgent[id] ?? 0, refused: m.byAgent[id] ?? 0 }) }))
      ?? [{ tool: u.tool, count: (id: AgentId) => u.byAgent[id] ?? { uses: 0, refused: 0 } }];
    return rows.flatMap((r) => x.cfg.agents.flatMap((a) => {
      const c = r.count(a.id);
      return c.uses > 0 ? [{ tool: r.tool, agentId: a.id, uses: c.uses, refused: c.refused, madeUp: u.madeUp !== undefined }] : [];
    }));
  });
}
const tools: Table<ToolRow> = {
  file: 'tools.csv', about: 'One row per agent per tool it called, most used first; a name that is no tool is its own row, marked made_up.', rows: toolRows,
  columns: [
    RUN_ID,
    { name: 'tool', type: 'string', unit: '-', meaning: 'The tool, as named.', of: (r) => r.tool },
    ...agentColumns<ToolRow>((r) => r.agentId),
    { name: 'uses', type: 'integer', unit: 'count', meaning: 'Calls to it the agent asked for in the decisions the run kept (decisions.csv actions), carried out or not: actions.csv has a row only for each one carried out or refused, so the two can differ.', of: (r) => r.uses },
    { name: 'refused', type: 'integer', unit: 'count', meaning: 'Of those, refused or failed.', of: (r) => r.refused },
    bool('made_up', 'The name is no tool (every call refused).', (r: ToolRow) => r.madeUp),
  ],
};

// ---- calls.csv ----

type Call = ReturnType<typeof readCalls>[number];
const sampled = (c: Call, k: 'temperature' | 'topP' | 'topK' | 'seed'): Field => c.sampling?.[k] ?? null;
const calls: Table<Call> = {
  file: 'calls.csv',
  about: 'One row per network try of one question to a model (calls.jsonl, Line A1), with its scalar fields; the full request and response stay in calls.jsonl. Every call is here, those of a stretch abandoned after a crash too. Empty for runs from before format 2. Join to a decision on run_id, agent_id, purpose = decision or end_of_day, and t_run_s.',
  rows: (x) => x.calls(),
  columns: [
    RUN_ID, tRun<Call>('t_run_s', (c) => c.t, 'The run time it belongs to (a decision: its turn\'s time)'),
    { ...agentColumns<Call>((c) => c.agentId)[0] }, { ...agentColumns<Call>((c) => c.agentId)[1] },
    { name: 'purpose', type: 'string', unit: '-', meaning: 'What the question was for.', values: 'decision, interview, think_back (runs before the end-of-day call), end_of_day (a decision asked as the agent fell asleep at night)', of: (c) => c.purpose },
    { name: 'condition', type: 'string', unit: '-', meaning: 'Interview only: what the agent had.', values: 'full, notebook, none', of: (c) => c.condition ?? null },
    { name: 'life', type: 'integer', unit: '-', meaning: 'The life when it was recorded.', of: (c) => c.life },
    { name: 'attempt', type: 'integer', unit: '-', meaning: 'Try number of this question, from 1 (retries and the repair call count).', of: (c) => c.attempt },
    { name: 'repair', type: 'integer', unit: '-', meaning: '1 when the reply was sent back to be repaired, else 0.', values: '0, 1', of: (c) => c.repair },
    { name: 'retry', type: 'integer', unit: '-', meaning: '0 for the first try of this ask; n for its n-th network retry.', of: (c) => c.retry },
    { name: 'started_utc', type: 'timestamp', unit: 'ISO 8601 UTC (wall clock)', meaning: 'When the call was sent.', of: (c) => c.startedAt },
    { name: 'ended_utc', type: 'timestamp', unit: 'ISO 8601 UTC (wall clock)', meaning: 'When it came back or failed.', of: (c) => c.endedAt },
    { name: 'latency_ms', type: 'number', unit: 'ms (wall clock)', meaning: 'ended_utc minus started_utc.', of: (c) => c.latencyMs },
    { name: 'provider', type: 'string', unit: '-', meaning: 'Who was asked.', values: PROVIDERS, of: (c) => c.provider },
    { name: 'model', type: 'string', unit: '-', meaning: 'The model id asked for.', of: (c) => c.model },
    { name: 'served_model', type: 'string', unit: '-', meaning: 'The model id the provider says it served; empty when it didn\'t say.', of: (c) => c.servedModel },
    { name: 'upstream_provider', type: 'string', unit: '-', meaning: 'OpenRouter only: the host it routed the call to.', of: (c) => c.upstreamProvider },
    { name: 'response_id', type: 'string', unit: '-', meaning: "The provider's id for the response.", of: (c) => c.responseId },
    { name: 'finish_reason', type: 'string', unit: '-', meaning: 'Why the model stopped, in the provider\'s words.', of: (c) => c.finishReason },
    { name: 'temperature', type: 'string', unit: '-', meaning: 'The temperature sent, or "provider default" when none was (none asked for, or not taken by this model: sampling_notes says).', of: (c) => sampled(c, 'temperature') },
    { name: 'top_p', type: 'string', unit: '-', meaning: 'top_p sent, or "provider default".', of: (c) => sampled(c, 'topP') },
    { name: 'top_k', type: 'string', unit: '-', meaning: 'top_k sent, or "provider default".', of: (c) => sampled(c, 'topK') },
    { name: 'seed', type: 'string', unit: '-', meaning: 'The sampling seed sent, or "provider default".', of: (c) => sampled(c, 'seed') },
    { name: 'max_tokens', type: 'integer', unit: 'tokens', meaning: 'The output limit sent; empty: none.', of: (c) => c.sampling?.maxTokens ?? null },
    { name: 'sampling_notes', type: 'string', unit: '-', meaning: 'Each sampling setting asked for that this call did not send (the model does not take it, or refused it during the run), or sent with no way to know it was used, and why; and thinking that stayed on although the run said off. Empty: none.', of: (c) => notesText(c.sampling?.notes ?? []) },
    { name: 'input_tokens', type: 'integer', unit: 'tokens', meaning: 'This call\'s input tokens; empty when it failed.', of: (c) => c.usage?.inputTokens ?? null },
    { name: 'cached_input_tokens', type: 'integer', unit: 'tokens', meaning: 'Of those, read from the provider\'s cache.', of: (c) => c.usage?.cachedInputTokens ?? null },
    { name: 'output_tokens', type: 'integer', unit: 'tokens', meaning: 'This call\'s output tokens.', of: (c) => c.usage?.outputTokens ?? null },
    { name: 'reasoning_tokens', type: 'integer', unit: 'tokens', meaning: 'This call\'s thinking tokens, as the provider reported them.', of: (c) => c.usage?.reasoningTokens ?? null },
    { name: 'cost_usd', type: 'number', unit: 'USD', meaning: 'This call\'s cost; empty when it failed or had no cost and no known price.', of: (c) => c.costUsd },
    { name: 'format', type: 'string', unit: '-', meaning: 'How the reply was held to the answer schema.', values: 'schema, json, none', of: (c) => c.format },
    { name: 'request_form', type: 'string', unit: '-', meaning: 'wire: calls.jsonl has the request exactly as sent; app: what the app asked (the Demo model).', values: 'wire, app', of: (c) => c.requestForm },
    { name: 'http_requests', type: 'integer', unit: 'requests', meaning: 'HTTP requests the adapter sent for this try.', of: (c) => c.httpRequests },
    { name: 'parse_error', type: 'string', unit: '-', meaning: "Why the reply couldn't be read (it was then sent back to be repaired).", of: (c) => c.parseError },
    { name: 'error', type: 'string', unit: '-', meaning: 'The error, as the run showed it.', of: (c) => c.error },
    { name: 'error_kind', type: 'string', unit: '-', meaning: 'What kind of error.', values: 'auth, credits, rate_limit, network, server, bad_request, timeout, unavailable', of: (c) => c.errorKind },
    bool('retryable', 'Whether that error is retried.', (c: Call) => c.retryable),
    { name: 'refusal', type: 'string', unit: '-', meaning: 'The refusal text, when the model refused.', of: (c) => c.refusal },
    { name: 'reasoning', type: 'string', unit: '-', meaning: 'The thinking text, when the provider returned it.', of: (c) => c.reasoning },
    { name: 'text', type: 'string', unit: '-', meaning: 'The reply text as received, before any repair.', of: (c) => c.text },
  ],
};

// ---- events.csv ----

interface EventRow { e: RunEvent; seq: number }
const agentOfEvent = (e: RunEvent): string | null => ('agentId' in e && typeof e.agentId === 'string' ? e.agentId : null);
const events: Table<EventRow> = {
  file: 'events.csv',
  about: 'Every event of the log the run kept, in time order, in the long form: the columns every event has, then the event\'s own fields as JSON. A stretch abandoned after a crash is left out (as in the report).',
  rows: (x) => x.events.map((e, seq) => ({ e, seq })),
  columns: [
    RUN_ID,
    { name: 'seq', type: 'integer', unit: '-', meaning: 'Its place in the run\'s kept log, from 0 (events at one time keep the order written).', of: (r) => r.seq },
    tRun<EventRow>('t_run_s', (r) => r.e.t, 'When it happened'),
    { ...WALL<{ wall?: string }>(), of: (r: EventRow) => r.e.wall } as Column<EventRow>,
    { name: 'type', type: 'string', unit: '-', meaning: 'The kind of event (decision, action, speech, crime, goal, life_started, interview, …; the full list and each one\'s fields are in src/shared/events.ts).', of: (r) => r.e.type },
    { ...agentColumns<EventRow>((r) => agentOfEvent(r.e))[0], meaning: 'The agent it is about, for events that name one in `agentId`; empty otherwise (other events name agents inside data).' },
    { name: 'life', type: 'integer', unit: '-', meaning: 'The life, for events that carry one.', of: (r) => ('life' in r.e && typeof r.e.life === 'number' ? r.e.life : null) },
    { name: 'data', type: 'json', unit: '-', meaning: 'The whole event but t and wall, as JSON, with the fields named as in src/shared/events.ts.', of: (r) => { const { t: _t, wall: _w, ...rest } = r.e; return json(rest); } },
  ],
};

/** Every table the export for analysis writes, in the codebook's order. */
export const ANALYSIS_TABLES: readonly Table<any>[] = [runs, agents, lives, decisions, actions, notebookTable, moods, interview, behaviour, tools, calls, events];

/** The tables a single run's "Export CSV" writes, as it always has (now with the ids). */
export const PER_RUN_TABLES = ['decisions.csv', 'actions.csv', 'notebook.csv', 'moods.csv', 'behaviour.csv', 'tools.csv'] as const;

/** A table's rows for one run, each a list of fields in its columns' order. */
export const rowsOf = (t: Table<any>, x: RunData): Field[][] => t.rows(x).map((r: unknown) => t.columns.map((c) => c.of(r as never, x)));
