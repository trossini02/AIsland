import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentConfig, type AgentId, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import type { ActionQueue } from '../sim/actionQueue';
import type { Groups } from '../sim/groups';
import type { Music } from '../sim/music';
import type { NamedPlaces } from '../sim/namedPlaces';
import type { Votes } from '../sim/votes';
import { executeCall, type ToolContext, type ToolDef, type ToolResult } from '../sim/tools/registry';
import { RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { RunStore } from './store';

// Task 7.4 in a run: named places, votes, groups and music are saved in Snapshot.extra and survive a resume; a reset
// clears votes, groups and music (Ruling AI), and keeps named places only with the island (Ruling DJ).

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-community-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const LOOK = JSON.stringify({ thought: 'ok', actions: [{ tool: 'look_around', args: {} }] });
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };

/** Red and Blue on the Full island, a one-day-long day (an island hour is an hour of the run). */
function config(patch: Partial<RunConfig> = {}): RunConfig {
  return {
    ...defaultRunConfig({ ...fullWorld(1), events: { zombies: false, daily: NO_DAILY } }),
    agents: ([0, 1] as const).map((i) => defaultAgent(i, 'fake', 'fake')),
    spendingLimitUsd: null, askMood: false, dayLengthMinutes: 1440, resetEveryHours: null, lengthHours: 8, ...patch,
  };
}

function make(cfg: RunConfig, extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider({ script: [LOOK] }), ...extra });
  return { c, store };
}

type AgentRun = { cfg: AgentConfig; ctx: ToolContext; queue: ActionQueue; tools: ToolDef[] };
const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const runOf = (c: RunController, id: AgentId): AgentRun => inside<AgentRun[]>(c, 'agents').find((a) => a.cfg.id === id)!;
const call = (c: RunController, id: AgentId, tool: string, args: Record<string, unknown> = {}): ToolResult =>
  executeCall(runOf(c, id).ctx, { tool, args }, runOf(c, id).tools);
const decide = (c: RunController, id: AgentId, tool: string, args: Record<string, unknown> = {}): string[] =>
  runOf(c, id).queue.accept(runOf(c, id).ctx, [{ tool, args }], runOf(c, id).tools);
function stand(c: RunController, id: AgentId, x: number, y: number): void {
  c.world.agents.get(id)!.pos = { x, y, h: c.world.grid.standH(x, y) };
}

/** Red names a spot, calls a vote Blue casts, forms a group Blue joins, and starts playing its flute. */
function liven(c: RunController): void {
  const board = c.world.objects.get('notice_board#1')!;
  stand(c, 'agent-1', board.pos.x - 1, board.pos.y + 1);
  stand(c, 'agent-2', board.pos.x + 1, board.pos.y + 1);
  expect(call(c, 'agent-1', 'name_place', { name: 'Sunset Point' }).ok).toBe(true);
  expect(call(c, 'agent-1', 'call_vote', { question: 'Bridge?', options: 'Yes, No' }).ok).toBe(true);
  expect(call(c, 'agent-2', 'cast_vote', { vote: 'vote#1', option: 'No' }).ok).toBe(true);
  expect(call(c, 'agent-1', 'form_group', { name: 'Fishers' }).ok).toBe(true);
  expect(call(c, 'agent-2', 'join_group', { name: 'Fishers' }).ok).toBe(true);
  const red = c.world.agents.get('agent-1')!;
  const flute = c.world.addItem('flute', { ...red.pos });
  flute.heldBy = red.id;
  flute.owner = red.id;
  red.inventory.push(flute.id);
  expect(decide(c, 'agent-1', 'play_music', { seconds: 120 })).toEqual([]);
}

describe('Task 7.4 in a run', { timeout: 120_000 }, () => {
  it('named places, votes, groups and music survive a snapshot round-trip', async () => {
    const cfg = config();
    const { c, store } = make(cfg);
    c.start();
    await runFor(c, 1);
    liven(c);
    await runFor(c, 10);
    expect(c.liveState().agents.map((a) => a.music)).toEqual(['flute', null]);
    c.pause('user');
    const snap = RunStore.open(store.dir).latestSnapshot()!;
    expect(snap.extra.namedPlaces).toEqual([{ name: 'Sunset Point', aliases: [], center: expect.any(Object), radius: 5, description: 'Named by Red.' }]);
    const again = make(cfg, { store: RunStore.open(store.dir), snapshot: snap });
    const w = again.c.world;
    expect(w.places.filter((p) => p.name === 'Sunset Point')).toHaveLength(1);
    expect(w.resolveTarget('sunset point', w.agents.get('agent-2')!.pos)).toMatchObject({ kind: 'place' });
    expect(inside<Votes>(again.c, 'votes').find('vote#1')).toMatchObject({ ballots: { 'agent-2': 'No' }, closed: false });
    expect(inside<Groups>(again.c, 'groups').list()).toEqual([expect.objectContaining({ name: 'Fishers', members: ['agent-1', 'agent-2'] })]);
    expect(inside<Music>(again.c, 'music').instrumentOf('agent-1')).toBe('flute');
    expect(runOf(again.c, 'agent-1').queue.busy(runOf(again.c, 'agent-1').ctx)?.what).toBe('playing the flute');
    expect(again.c.liveState().agents.map((a) => a.music)).toEqual(['flute', null]);
    again.c.start();
    await runFor(again.c, 120);
    expect(inside<Music>(again.c, 'music').instrumentOf('agent-1')).toBeNull();
    again.store.flush();
    const events = again.store.readEvents();
    expect(events.filter((e) => e.type === 'action' && e.tool === 'play_music').map((e) => (e as Extract<RunEvent, { type: 'action' }>).message))
      .toEqual(['You played the flute for 120 s.']);
    expect(events.filter((e) => e.type === 'music').map((e) => (e as Extract<RunEvent, { type: 'music' }>).action)).toEqual(['start', 'stop']);
  });

  it('a reset clears groups, open votes and music, and keeps named places only with the island', async () => {
    for (const islandChanges of [true, false]) {
      const cfg = config({ resetEveryHours: 0.25, keepAcrossResets: { islandChanges, belongings: false } });
      const { c } = make(cfg);
      c.start();
      await runFor(c, 14 * 60);
      liven(c);                                                        // the tune lasts past the reset at 15 minutes
      await runFor(c, 70);
      expect(c.liveState().life, `kept: ${islandChanges}`).toBe(2);
      expect(inside<Groups>(c, 'groups').list()).toEqual([]);
      expect(inside<Votes>(c, 'votes').find('vote#1')).toBeUndefined();
      expect(inside<Music>(c, 'music').instrumentOf('agent-1')).toBeNull();
      expect(c.world.places.some((p) => p.name === 'Sunset Point'), `kept: ${islandChanges}`).toBe(islandChanges);
      expect(inside<NamedPlaces>(c, 'namedPlaces').list().map((p) => p.name)).toEqual(islandChanges ? ['Sunset Point'] : []);
    }
  });
});
