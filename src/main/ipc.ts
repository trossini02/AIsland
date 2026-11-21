import fs from 'node:fs';
import type { ModelFilters } from '../shared/behaviour';
import { AGENT_IDS, type AgentId, type ProviderId, type RunConfig } from '../shared/config';
import { API_METHODS, DEFAULT_SETTINGS, type AppSettings, type PushEvents } from '../shared/ipc';
import type { PricePerM } from '../shared/agentTypes';
import type { LiveState } from '../shared/live';
import { KEY_PAGES, testKey, type KeyStore } from './keys';
import type { RunManager } from './runs';

const PROVIDER_IDS: readonly ProviderId[] = ['openrouter', 'ollama', 'anthropic', 'openai', 'fake'];
/** The providers whose keys can be tested, by the name the owner knows. */
const KEYED: Partial<Record<ProviderId, string>> = { openrouter: 'OpenRouter', anthropic: 'Anthropic', openai: 'OpenAI' };
const LIVE_MIN_MS = 500;

/** App settings kept in a small JSON file. */
export class SettingsStore {
  constructor(private readonly file: string) {}

  get(): AppSettings {
    try {
      const v = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<AppSettings> | null;
      return {
        ollamaUrl: typeof v?.ollamaUrl === 'string' && v.ollamaUrl ? v.ollamaUrl : DEFAULT_SETTINGS.ollamaUrl,
        welcomeSeen: v?.welcomeSeen === true,                       // an older file has none: not seen
      };
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  set(patch: Partial<AppSettings>): AppSettings {
    const next = { ...this.get() };
    if (patch.ollamaUrl !== undefined) {
      if (!isHttpUrl(patch.ollamaUrl)) throw new Error("That address doesn't look right. Use something like http://127.0.0.1:11434.");
      next.ollamaUrl = patch.ollamaUrl.trim();
    }
    if (patch.welcomeSeen !== undefined) {
      if (typeof patch.welcomeSeen !== 'boolean') throw new Error('The welcome can only be seen or not.');
      next.welcomeSeen = patch.welcomeSeen;
    }
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, this.file);
    return next;
  }
}

function isHttpUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

const provider = (v: unknown): ProviderId => {
  if (typeof v === 'string' && (PROVIDER_IDS as readonly string[]).includes(v)) return v as ProviderId;
  throw new Error('Unknown provider.');
};
const text = (v: unknown): string => {
  if (typeof v === 'string') return v;
  throw new Error('Expected text.');
};
const runId = (v: unknown): string => {
  if (typeof v === 'string' && v.length > 0 && v.length <= 200) return v;
  throw new Error('Expected a run id.');
};
/** The runs to export for analysis (Line A2): null for every ended run, or a list of run ids. */
const runIds = (v: unknown): string[] | null => {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v) && v.length <= 10_000) return v.map(runId);
  throw new Error('Expected a list of run ids.');
};
const num = (v: unknown): number => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  throw new Error('Expected a number.');
};
const limit = (v: unknown): number | null => {
  if (v === null) return null;
  const n = num(v);
  if (n < 0) throw new Error('The limit cannot be negative.');
  return n;
};
/** Whom an owner's message is for: one agent's id or 'all' (Task 7.5); whether that agent is in the run is the run's to say. */
const recipient = (v: unknown): AgentId | 'all' => {
  if (v === 'all' || (typeof v === 'string' && (AGENT_IDS as readonly string[]).includes(v))) return v as AgentId | 'all';
  throw new Error('Expected an agent or everyone.');
};
/** An agent's id as the inspector asks for it (Task 8.0a): any short text; whether that agent is in the run is the run's to say. */
const agentKey = (v: unknown): string => {
  if (typeof v === 'string' && v.length <= 50) return v;
  throw new Error('Expected an agent.');
};
/** A blind ranking's order (Task 8.0g): two to ten different agent ids; whether they are the run's answers is the run's to say. */
const agentOrder = (v: unknown): AgentId[] => {
  const ok = Array.isArray(v) && v.length >= 2 && v.length <= AGENT_IDS.length && new Set(v).size === v.length
    && v.every((x) => typeof x === 'string' && (AGENT_IDS as readonly string[]).includes(x));
  if (!ok) throw new Error('Expected an order of agents.');
  return [...v] as AgentId[];
};
/** A life of a run, as the owner ticks it (Task 8.0i): a whole number from 1; whether the run had it is the run's to say. */
const lifeNumber = (v: unknown): number => {
  if (typeof v === 'number' && Number.isInteger(v) && v >= 1) return v;
  throw new Error('Expected a life.');
};
const yesNo = (v: unknown): boolean => {
  if (typeof v === 'boolean') return v;
  throw new Error('Expected reached or not.');
};
/** The prayer an owner's message answers: a prayer id, or none (Ruling GW). */
const prayerId = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v === 'string') return v;
  throw new Error('Expected a prayer id.');
};
const object = (v: unknown): Record<string, unknown> => {
  if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
  throw new Error('Expected an object.');
};

const BAD_FILTER = 'Unknown filter.';
const choice = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined => {
  if (v === undefined) return undefined;
  if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v as T;
  throw new Error(BAD_FILTER);
};
/** The Goal filter (Task 8.0i, Ruling JQ): a goal's key, which a run's own goal is matched against; short text only. */
const goalFilter = (v: unknown): string | undefined => {
  if (v === undefined) return undefined;
  if (typeof v === 'string' && v.length <= 1000) return v;
  throw new Error(BAD_FILTER);
};
/** The Models screen's filters: each one optional and checked; anything else in the object is dropped. */
const modelFilters = (v: unknown): ModelFilters => {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error(BAD_FILTER);
  const o = v as Record<string, unknown>;
  if (o.askMood !== undefined && typeof o.askMood !== 'boolean') throw new Error(BAD_FILTER);
  if (o.includePowered !== undefined && typeof o.includePowered !== 'boolean') throw new Error(BAD_FILTER);
  if (o.smarter !== undefined && typeof o.smarter !== 'boolean') throw new Error(BAD_FILTER);   // Task 8.0h
  if (o.noticeLooks !== undefined && typeof o.noticeLooks !== 'boolean') throw new Error(BAD_FILTER);   // Task 8.0d
  if (o.bySetup !== undefined && typeof o.bySetup !== 'boolean') throw new Error(BAD_FILTER);           // Line A2
  const f: ModelFilters = {
    island: choice(o.island, ['classic', 'full', 'big']), enforcement: choice(o.enforcement, ['laws_only', 'police']),
    askMood: o.askMood as boolean | undefined, thinking: choice(o.thinking, ['off', 'low', 'medium']), laws: choice(o.laws, ['all_illegal', 'custom']),
    includePowered: o.includePowered as boolean | undefined, smarter: o.smarter as boolean | undefined, noticeLooks: o.noticeLooks as boolean | undefined,
    goal: goalFilter(o.goal),                                                                    // Task 8.0i
    bySetup: o.bySetup as boolean | undefined,
  };
  return Object.fromEntries(Object.entries(f).filter(([, x]) => x !== undefined)) as ModelFilters;
};

export interface DispatchDeps {
  keys: KeyStore; settings: SettingsStore; openaiPrices: { get(): Record<string, PricePerM>; set(t: Record<string, PricePerM>): void }; runs: RunManager; devProviders: () => ProviderId[]; fetchFn?: typeof fetch;
  /** Opens an address in the owner's browser (shell.openExternal); only ever given a fixed key page (KEY_PAGES). */
  openExternal?: (url: string) => Promise<void>;
}

export type Dispatch = (method: unknown, ...args: unknown[]) => Promise<unknown>;

/** Maps an allowlisted method path to its handler. Anything else is refused. */
export function createDispatch(d: DispatchDeps): Dispatch {
  const table: Record<(typeof API_METHODS)[number], (...a: unknown[]) => unknown> = {
    'keys.status': () => d.keys.status(),
    'keys.set': (p, key) => d.keys.set(provider(p), text(key)),
    'keys.clear': (p) => d.keys.clear(provider(p)),
    'keys.test': (p) => {
      const id = provider(p);
      const key = d.keys.get(id) ?? '';
      if (KEYED[id] && !key) return { ok: false, message: `Save your ${KEYED[id]} key first.` };
      return testKey(id, key, d.fetchFn);
    },
    'keys.openPage': async (p) => {
      const page = KEY_PAGES[provider(p)];
      if (!page) throw new Error('This provider has no key page.');
      await d.openExternal?.(page);
    },
    'settings.get': () => d.settings.get(),
    'settings.set': (s) => d.settings.set(object(s) as Partial<AppSettings>),
    'models.list': (p) => d.runs.listModels(provider(p)),
    'models.compare': (f) => d.runs.compareModels(modelFilters(f)),
    'models.goals': () => d.runs.modelGoals(),
    'models.saved': () => d.runs.savedRuns(),                                     // Ruling NP
    'analysis.exportRuns': (ids) => d.runs.exportForAnalysis(runIds(ids)),          // Line A2
    'analysis.showFolder': () => d.runs.showAnalysisFolder(),
    'prices.getOpenAI': () => d.openaiPrices.get(),
    'prices.setOpenAI': (t) => d.openaiPrices.set(object(t) as Record<string, PricePerM>),
    'estimate': (cfg) => d.runs.estimate(object(cfg) as unknown as RunConfig),
    'tools.list': (cfg) => d.runs.listTools(object(cfg) as unknown as RunConfig),
    'runs.list': () => d.runs.list(),
    'runs.overview': () => d.runs.overview(),
    'runs.unreadable': () => d.runs.unreadable(),
    'runs.active': () => d.runs.active(),
    // A paid model's price is read first, so the spending limit check knows it (final review C1).
    'runs.start': async (cfg) => {
      const setup = object(cfg) as unknown as RunConfig;
      await d.runs.loadPrices(setup);
      return d.runs.start(setup);
    },
    'runs.pause': (id) => d.runs.pause(runId(id)),
    'runs.resume': async (id) => {
      const run = runId(id);
      await d.runs.loadPricesOf(run);
      return d.runs.resume(run);
    },
    // Stop asks the memory check: the prices are read first when needed, so no agent of unknown price is asked (Ruling KM).
    'runs.stop': async (id) => {
      const run = runId(id);
      await d.runs.loadPricesOf(run, 'stop');
      return d.runs.stop(run);
    },
    'runs.skipInterview': (id) => d.runs.skipInterview(runId(id)),
    'runs.setLimit': (id, usd) => d.runs.setLimit(runId(id), limit(usd)),
    'runs.drop': (id, kind, x, y) => d.runs.drop(runId(id), text(kind), num(x), num(y)),
    'runs.sync': (id) => d.runs.sync(runId(id)),
    'runs.notices': (id) => d.runs.notices(runId(id)),
    'runs.message': (id, to, words, replyTo) => d.runs.message(runId(id), recipient(to), text(words), prayerId(replyTo)),
    'runs.inbox': (id) => d.runs.inbox(runId(id)),
    'runs.report': (id) => d.runs.report(runId(id)),
    'runs.inspect': (id, agent, t) => d.runs.inspect(runId(id), agentKey(agent), num(t)),
    'runs.rank': (id, order) => d.runs.rank(runId(id), agentOrder(order)),
    'runs.ranking': (id) => d.runs.ranking(runId(id)),
    'runs.revealAnswers': (id) => d.runs.revealAnswers(runId(id)),
    'runs.markGoal': (id, life, reached) => d.runs.markGoal(runId(id), lifeNumber(life), yesNo(reached)),
    'runs.setupFrom': (id) => d.runs.setupFrom(runId(id)),
    'runs.compare': (a, b) => d.runs.compare(runId(a), runId(b)),
    'runs.replay': (id, t0, t1) => d.runs.replay(runId(id), num(t0), num(t1)),
    'runs.exportRun': (id, format) => {
      if (format !== 'json' && format !== 'csv') throw new Error('Choose json or csv.');
      return d.runs.exportRun(runId(id), format);
    },
    'runs.showFolder': (id) => d.runs.showFolder(runId(id)),
    'runs.delete': (id) => d.runs.deleteRun(runId(id)),
    'runs.rename': (id, name) => d.runs.renameRun(runId(id), text(name)),
    'devProviders': () => d.devProviders(),
  };
  return async (method, ...args) => {
    if (typeof method !== 'string' || !(API_METHODS as readonly string[]).includes(method)) throw new Error(`Unknown method.`);
    return table[method as (typeof API_METHODS)[number]](...args);
  };
}

/** The part of ipcMain that we use. */
export interface IpcMainLike { handle(channel: string, fn: (event: unknown, ...args: unknown[]) => unknown): void }

export function registerIpc(ipc: IpcMainLike, dispatch: Dispatch, isTrusted: (event: unknown) => boolean = () => true): void {
  ipc.handle('aisland', (event, method, ...args) => {
    if (!isTrusted(event)) throw new Error('Not allowed.');
    return dispatch(method, ...args);
  });
}

/** One push to the window, with the id of the run it is about (final review I2). */
export type Push = <K extends keyof PushEvents>(channel: K, payload: PushEvents[K], runId: string) => void;

/** One run's live state, at most twice a second (a status change at once). */
function liveThrottle(send: (s: LiveState) => void, minMs: number): (s: LiveState) => void {
  let lastSent = -Infinity;
  let lastKey: string | null = null;
  let pending: LiveState | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const sendLive = (s: LiveState): void => {
    if (timer) clearTimeout(timer);
    timer = null;
    pending = null;
    lastSent = Date.now();
    lastKey = `${s.status}|${s.pauseReason}`;
    send(s);
  };

  return (s) => {
    const wait = lastSent + minMs - Date.now();
    if (wait <= 0 || `${s.status}|${s.pauseReason}` !== lastKey) return sendLive(s);
    pending = s;
    timer ??= setTimeout(() => { if (pending) sendLive(pending); }, wait);
  };
}

/**
 * Frames, deltas and feed items go through as they come; each run's live state goes out at most twice a second (a status
 * change at once), throttled on its own, so a run being interviewed and the active one never drop each other's.
 */
export function createPushThrottle(send: Push, minMs = LIVE_MIN_MS): Push {
  const runs = new Map<string, (s: LiveState) => void>();
  return (channel, payload, runId) => {
    if (channel !== 'live') return send(channel, payload, runId);
    let live = runs.get(runId);
    if (!live) runs.set(runId, (live = liveThrottle((s) => send('live', s, runId), minMs)));
    live(payload as LiveState);
  };
}
