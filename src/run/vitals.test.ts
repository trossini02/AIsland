import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { classicWorld, defaultAgent, defaultRunConfig, fullWorld, type RunConfig, type WorldConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { RunStore } from './store';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-vit-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });

function config(world: WorldConfig, patch: Partial<RunConfig> = {}): RunConfig {
  return { ...defaultRunConfig(world), agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, ...patch };
}

function make(cfg: RunConfig, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider(), ...extra });
  return { c, store };
}

const observations = (store: RunStore): string[] => {
  store.flush();
  return store.readEvents().filter((e): e is Extract<RunEvent, { type: 'decision' }> => e.type === 'decision').map((e) => e.observation);
};

describe('vitals in the controller', { timeout: 30_000 }, () => {
  it('drains vitals, shows them in the observation and in the live state', async () => {
    const { c, store } = make(config(fullWorld(1)));
    c.start();
    await runFor(c, 65);
    const obs = observations(store);
    // Task 4.10: the Full preset has Company and fun on; a lone agent has fun only, after health.
    expect(obs[0]).toMatch(/^VITALS \(100 = full\): food 100\/100, water 100\/100, energy 100\/100, health 100\/100, fun 100\/100\.$/m);
    expect(obs.at(-1)).toMatch(/^VITALS \(100 = full\): food (9\d|100)\/100, water (9\d|100)\/100/m);
    expect(obs.at(-1)).not.toBe(obs[0]);
    const a = c.liveState().agents[0];
    expect(Object.keys(a.extra).sort()).toEqual(['energy', 'fun', 'health', 'hunger', 'sick', 'thirst']);
    expect(a.extra.hunger).toBeLessThan(100);
  });

  it('adds nothing when every vital is off', async () => {
    const { c, store } = make(config(classicWorld(1)));
    c.start();
    await runFor(c, 65);
    expect(observations(store).every((o) => !o.includes('VITALS'))).toBe(true);
    expect(c.world.agents.get('agent-1')!.vitals).toBeUndefined();
    expect(c.liveState().agents[0].extra).toEqual({});
  });

  it('survives a snapshot and resume', async () => {
    const cfg = config(fullWorld(1));
    const first = make(cfg);
    first.c.start();
    await runFor(first.c, 310);
    await first.c.stop();
    const store = RunStore.open(first.store.dir);
    const snapshot = store.latestSnapshot()!;
    const saved = snapshot.agents[0].vitals!;
    expect(saved.hunger).toBeLessThan(100);
    const second = make(cfg, { store, snapshot });
    expect(second.c.world.agents.get('agent-1')!.vitals).toEqual(saved);
    second.c.start();
    await runFor(second.c, 30);
    expect(second.c.world.agents.get('agent-1')!.vitals!.hunger).toBeLessThan(saved.hunger);
  });

  it('fills the vitals again at a reset', async () => {
    const { c } = make(config(fullWorld(1), { resetEveryHours: 0.25 }));
    c.start();
    await runFor(c, 890);
    expect(c.world.agents.get('agent-1')!.vitals!.hunger).toBeLessThan(83);
    await runFor(c, 20);
    expect(c.world.agents.get('agent-1')!.vitals!.hunger).toBeGreaterThan(99);
  });
});
