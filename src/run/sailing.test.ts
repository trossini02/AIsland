import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig } from '../shared/config';
import type { AgentBody, WorldObject } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import { isRiding } from '../sim/boats';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { RunStore } from './store';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-sailing-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const manualDriver = (): Driver => ({ start() {}, stop() {} });
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const SAIL = JSON.stringify({ thought: 'sail', actions: [{ tool: 'sail', args: { destination: 'west beach' } }] });
const LOOK = JSON.stringify({ thought: 'look', actions: [{ tool: 'look_around', args: {} }] });
const RED: AgentId = 'agent-1';

/** Red alone on a Full island with every place on, no zombies or daily events. Its first decision sails from the port to the west beach. */
function config(patch: Partial<RunConfig> = {}): RunConfig {
  return {
    ...defaultRunConfig({ ...fullWorld(1), events: { zombies: false, daily: NO_DAILY } }),
    agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, askMood: false, resetEveryHours: null, lengthHours: 8, ...patch,
  };
}

function make(cfg: RunConfig, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider({ script: [SAIL, LOOK] }), ...extra });
  return { c, store };
}

const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const sails = (store: RunStore) => events(store).filter((e): e is Of<'action'> => e.type === 'action' && e.tool === 'sail');
const body = (c: RunController): AgentBody => c.world.agents.get(RED)!;
const boats = (c: RunController): WorldObject[] => [...c.world.objects.values()].filter((o) => o.kind === 'boat');
const onLand = (c: RunController): boolean => !c.world.isSea(body(c).pos.x, body(c).pos.y);
/** The controller's private parts these tests reach: its agents and queues, its kill path and its snapshot. */
interface Inside { agents: { queue: { current: unknown } }[]; kill(a: unknown, cause: string): void; saveSnapshot(): void }

/** Starts the run with Red on the port's landing point; its sail is applied at t = 5. */
async function setOff(c: RunController): Promise<void> {
  body(c).pos = { x: 47, y: 9, h: c.world.grid.standH(47, 9) };
  c.start();
  await runFor(c, 5.05);
  expect(isRiding(c.world, body(c))).toBe(true);
}

describe('sailing in a run', { timeout: 60_000 }, () => {
  it('a sail decision carries Red round to the west beach; the boat is logged as it moves, and the trip is one action', async () => {
    const { c, store } = make(config());
    await setOff(c);
    expect(c.liveState().agents[0].doing).toBe('sailing to the west beach');
    await runFor(c, 70);
    const [done] = sails(store);
    expect(done).toMatchObject({ ok: true, message: 'You sailed to the west beach and stepped ashore.', startT: 5 });
    expect(body(c).pos).toMatchObject({ x: -48, y: 2 });
    expect(boats(c)[0].state).toEqual({ stop: 'west beach', riderId: null });
    const moves = events(store).filter((e): e is Of<'world_delta'> => e.type === 'world_delta' && e.objectsChanged.some((o) => o.id === 'boat#1'));
    expect(moves.length).toBeGreaterThan(30);
    expect(moves.at(-1)!.objectsChanged.find((o) => o.id === 'boat#1')!.state).toEqual({ stop: 'west beach', riderId: null });
  });

  it('a run resumed mid-voyage carries on: the boat arrives and the trip is reported once', async () => {
    const cfg = config();
    const first = make(cfg);
    await setOff(first.c);
    await runFor(first.c, 20);
    first.c.pause('user');
    const at = { ...boats(first.c)[0].pos };

    const store = RunStore.open(first.store.dir);
    const second = make(cfg, { store, snapshot: store.latestSnapshot(), providerFor: () => new FakeProvider({ script: [LOOK] }) });
    expect(boats(second.c)[0].pos).toEqual(at);
    expect(second.c.liveState().agents[0].doing).toBe('sailing to the west beach');
    second.c.start();
    await runFor(second.c, 60);
    const done = sails(store);
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ ok: true, message: 'You sailed to the west beach and stepped ashore.' });
    expect(body(second.c).pos).toMatchObject({ x: -48, y: 2 });
  });

  it('a rider who died in the tick a snapshot was taken resumes dead and with no trip; its boat sails on empty and moors (Ruling ER)', async () => {
    const cfg = config();
    const first = make(cfg);
    await setOff(first.c);
    await runFor(first.c, 10);
    first.c.pause('user');
    // A vitals death comes after the boats moved in its tick, so a snapshot of that tick still has Red in its boat.
    const before = first.c as unknown as Inside;
    before.kill(before.agents[0], 'thirst');
    before.saveSnapshot();
    expect(boats(first.c)[0].state.riderId).toBe(RED);

    const store = RunStore.open(first.store.dir);
    const second = make(cfg, { store, snapshot: store.latestSnapshot(), providerFor: () => new FakeProvider({ script: [LOOK] }) });
    expect(body(second.c).alive).toBe(false);
    expect((second.c as unknown as Inside).agents[0].queue.current).toBeNull();
    expect(boats(second.c)[0].state).toMatchObject({ stop: null, riderId: null, voyage: { to: 'west beach' } });
    second.c.start();
    await runFor(second.c, 190);
    expect(body(second.c).alive).toBe(true);
    expect(onLand(second.c)).toBe(true);
    expect(boats(second.c)[0].state).toEqual({ stop: 'west beach', riderId: null });
    expect(sails(store)).toEqual([]);                              // no stale "ended early" trip after the respawn
  });

  it.each([true, false])('a reset mid-voyage puts Red on land (island kept: %s); the boat sails on empty and moors (Ruling ER), or a new island has both at the port', async (islandChanges) => {
    const { c, store } = make(config({ resetEveryHours: 0.005, keepAcrossResets: { islandChanges, belongings: false } }));
    await setOff(c);
    await runFor(c, 13.5);                                        // the reset comes at t = 18, mid-voyage
    expect(c.liveState().life).toBe(2);
    expect(onLand(c)).toBe(true);
    expect(isRiding(c.world, body(c))).toBe(false);
    if (islandChanges) {
      expect(boats(c)[0].state).toMatchObject({ stop: null, riderId: null, voyage: { to: 'west beach' } });
    } else {
      expect(boats(c).map((b) => [b.pos.x, b.pos.y, b.state])).toEqual([[55, 7, { stop: 'port', riderId: null }], [55, 11, { stop: 'port', riderId: null }]]);
    }
    const back = { ...body(c).pos };
    await runFor(c, 2);
    expect(body(c).pos).toEqual(back);
    if (islandChanges) {
      await runFor(c, 50);
      expect(boats(c)[0].state).toEqual({ stop: 'west beach', riderId: null });
    }
    expect(sails(store).filter((e) => e.ok)).toEqual([]);
  });

  it('a rider who dies at sea comes back on land; its boat carries on empty and moors at its stop (Ruling ER)', async () => {
    const { c, store } = make(config());
    await setOff(c);
    await runFor(c, 10);
    const v = body(c).vitals!;
    v.health = 0.001;
    v.thirst = 0;
    await runFor(c, 1);
    expect(body(c).alive).toBe(false);
    const boat = boats(c)[0];
    expect(boat.state).toMatchObject({ stop: null, riderId: null, voyage: { to: 'west beach' } });
    await runFor(c, 185);
    expect(body(c).alive).toBe(true);
    expect(onLand(c)).toBe(true);
    expect(boat.state).toEqual({ stop: 'west beach', riderId: null });
    expect(sails(store)).toEqual([]);
  });
});
