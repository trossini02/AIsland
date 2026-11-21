import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { RunStore } from './store';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-daily-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const LOOK = JSON.stringify({ thought: 'ok', actions: [{ tool: 'look_around', args: {} }] });

function config(): RunConfig {
  const base = fullWorld(1);
  const daily = { storm: true, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
  const world = { ...base, events: { zombies: false, daily } };
  return {
    ...defaultRunConfig(world), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
    spendingLimitUsd: null, askMood: false, resetEveryHours: null,
  };
}

function make(cfg: RunConfig, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider({ script: [LOOK] }), ...extra,
  });
  return { c, store };
}

const worldEvents = (store: RunStore) => { store.flush(); return store.readEvents().filter((e): e is Extract<RunEvent, { type: 'world_event' }> => e.type === 'world_event'); };

describe('daily events in a run', { timeout: 120_000 }, () => {
  it('a storm is on the live state, narrows sight for everyone, and a run resumed mid-storm finishes it', async () => {
    const cfg = config();
    const first = make(cfg);
    first.c.start();
    for (let n = 0; n < 60 && !first.c.liveState().events.includes('storm'); n++) await runFor(first.c, 30);
    expect(first.c.liveState().events).toEqual(['storm']);
    expect(first.c.world.clock.sightRange()).toBe(10);
    await runFor(first.c, 30);
    first.c.pause('user');
    expect(worldEvents(first.store).filter((e) => e.kind === 'storm')).toHaveLength(1);

    const store = RunStore.open(first.store.dir);
    const second = make(cfg, { store, snapshot: store.latestSnapshot()! });
    expect(second.c.liveState().events).toEqual(['storm']);
    expect(second.c.world.clock.sightRange()).toBe(10);
    second.c.start();
    await runFor(second.c, 400);        // past its end: 2 island hours = 300 s
    second.c.pause('user');
    expect(second.c.liveState().events).toEqual([]);
    expect(second.c.world.clock.sightRange()).toBeGreaterThanOrEqual(8);
    expect(worldEvents(store).filter((e) => e.kind === 'storm')).toHaveLength(1);   // not started again
  });
});
