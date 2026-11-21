import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentConfig, type AgentId, type RunConfig } from '../shared/config';
import type { WorldObject } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import type { Cooldowns } from '../sim/cooldowns';
import type { Hearing } from '../sim/hearing';
import { executeCall, type ToolContext, type ToolDef, type ToolResult } from '../sim/tools/registry';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { RunStore } from './store';

// Task 7.3 in a run: saplings grow on the run's clock and survive a resume (Ruling GD); tend's and forage's limits and who
// last spoke are saved in Snapshot.extra, and a reset clears them (Ruling AI).

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-nature-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const LOOK = JSON.stringify({ thought: 'ok', actions: [{ tool: 'look_around', args: {} }] });
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
/** A lawn with nothing near (as in growth.test.ts). */
const OPEN = { x: -3, y: 15 };   // the village square's lawn (Task 3.2: world version 2's house 5 stands on (0, 20))

/** Red and Blue on the Full island, a 30-minute day (an island day is 1800 s of the run). */
function config(patch: Partial<RunConfig> = {}): RunConfig {
  return {
    ...defaultRunConfig({ ...fullWorld(1), events: { zombies: false, daily: NO_DAILY } }),
    agents: ([0, 1] as const).map((i) => defaultAgent(i, 'fake', 'fake')),
    spendingLimitUsd: null, askMood: false, dayLengthMinutes: 30, resetEveryHours: null, lengthHours: 8, ...patch,
  };
}

function make(cfg: RunConfig, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider({ script: [LOOK] }), ...extra });
  return { c, store };
}

const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const ctxOf = (c: RunController, id: AgentId): ToolContext => inside<{ cfg: AgentConfig; ctx: ToolContext }[]>(c, 'agents').find((a) => a.cfg.id === id)!.ctx;
/** The agent's own tools (Task 7.6: each agent's list is its own). */
const toolsOf = (c: RunController, id: AgentId): ToolDef[] => inside<{ cfg: { id: AgentId }; tools: ToolDef[] }[]>(c, 'agents').find((a) => a.cfg.id === id)!.tools;
const call = (c: RunController, id: AgentId, tool: string, args: Record<string, unknown> = {}): ToolResult =>
  executeCall(ctxOf(c, id), { tool, args }, toolsOf(c, id));
function stand(c: RunController, id: AgentId, x: number, y: number): void {
  c.world.agents.get(id)!.pos = { x, y, h: c.world.grid.standH(x, y) };
}
const saplings = (c: RunController): WorldObject[] => [...c.world.objects.values()].filter((o) => o.kind === 'sapling');

describe('Task 7.3 in a run', { timeout: 120_000 }, () => {
  it('a sapling survives a snapshot round-trip and grows into a tree on time in the resumed run', async () => {
    const cfg = config();
    const { c, store } = make(cfg);
    c.start();
    await runFor(c, 1);
    stand(c, 'agent-1', OPEN.x, OPEN.y);
    stand(c, 'agent-2', OPEN.x + 8, OPEN.y);
    const red = c.world.agents.get('agent-1')!;
    const seed = c.world.addItem('seed', { ...red.pos });
    seed.heldBy = red.id;
    seed.owner = red.id;
    red.inventory.push(seed.id);
    // The planting itself, run as the queue runs it: an activity of 10 s whose end makes the sapling.
    const planting = call(c, 'agent-1', 'plant_tree');
    expect(planting.ok).toBe(true);
    c.world.clock.t += 10;
    expect(planting.activity?.kind === 'timed' && planting.activity.finish(c.world, red)).toBe('You planted a sapling. It will be a tree in a day.');
    const [s] = saplings(c);
    stand(c, 'agent-1', OPEN.x - 8, OPEN.y);
    s.state.plantedAt = c.world.t - 1800 + 30;                     // due in 30 s, so the test need not wait a whole island day
    c.pause('user');
    const snap = RunStore.open(store.dir).latestSnapshot()!;
    expect(snap.objects.find((o) => o.id === s.id)).toMatchObject({ kind: 'sapling', state: { planter: 'agent-1' } });
    const again = make(cfg, { store: RunStore.open(store.dir), snapshot: snap });
    again.c.start();
    await runFor(again.c, 25);
    expect(saplings(again.c).map((o) => o.id)).toEqual([s.id]);
    await runFor(again.c, 10);
    expect(saplings(again.c)).toEqual([]);
    const tree = [...again.c.world.objects.values()].find((o) => o.kind === 'tree' && o.state.grown === true)!;
    expect(Math.hypot(tree.pos.x - s.pos.x, tree.pos.y - s.pos.y)).toBeLessThan(0.01);
    again.store.flush();
    const blocks = again.store.readEvents().filter((e): e is Extract<RunEvent, { type: 'block' }> => e.type === 'block');
    expect(blocks.length).toBeGreaterThan(40);                      // its voxels reach the log, the live view and replays
  });

  it('tend\'s limit and who last spoke survive a resume; a reset clears both', async () => {
    const cfg = config({ dayLengthMinutes: 1440, resetEveryHours: 0.25 });
    const { c, store } = make(cfg);
    c.start();
    await runFor(c, 1);
    stand(c, 'agent-1', OPEN.x, OPEN.y);
    stand(c, 'agent-2', OPEN.x + 1, OPEN.y);
    c.world.agents.get('agent-2')!.vitals!.health = 50;
    const tending = call(c, 'agent-1', 'tend', { agent: 'Blue' });
    expect(tending.activity?.kind === 'timed' && tending.activity.finish(c.world, c.world.agents.get('agent-1')!)).toBe("You tended Blue's wounds (+15 health).");
    expect(call(c, 'agent-2', 'say', { text: 'thanks' }).ok).toBe(true);
    c.pause('user');
    const snap = RunStore.open(store.dir).latestSnapshot()!;
    expect(snap.extra.cooldowns).toMatchObject({ tended: { 'agent-1>agent-2': expect.any(Number) } });
    expect(snap.extra.spoke).toMatchObject({ 'agent-2': expect.any(Number) });
    const again = make(cfg, { store: RunStore.open(store.dir), snapshot: snap });
    expect(call(again.c, 'agent-1', 'tend', { agent: 'Blue' }).message).toMatch(/^You tended Blue not long ago\. You can again at \d\d:\d\d\.$/);
    expect(call(again.c, 'agent-1', 'listen').message).toContain('voices (Blue)');
    again.c.start();
    await runFor(again.c, 15 * 60);                                   // past the reset at 15 minutes
    expect(inside<Cooldowns>(again.c, 'cooldowns').serialize()).toEqual({ tended: {}, finds: {} });
    expect(inside<Hearing>(again.c, 'hearing').spokenState()).toEqual({});
  });

  it('an agent up a tree is saved up there', async () => {
    const cfg = config();
    const { c, store } = make(cfg);
    c.start();
    await runFor(c, 1);
    const tree = [...c.world.objects.values()].find((o) => o.kind === 'tree' && o.state.kind === 'oak')!;
    stand(c, 'agent-1', tree.pos.x + 0.6, tree.pos.y);              // under its crown, beside the trunk: no walk first
    const climbing = call(c, 'agent-1', 'climb_tree', { target: tree.id });
    const red = c.world.agents.get('agent-1')!;
    expect(climbing.activity?.kind === 'timed' && climbing.activity.finish(c.world, red)).toBe(`You climbed ${tree.id}. You can see much farther from up here.`);
    const top = red.pos.h;
    c.pause('user');
    const snap = RunStore.open(store.dir).latestSnapshot()!;
    const again = make(cfg, { store: RunStore.open(store.dir), snapshot: snap });
    const back = again.c.world.agents.get('agent-1')!;
    expect(back.upIn).toBe(tree.id);
    expect(back.pos.h).toBeCloseTo(top, 6);
  });
});
