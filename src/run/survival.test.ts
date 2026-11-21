import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import type { Music } from '../sim/music';
import type { Plans } from '../sim/plans';
import { wake } from '../sim/tools/survival';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { RunStore } from './store';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-surv-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });

function config(patch: Partial<RunConfig> = {}): RunConfig {
  return { ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, askMood: false, ...patch };
}

const reply = (...actions: { tool: string; args: Record<string, unknown> }[]) => JSON.stringify({ thought: 'ok', actions });
const LOOK = reply({ tool: 'look_around', args: {} });

/** Red starts just outside its own house's door (unless resumed), a few metres from its bed, as it started by the cabin's before Task 3.2. */
function make(cfg: RunConfig, script: string[], extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const provider = new FakeProvider({ script });
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider, ...extra });
  if (!extra.snapshot) byHome(c);
  return { c, store, provider };
}

const decisions = (store: RunStore) => {
  store.flush();
  return store.readEvents().filter((e): e is Extract<RunEvent, { type: 'decision' }> => e.type === 'decision');
};

const body = (c: RunController) => c.world.agents.get('agent-1')!;
const SLEEP = reply({ tool: 'sleep', args: {} });

/** Red tires first: by day a sleep needs energy below 60 (Task 2.5), and a nap lasts until it is full again. */
function tire(c: RunController, energy = 50): void { body(c).vitals!.energy = energy; }
/** Red's own home on the Full island's village (world version 2, Task 3.2): home 1. */
const ownHome = (c: RunController) => [...c.world.objects.values()].find((o) => o.kind === 'home' && o.state.owner === 'agent-1')!;
/** Red's bed: the one in its own house; a sleeper walks there first (Task 2.5). */
const ownBed = (c: RunController) => {
  const r = ownHome(c).state.area as { x0: number; x1: number; y0: number; y1: number };
  return [...c.world.objects.values()].find((o) => o.kind === 'bed' && o.pos.x >= r.x0 && o.pos.x <= r.x1 && o.pos.y >= r.y0 && o.pos.y <= r.y1)!;
};
/** Stands Red 1 m outside its house's door, which faces south. */
function byHome(c: RunController): void {
  const door = [...c.world.objects.values()].find((o) => o.kind === 'door' && o.state.slot === ownHome(c).state.slot)!;
  body(c).pos = { x: door.pos.x, y: door.pos.y + 1, h: c.world.grid.standH(door.pos.x, door.pos.y + 1) };
}
/** Stands Red beside its bed, so a sleep starts at once. */
function besideBed(c: RunController): void {
  const bed = ownBed(c);
  body(c).pos = { x: bed.pos.x + 1, y: bed.pos.y, h: c.world.grid.standH(bed.pos.x + 1, bed.pos.y) };
}

describe('sleeping in a run', { timeout: 30_000 }, () => {
  it('is not asked to decide while asleep, and wakes when woken, with the reason in its next observation', async () => {
    const { c, store, provider } = make(config(), [SLEEP, LOOK]);
    tire(c);
    c.start();
    await runFor(c, 15);                                    // its turn at t = 0 applied at t = 5; it walks to its bed
    expect(decisions(store)).toHaveLength(1);
    expect(body(c).sleep).toMatchObject({ kind: 'nap', bed: ownBed(c).id });
    expect(body(c).anim).toBe('sleep');
    expect(c.liveState().agents[0].doing).toBe('sleeping');

    await runFor(c, 100);                                   // turns at 30, 60, 90 pass by
    expect(decisions(store)).toHaveLength(1);
    expect(provider.calls).toHaveLength(1);

    expect(wake(body(c), 'You were shaken awake.')).toBe(true);
    await runFor(c, 40);
    const ds = decisions(store);
    expect(ds.length).toBeGreaterThan(1);
    expect(ds[1].observation).toContain('sleep: You were shaken awake.');
    expect(body(c).sleep).toBeNull();
  });

  it('a nap ends by itself when energy is full', async () => {
    const { c, store } = make(config(), [SLEEP, LOOK]);
    tire(c);
    c.start();
    await runFor(c, 15);
    expect(body(c).sleep).toMatchObject({ kind: 'nap' });
    await runFor(c, 460);                                   // 50 energy at a bed's 450 a day: a ninth of a 60-minute day, 400 s
    expect(body(c).vitals!.energy).toBeGreaterThan(95);     // full when it woke, a little less after the time since
    expect(body(c).sleep).toBeNull();
    const later = decisions(store).slice(1);
    expect(later.length).toBeGreaterThan(0);
    expect(later[0].observation).toMatch(/sleep: You woke up rested after sleeping/);
  });

  it('with energy not a vital, it sleeps only at night, and wakes at 06:00', async () => {
    const cfg = config({ world: { ...fullWorld(1), vitals: { hunger: true, thirst: true, sleep: false, health: true } } });
    // Its end-of-day call (Task 2.6) comes as it lies down: it writes a line.
    const NOTE = reply({ tool: 'write_notebook', args: { text: 'Day 1: I rested.' } });
    const { c, store } = make(cfg, [SLEEP, NOTE, LOOK]);
    c.world.clock.t = c.world.clock.tAt(2, 5, 0);           // 05:00: an hour of night left, 150 s of a 60-minute day
    c.start();
    await runFor(c, 60);
    expect(body(c).sleep).toMatchObject({ kind: 'night', untilT: c.world.clock.tAt(2, 6, 0) });
    await runFor(c, 120);
    expect(body(c).sleep).toBeNull();
    expect(decisions(store)[1].endOfDay).toBe(true);
    expect(decisions(store)[2].observation).toContain('sleep: You woke up in the morning after sleeping 1 hour.');
  });

  it('restores energy faster in a bed than on the ground', async () => {
    const bedRun = make(config(), [SLEEP, LOOK]);
    besideBed(bedRun.c);
    tire(bedRun.c);
    bedRun.c.start();
    await runFor(bedRun.c, 105);
    expect(body(bedRun.c).sleep).toMatchObject({ bed: ownBed(bedRun.c).id });
    const inBed = body(bedRun.c).vitals!.energy;

    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    const groundRun = make(config(), [SLEEP, LOOK]);
    for (const o of [...groundRun.c.world.objects.values()]) if (o.kind === 'bed') groundRun.c.world.removeObject(o.id);   // an island with no bed: it sleeps where it stands
    tire(groundRun.c);
    groundRun.c.start();
    await runFor(groundRun.c, 105);
    expect(body(groundRun.c).sleep).toMatchObject({ bed: null });
    expect(body(groundRun.c).vitals!.energy).toBeGreaterThan(50);
    expect(inBed).toBeGreaterThan(body(groundRun.c).vitals!.energy);
  });

  it('stays asleep after a resume and still is not asked', async () => {
    const cfg = config();
    const first = make(cfg, [SLEEP, LOOK]);
    tire(first.c);
    first.c.start();
    await runFor(first.c, 20);
    expect(body(first.c).sleep).toMatchObject({ kind: 'nap', untilT: Infinity });
    await first.c.stop();
    const store = RunStore.open(first.store.dir);
    const snapshot = store.latestSnapshot()!;
    expect(snapshot.agents[0].sleep).not.toBeNull();
    const before = decisions(store).length;

    const second = make(cfg, [reply({ tool: 'go_to', args: { target: 'pond' } }), LOOK], { store, snapshot });
    expect(body(second.c).sleep).toMatchObject({ kind: 'nap', untilT: Infinity, bed: ownBed(second.c).id });   // a nap's end is energy, not a time
    expect(body(second.c).anim).toBe('sleep');
    const getUpAt = snapshot.agents[0].sleep!.getUpAt!;
    second.c.start();
    await runFor(second.c, 100);
    expect(decisions(store)).toHaveLength(before);
    expect(second.provider.calls).toHaveLength(0);
    expect(second.c.liveState().agents[0].doing).toBe('sleeping');

    wake(body(second.c), 'You woke up.');
    await runFor(second.c, 1);
    expect(body(second.c).pos).toEqual(getUpAt);                 // it gets up beside the bed, where it stood before lying down
    await runFor(second.c, 60);
    expect(decisions(store).length).toBeGreaterThan(before);
    store.flush();
    expect(store.readEvents().find((e) => e.type === 'action' && e.tool === 'go_to')).toMatchObject({ ok: true, message: expect.stringMatching(/^You arrived at the pond\./) });
  });

  it('a reset on a kept island wakes the sleeper', async () => {
    // A nap from energy 5 would last about 760 s in its bed; the reset at 360 s ends it.
    const cfg = config({ resetEveryHours: 0.1, keepAcrossResets: { islandChanges: true, belongings: true } });
    const { c } = make(cfg, [SLEEP, LOOK]);
    tire(c, 5);
    c.start();
    await runFor(c, 15);
    expect(body(c).sleep).not.toBeNull();
    await runFor(c, 360);
    expect(c.liveState().life).toBe(2);
    expect(body(c).sleep).toBeNull();
    expect(body(c).anim).not.toBe('sleep');
  });

  it('a decision applied after the agent fell asleep, with a lasting action in it, gets it up, and it is asked again (Ruling FY)', async () => {
    // Observed at t = 10 while it waits, applied at 15: by then the sleep it planned at 5 has begun (at 12, beside its bed).
    const { c, store } = make(config({ paceSeconds: 10 }), [
      reply({ tool: 'wait', args: { seconds: 7 } }, { tool: 'sleep', args: {} }), reply({ tool: 'go_to', args: { target: 'pond' } }), LOOK,
    ]);
    besideBed(c);
    tire(c);
    c.start();
    await runFor(c, 6);
    expect(c.sendMessage('agent-1', 'Are you awake?').ok).toBe(true);   // Stage 2 Task 2.4: news, so it is asked at 10 though it waits
    await runFor(c, 8);
    expect(body(c).sleep).not.toBeNull();
    await runFor(c, 2);                                      // t = 16: the go_to has been applied
    expect(body(c).sleep).toBeNull();
    expect(body(c).anim).not.toBe('sleep');
    await runFor(c, 90);
    const ds = decisions(store);
    expect(ds.map((d) => d.t).slice(0, 2)).toEqual([0, 10]);
    expect(ds.length).toBeGreaterThan(3);                     // awake, it is asked again: when its walk ends, then each turn
    const arrived = store.readEvents().find((e) => e.type === 'action' && e.tool === 'go_to')!;
    expect(arrived).toMatchObject({ ok: true, message: expect.stringMatching(/^You arrived at the pond\./) });   // its walk set off from beside the bed (review I-2)
    const next = ds[2];
    expect(next.t).toBeGreaterThan(arrived.t);               // a walker is not asked until its walk ends (Task 2.4)
    expect(next.t).toBeLessThanOrEqual(arrived.t + 10.1);
    expect(next.observation).toContain('sleep: You get up.');
  });
});

describe('a garden in a run', { timeout: 60_000 }, () => {
  const PLANT = reply({ tool: 'pick_up', args: { item: 'seed' } }, { tool: 'plant', args: { seed: 'seed' } });
  const plots = (c: RunController) => [...c.world.objects.values()].filter((o) => o.kind === 'garden_plot');
  /** Plots an agent planted during the run (two beds start ripe, planted long before it began: Ruling CA). */
  const plantedInRun = (c: RunController) => plots(c).filter((p) => p.state.crop === 'vegetable' && (p.state.plantedT as number) >= 0);

  it('a planted plot survives a snapshot and resume, and ripens', async () => {
    const cfg = config();
    const first = make(cfg, [PLANT, LOOK]);
    first.c.start();
    await runFor(first.c, 45);
    const planted = plantedInRun(first.c);
    expect(planted).toHaveLength(1);
    const plantedT = planted[0].state.plantedT as number;
    await first.c.stop();

    const store = RunStore.open(first.store.dir);
    const snapshot = store.latestSnapshot()!;
    const second = make(cfg, [LOOK], { store, snapshot });
    const again = plots(second.c).find((p) => p.id === planted[0].id)!;
    expect(again.state).toEqual({ crop: 'vegetable', plantedT, plantedBy: 'agent-1', cells: expect.any(Array) });   // the plot keeps its cells (Task 4.4)
    second.c.start();
    await runFor(second.c, 5);
    expect(again.state.plantedT).toBe(plantedT);
  });

  it('a reset keeps the planting on a kept island and clears it on a new one', async () => {
    for (const islandChanges of [true, false]) {
      fs.rmSync(root, { recursive: true, force: true });
      fs.mkdirSync(root, { recursive: true });
      const cfg = config({ resetEveryHours: 0.25, keepAcrossResets: { islandChanges, belongings: true } });
      const { c } = make(cfg, [PLANT, LOOK]);
      c.start();
      await runFor(c, 60);
      expect(plantedInRun(c)).toHaveLength(1);
      await runFor(c, 900);
      expect(c.liveState().life).toBe(2);
      expect(plantedInRun(c)).toHaveLength(islandChanges ? 1 : 0);
    }
  });
});

// Task 4.10: Company and Fun step, show and come back full whether or not any vital is on.
describe('Company and Fun in a run (Task 4.10)', { timeout: 30_000 }, () => {
  const NO_VITALS = { hunger: false, thirst: false, sleep: false, health: false };

  it('with every vital off they still move, show alone on the VITALS line and on the live card', async () => {
    const { c, store } = make(config({ world: { ...fullWorld(1), vitals: NO_VITALS } }), [LOOK]);
    expect(body(c).vitals).toBeUndefined();
    expect(body(c).needs).toEqual({ company: 100, fun: 100 });
    c.start();
    await runFor(c, 155);                                   // past an island hour of a 60-minute day: fun 96
    expect(body(c).needs!.fun).toBeLessThan(96.1);
    expect(body(c).needs!.company).toBe(100);               // a lone agent has no company
    const last = decisions(store).at(-1)!;
    expect(last.observation).toMatch(/\nVITALS \(100 = full\): fun 9\d\/100\.\n/);
    expect(c.liveState().agents[0].extra).toEqual({ fun: expect.any(Number) });
  });

  it('with the switch off there is nothing of them anywhere', async () => {
    const { c, store } = make(config({ world: { ...fullWorld(1), socialNeeds: false } }), [LOOK]);
    expect(body(c).needs).toBeUndefined();
    c.start();
    await runFor(c, 30);
    expect(decisions(store).at(-1)!.observation).not.toMatch(/company|fun \d/);
    expect(Object.keys(c.liveState().agents[0].extra).sort()).toEqual(['energy', 'health', 'hunger', 'sick', 'thirst']);
  });

  it('survive a snapshot and resume, with the notice latch, as part of the body', async () => {
    const cfg = config({ agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')] });
    const first = make(cfg, [LOOK]);
    first.c.start();
    await runFor(first.c, 30);
    body(first.c).needs = { company: 20, fun: 50, lonelyTold: true };
    await runFor(first.c, 10);
    await first.c.stop();
    const store = RunStore.open(first.store.dir);
    const snapshot = store.latestSnapshot()!;
    const saved = snapshot.agents[0].needs!;
    expect(saved).toMatchObject({ lonelyTold: true });
    expect(saved.fun).toBeLessThan(50);
    const second = make(cfg, [LOOK], { store, snapshot });
    expect(body(second.c).needs).toEqual(saved);
  });

  // Task 4.12 (from Task 4.10's review): the run feeds stepNeeds who is near, what is heard and where an event is under way.
  it('company rises near an awake agent and falls alone; fun rises hearing music and at an event under way', async () => {
    const WAIT = reply({ tool: 'wait', args: { seconds: 120 } });
    const cfg = config({ world: { ...fullWorld(1), vitals: NO_VITALS }, agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')] });
    const { c } = make(cfg, [WAIT]);
    const red = body(c);
    const blue = c.world.agents.get('agent-2')!;
    const inner = c as unknown as { music: Music; plans: Plans };
    const blueAt = (m: number) => { blue.pos = { x: red.pos.x + m, y: red.pos.y, h: red.pos.h }; };
    /** How company and fun moved over `s` island seconds, from 50 and 50. */
    const over = async (s: number): Promise<{ company: number; fun: number }> => {
      red.needs = { company: 50, fun: 50 };
      await runFor(c, s);
      return { company: red.needs.company - 50, fun: red.needs.fun - 50 };
    };
    c.start();
    await runFor(c, 1);

    blueAt(3);                                              // within 10 m and awake: company
    const near = await over(36);                            // a hundredth of a 60-minute day: +3.6 company, -0.96 fun
    expect(near.company).toBeGreaterThan(3);
    expect(near.fun).toBeLessThan(0);

    blueAt(20);                                             // out of company's 10 m, within music's 30 m
    const drum = c.world.addItem('drum', { ...blue.pos });
    drum.heldBy = blue.id;
    blue.inventory.push(drum.id);
    inner.music.start(blue, { instrument: 'drum', itemId: drum.id, since: c.world.t, until: c.world.t + 600 }, () => {});
    const music = await over(36);
    expect(music.company).toBeLessThan(0);
    expect(music.fun).toBeGreaterThan(2);                   // +240 a day: +2.4
    inner.music.stop(blue.id, () => {});

    const place = { name: 'here', center: { x: red.pos.x, y: red.pos.y }, radius: 3 };
    inner.plans.createEvent('agent-2', 'Party', place, c.world.t, c.world);
    await runFor(c, 1);                                     // it starts at the next step
    const atEvent = await over(36);
    expect(atEvent.fun).toBeGreaterThan(2);
  });

  it('a reset gives every agent 100 and 100 again, its notices ready to come again', async () => {
    const { c } = make(config({ resetEveryHours: 0.25, agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')] }), [LOOK]);
    c.start();
    await runFor(c, 30);
    body(c).needs = { company: 10, fun: 20, lonelyTold: true, boredTold: true };
    await runFor(c, 900);
    expect(c.liveState().life).toBe(2);
    expect(body(c).needs!.fun).toBeGreaterThan(90);
    expect(body(c).needs).not.toHaveProperty('lonelyTold');
    expect(body(c).needs).not.toHaveProperty('boredTold');
  });
});
