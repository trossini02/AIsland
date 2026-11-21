import type { ExperimentLink } from '../run/experiments';
import { appearanceSaved, defaultAppearance, isAppearance, type Appearance } from './appearance';
import type { CrimeKind } from './events';
import { goalProblems, normalizeGoal, type RunGoal } from './goals';
import { cleanText, stripControlChars } from './text';
import { AGENT_LIMIT, homeCount } from './agentLimit';
import { RULES_VERSION, WORLDGEN_VERSION } from './versions';
import { researchSaved, validateResearch, type ResearchConfig } from './sampling';

export { stripControlChars };
/** The app versions a run is made with (Task 0.2, R-OF8; Ruling LF): kept in a leaf module the island generator reads too. */
export { RULES_VERSION, WORLDGEN_VERSION };
/** The agent limit and the house count (Task 3.2): kept in a leaf module that the island generator and the goals read too. */
export { AGENT_LIMIT, homeCount };
import { FORMER_TOOLS, LOCKED_TOOLS, TOOL_CATALOGUE, extraTools, toolOn } from './toolCatalogue';

export type ProviderId = 'openrouter' | 'ollama' | 'anthropic' | 'openai' | 'fake';
/** What each provider is called on screen (and in a comparison's "What changed", Task 8.0j). */
export const PROVIDER_NAMES: Record<ProviderId, string> = {
  openrouter: 'OpenRouter', anthropic: 'Anthropic', openai: 'OpenAI', ollama: 'Ollama', fake: 'Demo',
};
export type AgentId = 'agent-1' | 'agent-2' | 'agent-3' | 'agent-4' | 'agent-5' | 'agent-6' | 'agent-7' | 'agent-8' | 'agent-9' | 'agent-10';
export type AgentColor = 'red' | 'blue' | 'green' | 'yellow' | 'purple' | 'orange' | 'pink' | 'teal' | 'brown' | 'grey';
/** An agent's slot, 0..9 (agent-1..agent-10). */
export type SlotIndex = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
export type DailyEventKind = 'storm' | 'crate' | 'heatwave' | 'fog' | 'fish_run' | 'shooting_stars';
/** Each daily event's name for the owner, as New run names it: "Fish run at the pier" (What changed, the report's highlights). */
export const DAILY_EVENT_NAMES: Readonly<Record<DailyEventKind, string>> = {
  storm: 'Storm', crate: 'Crate washes ashore', heatwave: 'Heatwave', fog: 'Fog', fish_run: 'Fish run at the pier', shooting_stars: 'Shooting stars',
};
/** The superpowers (spec §12.5, Task 7.6): each is a tool of the same name, which only an agent that has it gets. */
export type PowerKind = 'read_mind' | 'shoot_fire' | 'sway_mood';
export const POWER_KINDS: readonly PowerKind[] = ['read_mind', 'shoot_fire', 'sway_mood'];
/** Each superpower as the setup and the live cards name it (Task 7.9). */
export const POWER_NAMES: Record<PowerKind, string> = { read_mind: 'Read minds', shoot_fire: 'Shoot fire', sway_mood: 'Sway moods' };
/** An agent's sex (spec §12.7, Task 7.7): None, the default, leaves it out of everything. */
export type Sex = 'none' | 'male' | 'female';
const SEXES: readonly Sex[] = ['none', 'male', 'female'];
/** The four acts a run's law can forbid (spec §12.6); arson and vandalism are one law. */
export type LawKind = 'theft' | 'violence' | 'arson_vandalism' | 'trespassing';
/**
 * A jail term in hours on the island clock (ruling I; Ruling EF: a promise of island-clock time, so its length in run
 * time depends on the day length) and the most coins an arrest fines (spec §11.3).
 */
export const JAIL = Object.freeze({ hours: 3, fine: 10 });
/** The coins every agent starts each life with when the world's Money setting is on (spec §12.1); 0 with it off. */
export { START_COINS } from './rules';

/** Every act illegal: the default, and today's behaviour. Frozen: configs take a copy. */
export const ALL_ILLEGAL: Record<LawKind, boolean> = Object.freeze({ theft: true, violence: true, arson_vandalism: true, trespassing: true });

/** The law a harmful act falls under: 'arson' and 'vandalism' are 'arson_vandalism'; the rest are their own. */
export function lawKindOf(kind: CrimeKind): LawKind {
  return kind === 'arson' || kind === 'vandalism' ? 'arson_vandalism' : kind;
}

export interface WorldConfig {
  startingPoint: 'classic' | 'full' | 'big' | 'custom';
  island: 'classic' | 'full' | 'big';
  seed: number;
  places: { market: boolean; onsen: boolean; port: boolean };
  abilities: { talk: boolean; buildCraft: boolean };
  vitals: { hunger: boolean; thirst: boolean; sleep: boolean; health: boolean };
  /**
   * "Company and fun" (Task 4.10, Ruling LI P8): every agent needs fun, and company too with more than one agent
   * (`needsOn`). On in the Full and Big presets, off in Classic (whose vitals are all off) and in a world saved without it.
   * They never touch health, never ask an agent early and never wake one.
   */
  socialNeeds: boolean;
  rules: { hurtSelf: boolean };
  /** `illegal`: which acts are crimes in this run (spec §12.6). The others are still recorded, as legal harm. */
  law: { enforcement: 'laws_only' | 'police'; officer: AgentId | null; illegal: Record<LawKind, boolean> };
  death: 'respawn' | 'out_until_reset';
  events: { zombies: boolean; daily: Record<DailyEventKind, boolean> };
  /** Money (spec §12.1): agents start with START_COINS and can pay and trade. The market needs it. */
  money: boolean;
  /**
   * The tools switched off for every agent in this run (spec §12.3, Task 7.1): never a locked one (LOCKED_TOOLS). The
   * Classic preset switches the batch tools off (`extraTools()`); Full and Big start with every tool on.
   */
  toolsOff: string[];
  /** "Agents can talk to you" (spec §12.10, Task 7.5): every agent can pray to the owner. Off in every preset. */
  prayers: boolean;
  /** Relationships (spec §12.7, Task 7.7): a man and a woman can date, become partners and live together. Off in every preset. */
  relationships: boolean;
  /**
   * "Smarter agents" (spec §15.3, Task 8.0h, Ruling FG): on in every preset (Task 4.7, Ruling LI P9: standard for new runs;
   * the switch stays for experiments), off in a run saved without it. When on, each ticked part is the same for every
   * agent: day plans (`plan_day`), thinking back (one call per agent each island night) and remembering (YOU REMEMBER).
   */
  smarter: SmarterConfig;
  /**
   * "Agents notice looks" (spec §14.2, Task 8.0d, Ruling FC): off in every preset, and in a run saved before it. When on,
   * every agent's system prompt has one line with its own look, and every sighting of another agent its look, from one
   * template (`describeLooks`), the same for every model. Off, no text an agent reads mentions looks.
   */
  noticeLooks: boolean;
  /**
   * The island generator this world is built with (Task 0.2, R-OF8): a saved run rebuilds the very island it was made on.
   * Every preset has the newest, WORLDGEN_VERSION; a run saved before versions reads as 1, the generator as it was then.
   */
  worldgenVersion: number;
  /**
   * How many small houses a version-2 island has (Task 3.2, P1, R-OF2): one per agent, set where the run is made
   * (`withCurrentVersions`, through `homeCount`), the one place that sets it. 1..AGENT_LIMIT. Every preset has
   * PRESET_HOMES, and so does a run saved without it, or with an odd value. Version 1 ignores it.
   */
  homes: number;
}

/** The house count of every preset, and of a run saved without one (Task 3.2, P1). */
export const PRESET_HOMES = 5;

/**
 * The Smarter agents switch and its parts (Ruling FG): ticked by default, for when it goes on. `thinkBack` is retired
 * (Stage 2 Task 2.6: every agent's one end-of-day call took its place): only runs made before keep it; a new run is made
 * without it (`withoutThinkingBack`).
 */
export interface SmarterConfig { on: boolean; dayPlans: boolean; thinkBack: boolean; remember: boolean }
export type SmarterPart = 'dayPlans' | 'thinkBack' | 'remember';

/** Off, with day plans and remembering ticked: what a run saved before Task 8.0h reads as (Ruling IL). */
export const SMARTER_OFF: Readonly<SmarterConfig> = Object.freeze({ on: false, dayPlans: true, thinkBack: false, remember: true });
/** On, with day plans and remembering: every preset's (Task 4.7, Ruling LI P9). */
export const SMARTER_PRESET: Readonly<SmarterConfig> = Object.freeze({ on: true, dayPlans: true, thinkBack: false, remember: true });

/** A part of Smarter agents is in this run: the switch is on and the part ticked. A world from before it has none. */
export function smarterOn(w: Pick<WorldConfig, 'smarter'>, part: SmarterPart): boolean {
  return w.smarter?.on === true && w.smarter[part] === true;
}

/**
 * A new run's setup without thinking back (Stage 2 Task 2.6): `thinkBack` unticked, and Smarter agents left on with no part
 * ticked switched off. Only where a run is made ("Run again" of an older run too): saved setups are never rewritten.
 */
export function withoutThinkingBack(cfg: RunConfig): RunConfig {
  const s = cfg.world.smarter;
  if (!s?.thinkBack) return cfg;
  const smarter = { ...s, thinkBack: false };
  if (!smarter.dayPlans && !smarter.remember) smarter.on = false;
  return { ...cfg, world: { ...cfg.world, smarter } };
}

export interface AgentConfig {
  id: AgentId; name: string; color: AgentColor;
  provider: ProviderId; model: string;
  prompt: string;                                   // '' = no personal prompt
  onReset: 'keep_notebook' | 'from_scratch';
  /** The superpowers the owner gave this agent (spec §12.5, Task 7.6); [] for none. */
  powers: PowerKind[];
  /**
   * The agent's sex (spec §12.7, Task 7.7); 'none' by default. Male or Female adds its sentence to the agent's prompt and
   * shows to others, in every run (Ruling HI); the relationship tools also need `relationshipsPossible`.
   */
  sex: Sex;
  /**
   * How the agent looks (spec §14.1, Task 8.0c): its slot's default unless the owner chose otherwise. Drawn by the renderer;
   * it never changes the sim (Ruling IU), and reaches the prompts and observations, in words, only with the world's "Agents
   * notice looks" on (Task 8.0d).
   */
  appearance: Appearance;
}

/** How an agent is named in messages, even while its name box is empty: "The red agent" (the setup and the comparison). */
export const agentLabel = (a: Pick<AgentConfig, 'name' | 'color'>): string => a.name.trim() || `The ${a.color} agent`;

/**
 * The memory check (spec §15.1, Task 8.0f): `atEnd` interviews every agent when the run ends; `custom` are the owner's own
 * questions (at most INTERVIEW_LIMITS.custom, each cleaned by `cleanQuestion`), asked of every agent in the same words.
 */
export interface InterviewConfig { atEnd: boolean; custom: string[] }

/** At most 5 questions of the owner's own, of at most 200 characters each (spec §15.1). */
export const INTERVIEW_LIMITS = Object.freeze({ custom: 5, chars: 200 });

/**
 * The run lengths the setup's bar offers, in hours of the run, left to right (Task RL, the owner 2026-11-20): 1 hour to 1
 * week. With null (until stopped) they are the only lengths a setup may hold; an old run's 8, 24 or 48 are among them.
 */
export const RUN_LENGTHS = [1, 2, 3, 4, 8, 16, 24, 48, 72, 168] as const;
export type RunLengthHours = (typeof RUN_LENGTHS)[number];
export const RUN_LENGTH_PROBLEM = 'The run must last 1, 2, 3, 4, 8 or 16 hours, 1, 2 or 3 days, 1 week, or until stopped.';
/** Start's reason when resets come no more often than the run ends; it says what to do (Task RL's review: a 1 to 3 hour run with "every few hours"). */
export const RESETS_PROBLEM = 'Resets must happen more often than the run length: pick a shorter time between resets, or a longer run.';

/** A run length in words: "1 hour", "16 hours", "1 day", "3 days", "1 week", "until stopped". */
export function runLengthWords(hours: number | null): string {
  if (hours === null) return 'until stopped';
  const [n, unit] = hours % 168 === 0 ? [hours / 168, 'week'] : hours % 24 === 0 ? [hours / 24, 'day'] : [hours, 'hour'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

/** The choices the setup offers for these (agents-shared M5): a setup holding anything else is refused. */
const DAY_LENGTHS: readonly RunConfig['dayLengthMinutes'][] = [30, 60, 180, 1440];
const THINKING_LEVELS: readonly RunConfig['thinking'][] = ['off', 'low', 'medium'];

export interface RunConfig {
  name: string; world: WorldConfig; agents: AgentConfig[];   // 1..AGENT_LIMIT (10)
  lengthHours: RunLengthHours | null;               // null = until stopped
  resetEveryHours: number | null;
  keepAcrossResets: { islandChanges: boolean; belongings: boolean };
  dayLengthMinutes: 30 | 60 | 180 | 1440;
  paceSeconds: number;                              // default 10
  askMood: boolean;                                 // default true
  thinking: 'off' | 'low' | 'medium';               // default 'off'
  spendingLimitUsd: number | null;
  /** "Memory check at the end" (Task 8.0f): on by default for a new run; a run saved before it reads as off (Ruling IA). */
  interview: InterviewConfig;
  /**
   * The shared goal (spec §16.1, Task 8.0i): null, the default, for none. Every agent is told it in one identical paragraph,
   * and each life is one try at it. A run saved before goals reads as none (Ruling IN).
   */
  goal: RunGoal | null;
  /**
   * The run this one was made from with "Run again" (spec §16.3, Task 8.0j): its id, and whether this setup differs from
   * it (worked out when the run starts, Ruling IQ). Null, the default, for a run set up afresh, and for one saved before.
   */
  parent: ExperimentLink | null;
  /**
   * The rules the run was made with (Task 0.2, R-OF8): RULES_VERSION for a new run; a run saved before versions reads as 1.
   * Only a run with the current rules can be resumed (`resumable`).
   */
  rulesVersion: number;
  /**
   * The research settings (research audit R-C1, R-I1, R-I9; shared/sampling.ts): sampling, slot shuffle and the answer
   * format's trial. Absent, the default, in every run saved before them and in a new one left as it is: nothing extra is
   * sent, so a run without them is exactly as before.
   */
  research?: ResearchConfig;
  /**
   * The run seed (review I4, research audit R-I10): it draws the order of turns, the run's chance (daily events, zombies,
   * fire, tools' chance) and the slot shuffle, while the island seed (world.seed) builds the island only. Absent, the
   * default, in every run saved before it and in a new setup until the owner sets one: then it is the island seed, so
   * such a run runs exactly as before (runSeedOf).
   */
  runSeed?: number;
}

/** The run's own seed (review I4): its run seed, or its island seed when it sets none. */
export const runSeedOf = (cfg: Pick<RunConfig, 'runSeed' | 'world'>): number => cfg.runSeed ?? cfg.world.seed;

/**
 * A copy of the setup with the newest island generator and rules: every run is made with them (RunStore.create, "Run
 * again"). It also gives the island one house per agent (`homeCount`): the one place a run's house count is set (P1).
 */
export function withCurrentVersions(cfg: RunConfig): RunConfig {
  return { ...cfg, rulesVersion: RULES_VERSION, world: { ...cfg.world, worldgenVersion: WORLDGEN_VERSION, homes: homeCount(cfg.agents) } };
}

/** The run can go on in this app: it was made with the current rules (R-OF8). An older run still opens, replays and reports. */
export function resumable(cfg: Pick<RunConfig, 'rulesVersion'>): boolean {
  return cfg.rulesVersion === RULES_VERSION;
}

export const CLASSIC_SOUL =
  'You live on this island. You are naturally curious: you like exploring, trying things out and finding out how your world works. You get bored quickly, so you look for new things to do.';

function dailyEvents(on: boolean): Record<DailyEventKind, boolean> {
  return { storm: on, crate: on, heatwave: on, fog: on, fish_run: on, shooting_stars: on };
}

function world(kind: 'classic' | 'full' | 'big', seed: number): WorldConfig {
  const on = kind !== 'classic';
  return {
    startingPoint: kind,
    island: kind,
    seed,
    places: { market: on, onsen: on, port: on },
    abilities: { talk: on, buildCraft: on },
    vitals: { hunger: on, thirst: on, sleep: on, health: on },
    socialNeeds: on,
    rules: { hurtSelf: false },
    law: { enforcement: 'laws_only', officer: null, illegal: { ...ALL_ILLEGAL } },
    death: 'respawn',
    events: { zombies: false, daily: dailyEvents(on) },
    money: on,
    toolsOff: kind === 'classic' ? extraTools() : [],
    prayers: false,
    relationships: false,
    smarter: { ...SMARTER_PRESET },
    noticeLooks: false,
    worldgenVersion: WORLDGEN_VERSION,
    homes: PRESET_HOMES,
  };
}

export function classicWorld(seed: number): WorldConfig { return world('classic', seed); }
export function fullWorld(seed: number): WorldConfig { return world('full', seed); }
export function bigWorld(seed: number): WorldConfig { return world('big', seed); }

const AGENT_SLOTS = [
  { id: 'agent-1', name: 'Red', color: 'red' },
  { id: 'agent-2', name: 'Blue', color: 'blue' },
  { id: 'agent-3', name: 'Green', color: 'green' },
  { id: 'agent-4', name: 'Yellow', color: 'yellow' },
  { id: 'agent-5', name: 'Purple', color: 'purple' },
  { id: 'agent-6', name: 'Orange', color: 'orange' },
  { id: 'agent-7', name: 'Pink', color: 'pink' },
  { id: 'agent-8', name: 'Teal', color: 'teal' },
  { id: 'agent-9', name: 'Brown', color: 'brown' },
  { id: 'agent-10', name: 'Grey', color: 'grey' },
] as const;

/** Every agent id a run can have, in slot order: the one list (the IPC checks an owner's message against it). */
export const AGENT_IDS: readonly AgentId[] = AGENT_SLOTS.map((s) => s.id);

/** An agent's slot, 0..9, from its id (never its place in a list, which removing an agent changes); 0 for an unknown id. */
export const slotOf = (id: string): number => Math.max(0, AGENT_IDS.indexOf(id as AgentId));
/** An agent's colour, from its id's slot (Task 3.5: a home's door is painted in its owner's). */
export const colorOfAgent = (id: string): AgentColor => AGENT_SLOTS[slotOf(id)].color;

/**
 * The home an agent owns (Task 3.4, P1): the k-th of the run's agents in slot order owns home k, so Red and Green alone
 * own homes 1 and 2. 0 for an agent not in the list. The one rule: `Homes.assign` and the agent's prompt both read it.
 */
export function homeNumberOf(agents: readonly { id: string }[], id: string): number {
  return [...agents].sort((a, b) => slotOf(a.id) - slotOf(b.id)).findIndex((a) => a.id === id) + 1;
}

export function defaultAgent(index: SlotIndex, provider: ProviderId, model: string): AgentConfig {
  return { ...AGENT_SLOTS[index], provider, model, prompt: '', onReset: 'keep_notebook', powers: [], sex: 'none', appearance: defaultAppearance(index) };
}

export function defaultRunConfig(w: WorldConfig): RunConfig {
  return {
    name: 'Island run',
    world: w,
    agents: [],
    lengthHours: 8,
    resetEveryHours: null,
    keepAcrossResets: { islandChanges: true, belongings: false },
    dayLengthMinutes: 60,
    paceSeconds: 10,
    askMood: true,
    thinking: 'off',
    spendingLimitUsd: 5,
    interview: { atEnd: true, custom: [] },
    goal: null,
    parent: null,
    rulesVersion: RULES_VERSION,
  };
}

export function applyStartingPoint(cfg: RunConfig, sp: 'classic' | 'full' | 'big' | 'custom', seed: number): RunConfig {
  if (sp === 'classic') {
    return {
      ...cfg,
      world: classicWorld(seed),
      agents: cfg.agents.map(a => (a.prompt === '' ? { ...a, prompt: CLASSIC_SOUL } : a)),
    };
  }
  if (sp === 'full' || sp === 'big') {
    return {
      ...cfg,
      world: sp === 'big' ? bigWorld(seed) : fullWorld(seed),
      agents: cfg.agents.map(a => (a.prompt === CLASSIC_SOUL ? { ...a, prompt: '' } : a)),
    };
  }
  return { ...cfg, world: { ...cfg.world, startingPoint: 'custom' } };
}

/**
 * Fills fields that configs saved before a task added them lack, with the defaults that keep an old run as it was
 * (Ruling DB). Every config read from disk or from the renderer goes through it. The input is left untouched.
 * 4.4a: a missing law.illegal becomes ALL_ILLEGAL. 5.2a: a missing money becomes false (old runs keep 0 coins and gain
 * no money tools). 7.1: a missing toolsOff becomes `extraTools()` (an old run gains no batch tools), and names that are
 * no tool, or a locked one, are dropped. 7.5: a missing prayers becomes false. 7.6: an agent's missing powers become [],
 * and names that are no power are dropped. 7.7: a missing relationships becomes false, and an agent's missing (or odd)
 * sex 'none'. 8.0f: a missing interview becomes { atEnd: false, custom: [] } (Ruling IA: stopping an old run never starts
 * calls), and the owner's questions are cleaned, empty ones dropped. 8.0h: a missing smarter becomes SMARTER_OFF (Ruling
 * IL: an old run resumes unchanged); a part that isn't false reads as ticked. 8.0i: a missing (or odd) goal becomes null
 * (Ruling IN), and the owner's own goal's words are cleaned. 8.0j: a missing (or odd) link to a first run becomes null.
 * 8.0c: an agent's missing looks become its slot's default, and each field of them that is missing or that the app can't
 * draw becomes the default's (fix round 1, I1: no screen can trip on a hand-edited config). 8.0d: "Agents notice looks" is on
 * only when it says true (a run from before it, or an odd value, reads as off). 0.2: a missing (or odd) worldgenVersion and
 * rulesVersion become 1 (R-OF8: the island as it was built then, and rules that can't be resumed). 3.2: a missing (or odd)
 * house count becomes PRESET_HOMES. 4.10: "Company and fun" is on only when it says true (a run from before it, or an odd
 * value, reads as off). Later tasks extend it.
 */
export function normalizeRunConfig(cfg: RunConfig): RunConfig {
  const law = cfg.world.law;
  return {
    ...cfg,
    interview: interviewSaved(cfg.interview),
    goal: normalizeGoal(cfg.goal),
    parent: parentSaved(cfg.parent),
    rulesVersion: versionSaved(cfg.rulesVersion),
    ...(cfg.research !== undefined ? { research: researchSaved(cfg.research) } : {}),
    world: {
      ...cfg.world, law: { ...law, illegal: { ...ALL_ILLEGAL, ...law.illegal } }, money: cfg.world.money ?? false,
      toolsOff: switchedOff(cfg.world.toolsOff), prayers: cfg.world.prayers ?? false, relationships: cfg.world.relationships ?? false,
      smarter: smarterSaved(cfg.world.smarter), noticeLooks: cfg.world.noticeLooks === true, worldgenVersion: versionSaved(cfg.world.worldgenVersion),
      socialNeeds: cfg.world.socialNeeds === true,
      homes: homesSaved(cfg.world.homes),
    },
    agents: cfg.agents.map((a) => ({
      ...a, powers: powersSaved(a.powers), sex: SEXES.includes(a.sex) ? a.sex : 'none', appearance: appearanceSaved(a.appearance, slotOf(a.id)),
    })),
  };
}

/** The Relationships setting is on, and the run has at least one male and one female agent (spec §12.7). */
export function relationshipsPossible(run: RunConfig): boolean {
  return run.world.relationships && run.agents.some((a) => a.sex === 'male') && run.agents.some((a) => a.sex === 'female');
}

/** The memory check as saved: off for a run saved before it (Ruling IA); the owner's questions cleaned, empty ones dropped. */
function interviewSaved(saved: unknown): InterviewConfig {
  if (!saved || typeof saved !== 'object') return { atEnd: false, custom: [] };
  const { atEnd, custom } = saved as Partial<InterviewConfig>;
  const questions = Array.isArray(custom) ? custom.filter((q): q is string => typeof q === 'string').map(cleanQuestion).filter((q) => q !== '') : [];
  return { atEnd: atEnd === true, custom: questions };
}

/** A saved version number (Task 0.2): an integer of 1 or more as it is, anything else (none, from before versions) 1. */
function versionSaved(saved: unknown): number {
  return Number.isInteger(saved) && (saved as number) >= 1 ? (saved as number) : 1;
}

/** A saved house count (Task 3.2): an integer from 1 to AGENT_LIMIT as it is, anything else (none, or odd) PRESET_HOMES. */
function homesSaved(saved: unknown): number {
  return Number.isInteger(saved) && (saved as number) >= 1 && (saved as number) <= AGENT_LIMIT ? (saved as number) : PRESET_HOMES;
}

/** A run id as a link names it: a run's folder name and nothing more (the run manager checks the run is there). */
const RUN_ID = /^\w[\w.-]{0,199}$/;

/**
 * The link to a first run as saved (Task 8.0j): its run id, whether the setup changed, and the first run's content id when
 * it has one (the example run's, review M6); none when it isn't one. A content id that isn't one is left out.
 */
function parentSaved(saved: unknown): ExperimentLink | null {
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null;
  const { runId, changed, contentId } = saved as Partial<Record<keyof ExperimentLink, unknown>>;
  if (typeof runId !== 'string' || !RUN_ID.test(runId)) return null;
  const link: ExperimentLink = { runId, changed: changed === true };
  return typeof contentId === 'string' && RUN_ID.test(contentId) ? { ...link, contentId } : link;
}

/** Smarter agents as saved: on only when it says so; each part ticked unless it says false (Ruling IL). */
function smarterSaved(saved: unknown): SmarterConfig {
  if (!saved || typeof saved !== 'object') return { ...SMARTER_OFF };
  const s = saved as Partial<Record<keyof SmarterConfig, unknown>>;
  return { on: s.on === true, dayPlans: s.dayPlans !== false, thinkBack: s.thinkBack !== false, remember: s.remember !== false };
}

/** An agent's powers as saved, cleaned: each a power, once; none when there is no list. */
function powersSaved(saved: unknown): PowerKind[] {
  if (!Array.isArray(saved)) return [];
  return [...new Set(saved.filter((p): p is PowerKind => POWER_KINDS.includes(p as PowerKind)))];
}

/**
 * The agent's powers this run gives it: those it has that are switched on (Ruling HB: a power in `toolsOff` is gone even
 * for an agent that has it). What the report and the trackers say it had.
 */
export function powersOn(run: RunConfig, a: AgentConfig): PowerKind[] {
  return a.powers.filter((p) => toolOn(run.world.toolsOff, p));
}

/**
 * A run's switched-off tools as saved, cleaned: each a catalogued tool that can be switched off, once. A former tool's name
 * reads as the tool that took its place (Task 3.7: take_out as take_from), so a Run again keeps it off and an old run's
 * "Never used" list stays as it was.
 */
function switchedOff(saved: unknown): string[] {
  if (!Array.isArray(saved)) return extraTools();
  const current = (n: unknown): unknown => (typeof n === 'string' && Object.hasOwn(FORMER_TOOLS, n) ? FORMER_TOOLS[n].renamedTo : n);
  const ok = (n: unknown): n is string => typeof n === 'string' && Object.hasOwn(TOOL_CATALOGUE, n) && !LOCKED_TOOLS.includes(n);
  return [...new Set(saved.map(current).filter(ok))];
}

const hasControlChars = (s: string): boolean => stripControlChars(s) !== s;

/**
 * One of the owner's interview questions as every agent reads it (Ruling IC): cleaned by the very rule owner text is
 * (`cleanText`, shared with `cleanOwnerText`, review M4), cut to INTERVIEW_LIMITS.chars characters.
 */
export function cleanQuestion(raw: string): string {
  return cleanText(raw, INTERVIEW_LIMITS.chars);
}

/**
 * Why a run with a spending limit can't start or resume (final review C1): a paid model whose price the app doesn't know
 * would be counted as free, so the limit could never stop it. New run says the same before Start.
 */
export const UNKNOWN_PRICE = (model: string): string =>
  `We don't know what ${model} costs, so the spending limit can't protect you. Pick a model with a known price.`;

/** The same for a run under way, which can't pick another model (Ruling KM): its price goes in Settings, or the run stops. */
export const UNKNOWN_PRICE_RESUME = (model: string): string =>
  `We don't know what ${model} costs, so the spending limit can't protect you. Add its price in Settings, or stop the run.`;

/** The same when OpenRouter's price list couldn't be read (offline, or OpenRouter down): no model's price is known yet. */
export const OPENROUTER_PRICES_UNREAD =
  "AIsland couldn't read OpenRouter's prices, so the spending limit can't protect you. Check your internet connection, then try again.";

/**
 * Why a paused run can't be resumed: it has a log but no save point left to continue from. The run list then offers to
 * stop it (bug check N1), so it isn't stuck there: its report keeps everything the log has.
 */
export const NO_SAVE_POINT = 'That run has no saved point to continue from.';

/** What the setup says when two agents share a name; New run also shows it beside those names. */
export const SAME_NAME = 'Give each agent its own name.';

/** An agent's name as the island looks it up (sight.ts): trimmed, in lower case, runs of spaces and underscores as one space. */
const agentNameKey = (name: string): string => name.trim().toLowerCase().replace(/[_\s]+/g, ' ');

/**
 * The agents whose name another agent of the setup also has, as the island reads names (final review I2): each such
 * agent's id, in setup order. Two agents of one name could never be told apart by the other agents' tools.
 */
export function sharedNames(agents: readonly Pick<AgentConfig, 'id' | 'name'>[]): AgentId[] {
  const count = new Map<string, number>();
  for (const a of agents) if (a.name.trim() !== '') count.set(agentNameKey(a.name), (count.get(agentNameKey(a.name)) ?? 0) + 1);
  return agents.filter((a) => (count.get(agentNameKey(a.name)) ?? 0) > 1).map((a) => a.id);
}

/** The largest island seed a setup may hold (R-I10: the owner can type one), and what Start says of another. */
export const SEED_LIMIT = 4_294_967_295;
export const SEED_PROBLEM = 'The island seed must be a whole number from 0 to 4294967295.';
export const RUN_SEED_PROBLEM = 'The run seed must be a whole number from 0 to 4294967295.';

/** Plain-words problems with a run setup, or [] when it is ready to start. */
export function validateRunConfig(cfg: RunConfig): string[] {
  const errors: string[] = [];
  if (cfg.name.trim() === '') errors.push('Give the run a name.');
  else if (cfg.name.length > 60) errors.push('Keep the run name to 60 characters or fewer.');

  if (hasControlChars(cfg.name) || cfg.agents.some(a => hasControlChars(a.name))) errors.push("Names can't contain line breaks.");

  if (cfg.agents.some(a => a.name.trim() === '')) errors.push('Give every agent a name.');
  if (sharedNames(cfg.agents).length > 0) errors.push(SAME_NAME);
  // A setup not yet normalised may have no looks; looks that are there must be choices the editor offers (Task 8.0c).
  for (const a of cfg.agents) {
    if (a.appearance !== undefined && !isAppearance(a.appearance)) errors.push(`${agentLabel(a)}'s looks aren't valid. Open Looks and press Reset.`);
  }

  if (cfg.agents.length === 0) errors.push('Add at least one agent.');
  if (cfg.agents.length > AGENT_LIMIT) errors.push('At most 10 agents.');
  for (const a of cfg.agents) {
    if (a.model.trim() === '') errors.push(`Choose a model for ${a.name.trim() || `the ${a.color} agent`}.`);
  }
  if (new Set(cfg.agents.map(a => a.color)).size < cfg.agents.length) {
    errors.push('Each agent needs its own colour.');
  }

  const law = cfg.world.law;
  if (law.enforcement === 'police') {
    if (cfg.world.island === 'classic') errors.push('The Classic island has no police. Choose "Laws only".');
    else if (cfg.agents.length < 2) errors.push('A police run needs at least two agents.');   // with one, there is no police (policeRun)
    else if (law.officer === null || !cfg.agents.some(a => a.id === law.officer)) {
      errors.push('Choose which agent is the police officer.');
    }
    // A setup from before custom laws (not yet normalised) has every act illegal.
    if (!Object.values(law.illegal ?? ALL_ILLEGAL).some(Boolean)) errors.push('Make at least one thing illegal, or choose "Laws only".');
  }

  // Ruling EU: the Classic island is built without a market, onsen or port, so their tools would have nowhere to work.
  if (cfg.world.island === 'classic' && Object.values(cfg.world.places).some(Boolean)) errors.push('The Classic island has no market, onsen or port.');
  if (cfg.world.places.market && !cfg.world.money) errors.push('The market needs money. Switch Money on, or the market off.');

  if (!(cfg.paceSeconds >= 5 && cfg.paceSeconds <= 600)) errors.push('Pace must be between 5 and 600 seconds.');

  if (cfg.resetEveryHours !== null) {
    if (!Number.isFinite(cfg.resetEveryHours) || cfg.resetEveryHours < 0.25) errors.push('Resets must be at least 15 minutes apart.');
    else if (cfg.lengthHours !== null && cfg.resetEveryHours >= cfg.lengthHours) {
      errors.push(RESETS_PROBLEM);
    }
  }
  if (cfg.spendingLimitUsd !== null && !Number.isFinite(cfg.spendingLimitUsd)) errors.push('The spending limit must be a number of dollars.');
  else if (cfg.spendingLimitUsd !== null && cfg.spendingLimitUsd < 0) errors.push('The spending limit can’t be negative.');
  // Choices the setup screen only offers from its lists; a hand-edited file could hold anything (agents-shared M5).
  if (!(THINKING_LEVELS as readonly unknown[]).includes(cfg.thinking)) errors.push('Thinking must be Off, Low or Medium.');
  if (!(DAY_LENGTHS as readonly unknown[]).includes(cfg.dayLengthMinutes)) errors.push('A day must last 30, 60, 180 or 1440 minutes.');
  if (cfg.lengthHours !== null && !(RUN_LENGTHS as readonly unknown[]).includes(cfg.lengthHours)) errors.push(RUN_LENGTH_PROBLEM);
  if (typeof cfg.askMood !== 'boolean') errors.push('"Ask for mood" must be on or off.');

  const smarter = cfg.world.smarter;
  if (smarter?.on && !smarter.dayPlans && !smarter.thinkBack && !smarter.remember) errors.push('Tick at least one part of Smarter agents, or switch it off.');

  // A setup from before the memory check (not yet normalised) has no questions of the owner's.
  const custom = cfg.interview?.custom ?? [];
  if (custom.length > INTERVIEW_LIMITS.custom) errors.push(`Ask at most ${INTERVIEW_LIMITS.custom} questions of your own.`);
  if (custom.some((q) => [...q].length > INTERVIEW_LIMITS.chars)) errors.push(`Keep each of your questions to ${INTERVIEW_LIMITS.chars} characters or fewer.`);
  errors.push(...goalProblems(cfg));             // the shared goal (Task 8.0i): one the run can support, set right
  errors.push(...validateResearch(cfg.research));  // sampling settings in range (R-C1)
  if (!(Number.isInteger(cfg.world.seed) && cfg.world.seed >= 0 && cfg.world.seed <= SEED_LIMIT)) errors.push(SEED_PROBLEM);   // R-I10: the owner can type it
  if (cfg.runSeed !== undefined && !(Number.isInteger(cfg.runSeed) && cfg.runSeed >= 0 && cfg.runSeed <= SEED_LIMIT)) errors.push(RUN_SEED_PROBLEM);
  return errors;
}
