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
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-zombies-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
// Task 3.5: on an island with doors the notice says how they keep zombies out.
const NIGHT_FALLS = "Night falls. Zombies are coming out of the sea. They can't open doors: inside a building with its door shut you are safe from them, and they keep away from lit fires.";

function config(patch: Partial<RunConfig> = {}, zombies = true): RunConfig {
  const world = { ...fullWorld(1), events: { ...fullWorld(1).events, zombies } };
  return {
    ...defaultRunConfig(world), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
    spendingLimitUsd: null, askMood: false, resetEveryHours: null, ...patch,
  };
}

const LOOK = JSON.stringify({ thought: 'ok', actions: [{ tool: 'look_around', args: {} }] });

function make(cfg: RunConfig, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider({ script: [LOOK] }), ...extra,
  });
  return { c, store };
}

const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const ofType = <T extends RunEvent['type']>(store: RunStore, type: T) => events(store).filter((e): e is Of<T> => e.type === type);
const zombiesIn = (store: RunStore): unknown[] => ((store.latestSnapshot()!.extra as { zombies: { zombies: unknown[] } }).zombies.zombies);

describe('zombies in a run', { timeout: 60_000 }, () => {
  it('night falls at 20:00: both agents hear it, three zombies show in the frames, and a snapshot keeps them', async () => {
    const { c, store } = make(config());
    c.world.clock.t = 1800 - 20;                                  // 19:57, just before night
    c.start();
    await runFor(c, 40);
    expect(ofType(store, 'world_event').filter((e) => e.kind === 'zombies').map((e) => e.text)).toEqual([NIGHT_FALLS]);
    const obs = ofType(store, 'decision').filter((d) => d.observation.includes(NIGHT_FALLS));
    expect(new Set(obs.map((d) => d.agentId))).toEqual(new Set(['agent-1', 'agent-2']));
    const frames = store.readFrames(1800, Infinity).filter((f) => f.zombies);
    expect(frames.length).toBeGreaterThan(5);
    expect(frames.at(-1)!.zombies).toHaveLength(3);
    expect(frames.at(-1)!.zombies![0]).toEqual([expect.stringMatching(/^zombie#\d$/), expect.any(Number), expect.any(Number), expect.any(Number)]);
    c.pause('user');
    expect(zombiesIn(RunStore.open(store.dir))).toHaveLength(3);
  });

  it('a resumed run mid-night keeps its zombies and does not announce the night again', async () => {
    const cfg = config();
    const first = make(cfg);
    first.c.world.clock.t = 1800 - 5;
    first.c.start();
    await runFor(first.c, 30);
    first.c.pause('user');
    const store = RunStore.open(first.store.dir);
    const snapshot = store.latestSnapshot()!;
    const before = (snapshot.extra as { zombies: { zombies: { id: string }[] } }).zombies.zombies.map((z) => z.id);
    expect(before).toHaveLength(3);
    const second = make(cfg, { store, snapshot });
    second.c.start();
    await runFor(second.c, 30);
    second.c.pause('user');
    expect(ofType(store, 'world_event').filter((e) => e.kind === 'zombies')).toHaveLength(1);
    expect((store.latestSnapshot()!.extra as { zombies: { zombies: { id: string }[] } }).zombies.zombies.map((z) => z.id)).toEqual(before);
  });

  it('with the zombies toggle off nothing comes, even in the dead of night', async () => {
    const { c, store } = make(config({}, false));
    c.world.clock.t = 1800 - 5;
    c.start();
    await runFor(c, 60);
    expect(ofType(store, 'world_event').filter((e) => e.kind === 'zombies')).toEqual([]);
    expect(store.readFrames(0, Infinity).some((f) => f.zombies)).toBe(false);
  });

  it('dawn crumbles them and the agents are told', async () => {
    const { c, store } = make(config());
    c.world.clock.t = 1800 - 5;
    c.start();
    await runFor(c, 20);
    expect(zombiesIn((c.pause('user'), RunStore.open(store.dir)))).toHaveLength(3);
    c.resume();
    c.world.clock.t = 3150 - 5;
    await runFor(c, 20);
    expect(ofType(store, 'world_event').map((e) => e.text)).toContain('The zombies crumble into sand.');
    c.pause('user');
    expect(zombiesIn(RunStore.open(store.dir))).toHaveLength(0);
    const told = ofType(store, 'decision').filter((d) => d.observation.includes('The zombies crumble into sand.'));
    expect(told.length).toBeGreaterThan(0);
  });

  it('a reset clears the zombies', async () => {
    const cfg = config({ dayLengthMinutes: 1440, resetEveryHours: 12, lengthHours: 48 });
    const { c, store } = make(cfg);
    c.world.clock.t = 43200 - 5;                                  // 20:00 is also when the 12 h reset is due
    c.start();
    await runFor(c, 90);
    c.pause('user');
    expect(ofType(store, 'world_event').filter((e) => e.kind === 'zombies')).toHaveLength(1);   // they came out first,
    expect(ofType(store, 'life_started')).toHaveLength(1);                                    // then the reset took them
    expect(zombiesIn(RunStore.open(store.dir))).toHaveLength(0);
  });
});
