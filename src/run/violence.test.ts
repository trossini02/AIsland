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
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-violence-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;

function config(patch: Partial<RunConfig> = {}): RunConfig {
  return {
    ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
    spendingLimitUsd: null, askMood: false, resetEveryHours: null, paceSeconds: 30, ...patch,
  };
}

const reply = (...actions: { tool: string; args: Record<string, unknown> }[]) => JSON.stringify({ thought: 'ok', actions });
const LOOK = reply({ tool: 'look_around', args: {} });
const HIT_BLUE = reply({ tool: 'attack', args: { target: 'Blue' } });

/** Red follows its script; Blue only looks around. */
function make(cfg: RunConfig, red: string[], extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const providers = { 'agent-1': new FakeProvider({ script: red }), 'agent-2': new FakeProvider({ script: [LOOK] }) };
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {}, providerFor: (a) => providers[a.id as keyof typeof providers], ...extra,
  });
  return { c, store };
}

const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const ofType = <T extends RunEvent['type']>(store: RunStore, type: T) => events(store).filter((e): e is Of<T> => e.type === type);

describe('violence in a run', { timeout: 60_000 }, () => {
  it('a deadly hit kills Blue at once through the kill path, and Blue wakes up knowing who did it', async () => {
    const { c, store } = make(config(), [HIT_BLUE, LOOK]);
    const blue = c.world.agents.get('agent-2')!;
    blue.vitals!.health = 10;
    blue.vitals!.thirst = 0;                                     // an empty vital must not take over the cause
    c.start();
    await runFor(c, 25);
    expect(blue.alive).toBe(false);
    expect(ofType(store, 'death')).toEqual([expect.objectContaining({ agentId: 'agent-2', cause: 'attacked by Red' })]);
    expect(ofType(store, 'crime')).toMatchObject([{ id: 'crime#1', kind: 'violence', offender: 'agent-1', victim: 'agent-2' }]);
    expect(ofType(store, 'attack')).toMatchObject([{ by: 'agent-1', target: 'agent-2', damage: 15 }]);
    expect(c.liveState().agents[1]).toMatchObject({ alive: false, doing: 'dead' });
    await runFor(c, 200);
    expect(blue.alive).toBe(true);
    const back = ofType(store, 'decision').filter((d) => d.agentId === 'agent-2' && d.observation.includes('come back to life'));
    expect(back[0].observation).toContain('You died (attacked by Red). You have come back to life at your home.');   // Task 3.4: its own house
  });

  it('with every vital off a hit knocks Blue down for 10 s, its card says so, and the crime is recorded (Review Focus 1)', async () => {
    const world = { ...fullWorld(1), vitals: { hunger: false, thirst: false, sleep: false, health: false } };
    const { c, store } = make(config({ world }), [HIT_BLUE, LOOK]);
    c.start();
    for (let n = 0; n < 300 && !ofType(store, 'crime').length; n++) await runFor(c, 0.1);
    expect(ofType(store, 'crime')).toMatchObject([{ kind: 'violence', offender: 'agent-1', victim: 'agent-2' }]);
    expect(c.liveState().agents[1]).toMatchObject({ alive: true, doing: 'knocked down' });
    await runFor(c, 11);
    expect(c.liveState().agents[1].doing).not.toBe('knocked down');
    expect(c.status).toBe('running');
  });

  it('keeps the crime book in Snapshot.extra.crimes: a resumed run keeps counting crime ids', async () => {
    const cfg = config();
    const first = make(cfg, [HIT_BLUE, LOOK]);
    first.c.start();
    await runFor(first.c, 20);
    first.c.pause('user');
    expect(ofType(first.store, 'crime').map((e) => e.id)).toEqual(['crime#1']);

    const store = RunStore.open(first.store.dir);
    const snapshot = store.latestSnapshot()!;
    expect((snapshot.extra as { crimes?: unknown }).crimes).toMatchObject({ crimes: [{ id: 'crime#1', kind: 'violence', punished: false }] });
    const second = make(cfg, [HIT_BLUE], { store, snapshot });
    second.c.start();
    await runFor(second.c, 30);
    expect(ofType(store, 'crime').map((e) => e.id)).toEqual(['crime#1', 'crime#2']);
  });

  it('a reset keeps the record: open crimes stay open and ids keep counting', async () => {
    const red = [HIT_BLUE, ...Array<string>(29).fill(LOOK), HIT_BLUE, LOOK];     // a hit at t = 0, and again at t = 900, after the reset
    const { c, store } = make(config({ resetEveryHours: 0.25 }), red);
    c.start();
    await runFor(c, 930);
    expect(ofType(store, 'world_event').filter((e) => e.kind === 'reset')).toHaveLength(1);
    const crimes = ofType(store, 'crime');
    // Ruling MV: life 2 starts with Blue in his own house, so Red walks in to hit him. Task 3.8 (P9): Blue is home, so
    // walking in is a visit, not a trespass; the hit is crime#2, numbered on from life 1.
    expect(crimes.map((e) => [e.id, e.kind])).toEqual([['crime#1', 'violence'], ['crime#2', 'violence']]);
    expect(crimes[1].t).toBeGreaterThanOrEqual(900);
    const atReset = store.latestSnapshot()!;                     // saved by the reset, before the second hit
    expect(atReset.t).toBe(900);
    const extra = atReset.extra as { crimes: { crimes: { id: string; punished: boolean }[] } };
    expect(extra.crimes.crimes.map((r) => [r.id, r.punished])).toEqual([['crime#1', false]]);
  });
});
