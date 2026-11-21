import fs from 'node:fs';
import path from 'node:path';
import type { ModelInfo, PricePerM } from '../shared/agentTypes';
import { estimateRun, priceFor, type Estimate } from '../agents/pricing';
import { FakeProvider } from '../agents/providers/fake';
import { AnthropicProvider } from '../agents/providers/anthropic';
import { anthropicPrice } from '../agents/providers/anthropic-prices';
import { OpenAIProvider, priceOf } from '../agents/providers/openai';
import { OllamaProvider } from '../agents/providers/ollama';
import { OpenRouterProvider } from '../agents/providers/openrouter';
import { withKnownPrices } from '../agents/providers/priced';
import type { Provider } from '../agents/providers/types';
import type { BlindState, GoalOption, ModelFilters, ModelRow, SavedRuns } from '../shared/behaviour';
import { goalTitle, keyOf } from '../shared/goals';
import {
  NO_SAVE_POINT, OPENROUTER_PRICES_UNREAD, UNKNOWN_PRICE, UNKNOWN_PRICE_RESUME, normalizeRunConfig, resumable, validateRunConfig, withCurrentVersions,
  withoutThinkingBack,
  type AgentConfig, type AgentId, type ProviderId, type RunConfig,
} from '../shared/config';
import type { Frame, RunEvent, RunMeta } from '../shared/events';
import type { AppSettings, InboxItem, PushEvents, RunOverview, WorldSync } from '../shared/ipc';
import { PAUSE_MESSAGES, RealtimeDriver, RunController, type Driver } from '../run/controller';
import { compareRuns, diffConfigs, type ExperimentLink, type RunComparison, type RunSide } from '../run/experiments';
import { exportCsv, exportForAnalysis, exportJson } from '../run/export';
import { inspectDecision, type DecisionView } from '../run/inspect';
import { aggregateModels, savedRuns } from '../run/models';
import { getReplay, type ReplayData } from '../run/replay';
import { lifeBounds } from '../run/goalReport';
import { cleanEvents } from '../run/highlights';
import { computeReport } from '../run/report';
import { RunStore } from '../run/store';
import { shuffledSlots, unshuffledSlots } from '../shared/slots';
import { writeFileAtomic } from '../run/atomic';
import { INTERRUPTED, OLDER_APP, UNAVAILABLE, UNOPENED, unaskedEvents } from '../run/interview';
import { blindStateOf, readRankings, saveRanking, saveRevealed } from '../run/rankings';
import { cardAgents } from '../run/social';
import { loadSummaries, summaryOfStore, writeSummary } from '../run/summary';
import { blindRatings } from '../run/trueskill';
import { SimClock } from '../sim/clock';
import { OwnerChannel } from '../sim/owner';
import { withoutTreeCells, type World } from '../sim/world';
import { NOT_ENOUGH_TO_RANK, type Report } from '../shared/report';
import type { ToolInfo } from '../shared/toolCatalogue';
import { toolInfos } from '../sim/tools';
import type { LiveNotice } from '../shared/live';
import { redactedError } from '../shared/redact';
import { stripControlChars } from '../shared/text';
import { SUMMARY_FILE } from '../run/summary';
import { EXAMPLE_LOCKED, EXAMPLE_RUN_ID, linksTo } from '../shared/example';

const MODELS_TTL_MS = 60 * 60 * 1000;
/** The providers that charge for each answer; Ollama and the Demo models are free. */
const PAID: readonly ProviderId[] = ['openrouter', 'anthropic', 'openai'];
const ONE_AT_A_TIME = 'Stop the current run first.';
/** "Export for analysis" (Line A2): what it says when it can't. */
const EXPORT_STOP_FIRST = 'Stop the run first, then export it.';
const EXPORT_STILL_ANSWERING = 'The agents are still answering the questions. Export the run once they are done.';
const NOTHING_TO_EXPORT = 'There are no ended runs to export yet.';
const NO_EXPORT_YET = 'Nothing has been exported for analysis yet.';

/** What the owner reads when a run cannot start: a plain sentence, never the raw error (it may name a host or hold a secret). */
function startFailure(e: unknown): string {
  const text = e instanceof Error ? e.message : '';
  if (/fetch failed|ECONN|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|network|socket hang up/i.test(text)) {
    return 'The run could not start: a model service could not be reached. Check your internet connection (and that Ollama is running), then try again.';
  }
  if (/\b401\b|\b403\b|unauthori[sz]ed|forbidden|invalid api key/i.test(text)) {
    return 'The run could not start: a model service refused the key. Check it in Settings, then try again.';
  }
  return 'The run could not start. Try again, or pick another island or seed (details are in the log).';
}
const RUN_ENDED = "That run has ended, so it can't be continued.";
/** A paused run made with older rules (Task 0.2, R-OF8): this app's code can't go on from its save point, so it is refused. */
const OLDER_RUN = "This run was made with an older version of the app, so it can't be continued. Its replay and report still work, and Run again starts a new run like it.";
/** Stop could not save the run's end (review M1): plain words, never the raw error, which may name a local path. */
const STOP_FAILED = 'The run could not be stopped. Try again (details are in the log).';
/** Whether the run's end is saved: a meta that couldn't be written keeps what it said before (review M2). */
const savedAsStopped = (store: RunStore): boolean => store.meta.status === 'stopped';
/** A run folder's name: none of the characters a path or a Windows file name can't hold, so it can only name a folder. */
const FOLDER_NAME = /^[^\\/:*?"<>|\u0000-\u001f]+$/u;
/** A resume that failed partway (final review M7): plain words, never the raw error, which may name a local path. */
const RESUME_FAILED = 'The run could not continue. Try again (details are in the log).';
const NOT_FOUND = "Couldn't find that run.";
/** A run folder whose meta, setup or log can't be read (final review, Ruling KK item 6), named by its folder. */
const CANT_OPEN = (folder: string): string => `This run can't be opened. Its folder is ${folder}.`;
const UNREADABLE_SETUP = 'That run setup could not be read.';
const BAD_ORDER = "That order doesn't match this run's answers.";
const STILL_ANSWERING = 'The agents are still answering the questions. Rank them once they are done.';
const ANSWERS_SEEN = "You saw these answers with their names, so this run can't be ranked blind any more.";
const TICK_WHEN_ENDED = 'You can tick the lives once the run has ended.';
const NOT_YOUR_GOAL = 'Only "Your own goal" is ticked by you; the app checks this one itself.';
const NO_SUCH_LIFE = "That life isn't in this run.";
const SAME_RUN = 'Choose two different runs to compare.';
/** Delete and rename (audit P1-6): the open run is the controller's, so it is refused until it stops. */
const STOP_TO_DELETE = 'Stop this run before you delete it.';
const STOP_TO_RENAME = 'Stop this run before you rename it.';
/** A stopped run whose agents still answer the memory check is the app's until they are done (Task 8.0f). */
const ANSWERING_TO = (verb: 'Delete' | 'Rename'): string => `The agents are still answering the questions. ${verb} it once they are done.`;
/** A move to the bin that failed: plain words, never the raw error, which names a local path. */
const TRASH_FAILED = "The run couldn't be moved to the bin. Try again, or close any window that has its folder open.";
/** The run name's longest, as New run's name box allows (validateRunConfig refuses longer). */
const RUN_NAME_MAX = 60;
const NOT_ENDED = 'You can compare a run once it has ended.';
/** What a blind ranking reads of a log: the answers, and the resumes that tell which of them the run kept (review M2). */
const RANKED = ['interview', 'resumed'] as const;
/** What the inspector reads of a log: the decisions, the prompts sent, and the resumes that tell which decisions the run kept. */
const INSPECTED = ['decision', 'prompt', 'resumed'] as const;
/** How many runs' reports are kept worked out (reportOf). */
const REPORTS_KEPT = 4;

export interface RunManagerOptions {
  /** The folder that holds one sub-folder per run. */
  root: string;
  keys: { get(p: ProviderId): string | null };
  settings: () => AppSettings;
  /** Sends one push to the window, with the id of the run it is about (final review I2: a screen drops another run's). */
  push: <K extends keyof PushEvents>(channel: K, payload: PushEvents[K], runId: string) => void;
  driverFactory?: () => Driver;
  providerFactory?: (a: AgentConfig) => Provider;
  /** Island seconds per real second (tests and e2e only). */
  simSpeed?: number;
  /** Only true offers the Demo (fake) model; otherwise it is refused at start. */
  allowFake?: boolean;
  fetchFn?: typeof fetch;
  /** The owner's OpenAI price table (read on every call, so edits apply at once). */
  openaiPrices?: () => Record<string, PricePerM>;
  now?: () => number;
  /** Opens a folder in the file manager; returns an error text or ''. */
  openPath?: (p: string) => Promise<string>;
  /** Moves a folder to the system's bin (shell.trashItem); deleting a run never removes it for good (audit P1-6). */
  trashItem?: (p: string) => Promise<void>;
  /** Called with the agent's name each time one prays in the open run (Task 7.5): the gentle notification (notify.ts). */
  onPrayer?: (agentName: string) => void;
  /**
   * Where "Export for analysis" makes its folders (Line A2): beside the runs folder, never in it (the run list would show
   * one as a run it can't open). Default: an "exports" folder next to `root`.
   */
  exportsDir?: string;
  /**
   * The example run's own folder (launch UX pass, U-C2), named by its id (EXAMPLE_RUN_ID): read-only, listed apart from the
   * runs under `root`, and never written to. Left out, or with no run in it, there is no example run.
   */
  exampleDir?: string;
}

interface Current { id: string; store: RunStore; c: RunController; unsubscribe: () => void }

/**
 * Sets the `name` in a run's JSON file, if it has that file, written whole and flushed to the disk as config.json was made
 * (final review M2): a power cut, or a file Windows holds for a moment, never leaves it half written.
 */
function renameIn(file: string, name: string): void {
  if (!fs.existsSync(file)) return;
  const data = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileAtomic(file, JSON.stringify({ ...data, name }, null, file.endsWith('config.json') ? 2 : undefined), { durable: true });
}

/** A provider for a run that is only being looked at, never asked anything. */
const inert = (a: AgentConfig): Provider => ({
  id: a.provider,
  complete: () => Promise.reject(new Error('This run is not running.')),
  listModels: () => Promise.resolve([]),
});

const idleDriver: Driver = { start() {}, stop() {} };

function fullFrame(w: World): Frame {
  const r = (n: number) => Math.round(n * 100) / 100;
  return {
    t: w.t,
    agents: [...w.agents.values()].map((a): Frame['agents'][number] => [a.id, r(a.pos.x), r(a.pos.y), r(a.pos.h), r(a.facing), a.anim]),
    items: [...w.items.values()].map((i): Frame['items'][number] => [i.id, r(i.pos.x), r(i.pos.y), r(i.pos.h)]),
  };
}

/**
 * Owns the one active run, and everything stored about earlier runs. A run that has ended is no longer the active one,
 * even while its agents still answer the memory check's questions (Task 8.0f): it waits in `ending` until they are done,
 * then its summary is saved. Another run can start meanwhile, and quitting never waits for it (Ruling IB).
 */
export class RunManager {
  private current: Current | null = null;
  private readonly ending = new Map<string, Current>();
  /** The reports worked out last, oldest first, with what each was worked out from (reportOf). */
  private readonly reports = new Map<string, { key: string; report: Report }>();
  private ollama: { url: string; provider: OllamaProvider } | null = null;
  private openRouterModels: { at: number; models: ModelInfo[] } | null = null;

  constructor(private readonly opts: RunManagerOptions) {}

  // ---- the AislandApi.runs surface ------------------------------------------------------------

  list(): RunMeta[] { return RunStore.list(this.opts.root); }

  /**
   * The run list in one read of the runs folder (final re-review N8): the runs, and each folder that can't be opened by
   * name with the reason in plain words (bug check N7).
   */
  overview(): RunOverview {
    const { runs, broken } = RunStore.scan(this.opts.root);
    return { runs, unreadable: broken, example: this.exampleMeta() };
  }

  /**
   * The example run as the run list shows it (U-C2), or null when the app has none or it can't be opened: a damaged example
   * is simply not listed, never an unreadable row with a Delete.
   */
  exampleMeta(): RunMeta | null {
    const dir = this.exampleDir();
    if (!dir) return null;
    try {
      return RunStore.open(dir, { readOnly: true }).meta;   // never recovered in place (review M1)
    } catch (e) {
      console.error('Opening the example run failed:', redactedError(e));
      return null;
    }
  }

  /** The run folders that can't be opened (a damaged or old meta or setup), by folder name, for the run list to name. */
  unreadable(): string[] { return RunStore.scan(this.opts.root).unreadable; }

  active(): string | null { return this.current?.id ?? null; }

  start(setup: RunConfig): { ok: boolean; runId?: string; errors?: string[] } {
    if (this.current) return { ok: false, errors: [ONE_AT_A_TIME] };
    let cfg = setup;
    let errors: string[];
    try {
      // A setup that lacks a newer field gets its default, and it is made with this app's versions (Task 0.2: a "Run
      // again" of an older run too), so the link's "changed" compares the setup that is saved. Thinking back is retired
      // (Stage 2 Task 2.6): a new run never has it.
      // With "Shuffle agent slots" on, the models are moved between the slots here, once, from the island seed (R-I9).
      cfg = shuffledSlots(withoutThinkingBack(withCurrentVersions(normalizeRunConfig(setup))));
      errors = [...validateRunConfig(cfg), ...this.providerProblems(cfg)];
    } catch {
      errors = [UNREADABLE_SETUP];
    }
    if (errors.length) return { ok: false, errors };
    const unpriced = this.unpriced(cfg, cfg.spendingLimitUsd);
    if (unpriced.length) return { ok: false, errors: unpriced };
    const store = RunStore.create(this.opts.root, this.linked(cfg));
    try {
      this.launch(store, null);
    } catch (e) {
      // Whatever went wrong (the island, a provider), the owner is told and no half-made run is left behind.
      this.release(store.meta.id);
      fs.rmSync(store.dir, { recursive: true, force: true });
      console.error('Starting the run failed:', redactedError(e));
      return { ok: false, errors: [startFailure(e)] };
    }
    return { ok: true, runId: store.meta.id };
  }

  /**
   * "Run again" (spec §16.3, Ruling GL): the run's own setup, normalised, for New run to open filled in: the same agents,
   * prompts, island and island seed, length, resets, goal, tools and settings (Smarter agents and all), linked to the run.
   * Whether it changed is worked out when the new run starts.
   */
  setupFrom(id: string): RunConfig {
    const store = this.openStore(id);
    // The example run's content id goes in the link (review M6), so the new run is never paired with a later example.
    const { contentId } = store.meta;
    const parent: ExperimentLink = { runId: store.meta.id, changed: false, ...(typeof contentId === 'string' ? { contentId } : {}) };
    // As it was set up, before its slots were shuffled (R-I9): started, it shuffles the same way from the same seed.
    return { ...unshuffledSlots(store.config), parent };
  }

  /**
   * Any two saved runs side by side (spec §16.4, Ruling GM), `a` first: what changed, the goal success with the chance
   * test, and the behaviour per model. Only ended runs are compared (Ruling IQ), so the numbers don't move under the owner.
   */
  compare(a: string, b: string): RunComparison {
    if (a === b) throw new Error(SAME_RUN);
    const sides = [a, b].map((id): RunSide => {
      const store = this.readableStore(id);
      if (store.meta.status !== 'stopped' && store.meta.status !== 'finished') throw new Error(NOT_ENDED);
      return { summary: summaryOfStore(store), config: store.config };
    });
    return compareRuns(sides[0], sides[1]);
  }

  pause(id: string): void {
    if (this.current?.id === id) this.current.c.pause('user');
  }

  /**
   * Continues a paused run: the open one, or one from disk (its latest snapshot). Refused while a spending limit is set and
   * a paid model's price is unknown (final review C1): the limit the owner has set now, which the meta holds. Refused for a
   * run made with older rules (Task 0.2, R-OF8).
   */
  resume(id: string): void {
    if (this.current) {
      if (this.current.id !== id) throw new Error(ONE_AT_A_TIME);
      const unpriced = this.unpriced(this.current.store.config, this.limitOf(this.current.store), UNKNOWN_PRICE_RESUME)[0];
      if (unpriced) throw new Error(unpriced);
      try {
        this.current.c.resume();                        // one that can't be saved stays paused (final review M7)
      } catch (e) {
        console.error('Resuming the run failed:', redactedError(e));
        throw new Error(RESUME_FAILED);
      }
      return;
    }
    const store = this.openStore(id);
    if (store.meta.status === 'stopped' || store.meta.status === 'finished') throw new Error(RUN_ENDED);
    const snapshot = store.latestSnapshot();
    // An older run (R-OF8) never goes on, nor starts again from the beginning. One with no save point says so, as any other
    // does, so the run list still offers to stop it (fix round 1, I1).
    if (!resumable(store.config)) throw new Error(snapshot ? OLDER_RUN : NO_SAVE_POINT);
    const problem = this.providerProblems(store.config)[0] ?? this.unpriced(store.config, this.limitOf(store), UNKNOWN_PRICE_RESUME)[0];
    if (problem) throw new Error(problem);
    // One the app closed on while it was still being made (bug check N1) has nothing to lose: it starts from the beginning.
    if (!snapshot && !neverBegun(store)) throw new Error(NO_SAVE_POINT);
    const { pauseReason, pauseMessage } = store.meta;
    try {
      this.launch(store, snapshot);
    } catch (e) {
      // Nothing is left active (final review M7): the run stays paused as it was, so Resume can be pressed again.
      console.error('Resuming the run failed:', redactedError(e));
      try {
        store.updateMeta({ status: 'paused', pauseReason, pauseMessage });
      } catch (again) {
        console.error('Keeping the run paused failed:', redactedError(again));
      }
      throw new Error(RESUME_FAILED);
    }
  }

  /**
   * Stops a run for good, and says whether its agents are now being interviewed (Task 8.0f): only then does the Live screen
   * wait for a live push saying they are done before it opens the report. The open run stops at once, and is interviewed
   * when it asks for it. A paused run that isn't open (the app restarted) is opened from its latest snapshot, never ticked,
   * and stopped and interviewed the same way, but only when that snapshot is current (Ruling JB): a crash-interrupted run's
   * is older than its log (by time, or by what was written after it at its own time: H1), and stopping from it would
   * rewind the run. Any run that can't be asked that way is just marked
   * stopped where its log ends (Ruling IB: it always ends; the meta's run time never goes back), and with the check on,
   * each agent's interview says why nobody was asked (review M2). A run made with older rules is never opened (Task 0.2,
   * R-OF8): this app can't go on from its save point.
   */
  stop(id: string): { interviewing: boolean } {
    if (this.current?.id === id) {
      const { c, store } = this.current;
      c.stop().catch((error: unknown) => console.error('Stopping the run failed:', error));
      if (!savedAsStopped(store)) throw new Error(STOP_FAILED);  // its end couldn't be saved (review M1)
      return { interviewing: c.liveState().interviewing === true };      // stop() ended the run before its first await
    }
    if (this.ending.has(id)) return { interviewing: true };
    const store = this.openStore(id);
    if (store.meta.status !== 'paused' && store.meta.status !== 'running') return { interviewing: false };
    const endT = Math.max(store.meta.simSeconds, store.lastEventT() ?? 0);
    let unasked: string | null = null;
    if (store.config.interview.atEnd) {
      const snapshot = store.latestSnapshot();
      const crashed = store.meta.status === 'running' || store.meta.pauseReason === 'crash_resume';
      if (!resumable(store.config)) unasked = OLDER_APP;
      else if (this.providerProblems(store.config).length > 0) unasked = UNAVAILABLE;
      else if (!snapshot) unasked = UNOPENED;
      else if (crashed && (snapshot.t < endT - 1e-6 || store.writtenSince(snapshot))) unasked = INTERRUPTED;
      else {
        let c: RunController | null = null;
        try {
          c = this.open(store, snapshot, idleDriver).c;
        } catch (e) {
          console.error('Opening the run to ask its agents failed:', redactedError(e));   // it is stopped as before, unasked
          unasked = UNOPENED;
        }
        if (c) {
          c.stop().catch((error: unknown) => console.error('Stopping the run failed:', error));
          if (!savedAsStopped(store)) throw new Error(STOP_FAILED);   // its end couldn't be saved (review M1)
          return { interviewing: c.liveState().interviewing === true };
        }
      }
    }
    // The clock where it ends too (bug check N2): the meta's may be from before a resume.
    const clockLabel = new SimClock(store.config.dayLengthMinutes * 60).label(endT);
    try {
      store.updateMeta({ status: 'stopped', pauseReason: null, pauseMessage: null, simSeconds: endT, clockLabel });
      store.append({ t: endT, type: 'stopped' });
      if (unasked) for (const e of unaskedEvents(store.config.agents.map((a) => a.id), unasked)) store.append({ t: endT, ...e } as RunEvent);
      store.flush();
    } catch (e) {
      console.error('Stopping the run failed:', redactedError(e));
      throw new Error(STOP_FAILED);                     // plain words, never the raw error with a local path (review M1)
    }
    this.saveSummary(store);
    return { interviewing: false };
  }

  /** The owner skips the memory check's questions (Ruling IZ): the run's interview ends at once. Any other run: nothing happens. */
  skipInterview(id: string): void {
    this.opened(id)?.c.skipInterview();
  }

  /** The owner drops an item onto the island. Only the run that is open can take it. */
  drop(id: string, kind: string, x: number, y: number): { ok: boolean; message: string } {
    if (this.current?.id !== id) return { ok: false, message: 'That run is not open.' };
    return this.current.c.dropItem(kind, x, y);
  }

  /**
   * The owner's words to one agent or to everyone (Task 7.5). Only the open run can take them; one that has ended says so,
   * as the run itself would.
   */
  message(id: string, to: AgentId | 'all', text: string, replyTo: string | null = null): { ok: boolean; message: string } {
    if (this.current?.id === id) return this.current.c.sendMessage(to, text, replyTo);
    const { status } = this.openStore(id).meta;
    return { ok: false, message: status === 'stopped' || status === 'finished' ? 'This run is over.' : 'That run is not open.' };
  }

  /**
   * The run's prayers, newest first: the open run's, or an idle one's as its latest snapshot has them. An idle run's are
   * read from the snapshot's owner part alone, never rebuilding its island (the Live screen's inbox reads this often).
   */
  inbox(id: string): InboxItem[] {
    if (this.current?.id === id) return this.current.c.inbox();
    const store = this.openStore(id);
    const snapshot = store.latestSnapshot();
    if (!snapshot) throw new Error(NO_SAVE_POINT);
    const owner = new OwnerChannel();
    owner.restore(snapshot.extra.owner);
    const clock = new SimClock(store.config.dayLengthMinutes * 60);     // the island's own clock (World builds it so)
    return owner.inbox((t) => clock.label(t));
  }

  /** The open run's limit (one whose agents are still answering the memory check too, final review M6), or a saved one's. */
  setLimit(id: string, usd: number | null): void {
    this.refuseExample(id);
    const open = this.opened(id);
    if (open) open.c.setSpendingLimit(usd);
    else this.openStore(id).updateMeta({ spendingLimitUsd: usd });
  }

  sync(id: string): WorldSync {
    const { store, c } = this.controllerFor(id);
    const w = c.world;
    return {
      config: store.config, meta: store.meta, edits: [...w.edits.entries()], items: [...w.items.values()],
      objects: [...w.objects.values()].map(withoutTreeCells), frame: fullFrame(w), live: c.liveState(), fires: c.burningCells(),
    };
  }

  /** Only the notice board: the live screen's board tab asks for it often, so it carries none of the world. */
  notices(id: string): LiveNotice[] {
    return this.controllerFor(id).c.notices();
  }

  /**
   * The run's report; one whose agents are still answering the memory check says so (review M2). A run whose files can't be
   * read, or whose log holds something the report can't work out, is named by its folder in plain words, never with the
   * raw error (final review, Ruling KK item 6).
   */
  report(id: string): Report {
    const store = this.readableStore(id);
    let report: Report;
    try {
      report = this.reportOf(store);
    } catch (e) {
      console.error('Working out a report failed:', id, redactedError(e));
      throw new Error(CANT_OPEN(id));
    }
    return this.ending.has(id) ? { ...report, interviewOngoing: true } : report;
  }

  /**
   * The run's report as it was worked out last, when nothing it is worked out from has changed since: the log's length and
   * last write, the meta and the setup (final review I1: a week-long run's takes many seconds). The latest few are kept.
   */
  private reportOf(store: RunStore): Report {
    const log = path.join(store.dir, 'events.jsonl');
    const stat = fs.existsSync(log) ? fs.statSync(log) : null;
    const key = JSON.stringify([stat?.size ?? null, stat?.mtimeMs ?? null, store.meta, store.config]);
    const cached = this.reports.get(store.meta.id);
    this.reports.delete(store.meta.id);
    const report = cached?.key === key ? cached.report : computeReport(store.meta, store.config, store.readEvents());
    this.reports.set(store.meta.id, { key, report });
    for (const old of this.reports.keys()) if (this.reports.size > REPORTS_KEPT) this.reports.delete(old);
    return report;
  }

  /**
   * One decision for the inspector (Task 8.0a): the agent's latest at or before `t`, read from the run's log as written
   * (the open run's buffered events are flushed first). Null for a run or an agent the app doesn't know: an inspect never
   * throws for those.
   */
  inspect(id: string, agentId: string, t: number): DecisionView | null {
    let store: RunStore;
    try {
      store = this.readableStore(id);
    } catch (e) {
      if (e instanceof Error && e.message === NOT_FOUND) return null;
      throw e;
    }
    const agent = store.config.agents.find((a) => a.id === agentId);
    if (!agent) return null;
    // Only that agent's decisions and prompts are parsed (final review I1): the others' are most of a long log.
    return inspectDecision(store.readEvents(INSPECTED, { where: (e) => e.agentId === agent.id }), store.config, agent.id, t);
  }

  /**
   * Saves the owner's blind ranking of a run (spec §15.2): `order` is every agent the blind card showed (Ruling IG), most
   * lifelike first, the card's agents read from the cleaned log as the report reads them (review M2). It replaces the run's
   * earlier one (Ruling IH). Refused while its agents are still answering, once the owner saw the named answers (Ruling
   * JG), with fewer than two answers, or for an order that isn't exactly the agents shown.
   */
  rank(id: string, order: AgentId[]): void {
    if (this.ending.has(id)) throw new Error(STILL_ANSWERING);
    const store = this.readableStore(id);
    if (this.ranking(store.meta.id).revealed) throw new Error(ANSWERS_SEEN);
    const shown = cardAgents(store.readEvents(RANKED), store.config, store.meta.id);
    if (shown.length < 2) throw new Error(NOT_ENOUGH_TO_RANK);
    if (order.length !== shown.length || new Set(order).size !== order.length || !order.every((a) => shown.includes(a))) throw new Error(BAD_ORDER);
    // The example run's ranking is kept for this session only (U-C2): nothing is written, and Models never counts it.
    if (this.isExample(id)) { this.exampleBlind = { order: [...order], revealed: this.exampleBlind.revealed }; return; }
    saveRanking(this.opts.root, { runId: store.meta.id, order });
  }

  /** The example run's blind ranking, for this session only (U-C2). */
  private exampleBlind: BlindState = { order: null, revealed: false };

  /** A run's blind ranking: the order the owner saved (null when never ranked), and whether it saw the named answers first. */
  ranking(id: string): BlindState {
    if (this.isExample(id)) return { order: this.exampleBlind.order ? [...this.exampleBlind.order] : null, revealed: this.exampleBlind.revealed };
    return blindStateOf(this.opts.root, id);
  }

  /**
   * The owner chose to see a run's named answers before ranking it (Ruling JG): that ends its blind ranking for good. A run
   * already ranked shows them anyway, so nothing is recorded for it.
   */
  revealAnswers(id: string): void {
    const runId = this.openStore(id).meta.id;
    if (this.isExample(id)) {                           // for this session only (U-C2)
      if (this.exampleBlind.order === null) this.exampleBlind = { order: null, revealed: true };
      return;
    }
    if (blindStateOf(this.opts.root, runId).order === null) saveRevealed(this.opts.root, runId);
  }

  /**
   * The owner ticks one life of "Your own goal" as reached or not (Task 8.0i, spec §16.1), once the run has ended: a `goal`
   * event stamped with that life's end, so no later stretch can take it in, and the latest for a life counts. The summary
   * follows at once (while the agents still answer the memory check, it is saved when they are done, as it always is).
   */
  markGoal(id: string, life: number, reached: boolean): void {
    this.refuseExample(id);
    const store = this.readableStore(id);
    const { status } = store.meta;
    if (status !== 'stopped' && status !== 'finished') throw new Error(TICK_WHEN_ENDED);
    if (store.config.goal?.id !== 'custom') throw new Error(NOT_YOUR_GOAL);
    const lives = lifeBounds(cleanEvents(store.readEvents(['life_started', 'resumed'])));
    const at = lives.findIndex((l) => l.life === life);
    if (at < 0) throw new Error(NO_SUCH_LIFE);
    const end = at + 1 < lives.length ? lives[at + 1].t0 : store.meta.simSeconds;
    store.append({ t: end, type: 'goal', life, action: 'owner_mark', reached });
    store.flush();
    if (!this.ending.has(store.meta.id)) this.saveSummary(store);
  }

  replay(id: string, t0: number, t1: number): ReplayData {
    return getReplay(this.readableStore(id), t0, t1);
  }

  exportRun(id: string, format: 'json' | 'csv'): { folder: string } {
    const store = this.readableStore(id);
    // The example run's folder is the app's own and never written to (U-C2): its export goes beside the runs folder.
    const folder = this.isExample(id) ? this.exampleExportDir() : path.join(store.dir, 'export');
    if (format === 'json') exportJson(store, folder);
    else exportCsv(store, folder);
    return { folder };
  }

  /** The folder of the latest "Export for analysis", for "Show folder". */
  private lastAnalysis: string | null = null;

  /**
   * "Export for analysis" (Line A2): the runs `ids` (the run list's ticked ones), or with null every run that has ended,
   * in one new folder of long-form CSVs with the codebook (run/export.ts exportForAnalysis), beside the runs folder. A run
   * that can go on (the open one) or whose agents still answer the memory check is refused: its numbers still move.
   */
  exportForAnalysis(ids: readonly string[] | null): { folder: string; runs: number } {
    const chosen = ids ?? RunStore.list(this.opts.root).filter((r) => r.status === 'stopped' || r.status === 'finished').map((r) => r.id)
      .filter((id) => !this.ending.has(id));
    if (chosen.length === 0) throw new Error(NOTHING_TO_EXPORT);
    const stores = chosen.map((id) => {
      if (this.current?.id === id) throw new Error(EXPORT_STOP_FIRST);
      if (this.ending.has(id)) throw new Error(EXPORT_STILL_ANSWERING);
      return this.readableStore(id);
    });
    const dir = this.opts.exportsDir ?? path.join(path.dirname(this.opts.root), 'exports');
    const d = new Date(this.opts.now?.() ?? Date.now());
    const two = (n: number): string => String(n).padStart(2, '0');
    const base = `analysis-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}${two(d.getSeconds())}`;
    let folder = path.join(dir, base);
    for (let n = 2; fs.existsSync(folder); n++) folder = path.join(dir, `${base}-${n}`);
    exportForAnalysis(stores, folder);
    this.lastAnalysis = folder;
    return { folder, runs: stores.length };
  }

  /** Opens the latest "Export for analysis" folder in the file manager. */
  async showAnalysisFolder(): Promise<void> {
    if (this.lastAnalysis === null) throw new Error(NO_EXPORT_YET);
    const failure = await this.opts.openPath?.(this.lastAnalysis);
    if (failure) throw new Error("Couldn't open the export's folder.");
  }

  async showFolder(id: string): Promise<void> {
    let dir = this.openStore(id).dir;
    if (this.isExample(id) && fs.existsSync(this.exampleExportDir())) dir = this.exampleExportDir();   // where its export went
    const failure = await this.opts.openPath?.(dir);
    if (failure) throw new Error("Couldn't open the run's folder.");
  }

  /**
   * Deletes a run (audit P1-6): its whole folder goes to the system's bin, from where the owner can still bring it back. The
   * open run is refused until it stops; a folder that can't be opened as a run can still go.
   */
  async deleteRun(id: string): Promise<void> {
    this.refuseExample(id);
    const dir = this.runDir(id);
    if (this.ending.has(id)) throw new Error(ANSWERING_TO('Delete'));
    if (this.opened(id)) throw new Error(STOP_TO_DELETE);
    if (!this.opts.trashItem) throw new Error(TRASH_FAILED);
    try {
      await this.opts.trashItem(dir);
    } catch (e) {
      console.error('Moving a run to the bin failed:', id, redactedError(e));
      throw new Error(TRASH_FAILED);
    }
  }

  /**
   * Renames a run (audit P1-6): the run list, its report, its saved summary and its setup (so "Run again" starts from the
   * new name) all take it. Its folder keeps its name: that is the run's id. The open run is refused until it stops.
   */
  renameRun(id: string, raw: string): void {
    if (typeof raw !== 'string') throw new Error('Give the run a name.');
    const name = raw.trim();
    if (name === '') throw new Error('Give the run a name.');
    if (stripControlChars(name) !== name) throw new Error("Names can't contain line breaks.");
    if (name.length > RUN_NAME_MAX) throw new Error(`Keep the run name to ${RUN_NAME_MAX} characters or fewer.`);
    this.refuseExample(id);
    this.runDir(id);
    if (this.ending.has(id)) throw new Error(ANSWERING_TO('Rename'));
    if (this.opened(id)) throw new Error(STOP_TO_RENAME);
    const store = this.openStore(id);
    // Its files first, the meta last (final review M2): one that fails part way leaves the run list's name as it was.
    for (const file of ['config.json', SUMMARY_FILE]) renameIn(path.join(store.dir, file), name);
    store.updateMeta({ name });
  }

  // ---- models and prices ------------------------------------------------------------------------

  /**
   * The Models screen: every saved run (the active one with its latest events) merged per model (Task 4.7), with each
   * model's rating from the owner's blind rankings (Task 8.0g), its agents' models read from the runs' metas.
   */
  compareModels(filters: ModelFilters): ModelRow[] {
    this.current?.store.flush();
    const metas = new Map(RunStore.list(this.opts.root).map((m) => [m.id, m]));
    const blind = blindRatings(readRankings(this.opts.root), (runId, agentId) => metas.get(runId)?.agents.find((a) => a.id === agentId)?.model ?? null);
    return aggregateModels(loadSummaries(this.opts.root), filters, blind);
  }

  /**
   * The saved runs as the Models screen counts them (Ruling NP): how many, and whether the newest one that has ended (stopped
   * or finished, or paused with older rules, so it can never go on: H1) had Smarter agents on, so the screen opens on that
   * setting.
   */
  savedRuns(): SavedRuns {
    this.current?.store.flush();
    const status = new Map(RunStore.list(this.opts.root).map((m) => [m.id, m.status]));
    const ended = (id: string): boolean => {
      const s = status.get(id);
      if (s !== 'paused') return s === 'stopped' || s === 'finished';
      try {
        return !resumable(this.openStore(id).config);
      } catch {
        return false;                                   // one that can't be opened can't tell: not ended
      }
    };
    return savedRuns(loadSummaries(this.opts.root), ended);
  }

  /**
   * The goals the saved runs had, each once, newest first, named with their settings (Task 8.0i, Ruling JQ): what the
   * Models screen's Goal filter lists. Runs without a goal have none.
   */
  modelGoals(): GoalOption[] {
    this.current?.store.flush();
    const seen = new Map<string, GoalOption>();
    for (const s of loadSummaries(this.opts.root)) {
      if (!s.goal) continue;
      const key = keyOf(s.goal);
      if (!seen.has(key)) seen.set(key, { key, title: goalTitle(s.goal) });
    }
    return [...seen.values()];
  }

  async listModels(p: ProviderId): Promise<{ ok: boolean; models: ModelInfo[]; error?: string }> {
    try {
      if (p === 'openrouter') return { ok: true, models: await this.openRouterList() };
      if (p === 'ollama') return { ok: true, models: await this.ollamaProvider().listModels() };
      if (p === 'anthropic') {
        if (!this.opts.keys.get('anthropic')) return { ok: false, models: [], error: 'Add your Anthropic key in Settings first.' };
        return { ok: true, models: await this.anthropicProvider().listModels() };
      }
      if (p === 'openai') {
        if (!this.opts.keys.get('openai')) return { ok: false, models: [], error: 'Add your OpenAI key in Settings first.' };
        return { ok: true, models: await this.openaiProvider().listModels() };
      }
      if (p === 'fake') {
        if (this.opts.allowFake !== true) return { ok: false, models: [], error: "The demo model isn't available." };
        return { ok: true, models: await new FakeProvider().listModels() };
      }
      return { ok: false, models: [], error: "This provider isn't available yet." };
    } catch (e) {
      return { ok: false, models: [], error: e instanceof Error && e.message ? e.message : "Couldn't load the model list." };
    }
  }

  /**
   * The Tools step's list for a setup (Task 7.1); a setup without the newer fields is read as `start` reads it. One that
   * can't be read at all is refused in plain words, as `start` refuses it, never with the raw error.
   */
  listTools(cfg: RunConfig): ToolInfo[] {
    try {
      return toolInfos(withCurrentVersions(normalizeRunConfig(cfg)));   // as the run will be made ("Run again" of an old run)
    } catch {
      throw new Error(UNREADABLE_SETUP);
    }
  }

  /**
   * Reads what start and resume need to know a model's price (final review C1): OpenRouter's price list, when the setup
   * has an OpenRouter agent and its key is saved (without one, start says so first). A failure leaves the price unknown.
   */
  async loadPrices(cfg: RunConfig): Promise<void> {
    const agents: unknown = (cfg as { agents?: unknown } | null)?.agents;
    if (!Array.isArray(agents) || !agents.some((a) => (a as AgentConfig | null)?.provider === 'openrouter')) return;
    if (!this.opts.keys.get('openrouter')) return;
    await this.listModels('openrouter');
  }

  /**
   * The same for a saved run before it resumes or stops; one that can't be read is left for resume or stop to refuse.
   * Stop reads the list only for a run that isn't open and has a limit (final re-review 2, M1): the open run's calls and
   * its price check use the list it already has, and with no limit no price is needed, so Stop never waits on it then.
   */
  async loadPricesOf(id: string, purpose: 'resume' | 'stop' = 'resume'): Promise<void> {
    let store: RunStore;
    try {
      store = this.openStore(id);
    } catch {
      return;
    }
    if (purpose === 'stop' && (this.opened(id) || this.limitOf(store) === null)) return;
    await this.loadPrices(store.config);
  }

  async estimate(cfg: RunConfig): Promise<Estimate> {
    const openRouter = cfg.agents.some((a) => a.provider === 'openrouter');
    if (openRouter) await this.listModels('openrouter');   // a failure just leaves prices unknown
    const est = this.estimateNow(cfg);
    // Not read at all is said as that, as Start says it (final fix report): not as models with no price.
    return openRouter && this.openRouterModels === null ? { ...est, pricesUnread: true } : est;
  }

  // ---- lifecycle --------------------------------------------------------------------------------

  /**
   * Runs left "running" on disk (a crash, a power cut) become paused, ready to resume; so do runs the app closed on while
   * they were still being made, paused with no reason (bug check N1), which resume from the beginning. One that can't be
   * read or written is logged and left as it is: the app still opens (review M3).
   */
  markCrashedRunsPaused(): void {
    const message = PAUSE_MESSAGES.crash_resume;
    for (const meta of this.list()) {
      const cutOff = meta.status === 'running' || (meta.status === 'paused' && meta.pauseReason === null);
      if (!cutOff || meta.id === this.current?.id) continue;
      try {
        // Paused and resumable, and meanwhile marked ended by a crash at its last save (Line A1), with a `paused` event.
        RunStore.open(path.join(this.opts.root, meta.id)).markCrashed(message);
      } catch (e) {
        console.error('Marking a crashed run paused failed:', meta.id, redactedError(e));
      }
    }
  }

  isRunning(): boolean { return this.current?.c.status === 'running'; }

  /**
   * Stops a run that is going, with a snapshot: quitting the app. It asks no interview questions (Ruling IB), so nothing
   * waits on them and no call is cut off unpaid-for. A paused run already has its snapshot and stays resumable.
   */
  async stopAll(): Promise<void> {
    if (this.current?.c.status === 'running') await this.current.c.stop({ interview: false, reason: 'app_closed' });
  }

  /** The controller of the active run (tests and the tray read it). */
  activeController(): RunController | null { return this.current?.c ?? null; }

  // ---- internals --------------------------------------------------------------------------------

  /** The active run's controller, an ending one's, or one rebuilt from an idle run's latest snapshot (it never ticks). */
  private controllerFor(id: string): { store: RunStore; c: RunController } {
    const open = this.opened(id);
    if (open) return { store: open.store, c: open.c };
    const store = this.openStore(id);
    const snapshot = store.latestSnapshot();
    if (!snapshot) throw new Error(NO_SAVE_POINT);
    try {
      return { store, c: new RunController(store.config, { store, providerFor: inert, driver: idleDriver, snapshot }) };
    } catch (e) {
      console.error('Rebuilding a run from its save point failed:', id, redactedError(e));
      throw new Error(CANT_OPEN(id));                   // plain words, never the raw error (bug check N6)
    }
  }

  /** The run whose controller is open: the active one, or one that has ended and is still being interviewed. */
  private opened(id: string): Current | null {
    return this.current?.id === id ? this.current : this.ending.get(id) ?? null;
  }

  /** Opens the run and starts it as the active one. One that fails to start is let go, its clock stopped (final review M7). */
  private launch(store: RunStore, snapshot: ReturnType<RunStore['latestSnapshot']>): void {
    const driver = (this.opts.driverFactory ?? (() => new RealtimeDriver(this.opts.simSpeed ?? 1)))();
    const run = this.open(store, snapshot, driver);
    this.current = run;
    try {
      run.c.start();
    } catch (e) {
      driver.stop();
      this.release(run.id);
      throw e;
    }
  }

  /** A controller for the run, listened to: its pushes go to the window, and once it has ended (and been interviewed) its summary is saved. */
  private open(store: RunStore, snapshot: ReturnType<RunStore['latestSnapshot']>, driver: Driver): Current {
    const cfg = store.config;
    // One provider per kind for this run, shared by its agents: what a provider learns about a model (an answer
    // format it refused) holds for every agent on that model, and a new run starts fresh.
    const shared = new Map<AgentConfig['provider'], Provider>();
    // A paid reply that comes back with no cost is priced from the model's known price (final review C1).
    const providerFor = (a: AgentConfig): Provider => {
      let p = shared.get(a.provider);
      if (!p) shared.set(a.provider, (p = withKnownPrices(this.providerFor(a), (model) => this.priceOf(a.provider, model))));
      return p;
    };
    const est = this.estimateNow(cfg);
    const c = new RunController(cfg, {
      store, snapshot, providerFor, driver,
      estimateMidUsd: liveEstimate(est), onPrayer: this.opts.onPrayer,
      // Read when the memory check is asked (Ruling KM): Stop never pays an unknown price under a limit.
      priceUnknown: (a) => PAID.includes(a.provider) && this.priceOf(a.provider, a.model) === null,
    });
    const run: Current = { id: store.meta.id, store, c, unsubscribe: () => {} };
    run.unsubscribe = c.on((e) => {
      if (e.type === 'live') {
        this.opts.push('live', e.state, run.id);
        if (e.state.status === 'stopped' || e.state.status === 'finished') this.ended(run, e.state.interviewing === true);
      } else if (e.type === 'frame') this.opts.push('frame', e.frame, run.id);
      else if (e.type === 'delta') this.opts.push('delta', e.delta, run.id);
      else this.opts.push('feed', e.item, run.id);
    });
    return run;
  }

  /**
   * A run has ended: it is no longer the active one. While its agents are interviewed it waits in `ending`; once they are
   * done, its summary is saved (the controller has flushed its events and meta by now) and it is let go.
   */
  private ended(run: Current, interviewing: boolean): void {
    if (this.current === run) this.current = null;
    if (interviewing) {
      this.ending.set(run.id, run);
      return;
    }
    this.ending.delete(run.id);
    this.saveSummary(run.store);
    run.unsubscribe();
  }

  /** Writes the ended run's summary.json. A failure is logged and never stops the run from ending (the Models screen rebuilds it). */
  private saveSummary(store: RunStore): void {
    try {
      writeSummary(store);
    } catch (e) {
      console.error('Saving the run summary failed:', redactedError(e));
    }
  }

  /**
   * A setup made with "Run again" keeps its link, marked changed when it differs in any way from the run it came from
   * (Ruling IQ), whatever the renderer said. A first run that can't be read any more can't be shown to be the same, nor
   * can an example run other than the one the setup was made from (review M6: a setup kept in New run across an update
   * that shipped another example); the link keeps the content id it was made with.
   */
  private linked(cfg: RunConfig): RunConfig {
    if (!cfg.parent) return cfg;
    const { runId, contentId } = cfg.parent;
    let changed = true;
    try {
      const first = this.openStore(runId);
      if (linksTo(cfg.parent, first.meta)) changed = diffConfigs(first.config, cfg).length > 0;
    } catch (e) {
      if (!(e instanceof Error && e.message === NOT_FOUND)) console.error('Reading the first run of a pair failed:', redactedError(e));
    }
    return { ...cfg, parent: { runId, changed, ...(contentId !== undefined ? { contentId } : {}) } };
  }

  /** The example run's folder (U-C2), when the app has one: a folder named by its id, with a meta in it. */
  private exampleDir(): string | null {
    const dir = this.opts.exampleDir;
    if (!dir || path.basename(dir) !== EXAMPLE_RUN_ID || !fs.existsSync(path.join(dir, 'meta.json'))) return null;
    return dir;
  }

  private isExample(id: string): boolean {
    return id === EXAMPLE_RUN_ID && this.exampleDir() !== null;
  }

  /** Where the example run's own export goes (U-C2): beside the runs folder, as the exports for analysis do. */
  private exampleExportDir(): string {
    return path.join(this.opts.exportsDir ?? path.join(path.dirname(this.opts.root), 'exports'), EXAMPLE_RUN_ID);
  }

  /** The example run is read-only (U-C2): anything that would change it is refused, in plain words. */
  private refuseExample(id: string): void {
    if (this.isExample(id)) throw new Error(EXAMPLE_LOCKED);
  }

  private release(id: string): void {
    if (this.current?.id !== id) return;
    this.current.unsubscribe();
    this.current = null;
  }

  /** The store of an open run (its buffers are flushed first), or one read from disk. */
  private readableStore(id: string): RunStore {
    const store = this.openStore(id);
    if (this.opened(id)) store.flush();
    return store;
  }

  /**
   * The folder of a run named by the renderer, or NOT_FOUND. An id is a folder name, nothing more: any letters and spaces (bug
   * check N5), but no path, and that folder's name exactly: Windows would also find it in other letters, which is not the run
   * (review M3).
   */
  private runDir(id: string): string {
    const example = this.isExample(id) ? this.exampleDir() : null;
    if (example) return example;
    const dir = path.resolve(this.opts.root, id);
    if (typeof id !== 'string' || !FOLDER_NAME.test(id) || id.startsWith('.') || path.dirname(dir) !== path.resolve(this.opts.root)
      || !fs.existsSync(dir) || !fs.readdirSync(this.opts.root).includes(id)) {
      throw new Error(NOT_FOUND);
    }
    return dir;
  }

  private openStore(id: string): RunStore {
    const open = this.opened(id);
    if (open) return open.store;
    const dir = this.runDir(id);
    try {
      return RunStore.open(dir, this.isExample(id) ? { readOnly: true } : undefined);
    } catch (e) {
      console.error('Opening a run failed:', id, redactedError(e));
      throw new Error(CANT_OPEN(id));                   // its meta or setup is missing, damaged or too old (Ruling KK item 6)
    }
  }

  private providerProblems(cfg: RunConfig): string[] {
    const out: string[] = [];
    for (const p of new Set(cfg.agents.map((a) => a.provider))) {
      if (p === 'fake' && this.opts.allowFake !== true) out.push('The Demo model is only for testing and is not available here.');
      else if (this.opts.providerFactory) continue;
      else if (p === 'openrouter' && !this.opts.keys.get('openrouter')) out.push('Add your OpenRouter key in Settings first.');
      else if (p === 'anthropic' && !this.opts.keys.get('anthropic')) out.push('Add your Anthropic key in Settings first.');
      else if (p === 'openai' && !this.opts.keys.get('openai')) out.push('Add your OpenAI key in Settings first.');
    }
    return out;
  }

  private providerFor(a: AgentConfig): Provider {
    if (this.opts.providerFactory) return this.opts.providerFactory(a);
    switch (a.provider) {
      case 'openrouter': return new OpenRouterProvider({ apiKey: this.opts.keys.get('openrouter') ?? '', fetchFn: this.opts.fetchFn });
      case 'anthropic': return this.anthropicProvider();
      case 'openai': return this.openaiProvider();
      case 'ollama': return this.ollamaProvider();
      case 'fake': return new FakeProvider();
      default: throw new Error("That AI provider isn't available yet.");
    }
  }

  private anthropicProvider(): AnthropicProvider {
    return new AnthropicProvider({ apiKey: this.opts.keys.get('anthropic') ?? '' });
  }

  private openaiProvider(): OpenAIProvider {
    return new OpenAIProvider({ apiKey: this.opts.keys.get('openai') ?? '', prices: () => this.opts.openaiPrices?.() ?? {} });
  }

  /** One provider serves every Ollama agent (it runs one call at a time); a changed address makes a new one. */
  private ollamaProvider(): OllamaProvider {
    const url = this.opts.settings().ollamaUrl;
    if (this.ollama?.url !== url) this.ollama = { url, provider: new OllamaProvider({ baseUrl: url, fetchFn: this.opts.fetchFn }) };
    return this.ollama.provider;
  }

  private async openRouterList(): Promise<ModelInfo[]> {
    const now = (this.opts.now ?? Date.now)();
    if (this.openRouterModels && now - this.openRouterModels.at < MODELS_TTL_MS) return this.openRouterModels.models;
    const provider = new OpenRouterProvider({ apiKey: this.opts.keys.get('openrouter') ?? '', fetchFn: this.opts.fetchFn });
    const models = await provider.listModels();
    this.openRouterModels = { at: now, models };
    return models;
  }

  /**
   * A paid model's price as far as the app knows it: Anthropic's fixed table, the owner's OpenAI table, or OpenRouter's
   * list as last read. Null when unknown, and for the free providers (Ollama and the Demo models), which have none.
   */
  private priceOf(provider: ProviderId, model: string): PricePerM | null {
    if (provider === 'anthropic') {
      const t = anthropicPrice(model);   // a fixed table: no network call needed
      return t ? { input: t.input, output: t.output, cacheRead: t.cacheRead, reasoning: null } : null;
    }
    if (provider === 'openai') return priceOf(this.opts.openaiPrices?.() ?? {}, model);
    if (provider === 'openrouter') return this.openRouterModels ? priceFor(this.openRouterModels.models, model) : null;
    return null;
  }

  /**
   * Why a run can't go with this spending limit (final review C1): one plain sentence per paid model whose price is
   * unknown, as nothing could count what it costs. None with no limit; Ollama and the Demo models are free.
   */
  private unpriced(cfg: RunConfig, limit: number | null, say: (model: string) => string = UNKNOWN_PRICE): string[] {
    if (limit === null) return [];
    const unknown = cfg.agents.filter((a) => PAID.includes(a.provider) && this.priceOf(a.provider, a.model) === null);
    // OpenRouter's list not read at all (offline, or OpenRouter down) is said as that, not as a model with no price.
    const unread = this.openRouterModels === null && unknown.some((a) => a.provider === 'openrouter');
    const lines = [...new Set(unknown.filter((a) => !(unread && a.provider === 'openrouter')).map((a) => a.model))].map(say);
    return unread ? [OPENROUTER_PRICES_UNREAD, ...lines] : lines;
  }

  /** The spending limit in force for a saved run: the one the owner set last (the meta), else its setup's. */
  private limitOf(store: RunStore): number | null {
    return store.meta.spendingLimitUsd !== undefined ? store.meta.spendingLimitUsd : store.config.spendingLimitUsd;
  }

  private estimateNow(cfg: RunConfig): Estimate {
    const prices: Partial<Record<AgentId, PricePerM | null>> = {};
    for (const a of cfg.agents) prices[a.id] = this.priceOf(a.provider, a.model);
    return estimateRun(cfg, prices);
  }
}

/**
 * A run that never began (bug check N1): made, and the app closed before its first moment, so its log has no start and it
 * has no island time. Started now, it loses nothing.
 */
function neverBegun(store: RunStore): boolean {
  return store.meta.simSeconds === 0 && store.readEvents(['run_started']).length === 0;
}

/**
 * The live screen's "of about": the decisions, the interview at the end (Task 8.0f), Smarter agents' remembering (Task
 * 8.0h) and the end-of-day calls (Task 2.6). Unknown when any of them is.
 */
function liveEstimate(est: Estimate): number | null {
  const parts = [est.mid, est.interview ? est.interview.mid : 0, est.remember ? est.remember.mid : 0, est.endOfDay ? est.endOfDay.mid : 0];
  return parts.some((p) => p === null) ? null : parts.reduce<number>((a, b) => a + (b ?? 0), 0);
}
