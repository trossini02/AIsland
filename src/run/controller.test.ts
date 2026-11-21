import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { ProviderError } from '../agents/providers/types';
import { SMARTER_OFF, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import { B } from '../shared/blocks';
import type { AgentBody } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import { RunController, runFor, type ControllerDeps, type ControllerEvent, type Driver } from './controller';
import type { NoticeBoard } from '../sim/noticeBoard';
import type { Plans } from '../sim/plans';
import type { NavGrid } from '../sim/nav';
import { RESCUED_TEXT, StuckWatch } from '../sim/rescue';
import { toolsFor } from '../sim/tools';
import { executeCall } from '../sim/tools/registry';
import { RunStore } from './store';
import { buildSummary } from './summary';
import { cleanEvents } from './highlights';
import { computeReport } from './report';
import { PRICE_UNKNOWN_NOT_ASKED } from './interview';
import { section } from './testEvents';
import { endTestRuns } from './testRuns';
import { phaseOrder } from './turns';

/** A heavy test: it makes runs end to end (islands built, hundreds of island seconds). About 1.5 s alone, so the 5 s default left no room under a full parallel suite (Task 8.1 fix round 1, review minor 9). */
const HEAVY_MS = 20_000;
// Nearly every test here makes a run (an island built, island seconds stepped): beside a full parallel suite one took up
// to 6.6 s, over the 5 s default, so each test here has HEAVY_MS (H1: load flakes).
vi.setConfig({ testTimeout: HEAVY_MS });

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-ctl-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

/** The tests drive ticks themselves through runFor. */
const manualDriver = (): Driver => ({ start() {}, stop() {} });

/** Smarter agents off (on in every preset since Task 4.7): these tests count and place lines that YOU REMEMBER would repeat. */
const SMARTER_OFF_WORLD = { smarter: { ...SMARTER_OFF } };

function config(agents = 1, patch: Partial<RunConfig> = {}): RunConfig {
  const base = defaultRunConfig({ ...classicWorld(1), ...SMARTER_OFF_WORLD });
  const list = [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')].slice(0, agents);
  return { ...base, agents: list, spendingLimitUsd: null, paceSeconds: 30, ...patch };
}

function make(cfg: RunConfig, provider: (id: string) => FakeProvider, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const providers = new Map<string, FakeProvider>();
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {},
    providerFor: (a) => {
      const p = provider(a.id);
      providers.set(a.id, p);
      return p;
    },
    ...extra,
  });
  return { c, store, providers };
}

function events(store: RunStore): RunEvent[] {
  store.flush();
  return store.readEvents();
}

const decisions = (store: RunStore) =>
  events(store).filter((e): e is Extract<RunEvent, { type: 'decision' }> => e.type === 'decision');

/** The memory check off (Task 8.0f): for the tests of decisions' costs at a stop, whose providers would otherwise also be asked its questions. */
const NO_INTERVIEW: Partial<RunConfig> = { interview: { atEnd: false, custom: [] } };

const VALID = JSON.stringify({
  thought: 'look', mood: { word: 'calm', pleasant: 1, strength: 2 }, actions: [{ tool: 'look_around', args: {} }],
});

describe('RunController', () => {
  // H1 (load flakes): out of real time, runFor says so; it used to stop short silently, so a slowed test failed elsewhere.
  it('runFor throws when it runs out of real time short of its target, saying how far it got', async () => {
    const { c } = make(config(), () => new FakeProvider());
    c.start();
    await expect(runFor(c, 1_000_000, 1)).rejects.toThrow(/^runFor ran out of real time \(1 ms\) at island time [\d.]+ s, short of [\d.]+ s\.$/);
    await runFor(c, 1);                                            // and the run goes on from there
    expect(c.world.t).toBeGreaterThan(1);
  });

  // H1 fix round (review half 2, Minor 3): a test that times out leaves its runFor going; after each test (the setup file's
  // afterEach) every runFor still going stops at its next step, so it can't load the tests after it.
  it('a runFor still going when its test ends stops at its next step', { timeout: 5_000 }, async () => {
    const { c } = make(config(), () => new FakeProvider());
    c.start();
    const left = runFor(c, 1_000_000);                              // as a test that timed out leaves it
    await runFor(c, 1);
    endTestRuns();                                                 // what the setup file does after every test
    await left;
    expect(c.world.t).toBeLessThan(100);
    await runFor(c, 1);                                            // a runFor started after it runs as usual
    expect(c.world.t).toBeGreaterThan(1);
  });

  it('decides every 30 s, logs actions and persists a frame every 0.5 s', async () => {
    const { c, store } = make(config(), () => new FakeProvider());
    const pushed: ControllerEvent[] = [];
    c.on((e) => pushed.push(e));
    c.start();
    expect(store.meta.status).toBe('running');
    await runFor(c, 65);
    expect(pushed.filter((e) => e.type === 'frame').length).toBeGreaterThanOrEqual(320);
    expect(pushed.some((e) => e.type === 'feed' && e.item.kind === 'thought')).toBe(true);
    expect(pushed.some((e) => e.type === 'live')).toBe(true);
    expect(decisions(store).map((d) => d.t)).toEqual([0, 30, 60]);
    expect(decisions(store).map((d) => d.format)).toEqual(['schema', 'schema', 'schema']);   // I2: the answer form each reply used
    expect(events(store).some((e) => e.type === 'action')).toBe(true);
    const frames = store.readFrames(0, Infinity);
    expect(Math.abs(frames.length - 130)).toBeLessThanOrEqual(2);
  });

  it('keeps the island clock label in the meta, for the run list', async () => {
    const { c, store } = make(config(), () => new FakeProvider());
    c.start();
    await runFor(c, 65);
    c.pause('user');
    expect(store.meta.clockLabel).toBe(c.liveState().clockLabel);
    expect(store.meta.clockLabel).not.toBe('Day 1, 08:00');
  });

  it('holds island time at the reaction gate until the slow model answers', async () => {
    const { c, providers } = make(config(), () => new FakeProvider({ manual: true }));
    c.start();
    await runFor(c, 10);
    expect(Math.abs(c.world.t - 5)).toBeLessThanOrEqual(0.1);
    expect(c.liveState().agents[0].waiting).toBe(true);
    providers.get('agent-1')!.release();
    await runFor(c, 5);
    expect(c.world.t).toBeGreaterThan(9.9);
    expect(c.liveState().agents[0].waiting).toBe(false);
  });

  it('pauses at spending limit before the next round', async () => {
    const { c, store } = make(config(1, { spendingLimitUsd: 0.025 }), () => new FakeProvider({ costUsd: 0.01 }));
    c.start();
    await runFor(c, 120);
    const live = c.liveState();
    expect(live.status).toBe('paused');
    expect(live.pauseReason).toBe('spending_limit');
    expect(live.pauseMessage).toBe('The spending limit of $0.025 was reached.');
    expect(decisions(store)).toHaveLength(3);
    expect(store.meta.costUsd).toBeCloseTo(0.03, 6);
    expect(store.meta.status).toBe('paused');
  });

  it('a $0 limit never pauses a free run; a paid one pauses once it has cost something (final review M5)', async () => {
    const free = make(config(1, { spendingLimitUsd: 0, ...NO_INTERVIEW }), () => new FakeProvider({ costUsd: 0 }));
    free.c.start();
    await runFor(free.c, 70);
    expect(free.c.status).toBe('running');
    expect(decisions(free.store).length).toBeGreaterThan(1);

    const paid = make(config(1, { spendingLimitUsd: 0, ...NO_INTERVIEW }), () => new FakeProvider({ costUsd: 0.01 }));
    paid.c.start();
    await runFor(paid.c, 120);
    expect(paid.c.liveState().pauseReason).toBe('spending_limit');
    expect(decisions(paid.store)).toHaveLength(1);
  });

  it('pauses before the next round when an answer’s cost is unknown and a limit is set (final review C1)', async () => {
    let cost: number | null = null;                 // what each answer costs: unknown, until the price is known again
    const provider = new FakeProvider({ costUsd: null });
    const { c, store } = make(config(1, { spendingLimitUsd: 5, ...NO_INTERVIEW }), () => provider);
    c.start();
    await runFor(c, 120);
    const live = c.liveState();
    expect(live.status).toBe('paused');
    expect(live.pauseReason).toBe('cost_unknown');
    expect(live.pauseMessage).toBe('The cost of the last answer is unknown, so the run paused to protect your spending limit.');
    expect(decisions(store)).toHaveLength(1);       // the answer under way is used; no new round starts
    expect(decisions(store)[0].costUnknown).toBe(true);
    expect(live.costUnknown).toEqual(['agent-1']);
    expect(store.meta.costUnknown).toEqual(['agent-1']);
    // Resumed (its price now known), it goes on past its next rounds: one unknown answer pauses once (review N3).
    cost = 0.01;
    (provider as unknown as { opts: { costUsd: number | null } }).opts.costUsd = cost;
    c.resume();
    await runFor(c, 70);
    expect(c.status).toBe('running');
    expect(decisions(store).length).toBeGreaterThan(1);
  });

  it('a cost_unknown pause resumed after a restart, its price known again, goes on: one Resume is enough (re-review 2 M3)', async () => {
    const cfg = config(1, { spendingLimitUsd: 5, ...NO_INTERVIEW });
    const first = make(cfg, () => new FakeProvider({ costUsd: null }));
    first.c.start();
    await runFor(first.c, 120);
    expect(first.c.liveState().pauseReason).toBe('cost_unknown');
    const store = RunStore.open(first.store.dir);           // the app restarted; RunManager has checked the price again
    const again = make(cfg, () => new FakeProvider({ costUsd: 0.01 }), { store, snapshot: store.latestSnapshot() });
    const before = decisions(store).length;
    again.c.start();
    await runFor(again.c, 70);
    expect(again.c.status).toBe('running');
    expect(decisions(store).length).toBeGreaterThan(before);
  }, HEAVY_MS);

  it('Stop never asks the memory check of an agent whose price is unknown under a limit, open or after a restart (review N2)', async () => {
    const cfg = config(2, { spendingLimitUsd: 5, interview: { atEnd: true, custom: [] } });
    const red = new FakeProvider({ costUsd: null });
    const blue = new FakeProvider({ costUsd: 0.01 });
    const first = make(cfg, (id) => (id === 'agent-1' ? red : blue));
    first.c.start();
    await runFor(first.c, 120);
    expect(first.c.liveState().pauseReason).toBe('cost_unknown');
    // The app restarted while paused: the run is stopped from its snapshot, as RunManager.stop does.
    const store = RunStore.open(first.store.dir);
    const red2 = new FakeProvider({ costUsd: null });
    const blue2 = new FakeProvider({ costUsd: 0.01 });
    const second = make(cfg, (id) => (id === 'agent-1' ? red2 : blue2), { store, snapshot: store.latestSnapshot() });
    await second.c.stop();
    expect(red2.calls).toHaveLength(0);              // no paid call at an unknown price
    expect(blue2.calls.length).toBeGreaterThan(0);   // an agent with a known price is still asked
    const asked = events(store).filter((e) => e.type === 'interview' && e.agentId === 'agent-1');
    expect(asked.map((e) => (e.type === 'interview' ? e.error : null))).toEqual([PRICE_UNKNOWN_NOT_ASKED, PRICE_UNKNOWN_NOT_ASKED, PRICE_UNKNOWN_NOT_ASKED]);

    // The same for the run that is open: Stop right after the pause.
    const open = make(cfg, (id) => (id === 'agent-1' ? new FakeProvider({ costUsd: null }) : new FakeProvider({ costUsd: 0.01 })));
    open.c.start();
    await runFor(open.c, 120);
    expect(open.c.liveState().pauseReason).toBe('cost_unknown');
    const before = open.providers.get('agent-1')!.calls.length;
    await open.c.stop();
    expect(open.providers.get('agent-1')!.calls).toHaveLength(before);
  }, HEAVY_MS);

  it('Stop asks an agent whose price became known again after a cost_unknown pause (final re-review 2, M2)', async () => {
    const cfg = config(1, { spendingLimitUsd: 5, interview: { atEnd: true, custom: [] } });
    const red = new FakeProvider({ costUsd: null });
    let priceKnown = false;
    const { c, store } = make(cfg, () => red, { priceUnknown: () => !priceKnown });
    c.start();
    await runFor(c, 120);
    expect(c.liveState().pauseReason).toBe('cost_unknown');
    // The owner adds the price in Settings, then presses Stop rather than Resume.
    priceKnown = true;
    (red as unknown as { opts: { costUsd: number | null } }).opts.costUsd = 0.01;
    const before = red.calls.length;
    await c.stop();
    expect(red.calls.length).toBeGreaterThan(before);
    const reasons = events(store).flatMap((e) => (e.type === 'interview' ? [e.error] : []));
    expect(reasons).not.toContain(PRICE_UNKNOWN_NOT_ASKED);
  }, HEAVY_MS);

  it('Stop still ends the run, and asks nothing, when its files can no longer be saved (bug check, final review M7)', async () => {
    const cfg = config(1, { interview: { atEnd: true, custom: [] } });
    const { c, store, providers } = make(cfg, () => new FakeProvider());
    const lives: boolean[] = [];
    c.on((e) => { if (e.type === 'live' && e.state.status === 'stopped') lives.push(e.state.interviewing === true); });
    c.start();
    await runFor(c, 12);
    const before = providers.get('agent-1')!.calls.length;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(store, 'updateMeta').mockImplementation(() => { throw new Error('EPERM: operation not permitted, rename meta.json.tmp'); });
    await c.stop();
    vi.restoreAllMocks();
    expect(c.status).toBe('stopped');
    expect(lives).toEqual([false]);                       // the screen is told it ended, and that nobody is being asked
    expect(providers.get('agent-1')!.calls).toHaveLength(before);
    expect(log).toHaveBeenCalled();
  });

  it('with no limit, an answer’s unknown cost is marked for every screen and the run goes on (final review C1)', async () => {
    const { c, store } = make(config(1, NO_INTERVIEW), () => new FakeProvider({ costUsd: null }));
    c.start();
    await runFor(c, 70);
    expect(c.status).toBe('running');
    expect(decisions(store).length).toBeGreaterThan(1);
    expect(c.liveState().costUnknown).toEqual(['agent-1']);
    c.pause('user');
    expect(store.meta.costUnknown).toEqual(['agent-1']);
    const reopened = RunStore.open(store.dir);
    const again = make(config(1, NO_INTERVIEW), () => new FakeProvider(), { store: reopened, snapshot: reopened.latestSnapshot() });
    expect(again.c.liveState().costUnknown).toEqual(['agent-1']);   // kept across a restart
  });

  it('a free model’s cost is never unknown', async () => {
    const { c } = make(config(1, { spendingLimitUsd: 5, ...NO_INTERVIEW }), () => new FakeProvider());
    c.start();
    await runFor(c, 70);
    expect(c.status).toBe('running');
    expect(c.liveState().costUnknown).toEqual([]);
  });

  it('pauses when ten $0.10 rounds reach a $1.00 limit despite float drift', async () => {
    const { c, store } = make(config(1, { spendingLimitUsd: 1 }), () => new FakeProvider({ costUsd: 0.1 }));
    c.start();
    await runFor(c, 400);
    expect(c.liveState().pauseReason).toBe('spending_limit');
    expect(decisions(store)).toHaveLength(10);
  });

  it('keeps a limit set during the run after a crash', async () => {
    const cfg = config(1, { spendingLimitUsd: null });
    const first = make(cfg, () => new FakeProvider({ costUsd: 0.01 }));
    first.c.start();
    await runFor(first.c, 310);
    first.c.setSpendingLimit(0.005);
    // Crash: no stop. The next launch reads the store and its latest periodic snapshot (t = 300).
    const store = RunStore.open(first.store.dir);
    const second = make(cfg, () => new FakeProvider(), { store, snapshot: store.latestSnapshot() });
    expect(second.c.liveState().spendingLimitUsd).toBe(0.005);
    second.c.start();
    await runFor(second.c, 30);
    expect(second.c.liveState().pauseReason).toBe('spending_limit');
  });

  it('counts the cost of a settled round that a stop leaves unapplied', async () => {
    const { c, store } = make(config(1, NO_INTERVIEW), () => new FakeProvider({ costUsd: 0.01 }));
    c.start();
    await runFor(c, 2);
    await c.stop();
    expect(decisions(store)).toHaveLength(0);
    expect(RunStore.open(store.dir).meta.costUsd).toBeCloseTo(0.01, 9);
  });

  it('counts the cost of a call that settles after the stop', async () => {
    const { c, store, providers } = make(config(1, NO_INTERVIEW), () => new FakeProvider({ manual: true, costUsd: 0.01 }));
    c.start();
    await runFor(c, 2);
    await c.stop();
    expect(RunStore.open(store.dir).meta.costUsd).toBe(0);
    providers.get('agent-1')!.release();
    await new Promise((r) => setImmediate(r));
    expect(RunStore.open(store.dir).meta.costUsd).toBeCloseTo(0.01, 9);
  });

  it('counts a paid attempt that ends in a credits error', async () => {
    const fail = new ProviderError('credits', 'Payment required');
    const { c, store } = make(config(), () => new FakeProvider({ script: ['nope', VALID], failWith: [null, fail], costUsd: 0.01 }));
    c.start();
    await runFor(c, 10);
    expect(c.liveState().pauseReason).toBe('credits');
    expect(RunStore.open(store.dir).meta.costUsd).toBeCloseTo(0.01, 9);
    c.resume();
    await runFor(c, 5);
    expect(decisions(store)[0].costUsd).toBeCloseTo(0.01, 9);
    expect(c.liveState().costUsd).toBeCloseTo(0.02, 9);
  });

  it('gives system pauses their own default message', () => {
    const { c } = make(config(), () => new FakeProvider());
    c.start();
    c.pause('provider_down');
    expect(c.liveState().pauseMessage).toBe("The AI service isn't reachable. Check the connection, then resume.");
    c.resume();
    c.pause('crash_resume');
    expect(c.liveState().pauseMessage).not.toBe('You paused the run.');
  });

  it('pauses on credits error', async () => {
    const fail = new ProviderError('credits', 'Payment required');
    const { c, store } = make(config(), () => new FakeProvider({ failWith: [fail] }));
    c.start();
    await runFor(c, 20);
    const live = c.liveState();
    expect(live.status).toBe('paused');
    expect(live.pauseReason).toBe('credits');
    expect(live.pauseMessage).toContain('OpenRouter credits');
    expect(decisions(store)).toHaveLength(0);
    expect(events(store).some((e) => e.type === 'paused' && e.reason === 'credits')).toBe(true);

    // After resume the failed decision is asked again, and the round is applied on the 30 s grid.
    c.resume();
    await runFor(c, 30);
    expect(c.liveState().status).toBe('running');
    expect(decisions(store).map((d) => d.t)).toEqual([0, 30]);
  });

  it("each agent's cost adds up to the run's, a turn cut short by a stop included (Task 4.7)", async () => {
    const cfg = config(2, NO_INTERVIEW);
    const [first, second] = phaseOrder(cfg.world.seed, 1, cfg.agents.map((a) => a.id));
    const { c, store, providers } = make(cfg, () => new FakeProvider({ manual: true, costUsd: 0.01 }));
    c.start();
    for (const p of providers.values()) p.release();
    // Stage 2 Task 2.3: turns at 0 (first) and 15 (second) are applied; the first's turn at 30 is asked and waits.
    await runFor(c, 31);
    await c.stop();
    for (const p of providers.values()) p.release();             // its answer comes in after the stop: paid for, never applied
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    expect(decisions(store)).toHaveLength(2);
    expect(store.meta.costUsd).toBeCloseTo(0.03);
    const agents = buildSummary(store.meta, store.config, events(store)).agents;
    const costOf = (id: string) => agents.find((a) => a.agentId === id)!.costUsd;
    expect([costOf(first), costOf(second)]).toEqual([expect.closeTo(0.02), expect.closeTo(0.01)]);
    expect(agents.reduce((sum, a) => sum + a.costUsd, 0)).toBeCloseTo(store.meta.costUsd);
  });

  it('pauses with the auth message on a refused key', async () => {
    const { c } = make(config(), () => new FakeProvider({ failWith: [new ProviderError('auth', 'Unauthorized')] }));
    c.start();
    await runFor(c, 10);
    expect(c.liveState().pauseReason).toBe('auth');
    expect(c.liveState().pauseMessage).toBe('The API key was refused. Check it in Settings, then resume.');
  });

  it('saves a snapshot of the island as it began, so early moments can be replayed', () => {
    const { c, store } = make(config(1), () => new FakeProvider());
    c.start();
    expect(store.snapshotBefore(0)?.t).toBe(0);
  });

  it('logs item and object changes as world_delta events, for replay', async () => {
    const { c, store } = make(config(1), () => new FakeProvider());
    c.start();
    const item = c.world.addItem('stick', { x: 0, y: 0, h: 0 });
    await runFor(c, 1);
    c.world.removeItem(item.id);
    await runFor(c, 1);
    const deltas = events(store).filter((e) => e.type === 'world_delta');
    expect(deltas.some((e) => e.type === 'world_delta' && e.itemsAdded.some((i) => i.id === item.id))).toBe(true);
    expect(deltas.some((e) => e.type === 'world_delta' && e.itemsRemoved.includes(item.id))).toBe(true);
  });

  it('resumes from snapshot', async () => {
    const cfg = config();
    const first = make(cfg, () => new FakeProvider());
    first.c.start();
    await runFor(first.c, 310);
    await first.c.stop();
    expect(first.store.meta.status).toBe('stopped');
    const notebook = first.c.notebooks.get('agent-1')!.text;
    expect(notebook.length).toBeGreaterThan(0);

    const store = RunStore.open(first.store.dir);
    const snapshot = store.latestSnapshot();
    expect(snapshot).not.toBeNull();
    const second = make(cfg, () => new FakeProvider(), { store, snapshot });
    expect(second.c.world.t).toBeGreaterThanOrEqual(300);
    expect(second.c.notebooks.get('agent-1')!.text).toBe(notebook);
    second.c.start();
    expect(store.meta.status).toBe('running');
    await runFor(second.c, 30);
    const all = events(store);
    expect(all.filter((e) => e.type === 'resumed')).toHaveLength(1);
    const ts = all.filter((e) => e.type === 'decision').map((e) => e.t);
    expect(ts.at(-1)).toBe(330);
    expect(ts.filter((t) => t > 300)).toEqual([330]);
  });

  // Final review M0: the snapshot is saved just before the round at its own time begins, so that round's answers are
  // logged after it. A crash and resume asks that round again; the run keeps one answer per agent and time.
  describe('a crash and resume counts the round at the snapshot time once', () => {
    const kept = (store: RunStore) => cleanEvents(events(store)).filter((e) => e.type === 'decision').map((e) => e.t);
    const crashAndResume = async (cfg: RunConfig, crashAt: number, after: number) => {
      const first = make(cfg, () => new FakeProvider());
      first.c.start();
      await runFor(first.c, crashAt);
      first.store.flush();                        // the log as written up to the crash; no stop, no pause
      const store = RunStore.open(first.store.dir);
      const second = make(cfg, () => new FakeProvider(), { store, snapshot: store.latestSnapshot() });
      second.c.start();
      await runFor(second.c, after);
      second.c.pause('user');
      return store;
    };

    it('from the snapshot at t = 0', async () => {
      const cfg = config(1, { paceSeconds: 10, ...NO_INTERVIEW });
      const store = await crashAndResume(cfg, 47, 36);
      expect(store.latestSnapshot()!.t).toBeGreaterThan(0);  // paused: a later snapshot now
      expect(kept(store)).toEqual([0, 10, 20, 30]);
      const report = computeReport(store.meta, cfg, store.readEvents());
      expect(report.agents[0].stats.decisions).toBe(4);
    });

    it('from the periodic snapshot at t = 300', async () => {
      const cfg = config(1, NO_INTERVIEW);                // pace 30: a round at 300, the snapshot's own time
      const store = await crashAndResume(cfg, 307, 35);
      const ts = kept(store);
      expect(ts.filter((t) => t >= 270)).toEqual([270, 300, 330]);
      expect(new Set(ts).size).toBe(ts.length);
      const report = computeReport(store.meta, cfg, store.readEvents());
      expect(report.agents[0].stats.decisions).toBe(ts.length);
    }, HEAVY_MS);
  });

  it('rewinds a round that was not applied yet when it saves a snapshot', async () => {
    const cfg = config();
    const first = make(cfg, () => new FakeProvider());
    first.c.start();
    await runFor(first.c, 2);
    first.c.pause('user');
    expect(first.store.meta.pauseMessage).toBe('You paused the run.');
    expect(decisions(first.store)).toHaveLength(0);

    const store = RunStore.open(first.store.dir);
    const second = make(cfg, () => new FakeProvider(), { store, snapshot: store.latestSnapshot() });
    second.c.start();
    await runFor(second.c, 10);
    // The round at t = 0 is asked again on a fresh conversation, and applied once.
    expect(second.providers.get('agent-1')!.calls[0].messages).toHaveLength(1);
    expect(decisions(store).map((d) => d.t)).toEqual([0]);
  });

  // Stage 2 Task 2.3: 'a heard line taken by an unapplied round comes back once after a resume, in order' is now
  // turnTaking.test.ts's 'a heard line taken by a pending decision comes back once after a resume, in order'.

  // Stage 2 Task 2.3: Red thinks at 0 and Blue at 15, so Blue gestures and Red's pending turn is the one that saw it.
  it('a gesture seen by a pending decision comes back once after a resume, and is fed with names', async () => {
    const cfg = { ...config(2), world: { ...fullWorld(1), ...SMARTER_OFF_WORLD }, askMood: false };
    expect(phaseOrder(cfg.world.seed, 1, ['agent-1', 'agent-2'])).toEqual(['agent-1', 'agent-2']);
    const first = make(cfg, () => new FakeProvider());
    const agentRuns = (first.c as unknown as { agents: { cfg: { id: string }; body: { pos: { x: number; y: number } }; ctx: Parameters<typeof executeCall>[0] }[] }).agents;
    const red = agentRuns.find((x) => x.cfg.id === 'agent-1')!;
    const blue = agentRuns.find((x) => x.cfg.id === 'agent-2')!;
    blue.body.pos = { ...red.body.pos, x: red.body.pos.x + 3 };
    const feed: ControllerEvent[] = [];
    first.c.on((e) => { if (e.type === 'feed') feed.push(e); });
    const wave = (text: string) => executeCall(blue.ctx, { tool: 'gesture', args: { kind: text, target: 'Red' } }, toolsFor(cfg));
    wave('wave');                                  // taken by Red's turn at 0, which is not applied yet
    first.c.start();
    await runFor(first.c, 2);
    wave('bow');                                   // arrives after the turn was asked: still waiting
    first.c.pause('user');
    const items = feed.map((e) => (e.type === 'feed' ? e.item : null));
    expect(items.find((i) => i?.gesture?.kind === 'wave')).toMatchObject({ kind: 'gesture', text: 'waved at Red.', agentId: 'agent-2' });

    const store = RunStore.open(first.store.dir);
    const second = make(cfg, () => new FakeProvider(), { store, snapshot: store.latestSnapshot() });
    second.c.start();
    await runFor(second.c, 35);
    const calls = second.providers.get('agent-1')!.calls.map((c) => JSON.stringify(c));
    expect(calls[0].split('Blue waved at you.')).toHaveLength(2);
    expect(calls[0].split('Blue bowed to you.')).toHaveLength(2);
    expect(calls[0].indexOf('waved')).toBeLessThan(calls[0].indexOf('bowed'));
    expect(calls[1].split('Blue waved at you.')).toHaveLength(2);   // carried in history once, no new copy
  });

  // Task 4.7 fix round 1 (review M6): the same with Smarter agents on, the default; YOU REMEMBER may name the gestures too, so
  // this asks only EVENTS.
  it('with Smarter agents on (the default), a gesture seen by a pending decision comes back once in EVENTS after a resume', async () => {
    const smarter = { on: true, dayPlans: true, thinkBack: false, remember: true };
    const cfg = { ...config(2), world: { ...fullWorld(1), smarter }, askMood: false };
    const first = make(cfg, () => new FakeProvider());
    const agentRuns = (first.c as unknown as { agents: { cfg: { id: string }; body: { pos: { x: number; y: number } }; ctx: Parameters<typeof executeCall>[0] }[] }).agents;
    const red = agentRuns.find((x) => x.cfg.id === 'agent-1')!;
    const blue = agentRuns.find((x) => x.cfg.id === 'agent-2')!;
    blue.body.pos = { ...red.body.pos, x: red.body.pos.x + 3 };
    const wave = (text: string) => executeCall(blue.ctx, { tool: 'gesture', args: { kind: text, target: 'Red' } }, toolsFor(cfg));
    wave('wave');                                  // taken by Red's turn at 0, which is not applied yet
    first.c.start();
    await runFor(first.c, 2);
    wave('bow');                                   // arrives after the turn was asked: still waiting
    first.c.pause('user');

    const store = RunStore.open(first.store.dir);
    const second = make(cfg, () => new FakeProvider(), { store, snapshot: store.latestSnapshot() });
    second.c.start();
    await runFor(second.c, 35);
    const calls = second.providers.get('agent-1')!.calls;
    const gestures = (text: string): string[] => section(text, 'EVENTS:').filter((l) => l.startsWith('Blue waved at you') || l.startsWith('Blue bowed to you'));
    const newest = (i: number): string => String(calls[i].messages.at(-1)!.content);
    expect(gestures(newest(0))).toEqual(['Blue waved at you.', 'Blue bowed to you.']);
    expect(gestures(String(calls[1].messages[0].content))).toEqual(['Blue waved at you.', 'Blue bowed to you.']);   // kept once
    expect(gestures(newest(1))).toEqual([]);                                                                     // not given again
  });

  it('says on the island clock when the next reset comes, and nothing when no reset is left', async () => {
    expect(make(config(1), () => new FakeProvider()).c.liveState().nextReset).toBeNull();
    const { c } = make(config(1, { resetEveryHours: 0.25 }), () => new FakeProvider(), { lengthSecondsOverride: 1200 });
    expect(c.liveState().nextReset).toBe(c.world.clock.label(900));
    c.start();
    await runFor(c, 901);
    expect(c.liveState().life).toBe(2);
    expect(c.liveState().nextReset).toBeNull();            // the next one, at 1800 s, is after the end
  }, HEAVY_MS);

  it('the notice board comes back after a resume, with its read marks', async () => {
    const cfg = { ...config(2), world: fullWorld(1), askMood: false };
    const first = make(cfg, () => new FakeProvider());
    const agentRuns = (first.c as unknown as { agents: { cfg: { id: string }; body: { pos: { x: number; y: number } }; ctx: Parameters<typeof executeCall>[0] }[] }).agents;
    const red = agentRuns.find((x) => x.cfg.id === 'agent-1')!;
    const blue = agentRuns.find((x) => x.cfg.id === 'agent-2')!;
    for (const a of [red, blue]) a.body.pos = { ...a.body.pos, x: 19.5, y: 4 };
    const tools = toolsFor(cfg);
    expect(executeCall(red.ctx, { tool: 'post_notice', args: { text: 'First' } }, tools).ok).toBe(true);
    executeCall(blue.ctx, { tool: 'read_board', args: {} }, tools);
    executeCall(red.ctx, { tool: 'post_notice', args: { text: 'Second' } }, tools);
    executeCall(blue.ctx, { tool: 'react', args: { post: 'notice#1', word: 'nice' } }, tools);
    first.c.start();
    await runFor(first.c, 2);
    first.c.pause('user');

    const store = RunStore.open(first.store.dir);
    const second = make(cfg, () => new FakeProvider(), { store, snapshot: store.latestSnapshot() });
    const board = (second.c as unknown as { board: NoticeBoard }).board;
    expect(board.list().map((n) => n.text)).toEqual(['Second', 'First']);
    expect(board.list()[1].reactions).toEqual([{ agentId: 'agent-2', word: 'nice' }]);
    expect(board.unreadFor('agent-2')).toBe(1);
    expect(board.unreadFor('agent-1')).toBe(0);
    expect(board.post('agent-1', 'Third', 1).id).toBe('notice#3');
    // The owner's read-only view of the board: newest first, with the island time and no read marks.
    const shown = second.c.notices();
    expect(shown.map((n) => [n.id, n.author, n.text])).toEqual([['notice#3', 'agent-1', 'Third'], ['notice#2', 'agent-1', 'Second'], ['notice#1', 'agent-1', 'First']]);
    expect(shown[2].reactions).toEqual([{ agentId: 'agent-2', word: 'nice' }]);
    expect(shown[2].when).toMatch(/^Day \d+, \d\d:\d\d$/);
    expect(shown[0].auto).toBe(false);
  });

  it('to-dos, events and pending invitations come back after a resume', async () => {
    const cfg = { ...config(2), world: fullWorld(1), askMood: false };
    const first = make(cfg, () => new FakeProvider());
    const agentRuns = (first.c as unknown as { agents: { cfg: { id: string }; ctx: Parameters<typeof executeCall>[0] }[] }).agents;
    const red = agentRuns.find((x) => x.cfg.id === 'agent-1')!;
    const tools = toolsFor(cfg);
    expect(executeCall(red.ctx, { tool: 'add_todo', args: { text: 'Fish' } }, tools).ok).toBe(true);
    expect(executeCall(red.ctx, { tool: 'create_event', args: { title: 'Picnic', place: 'lake', time: '18:00' } }, tools).ok).toBe(true);
    expect(executeCall(red.ctx, { tool: 'invite', args: { agent: 'Blue', event: 'event#1' } }, tools).ok).toBe(true);
    first.c.start();
    await runFor(first.c, 2);
    first.c.pause('user');

    const store = RunStore.open(first.store.dir);
    const second = make(cfg, () => new FakeProvider(), { store, snapshot: store.latestSnapshot() });
    const plans = (second.c as unknown as { plans: Plans }).plans;
    expect(plans.todos('agent-1')).toEqual(['Fish']);
    expect(plans.events().map((e) => [e.id, e.title, e.invitees])).toEqual([['event#1', 'Picnic', ['agent-2']]]);
    second.c.start();
    await runFor(second.c, 35);
    const calls = second.providers.get('agent-2')!.calls.map((c) => JSON.stringify(c));
    expect(calls[0].split("Red invited you to 'Picnic' at the pond, Day 1 18:00.")).toHaveLength(2);
    expect(JSON.stringify(second.providers.get('agent-2')!.calls)).not.toContain('Fish');
  });

  it('skips turn on two unusable replies and keeps going', async () => {
    const { c, store } = make(config(), () => new FakeProvider({ script: ['nope', 'nope', VALID] }));
    c.start();
    await runFor(c, 35);
    const ds = decisions(store);
    expect(ds.map((d) => d.t)).toEqual([0, 30]);
    expect(ds[0].skipped).toBe(true);
    expect(ds[1].skipped).toBe(false);
    expect(c.liveState().status).toBe('running');
  });

  // Stage 2 Task 2.3: each agent thinks every 30 s at its own phase (0 and 15); the step order's rotation (Ruling AL) is
  // turnTaking.test.ts's 'the step order rotates each turn'.
  it('gives two agents the same turns, each at its own phase', async () => {
    const cfg = config(2);
    const [first, second] = phaseOrder(cfg.world.seed, 1, cfg.agents.map((a) => a.id));
    const { c, store } = make(cfg, () => new FakeProvider());
    c.start();
    await runFor(c, 110);
    const ds = decisions(store);
    expect(ds.filter((d) => d.agentId === first).map((d) => d.t)).toEqual([0, 30, 60, 90]);
    expect(ds.filter((d) => d.agentId === second).map((d) => d.t)).toEqual([15, 45, 75, 105]);
  });

  it('delivers speech to the next observation and feeds it with its volume', async () => {
    const say = (tool: string) => JSON.stringify({ thought: 't', mood: null, actions: [{ tool, args: { text: 'hello there' } }] });
    const cfg = { ...config(2), world: fullWorld(1), askMood: false };
    const { c, providers } = make(cfg, (id) => new FakeProvider({ script: [id === 'agent-1' ? say('shout') : VALID, VALID] }));
    const feed: ControllerEvent[] = [];
    c.on((e) => { if (e.type === 'feed') feed.push(e); });
    c.start();
    await runFor(c, 35);
    // Stage 2 Task 2.3: Red thinks at 0 and Blue at 15, so Blue hears it at its very next turn, its first.
    const blueFirst = JSON.stringify(providers.get('agent-2')!.calls[0]);
    expect(blueFirst).toContain('YOU HEAR:');
    expect(blueFirst).toContain('Red shouts: \\"hello there\\"');
    const speech = feed.map((e) => (e.type === 'feed' ? e.item : null)).find((i) => i?.kind === 'speech');
    expect(speech).toMatchObject({ agentId: 'agent-1', volume: 'shout', text: 'hello there' });
  });

  it('the observation after the third failure carries the notice', async () => {
    const eat = JSON.stringify({ thought: 't', mood: null, actions: [{ tool: 'eat', args: { item: 'berries' } }] });
    const { c, store, providers } = make(config(1, NO_INTERVIEW), () => new FakeProvider({ script: [eat] }));
    c.start();
    await runFor(c, 125);
    const fails = events(store).filter((e): e is Extract<RunEvent, { type: 'action' }> => e.type === 'action' && e.tool === 'eat' && !e.ok);
    expect(fails.length).toBeGreaterThanOrEqual(3);
    const msg = fails[0].message.split('\n')[0];
    const notice = `eat has failed 3 times: ${msg[0].toLowerCase()}${msg.slice(1)}`;
    const calls = providers.get('agent-1')!.calls.map((r) => JSON.stringify(r));
    expect(calls[2]).not.toContain('has failed 3 times');
    expect(calls[3]).toContain(notice.replace(/"/g, '\\"'));
  });

  it("gives every agent the run's StuckWatch, which forgets the dead and is cleared at a reset (Task 1.3)", () => {
    const { c } = make(config(2), () => new FakeProvider());
    const runner = c as unknown as { agents: { ctx: Parameters<typeof executeCall>[0] }[]; kill(a: unknown, cause: string): void; reset(): void };
    const agents = runner.agents;
    const watch = agents[0].ctx.sys.stuck;
    expect(watch).toBeInstanceOf(StuckWatch);
    expect(agents).toHaveLength(2);
    for (const a of agents) expect(a.ctx.sys.stuck).toBe(watch);
    const clear = vi.spyOn(watch!, 'clear');
    runner.kill(agents[1], 'thirst');
    expect(clear).toHaveBeenCalledWith('agent-2');
    runner.reset();
    expect(clear).toHaveBeenLastCalledWith();
    for (const a of agents) expect(a.ctx.sys.stuck).toBe(watch);
  });

  it('a rescue after 3 failed walks is the last of those results: no "has failed 3 times" notice follows it (Task 1.3)', async () => {
    const go = JSON.stringify({ thought: 't', mood: null, actions: [{ tool: 'go_to', args: { target: '0,-10' } }] });
    const { c, store, providers } = make(config(1, NO_INTERVIEW), () => new FakeProvider({ script: [go] }));
    const red = (c as unknown as { agents: { body: AgentBody }[] }).agents[0].body;
    // Red walled in where he stands: stone 3 m high round a square 2 m across on the flat ground at h 1.
    const g = c.world.grid;
    const [i0, j0] = g.cellOf(red.pos.x - 1, red.pos.y - 1, 0);
    const [i1, j1] = g.cellOf(red.pos.x + 1, red.pos.y + 1, 0);
    const k0 = Math.round((red.pos.h - g.dims.h0) / 0.25);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      if (i === i0 || i === i1 || j === j0 || j === j1) for (let k = k0; k < k0 + 12; k++) g.set(i, j, k, B.Stone);
    }
    (c as unknown as { nav: NavGrid }).nav.rebuild(red.pos.x - 2, red.pos.y - 2, red.pos.x + 2, red.pos.y + 2);
    c.start();
    await runFor(c, 95);
    const evs = events(store);
    const walks = evs.filter((e): e is Extract<RunEvent, { type: 'action' }> => e.type === 'action' && e.tool === 'go_to');
    expect(walks.slice(0, 3).map((e) => e.ok)).toEqual([false, false, false]);
    expect(evs.filter((e) => e.type === 'rescue')).toHaveLength(1);
    const calls = providers.get('agent-1')!.calls.map((r) => JSON.stringify(r));
    expect(calls.length).toBeGreaterThanOrEqual(4);
    expect(calls[3]).toContain(RESCUED_TEXT);
    expect(calls[3].lastIndexOf("go_to: You can't get all the way there")).toBeLessThan(calls[3].indexOf(RESCUED_TEXT));
    for (const call of calls) expect(call).not.toContain('has failed 3 times');
  }, HEAVY_MS);

  it('finishes at the length override', async () => {
    const { c, store } = make(config(1, NO_INTERVIEW), () => new FakeProvider(), { lengthSecondsOverride: 60 });
    c.start();
    await runFor(c, 100);
    expect(c.liveState().status).toBe('finished');
    expect(c.world.t).toBeCloseTo(60, 6);
    expect(store.meta.status).toBe('finished');
    expect(events(store).some((e) => e.type === 'finished')).toBe(true);
    expect(store.latestSnapshot()?.t).toBeCloseTo(60, 6);
  });
});

describe('RunController.dropItem (Task 3.7)', () => {
  it('drops an unowned item, marks it on the timeline and shows it at once, even while paused', async () => {
    const { c, store } = make(config(), () => new FakeProvider());
    const pushed: ControllerEvent[] = [];
    c.on((e) => pushed.push(e));
    c.start();
    expect(c.dropItem('ball', 0, 0)).toMatchObject({ ok: true });
    c.pause('user');
    expect(c.dropItem('pickaxe', 3, 3).ok).toBe(true);
    const types = events(store).map((e) => e.type);
    expect(types.filter((t) => t === 'drop')).toHaveLength(2);
    expect(events(store).find((e) => e.type === 'item_spawned')).toMatchObject({ kind: 'ball', by: 'user' });
    const added = pushed.flatMap((e) => (e.type === 'delta' ? e.delta.itemsAdded.map((i) => i.kind) : []));
    expect(added).toEqual(['ball', 'pickaxe']);
    expect([...c.world.items.values()].filter((i) => i.kind === 'ball')[0].owner).toBeNull();
  });

  it('saves an item dropped while paused at once, so quitting then keeps it and its drop line (final review M1)', async () => {
    const { c, store } = make(config(), () => new FakeProvider());
    c.start();
    await runFor(c, 1);
    c.pause('user');
    expect(c.dropItem('pickaxe', 3, 3).ok).toBe(true);
    // The app quits now (a paused run is not stopped): a fresh store reads only what is on disk.
    const onDisk = RunStore.open(store.dir);
    expect(onDisk.readEvents().filter((e) => e.type === 'drop').map((e) => (e.type === 'drop' ? e.kind : ''))).toEqual(['pickaxe']);
    expect(onDisk.latestSnapshot()!.items.some((i) => i.kind === 'pickaxe')).toBe(true);
  });

  it('a drop while paused that can not be saved says so in plain words, never with a local path (review M1)', async () => {
    const { c, store } = make(config(), () => new FakeProvider());
    c.start();
    await runFor(c, 1);
    c.pause('user');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(store, 'updateMeta').mockImplementation(() => { throw new Error('EPERM: operation not permitted, rename C:/runs/meta.json.tmp'); });
    try {
      const r = c.dropItem('pickaxe', 3, 3);
      expect(r.ok).toBe(true);                            // it is on the island
      expect(r.message).toMatch(/^You dropped .+ onto the island, but the run couldn't be saved: if AIsland closes now, it may be gone \(details are in the log\)\.$/);
      expect(c.sendMessage('agent-1', 'Hello').message).toMatch(/^Sent to Red, but the run couldn't be saved: /);   // a message too
      expect(log).toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('refuses outside the island, an unknown kind and an ended run', async () => {
    const { c } = make(config(), () => new FakeProvider());
    c.start();
    expect(c.dropItem('ball', 0, 500)).toEqual({ ok: false, message: 'That spot is outside the island.' });
    expect(c.dropItem('banana', 0, 0).ok).toBe(false);
    expect(c.dropItem('big_rock', 0, 0).ok).toBe(false);
    await c.stop();
    expect(c.dropItem('ball', 0, 0)).toEqual({ ok: false, message: 'This run is over.' });
  });

  it('a walkie-talkie pair: one drop line, two walkie-talkies shown at once, and the message names the pair (Task 3.10)', async () => {
    const { c, store } = make(config(), () => new FakeProvider());
    const pushed: ControllerEvent[] = [];
    c.on((e) => pushed.push(e));
    c.start();
    c.pause('user');
    // Ruling OO: the message names it as the timeline and the highlights do, with its "a" (every kind does: "a pickaxe").
    expect(c.dropItem('walkie_talkie', 3, 3)).toEqual({ ok: true, message: 'You dropped a walkie-talkie pair onto the island.' });
    expect(events(store).filter((e) => e.type === 'drop').map((e) => (e.type === 'drop' ? e.kind : ''))).toEqual(['walkie_talkie']);
    const added = pushed.flatMap((e) => (e.type === 'delta' ? e.delta.itemsAdded.map((i) => i.kind) : []));
    expect(added).toEqual(['walkie_talkie', 'walkie_talkie']);
    expect(c.dropItem('pickaxe', 3, 3).message).toBe('You dropped a pickaxe onto the island.');
    expect(c.dropItem('running_shoes', 3, 3).message).toBe('You dropped running shoes onto the island.');
  });
});
