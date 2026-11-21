/**
 * A read-only stand-in for the desktop app's window.aisland, backed by one packed run (viewer/public/demo/, written by
 * `npm run viewer:pack`). Every method the desktop app has exists here: the ones a recorded run can answer read the
 * packed files, the blind ranking is kept in memory for this visit, and everything else (start a run, keys, settings,
 * exports to disk) is refused with "Available in the desktop app".
 */
import { API_METHODS, DEFAULT_SETTINGS, type AislandApi, type RunOverview, type WorldSync } from '../../src/shared/ipc';
import type { AgentId } from '../../src/shared/config';
import type { DecisionView } from '../../src/run/inspect';
import type { Report, ReplayData } from '../../src/shared/report';
import type { Snapshot } from '../../src/run/snapshot';
import { replayKey, type DemoManifest, type InspectFile, type PackedReplay } from './demoFormat';

/** The source code, its licence and its docs (launch UX pass, U-I7). */
export const REPO_URL = 'https://github.com/trossini02/AIsland';
export const RELEASES_URL = `${REPO_URL}/releases/latest`;
export const DESKTOP_ONLY = `Available in the desktop app. Download it from ${RELEASES_URL}`;
const NOT_THIS_RUN = "Couldn't find that run.";
const NO_REPLAY = "This moment can't be replayed in the web viewer.";

/** Fetches a packed file once; later calls share the same promise. */
function loader(base: string): (file: string) => Promise<unknown> {
  const cache = new Map<string, Promise<unknown>>();
  return (file) => {
    let p = cache.get(file);
    if (!p) {
      p = fetch(`${base}${file}`).then((r) => {
        if (!r.ok) throw new Error(`The recorded run's file ${file} could not be read (${r.status}).`);
        return r.json() as Promise<unknown>;
      });
      p.catch(() => cache.delete(file));             // a failed read can be tried again
      cache.set(file, p);
    }
    return p;
  };
}

/** The latest view at or before t; views are oldest first. */
function latestAt<T extends { t: number }>(views: T[], t: number): T | null {
  let lo = 0, hi = views.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (views[mid].t <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans < 0 ? null : views[ans];
}

/** A window cut from the whole-run replay (its frames are thinned), for a moment that wasn't packed on its own. */
export function cutFromFull(full: ReplayData, t0: number, t1: number): ReplayData | null {
  if (t0 < full.t0 || t0 > full.t1) return null;
  return {
    t0, t1, base: full.base, fires: full.fires,
    events: full.events.filter((e) => e.t <= t1),
    frames: full.frames.filter((f) => f.t >= t0 && f.t <= t1),
    ...(full.nightSkips ? { nightSkips: full.nightSkips.filter((s) => s.to > t0 && s.from < t1) } : {}),
  };
}

export interface DemoApi { api: AislandApi; manifest: () => Promise<DemoManifest>; fullReplay: () => Promise<ReplayData | null> }

/** `base`: where the packed files are served, ending in a slash (e.g. "/AIsland/demo/"). */
export function createDemoApi(base: string): DemoApi {
  const load = loader(base);
  const manifest = (): Promise<DemoManifest> => load('manifest.json') as Promise<DemoManifest>;
  const unpack = async (p: PackedReplay): Promise<ReplayData> => {
    const snapshot = (await load(`snapshots/${p.baseT}.json`)) as Snapshot;
    const { baseT: _b, ...rest } = p;
    return { ...rest, base: snapshot };
  };
  const fullReplay = async (): Promise<ReplayData | null> => {
    const m = await manifest();
    return m.full ? unpack((await load(m.full.file)) as PackedReplay) : null;
  };
  /** The packed run, or a refusal for any other id. */
  const run = async (id: string): Promise<DemoManifest> => {
    const m = await manifest();
    if (id !== m.runId) throw new Error(NOT_THIS_RUN);
    return m;
  };
  /** The blind ranking, for this visit only. */
  const blind: { order: AgentId[] | null; revealed: boolean } = { order: null, revealed: false };

  const read = {
    'settings.get': async () => ({ ...DEFAULT_SETTINGS, welcomeSeen: true }),
    'devProviders': async () => [],
    'runs.list': async () => [(await manifest()).meta],
    'runs.overview': async (): Promise<RunOverview> => ({ runs: [(await manifest()).meta], unreadable: [] }),
    'runs.unreadable': async () => [],
    'runs.active': async () => null,
    'runs.report': async (id: string) => (await load((await run(id)).report)) as Report,
    'runs.sync': async (id: string) => (await load((await run(id)).sync)) as WorldSync,
    'runs.notices': async () => [],
    'runs.inbox': async () => [],
    'runs.replay': async (id: string, t0: number, t1: number): Promise<ReplayData> => {
      const m = await run(id);
      const file = m.replays[replayKey(t0, t1)];
      if (file) return unpack((await load(file)) as PackedReplay);
      const full = await fullReplay();
      const cut = full && cutFromFull(full, t0, t1);
      if (!cut) throw new Error(NO_REPLAY);
      return cut;
    },
    'runs.inspect': async (id: string, agentId: string, t: number): Promise<DecisionView | null> => {
      const m = await run(id).catch(() => null);
      const file = m?.inspect[agentId];
      if (!file) return null;
      const f = (await load(file)) as InspectFile;
      const v = latestAt(f.views, t);
      return v ? { ...v, systemPrompt: f.prompts[v.systemPrompt] ?? '' } : null;
    },
    'runs.ranking': async () => ({ ...blind }),
    'runs.rank': async (_id: string, order: AgentId[]) => { blind.order = [...order]; },
    'runs.revealAnswers': async () => { if (blind.order === null) blind.revealed = true; },
  } satisfies Partial<Record<(typeof API_METHODS)[number], (...a: never[]) => Promise<unknown>>>;

  // Every method path the desktop app answers; the ones above read the recorded run, the rest need the desktop app.
  const api: Record<string, unknown> = {};
  const refuse = async (): Promise<never> => { throw new Error(DESKTOP_ONLY); };
  for (const path of API_METHODS) {
    const [group, name] = path.split('.');
    const fn = (read as Record<string, unknown>)[path] ?? refuse;
    if (name === undefined) api[group] = fn;
    else ((api[group] ??= {}) as Record<string, unknown>)[name] = fn;
  }
  api.on = () => () => {};                            // a recorded run sends no live pushes
  return { api: api as unknown as AislandApi, manifest, fullReplay };
}
