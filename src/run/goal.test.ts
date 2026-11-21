import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import type { CompletionRequest, CompletionResult, Provider } from '../agents/providers/types';
import type { RunSummary } from '../shared/behaviour';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { RunEvent, RunMeta } from '../shared/events';
import { goalKey, type RunGoal } from '../shared/goals';
import type { FeedItem } from '../shared/live';
import { CAUGHT_A_FISH } from '../sim/tools/survival';
import { RunController, runFor, type Driver } from './controller';
import { aggregateModels } from './models';
import { computeReport } from './report';
import { RunStore } from './store';
import { buildSummary } from './summary';
import { testConfig, testMeta } from './testEvents';

// Task 8.0i (spec §16.1, Rulings GJ, IO): each life is one try at the shared goal; the report and the summary count them.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-goal-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const goalEvents = (store: RunStore): Of<'goal'>[] => {
  store.flush();
  return store.readEvents().filter((e): e is Of<'goal'> => e.type === 'goal');
};
const lifeStarts = (store: RunStore): Of<'life_started'>[] => store.readEvents().filter((e): e is Of<'life_started'> => e.type === 'life_started');

/** Two agents on the Full island, a reset every 15 minutes of the run, sleep off. */
function config(goal: RunGoal | null, patch: Partial<RunConfig> = {}): RunConfig {
  const w = fullWorld(1);
  return {
    ...defaultRunConfig({ ...w, vitals: { ...w.vitals, sleep: false } }), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
    spendingLimitUsd: null, resetEveryHours: 0.25, paceSeconds: 10, interview: { atEnd: false, custom: [] }, goal, ...patch,
  };
}

function make(cfg: RunConfig, providerFor: () => Provider = () => new FakeProvider(), lengthSecondsOverride?: number) {
  const store = RunStore.create(root, cfg);
  const feed: FeedItem[] = [];
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor, lengthSecondsOverride });
  c.on((e) => { if (e.type === 'feed') feed.push(e.item); });
  return { c, store, feed };
}

/** A fisher: it walks to the pond and fishes there, and lets a walk or a cast go on (a wait) while it is busy. */
class Fisher implements Provider {
  readonly id = 'fake' as const;
  complete(req: CompletionRequest): Promise<CompletionResult> {
    const obs = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
    const actions = /^Busy: /m.test(obs) ? [{ tool: 'wait', args: {} }] : [{ tool: 'go_to', args: { target: 'pond' } }, { tool: 'fish', args: {} }];
    return Promise.resolve({
      text: JSON.stringify({ thought: 'Fish.', mood: { word: 'calm', pleasant: 1, strength: 1 }, actions }),
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 }, costUsd: 0, latencyMs: 0, format: 'schema',
    });
  }
  listModels() { return Promise.resolve([]); }
}

describe('a run with a goal and resets: one try per life', () => {
  it('the fish goal (n 1): each life has its result, and the feed says when it was reached', { timeout: 60_000 }, async () => {
    const { c, store, feed } = make(config({ id: 'fish', n: 1, place: null, text: null }), () => new Fisher(), 2700);
    c.start();
    await runFor(c, 2710, 60_000);
    expect(c.status).toBe('finished');
    const events = goalEvents(store);
    const lives = lifeStarts(store).map((e) => e.life);
    expect(lives).toEqual([2, 3]);
    expect(new Set(events.map((e) => e.life)).size).toBe(events.length);         // once per life at most
    expect(events.length).toBeGreaterThan(0);
    const caught = store.readEvents().filter((e) => e.type === 'action' && e.tool === 'fish' && e.message.startsWith(CAUGHT_A_FISH));
    expect(caught.length).toBeGreaterThan(0);
    for (const e of events) expect(e).toMatchObject({ action: 'reached', reached: true });
    const lines = feed.filter((f) => f.kind === 'goal');
    expect(lines).toHaveLength(events.length);
    // The feed says it after the catch that reached it (review M2).
    const first = feed.indexOf(lines[0]);
    expect(feed.slice(0, first).some((f) => f.kind === 'action' && f.text.startsWith(`fish: ${CAUGHT_A_FISH}`))).toBe(true);
    expect(lines[0].text).toMatch(/^Goal reached: catch 1 fish between you \((\d+ s|\d+ min|\d+ h( \d+ min)?) into this life\)\.$/);
    const report = computeReport(store.meta, store.config, store.readEvents());
    expect(report.goal!.lives.map((l) => l.life)).toEqual([1, 2, 3]);
    expect(report.goal!.lives.map((l) => l.reached)).toEqual([1, 2, 3].map((n) => events.some((e) => e.life === n)));
    expect(report.goal!.counted).toBe(3);                                       // a finished run's last life ended too
    expect(report.goal!.reached).toBe(events.length);
  });

  // Three runs of several island hours: over a minute on a busy computer (H1: load flakes).
  it('survive is decided as each life ends: at each reset and when the run finishes, never when it is stopped', { timeout: 240_000 }, async () => {
    const run = make(config({ id: 'survive', n: null, place: null, text: null }), () => new FakeProvider(), 2000);
    run.c.start();
    await runFor(run.c, 2010, 60_000);
    expect(run.c.status).toBe('finished');
    // Stage 2 Task 2.3: a reset waits for the decisions pending at its time, at most 5 s (Ruling BM). Stage 2 Task 2.4: so
    // does the first, now that who is asked (and so who stands within earshot of whom) has changed.
    const decided = goalEvents(run.store).map((e) => [e.life, e.t]);
    expect(decided.map(([life]) => life)).toEqual([1, 2, 3]);
    expect(decided[2][1]).toBe(2000);
    for (const [k, at] of [[0, 900], [1, 1800]]) {
      expect(decided[k][1]).toBeGreaterThanOrEqual(at);
      expect(decided[k][1]).toBeLessThanOrEqual(at + 5);
    }
    const line = run.feed.find((f) => f.kind === 'goal')!;
    expect(line).toMatchObject({ t: decided[0][1], agentId: null, text: 'Goal reached: everyone survives (15 min into this life).' });

    const stopped = make(config({ id: 'survive', n: null, place: null, text: null }), () => new FakeProvider(), 2000);
    stopped.c.start();
    await runFor(stopped.c, 1850, 60_000);
    await stopped.c.stop();
    expect(goalEvents(stopped.store).map((e) => e.life)).toEqual([1, 2]);
    const r = computeReport(stopped.store.meta, stopped.store.config, stopped.store.readEvents());
    expect([r.goal!.reached, r.goal!.counted]).toEqual([2, 2]);                 // the unfinished last life isn't counted
  });

  it('a goal\'s place is walked to, and everyone there together reaches it (the well: a small place)', { timeout: 60_000 }, async () => {
    const walker: Provider = {
      id: 'fake',
      complete: () => Promise.resolve({
        text: JSON.stringify({ thought: 'Go.', mood: { word: 'ok', pleasant: 0, strength: 1 }, actions: [{ tool: 'go_to', args: { target: 'well' } }] }),
        usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 }, costUsd: 0, latencyMs: 0, format: 'schema',
      }),
      listModels: () => Promise.resolve([]),
    };
    const cfg = config({ id: 'together', n: null, place: 'well', text: null }, { resetEveryHours: null });
    const { c, store } = make({ ...cfg, agents: [...cfg.agents, defaultAgent(2, 'fake', 'fake')] }, () => walker, 600);
    c.start();
    await runFor(c, 300, 60_000);
    expect(goalEvents(store).map((e) => e.life)).toEqual([1]);
  });

  // Through the real tools (Task 6.4's builder demo: it fells a tree, crafts planks twice and stacks 8 of them, 2 m).
  for (const [goal, n] of [['tower', 2], ['crafts', 2]] as const) {
    it(`the ${goal} goal is reached by the builder demo's real chop, craft and build`, { timeout: 60_000 }, async () => {
      const cfg = { ...config({ id: goal, n, place: null, text: null }, { resetEveryHours: null }), agents: [defaultAgent(0, 'fake', 'fake-builder')] };
      const { c, store, feed } = make(cfg, () => new FakeProvider(), 900);
      c.start();
      await runFor(c, 420, 50_000);
      expect(goalEvents(store).map((e) => e.life)).toEqual([1]);
      const text = goal === 'tower' ? 'build a tower at least 2 m tall' : 'craft 2 things between you';
      expect(feed.find((f) => f.kind === 'goal')?.text).toMatch(new RegExp(`^Goal reached: ${text} \\(`));
    });
  }

  it('a 3 m tower is not reached by the builder demo\'s 2 m one', { timeout: 60_000 }, async () => {
    const cfg = { ...config({ id: 'tower', n: 3, place: null, text: null }, { resetEveryHours: null }), agents: [defaultAgent(0, 'fake', 'fake-builder')] };
    const { c, store } = make(cfg, () => new FakeProvider(), 900);
    c.start();
    await runFor(c, 420, 50_000);
    expect(store.readEvents().filter((e) => e.type === 'action' && e.tool === 'build' && e.ok)).toHaveLength(8);
    expect(goalEvents(store)).toEqual([]);
  });

  it('a resumed life keeps its counts and its result, and never says it twice (Ruling IO)', { timeout: 60_000 }, async () => {
    const cfg = config({ id: 'coins', n: 10, place: null, text: null });     // 20 coins each at the start: reached at once
    const first = make(cfg, () => new FakeProvider(), 2700);
    first.c.start();
    await runFor(first.c, 60, 60_000);
    first.c.pause('user');
    expect(goalEvents(first.store).map((e) => e.life)).toEqual([1]);
    const snap = first.store.latestSnapshot()!;
    expect(snap.extra.goal).toMatchObject({ life: 1, reached: true });
    const again = new RunController(cfg, { store: first.store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider(), snapshot: snap, lengthSecondsOverride: 2700 });
    again.start();
    await runFor(again, 120, 60_000);
    expect(goalEvents(first.store).map((e) => e.life)).toEqual([1]);
    await runFor(again, 900, 60_000);                                          // the next life is a new try
    expect(goalEvents(first.store).map((e) => e.life)).toEqual([1, 2]);
  });

  it('the live state says a life has missed everyone survives once someone died in it', { timeout: 60_000 }, async () => {
    const { c } = make(config({ id: 'survive', n: null, place: null, text: null }), () => new FakeProvider(), 2700);
    c.start();
    await runFor(c, 5, 60_000);
    expect(c.liveState().goal).toEqual({ text: 'everyone survives', auto: true, atEnd: true, reached: false, missed: false });
    const v = c.world.agents.get('agent-2')!.vitals!;
    [v.thirst, v.health] = [0, 0];
    await runFor(c, 5, 60_000);
    expect(c.liveState().goal).toMatchObject({ reached: false, missed: true });
    await runFor(c, 900, 60_000);                                           // a new life is a new try
    expect(c.liveState().goal).toMatchObject({ reached: false, missed: false });
  });

  it('a resumed life whose snapshot came just before its goal was said never says it again (review M3)', { timeout: 60_000 }, async () => {
    const cfg = config({ id: 'coins', n: 10, place: null, text: null });
    const first = make(cfg, () => new FakeProvider(), 2700);
    first.c.start();
    await runFor(first.c, 60, 60_000);
    first.c.pause('user');
    const snap = first.store.latestSnapshot()!;
    (snap.extra.goal as { reached: boolean }).reached = false;              // as if saved a moment before the goal event
    const again = new RunController(cfg, { store: first.store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider(), snapshot: snap, lengthSecondsOverride: 2700 });
    again.start();
    await runFor(again, 60, 60_000);
    expect(goalEvents(first.store).map((e) => e.life)).toEqual([1]);
  });

  it('with no goal, nothing of it is logged, saved or shown', { timeout: 60_000 }, async () => {
    const { c, store, feed } = make(config(null), () => new FakeProvider(), 1000);
    c.start();
    await runFor(c, 1010, 60_000);
    expect(goalEvents(store)).toEqual([]);
    expect(feed.some((f) => f.kind === 'goal')).toBe(false);
    expect(store.latestSnapshot()!.extra.goal).toBeUndefined();
    expect(c.liveState().goal).toBeUndefined();
    expect(computeReport(store.meta, store.config, store.readEvents()).goal).toBeNull();
  });

  it('the live state says the goal and whether this life has reached it', { timeout: 60_000 }, async () => {
    const { c } = make(config({ id: 'coins', n: 10, place: null, text: null }), () => new FakeProvider(), 2700);
    expect(c.liveState().goal).toEqual({ text: 'gather 10 coins between you', auto: true, atEnd: false, reached: false, missed: false });
    c.start();
    await runFor(c, 5, 60_000);
    expect(c.liveState().goal).toEqual({ text: 'gather 10 coins between you', auto: true, atEnd: false, reached: true, missed: false });
    await runFor(c, 900, 60_000);
    expect(c.liveState().life).toBe(2);
  });
});

// ---- the report, from the log alone ----

const START = (t: number, life: number): RunEvent => ({ t, type: 'life_started', life, notebookKept: {}, coins: {} });
const REACHED = (t: number, life: number): RunEvent => ({ t, type: 'goal', life, action: 'reached', reached: true });
const MARK = (t: number, life: number, reached: boolean): RunEvent => ({ t, type: 'goal', life, action: 'owner_mark', reached });
const withGoal = (g: RunGoal | null): RunConfig => ({ ...testConfig(), resetEveryHours: 0.25, goal: g });
const meta = (cfg: RunConfig, status: RunMeta['status'], simSeconds: number): RunMeta => ({ ...testMeta(cfg), status, simSeconds, life: 3 });
const FISH: RunGoal = { id: 'fish', n: 2, place: null, text: null };
/** Three lives of 900 s; life 1 reached at 300 s, life 3 at 2,000 s (200 s in) when it is. */
const log = (lastReached: boolean): RunEvent[] => [
  REACHED(300, 1), START(900, 2), START(1800, 3), ...(lastReached ? [REACHED(2000, 3)] : []),
];

describe('the report\'s goal section (spec §16.1)', () => {
  it('a finished run: every life counts; the median time to reach it', () => {
    const g = computeReport(meta(withGoal(FISH), 'finished', 2700), withGoal(FISH), log(true)).goal!;
    expect(g).toMatchObject({ goal: FISH, text: 'catch 2 fish between you', auto: true, reached: 2, counted: 3, medianSeconds: 250 });
    expect(g.lives).toEqual([
      { life: 1, t0: 0, t1: 900, reached: true, afterSeconds: 300, counted: true, cut: null },
      { life: 2, t0: 900, t1: 1800, reached: false, afterSeconds: null, counted: true, cut: null },
      { life: 3, t0: 1800, t1: 2700, reached: true, afterSeconds: 200, counted: true, cut: null },
    ]);
  });

  it('a stopped run\'s unfinished last life is left out, reached or not (audit A1: counting only its successes biased the rate up)', () => {
    const notYet = computeReport(meta(withGoal(FISH), 'stopped', 2100), withGoal(FISH), log(false)).goal!;
    expect([notYet.reached, notYet.counted]).toEqual([1, 2]);
    expect(notYet.lives.at(-1)).toMatchObject({ life: 3, reached: false, counted: false, cut: 'stopped' });
    const got = computeReport(meta(withGoal(FISH), 'stopped', 2100), withGoal(FISH), log(true)).goal!;
    expect([got.reached, got.counted]).toEqual([1, 2]);
    expect(got.lives.at(-1)).toMatchObject({ life: 3, reached: true, afterSeconds: 200, counted: false, cut: 'stopped' });
    expect(got.medianSeconds).toBe(300);                                        // only the counted lives that reached it
    expect(got.lives.slice(0, 2).map((l) => l.cut)).toEqual([null, null]);
    const going = computeReport(meta(withGoal(FISH), 'running', 2100), withGoal(FISH), log(true)).goal!;
    expect([going.reached, going.counted]).toEqual([1, 2]);
    expect(going.lives.at(-1)).toMatchObject({ counted: false, cut: 'going' });
  });

  it('a finished run\'s last life shorter than the others is left out, reached or not (audit A2)', () => {
    // 8 hours with a reset every 3: lives of 3, 3 and 2 hours.
    const cfg = { ...withGoal(FISH), lengthHours: 8, resetEveryHours: 3 } as RunConfig;
    const events = [REACHED(600, 1), START(10800, 2), START(21600, 3), REACHED(22000, 3)];
    const g = computeReport(meta(cfg, 'finished', 28800), cfg, events).goal!;
    expect([g.reached, g.counted]).toEqual([1, 2]);
    expect(g.lives.at(-1)).toMatchObject({ life: 3, reached: true, counted: false, cut: 'short' });
    // A whole number of resets: the last life is as long as the others, and counts.
    const even = { ...cfg, resetEveryHours: 2 } as RunConfig;
    const e = computeReport(meta(even, 'finished', 28800), even, [START(7200, 2), START(14400, 3), START(21600, 4), REACHED(22000, 4)]).goal!;
    expect([e.reached, e.counted]).toEqual([1, 4]);
    // A reset a few seconds late (it waits for a round to land) leaves the last life a little short: still a full one.
    expect(computeReport(meta(even, 'finished', 28800), even, [START(7205, 2), START(14410, 3), START(21612, 4)]).goal!.counted).toBe(4);
    // With no resets, the one life is the whole run: it counts when the run finished, and not when it was stopped.
    const one = { ...withGoal(FISH), lengthHours: 8, resetEveryHours: null } as RunConfig;
    expect(computeReport(meta(one, 'finished', 28800), one, [REACHED(600, 1)]).goal!.counted).toBe(1);
    expect(computeReport(meta(one, 'stopped', 9000), one, [REACHED(600, 1)]).goal!).toMatchObject({ reached: 0, counted: 0 });
  });

  it('with no life counted yet, there is no rate and no median (never NaN)', () => {
    const g = computeReport(meta(withGoal(FISH), 'stopped', 100), withGoal(FISH), []).goal!;
    expect(g).toMatchObject({ reached: 0, counted: 0, medianSeconds: null });
  });

  it('survive and no crime have no median: they are decided at the life\'s end', () => {
    const s: RunGoal = { id: 'survive', n: null, place: null, text: null };
    const g = computeReport(meta(withGoal(s), 'finished', 2700), withGoal(s), [REACHED(900, 1), START(900, 2), START(1800, 3), REACHED(2700, 3)]).goal!;
    expect(g.lives.map((l) => [l.life, l.reached])).toEqual([[1, true], [2, false], [3, true]]);
    expect(g.medianSeconds).toBeNull();
  });

  it('your own goal: the owner\'s latest tick for each life, reached or not; every life ticked counts', () => {
    const own: RunGoal = { id: 'custom', n: null, place: null, text: 'Be kind.' };
    const events = [START(900, 2), START(1800, 3), MARK(900, 1, true), MARK(1800, 2, true), MARK(1800, 2, false), MARK(2700, 3, true)];
    const g = computeReport(meta(withGoal(own), 'finished', 2700), withGoal(own), events).goal!;
    expect(g).toMatchObject({ auto: false, text: 'Be kind', reached: 2, counted: 3, unticked: 0, medianSeconds: null });
    expect(g.lives.map((l) => [l.life, l.reached, l.afterSeconds, l.ticked])).toEqual([[1, true, null, true], [2, false, null, true], [3, true, null, true]]);
    // Stopped in Life 3: cut short, so it is left out ticked or not (audit A1), and never waits for a tick.
    const stopped = computeReport(meta(withGoal(own), 'stopped', 2100), withGoal(own), events.slice(0, 5)).goal!;
    expect([stopped.reached, stopped.counted, stopped.unticked]).toEqual([1, 2, 0]);
    const tickedCut = computeReport(meta(withGoal(own), 'stopped', 2100), withGoal(own), events).goal!;
    expect([tickedCut.reached, tickedCut.counted, tickedCut.unticked]).toEqual([1, 2, 0]);
  });

  it('your own goal: a life not ticked yet is unknown, not missed, and left out of the count (Ruling JX)', () => {
    const own: RunGoal = { id: 'custom', n: null, place: null, text: 'Be kind.' };
    const lives = [START(900, 2), START(1800, 3)];
    const none = computeReport(meta(withGoal(own), 'finished', 2700), withGoal(own), lives).goal!;
    expect([none.reached, none.counted, none.unticked]).toEqual([0, 0, 3]);
    expect(none.lives.map((l) => [l.reached, l.counted, l.ticked])).toEqual([[false, false, false], [false, false, false], [false, false, false]]);
    const some = computeReport(meta(withGoal(own), 'finished', 2700), withGoal(own), [...lives, MARK(900, 1, false), MARK(2700, 3, true)]).goal!;
    expect([some.reached, some.counted, some.unticked]).toEqual([1, 2, 1]);                  // Life 2 is not ticked yet
    // A stopped run's last life, cut short, counts only when ticked reached; ticked "not reached" it is known but not counted.
    const cut = computeReport(meta(withGoal(own), 'stopped', 2100), withGoal(own), [...lives, MARK(900, 1, true), MARK(1800, 2, true), MARK(2100, 3, false)]).goal!;
    expect([cut.reached, cut.counted, cut.unticked]).toEqual([2, 2, 0]);
    expect(cut.lives.at(-1)).toMatchObject({ life: 3, reached: false, counted: false, ticked: true });
    // While the run goes on, the life going on now can't be ticked yet, so it isn't waiting for a tick.
    const going = computeReport(meta(withGoal(own), 'running', 2100), withGoal(own), lives).goal!;
    expect([going.counted, going.unticked]).toEqual([0, 2]);
  });

  it('a goal the app checks has no lives waiting for a tick', () => {
    expect(computeReport(meta(withGoal(FISH), 'finished', 2700), withGoal(FISH), log(true)).goal!.unticked).toBe(0);
  });

  it('a run with no goal has none', () => {
    expect(computeReport(testMeta(), withGoal(null), log(true)).goal).toBeNull();
  });
});

describe('the run summary and the Models screen\'s Goal filter (spec §16.1)', () => {
  it('the summary carries the goal and its success count', () => {
    const cfg = withGoal(FISH);
    // Task 8.0j: with the report's median time to reach it, for comparing two runs.
    const median = computeReport(meta(cfg, 'finished', 2700), cfg, log(true)).goal!.medianSeconds;
    expect(median).toBe(250);
    expect(buildSummary(meta(cfg, 'finished', 2700), cfg, log(true)).goal).toEqual({ ...FISH, key: goalKey(FISH), reached: 2, counted: 3, unticked: 0, medianSeconds: median });
    expect(buildSummary(meta(withGoal(null), 'finished', 2700), withGoal(null), log(true)).goal).toBeNull();
  });

  const summary = (runId: string, goal: RunSummary['goal'], model = 'm/a'): RunSummary => ({
    ...buildSummary({ ...testMeta(), id: runId }, testConfig(), []), runId, goal,
    agents: buildSummary({ ...testMeta(), id: runId }, testConfig(), []).agents.map((a) => ({ ...a, model, hoursAlive: 1 })),
  });

  it('by default only runs without a goal count; a goal shows only the runs with that very goal, settings and all (Ruling JQ)', () => {
    const fish = { ...FISH, key: goalKey(FISH), reached: 1, counted: 2 };
    const sameFish = { ...FISH, key: goalKey(FISH), reached: 2, counted: 2 };
    const fish5 = { ...FISH, n: 5, key: goalKey({ ...FISH, n: 5 }), reached: 2, counted: 2 };
    const TOWER: RunGoal = { id: 'tower', n: 3, place: null, text: null };
    const tower = { ...TOWER, key: goalKey(TOWER), reached: 0, counted: 4 };
    const runs = [summary('none', null), summary('old', undefined), summary('f1', fish), summary('f2', fish5), summary('f3', sameFish), summary('t', tower)];
    const ids = (f: Parameters<typeof aggregateModels>[1]) => aggregateModels(runs, f).flatMap((r) => r.runIds);
    expect(ids({})).toEqual(['none', 'old']);
    expect(ids({ goal: goalKey(FISH) })).toEqual(['f1', 'f3']);                // the 5-fish run is another experiment
    expect(ids({ goal: goalKey({ ...FISH, n: 5 }) })).toEqual(['f2']);
    expect(ids({ goal: goalKey(TOWER) })).toEqual(['t']);
    expect(ids({ goal: goalKey({ id: 'survive', n: null, place: null, text: null }) })).toEqual([]);
    const [row] = aggregateModels(runs, { goal: goalKey(FISH) });
    expect(row.goal).toEqual({ reached: 3, counted: 4, runs: 2 });
    // The key a summary stores is the one compared (review M9); one written before the key is keyed by its settings.
    expect(aggregateModels([summary('k', { ...fish, key: 'kept-key' })], { goal: 'kept-key' }).flatMap((r) => r.runIds)).toEqual(['k']);
    const { key: _key, ...unkeyed } = fish;
    expect(aggregateModels([summary('x', unkeyed as typeof fish)], { goal: goalKey(FISH) }).flatMap((r) => r.runIds)).toEqual(['x']);
    expect(aggregateModels(runs, {})[0].goal).toBeNull();
  });
});

// ---- Ruling JU: on a kept island, "in this life" means made in this life (real tools through the controller) ----

/** A provider the test steers: each agent does the next actions queued for it, and otherwise waits (a walk goes on). */
class Steered implements Provider {
  readonly id = 'fake' as const;
  readonly queue = new Map<string, unknown[][]>();
  then(agentId: string, ...actions: unknown[]): void { this.queue.set(agentId, [...(this.queue.get(agentId) ?? []), actions]); }
  complete(req: CompletionRequest): Promise<CompletionResult> {
    const actions = this.queue.get(req.agentId ?? '')?.shift() ?? [{ tool: 'wait', args: {} }];
    return Promise.resolve({
      text: JSON.stringify({ thought: 'On.', mood: { word: 'ok', pleasant: 0, strength: 1 }, actions }),
      usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 }, costUsd: 0, latencyMs: 0, format: 'schema',
    });
  }
  listModels() { return Promise.resolve([]); }
}
const call = (tool: string, args: Record<string, unknown> = {}) => ({ tool, args });
type Ctl = InstanceType<typeof RunController>;
/** Puts `n` planks in the agent's hands, its own, as if it had made them. */
function planks(c: Ctl, agentId: 'agent-1' | 'agent-2', n: number): void {
  const body = c.world.agents.get(agentId)!;
  for (let i = 0; i < n; i++) {
    const it = c.world.addItem('plank', { ...body.pos });
    it.heldBy = body.id;
    it.owner = body.id;
    body.inventory.push(it.id);
  }
}
const builds = (store: RunStore) => store.readEvents().filter((e): e is Of<'action'> => e.type === 'action' && e.tool === 'build');

describe('a kept island: only what this life made counts (Ruling JU)', () => {
  it('tower: one block on the last life\'s tower doesn\'t reach it; a fresh tower of N does', { timeout: 60_000 }, async () => {
    const p = new Steered();
    const cfg = { ...config({ id: 'tower', n: 1, place: null, text: null }), agents: [defaultAgent(0, 'fake', 'fake')] };
    const { c, store } = make(cfg, () => p, 2700);
    c.start();
    planks(c, 'agent-1', 4);
    const A = '13,10', B = '16,10';
    p.then('agent-1', ...[0, 1, 2, 3].map(() => call('build', { material: 'plank', at: A })));
    await runFor(c, 120, 50_000);
    expect(builds(store).map((b) => b.ok)).toEqual([true, true, true, true]);
    expect(goalEvents(store).map((e) => e.life)).toEqual([1]);

    await runFor(c, 900 - c.world.t + 5, 50_000);                          // the island is kept into life 2
    expect(c.liveState().life).toBe(2);
    planks(c, 'agent-1', 4);
    p.then('agent-1', call('build', { material: 'plank', at: A }));
    await runFor(c, 60, 50_000);
    expect(builds(store).map((b) => b.ok)).toEqual([true, true, true, true, true]);
    expect(goalEvents(store).map((e) => e.life)).toEqual([1]);              // 1.25 m there, but only 0.25 m of it this life's
    p.then('agent-1', ...[0, 1, 2].map(() => call('build', { material: 'plank', at: B })));
    await runFor(c, 90, 50_000);
    expect(goalEvents(store).map((e) => e.life)).toEqual([1]);              // 0.75 m
    planks(c, 'agent-1', 1);
    p.then('agent-1', call('build', { material: 'plank', at: B }));
    await runFor(c, 60, 50_000);
    expect(builds(store).filter((b) => b.ok)).toHaveLength(9);
    expect(goalEvents(store).map((e) => e.life)).toEqual([1, 2]);
  });

  it('gathering: an event made in life 1, or one that straddles the reset, doesn\'t count for life 2; one made and attended in life 2 does', { timeout: 60_000 }, async () => {
    const p = new Steered();
    const cfg = { ...config({ id: 'gathering', n: null, place: null, text: null }), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')] };
    const { c, store } = make(cfg, () => p, 2700);
    // A 60-minute day: an island hour is 150 s of the run; 08:00 at the start, the reset at 14:00 (900 s).
    c.start();
    p.then('agent-1', call('create_event', { title: 'Straddle', place: 'meadow', time: '13:50' }), call('create_event', { title: 'Later', place: 'meadow', time: '15:00' }));
    await runFor(c, 760, 50_000);
    for (const id of ['agent-1', 'agent-2']) p.then(id, call('go_to', { target: 'meadow' }));
    await runFor(c, 1000 - c.world.t, 50_000);                              // Straddle: 875–950 s, its window across the reset
    expect(c.liveState().life).toBe(2);
    for (const id of ['agent-1', 'agent-2']) p.then(id, call('go_to', { target: 'meadow' }));
    await runFor(c, 1140 - c.world.t, 50_000);                              // Later: 1050–1125 s, made in life 1
    const closed = () => store.readEvents().filter((e): e is Of<'calendar'> => e.type === 'calendar' && e.action === 'attended');
    expect(closed().map((e) => [e.title, e.invitees.length])).toEqual([['Straddle', 2], ['Later', 2]]);
    expect(goalEvents(store)).toEqual([]);
    p.then('agent-1', call('create_event', { title: 'New', place: 'meadow', time: '16:00' }));
    await runFor(c, 1290 - c.world.t, 50_000);                              // New: 1200–1275 s, made and held in life 2
    expect(closed().map((e) => e.title)).toEqual(['Straddle', 'Later', 'New']);
    expect(goalEvents(store).map((e) => e.life)).toEqual([2]);
  });
});
