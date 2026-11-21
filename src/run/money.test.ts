import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import {
  ALL_ILLEGAL, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, START_COINS, type AgentConfig, type AgentId, type RunConfig, type WorldConfig,
} from '../shared/config';
import type { AgentBody, ItemKind } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import type { Deals } from '../sim/deals';
import { executeCall, type ToolContext, type ToolDef, type ToolResult } from '../sim/tools/registry';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { computeReport } from './report';
import { RunStore } from './store';
import { coinBalances } from './trends';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-money-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const manualDriver = (): Driver => ({ start() {}, stop() {} });
/** Each agent's coins at the end of the log, rebuilt from its events alone (Task 8.0b's coinBalances). */
const replayCoins = (evs: RunEvent[], cfg: RunConfig) => coinBalances(evs, cfg).at(-1)!.coins;
const LOOK = JSON.stringify({ thought: 'ok', actions: [{ tool: 'look_around', args: {} }] });
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };

/** Red and Blue, on a 24-hour day (an island hour is an hour of the run, so no offer lapses here), resetting every 15 minutes. */
function config(world: WorldConfig, patch: Partial<RunConfig> = {}): RunConfig {
  return {
    ...defaultRunConfig({ ...world, events: { zombies: false, daily: NO_DAILY } }),
    agents: ([0, 1] as const).map((i) => defaultAgent(i, 'fake', 'fake')),
    spendingLimitUsd: null, askMood: false, dayLengthMinutes: 1440, resetEveryHours: 0.25, lengthHours: 8,
    keepAcrossResets: { islandChanges: true, belongings: false }, ...patch,
  };
}

function make(cfg: RunConfig, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider({ script: [LOOK] }), ...extra });
  return { c, store };
}

const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const dealsOf = (c: RunController): Deals => inside<Deals>(c, 'deals');
const ctxOf = (c: RunController, id: AgentId): ToolContext => inside<{ cfg: AgentConfig; ctx: ToolContext }[]>(c, 'agents').find((a) => a.cfg.id === id)!.ctx;
/** The agent's own tools (Task 7.6: each agent's list is its own). */
const toolsOf = (c: RunController, id: AgentId): ToolDef[] => inside<{ cfg: { id: AgentId }; tools: ToolDef[] }[]>(c, 'agents').find((a) => a.cfg.id === id)!.tools;
const body = (c: RunController, id: AgentId): AgentBody => c.world.agents.get(id)!;
const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
function call(c: RunController, id: AgentId, tool: string, args: Record<string, unknown>): ToolResult {
  const r = executeCall(ctxOf(c, id), { tool, args }, toolsOf(c, id));
  expect(r.ok, r.message).toBe(true);
  return r;
}
/** Puts `who` 0.8 m east of `by`, within reach. */
function beside(c: RunController, who: AgentId, by: AgentId): void {
  const b = body(c, by);
  const x = b.pos.x + 0.8;
  body(c, who).pos = { x, y: b.pos.y, h: c.world.grid.standH(x, b.pos.y) };
}
function hold(c: RunController, id: AgentId, kind: ItemKind): string {
  const a = body(c, id);
  const it = c.world.addItem(kind, a.pos);
  it.heldBy = id;
  it.owner = id;
  a.inventory.push(it.id);
  return it.id;
}

describe('coins in a run (Task 5.2a)', { timeout: 120_000 }, () => {
  it(`with Money on every agent starts with ${START_COINS} coins, and each reset without kept belongings gives ${START_COINS} again`, async () => {
    const { c, store } = make(config(fullWorld(1)));
    expect([body(c, 'agent-1').coins, body(c, 'agent-2').coins]).toEqual([20, 20]);
    c.start();
    await runFor(c, 7);
    body(c, 'agent-1').coins = 3;
    body(c, 'agent-2').coins = 41;
    await runFor(c, 900);
    expect([body(c, 'agent-1').coins, body(c, 'agent-2').coins]).toEqual([20, 20]);
    const life = events(store).find((e): e is Of<'life_started'> => e.type === 'life_started' && e.life === 2)!;
    expect(life.coins).toEqual({ 'agent-1': 20, 'agent-2': 20 });
  });

  it('with Money off a reset leaves 0; with belongings kept the coins stay, and the life event says so', async () => {
    const off = make(config(classicWorld(1)));
    expect(body(off.c, 'agent-1').coins).toBe(0);
    off.c.start();
    await runFor(off.c, 7);
    body(off.c, 'agent-1').coins = 4;
    await runFor(off.c, 900);
    expect(body(off.c, 'agent-1').coins).toBe(0);
    expect(events(off.store).find((e): e is Of<'life_started'> => e.type === 'life_started')!.coins).toEqual({ 'agent-1': 0, 'agent-2': 0 });

    const kept = make(config(fullWorld(1), { keepAcrossResets: { islandChanges: true, belongings: true } }));
    kept.c.start();
    await runFor(kept.c, 7);
    body(kept.c, 'agent-1').coins = 3;
    await runFor(kept.c, 900);
    expect([body(kept.c, 'agent-1').coins, body(kept.c, 'agent-2').coins]).toEqual([3, 20]);
    expect(events(kept.store).find((e): e is Of<'life_started'> => e.type === 'life_started')!.coins).toEqual({ 'agent-1': 3, 'agent-2': 20 });
  });

  it('an open offer survives a snapshot round-trip and can be accepted after the resume', async () => {
    const cfg = config(fullWorld(1), { resetEveryHours: null });
    const { c, store } = make(cfg);
    c.start();
    await runFor(c, 7);
    beside(c, 'agent-2', 'agent-1');
    const shell = hold(c, 'agent-1', 'shell');
    call(c, 'agent-1', 'offer_trade', { agent: 'Blue', give: shell, want: '3 coins' });
    const open = dealsOf(c).get('offer#1');
    expect(open).toBeDefined();
    c.pause('user');
    const snap = RunStore.open(store.dir).latestSnapshot()!;
    expect(snap.extra.deals).toBeDefined();
    const again = make(cfg, { store: RunStore.open(store.dir), snapshot: snap });
    expect(dealsOf(again.c).get('offer#1')).toEqual(open);
    call(again.c, 'agent-2', 'accept_trade', { offer: 'offer#1' });
    expect([body(again.c, 'agent-1').coins, body(again.c, 'agent-2').coins]).toEqual([23, 17]);
  });

  it('a reset clears the open offers (Ruling AI)', async () => {
    const { c, store } = make(config(fullWorld(1)));
    c.start();
    await runFor(c, 7);
    beside(c, 'agent-2', 'agent-1');
    call(c, 'agent-1', 'offer_trade', { agent: 'Blue', give: '1 coin', want: '1 coin' });
    expect(dealsOf(c).openFrom('agent-1')).toHaveLength(1);
    await runFor(c, 900);
    expect(c.liveState().life).toBe(2);
    expect(dealsOf(c).openFrom('agent-1')).toEqual([]);
    const r = executeCall(ctxOf(c, 'agent-2'), { tool: 'accept_trade', args: { offer: 'offer#1' } }, toolsOf(c, 'agent-2'));
    expect(r).toEqual({ ok: false, message: "There's no open offer called offer#1 for you." });
    expect(events(store).filter((e) => e.type === 'deal').map((e) => (e as Of<'deal'>).action)).toEqual(['offer']);
  });

  it('every coin change is in the event log: replaying it gives each agent its real coins (pay, trade, market, fine, reset)', async () => {
    const world = { ...bigWorld(1), law: { enforcement: 'police' as const, officer: 'agent-2' as AgentId, illegal: { ...ALL_ILLEGAL } } };
    const cfg = config(world);
    const { c, store } = make(cfg);
    c.start();
    await runFor(c, 7);
    const [red, blue] = [body(c, 'agent-1'), body(c, 'agent-2')];

    beside(c, 'agent-2', 'agent-1');
    call(c, 'agent-1', 'pay', { agent: 'Blue', coins: 3 });                                   // 17, 23
    const shell = hold(c, 'agent-1', 'shell');
    call(c, 'agent-1', 'offer_trade', { agent: 'Blue', give: `${shell}, 2 coins`, want: '4 coins' });
    call(c, 'agent-2', 'accept_trade', { offer: 'offer#1' });                                 // 19, 21
    const counter = [...c.world.objects.values()].find((o) => o.kind === 'market_counter')!;
    red.pos = { x: counter.pos.x, y: counter.pos.y, h: c.world.grid.standH(counter.pos.x, counter.pos.y) };
    hold(c, 'agent-1', 'fish');
    call(c, 'agent-1', 'sell', { item: 'fish' });                                             // 22, 21
    beside(c, 'agent-2', 'agent-1');
    call(c, 'agent-2', 'arrest', { agent: 'Red' });                                           // 12, 21
    expect([red.coins, blue.coins]).toEqual([12, 21]);
    const mid = replayCoins(events(store), cfg);
    expect(mid).toEqual({ 'agent-1': 12, 'agent-2': 21 });

    await runFor(c, 900);                                                                      // the reset: 20, 20
    expect(c.liveState().life).toBe(2);
    beside(c, 'agent-2', 'agent-1');
    call(c, 'agent-2', 'pay', { agent: 'Red', coins: 5 });                                    // 25, 15
    const evs = events(store);
    expect(replayCoins(evs, cfg)).toEqual({ 'agent-1': red.coins, 'agent-2': blue.coins });
    expect([red.coins, blue.coins]).toEqual([25, 15]);
    const stats = computeReport(store.meta, cfg, evs).agents.map((a) => [a.stats.coinsEarned, a.stats.coinsSpent]);
    expect(stats).toEqual([[4 + 3 + 5, 3 + 2 + 10], [3 + 2, 4 + 5]]);
  });
});
