import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { bigWorld, defaultAgent, defaultRunConfig, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import type { XY } from '../shared/geometry';
import type { Homes } from '../sim/law/homes';
import { grab } from '../sim/tools/hands';
import { GRID_BIG } from '../sim/voxels';
import type { World } from '../sim/world';
import { BIG } from '../sim/worldgen/bigLayout';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { RunStore } from './store';
import { phaseOrder } from './turns';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-big-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const decisions = (store: RunStore) => events(store).filter((e): e is Of<'decision'> => e.type === 'decision');

function config(agents: number): RunConfig {
  const list = ([0, 1, 2, 3, 4] as const).slice(0, agents).map((i) => defaultAgent(i, 'fake', 'fake'));
  return { ...defaultRunConfig(bigWorld(1)), agents: list, spendingLimitUsd: null, askMood: false, paceSeconds: 30 };
}

function make(cfg: RunConfig, provider: () => FakeProvider) {
  const store = RunStore.create(root, cfg);
  const providers = new Map<string, FakeProvider>();
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {},
    providerFor: (a) => { const p = provider(); providers.set(a.id, p); return p; },
  });
  return { c, store, providers };
}

describe('a run on the Big island (headless)', { timeout: 60_000 }, () => {
  it('starts five agents in the square and runs three turns each, each at its own phase', async () => {
    const { c, store, providers } = make(config(5), () => new FakeProvider());
    expect(c.world.grid.dims).toEqual(GRID_BIG);
    expect([...c.world.agents.values()].map((a) => [a.pos.x, a.pos.y, a.pos.h])).toEqual(
      [[22, 18, 1], [26, 18, 1], [30, 18, 1], [34, 18, 1], [28, 26, 1]]);
    c.start();
    await runFor(c, 95, 50_000);
    const ds = decisions(store);
    // Stage 2 Task 2.3: each agent thinks every 30 s at its own phase, 6 s after the one before it (R-OF7).
    phaseOrder(c.world.cfg.seed, 1, [...c.world.agents.keys()]).forEach((id, k) => {
      expect(ds.filter((d) => d.agentId === id).map((d) => d.t).slice(0, 3)).toEqual([0, 30, 60].map((t) => t + 6 * k));
    });
    expect(ds.every((d) => !d.skipped && d.error === null)).toBe(true);
    const actions = events(store).filter((e): e is Of<'action'> => e.type === 'action');
    expect(actions.filter((a) => a.tool === 'go_to' && a.ok).length).toBeGreaterThan(0);
    expect(providers.get('agent-1')!.calls[0].system).toContain('a big island with a village');
    for (const a of c.world.agents.values()) expect(c.world.inBounds(a.pos.x, a.pos.y)).toBe(true);
  });

  it('lets Red and Blue, whose ways out of the market meet, both get to the east beach (Bug check 2026-11-14 F4)', async () => {
    const cfg: RunConfig = {
      ...defaultRunConfig(bigWorld(620747006)),
      agents: ([0, 1, 2, 3, 4] as const).map((i) => defaultAgent(i, 'fake', 'fake-market')),
    };
    const { c, store } = make(cfg, () => new FakeProvider());
    c.start();
    await runFor(c, 150, 50_000);
    const arrived = events(store).filter((e): e is Of<'action'> => e.type === 'action' && e.message === 'You arrived at the east beach.');
    expect(arrived.map((e) => e.agentId)).toEqual(expect.arrayContaining(['agent-1', 'agent-2']));
  });

  it('brings a dead agent back inside its own home, and says so', async () => {
    const { c, store } = make(config(1), () => new FakeProvider({ script: [LOOK] }));
    const body = c.world.agents.get('agent-1')!;
    c.start();
    await runFor(c, 8);
    body.vitals!.thirst = 0;
    body.vitals!.health = 0;
    await runFor(c, 1);
    expect(body.alive).toBe(false);
    const before = decisions(store).length;
    await runFor(c, 230);
    expect(body.alive).toBe(true);
    expect(inRect(body.pos, BIG.homes[0])).toBe(true);
    expect(decisions(store)[before].observation).toContain('You died (thirst). You have come back to life at your home.');
    expect(decisions(store)[before].observation).toContain("You're in your home.");
  });
});

const reply = (...actions: { tool: string; args: Record<string, unknown> }[]) => JSON.stringify({ thought: 'ok', actions });
const LOOK = reply({ tool: 'look_around', args: {} });
const inRect = (p: XY, r: { x0: number; x1: number; y0: number; y1: number }) => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
const inside = (slot: number): XY => ({ x: (BIG.homes[slot - 1].x0 + BIG.homes[slot - 1].x1) / 2, y: BIG.homes[slot - 1].y0 + 2 });
const outside = (slot: number): XY => ({ x: (BIG.homes[slot - 1].x0 + BIG.homes[slot - 1].x1) / 2, y: BIG.homes[slot - 1].y0 - 1 });
const plateText = (w: World, slot: number) => [...w.objects.values()]
  .find((o) => o.kind === 'nameplate' && o.pos.x > BIG.homes[slot - 1].x0 && o.pos.x < BIG.homes[slot - 1].x1)?.state.text;
const homesOf = (c: RunController) => (c as unknown as { homes: Homes }).homes;
const crimesIn = (store: RunStore) => events(store).filter((e): e is Of<'crime'> => e.type === 'crime');

/** Each agent follows its own script (by id); anyone without one looks around. */
function scripted(cfg: RunConfig, scripts: Record<string, string[]>, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {}, providerFor: (a) => new FakeProvider({ script: scripts[a.id] ?? [LOOK] }), ...extra,
  });
  return { c, store };
}

function teleport(c: RunController, id: string, p: XY): void {
  const a = c.world.agents.get(id as 'agent-1')!;
  a.pos = { x: p.x, y: p.y, h: c.world.grid.standH(p.x, p.y) };
}

describe('homes in a Big island run', { timeout: 120_000 }, () => {
  it('assigns the homes at the start, records a trespass, and keeps homes, chests, invitations and cooldowns across a resume', async () => {
    const cfg = config(3);
    const red = [reply({ tool: 'put_in', args: { item: 'shell', chest: 'chest#1' } }), LOOK];
    const blue = [reply({ tool: 'invite_home', args: { agent: 'Red' } }), LOOK];
    const first = scripted(cfg, { 'agent-1': red, 'agent-2': blue });
    const w = first.c.world;
    expect(plateText(w, 1)).toBe("Red's house");
    expect(plateText(w, 3)).toBe("Green's house");
    expect(plateText(w, 4)).toBe('A home');
    const shell = w.addItem('shell', w.agents.get('agent-1')!.pos);
    grab(w, w.agents.get('agent-1')!, shell);
    shell.owner = 'agent-1';
    first.c.start();
    await runFor(first.c, 60);                                     // Red walks home and puts the shell in its chest; Blue invites Red
    const chest = w.objects.get('chest#1')!;
    expect(chest.state.items).toMatchObject([{ id: shell.id, owner: 'agent-1' }]);
    expect(homesOf(first.c).isInvited('home#2', 'agent-1', w.t)).toBe(true);
    expect(crimesIn(first.store)).toEqual([]);                     // walking into its own home is no crime
    teleport(first.c, 'agent-1', outside(3));
    await runFor(first.c, 1);
    teleport(first.c, 'agent-1', inside(3));                         // into Green's home, uninvited
    await runFor(first.c, 1);
    expect(crimesIn(first.store)).toMatchObject([{ kind: 'trespassing', offender: 'agent-1', victim: 'agent-3', target: 'home#3' }]);
    first.c.pause('user');

    const store = RunStore.open(first.store.dir);
    const snapshot = store.latestSnapshot()!;
    expect((snapshot.extra as { homes?: unknown }).homes).toMatchObject({ invitations: [{ home: 'home#2', guest: 'agent-1' }] });
    const second = scripted(cfg, {}, { store, snapshot });
    const w2 = second.c.world;
    expect(plateText(w2, 1)).toBe("Red's house");
    expect(w2.objects.get('chest#1')!.state.items).toMatchObject([{ id: shell.id, owner: 'agent-1' }]);
    expect(w2.items.has(shell.id)).toBe(false);
    second.c.start();
    teleport(second.c, 'agent-1', outside(3));                       // out and straight back in: within the cooldown
    await runFor(second.c, 1);
    teleport(second.c, 'agent-1', inside(3));
    await runFor(second.c, 1);
    teleport(second.c, 'agent-1', outside(2));
    await runFor(second.c, 1);
    teleport(second.c, 'agent-1', inside(2));                        // Blue's home: still invited
    await runFor(second.c, 1);
    expect(crimesIn(store).map((e) => e.id)).toEqual(['crime#1']);
    expect(homesOf(second.c).isInvited('home#2', 'agent-1', w2.t)).toBe(true);
  });

  it('a reset withdraws every invitation (Ruling AI); a fresh island gets its homes assigned again', async () => {
    const cfg: RunConfig = { ...config(2), resetEveryHours: 0.25, keepAcrossResets: { islandChanges: false, belongings: false } };
    const { c, store } = scripted(cfg, { 'agent-2': [reply({ tool: 'invite_home', args: { agent: 'Red' } }), LOOK] });
    c.start();
    await runFor(c, 25);                                           // Stage 2 Task 2.3: Blue's first turn may come at 15
    expect(homesOf(c).isInvited('home#2', 'agent-1', c.world.t)).toBe(true);
    const old = c.world;
    await runFor(c, 900);
    expect(events(store).filter((e) => e.type === 'world_event' && e.kind === 'reset')).toHaveLength(1);
    expect(c.world === old).toBe(false);                           // a new island (not .not.toBe: that deep-compares two Big worlds)
    expect(homesOf(c).isInvited('home#2', 'agent-1', c.world.t)).toBe(false);
    expect(plateText(c.world, 2)).toBe("Blue's house");
    expect(c.world.objects.get('home#2')!.state.owner).toBe('agent-2');
    expect(c.world.resolveTarget("Blue's home", c.world.agents.get('agent-1')!.pos)).toMatchObject({ kind: 'place' });
  });
});
