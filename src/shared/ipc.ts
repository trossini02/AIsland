import type { Estimate } from '../agents/pricing';
import type { ModelInfo, PricePerM } from './agentTypes';
import type { BlindState, GoalOption, ModelFilters, ModelRow, SavedRuns } from './behaviour';
import type { AgentId, ProviderId, RunConfig } from './config';
import type { Item, WorldObject } from './entities';
import type { Frame, RunMeta } from './events';
import type { FeedItem, LiveNotice, LiveState } from './live';
import type { Report, ReplayData } from './report';
import type { RunComparison } from '../run/experiments';
import type { DecisionView } from '../run/inspect';
import type { ToolInfo } from './toolCatalogue';
import type { WorldDelta } from '../sim/world';

/** The app's own settings. `welcomeSeen` (Task 8.1): the first-run welcome on Home was dismissed with "Got it". */
export interface AppSettings { ollamaUrl: string; welcomeSeen: boolean }
export const DEFAULT_SETTINGS: AppSettings = { ollamaUrl: 'http://127.0.0.1:11434', welcomeSeen: false };

/** Everything the live screen needs to draw a run from scratch. */
export interface WorldSync {
  config: RunConfig; meta: RunMeta; edits: [number, number][]; items: Item[]; objects: WorldObject[]; frame: Frame; live: LiveState;
  /** The cells burning now (Task 4.5), for the flames. */
  fires: number[];
}

/** A run folder that can't be opened, by its name, with the reason in plain words (bug check N7). */
export interface UnreadableRun { folder: string; reason: string }
/**
 * The run list in one read (final re-review N8): the runs that open, newest first, and the folders that don't. `example`: the
 * example run that comes with the app (launch UX pass, U-C2), listed apart and read-only; null or absent when there is none.
 */
export interface RunOverview { runs: RunMeta[]; unreadable: UnreadableRun[]; example?: RunMeta | null }

export interface PushEvents { live: LiveState; frame: Frame; delta: WorldDelta; feed: FeedItem }

/** One prayer in the owner's inbox (Task 7.5): `clock` is the island clock it came at ("Day 1, 14:30"). */
export interface InboxItem { id: string; t: number; clock: string; agentId: AgentId; text: string; answered: boolean }

export interface AislandApi {
  keys: {
    status(): Promise<Record<ProviderId, boolean>>;
    set(p: ProviderId, key: string): Promise<{ ok: boolean; error?: string }>;
    clear(p: ProviderId): Promise<void>;
    test(p: ProviderId): Promise<{ ok: boolean; message: string }>;
    /** Opens the provider's own page for making a key in the browser (audit P1-7); a fixed address per provider, in main. */
    openPage(p: ProviderId): Promise<void>;
  };
  settings: { get(): Promise<AppSettings>; set(s: Partial<AppSettings>): Promise<AppSettings> };
  models: {
    list(p: ProviderId): Promise<{ ok: boolean; models: ModelInfo[]; error?: string }>;
    /** The Models screen (Task 4.7): one row per model across every saved run that passes the filters. */
    compare(filters?: ModelFilters): Promise<ModelRow[]>;
    /** The goals the saved runs had (Task 8.0i, Ruling JQ), each once with its settings, for the Goal filter. */
    goals(): Promise<GoalOption[]>;
    /** How many saved runs the screen counts, and the newest ended one's Smarter agents setting, which it opens on (Ruling NP). */
    saved(): Promise<SavedRuns>;
  };
  prices: { getOpenAI(): Promise<Record<string, PricePerM>>; setOpenAI(table: Record<string, PricePerM>): Promise<void> };
  /** Line A2: the export for analysis, from the run list. */
  analysis: {
    /**
     * The runs `ids` (null: every run that has ended) as long-form CSVs with a codebook, in a new folder beside the runs
     * folder; refused, with the reason, for a run that can still go on.
     */
    exportRuns(ids: string[] | null): Promise<{ folder: string; runs: number }>;
    /** Opens the latest export's folder in the file manager. */
    showFolder(): Promise<void>;
  };
  estimate(cfg: RunConfig): Promise<Estimate>;
  /** The Tools step (Task 7.1): every tool for this setup, by group, with whether it exists here, why not, and its switch. */
  tools: { list(cfg: RunConfig): Promise<ToolInfo[]> };
  runs: {
    list(): Promise<RunMeta[]>;
    /** The run list in one read (final re-review N8): the runs, and each folder that can't be opened with the reason why. */
    overview(): Promise<RunOverview>;
    /** The run folders that can't be opened (a damaged or old meta or setup), by folder name (final review, Ruling KK item 6). */
    unreadable(): Promise<string[]>;
    active(): Promise<string | null>;
    start(cfg: RunConfig): Promise<{ ok: boolean; runId?: string; errors?: string[] }>;
    pause(id: string): Promise<void>;
    resume(id: string): Promise<void>;
    /**
     * Ends the run for good. `interviewing`: its agents are now answering the memory check's questions (Task 8.0f), and a
     * live push says when they are done; false when nobody is being asked.
     */
    stop(id: string): Promise<{ interviewing: boolean }>;
    /** Skips the memory check's questions of a run being interviewed (Ruling IZ): its report opens at once. */
    skipInterview(id: string): Promise<void>;
    setLimit(id: string, usd: number | null): Promise<void>;
    /** Drops an item of this kind at a spot on the live map (x east, y south, in metres); the message is for the UI. */
    drop(id: string, kind: string, x: number, y: number): Promise<{ ok: boolean; message: string }>;
    sync(id: string): Promise<WorldSync>;
    /** The island's notice board, newest first (small: the live screen's board tab reads it often). */
    notices(id: string): Promise<LiveNotice[]>;
    /**
     * The owner's words to one agent or to everyone (Task 7.5); `replyTo` names the prayer it answers. The message is for
     * the UI ("Sent to Red.", or why not).
     */
    message(id: string, to: AgentId | 'all', text: string, replyTo?: string | null): Promise<{ ok: boolean; message: string }>;
    /** Every prayer of the run, newest first (Task 7.5). */
    inbox(id: string): Promise<InboxItem[]>;
    report(id: string): Promise<Report>;
    /**
     * One decision for the inspector (Task 8.0a): that agent's latest at or before `t` (island seconds), with what it was
     * shown, what the model answered and how it was read. Null for a run or an agent the app doesn't know, or before its first.
     */
    inspect(id: string, agentId: string, t: number): Promise<DecisionView | null>;
    /**
     * Saves the owner's blind ranking of a run (spec §15.2): the agents on its blind card, most lifelike first. It replaces
     * the run's earlier one; refused (with the reason) for an order that isn't exactly those agents.
     */
    rank(id: string, order: AgentId[]): Promise<void>;
    /** A run's blind ranking: the owner's saved order (null when never ranked), and whether it saw the named answers first. */
    ranking(id: string): Promise<BlindState>;
    /** Shows a run's named answers before it was ranked, which ends its blind ranking for good (Ruling JG). */
    revealAnswers(id: string): Promise<void>;
    /**
     * The owner ticks one life of an ended run's "Your own goal" as reached or not (Task 8.0i); refused, with the reason, for
     * a run still going, another goal, or a life the run never had.
     */
    markGoal(id: string, life: number, reached: boolean): Promise<void>;
    /**
     * "Run again" (Task 8.0j, Ruling GL): the run's own setup, the same island seed and all, linked to it, for New run to
     * open filled in (or to start at once, unchanged).
     */
    setupFrom(id: string): Promise<RunConfig>;
    /** Two ended runs side by side (Task 8.0j, spec §16.4), the first given as A; refused, with the reason, for a run still going. */
    compare(a: string, b: string): Promise<RunComparison>;
    replay(id: string, t0: number, t1: number): Promise<ReplayData>;
    exportRun(id: string, format: 'json' | 'csv'): Promise<{ folder: string }>;
    showFolder(id: string): Promise<void>;
    /** Moves a run's folder to the system's bin (audit P1-6); refused, with the reason, for the open run. */
    delete(id: string): Promise<void>;
    /** Renames a run (audit P1-6): at most 60 characters; refused, with the reason, for the open run. */
    rename(id: string, name: string): Promise<void>;
  };
  devProviders(): Promise<ProviderId[]>;
  /** Listens to one push channel; `runId` is the run the push is about (final review I2), so a screen can drop another run's. */
  on<K extends keyof PushEvents>(channel: K, cb: (payload: PushEvents[K], runId: string) => void): () => void;
}

/** The only method paths the main process answers. */
export const API_METHODS = [
  'keys.status', 'keys.set', 'keys.clear', 'keys.test', 'keys.openPage',
  'settings.get', 'settings.set',
  'models.list', 'models.compare', 'models.goals', 'models.saved', 'prices.getOpenAI', 'prices.setOpenAI', 'estimate', 'tools.list',
  'runs.list', 'runs.overview', 'runs.unreadable', 'runs.active', 'runs.start', 'runs.pause', 'runs.resume', 'runs.stop', 'runs.skipInterview', 'runs.setLimit', 'runs.drop',
  'runs.sync', 'runs.notices', 'runs.message', 'runs.inbox', 'runs.report', 'runs.inspect', 'runs.rank', 'runs.ranking', 'runs.revealAnswers', 'runs.markGoal',
  'runs.setupFrom', 'runs.compare', 'runs.replay', 'runs.exportRun', 'runs.showFolder', 'runs.delete', 'runs.rename',
  'devProviders',
  'analysis.exportRuns', 'analysis.showFolder',
] as const;

export const PUSH_CHANNELS = ['live', 'frame', 'delta', 'feed'] as const satisfies readonly (keyof PushEvents)[];

type Fn = (...a: never[]) => unknown;
type PathsOf<T> = { [K in keyof T & string]: T[K] extends Fn ? K : `${K}.${keyof T[K] & string}` }[keyof T & string];
type ApiPath = PathsOf<Omit<AislandApi, 'on'>>;
type Listed = (typeof API_METHODS)[number];
/** Compile-time check: the allowlist is exactly the API's method paths. */
export const allowlistMatchesApi: [Exclude<ApiPath, Listed>, Exclude<Listed, ApiPath>] extends [never, never] ? true : never = true;
