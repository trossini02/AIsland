import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { SMARTER_OFF, defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { RunStore } from './store';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-death-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;

// The memory check off (Task 8.0f): these tests are about how a run ends; the interview after it has its own tests.
const NO_INTERVIEW: Partial<RunConfig> = { interview: { atEnd: false, custom: [] } };

/** Smarter agents off (on in every preset since Task 4.7), as these tests were written for. */
function config(patch: Partial<RunConfig> = {}, death: 'respawn' | 'out_until_reset' = 'respawn'): RunConfig {
  return { ...defaultRunConfig({ ...fullWorld(1), death, smarter: { ...SMARTER_OFF } }), agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, askMood: false, resetEveryHours: null, ...patch };
}

const reply = (...actions: { tool: string; args: Record<string, unknown> }[]) => JSON.stringify({ thought: 'ok', actions });
const LOOK = reply({ tool: 'look_around', args: {} });

function make(cfg: RunConfig, script: string[], extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const provider = new FakeProvider({ script });
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider, ...extra });
  return { c, store, provider };
}

const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const decisions = (store: RunStore) => events(store).filter((e): e is Of<'decision'> => e.type === 'decision');
const body = (c: RunController) => c.world.agents.get('agent-1')!;

/** Empty thirst and health: the next vitals step kills the agent (cause: thirst). */
function starve(c: RunController): void {
  const v = body(c).vitals!;
  v.thirst = 0;
  v.health = 0;
}

describe('death and respawn in a run', { timeout: 60_000 }, () => {
  it('a death mid-walk clears the queue, leaves the held ball on the ground and asks nothing while dead', async () => {
    const { c, store, provider } = make(config(), [reply({ tool: 'go_to', args: { target: '30,30' } }), LOOK]);
    const ball = c.world.addItem('ball', body(c).pos);
    ball.heldBy = 'agent-1';
    ball.owner = 'agent-1';
    body(c).inventory.push(ball.id);
    c.start();
    await runFor(c, 8);
    expect(c.liveState().agents[0].doing).toMatch(/walking|running/);
    starve(c);
    await runFor(c, 1);
    expect(body(c)).toMatchObject({ alive: false, anim: 'dead', inventory: [] });
    expect(c.liveState().agents[0].doing).toBe('dead');
    expect(ball.heldBy).toBeNull();
    expect(ball.owner).toBeNull();                                 // Task 3.8 (P7): a death lets go of it outside its home
    const where = { ...body(c).pos };
    const calls = provider.calls.length;
    await runFor(c, 100);
    expect(provider.calls).toHaveLength(calls);
    expect(body(c).pos).toEqual(where);
    expect(events(store).filter((e) => e.type === 'death')).toEqual([expect.objectContaining({ agentId: 'agent-1', cause: 'thirst' })]);
  });

  it('respawns after 180 s with vitals at 70 and the line in its next EVENTS', async () => {
    const { c, store } = make(config(), [LOOK]);
    c.start();
    await runFor(c, 8);
    starve(c);
    await runFor(c, 1);
    const diedAt = events(store).find((e): e is Of<'death'> => e.type === 'death')!.t;
    const before = decisions(store).length;
    await runFor(c, 170);
    expect(body(c).alive).toBe(false);
    await runFor(c, 20);
    expect(body(c).alive).toBe(true);
    expect(body(c).vitals!.hunger).toBeLessThanOrEqual(70);
    expect(body(c).vitals!.hunger).toBeGreaterThan(69);
    const back = events(store).find((e): e is Of<'respawn'> => e.type === 'respawn')!;
    expect(back.t - diedAt).toBeCloseTo(180, 0);
    await runFor(c, 40);
    const after = decisions(store).slice(before);
    expect(after.length).toBeGreaterThan(0);
    // Said plainly (Task 3.8 run: "You had died: killed by a zombie." while standing there read as a quirk).
    expect(after[0].observation).toContain('You died (thirst). You have come back to life at your home.');   // Task 3.4: its own house
    expect(decisions(store).slice(before + 1).every((d) => !d.observation.includes('come back to life'))).toBe(true);
  });

  it('discards a decision that was still being made when the agent died', async () => {
    const { c, store } = make(config(), [reply({ tool: 'go_to', args: { target: '30,30' } })]);
    c.start();
    await c.tick(0.1);
    await c.tick(0.1);                                       // round 0 is out; its answer waits for t = 5
    starve(c);
    await runFor(c, 8);
    expect(body(c).alive).toBe(false);
    const d = decisions(store);
    expect(d[0]).toMatchObject({ skipped: false });             // a death is not a model failure: the report's skipped-turn count stays 0
    expect(d[0].error).toMatch(/died/);
    expect(events(store).some((e) => e.type === 'action')).toBe(false);
    expect(c.liveState().agents[0].doing).toBe('dead');
  });

  it('with out_until_reset the agent stays dead until the reset at 900 s', async () => {
    const { c, store } = make(config({ resetEveryHours: 0.25 }, 'out_until_reset'), [LOOK]);
    c.start();
    await runFor(c, 8);
    starve(c);
    await runFor(c, 400);
    expect(body(c).alive).toBe(false);
    await runFor(c, 480);                                    // t is about 890
    expect(body(c).alive).toBe(false);
    expect(c.status).toBe('running');
    await runFor(c, 20);
    expect(body(c).alive).toBe(true);
    expect(events(store).some((e) => e.type === 'respawn')).toBe(false);
  });

  it('with everyone dead, out_until_reset and no resets, the run finishes with "Everyone is gone."', async () => {
    const { c, store } = make(config(NO_INTERVIEW, 'out_until_reset'), [LOOK]);
    c.start();
    await runFor(c, 8);
    starve(c);
    await runFor(c, 5);
    expect(c.status).toBe('finished');
    expect(c.liveState().pauseMessage).toBe('Everyone is gone.');
    expect(events(store).at(-1)).toMatchObject({ type: 'finished', message: 'Everyone is gone.' });
  });

  it('settles and logs a pending round (with its cost) before it finishes with "Everyone is gone."', async () => {
    const cfg = config(NO_INTERVIEW, 'out_until_reset');
    const store = RunStore.create(root, cfg);
    const provider = new FakeProvider({ script: [LOOK], costUsd: 0.01 });
    const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider });
    c.start();
    await c.tick(0.1);
    await c.tick(0.1);                                       // round 0 is out and unanswered by the gate
    starve(c);
    await runFor(c, 10);
    expect(c.status).toBe('finished');
    expect(decisions(store)).toHaveLength(1);
    expect(c.liveState().costUsd).toBeCloseTo(0.01, 5);
    expect(events(store).at(-1)).toMatchObject({ type: 'finished', message: 'Everyone is gone.' });
  });

  it('does not finish while a reset is still ahead', async () => {
    const { c } = make(config({ resetEveryHours: 0.25 }, 'out_until_reset'), [LOOK]);
    c.start();
    await runFor(c, 8);
    starve(c);
    await runFor(c, 5);
    expect(c.status).toBe('running');
  });

  it('a resumed run respawns on schedule and remembers the cause', async () => {
    const cfg = config();
    const first = make(cfg, [LOOK]);
    first.c.start();
    await runFor(first.c, 8);
    starve(first.c);
    await runFor(first.c, 61);
    await first.c.stop();
    const store = RunStore.open(first.store.dir);
    const snapshot = store.latestSnapshot()!;
    expect((snapshot.extra as { deaths: Record<string, { cause: string }> }).deaths['agent-1'].cause).toBe('thirst');

    const second = make(cfg, [LOOK], { store, snapshot });
    expect(body(second.c).alive).toBe(false);
    second.c.start();
    await runFor(second.c, 100);
    expect(body(second.c).alive).toBe(false);
    await runFor(second.c, 40);                              // about 200 s after the death
    expect(body(second.c).alive).toBe(true);
    await runFor(second.c, 40);
    expect(decisions(store).some((d) => d.observation.includes('You died (thirst).'))).toBe(true);
  });
});
