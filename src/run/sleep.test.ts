import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import type { ToolCall } from '../shared/agentTypes';
import { PRESET_HOMES, defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import { bedTop } from '../sim/beds';
import { MIN_GAP } from '../sim/separation';
import { RunController, runFor, type Driver } from './controller';
import { RunStore } from './store';

// Stage 2 Task 2.5: agents sleep in their own bed until dawn, and are not asked anything while they sleep (R-OF5).

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-sleep-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const manualDriver = (): Driver => ({ start() {}, stop() {} });
const reply = (...actions: ToolCall[]) => JSON.stringify({ thought: 'ok', actions });
const LOOK = reply({ tool: 'look_around', args: {} });
const SLEEP = reply({ tool: 'sleep', args: {} });
/** The answer to its end-of-day call (Task 2.6), which follows each night's sleep: one notebook line. */
const NOTE = reply({ tool: 'write_notebook', args: { text: 'Day 1: I rested.' } });

/**
 * Red (and with `n` more agents, Blue, Green…) on the Full island with `homes` houses, on a quiet night (no zombies, no
 * daily events, no resets), 30-minute days at the 10 s pace; each agent answers `script` in turn. `provider` is Red's;
 * `calls` counts all.
 */
function make(script: string[], n = 1, homes = PRESET_HOMES) {
  const cfg: RunConfig = {
    ...defaultRunConfig({ ...fullWorld(1), homes, events: { zombies: false, daily: NO_DAILY } }),
    agents: Array.from({ length: n }, (_, i) => defaultAgent(i as 0, 'fake', 'fake')), spendingLimitUsd: null, askMood: false,
    resetEveryHours: null, lengthHours: 48, dayLengthMinutes: 30, paceSeconds: 10, interview: { atEnd: false, custom: [] },
  };
  const store = RunStore.create(root, cfg);
  const providers = cfg.agents.map(() => new FakeProvider({ script }));
  // A wall clock that never moves: a night skipped (Task 2.7) passes in bursts of exactly SKIP_STEPS_MAX steps, whatever the machine.
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {}, providerFor: (a) => providers[cfg.agents.findIndex((x) => x.id === a.id)],
    realNow: () => 0,
  });
  return { c, store, provider: providers[0], calls: () => providers.reduce((sum, p) => sum + p.calls.length, 0) };
}

const body = (c: RunController): AgentBody => c.world.agents.get('agent-1')!;
/** The bed in the agent's own house (world version 2, Task 3.2: every agent has one). */
const ownBed = (c: RunController, id = 'agent-1') => {
  const home = [...c.world.objects.values()].find((o) => o.kind === 'home' && o.state.owner === id)!;
  const r = home.state.area as { x0: number; x1: number; y0: number; y1: number };
  return [...c.world.objects.values()].find((o) => o.kind === 'bed' && o.pos.x >= r.x0 && o.pos.x <= r.x1 && o.pos.y >= r.y0 && o.pos.y <= r.y1)!;
};
const decisions = (store: RunStore): Of<'decision'>[] => {
  store.flush();
  return store.readEvents().filter((e): e is Of<'decision'> => e.type === 'decision');
};

describe('sleeping through the night in a run', { timeout: 60_000 }, () => {
  it('a sleeper is asked once as it lies down (its end-of-day call), then not until it wakes at 06:00', async () => {
    const { c, store, provider } = make([SLEEP, NOTE, LOOK]);
    const clock = c.world.clock;
    clock.t = clock.tAt(1, 21, 0);
    const dawn = clock.tAt(2, 6, 0);
    c.start();
    await runFor(c, 60);                                            // asked at 21:00; walks to the bed in its house and lies in it
    const bed = ownBed(c);
    expect(body(c).sleep).toMatchObject({ kind: 'night', untilT: dawn, bed: bed.id });
    expect(body(c).pos).toEqual(bedTop(c.world, bed));
    const asleepCalls = provider.calls.length;
    expect(asleepCalls).toBe(2);                                    // the sleep, then exactly one end-of-day call (Task 2.6)
    expect(decisions(store)[1].endOfDay).toBe(true);

    // A lone sleeper's night is skipped (Task 2.7): its bursts stop at 06:00 exactly, before the step that wakes it.
    await runFor(c, dawn - c.world.t - 1);                          // to 05:59 and a bit: not one call more
    expect(c.world.t).toBeLessThanOrEqual(dawn);
    expect(body(c).sleep).not.toBeNull();
    expect(provider.calls).toHaveLength(asleepCalls);

    await runFor(c, 20);                                            // 06:00: it wakes, and its next turn asks it
    expect(body(c).sleep).toBeNull();
    expect(provider.calls.length).toBeGreaterThan(asleepCalls);
    const next = decisions(store)[2];
    expect(next.t).toBeGreaterThanOrEqual(dawn);
    expect(next.observation).toContain('sleep: You woke up in the morning after sleeping');
  });

  it('three sleepers each sleep in the bed in their own house (Task 3.2: a house per agent)', async () => {
    const { c } = make([SLEEP, NOTE, LOOK], 3);
    c.world.clock.t = c.world.clock.tAt(1, 21, 0);
    c.start();
    await runFor(c, 60);
    for (const b of c.world.agents.values()) expect(b.sleep, b.name).toMatchObject({ kind: 'night', bed: ownBed(c, b.id).id });
  });

  it('at 21:00 agent 1 and agent 10, and every other one of ten, each walk to the bed in their own house (Task 3.4)', async () => {
    const { c } = make([SLEEP, NOTE, LOOK], 10, 10);
    c.world.clock.t = c.world.clock.tAt(1, 21, 0);
    c.start();
    await runFor(c, 90);
    for (const b of c.world.agents.values()) {
      const bed = ownBed(c, b.id);
      expect(b.sleep, b.id).toMatchObject({ kind: 'night', bed: bed.id });
      expect(b.pos, b.id).toEqual(bedTop(c.world, bed));
    }
  });

  it('three sleepers and one bed left on the island, Red\'s: Red in it, two on the ground apart, none asked until 06:00', async () => {
    const { c, store, calls } = make([SLEEP, NOTE, LOOK], 3);
    const bed = ownBed(c);
    // Task 3.2: each has a bed in its own house now; with the others gone, Blue and Green have none to go to.
    for (const o of [...c.world.objects.values()]) if (o.kind === 'bed' && o.id !== bed.id) c.world.removeObject(o.id);
    const clock = c.world.clock;
    clock.t = clock.tAt(1, 21, 0);
    const dawn = clock.tAt(2, 6, 0);
    c.start();
    await runFor(c, 60);
    const bodies = [...c.world.agents.values()];
    expect(bodies.every((b) => b.sleep?.kind === 'night'), JSON.stringify(bodies.map((b) => b.sleep))).toBe(true);
    expect(bodies.filter((b) => b.sleep?.bed === bed.id)).toHaveLength(1);
    const ground = bodies.filter((b) => b.sleep?.bed === null);
    expect(ground).toHaveLength(2);
    expect(Math.hypot(ground[0].pos.x - ground[1].pos.x, ground[0].pos.y - ground[1].pos.y)).toBeGreaterThanOrEqual(MIN_GAP - 1e-6);
    const asleepCalls = calls();
    expect(asleepCalls).toBe(6);                                    // a sleep and an end-of-day call each, no sleep refused or tried again
    store.flush();
    expect(store.readEvents().filter((e) => e.type === 'action' && e.tool === 'sleep')).toEqual([]);   // none ended (failed or woke)
    // Ruling MF: each end-of-day call says where it lies: the bed, or the ground and how well it rests there.
    const lay = decisions(store).filter((d) => d.endOfDay).map((d) => [...d.observation.matchAll(/\n- sleep: (.+)(?=\n)/g)].at(-1)?.[1]);
    expect(lay.filter((l) => /^You lie down in (your bed|bed#\d+) and fall asleep\.$/.test(l ?? ''))).toHaveLength(1);
    expect(lay.filter((l) => /^There is no free bed you can reach, so you lie down where you are, on .+ \(rest \d+% of a bed\)\.$/.test(l ?? ''))).toHaveLength(2);

    await runFor(c, dawn - c.world.t - 1);
    expect(bodies.every((b) => b.sleep !== null)).toBe(true);
    expect(calls()).toBe(asleepCalls);
    await runFor(c, 20);                                            // 06:00: all wake, and are asked
    expect(bodies.every((b) => !b.sleep)).toBe(true);
    expect(calls()).toBeGreaterThan(asleepCalls);
  });

  it('health falling below 30 wakes a sleeper once, so it does not die asleep (Ruling MH)', async () => {
    const { c, store, provider } = make([SLEEP, NOTE, SLEEP, LOOK]);
    const clock = c.world.clock;
    clock.t = clock.tAt(1, 22, 0);
    c.start();
    await runFor(c, 60);
    expect(body(c).sleep).not.toBeNull();
    expect(provider.calls).toHaveLength(2);                          // the sleep and its end-of-day call
    const v = body(c).vitals!;
    [v.thirst, v.health] = [0, 30.2];                                // already parched (no new notice): health drains at 150 a day
    await runFor(c, 5);
    expect(body(c).sleep).toBeNull();
    expect(v.health).toBeLessThan(30);
    // Asked, it sleeps again. Below 30 already, this sleep is not cut again: it is the night's only sleeper, so the rest of
    // its night is skipped (Task 2.7), on to 06:00, where the skip would have stopped had its health woken it.
    await runFor(c, 20);
    expect(provider.calls).toHaveLength(3);                          // the same night: no second end-of-day call
    expect(decisions(store)[2].observation).toContain('sleep: You woke up feeling very weak: your health fell below 30.');
    store.flush();
    const skips = store.readEvents(['night_skip']);
    expect(skips.at(-1)).toMatchObject({ from: expect.any(Number), to: clock.tAt(2, 6, 0) });
    expect(skips.at(-1)!.t).toBeGreaterThan(decisions(store)[2].t);
    expect(body(c).alive).toBe(true);
  });

  it('a vital running empty wakes a sleeper with the notice', async () => {
    const { c, store, provider } = make([SLEEP, NOTE, LOOK]);
    const clock = c.world.clock;
    clock.t = clock.tAt(1, 22, 0);
    c.start();
    await runFor(c, 60);
    expect(body(c).sleep).not.toBeNull();
    const asleepCalls = provider.calls.length;
    body(c).vitals!.thirst = 0.05;                                   // runs dry within a step or two
    await runFor(c, 1);
    expect(body(c).sleep).toBeNull();
    expect(body(c).anim).not.toBe('sleep');
    await runFor(c, 20);
    expect(provider.calls.length).toBeGreaterThan(asleepCalls);
    const obs = decisions(store)[2].observation;
    expect(obs).toContain('sleep: You are parched. You need water.');
    expect(obs.split('You are parched.').length - 1).toBe(1);           // said once, as the reason it woke
  });
});
