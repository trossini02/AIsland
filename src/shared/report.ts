import type { AgentBehaviour, RunLabel, SmarterCounts } from './behaviour';
import type { AgentColor, AgentId, PowerKind, Sex } from './config';
import type { RunGoal } from './goals';
import type { Snapshot } from '../run/snapshot';
import type { CoinPoint, TrendPoint } from '../run/trends';
import type { ActivityCategory, CrimeKind, Frame, InterviewCondition, RelAction, RelStatus, RunEvent, RunMeta } from './events';
import { TOOL_GROUPS, type ToolGroup } from './toolCatalogue';

export interface AgentStats {
  decisions: number; actions: number; failedActions: number; notebookEntries: number; itemsPickedUp: number;
  conversations: number; deaths: number; skippedTurns: number; costUsd: number;
  /** An answer of this agent's came back with no cost and no known price (final review C1): its cost reads "price unknown". */
  costUnknown?: boolean;
  /**
   * Decisions whose reply was sent back to be repaired and was then used (Task 8.0a, Ruling ID); a network retry is no
   * repair. A log from before repair counts falls back to more than one try, not skipped.
   */
  repairedTurns: number;
  /**
   * Coins this agent got (market sales, payments and trades from other agents) and gave (market buys, payments, trades
   * and fines). A reset's fresh START_COINS is neither.
   */
  coinsEarned: number; coinsSpent: number;
}
export interface ActivitySpan { t0: number; t1: number; category: ActivityCategory }
/**
 * `influenced` (Task 7.6): the decision was taken while another agent's sway_mood was on this agent, which its
 * observation said ("You suddenly feel joyful."); `by` swayed it. Absent otherwise. The mood itself is still the model's own.
 */
export interface MoodPoint { t: number; word: string; pleasant: number; strength: number; influenced?: { feeling: string; by: AgentId } }
export interface NotebookEntry { t: number; life: number; mode: 'append' | 'replace'; text: string }
export interface AgentReport {
  agentId: AgentId; name: string; color: AgentColor; label: string;
  /** The run asked for thinking Off, but this model can't switch it off, so it ran at its lowest level. */
  thinkingStaysOn: boolean;
  /** Plain words when some replies came without the decision schema (the model refused it), else null. */
  answerFormNote: string | null;
  /**
   * The research settings as they touched this agent (R-C1, R-I9): the sampling asked for and what its model didn't take,
   * and the slot its model was set up in when the slots were shuffled; null with none. Absent in older builds' reports.
   */
  researchNote?: string | null;
  stats: AgentStats;
  activity: ActivitySpan[]; moods: MoodPoint[]; notebook: NotebookEntry[]; notebookFinal: string;
  /** The superpowers it had (Task 7.6, spec §12.11): the owner gave them, and the run had them switched on. */
  powers: PowerKind[];
  /** Its sex as the owner set it (Task 7.7; shown on its tab, Ruling DN); 'none' when not set. */
  sex: Sex;
  /** Its plans and thoughts (Task 8.0h), in a run with Smarter agents on; null otherwise, absent in older builds' reports. */
  smarter?: AgentSmarter | null;
  /**
   * Who did what (Task 4.11): only in a run with rules 4 or later (R-OF8), and only when the agent did any counted work;
   * absent otherwise.
   */
  work?: AgentWork;
}

/**
 * One agent's work (Task 4.11). `jobs`: each job it said it had (set_job), in time order, with its island clock label (`at`,
 * "Day 1, 10:00"); a cleared job, or the same one said again while it was its job, is no new one. `groups`: its top 3 kinds
 * of work, the Tools step's groups by their share of its counted actions: its ok actions, less those in the groups "Look and
 * learn", "Move and explore" and "Notebook and plans" (looking, walking and writing are not work). Shares are 0 to 1 over
 * the counted actions; a tie keeps the Tools step's group order.
 */
export interface AgentWork {
  jobs: { t: number; text: string; at: string }[];
  groups: { group: ToolGroup; share: number }[];
  /** How many actions the shares are of (U-I6); absent in a report saved before it was kept. */
  counted?: number;
}

/** The groups whose actions aren't counted as work (Task 4.11). */
export const NOT_WORK: readonly ToolGroup[] = ['look', 'move', 'notebook'];
/** Tools that aren't work either, though their group is (Ruling OI): sleeping, and saying one's job. */
export const NOT_WORK_TOOLS: readonly string[] = ['sleep', 'set_job'];

/** A share as a whole per cent, never an untrue one: under 1% reads "<1%", and 100% only when it is all there is. */
export function percentText(share: number): string {
  const p = Math.round(share * 100);
  if (share > 0 && p < 1) return '<1%';
  return `${share < 1 ? Math.min(p, 99) : p}%`;
}

const groupLabel = (g: ToolGroup): string => TOOL_GROUPS.find((x) => x.id === g)?.label ?? g;

/** What the work shares leave out (NOT_WORK and NOT_WORK_TOOLS), in words. */
const LEFT_OUT = '(looking, moving, the notebook, sleep and saying its job left out)';

/**
 * An agent's work as its report tab says it: "Said its job was fisher (Day 1, 10:00), builder (Day 2, 08:00). Most of its
 * work, of 20 actions (looking, moving, the notebook, sleep and saying its job left out): Food and survival 40%, Building
 * and craft 25%, Talking 15%." Without jobs, only the second sentence. It says what the shares are of and what they leave
 * out (U-I6), so "100%" of one action never reads as all an agent did; a report saved before the count says no count.
 */
export function workText(w: AgentWork): string {
  const jobs = w.jobs.length ? `Said its job was ${w.jobs.map((j) => `${j.text} (${j.at})`).join(', ')}. ` : '';
  if (w.groups.length === 0) return jobs.trim();
  const of = w.counted === undefined ? '' : `, of ${w.counted} ${w.counted === 1 ? 'action' : 'actions'}`;
  return `${jobs}Most of its work${of} ${LEFT_OUT}: ${w.groups.map((g) => `${groupLabel(g.group)} ${percentText(g.share)}`).join(', ')}.`;
}

/** The role spread as the report's overview says it: "Main kinds of work: 2 among 3 agents." */
export function roleSpreadText(r: { kinds: number; agents: number }): string {
  return `Main kinds of work: ${r.kinds} among ${r.agents} ${r.agents === 1 ? 'agent' : 'agents'}.`;
}
/**
 * One agent's Smarter agents figures (spec §15.3, Task 8.0h), and its Thoughts page: every insight it wrote, with the
 * island day, its citations and the ones that were not among the memories it was shown (kept, and marked).
 */
export interface AgentSmarter extends SmarterCounts {
  thoughts: { t: number; day: number; text: string; cites: number[]; invalid: number[] }[];
}
/**
 * What a highlight is about, for its chip and for taking turns (src/run/highlights.ts). 'romance', 'trade', 'art' and
 * 'community' came with the launch's story moments (2026-11-21); a report from before has none of them.
 */
export type HighlightKind = 'death' | 'record' | 'first' | 'conflict' | 'cooperation' | 'notebook' | 'drop' | 'event'
  | 'romance' | 'trade' | 'art' | 'community';
/**
 * One highlight. `score`: how much it matters, for picking (src/run/highlights.ts: by its sort of moment, less a little
 * when the run has many of that sort); a report from before the launch's story moments has one score per kind.
 */
export interface Highlight { t: number; kind: HighlightKind; agentIds: AgentId[]; title: string; detail: string; score: number }
/**
 * `deals`: trades between the two that were accepted (Task 5.2a). `coins`: the coins each paid the other, by `pay` and
 * the coin part of accepted trades. `relationship` (Task 7.7): every relationship act between the two in time order,
 * `by` the one who acted (for a lapse, who asked); `status`: where the couple stood when the run ended.
 */
export interface PairReport {
  a: AgentId; b: AgentId; talks: number; gifts: number; thefts: number; attacks: number; cooperation: number;
  deals: number; coins: { aToB: number; bToA: number };
  relationship: { t: number; action: RelAction; by: AgentId }[]; status: RelStatus;
}
/**
 * One trade (Task 5.4): a buy or a sale at the market, or a trade between two agents that was accepted. In a `deal`,
 * `from` made the offer and gave `give` (items as kinds), and `to` gave `want`.
 */
export type TradeEntry =
  | { t: number; kind: 'market'; agentId: AgentId; side: 'buy' | 'sell'; itemKind: string; coins: number }
  | { t: number; kind: 'deal'; from: AgentId; to: AgentId; give: { items: string[]; coins: number }; want: { items: string[]; coins: number } };
export interface LifeReport { life: number; t0: number; t1: number; summary: string[]; notebooks: Record<string, string> }
/** One harmful act, legal or not (`illegal`, spec §12.6); `punished` once an arrest has punished it. */
export interface CrimeEntry { t: number; kind: CrimeKind; offender: AgentId; victim: AgentId | null; punished: boolean; illegal: boolean }
/**
 * One vote (Task 7.4, Ruling GR): who called it and when, its question and options, how many voted for each, and each
 * agent's ballot. Agents only ever saw the totals; the report shows who voted for what. `closed`: it ran its island hour.
 * One a reset dropped, or still open when the run ended, counts the ballots cast so far.
 */
export interface VoteEntry {
  t: number; voteId: string; caller: AgentId; question: string; options: string[]; counts: Record<string, number>; closed: boolean;
  ballots: { agentId: AgentId; option: string }[];
}
/**
 * One thing the owner did on the island, or one prayer to the owner (Task 7.5). A `drop`: `id` is the item, `text` its
 * kind. A `message`: `to` one agent or 'all', `replyTo` the prayer it answered, if any. A `prayer`: `id` is prayer#n,
 * `agentId` who prayed, `text` its words.
 */
export interface Intervention {
  t: number; kind: 'drop' | 'message' | 'prayer'; id: string | null; agentId: AgentId | null;
  to: AgentId | 'all' | null; text: string; replyTo: string | null;
}
export interface Report {
  runId: string; name: string; status: RunMeta['status']; simSeconds: number; costUsd: number; askMood: boolean;
  /** Some agent's cost is unknown (final review C1): the run's cost reads "price unknown", never $0. */
  costUnknown?: boolean;
  agents: AgentReport[]; highlights: Highlight[]; pairs: PairReport[]; lives: LifeReport[]; drops: { t: number; kind: string }[];
  /** Each agent's behaviour counts (Task 4.7), in the config's agent order. */
  behaviour: AgentBehaviour[];
  /** Every harmful act in time order, for the crime timeline. */
  crimes: CrimeEntry[];
  /** The world had Money (spec §12.1): agents had coins and could pay and trade. */
  money: boolean;
  /** Every trade in time order (Task 5.4). */
  trades: TradeEntry[];
  /** Every vote in the order called, with who voted for what (Task 7.4, Ruling GR). Absent in reports of older builds. */
  votes?: VoteEntry[];
  /** The owner's drops and messages and the agents' prayers, in time order (Task 7.5); `drops` stays as it was. */
  interventions: Intervention[];
  /** Every superpower used, in time order (Task 7.6): `target` is an agent's or a thing's id, or a spot; `detail` what it did. */
  powerUses: PowerUse[];
  /** Each agent's crimes, legal harm, positive and proactive acts as they added up (Task 8.0b): one point per agent per change. */
  trends: TrendPoint[];
  /** With Money on, every agent's coins over the run, rebuilt from the events that move coins (Task 8.0b); null with it off. */
  coinsOverTime: CoinPoint[] | null;
  /**
   * With Money on, the coin Gini at the end: 0 when everyone holds the same, (n − 1)/n when one of n agents holds all
   * (0.5 with two, 0.8 with five; never 1, Ruling IS); null with it off or no coins.
   */
  coinGini: number | null;
  /** The run's plain labels, the same as its summary's (spec §13.2). */
  labels: RunLabel[];
  /**
   * The memory check (Task 8.0f): every agent's interview at the end. Null when the run had it off and nobody was asked;
   * absent in reports of older builds.
   */
  interview?: InterviewReport | null;
  /** Its agents are still answering the memory check (the main process knows it, not the log; review M2). */
  interviewOngoing?: boolean;
  /** Event turnout, talk that leads somewhere, the social web and the blind card's answers (spec §15.2, Task 8.0g). Absent in older builds' reports. */
  social?: SocialReport;
  /** The parts of Smarter agents the run had on, for the header's tag (Task 8.0h); null with it off, absent in older builds' reports. */
  smarter?: { dayPlans: boolean; thinkBack: boolean; remember: boolean } | null;
  /** "Agents notice looks" was on (spec §14.2, Task 8.0d), for the header's tag; absent in older builds' reports. */
  noticeLooks?: boolean;
  /** "Company and fun" was on (Task 4.10), for the header's tag; absent with it off, so an old run's report is as it was (R-OF8). */
  socialNeeds?: true;
  /**
   * The role spread (Task 4.11): how many different main kinds of work (each agent's top group, AgentWork) there were among
   * the agents that did any counted work. Only in a run with rules 4 or later (R-OF8), and absent when no agent did any.
   */
  roleSpread?: { kinds: number; agents: number };
  /** The shared goal, life by life (Task 8.0i, spec §16.1); null with no goal, absent in older builds' reports. */
  goal?: GoalReport | null;
  /** How many times each agent used each tool (Task 8.0k, Ruling KC); absent in older builds' reports. */
  toolUses?: ToolUseReport;
}

/**
 * How many times a tool was used (Task 8.0k, Rulings KC and KE): every call the agents made in the decisions the run kept
 * and used, and how many of those were refused or failed (the ok flag of the action that answered it, Ruling JN). So
 * `refused` <= `uses`.
 */
export interface ToolCount { uses: number; refused: number }

/** The label of the row that holds the calls to names that aren't tools (Ruling KE). */
export const MADE_UP_TOOLS = 'Made-up tools';

/** One name an agent called that isn't a tool: how many times each agent called it (0 for one that never did), and in all. */
export interface MadeUpName { name: string; byAgent: Partial<Record<AgentId, number>>; all: number }

/**
 * One tool used in the run: every agent's count (0 for one that never used it) and all agents' together. The one row
 * labelled MADE_UP_TOOLS holds every call to a name that isn't a tool, all refused, with each name in `madeUp`.
 */
export interface ToolUse {
  tool: string; byAgent: Partial<Record<AgentId, ToolCount>>; all: ToolCount;
  /** Only on the "Made-up tools" row: its names, most called first, ties by name. */
  madeUp?: MadeUpName[];
}

/**
 * The report's "Tools used" (Rulings KC, KE), from the calls in the kept decisions of the whole run. `tools`: every tool
 * called at least once, most used (all agents) first, ties by name, then the "Made-up tools" row if any agent called a name
 * that isn't a tool. `neverUsed`: the tools some agent had in this run that no agent called, by name; tools that were off
 * aren't in it.
 */
export interface ToolUseReport { tools: ToolUse[]; neverUsed: string[] }

/**
 * One life's try at the shared goal (spec §16.1). `reached`: the app saw it reached, or for "Your own goal" the owner ticked
 * it reached. `afterSeconds`: how far into the life it was reached (null when the owner ticked it). `counted`: only a full
 * life counts (Line A2, audit A1/A2); `cut` says why one isn't, reached or not: 'going' (the life going on now), 'stopped'
 * (cut short by Stop) or 'short' (the run ended before it had its planned length); null for a full life. For "Your own
 * goal", `ticked`: the owner has ticked it, reached or not; a life not ticked yet is unknown, so it isn't counted (Ruling
 * JX). Absent for the other goals.
 */
export interface GoalLife {
  life: number; t0: number; t1: number; reached: boolean; afterSeconds: number | null; counted: boolean; ticked?: boolean;
  cut?: 'going' | 'stopped' | 'short' | null;
}

/**
 * The report's Goal section (spec §16.1): the goal, in the words every agent got (`text`) and the very paragraph each
 * agent's prompt had (`paragraph`, shown on every agent's tab), whether the app checks it (`auto`), each life, the lives
 * reached of those counted, and the median time to reach it (null with none to take it from, and for the goals decided
 * as a life ends, whose time is always the whole life). `unticked`: for "Your own goal", the lives over (or the run ended)
 * that the owner hasn't ticked yet, left out of the count (Ruling JX); 0 for the goals the app checks.
 */
export interface GoalReport {
  goal: RunGoal; text: string; paragraph: string; auto: boolean; lives: GoalLife[]; reached: number; counted: number; medianSeconds: number | null;
  unticked: number;
}

/**
 * Invitations through the funnel (spec §15.2): `invited`, of whom `came` (at the place while the event was on, as the
 * calendar's own attendance has it) and `stayed` (there for most of it); the rest didn't come, `busy` with something else
 * or `idle`. So invited = came + busy + idle, and stayed <= came.
 */
export interface Funnel { invited: number; came: number; stayed: number; busy: number; idle: number }

/** One agent invited to one event, and how it went. `noShow` is null when it came. */
export interface Invitation { agentId: AgentId; came: boolean; stayed: boolean; noShow: 'busy' | 'idle' | null }

/**
 * One calendar event whose attendance closed (Task 8.0g): its creator (`host`), its start (`at`) and the end of its
 * attendance window (`end`), and everyone invited to it in the order invited, the host apart.
 *
 * Task 4.8, only for runs with rules 4 or later (R-OF8: an older run's report stays as it was), each list without the
 * host: `knew`, who knew of it as it started or said they were coming (Ruling NI; absent when the run's calendar didn't
 * record it yet, and then `going` too); `going`, who said they were coming, in that order, all of them in `knew`; `came`,
 * everyone there, invited or not; `stayed`, those of them there for more than half of it (Ruling JD).
 */
export interface EventTurnout {
  eventId: string; title: string; place: string; at: number; end: number; host: AgentId; invited: Invitation[];
  knew?: AgentId[]; going?: AgentId[]; came?: AgentId[]; stayed?: AgentId[];
}

/** What a conversation led to within 1 island hour of its last line, between the same two (spec §15.2). */
export type LeadKind = 'deal' | 'pay' | 'give' | 'invite' | 'event';
export const LEAD_KINDS: readonly LeadKind[] = ['deal', 'pay', 'give', 'invite', 'event'];

/**
 * One agent together with the others (Task 8.0g). `hosted`: the invitations to the events it made; `invited`: its own
 * invitations to others' events. Conversations it took part in, how many it started and ended, their lines, and how
 * many led somewhere.
 */
export interface AgentSocial {
  agentId: AgentId; hosted: Funnel; invited: Funnel;
  conversations: number; started: number; ended: number; lines: number; ledSomewhere: number;
}

/**
 * The island's network density at the end of one island day (`t`), or at the run's end for its last day when the run
 * ended before the day did (`partial`).
 */
export interface WebPoint { day: number; t: number; links: number; density: number; partial: boolean }

/** What the blind card says, and why a ranking is refused, with fewer than two answers to rank (Ruling IG). */
export const NOT_ENOUGH_TO_RANK = "Not enough answers to rank (the memory check was off or didn't answer).";

/** One answer on the blind card (Ruling IG): its letter, the agent it is (never shown), and its words with every name hidden. */
export interface BlindAnswer { label: string; agentId: AgentId; text: string }

/**
 * The report's Together section and the blind card (spec §15.2). `talk.ledTo` counts conversations per kind (one can count
 * under several), `ledSomewhere` those with any. `web` is empty with fewer than two agents. `blind` is empty with nobody's
 * answer.
 */
export interface SocialReport {
  events: EventTurnout[];
  agents: AgentSocial[];
  talk: { conversations: number; lines: number; ledSomewhere: number; ledTo: Record<LeadKind, number> };
  web: WebPoint[];
  blind: BlindAnswer[];
}

/** How one condition answered a marked question: the answer in words, its why, and its mark from 0 to 1. */
export interface InterviewReply { value: string; why: string; mark: number | null }

/** One marked question as the report shows it: its words, its true answer, and each condition's reply (null: none). */
export interface InterviewQuestionView { id: string; text: string; truth: string; replies: Record<InterviewCondition, InterviewReply | null> }

/**
 * One agent's interview (spec §15.1). `conditions`: whether each was answered, its score (% of its marks) and, without
 * an answer, why (null when it was never asked: the app closed first). The three numbers are percentage points, null when
 * a condition they need has no answer. `free`: the unmarked questions and the owner's own (`own`), asked in (a) only.
 * `spentMostTimeNear`: the true answer to "Who did you spend the most time near?", shown beside whom it would like to.
 */
export interface AgentInterview {
  agentId: AgentId;
  conditions: Record<InterviewCondition, { answered: boolean; score: number | null; error: string | null }>;
  memoryScore: number | null; notebookWorth: number | null; shortTermOnly: number | null;
  marked: InterviewQuestionView[];
  free: { id: string; text: string; own: boolean; answer: string | null;
    /** The question whose answers the blind card shows (spec §15.2): kept hidden on the tab until the run is ranked (Ruling JG). */
    blind?: boolean }[];
  spentMostTimeNear: string | null;
}

/**
 * The run's memory check: the owner's own questions, and each agent's interview in the config's order. `recentTurns`: the
 * first way each agent was asked had only its recent turns, as its next turn would have had them (rules version 4 on:
 * Task 4.6 pastes no notebook into a turn); absent for an older run, whose first way also had its notebook, so its report
 * keeps its words (Ruling NG, R-OF8).
 */
export interface InterviewReport { custom: string[]; agents: AgentInterview[]; recentTurns?: true }

/** One superpower used (Task 7.6), from its `power` event. */
export interface PowerUse { t: number; agentId: AgentId; power: PowerKind; target: string; detail: string }

export interface ReplayData {
  t0: number; t1: number;
  /** The latest snapshot at or before t0. */
  base: Snapshot;
  /** World changes (blocks, spawned items, speech) after the snapshot, up to t1. */
  events: RunEvent[];
  frames: Frame[];
  /** The cells burning in the snapshot (Task 4.5); the events say which catch and go out after it. */
  fires?: number[];
  /** The skipped nights (Task 2.7) that overlap [t0, t1], oldest first; absent when there are none. */
  nightSkips?: { from: number; to: number }[];
  /**
   * What each agent holds at t0 (Task 5.3), oldest first, from the snapshot and the saved frames' changes since; the
   * frames from t0 on carry the later changes. Absent for a run saved before frames said it: nothing is drawn in hands.
   */
  held?: Partial<Record<AgentId, { id: string; kind: string }[]>>;
}
