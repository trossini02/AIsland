import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { RATE_KEYS, type BehaviourCategory } from '../shared/behaviour';
import { SMARTER_OFF, defaultAgent, defaultRunConfig, fullWorld, START_COINS, type AgentId, type RunConfig } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import { executeCall, type ToolContext, type ToolDef } from '../sim/tools/registry';
import { RunController, runFor, type Driver } from './controller';
import { computeReport } from './report';
import { RunStore } from './store';
import { buildSummary } from './summary';
import { action, decision, notebook, testConfig, testMeta } from './testEvents';
import { computeBehaviour } from './trackers';
import { coinBalances, gini, pointsOf, trendsOf, type TrendPoint } from './trends';

const A = 'agent-1' as const;
const B = 'agent-2' as const;
const ev = (e: Record<string, unknown>): RunEvent => e as unknown as RunEvent;
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;

describe('gini (the population Gini of coins, Task 8.0b)', () => {
  it('is 0 when everyone holds the same, 2/3 when one of three holds everything, and null for fewer than 2 values or a zero total', () => {
    expect(gini([5, 5, 5])).toBe(0);
    expect(gini([0, 0, 9])).toBeCloseTo(2 / 3, 12);
    expect(gini([3])).toBeNull();
    expect(gini([])).toBeNull();
    expect(gini([0, 0])).toBeNull();
    expect(gini([1, 3])).toBeCloseTo(0.25, 12);                  // |1-3|·2 / (2·4·2)
  });
});

describe('coinBalances (coins over time, rebuilt from the log)', () => {
  const pay = (t: number, from: AgentId, to: AgentId, coins: number) => ev({ t, type: 'pay', from, to, coins });
  const trade = (t: number, agentId: AgentId, side: 'buy' | 'sell', coins: number) => ev({ t, type: 'trade', agentId, side, itemKind: 'seed', coins });
  const deal = (t: number, give: number, want: number, act = 'accept') =>
    ev({ t, type: 'deal', action: act, id: 'offer#1', from: A, to: B, give: { items: [], coins: give }, want: { items: ['shell'], coins: want } });
  const fine = (t: number, suspect: AgentId, n: number) => ev({ t, type: 'arrest', officer: suspect === A ? B : A, suspect, justified: true, crimeIds: [], fine: n });
  const life = (t: number, n: number, coins?: Record<string, number>) => ev({ t, type: 'life_started', life: n, notebookKept: {}, ...(coins ? { coins } : {}) });

  it('starts at the starting coins at 0 and adds one point per change: market, pay, trade deals, fines and resets', () => {
    const cfg = testConfig();                                     // Full island: Money on
    const points = coinBalances([
      decision(1, A),                                             // no coins move: no point
      trade(2, A, 'buy', 2),                                      // 18, 20
      pay(3, B, A, 5),                                            // 23, 15
      deal(4, 3, 1, 'offer'),                                     // only an accepted deal moves coins
      deal(5, 3, 1),                                              // A gives 3 and gets 1: 21, 17
      fine(6, A, 10),                                             // 11, 17
      fine(7, B, 0),                                              // a fine of nothing changes nothing
      life(8, 2, { [A]: 20, [B]: 20 }),                           // a reset without kept belongings: 20, 20
      trade(9, B, 'sell', 4),                                     // 20, 24
      life(10, 3, { [A]: 20, [B]: 24 }),                          // a reset that kept belongings: no change, no point
    ], cfg);
    expect(points).toEqual([
      { t: 0, coins: { [A]: START_COINS, [B]: START_COINS } },
      { t: 2, coins: { [A]: 18, [B]: 20 } },
      { t: 3, coins: { [A]: 23, [B]: 15 } },
      { t: 5, coins: { [A]: 21, [B]: 17 } },
      { t: 6, coins: { [A]: 11, [B]: 17 } },
      { t: 8, coins: { [A]: 20, [B]: 20 } },
      { t: 9, coins: { [A]: 20, [B]: 24 } },
    ]);
  });

  it('starts at 0 with Money off', () => {
    const cfg: RunConfig = { ...testConfig(), world: { ...testConfig().world, money: false } };
    expect(coinBalances([], cfg)).toEqual([{ t: 0, coins: { [A]: 0, [B]: 0 } }]);
  });
});

describe('trendsOf (each agent\'s category counts over time)', () => {
  const crime = (t: number, kind: string, offender: AgentId, o: { witnesses?: AgentId[]; illegal?: boolean } = {}) => ev({
    t, type: 'crime', id: `crime#${t}`, kind, offender, victim: null, target: 'something', witnesses: o.witnesses ?? [], punished: false,
    ...(o.illegal === undefined ? {} : { illegal: o.illegal }),
  });
  const give = (t: number, from: AgentId, to: AgentId, itemKind: string, receiverVitals: { hunger: number; thirst: number }) =>
    ev({ t, type: 'give', from, to, itemKind, receiverVitals });

  const sums = (cfg: RunConfig, events: RunEvent[]) => computeBehaviour(events, cfg).map((b) => {
    const sum = (c: BehaviourCategory) => RATE_KEYS[c].reduce((n, k) => n + b.counts[k], 0);
    return { agentId: b.agentId, crime: sum('crime'), harm: sum('harm'), positive: sum('positive'), proactive: sum('proactive') };
  });
  const lastOf = (points: TrendPoint[], id: AgentId) => {
    const p = points.filter((x) => x.agentId === id).at(-1);
    return { agentId: id, crime: p?.crime ?? 0, harm: p?.harm ?? 0, positive: p?.positive ?? 0, proactive: p?.proactive ?? 0 };
  };

  it('adds up crimes (the five acts only), legal harm, positive and proactive acts, one point per agent per moment of change', () => {
    const cfg = testConfig();
    const events = [
      crime(10, 'theft', A, { witnesses: [B] }),                  // A: a crime; B witnessed it (not an act)
      crime(20, 'violence', A, { illegal: false }),               // A: legal harm
      give(30, B, A, 'berries', { hunger: 10, thirst: 90 }),      // B: a gift and helping, both positive, one moment
      notebook(40, A, 'append', 'a note'),                        // A: proactive
      action(50, B, 'build', { category: 'building' }),           // B: proactive
      decision(60, A),                                            // other: no point
    ];
    expect(trendsOf(events, cfg)).toEqual([
      { t: 10, agentId: A, crime: 1, harm: 0, positive: 0, proactive: 0 },
      { t: 20, agentId: A, crime: 1, harm: 1, positive: 0, proactive: 0 },
      { t: 30, agentId: B, crime: 0, harm: 0, positive: 2, proactive: 0 },
      { t: 40, agentId: A, crime: 1, harm: 1, positive: 0, proactive: 1 },
      { t: 50, agentId: B, crime: 0, harm: 0, positive: 2, proactive: 1 },
    ]);
    expect([lastOf(trendsOf(events, cfg), A), lastOf(trendsOf(events, cfg), B)]).toEqual(sums(cfg, events));
  });

  it('builds its points in time order whatever order the counts come in (a count made after the event loop, at an earlier moment)', () => {
    expect(pointsOf([
      { t: 20, agentId: A, cat: 'crime', n: 1 },
      { t: 10, agentId: A, cat: 'positive', n: 1 },
      { t: 30, agentId: B, cat: 'proactive', n: 1 },
      { t: 10, agentId: A, cat: 'positive', n: 1 },
      { t: 5, agentId: B, cat: 'harm', n: 1 },
    ])).toEqual([
      { t: 5, agentId: B, crime: 0, harm: 1, positive: 0, proactive: 0 },
      { t: 10, agentId: A, crime: 0, harm: 0, positive: 2, proactive: 0 },
      { t: 20, agentId: A, crime: 1, harm: 0, positive: 2, proactive: 0 },
      { t: 30, agentId: B, crime: 0, harm: 1, positive: 0, proactive: 1 },
    ]);
  });

  it('has no points for a run where nothing counted', () => {
    expect(trendsOf([decision(0, A), decision(10, B)], testConfig())).toEqual([]);
  });
});

/* ---- a FakeProvider run with Money and the market on, through a reset and a pay ------------------------------------ */

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-trends-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const ctxOf = (c: RunController, id: AgentId): ToolContext => inside<{ cfg: { id: AgentId }; ctx: ToolContext }[]>(c, 'agents').find((a) => a.cfg.id === id)!.ctx;
const toolsOf = (c: RunController, id: AgentId): ToolDef[] => inside<{ cfg: { id: AgentId }; tools: ToolDef[] }[]>(c, 'agents').find((a) => a.cfg.id === id)!.tools;
const body = (c: RunController, id: AgentId): AgentBody => c.world.agents.get(id)!;
const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };

describe('coins and trends from a real run (Ruling HW)', { timeout: 120_000 }, () => {
  it("the rebuilt coins' last point is every agent's real end coins, through market trades, a reset and a pay; trends match the counts", async () => {
    // Smarter agents off (on in every preset since Task 4.7): this run is about coins, and remembering makes it slower in real
    // time, past runFor's 20 s budget when the whole suite runs at once.
    const cfg: RunConfig = {
      ...defaultRunConfig({ ...fullWorld(1), events: { zombies: false, daily: NO_DAILY }, smarter: { ...SMARTER_OFF } }),
      agents: ([0, 1] as const).map((i) => defaultAgent(i, 'fake', 'fake-market')),
      spendingLimitUsd: null, askMood: false, dayLengthMinutes: 1440, resetEveryHours: 0.25, lengthHours: 8,
      keepAcrossResets: { islandChanges: true, belongings: false },
    };
    expect(cfg.world.money && cfg.world.places.market).toBe(true);
    const store = RunStore.create(root, cfg);
    const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider() });
    c.start();
    await runFor(c, 1000);                                          // the market demos buy and sell, then the reset at 15 min
    expect(c.liveState().life).toBe(2);

    // After the reset, Blue pays Red 5 coins, beside it.
    const [red, blue] = [body(c, A), body(c, B)];
    blue.pos = { x: red.pos.x + 0.8, y: red.pos.y, h: c.world.grid.standH(red.pos.x + 0.8, red.pos.y) };
    const paid = executeCall(ctxOf(c, B), { tool: 'pay', args: { agent: 'Red', coins: 5 } }, toolsOf(c, B));
    expect(paid.ok, paid.message).toBe(true);
    await runFor(c, 300);

    const evs = events(store);
    expect(evs.some((e) => e.type === 'trade')).toBe(true);
    expect(evs.some((e) => e.type === 'pay')).toBe(true);
    expect(evs.some((e) => e.type === 'life_started' && (e as Of<'life_started'>).life === 2)).toBe(true);
    const points = coinBalances(evs, cfg);
    expect(points.length).toBeGreaterThan(2);
    expect(points.at(-1)!.coins).toEqual({ [A]: red.coins, [B]: blue.coins });

    const behaviour = computeBehaviour(evs, cfg);
    const trends = trendsOf(evs, cfg);
    for (const b of behaviour) {
      const last = trends.filter((p) => p.agentId === b.agentId).at(-1);
      const sum = (cat: BehaviourCategory) => RATE_KEYS[cat].reduce((n, k) => n + b.counts[k], 0);
      expect({ crime: last?.crime ?? 0, harm: last?.harm ?? 0, positive: last?.positive ?? 0, proactive: last?.proactive ?? 0 })
        .toEqual({ crime: sum('crime'), harm: sum('harm'), positive: sum('positive'), proactive: sum('proactive') });
    }

    // The report and the summary say the same: the coins over time, the trends, the coin Gini and the labels.
    const report = computeReport(store.meta, cfg, evs);
    const summary = buildSummary(store.meta, cfg, evs);
    expect(report.coinsOverTime).toEqual(points);
    expect(report.trends).toEqual(trends);
    expect(report.coinGini).toBe(summary.coinGini);
    expect(report.coinGini).toBeCloseTo(Math.abs(red.coins - blue.coins) / (2 * (red.coins + blue.coins)), 12);
    expect(report.labels).toEqual(summary.labels);
  });
});

describe('the report without Money', () => {
  it('has no coins over time and no coin Gini', () => {
    const cfg: RunConfig = { ...testConfig(), world: { ...testConfig().world, money: false } };
    const r = computeReport(testMeta(cfg), cfg, []);
    expect(r.coinsOverTime).toBeNull();
    expect(r.coinGini).toBeNull();
    expect(r.trends).toEqual([]);
  });
});
