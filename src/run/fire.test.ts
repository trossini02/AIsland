import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { B } from '../shared/blocks';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentConfig, type RunConfig } from '../shared/config';
import type { RunEvent, RunEventBody } from '../shared/events';
import type { DailyEvents } from '../sim/dailyEvents';
import { BURNED, FIRE, TOO_HOT, burnedLine, type Fire } from '../sim/law/fire';
import type { Sightings } from '../sim/sightings';
import { lightTorchFrom } from '../sim/tools/fire';
import { CELL } from '../sim/voxels';
import type { WorldDelta } from '../sim/world';
import { RunController, runFor, type ControllerDeps, type ControllerEvent, type Driver } from './controller';
import { getReplay } from './replay';
import { feedOf } from './rounds';
import { RunStore } from './store';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-fire-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const LOOK = JSON.stringify({ thought: 'ok', actions: [{ tool: 'look_around', args: {} }] });

function config(patch: Partial<RunConfig['world']> = {}): RunConfig {
  const base = fullWorld(1);
  const daily = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
  return {
    ...defaultRunConfig({ ...base, events: { zombies: false, daily }, ...patch }),
    agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')], spendingLimitUsd: null, askMood: false, resetEveryHours: null, paceSeconds: 30,
  };
}

function make(cfg: RunConfig, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const providers = new Map<string, FakeProvider>();
  const providerFor = (a: AgentConfig) => { const p = new FakeProvider({ script: [LOOK] }); providers.set(a.id, p); return p; };
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor, ...extra });
  const deltas: WorldDelta[] = [];
  c.on((e: ControllerEvent) => { if (e.type === 'delta') deltas.push(e.delta); });
  /** The observations agent `id` was given, in order. */
  const observations = (id: string): string[] => (providers.get(id)?.calls ?? []).map((r) => [...r.messages].reverse().find((m) => m.role === 'user')?.content ?? '');
  return { c, store, deltas, observations };
}

const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const fireOf = (c: RunController): Fire => inside<Fire>(c, 'fire');
const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };

/** The foot cells of the island's first few trees: their trunks' lowest blocks. */
function treeFeet(c: RunController, n: number): number[] {
  const w = c.world;
  return [...w.objects.values()].filter((o) => o.kind === 'tree').slice(0, n)
    .map((o) => w.grid.index(...w.grid.cellOf(o.pos.x, o.pos.y, o.pos.h + CELL / 2)));
}

/** A plank block put in the world right beside agent-1's feet, set burning. */
function fireBeside(c: RunController): number {
  const w = c.world;
  const p = w.agents.get('agent-1')!.pos;
  const [i, j, k] = w.grid.cellOf(p.x + 0.3, p.y, p.h + 0.1);
  w.setBlock(i, j, k, B.Planks);
  const cell = w.grid.index(i, j, k);
  expect(fireOf(c).ignite(w, cell, null)).toBe(true);
  return cell;
}

describe('fire in the feed', () => {
  it('a fire that has gone out is one event line naming who set it and what burned; putting one out is only its action line', () => {
    const names = (id: string) => ({ 'agent-1': 'Red' } as Record<string, string>)[id] ?? id;
    expect(feedOf({ t: 5, type: 'fire', action: 'ended', fire: 'fire#1', by: 'agent-1', burned: 42, crimes: ['crime#1'] }, names))
      .toEqual({ t: 5, agentId: null, kind: 'event', text: 'The fire Red set has gone out: 42 blocks burned.' });
    expect(feedOf({ t: 5, type: 'fire', action: 'ended', fire: 'fire#2', by: null, burned: 1, crimes: [] }, names))
      .toEqual({ t: 5, agentId: null, kind: 'event', text: 'A fire has gone out: 1 block burned.' });
    expect(feedOf({ t: 5, type: 'fire', action: 'out', by: 'agent-1', cells: 3, othersCells: 3 }, names)).toBeNull();
  });

  it('a death in a fire reads in plain words', () => {
    expect(feedOf({ t: 9, type: 'death', agentId: 'agent-1', cause: BURNED })).toEqual({ t: 9, agentId: 'agent-1', kind: 'life', text: 'burned to death.' });
  });
});

describe('fire in a run', { timeout: 180_000 }, () => {
  it('a run resumed mid-fire burns on from where it was, and the fire is over within the bound', async () => {
    const cfg = config();
    const first = make(cfg);
    first.c.start();
    await runFor(first.c, 1);
    const feet = treeFeet(first.c, 8);
    for (const cell of feet) fireOf(first.c).ignite(first.c.world, cell, null);
    await runFor(first.c, 40);
    first.c.pause('user');
    const burning = first.c.burningCells();
    expect(burning.length).toBeGreaterThan(8);

    const store = RunStore.open(first.store.dir);
    const snap = store.latestSnapshot()!;
    expect(snap.extra.fire).toBeDefined();
    const second = make(cfg, { store, snapshot: snap });
    expect(second.c.burningCells()).toEqual(burning);
    second.c.start();
    await runFor(second.c, 30);
    // The cells lit before the first second burned out on time, after the resume, and their trees are gone.
    for (const cell of feet) expect(second.c.world.grid.data[cell]).toBe(B.Air);
    expect(treeFeet(second.c, 8).some((c) => feet.includes(c))).toBe(false);
    await runFor(second.c, FIRE.spreadsFor + FIRE.burnSeconds);
    expect(second.c.world.t).toBeGreaterThan(1 + FIRE.spreadsFor + FIRE.burnSeconds);
    expect(second.c.burningCells()).toEqual([]);
  });

  it('the live view and the log follow the fire: starts and ends in the deltas, burned blocks as block events, and a replay starting mid-fire', async () => {
    const cfg = config();
    const { c, store, deltas } = make(cfg);
    c.start();
    await runFor(c, 1);
    const [foot] = treeFeet(c, 1);
    fireOf(c).ignite(c.world, foot, 'agent-1');
    await runFor(c, 1);
    expect(deltas.some((d) => d.fires.started.includes(foot))).toBe(true);
    expect(c.burningCells()).toContain(foot);
    await runFor(c, 30);
    c.pause('user');
    const midT = c.world.t;
    const mid = c.burningCells();
    c.resume();
    await runFor(c, 40);
    expect(deltas.some((d) => d.fires.ended.includes(foot) && d.blocks.some(([cell, b]) => cell === foot && b === B.Air))).toBe(true);
    const log = events(store);
    expect(log.some((e) => e.type === 'world_delta' && e.fires?.started.includes(foot))).toBe(true);
    expect(log.some((e) => e.type === 'world_delta' && e.fires?.ended.includes(foot))).toBe(true);
    expect(log.some((e) => e.type === 'block' && e.cell === foot && e.b === B.Air)).toBe(true);
    const replay = getReplay(store, midT + 1, midT + 30);
    expect(replay.base.t).toBe(midT);
    expect(replay.fires).toEqual(mid);
  });

  it('a storm puts out every fire and every torch, and a reset clears the fires', async () => {
    const cfg = config();
    const { c, store } = make(cfg);
    c.start();
    await runFor(c, 1);
    const w = c.world;
    for (const cell of treeFeet(c, 4)) fireOf(c).ignite(w, cell, null);
    const red = w.agents.get('agent-1')!;
    const stick = w.addItem('stick', red.pos);
    stick.heldBy = red.id;
    red.inventory.push(stick.id);
    const torch = lightTorchFrom(w, red, stick);
    await runFor(c, 5);
    expect(c.burningCells().length).toBeGreaterThan(0);
    const emit = (e: RunEventBody) => { store.append({ t: w.t, ...e } as RunEvent); };
    inside<DailyEvents>(c, 'daily').force(w, 'storm', emit);
    await runFor(c, 1);
    expect(c.burningCells()).toEqual([]);
    expect(w.items.has(torch.id)).toBe(false);
    expect(red.inventory.map((id) => w.items.get(id)?.kind)).toEqual(['stick']);
    // While the storm lasts nothing catches.
    expect(fireOf(c).ignite(w, treeFeet(c, 6)[5], null)).toBe(true);
    await runFor(c, 1);
    expect(c.burningCells()).toEqual([]);
    expect(events(store).filter((e): e is Of<'fire'> => e.type === 'fire' && e.action === 'ended').length).toBeGreaterThanOrEqual(1);

    inside<DailyEvents>(c, 'daily').clear();
    for (const cell of treeFeet(c, 10).slice(6)) fireOf(c).ignite(w, cell, null);
    await runFor(c, 1);
    expect(c.burningCells().length).toBeGreaterThan(0);
    (c as unknown as { reset(): void }).reset();
    await runFor(c, 1);
    expect(c.burningCells()).toEqual([]);
  });

  it('with health off an agent in the fire is told "It\'s too hot here." once per decision', async () => {
    const cfg = config({ vitals: { hunger: false, thirst: false, sleep: false, health: false } });
    const { c } = make(cfg);
    c.start();
    await runFor(c, 1);                                     // the first round has taken its observation
    fireBeside(c);
    await runFor(c, 10);
    const seen = inside<Sightings>(c, 'sightings').take('agent-1');
    expect(seen.filter((l) => l === TOO_HOT)).toHaveLength(1);
  });

  it('with health on an agent standing in the fire loses FIRE.damage every 2 s', async () => {
    const cfg = config();
    const { c } = make(cfg);
    c.start();
    await runFor(c, 1);
    const red = c.world.agents.get('agent-1')!;
    fireBeside(c);
    const before = red.vitals!.health;
    await runFor(c, 9.9);                                   // the clock crosses 2, 4, 6, 8 and 10
    expect(red.vitals!.health).toBeLessThanOrEqual(before - 5 * FIRE.damage + 1);
    expect(red.vitals!.health).toBeGreaterThan(before - 6 * FIRE.damage);
  });

  it('the burns since the last decision are summed into one line at the next one', async () => {
    const cfg = config();
    const { c, observations } = make(cfg);
    c.start();
    await runFor(c, 21);                                    // past the first round's observation (t 0)
    fireBeside(c);
    await runFor(c, 10);                                    // the clock crosses 22 to 30, and the round at 30 begins
    const obs = observations('agent-1');
    expect(obs).toHaveLength(2);
    expect(obs[1].split('You were burned').length - 1).toBe(1);
    expect(obs[1]).toContain(burnedLine(5 * FIRE.damage));
  });

  it('zombies coming out at nightfall keep clear of burning cells, as of lit fires', async () => {
    const cfg = config({ events: { zombies: true, daily: config().world.events.daily } });
    const { c } = make(cfg);
    c.start();
    await runFor(c, 1790);                                  // nightfall is at 1800 s (20:00 on a 60-minute day)
    expect(inside<{ zombies: Map<string, unknown> }>(c, 'zombies').zombies.size).toBe(0);
    // Every 2 m along the beaches, a burning plank on the sand.
    const w = c.world;
    for (let x = -w.boundaryR; x <= w.boundaryR; x += 2) {
      for (let y = -w.boundaryR; y <= w.boundaryR; y += 2) {
        if (!w.inBounds(x, y) || w.isWater(x, y) || w.grid.standH(x, y) < 0) continue;
        const [i, j] = w.grid.cellOf(x, y, 0);
        const k = w.grid.topSolid(i, j);
        if (k < 0 || w.grid.get(i, j, k) !== B.Sand || w.grid.get(i, j, k + 1) !== B.Air) continue;
        w.setBlock(i, j, k + 1, B.Planks);
        fireOf(c).ignite(w, w.grid.index(i, j, k + 1), null);
      }
    }
    expect(c.burningCells().length).toBeGreaterThan(50);
    // Checked the moment they climb out (before any could walk away): none comes out within 6 m of a burning cell.
    const director = inside<{ zombies: Map<string, { pos: { x: number; y: number } }> }>(c, 'zombies');
    while (director.zombies.size === 0 && c.world.t < 1830) await runFor(c, 0.1);
    expect(c.world.clock.isNight()).toBe(true);
    const burning = c.burningCells().map((cell) => w.grid.centerOf(...w.grid.fromIndex(cell)));
    for (const z of director.zombies.values()) for (const f of burning) expect(Math.hypot(z.pos.x - f.x, z.pos.y - f.y)).toBeGreaterThanOrEqual(6 - 0.2);
  });
});
