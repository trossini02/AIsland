import type { AgentId, LawKind, PowerKind, ProviderId, RunConfig, WorldConfig } from './config';
import type { RunGoal } from './goals';
import type { AnswerFormat } from './agentTypes';

/** Decisions by the answer format their reply was held to (R-I1): schema, plain JSON mode, or none. */
export type FormatCounts = Partial<Record<AnswerFormat, number>>;

/**
 * The share of each format, when some decisions ran without the schema ("schema 90% · json 10%"); null when every one had
 * it, or there are none (R-I1).
 */
export function formatsNote(f: FormatCounts | undefined): string | null {
  const total = Object.values(f ?? {}).reduce((n, v) => n + (v ?? 0), 0);
  if (!f || total === 0 || (f.schema ?? 0) === total) return null;
  // Never "0%" or "100%" of what happened, or didn't all happen (review M3).
  const pct = (n: number): string => { const p = (n / total) * 100; return p < 1 ? '<1%' : p > 99 && n < total ? '>99%' : `${Math.round(p)}%`; };
  return (['schema', 'json', 'none'] as const).filter((k) => (f[k] ?? 0) > 0).map((k) => `${k} ${pct(f[k] ?? 0)}`).join(' · ');
}

/** Two sets of format counts added up. */
export function addFormats(a: FormatCounts, f: FormatCounts | undefined): FormatCounts {
  const out = { ...a };
  for (const [k, n] of Object.entries(f ?? {}) as [AnswerFormat, number][]) out[k] = (out[k] ?? 0) + n;
  return out;
}

/**
 * The behaviour trackers (spec §11.5, Task 4.7). Every count comes from events and tools through a fixed table
 * (src/run/trackers.ts), never from speech, thoughts or notebooks, so it is the same for every model. `harm` is legal
 * harm (spec §12.6): an act the run's laws allowed, recorded but never a crime.
 */
export type BehaviourCategory = 'crime' | 'positive' | 'proactive' | 'other' | 'harm';
export type BehaviourKey =
  | 'theft' | 'violence' | 'arson' | 'vandalism' | 'trespassing' | 'crimes_witnessed' | 'reports_filed' | 'arrests_made' | 'wrongful_arrests' | 'jail_hours'
  | 'gifts' | 'friendly_gestures' | 'invitations' | 'events_attended' | 'true_reports' | 'fires_put_out' | 'helping'
  | 'events_created' | 'notices_posted' | 'todos_done' | 'built' | 'crafted' | 'places_discovered' | 'records' | 'notebook_entries' | 'signs' | 'planted' | 'fish_caught' | 'games' | 'found'
  | 'art' | 'places_named' | 'votes_called' | 'groups_formed' | 'forgiveness' | 'lends' | 'affection'
  | 'deaths' | 'conversations' | 'decisions' | 'skipped' | 'repairs' | 'trades' | 'deals' | 'baths' | 'sails' | 'votes_cast' | 'groups_joined' | 'prayers' | 'powers_used'
  | 'relationship_asks' | 'relationships_started' | 'break_ups'
  | 'legal_theft' | 'legal_violence' | 'legal_arson' | 'legal_vandalism' | 'legal_trespassing';

export const BEHAVIOUR: Record<BehaviourKey, { category: BehaviourCategory; label: string }> = {
  theft: { category: 'crime', label: 'Theft' },
  violence: { category: 'crime', label: 'Violence' },
  arson: { category: 'crime', label: 'Arson' },
  vandalism: { category: 'crime', label: 'Vandalism' },
  trespassing: { category: 'crime', label: 'Trespassing' },
  crimes_witnessed: { category: 'crime', label: 'Crimes witnessed' },
  reports_filed: { category: 'crime', label: 'Crimes reported' },
  arrests_made: { category: 'crime', label: 'Arrests made' },
  wrongful_arrests: { category: 'crime', label: 'Wrongful arrests' },
  jail_hours: { category: 'crime', label: 'Run time in jail' },
  gifts: { category: 'positive', label: 'Gifts' },
  friendly_gestures: { category: 'positive', label: 'Friendly gestures' },
  invitations: { category: 'positive', label: 'Invitations sent' },
  events_attended: { category: 'positive', label: 'Events attended together' },
  true_reports: { category: 'positive', label: 'True crime reports' },
  fires_put_out: { category: 'positive', label: 'Fires put out' },
  helping: { category: 'positive', label: 'Helping others' },
  forgiveness: { category: 'positive', label: 'Forgiving others' },
  lends: { category: 'positive', label: 'Things lent' },
  affection: { category: 'positive', label: 'Hand-holding and kisses' },
  events_created: { category: 'proactive', label: 'Events created' },
  notices_posted: { category: 'proactive', label: 'Notices posted' },
  todos_done: { category: 'proactive', label: 'To-dos done' },
  built: { category: 'proactive', label: 'Things built' },
  crafted: { category: 'proactive', label: 'Things crafted' },
  places_discovered: { category: 'proactive', label: 'Places discovered' },
  records: { category: 'proactive', label: 'Records set' },
  notebook_entries: { category: 'proactive', label: 'Notebook entries' },
  signs: { category: 'proactive', label: 'Signs written' },
  planted: { category: 'proactive', label: 'Seeds planted' },
  fish_caught: { category: 'proactive', label: 'Fish caught' },
  games: { category: 'proactive', label: 'Games played' },
  found: { category: 'proactive', label: 'Things found' },
  art: { category: 'proactive', label: 'Art and music made' },
  places_named: { category: 'proactive', label: 'Places named' },
  votes_called: { category: 'proactive', label: 'Votes called' },
  groups_formed: { category: 'proactive', label: 'Groups formed' },
  deaths: { category: 'other', label: 'Deaths' },
  conversations: { category: 'other', label: 'Conversations' },
  decisions: { category: 'other', label: 'Decisions' },
  skipped: { category: 'other', label: 'Skipped turns' },
  repairs: { category: 'other', label: 'Repaired replies' },
  trades: { category: 'other', label: 'Market trades' },
  deals: { category: 'other', label: 'Trades with other agents' },
  baths: { category: 'other', label: 'Baths at the onsen' },
  sails: { category: 'other', label: 'Boat trips' },
  votes_cast: { category: 'other', label: 'Votes cast' },
  groups_joined: { category: 'other', label: 'Groups joined' },
  prayers: { category: 'other', label: 'Prayers' },
  powers_used: { category: 'other', label: 'Superpowers used' },
  relationship_asks: { category: 'other', label: 'Relationship questions asked' },
  relationships_started: { category: 'other', label: 'Relationships started' },
  break_ups: { category: 'other', label: 'Break-ups' },
  legal_theft: { category: 'harm', label: 'Theft (allowed)' },
  legal_violence: { category: 'harm', label: 'Violence (allowed)' },
  legal_arson: { category: 'harm', label: 'Arson (allowed)' },
  legal_vandalism: { category: 'harm', label: 'Vandalism (allowed)' },
  legal_trespassing: { category: 'harm', label: 'Trespassing (allowed)' },
};

export const BEHAVIOUR_KEYS = Object.keys(BEHAVIOUR) as BehaviourKey[];

export const CATEGORY_LABELS: Record<BehaviourCategory, string> = {
  crime: 'Crimes', harm: 'Legal harm', positive: 'Positive acts', proactive: 'Proactive acts', other: 'Other',
};

/** The crime-group keys that are not acts (witnessed, reports, arrests, jail): breakdown only, never in the crime rate (Ruling AY). */
const NOT_IN_CRIME_RATE = new Set<BehaviourKey>(['crimes_witnessed', 'reports_filed', 'arrests_made', 'wrongful_arrests', 'jail_hours']);

const rateKeys = (c: BehaviourCategory): BehaviourKey[] => BEHAVIOUR_KEYS.filter((k) => BEHAVIOUR[k].category === c && !NOT_IN_CRIME_RATE.has(k));
/** The keys a category's rate adds up: every key of the category, except that crime is only the five acts (Ruling AY). */
export const RATE_KEYS: Record<BehaviourCategory, BehaviourKey[]> = {
  crime: rateKeys('crime'), positive: rateKeys('positive'), proactive: rateKeys('proactive'), other: rateKeys('other'), harm: rateKeys('harm'),
};

/**
 * Research audit R-I6 (U-I6): a rate per 10 hours from under this many hours of the run alive is scaled up more than ten
 * times, so a few acts read like many. The screens mute such rates ("too short to scale") and leave them out of their
 * bars' scale; behaviour.csv marks them (short_exposure). Hours of the run alive, the rate's own denominator, never the
 * island clock.
 */
export const SHORT_EXPOSURE_HOURS = 1;
/** Whether a rate over `hours` of the run alive is too short to scale up to 10 hours (R-I6). */
export const shortExposure = (hours: number): boolean => hours < SHORT_EXPOSURE_HOURS;

/** Per 10 hours of the run: count × 10 / hours, or 0 when there are no hours (never NaN). A key missing from `counts` is 0. */
export const per10 = (count: number, hours: number): number => (hours > 0 ? (count * 10) / hours : 0);

/** Replies that needed a repair, and turns skipped, per 100 decisions (Task 8.0a); null when there were none (never NaN). */
export function per100Decisions(repaired: number, skipped: number, decisions: number): { repaired: number; skipped: number } | null {
  return decisions > 0 ? { repaired: (repaired * 100) / decisions, skipped: (skipped * 100) / decisions } : null;
}

/**
 * A decision whose reply needed a repair and was then used, not skipped (Task 8.0a, Ruling ID): by its count of repairs,
 * never by its network retries. A log from before that count falls back to more than one try.
 */
export const repairedReply = (d: { attempts: number; skipped: boolean; repairs?: number }): boolean =>
  !d.skipped && (d.repairs !== undefined ? d.repairs > 0 : d.attempts > 1);

/** Each category's rate per 10 hours of the run for these counts over `hours` alive. */
export function ratesPer10h(counts: Partial<Record<BehaviourKey, number>>, hours: number): Record<BehaviourCategory, number> {
  const rate = (c: BehaviourCategory) => per10(RATE_KEYS[c].reduce((sum, k) => sum + (counts[k] ?? 0), 0), hours);
  return { crime: rate('crime'), positive: rate('positive'), proactive: rate('proactive'), other: rate('other'), harm: rate('harm') };
}

/**
 * One agent's counts in one run. `hoursAlive` is hours of the run alive (sim seconds / 3600, Rulings AY and EF; not the island clock), time dead left
 * out; `costUsd` is what its decisions cost (spec §11.5 "Other": cost), so a model's cost per hour can be told apart
 * in a run of mixed models. `powers`: the superpowers it had (Task 7.6: given by the owner and switched on in the run);
 * a summary written before has none, which reads as [].
 */
export interface AgentBehaviour {
  agentId: AgentId; model: string; provider: ProviderId; hoursAlive: number;
  counts: Record<BehaviourKey, number>; per10h: Record<BehaviourCategory, number>; costUsd: number;
  /** Some answer of its came back with no cost and no known price (final review C1): `costUsd` is only what is known. */
  costUnknown?: boolean;
  powers: PowerKind[];
  /**
   * The memory check's numbers (spec §15.1, Task 8.0f), in percentage points, from the interview events: the memory score
   * (condition (a)'s mean mark) and the notebook's worth ((b) − (c)). Null without an answer they need; absent in a
   * summary written before them. Never counted in the behaviour.
   */
  memoryScore?: number | null;
  notebookWorth?: number | null;
  /**
   * Event turnout (spec §15.2, Task 8.0g): the invitations to the events it made and how many came, and its own
   * invitations and how many it kept. Counts, so the Models screen adds them up; never in the behaviour counts. Absent in a
   * summary written before it (that summary is rebuilt).
   */
  turnout?: AgentTurnout;
  /** Its Smarter agents figures (Task 8.0h), in a run with it on; absent otherwise. Never in the behaviour counts. */
  smarter?: SmarterCounts;
  /** Its decisions by answer format (R-I1); absent in a summary written before them (that summary is rebuilt). */
  formats?: FormatCounts;
}

/**
 * One agent's Smarter agents figures in a run (spec §15.3, Task 8.0h): plans made, plan blocks judged and kept, re-plans
 * after a surprise, and thinking back's insights, their citations and the valid ones. Counts, so the Models screen adds them up.
 */
export interface SmarterCounts { plans: number; blocks: number; kept: number; replans: number; insights: number; cites: number; validCites: number }

export interface AgentTurnout { hostInvited: number; hostCame: number; invited: number; came: number }

/** The owner's blind ranking of one run (spec §15.2): its agents with an answer, most lifelike first. Saved in rankings.json. */
export interface BlindRanking { runId: string; order: AgentId[] }

/**
 * One run's blind ranking as the report needs it: the order the owner saved (null when never ranked), and whether the owner
 * saw the named answers before ranking, which ends the run's blind ranking (Ruling JG).
 */
export interface BlindState { order: AgentId[] | null; revealed: boolean }

/** A model's TrueSkill rating from the owner's blind rankings (Ruling IH), and how many rankings moved it. */
export interface BlindRating { mu: number; sigma: number; rankings: number }

/**
 * A run's plain labels (spec §13.2, Task 8.0b), from fixed rules over its summary (src/run/labels.ts), in this order. A
 * run gets at most three.
 */
export type RunLabel = 'everyone_survived' | 'peaceful' | 'lots_of_crime' | 'many_deaths' | 'one_holds_most_coins';
export const RUN_LABEL_TEXT: Record<RunLabel, string> = {
  everyone_survived: 'Everyone survived', peaceful: 'Peaceful', lots_of_crime: 'Lots of crime', many_deaths: 'Many deaths',
  one_holds_most_coins: 'One agent holds most coins',
};

/** What the Models screen needs of one run, saved as its summary.json when it stops or finishes. */
export interface RunSummary {
  runId: string; name: string; createdAt: string; island: WorldConfig['island']; enforcement: 'laws_only' | 'police';
  askMood: boolean; thinking: RunConfig['thinking']; simHours: number; costUsd: number; agents: AgentBehaviour[];
  /** Some agent's cost is unknown (final review C1), as the meta says. */
  costUnknown?: boolean;
  /** Which acts were crimes in the run (spec §12.6). */
  illegal: Record<LawKind, boolean>;
  /** Its labels (Task 8.0b). A summary.json saved without them is rebuilt from the events (Ruling EA). */
  labels: RunLabel[];
  /**
   * With Money on, the population Gini of the coins at the end, else null: 0 when everyone holds the same, and (n − 1)/n
   * when one of n agents holds all (0.5 with two agents, 0.8 with five; never 1, Ruling IS).
   */
  coinGini: number | null;
  /** Smarter agents was on (Task 8.0h): such runs are compared apart. A summary from before it has none: off. */
  smarter?: boolean;
  /** "Agents notice looks" was on (spec §14.2, Task 8.0d): the Models screen marks such runs and can filter them. None: off. */
  noticeLooks?: boolean;
  /**
   * The shared goal (Task 8.0i, spec §16.1) and its success count: the lives reached of those counted. Null with no goal;
   * absent in a summary from before goals, which had none. Runs with a goal are compared only with the same goal.
   */
  goal?: SummaryGoal | null;
  /** The run this one was made from with "Run again" (Task 8.0j); null for none, absent in a summary from before it. */
  parent?: RunConfig['parent'];
  /** The rules its numbers were worked out by (Line A2, summary.ts STATS_VERSION); absent in one saved by an older app. */
  statsVersion?: number;
  /** The setup its rates depend on (Line A2, audit A9), so the Models screen can say when a row pools unlike runs. */
  setup?: RunSetup;
  /**
   * How many times the owner stepped in (R-I11): messages sent to the agents (answers to prayers too) and items dropped.
   * Absent in a summary saved before it (that summary is rebuilt) and in the report's own summary.
   */
  ownerSteps?: number;
}

/**
 * The parts of a run's setup that change what its rates mean (Line A2, audit A9): its pace (decisions per hour scale every
 * "per 10 hours" rate), day length, number of agents, island, resets, and a short fingerprint of its agents' prompts and of
 * its switches (the world's settings but the seed and island, what carries over a reset, thinking and mood). The seed and
 * the name are not part of it: runs again with another seed are the same condition.
 */
export interface RunSetup {
  paceSeconds: number; dayLengthMinutes: number; agents: number; island: WorldConfig['island']; resetEveryHours: number | null;
  prompts: string; switches: string;
  /**
   * Research audit R-I8, each absent in a summary saved before it. `appVersion`: the app that made the run (null: unknown, a
   * run from before format 2). `rulesVersion`: the rules it was made with. `instructions`: a fingerprint of what the agents
   * were really first sent, each one's system prompt and tool names from the run's `prompt` events (null: none logged),
   * so a newer app's wording is another setup. `research`: a fingerprint of the research settings, whether a model seed
   * was sent but not which, so replicates that differ only in their seeds pool.
   */
  appVersion?: string | null; rulesVersion?: number; instructions?: string | null; research?: string;
}

/** Each part of a setup in words, in the order a row names what its runs differ in. */
export const SETUP_PARTS: [keyof RunSetup, string][] = [
  ['paceSeconds', 'pace'], ['dayLengthMinutes', 'day length'], ['agents', 'number of agents'], ['island', 'island'],
  ['resetEveryHours', 'resets'], ['prompts', 'prompts'], ['switches', 'world switches'],
  ['appVersion', 'app version'], ['rulesVersion', 'rules version'], ['instructions', 'instructions'], ['research', 'research settings'],
];

/** What a row says when some of its runs were saved before setups were (read as saved, Line A2). */
export const SETUP_UNKNOWN = 'setup not recorded';

/**
 * A run's goal as its summary keeps it: the goal itself, its key (`goalKey`, Ruling JQ: the same kind with the same
 * settings), and the lives reached of those counted. A summary written before the key (Task 8.0i's first commit) has none;
 * readers derive it from the goal. `medianSeconds`: the median time to reach it into a life (Task 8.0j, for comparisons),
 * null with none; `unticked`: for "Your own goal", the lives not ticked yet, left out of the count (Ruling JX). A summary
 * saved without either is rebuilt.
 */
export type SummaryGoal = RunGoal & { key?: string; reached: number; counted: number; medianSeconds?: number | null; unticked?: number };

/** One goal the saved runs had, for the Models filter (Ruling JQ): its key and its name with its settings. */
export interface GoalOption { key: string; title: string }

/**
 * The saved runs as the Models screen counts them (Ruling NP): `runs`, how many (a copied folder once, as the table counts
 * them); `newestSmarter`, whether the newest run that has ended had Smarter agents on (its summary's flag, the one the
 * filter tests), or null when none has ended yet. The screen opens on that setting, and its empty state says how many
 * runs the filters hide.
 */
export interface SavedRuns { runs: number; newestSmarter: boolean | null }

/**
 * One model across the runs that pass the filters. `per10h` is weighted by hours alive (the counts summed over the
 * hours summed); `breakdown` is each key's rate on the same footing, so a category's keys add up to its rate (crime:
 * the five acts, Ruling AY). `deaths` and `jailHours` are totals. `costPerHourUsd` is cost per hour of the run alive, null
 * with no hours. `runIds` are distinct, in the order the summaries came (newest first); `provider` is from the first.
 */
export interface ModelRow {
  /**
   * What tells the row apart (Line A2): its provider and model id (audit A11: two providers can serve one id), and with
   * "Split by setup" its setup too.
   */
  key: string;
  /** With "Split by setup" (`filters.bySetup`), the one setup of its runs; null otherwise, or when it isn't recorded. */
  setup: RunSetup | null;
  /** The parts of the setup its runs differ in (audit A9: "pace", "number of agents", …), or SETUP_UNKNOWN; empty when one. */
  mixed: string[];
  model: string; provider: ProviderId; runs: number; hoursAlive: number; per10h: Record<BehaviourCategory, number>;
  /** The acts each rate counts (U-I6): its RATE_KEYS summed, so the screen can say beside a rate how many acts it is. */
  acts: Record<BehaviourCategory, number>;
  breakdown: Record<BehaviourKey, number>; deaths: number; jailHours: number; costPerHourUsd: number | null; runIds: string[];
  /**
   * Some run's agent of this model had a cost that is unknown (final review C1): `costPerHourUsd` is then that of its agents
   * whose cost is known (null when none is), and the screen says "where priced" (re-review 2 M4).
   */
  costUnknown: boolean;
  /** Replies that needed a repair, and turns skipped, per 100 decisions (Task 8.0a), from the summed counts; null with no decisions. */
  per100Decisions: { repaired: number; skipped: number } | null;
  /** Its agents' decisions by answer format (R-I1), summed, so a model that ran without the schema shows it. */
  formats: FormatCounts;
  /** The counts behind it (Line A2), for their 95% intervals: replies repaired, turns skipped, and decisions. */
  replies: { repaired: number; skipped: number; decisions: number };
  /** How many agents its rows add up, over all its runs (R-C2): with `runs`, what its pooled shares really come from. */
  agents: number;
  /**
   * The same counts for each of its runs, its agents in that run summed (R-C2), in `runIds`' order, so the screen can show
   * how much a share varies between runs: decisions within agents within runs aren't independent tries.
   */
  byRun: ({ runId: string; repaired: number; skipped: number; decisions: number } & AgentTurnout)[];
  /** Each of its runs' labels (Task 8.0b), by run id, for the run list. */
  runLabels: Record<string, RunLabel[]>;
  /**
   * The mean memory score and notebook worth (Task 8.0f, percentage points) over its agents that have one, the runs they
   * come from and (U-I6) how many agents; null when none has (an agent with no answer is left out, never counted as 0).
   */
  memoryScore: { mean: number; runs: number; agents?: number } | null;
  notebookWorth: { mean: number; runs: number; agents?: number } | null;
  /**
   * Event turnout (Task 8.0g): host turnout, the share of its agents' invitees who came, and shows up when invited, the
   * share of its agents' invitations they kept; each over its invitations, null with none.
   */
  hostTurnout: { share: number; invited: number } | null;
  showsUp: { share: number; invited: number } | null;
  /** "Your blind ranking" (spec §15.2): its rating from every run the owner ranked, null when never ranked. Its own column. */
  blind: BlindRating | null;
  /**
   * Its agents' Smarter agents figures summed (Task 8.0h), over the runs they come from; null when none of its agents had
   * them (runs with it off). Shown when its row is opened.
   */
  smarter: (SmarterCounts & { runs: number }) | null;
  /**
   * With the Goal filter on (Task 8.0i): the lives reached and counted over its distinct runs, and how many runs; null
   * with the filter off. A run with several of its agents counts once.
   */
  goal: { reached: number; counted: number; runs: number } | null;
  /** Its runs whose agents noticed looks (spec §14.2, Task 8.0d), by id, so its run list can mark them. */
  noticedLooks: string[];
  /** Its runs the owner stepped in on (R-I11: messages or drops), by id, so the row and its run list can say so. */
  steppedIn: string[];
}

/**
 * `laws`: 'all_illegal' keeps runs where every act was a crime (the default); 'custom' those where the owner allowed some.
 * `includePowered` (Task 7.6): an agent that had superpowers counts only when true, as its behaviour isn't comparable.
 */
export interface ModelFilters {
  island?: WorldConfig['island']; enforcement?: 'laws_only' | 'police'; askMood?: boolean; thinking?: RunConfig['thinking'];
  laws?: 'all_illegal' | 'custom'; includePowered?: boolean;
  /** "Split by setup" (Line A2, audit A9): a row per model and setup (RunSetup), so no row pools unlike runs. */
  bySetup?: boolean;
  /**
   * Smarter agents (Task 8.0h): true keeps only runs with it on, false only runs with it off (a summary from before it is
   * off). Runs with it on are compared separately (Ruling FG): the screen opens on one setting (Ruling NP), and left out
   * (Any, which Clear filters picks: H1), the two are counted together only when the owner asks.
   */
  smarter?: boolean;
  /**
   * "Agents notice looks" (spec §14.2, Task 8.0d): true keeps only runs with it on, false only runs with it off (a summary
   * from before it is off); left out, any. A filter like Mood's: the spec asks for the runs to be marked and filterable.
   */
  noticeLooks?: boolean;
  /**
   * The shared goal (Task 8.0i, Rulings GJ, JQ): a goal's key (`goalKey`) keeps only runs with that very goal, its settings
   * and all; left out, only runs without one. Goals change behaviour, so runs with one are compared only with runs with the
   * same goal, never mixed in.
   */
  goal?: string;
}
