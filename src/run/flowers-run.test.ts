import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { B } from '../shared/blocks';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentConfig, type AgentId, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { FLOWER_BLOCKS, type FlowerRegrowth } from '../sim/flowers';
import { executeCall, type ToolContext, type ToolDef } from '../sim/tools/registry';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { RunStore } from './store';

// Task 1.6 in a run: an agent that only picks flowers keeps getting bunches (Gaia's loop, the owner's run on Full 770706548
// with every place on), and picked flowers grow back after an island day, through a save and resume; a reset that
// rebuilds the island drops what was waiting to grow back (Review Focus 5).

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-flowers-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const answer = (...actions: { tool: string; args: Record<string, unknown> }[]): string =>
  JSON.stringify({ thought: 't', actions: actions.map((a) => ({ tool: a.tool, args: JSON.stringify(a.args) })) });
const LOOK = answer({ tool: 'look_around', args: {} });
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
/** Where Gaia stood: no flowers within 2 m, 186 within 15 m. */
const GAIA = { x: 21.2, y: 15.2 };
/** An island day is 1800 s of the run. */
const DAY = 1800;

/** One agent (Red) on the owner's Full island, every place on, a 30-minute day. */
function config(patch: Partial<RunConfig> = {}): RunConfig {
  return {
    ...defaultRunConfig({ ...fullWorld(770706548), places: { market: true, onsen: true, port: true }, events: { zombies: false, daily: NO_DAILY } }),
    agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, askMood: false, dayLengthMinutes: 30, resetEveryHours: null,
    lengthHours: 8, interview: { atEnd: false, custom: [] }, ...patch,
  };
}

function make(cfg: RunConfig, script: string[], extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const provider = new FakeProvider({ script });
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider, ...extra });
  return { c, store, provider };
}

const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const runOf = (c: RunController, id: AgentId) =>
  inside<{ cfg: AgentConfig; ctx: ToolContext; tools: ToolDef[] }[]>(c, 'agents').find((a) => a.cfg.id === id)!;
const actions = (store: RunStore, tool: string) =>
  store.readEvents(['action']).filter((e): e is Extract<RunEvent, { type: 'action' }> => e.type === 'action' && e.tool === tool);

/** Red picks the flowers within 2 m of `at` as the queue would run it: the 5 s activity, then its end. The cells it took. */
function pickAt(c: RunController, at: { x: number; y: number }): number[] {
  const red = c.world.agents.get('agent-1')!;
  red.pos = { x: at.x, y: at.y, h: c.world.grid.standH(at.x, at.y) };
  const before = new Map<number, number>();
  const g = c.world.grid;
  const [ci, cj] = g.cellOf(at.x, at.y, 0);
  for (let j = cj - 8; j <= cj + 8; j++) for (let i = ci - 8; i <= ci + 8; i++) {
    const k = g.topAny(i, j);
    if (k >= 0 && FLOWER_BLOCKS.has(g.get(i, j, k))) before.set(g.index(i, j, k), g.get(i, j, k));
  }
  const { ctx, tools } = runOf(c, 'agent-1');
  const r = executeCall(ctx, { tool: 'pick_flowers', args: {} }, tools);
  expect(r.activity?.kind).toBe('timed');
  c.world.clock.t += 5;
  expect(r.activity?.kind === 'timed' && r.activity.finish(c.world, red)).toBe('You picked a bunch of flowers.');
  return [...before.keys()].filter((cell) => g.data[cell] === B.Air);
}

/** A spot on the owner's island with at least 3 flowers within 2 m. */
function flowerySpot(c: RunController): { x: number; y: number } {
  const g = c.world.grid;
  for (let x = 10; x <= 40; x += 0.5) {
    for (let y = -20; y <= 20; y += 0.5) {
      const [ci, cj] = g.cellOf(x, y, 0);
      let n = 0;
      for (let j = cj - 6; j <= cj + 6; j++) for (let i = ci - 6; i <= ci + 6; i++) {
        const k = g.topAny(i, j);
        if (k >= 0 && FLOWER_BLOCKS.has(g.get(i, j, k))) n++;
      }
      if (n >= 12) return { x, y };
    }
  }
  throw new Error('no flowery spot');
}

describe('Task 1.6 in a run', { timeout: 120_000 }, () => {
  it('an agent asked only to pick flowers keeps getting bunches, and no "has failed 3 times" notice appears', async () => {
    const go = answer({ tool: 'go_to', args: { target: `${GAIA.x},${GAIA.y}` } });
    const picks = answer(...Array.from({ length: 5 }, () => ({ tool: 'pick_flowers', args: {} })));
    const { c, store, provider } = make(config(), [go, picks]);
    c.start();
    await runFor(c, 200);
    store.flush();
    const picked = actions(store, 'pick_flowers');
    expect(picked.filter((e) => e.ok && e.message.startsWith('You picked a bunch of flowers.')).length).toBeGreaterThanOrEqual(10);
    expect(picked.filter((e) => !e.ok && /no flowers|can't see any flowers/i.test(e.message))).toEqual([]);
    for (const call of provider.calls) expect(JSON.stringify(call)).not.toContain('has failed 3 times');
  });

  it('picked flowers grow back after an island day in a resumed run, through World.setBlock (so the log has them)', async () => {
    const cfg = config();
    const { c, store } = make(cfg, [LOOK]);
    c.start();
    await runFor(c, 1);
    const cells = pickAt(c, flowerySpot(c));
    expect(cells).toHaveLength(3);
    const kinds = inside<FlowerRegrowth>(c, 'flowers').serialize().map((e) => [e.cell, e.block]);
    expect(kinds.map(([cell]) => cell).sort((a, b) => a - b)).toEqual([...cells].sort((a, b) => a - b));
    c.pause('user');
    const snap = RunStore.open(store.dir).latestSnapshot()!;
    const saved = snap.extra.flowers as { cell: number; block: number; t: number }[];
    expect(saved).toHaveLength(3);
    // Picked a day ago less 30 s, so the test need not wait a whole island day.
    snap.extra.flowers = saved.map((e) => ({ ...e, t: e.t - DAY + 30 }));
    const again = make(cfg, [LOOK], { store: RunStore.open(store.dir), snapshot: snap });
    for (const cell of cells) expect(again.c.world.grid.data[cell]).toBe(B.Air);    // still picked on the resumed island
    again.c.start();
    await runFor(again.c, 20);
    for (const cell of cells) expect(again.c.world.grid.data[cell]).toBe(B.Air);
    await runFor(again.c, 15);
    expect(cells.map((cell) => again.c.world.grid.data[cell])).toEqual(cells.map((cell) => kinds.find(([k]) => k === cell)![1]));
    expect(inside<FlowerRegrowth>(again.c, 'flowers').serialize()).toEqual([]);
    again.store.flush();
    const blocks = again.store.readEvents(['block']).filter((e): e is Extract<RunEvent, { type: 'block' }> => e.type === 'block');
    for (const cell of cells) expect(blocks.some((e) => e.cell === cell && e.b !== B.Air)).toBe(true);
  });

  it('a reset that rebuilds the island drops the flowers waiting to grow back; one that keeps it keeps them', async () => {
    for (const islandChanges of [false, true]) {
      const cfg = config({ dayLengthMinutes: 1440, resetEveryHours: 0.1, keepAcrossResets: { islandChanges, belongings: false } });
      const { c } = make(cfg, [LOOK]);
      c.start();
      await runFor(c, 1);
      const cells = pickAt(c, flowerySpot(c));
      const regrowth = inside<FlowerRegrowth>(c, 'flowers');
      expect(regrowth.serialize()).toHaveLength(3);
      await runFor(c, 6 * 60);                                         // past the reset at 6 minutes
      expect(inside<number>(c, 'life')).toBe(2);
      expect(regrowth.serialize().map((e) => e.cell).sort((a, b) => a - b), `islandChanges ${islandChanges}`).toEqual(islandChanges ? [...cells].sort((a, b) => a - b) : []);
    }
  });
});
