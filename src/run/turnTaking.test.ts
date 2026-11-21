import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import type { CompletionRequest, CompletionResult } from '../agents/providers/types';
import { SMARTER_OFF, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { dist2 } from '../shared/geometry';
import type { FeedItem } from '../shared/live';
import { toolsFor } from '../sim/tools';
import { executeCall } from '../sim/tools/registry';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { cleanEvents } from './highlights';
import { inspectDecision } from './inspect';
import { RESET_TEXT } from './lives';
import { RunStore } from './store';
import { section } from './testEvents';
import { phaseOrder } from './turns';

/** Runs that go on for hundreds or thousands of island seconds: the 5 s default leaves no room under a full parallel suite. */
const HEAVY_MS = 60_000;

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-turns-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const SLOTS = [0, 1, 2, 3, 4] as const;
const NO_VITALS = { hunger: false, thirst: false, sleep: false, health: false };

/**
 * A Full island (talk on) with no vitals, so nobody sleeps, gets hungry or dies; pace 10. Smarter agents off (on in every
 * preset since Task 4.7): YOU REMEMBER would repeat the lines these tests count.
 */
function config(n: number, patch: Partial<RunConfig> = {}, seed = 1): RunConfig {
  const w = { ...fullWorld(seed), vitals: NO_VITALS, smarter: { ...SMARTER_OFF } };
  return {
    ...defaultRunConfig(w), agents: SLOTS.slice(0, n).map((i) => defaultAgent(i, 'fake', 'fake')), spendingLimitUsd: null,
    paceSeconds: 10, askMood: false, interview: { atEnd: false, custom: [] }, ...patch,
  };
}

function make(cfg: RunConfig, provider: (id: AgentId) => FakeProvider, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const providers = new Map<AgentId, FakeProvider>();
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {},
    providerFor: (a) => {
      const p = provider(a.id);
      providers.set(a.id, p);
      return p;
    },
    ...extra,
  });
  const feed: FeedItem[] = [];
  c.on((e) => { if (e.type === 'feed') feed.push(e.item); });
  return { c, store, providers, feed };
}

function events(store: RunStore): RunEvent[] {
  store.flush();
  return store.readEvents();
}
type Decision = Extract<RunEvent, { type: 'decision' }>;
type Action = Extract<RunEvent, { type: 'action' }>;
const isDecision = (e: RunEvent): e is Decision => e.type === 'decision';
const decisions = (store: RunStore): Decision[] => events(store).filter(isDecision);
const actions = (store: RunStore): Action[] => events(store).filter((e): e is Action => e.type === 'action');
const timesOf = (store: RunStore, id: AgentId): number[] => decisions(store).filter((d) => d.agentId === id).map((d) => d.t);

const reply = (tool: string, args: Record<string, unknown> = {}) => JSON.stringify({ thought: 't', mood: null, actions: [{ tool, args }] });
const LOOK = reply('look_around');
const ASK = reply('say', { text: 'Are you hungry?' });
const HEARD_ASK = 'says: "Are you hungry?"';

/** The text of a request's last message: the observation it was asked on. */
const lastMessage = (req: CompletionRequest | undefined): string => String(req?.messages.at(-1)?.content ?? '');

/** Puts an agent's body on the ground at (x, y) before the run starts. */
function place(c: RunController, id: AgentId, x: number, y: number): void {
  c.world.agents.get(id)!.pos = { x, y, h: c.world.grid.standH(x, y) };
}
/** Three dry spots on the Full island (seed 1), each more than 20 m from the others: nobody hears anybody. */
const FAR: [number, number][] = [[-20, 20], [20, 20], [20, -30]];

const ids = (cfg: RunConfig): AgentId[] => cfg.agents.map((a) => a.id);
/** The day-1 phase order: the first agent thinks at 0, the next one at pace/n, and so on (R-OF7). */
const dayOneOrder = (cfg: RunConfig): AgentId[] => phaseOrder(cfg.world.seed, 1, ids(cfg));

describe('staggered turns (R-OF7, Task 2.3)', () => {
  it("a lone agent keeps today's times", async () => {
    const { c, store } = make(config(1), () => new FakeProvider({ script: [LOOK] }));
    c.start();
    await runFor(c, 26);
    expect(timesOf(store, 'agent-1')).toEqual([0, 10, 20]);
    expect(actions(store).map((a) => a.startT ?? a.t)).toEqual([5, 15, 25]);
  });

  it('two agents think 5 s apart, each every 10 s', async () => {
    const cfg = config(2);
    const [first, second] = dayOneOrder(cfg);
    const { c, store } = make(cfg, () => new FakeProvider({ script: [LOOK] }));
    c.start();
    await runFor(c, 31);
    expect(timesOf(store, first)).toEqual([0, 10, 20]);
    expect(timesOf(store, second)).toEqual([5, 15, 25]);
  });

  it('a reply never crosses a question: a decision applies before the next agent in earshot looks', async () => {
    const cfg = config(3);
    const [asker, next, third] = dayOneOrder(cfg);
    const script = (id: AgentId) => [id === asker ? ASK : LOOK, LOOK];
    const { c, store, providers } = make(cfg, (id) => new FakeProvider({ script: script(id) }));
    const at = (id: AgentId) => c.world.agents.get(id)!.pos;
    expect(Math.max(dist2(at(asker), at(next)), dist2(at(asker), at(third)), dist2(at(next), at(third)))).toBeLessThan(5);
    c.start();
    await runFor(c, 4);
    const said = actions(store).find((a) => a.agentId === asker && a.tool === 'say')!;
    expect(said.ok).toBe(true);
    expect(said.t).toBeLessThan(3.4);                              // not at 5: the next agent looks at 3.3
    expect(lastMessage(providers.get(next)!.calls[0])).toContain(HEARD_ASK);

    // The asker's model is slow: island time waits before the next agent looks, and it is not asked meanwhile.
    const held = make(cfg, (id) => new FakeProvider({ script: script(id), manual: id === asker }));
    held.c.start();
    await runFor(held.c, 4);
    expect(held.c.world.t).toBeLessThan(3.4);
    expect(held.providers.get(next)!.calls).toHaveLength(0);
    held.providers.get(asker)!.release();
    await runFor(held.c, 1);
    expect(held.providers.get(next)!.calls).toHaveLength(1);
    expect(lastMessage(held.providers.get(next)!.calls[0])).toContain(HEARD_ASK);
  });

  it('agents out of earshot think at the same time', async () => {
    const cfg = config(3);
    const order = dayOneOrder(cfg);
    const { c, providers } = make(cfg, () => new FakeProvider({ manual: true }));
    ids(cfg).forEach((id, i) => place(c, id, ...FAR[i]));
    c.start();
    await runFor(c, 10);
    expect(c.world.t).toBeCloseTo(5, 6);                           // the first decision's apply time: its answer is out
    expect(order.map((id) => providers.get(id)!.calls.length)).toEqual([1, 1, 0]);   // the first two calls are out together
  });

  it('a slow model is waited for, never skipped', async () => {
    const { c, store, providers, feed } = make(config(1), () => new FakeProvider({ manual: true }));
    c.start();
    for (let i = 0; i < 100; i++) {                                // 50 ticks to its apply time, then 50 held
      await c.tick(0.1);
      await new Promise((r) => setImmediate(r));
    }
    expect(c.world.t).toBeCloseTo(5, 6);
    expect(c.liveState().agents[0].waiting).toBe(true);
    providers.get('agent-1')!.release();
    await runFor(c, 2);
    expect(c.world.t).toBeGreaterThan(5);
    expect(c.liveState().agents[0].waiting).toBe(false);
    expect(decisions(store).map((d) => [d.t, d.skipped])).toEqual([[0, false]]);
    expect(feed.some((f) => f.text.startsWith('Skipped a turn'))).toBe(false);
  });

  it('a reset due among pending decisions waits for them, then life 2 starts', async () => {
    const cfg = config(3, { resetEveryHours: 1 / 120 });           // a reset every 30 island seconds
    const { c, store, providers } = make(cfg, () => new FakeProvider({ script: [LOOK] }));
    ids(cfg).forEach((id, i) => place(c, id, ...FAR[i]));          // apart: each decision applies 5 s after its ask
    let callsAtReset: number[] = [];
    c.on((e) => {
      if (e.type === 'feed' && e.item.text === RESET_TEXT) callsAtReset = ids(cfg).map((id) => providers.get(id)!.calls.length);
    });
    c.start();
    await runFor(c, 50);
    const evs = events(store);
    const at = evs.findIndex((e) => e.type === 'world_event' && e.kind === 'reset');
    expect(at).toBeGreaterThan(0);
    const resetT = evs[at].t;
    expect(resetT).toBeGreaterThan(30);                            // the decision asked at 26.7 applies first, at 31.7
    expect(resetT).toBeLessThanOrEqual(35);
    const before = evs.slice(0, at).filter(isDecision);
    const after = evs.slice(at + 1).filter(isDecision);
    expect(before.every((d) => d.life === 1)).toBe(true);
    expect(after.every((d) => d.life === 2)).toBe(true);
    expect(after.every((d) => d.t >= resetT)).toBe(true);           // a turn the reset held is stamped in the new life
    expect(after.find((d) => d.agentId === dayOneOrder(cfg)[0])!.t).toBe(resetT);   // due at 30, asked as life 2 begins
    // Every call made in life 1 was applied before the reset; none is logged after it.
    expect(ids(cfg).map((id) => before.filter((d) => d.agentId === id).length)).toEqual(callsAtReset);
    expect(new Set(after.map((d) => d.agentId))).toEqual(new Set(ids(cfg)));   // everyone is asked again in life 2
  }, HEAVY_MS);

  it('a pending decision is rewound by a snapshot and asked again once after resume', async () => {
    const cfg = config(2);
    const [first, second] = dayOneOrder(cfg);
    const run1 = make(cfg, () => new FakeProvider({ script: [LOOK] }));
    run1.c.start();
    await runFor(run1.c, 2);                                       // the first agent's decision (t = 0) is still pending
    run1.c.pause('user');
    expect(decisions(run1.store)).toHaveLength(0);
    expect(run1.providers.get(first)!.calls).toHaveLength(1);
    expect(run1.providers.get(second)!.calls).toHaveLength(0);

    const store = RunStore.open(run1.store.dir);
    const run2 = make(cfg, () => new FakeProvider({ script: [LOOK] }), { store, snapshot: store.latestSnapshot() });
    run2.c.start();
    await runFor(run2.c, 10);
    expect(run2.providers.get(first)!.calls[0].messages).toHaveLength(1);   // asked again on a fresh conversation
    expect(timesOf(store, first)).toEqual([0]);                             // and applied once
    expect(timesOf(store, second)).toEqual([5]);
  });

  it('a heard line taken by a pending decision comes back once after a resume, in order', async () => {
    const cfg = config(2);
    const [listener, speaker] = dayOneOrder(cfg);
    const run1 = make(cfg, () => new FakeProvider({ script: [LOOK] }));
    const say = (text: string) => {
      const a = (run1.c as unknown as { agents: { cfg: { id: string }; ctx: Parameters<typeof executeCall>[0] }[] }).agents.find((x) => x.cfg.id === speaker)!;
      executeCall(a.ctx, { tool: 'say', args: { text } }, toolsFor(cfg));
    };
    say('zebra');                                                  // taken by the listener's turn at 0, not applied yet
    run1.c.start();
    await runFor(run1.c, 2);
    say('quokka');                                                 // arrives after it was asked: still waiting
    run1.c.pause('user');
    expect(decisions(run1.store)).toHaveLength(0);

    const store = RunStore.open(run1.store.dir);
    const run2 = make(cfg, () => new FakeProvider({ script: [LOOK] }), { store, snapshot: store.latestSnapshot() });
    run2.c.start();
    await runFor(run2.c, 15);
    const calls = run2.providers.get(listener)!.calls.map((x) => JSON.stringify(x));
    // The heard lines (YOU HEAR: 'Blue says: "zebra"'), not PEOPLE's quote of the last words (Task 4.4).
    const heard = (s: string, word: string): string[] => s.split(`says: \\"${word}\\"`);
    expect(heard(calls[0], 'zebra')).toHaveLength(2);              // each exactly once, in the order they were said
    expect(heard(calls[0], 'quokka')).toHaveLength(2);
    expect(calls[0].indexOf('zebra')).toBeLessThan(calls[0].indexOf('quokka'));
    expect(heard(calls[1], 'zebra')).toHaveLength(2);              // the next turn carries the history once, no new copy
    expect(heard(calls[1], 'quokka')).toHaveLength(2);
    // The lines given back after the resume are in YOU HEAR, so PEOPLE doesn't quote them again (Ruling MX); a later turn does.
    expect(calls[0]).not.toContain('Last heard');
    expect(calls[1]).toMatch(/Last heard \([^)]*\): \\"quokka\\"/);
  });

  // Task 4.7 fix round 1 (review M6): Smarter agents is on by default, and YOU REMEMBER may repeat what was heard, so this
  // asks only YOU HEAR: the lines given back after the resume are there once, in order, and the history keeps them once.
  it('with Smarter agents on (the default), a heard line taken by a pending decision comes back once in YOU HEAR after a resume', async () => {
    const base = config(2);
    const cfg: RunConfig = { ...base, world: { ...base.world, smarter: { on: true, dayPlans: true, thinkBack: false, remember: true } } };
    const [listener, speaker] = dayOneOrder(cfg);
    const run1 = make(cfg, () => new FakeProvider({ script: [LOOK] }));
    const say = (text: string) => {
      const a = (run1.c as unknown as { agents: { cfg: { id: string }; ctx: Parameters<typeof executeCall>[0] }[] }).agents.find((x) => x.cfg.id === speaker)!;
      executeCall(a.ctx, { tool: 'say', args: { text } }, toolsFor(cfg));
    };
    say('zebra');                                                  // taken by the listener's turn at 0, not applied yet
    run1.c.start();
    await runFor(run1.c, 2);
    say('quokka');                                                 // arrives after it was asked: still waiting
    run1.c.pause('user');

    const store = RunStore.open(run1.store.dir);
    const run2 = make(cfg, () => new FakeProvider({ script: [LOOK] }), { store, snapshot: store.latestSnapshot() });
    run2.c.start();
    await runFor(run2.c, 15);
    const calls = run2.providers.get(listener)!.calls;
    const heard = (text: string): string[] => section(text, 'YOU HEAR:').map((l) => /says: "(\w+)"/.exec(l)?.[1] ?? l);
    expect(heard(lastMessage(calls[0]))).toEqual(['zebra', 'quokka']);
    expect(String(calls[1].messages[0].content)).toContain('\nYOU HEAR:\n');
    expect(heard(String(calls[1].messages[0].content))).toEqual(['zebra', 'quokka']);   // kept once, in its short form
    expect(heard(lastMessage(calls[1]))).not.toContain('zebra');                       // and not given again
    expect(heard(lastMessage(calls[1]))).not.toContain('quokka');
  });

  it('the periodic snapshot taken while decisions are pending asks nobody twice', async () => {
    const cfg = config(3);
    const { c, store } = make(cfg, () => new FakeProvider({ script: [LOOK] }));
    c.start();
    await runFor(c, 320);                                          // past the snapshot at 300 s
    expect(store.latestSnapshot()!.t).toBe(300);
    for (const id of ids(cfg)) {
      const ts = timesOf(store, id);
      expect(ts.length).toBeGreaterThan(30);
      expect(ts.slice(1).map((t, i) => Math.round((t - ts[i]) * 1000) / 1000)).toEqual(ts.slice(1).map(() => 10));
    }
  }, HEAVY_MS);

  it('a crash among staggered pending decisions, then a resume from the 300 s snapshot: no turn is lost or kept twice', async () => {
    const cfg = config(3);
    const run1 = make(cfg, () => new FakeProvider({ script: [LOOK] }));
    ids(cfg).forEach((id, i) => place(run1.c, id, ...FAR[i]));    // apart: the turn of 296.7 is still pending at 300
    run1.c.start();
    await runFor(run1.c, 307);
    run1.store.flush();                                            // the log as written up to the crash; no stop, no pause
    const store = RunStore.open(run1.store.dir);
    const snapshot = store.latestSnapshot()!;
    expect(snapshot.t).toBe(300);
    expect(snapshot.nextDecisionT).toBe(296.7);                    // the pending turn, saved as not asked
    const run2 = make(cfg, () => new FakeProvider({ script: [LOOK] }), { store, snapshot });
    run2.c.start();
    await runFor(run2.c, 30);
    run2.c.pause('user');
    const kept = cleanEvents(events(store)).filter(isDecision);
    for (const id of ids(cfg)) {
      const ts = kept.filter((d) => d.agentId === id).map((d) => d.t);
      expect(ts.filter((t) => t > 300).length).toBeGreaterThan(1);   // it went on after the resume
      expect(new Set(ts).size).toBe(ts.length);
      expect(ts.slice(1).map((t, i) => Math.round((t - ts[i]) * 1000) / 1000)).toEqual(ts.slice(1).map(() => 10));
    }
  }, HEAVY_MS);

  describe('a decision applied at the very instant a snapshot was saved (fix round 1, Important 1)', () => {
    /** 40 m apart: out of earshot (15 m), so each decision applies 5 s after its ask; a shout (60 m) is still heard. */
    const APART: [number, number][] = [[-20, 20], [20, 20]];
    const SHOUT = reply('shout', { text: 'Ahoy' });
    /** In the log a resume keeps: each decision did its action once, and its shout was heard once. */
    function doneOnce(store: RunStore, cfg: RunConfig): void {
      const kept = cleanEvents(events(store));
      for (const id of ids(cfg)) {
        const ds = kept.filter(isDecision).filter((d) => d.agentId === id).map((d) => d.t);
        const acts = kept.filter((e): e is Action => e.type === 'action' && e.agentId === id);
        const said = kept.filter((e) => e.type === 'speech' && e.agentId === id).map((e) => e.t);
        expect(ds.length).toBeGreaterThan(1);
        expect(acts.map((a) => a.decisionT)).toEqual(ds);
        expect(new Set(said).size).toBe(said.length);
        expect(said).toHaveLength(acts.length);
      }
    }

    it('the periodic snapshot: a crash and resume never does it twice', async () => {
      const cfg = config(2);
      const run1 = make(cfg, () => new FakeProvider({ script: [SHOUT] }));
      ids(cfg).forEach((id, i) => place(run1.c, id, ...APART[i]));   // the second's turn of 295 applies at 300.0, after the save
      run1.c.start();
      await runFor(run1.c, 307);
      run1.store.flush();                                          // the log as written up to the crash
      const store = RunStore.open(run1.store.dir);
      expect(store.latestSnapshot()!.t).toBe(300);
      const run2 = make(cfg, () => new FakeProvider({ script: [SHOUT] }), { store, snapshot: store.latestSnapshot() });
      run2.c.start();
      await runFor(run2.c, 30);
      run2.c.pause('user');
      doneOnce(store, cfg);
    }, HEAVY_MS);

    it('a pause, a resume in the same session, then a crash: never done twice either', async () => {
      const cfg = config(2);
      const run1 = make(cfg, () => new FakeProvider({ script: [SHOUT] }));
      ids(cfg).forEach((id, i) => place(run1.c, id, ...APART[i]));
      run1.c.start();
      await runFor(run1.c, 4.95);
      expect(run1.c.world.t).toBeCloseTo(5, 6);                    // the first agent's decision of t = 0 is due right now
      run1.c.pause('user');
      run1.c.resume();
      await runFor(run1.c, 7);
      run1.store.flush();                                          // a crash
      const store = RunStore.open(run1.store.dir);
      expect(store.latestSnapshot()!.t).toBe(5);
      const run2 = make(cfg, () => new FakeProvider({ script: [SHOUT] }), { store, snapshot: store.latestSnapshot() });
      run2.c.start();
      await runFor(run2.c, 20);
      run2.c.pause('user');
      doneOnce(store, cfg);
    });
  });

  describe('a spending pause waits for the decisions pending, so no paid answer is thrown away (fix round 1, Minor 1)', () => {
    it('the spending limit', async () => {
      const cfg = config(2, { spendingLimitUsd: 0.025 });
      const { c, store, providers } = make(cfg, () => new FakeProvider({ script: [LOOK], costUsd: 0.01 }));
      ids(cfg).forEach((id, i) => place(c, id, ...FAR[i]));
      c.start();
      await runFor(c, 60);
      // Turns at 0, 5 and 10 cost 0.03; the one of 15 is not asked, and the turn of 10 still applies at 15.
      expect(c.liveState().pauseReason).toBe('spending_limit');
      expect(decisions(store).map((d) => d.t)).toEqual([0, 5, 10]);
      for (const id of ids(cfg)) expect(providers.get(id)!.calls).toHaveLength(timesOf(store, id).length);
      expect(c.world.t).toBeLessThanOrEqual(15.1 + 1e-6);
    });

    it('an answer whose cost is unknown, with a limit set', async () => {
      const cfg = config(2, { spendingLimitUsd: 5 });
      const { c, store, providers } = make(cfg, () => new FakeProvider({ script: [LOOK], costUsd: null }));
      ids(cfg).forEach((id, i) => place(c, id, ...FAR[i]));
      c.start();
      await runFor(c, 60);
      expect(c.liveState().pauseReason).toBe('cost_unknown');
      expect(decisions(store).map((d) => d.t)).toEqual([0]);       // the turn of 0, paid at an unknown price, is used
      for (const id of ids(cfg)) expect(providers.get(id)!.calls).toHaveLength(timesOf(store, id).length);
      expect(c.world.t).toBeLessThanOrEqual(5.1 + 1e-6);
    });
  });

  it('an agent carried into earshot of a pending decision during the step waits for it before it looks (Ruling LU guard)', async () => {
    const cfg = config(2);
    const [asker, next] = dayOneOrder(cfg);
    const { c, providers } = make(cfg, (id) => new FakeProvider({ script: [id === asker ? ASK : LOOK, LOOK] }));
    place(c, asker, -20, 20);
    place(c, next, 20, 20);                                        // 40 m apart when the looker list is drawn up
    type Stepper = { cfg: { id: AgentId }; body: { pos: { x: number; y: number; h: number } }; queue: { step: (...args: unknown[]) => string[] } };
    const mover = (c as unknown as { agents: Stepper[] }).agents.find((a) => a.cfg.id === next)!;
    const step = mover.queue.step.bind(mover.queue);
    mover.queue.step = (...args: unknown[]) => {
      if (Math.abs(c.world.t - 4.9) < 1e-6) {                      // the step just before its turn at 5 brings it 2 m from the asker
        const at = c.world.agents.get(asker)!.pos;
        mover.body.pos = { x: at.x + 2, y: at.y, h: c.world.grid.standH(at.x + 2, at.y) };
      }
      return step(...args);
    };
    c.start();
    await runFor(c, 6);
    expect(providers.get(next)!.calls).toHaveLength(1);
    expect(lastMessage(providers.get(next)!.calls[0])).toContain(HEARD_ASK);
  });

  it('the run ends on time among staggered turns: no turn is asked that could not apply before the end', async () => {
    const cfg = config(3);
    const order = dayOneOrder(cfg);
    const { c, store, providers } = make(cfg, () => new FakeProvider({ script: [LOOK] }), { lengthSecondsOverride: 30 });
    ids(cfg).forEach((id, i) => place(c, id, ...FAR[i]));
    c.start();
    await runFor(c, 40);
    expect(c.status).toBe('finished');
    expect(c.world.t).toBeCloseTo(30, 6);
    expect(order.map((id) => timesOf(store, id))).toEqual([[0, 10, 20], [3.3, 13.3, 23.3], [6.7, 16.7]]);   // 26.7 + 5 > 30
    for (const id of ids(cfg)) expect(providers.get(id)!.calls).toHaveLength(timesOf(store, id).length);
  });

  it('the step order rotates each turn (Ruling AL)', async () => {
    const cfg = config(2);
    const order = dayOneOrder(cfg);
    const { c } = make(cfg, () => new FakeProvider({ script: [LOOK] }));
    type Stepper = { cfg: { id: AgentId }; queue: { step: (...args: unknown[]) => string[] } };
    const steps: { t: number; id: AgentId }[] = [];
    for (const a of (c as unknown as { agents: Stepper[] }).agents) {
      const step = a.queue.step.bind(a.queue);
      a.queue.step = (...args: unknown[]) => {
        if ((args[1] as number) > 0) steps.push({ t: c.world.t, id: a.cfg.id });
        return step(...args);
      };
    }
    c.start();
    await runFor(c, 35);
    const firstAt = (t: number) => steps.find((s) => Math.abs(s.t - t) < 1e-6)!.id;
    expect([2, 12, 22, 32].map(firstAt)).toEqual([order[0], order[1], order[0], order[1]]);
    expect([9.9, 10, 19.9, 20].map(firstAt)).toEqual([order[0], order[1], order[1], order[0]]);
  });

  it("the inspector opens each agent's own phase decision", async () => {
    const cfg = config(2);
    const second = dayOneOrder(cfg)[1];
    const { c, store } = make(cfg, () => new FakeProvider({ script: [LOOK] }));
    c.start();
    await runFor(c, 11);
    const view = inspectDecision(events(store), cfg, second, 5);
    expect(view?.t).toBe(5);
  });

  it('at a dawn where two agents in earshot are due at the same instant, the second hears the first (Ruling LU)', async () => {
    /** Says a new line each turn ("Line 1", "Line 2", ...), so a line names the decision it came from. */
    class Talker extends FakeProvider {
      override async complete(req: CompletionRequest): Promise<CompletionResult> {
        const r = await super.complete(req);
        return { ...r, text: reply('say', { text: `Line ${this.calls.length}` }) };
      }
    }
    const cfg = config(2, { dayLengthMinutes: 30 }, 4);           // seed 4: both are due at the day-2 dawn, t = 1650
    const { c, store } = make(cfg, () => new Talker());
    const [a, b] = ids(cfg);
    expect(dist2(c.world.agents.get(a)!.pos, c.world.agents.get(b)!.pos)).toBeLessThan(5);
    c.start();
    await runFor(c, 1656, 50_000);
    const ds = decisions(store);
    const at1650 = (id: AgentId) => ds.find((d) => d.agentId === id && d.t === 1650)!;
    expect([at1650(a), at1650(b)].every(Boolean)).toBe(true);
    const lineOf = (d: Decision) => /Line \d+/.exec(d.raw)![0];
    const heard = (listener: Decision, speaker: Decision) => listener.observation.includes(`says: "${lineOf(speaker)}"`);
    // Whoever looked second heard the first one's answer to that very turn: exactly one of them did.
    expect([heard(at1650(b), at1650(a)), heard(at1650(a), at1650(b))].filter(Boolean)).toHaveLength(1);
  }, HEAVY_MS);

  it('radio partners 40 m apart, due at the same instant at a dawn, also go one after the other (Task 3.10, P11)', async () => {
    /** Says a new line on the radio each turn ("Line 1", "Line 2", ...), so a line names the decision it came from. */
    class RadioTalker extends FakeProvider {
      override async complete(req: CompletionRequest): Promise<CompletionResult> {
        const r = await super.complete(req);
        return { ...r, text: reply('radio', { text: `Line ${this.calls.length}` }) };
      }
    }
    const cfg = config(2, { dayLengthMinutes: 30 }, 4);           // seed 4: both are due at the day-2 dawn, t = 1650
    const { c, store } = make(cfg, () => new RadioTalker());
    const [a, b] = ids(cfg);
    place(c, a, -20, 20);
    place(c, b, 20, 20);                                           // out of earshot: only the radio links them
    for (const id of [a, b]) {
      const it = c.world.addItem('walkie_talkie', { ...c.world.agents.get(id)!.pos });
      Object.assign(it, { heldBy: id, owner: id, meta: { channel: 1 } });
      c.world.agents.get(id)!.inventory.push(it.id);
    }
    c.start();
    await runFor(c, 1656, 50_000);
    expect(dist2(c.world.agents.get(a)!.pos, c.world.agents.get(b)!.pos)).toBeGreaterThan(30);
    const ds = decisions(store);
    const at1650 = (id: AgentId) => ds.find((d) => d.agentId === id && d.t === 1650)!;
    expect([at1650(a), at1650(b)].every(Boolean)).toBe(true);
    const lineOf = (d: Decision) => /Line \d+/.exec(d.raw)![0];
    const heard = (listener: Decision, speaker: Decision) => listener.observation.includes(`says: "${lineOf(speaker)}" (on the radio)`);
    expect([heard(at1650(b), at1650(a)), heard(at1650(a), at1650(b))].filter(Boolean)).toHaveLength(1);
  }, HEAVY_MS);
});
