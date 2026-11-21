import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import type { ToolCall } from '../shared/agentTypes';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig } from '../shared/config';
import type { AgentBody, ItemKind, WorldObject } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import { IDLE_NUDGE } from '../sim/observe';
import { RunController, runFor, type Driver } from './controller';
import { computeReport } from './report';
import { RunStore } from './store';
import { computeBehaviour } from './trackers';

// Ruling FT (Task 6.5) in a run at the 10 s pace (Ruling EZ): a timed activity keeps going through the decisions that come
// while it lasts, when they hold only wait or quick actions, and the agent is told it is busy. Stage 2 Task 2.4: a busy
// agent is asked only when something happens to it, so here the owner's words reach it at its turns while it works.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-keep-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const RED: AgentId = 'agent-1';
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const KEEP_GOING = 'To keep going, use only quick actions or wait; a new lasting action stops it.';
const manualDriver = (): Driver => ({ start() {}, stop() {} });
const reply = (...actions: ToolCall[]) => JSON.stringify({ thought: 'ok', actions });
const WAIT = reply({ tool: 'wait', args: { seconds: 10 } });
const LOOK = reply({ tool: 'look_around', args: {} });

/** Red alone on a Full island (building and crafting on; no zombies or daily events), deciding every 10 s; its replies are `script`. */
function make(script: string[]) {
  const cfg: RunConfig = {
    ...defaultRunConfig({ ...fullWorld(1), events: { zombies: false, daily: NO_DAILY } }),
    agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null, askMood: false, resetEveryHours: null, lengthHours: 8, paceSeconds: 10,
  };
  const store = RunStore.create(root, cfg);
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider({ script }) });
  return { c, store, cfg };
}

const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const actionsOf = (store: RunStore, tool: string) => events(store).filter((e): e is Of<'action'> => e.type === 'action' && e.tool === tool);
const decisions = (store: RunStore) => events(store).filter((e): e is Of<'decision'> => e.type === 'decision');
const body = (c: RunController): AgentBody => c.world.agents.get(RED)!;

/** Runs the island to just past `t`, then the owner speaks to Red: news, so its next turn asks it though it is busy. */
async function speakAt(c: RunController, t: number): Promise<void> {
  await runFor(c, t - c.world.t);
  expect(c.sendMessage(RED, 'How is it going?').ok).toBe(true);
}

function hold(c: RunController, kind: ItemKind): void {
  const a = body(c);
  const it = c.world.addItem(kind, { ...a.pos });
  it.heldBy = a.id;
  it.owner = a.id;
  a.inventory.push(it.id);
}

/** Stands Red 1 m east of a forest tree with no other tree near that spot; returns the tree. */
function besideTree(c: RunController): WorldObject {
  const all = [...c.world.objects.values()];
  const tree = all.find((o) => o.kind === 'tree' && !c.world.isWater(o.pos.x + 1, o.pos.y)
    && !all.some((p) => p !== o && Math.hypot(p.pos.x - o.pos.x - 1, p.pos.y - o.pos.y) < 2))!;
  body(c).pos = { x: tree.pos.x + 1, y: tree.pos.y, h: c.world.grid.standH(tree.pos.x + 1, tree.pos.y) };
  return tree;
}

describe('a timed activity in a run at the 10 s pace (Ruling FT)', { timeout: 60_000 }, () => {
  it.each([['wait', WAIT], ['look_around', LOOK]])('a 20 s chop with an axe finishes when the agent keeps choosing %s, and it is told it is busy', async (_, next) => {
    const { c, store, cfg } = make([reply({ tool: 'chop', args: { target: 'tree' } }), next]);
    const tree = besideTree(c);
    hold(c, 'axe');
    c.start();
    await speakAt(c, 1);                                       // so it is asked at 10, though it chops
    await runFor(c, 39);                                       // the chop is applied at t = 5; a decision comes at 10 (applied at 15), then 30
    expect(c.world.objects.has(tree.id)).toBe(false);
    const chops = actionsOf(store, 'chop');
    expect(chops.map((e) => e.ok)).toEqual([true]);
    expect(chops[0].startT).toBeCloseTo(5, 5);
    expect(chops[0].t - chops[0].startT!).toBeCloseTo(20, 0);
    const at10 = decisions(store).find((d) => Math.abs(d.t - 10) < 1e-6)!;
    expect(at10.observation).toContain(`\nBusy: chopping down a tree, about 15 s left. ${KEEP_GOING}\n`);
    const at30 = decisions(store).find((d) => Math.abs(d.t - 30) < 1e-6)!;
    expect(at30.observation).not.toContain('Busy:');
    // Ruling FW: the report's timeline draws the chop over its whole 20 s, under the decision that came while it lasted.
    const working = computeReport(store.meta, cfg, events(store)).agents[0].activity.filter((s) => s.category === 'working');
    expect(working).toHaveLength(1);
    expect(working[0].t0).toBeCloseTo(5, 5);
    expect(working[0].t1 - working[0].t0).toBeCloseTo(20, 0);
  });

  it('a 60 s chop by hand that the agent waits through brings no idle nudge while it lasts; once it is done, waiting does (Ruling FW)', async () => {
    const { c, store } = make([reply({ tool: 'chop', args: { target: 'tree' } }), WAIT]);
    besideTree(c);
    c.start();
    for (const t of [1, 11, 21, 31, 41, 51]) await speakAt(c, t);   // so it is asked at 10, 20, … 60, though it chops
    await runFor(c, 85 - c.world.t);                           // the chop runs from 5 to 65; waits are applied at 15, 25, … 65
    expect(actionsOf(store, 'chop').map((e) => e.ok)).toEqual([true]);
    const ds = decisions(store);
    const during = ds.filter((d) => d.t > 5 && d.t < 65);
    expect(during.map((d) => d.observation.includes('Busy: chopping down a tree'))).toEqual([true, true, true, true, true, true]);
    for (const d of during) expect(d.observation).not.toContain(IDLE_NUDGE);   // the waits from t = 10 on are 3 in a row by t = 40
    // The wait applied at 65, as the chop ended, is a wait of its own: honoured to 75 (Task 2.4), so the next turn is 80.
    const after = ds.find((d) => d.t > 65)!;
    expect(after.t).toBe(80);
    expect(after.observation).toContain(IDLE_NUDGE);
  });

  it('the trackers count one crafted for a craft that ran through two decisions', async () => {
    const { c, store, cfg } = make([reply({ tool: 'craft', args: { recipe: 'axe' } }), WAIT]);
    hold(c, 'stick');
    hold(c, 'stick');
    hold(c, 'stone');
    c.start();
    await speakAt(c, 1);                                       // so it is asked at 10, though it crafts
    await runFor(c, 29);                                       // a 15 s craft from t = 5 to 20; the decision at 10 is applied at 15
    expect(actionsOf(store, 'craft').map((e) => e.ok)).toEqual([true]);
    expect(decisions(store).find((d) => Math.abs(d.t - 10) < 1e-6)!.observation).toContain(`\nBusy: crafting an axe, about 10 s left. ${KEEP_GOING}\n`);
    expect(computeBehaviour(events(store), cfg)[0].counts.crafted).toBe(1);
  });
});
