import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { OllamaProvider } from '../agents/providers/ollama';
import type { Provider } from '../agents/providers/types';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { dist2 } from '../shared/geometry';
import { NavGrid } from '../sim/nav';
import { REACH } from '../sim/world';
import { RunController, runFor, type Driver } from './controller';
import { RunStore } from './store';
import { phaseOrder } from './turns';

// Every test here makes a run (an island built, island seconds stepped): beside a full parallel suite one took 4.9 s, at
// the edge of the 5 s default, so each test here has 30 s (H1: load flakes).
vi.setConfig({ testTimeout: 30_000 });

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-multi-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const AGENTS = [0, 1, 2, 3, 4] as const;

function config(n: number): RunConfig {
  const base = defaultRunConfig(fullWorld(1));
  return { ...base, agents: AGENTS.slice(0, n).map((i) => defaultAgent(i, 'fake', 'fake')), spendingLimitUsd: null, paceSeconds: 30 };
}

function make(cfg: RunConfig, providerFor: (id: string) => Provider) {
  const store = RunStore.create(root, cfg);
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: (a) => providerFor(a.id) });
  return { c, store };
}

function events(store: RunStore): RunEvent[] {
  store.flush();
  return store.readEvents();
}
const decisions = (store: RunStore) =>
  events(store).filter((e): e is Extract<RunEvent, { type: 'decision' }> => e.type === 'decision');
const actions = (store: RunStore) => events(store).filter((e): e is Extract<RunEvent, { type: 'action' }> => e.type === 'action');

const reply = (tool: string, args: Record<string, unknown> = {}) =>
  JSON.stringify({ thought: 't', mood: { word: 'calm', pleasant: 1, strength: 2 }, actions: [{ tool, args }] });
const LOOK = reply('look_around');
/** The day-1 phase order (R-OF7): the first agent thinks at 0, the next at pace/n, and so on. */
const dayOneOrder = (cfg: RunConfig) => phaseOrder(cfg.world.seed, 1, cfg.agents.map((a) => a.id));

describe('five agents together', () => {
  // Stage 2 Task 2.3: turns are staggered (R-OF7), so "the same turns" is one every 30 s each, at its own phase.
  it('gives every agent the same turns, each at its own phase', async () => {
    const cfg = config(5);
    const { c, store } = make(cfg, () => new FakeProvider());
    c.start();
    await runFor(c, 125);
    const ds = decisions(store);
    dayOneOrder(cfg).forEach((id, k) => {
      expect(ds.filter((d) => d.agentId === id).map((d) => d.t).slice(0, 4)).toEqual([0, 30, 60, 90].map((t) => t + 6 * k));
    });
  });

  // Stage 2 Task 2.3: decisions are applied one after another, each before the next agent in earshot looks.
  it('applies the decisions of agents together in their phase order, pace after pace', async () => {
    const cfg = config(5);
    const { c, store } = make(cfg, () => new FakeProvider());
    c.start();
    await runFor(c, 65);
    const order = dayOneOrder(cfg);
    expect(decisions(store).slice(0, 10).map((d) => d.agentId)).toEqual([...order, ...order]);
  });

  // Stage 2 Task 2.3: who gets there first is whoever's turn comes first, its decision applied before the other looks.
  it('gives the item to whoever thinks first when both are in reach', async () => {
    const cfg = config(2);
    const script = [LOOK, reply('pick_up', { item: 'ball#1' })];
    const { c, store } = make(cfg, () => new FakeProvider({ script }));
    const ball = c.world.items.get('ball#1')!;
    const [red, blue] = [c.world.agents.get('agent-1')!, c.world.agents.get('agent-2')!];
    red.pos = { x: ball.pos.x + 0.5, y: ball.pos.y, h: ball.pos.h };
    blue.pos = { x: ball.pos.x - 0.5, y: ball.pos.y, h: ball.pos.h };
    const [first, second] = dayOneOrder(cfg);
    c.start();
    await runFor(c, 51);                                   // the first's turn at 30 is applied at 35, the second's (45) at 50
    expect(ball.heldBy).toBe(first);
    const lost = actions(store).find((a) => a.t >= 35 && a.tool === 'pick_up' && !a.ok)!;
    expect(lost.agentId).toBe(second);
    expect(lost.message).toBe(`${c.world.agents.get(first)!.name} is holding it.`);
  });

  it('gives the item to whoever thinks first when both must walk the same distance', async () => {
    const cfg = config(2);
    const script = [LOOK, reply('pick_up', { item: 'ball#1' })];
    const { c } = make(cfg, () => new FakeProvider({ script }));
    const ball = c.world.items.get('ball#1')!;
    const nav = new NavGrid(c.world);
    const at = (dx: number) => ({ x: ball.pos.x + dx, y: ball.pos.y, h: c.world.grid.standH(ball.pos.x + dx, ball.pos.y) });
    expect(nav.canShift(ball.pos, at(4))).toBe(true);       // open ground on both sides, or the test is meaningless
    expect(nav.canShift(ball.pos, at(-4))).toBe(true);
    c.world.agents.get('agent-1')!.pos = at(-4);
    c.world.agents.get('agent-2')!.pos = at(4);
    c.start();
    await runFor(c, 60);
    expect(ball.heldBy).toBe(dayOneOrder(cfg)[0]);
  });

  it('leaves five agents sent to the house at least 0.4 m apart', async () => {
    const script = [reply('go_to', { target: 'house' })];
    const { c } = make(config(5), () => new FakeProvider({ script }));
    c.start();
    await runFor(c, 90);
    const bodies = [...c.world.agents.values()];
    expect(bodies.every((b) => b.anim === 'idle')).toBe(true);   // all have arrived
    for (let i = 0; i < bodies.length; i++) {
      for (let j = i + 1; j < bodies.length; j++) {
        expect(dist2(bodies[i].pos, bodies[j].pos)).toBeGreaterThanOrEqual(0.4);
      }
    }
  });

  it('never has two Ollama calls in flight at once when five agents share one provider', async () => {
    let inFlight = 0;
    let peak = 0;
    let total = 0;
    const fetchFn = (async () => {
      inFlight++;
      total++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setImmediate(r));
      inFlight--;
      return new Response(JSON.stringify({ message: { content: LOOK }, prompt_eval_count: 1, eval_count: 1 }), { status: 200 });
    }) as unknown as typeof fetch;
    const shared = new OllamaProvider({ fetchFn });
    // Stage 2 Task 2.3: out of earshot, at pace 10 (a turn every 2 s), several turns are asked before the first applies.
    const { c } = make({ ...config(5), paceSeconds: 10 }, () => shared);
    const spots: [number, number][] = [[-20, 20], [20, 20], [20, -30], [-30, -20], [30, 0]];
    spots.forEach(([x, y], i) => { [...c.world.agents.values()][i].pos = { x, y, h: c.world.grid.standH(x, y) }; });
    for (let i = 0; i < 5; i++) for (let j = i + 1; j < 5; j++) expect(Math.hypot(spots[i][0] - spots[j][0], spots[i][1] - spots[j][1])).toBeGreaterThan(15);
    c.start();
    await runFor(c, 21);
    expect(total).toBeGreaterThanOrEqual(10);                // two turns of five
    expect(peak).toBe(1);
  });
});
