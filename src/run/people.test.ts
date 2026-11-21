import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import type { ToolCall } from '../shared/agentTypes';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import { dist2, type XY } from '../shared/geometry';
import { NavGrid } from '../sim/nav';
import type { People, PeopleState } from '../sim/people';
import { RunController, runFor, type Driver, type ControllerDeps } from './controller';
import { RunStore } from './store';

// Task 4.3: the run sweeps who sees whom every island second, while agents walk or wait unasked; seeing someone is never
// news (it would ask every walker whenever anyone came into view); a snapshot keeps the sightings and a reset forgets them.

const HEAVY_MS = 30_000;
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-people-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const RED: AgentId = 'agent-1';
const BLUE: AgentId = 'agent-2';
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const manualDriver = (): Driver => ({ start() {}, stop() {} });
const reply = (...actions: ToolCall[]) => JSON.stringify({ thought: 'ok', actions });
const LOOK = reply({ tool: 'look_around', args: {} });
const WAIT = reply({ tool: 'wait', args: { seconds: 120 } });
const goTo = (target: string): ToolCall => ({ tool: 'go_to', args: { target } });

/** Two agents on a quiet Full island (no zombies, no daily events, no resets) at the 10 s pace; each one's replies are its script. */
function config(patch: Partial<RunConfig> = {}): RunConfig {
  return {
    ...defaultRunConfig({ ...fullWorld(1), events: { zombies: false, daily: NO_DAILY } }),
    agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')], spendingLimitUsd: null, askMood: false,
    resetEveryHours: null, lengthHours: 8, paceSeconds: 10, interview: { atEnd: false, custom: [] }, ...patch,
  };
}

function make(scripts: [string[], string[]], cfg: RunConfig = config(), deps: Partial<ControllerDeps> = {}) {
  const store = deps.store ?? RunStore.create(root, cfg);
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {},
    providerFor: (a) => new FakeProvider({ script: scripts[cfg.agents.findIndex((x) => x.id === a.id)] }), ...deps,
  });
  return { c, store };
}

const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const decisions = (store: RunStore, id: AgentId = RED) =>
  events(store).filter((e): e is Of<'decision'> => e.type === 'decision' && e.agentId === id);
const body = (c: RunController, id: AgentId): AgentBody => c.world.agents.get(id)!;
const standAt = (c: RunController, id: AgentId, at: XY) => { body(c, id).pos = { x: at.x, y: at.y, h: c.world.grid.standH(at.x, at.y) }; };
const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const savedPeople = (store: RunStore): PeopleState => (store.latestSnapshot()!.extra as { people: PeopleState }).people;

/** The spot `m` metres along a path. */
function along(points: readonly XY[], m: number): XY {
  let left = m;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    if (d >= left) return { x: a.x + ((b.x - a.x) * left) / d, y: a.y + ((b.y - a.y) * left) / d };
    left -= d;
  }
  return points[points.length - 1];
}

describe('PEOPLE in a run (Task 4.3)', { timeout: HEAVY_MS }, () => {
  it('sightings come from the step, while the agent is not asked', async () => {
    const { c, store } = make([[reply(goTo('north beach')), LOOK], [WAIT]]);
    const beach = c.world.places.find((p) => p.name === 'north beach')!;
    const way = new NavGrid(c.world).findPath(body(c, RED).pos, beach.center)!;
    // Blue waits 10 m to one side of the middle of Red's walk: out of Red's sight where it starts and where it ends.
    const [a, b] = [along(way.points, way.lengthM / 2 - 1), along(way.points, way.lengthM / 2 + 1)];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const side = { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
    const mid = along(way.points, way.lengthM / 2);
    const spot = [1, -1].map((s) => ({ x: mid.x + s * 10 * side.x, y: mid.y + s * 10 * side.y }))
      .find((p) => c.world.grid.standH(p.x, p.y) > 0.5 && Math.min(...way.points.map((q) => dist2(q, p))) > 8)!;
    expect(spot).toBeDefined();
    expect(dist2(spot, body(c, RED).pos)).toBeGreaterThan(20);
    expect(dist2(spot, beach.center)).toBeGreaterThan(20);
    standAt(c, BLUE, spot);
    c.start();
    await runFor(c, 100);
    const arrived = events(store).find((e): e is Of<'action'> => e.type === 'action' && e.tool === 'go_to' && e.agentId === RED)!;
    expect(arrived.message).toMatch(/^You arrived at the north beach\./);
    const ds = decisions(store);
    expect(ds.filter((d) => d.t < arrived.t).map((d) => d.t)).toEqual([0]);   // seeing Blue on the way is no news: not asked
    expect(ds[0].observation).toContain('PEOPLE:\n- Blue: not seen yet.');
    expect(ds[1].observation).toMatch(/\nPEOPLE:\n- Blue: last seen at [^\n]+, (just now|\d+ minutes? ago)\.(\n|$)/);
    const seen = inside<People>(c, 'people').lastSeen(RED, BLUE)!;
    expect(seen.t).toBeGreaterThan(0);
    expect(seen.t).toBeLessThan(arrived.t);
    expect(Number.isInteger(seen.t)).toBe(true);                               // swept on whole island seconds
    expect(dist2(seen, spot)).toBeLessThan(0.5);
  });

  it('a snapshot keeps the sightings, and a resumed run has them back', async () => {
    const cfg = config();
    const { c, store } = make([[WAIT], [WAIT]], cfg);
    c.start();
    await runFor(c, 3);                                          // side by side at their spawns: each sees the other
    c.pause('user');
    const saved = savedPeople(store);
    expect(saved.seen[RED]?.[BLUE]).toMatchObject({ t: 3 });
    const again = make([[WAIT], [WAIT]], cfg, { store: RunStore.open(store.dir), snapshot: RunStore.open(store.dir).latestSnapshot() });
    expect(inside<People>(again.c, 'people').serialize()).toEqual(saved);
  });

  it('a reset forgets everyone: sightings, what they did together, the notes and the jobs (R-OF1, Task 4.11)', async () => {
    const first = reply({ tool: 'say', args: { text: 'Hello Blue.' } }, { tool: 'note_about', args: { agent: 'Blue', text: 'friendly' } },
      { tool: 'set_job', args: { text: 'fisher' } });
    const { c, store } = make([[first, WAIT], [WAIT]], config({ resetEveryHours: 0.25 }));
    c.start();
    await runFor(c, 894);
    const before = savedPeople(store);                            // the snapshot at 600: they stand side by side
    expect(before.seen[RED]?.[BLUE]).toBeDefined();
    expect(before.facts[BLUE]?.[RED]).toMatchObject({ talks: 1, lastSaid: { text: 'Hello Blue.' } });
    expect(before.notes[RED]?.[BLUE]).toBe('friendly');
    expect(before.jobs[RED]).toBe('fisher');
    await runFor(c, 6.5);                                         // the reset at 900, and half a second on
    expect(savedPeople(store)).toEqual({ seen: {}, facts: {}, notes: {}, jobs: {} });   // the reset's snapshot, saved at once
    expect(inside<People>(c, 'people').lastSeen(RED, BLUE)).toBeNull();
    expect(inside<People>(c, 'people').lines(c.world, BLUE)[0]).toMatch(/^Red: /);      // no job beside Red's name now
  });
});

describe('what agents did together, in a run (Task 4.4)', { timeout: HEAVY_MS }, () => {
  it("the run's log tells the people book: Blue's next PEOPLE lines say Red talked to it, and Red's note stays Red's", async () => {
    const first = reply({ tool: 'say', args: { text: 'Hello Blue.' } }, { tool: 'note_about', args: { agent: 'Blue', text: 'friendly' } });
    const { c, store } = make([[first, WAIT], [LOOK, LOOK, WAIT]]);
    c.start();
    await runFor(c, 40);
    const said = events(store).find((e): e is Of<'speech'> => e.type === 'speech')!;
    expect(said).toMatchObject({ agentId: RED, heardBy: [BLUE] });
    const [blueNext, blueAfter] = decisions(store, BLUE).filter((d) => d.t > said.t);   // hearing it is news to Blue: it is asked
    // Its words are in that observation's YOU HEAR, so PEOPLE leaves them out (Ruling MX); the next one quotes them.
    expect(blueNext.observation).toMatch(/\nYOU HEAR:\n- Red says: "Hello Blue\."/);
    expect(blueNext.observation).toMatch(/\nPEOPLE:\n- Red: in sight now\. Heard\/talked once\.(\n|$)/);
    expect(blueAfter.observation).not.toContain('YOU HEAR:');
    expect(blueAfter.observation).toMatch(/\nPEOPLE:\n- Red: in sight now\. Heard\/talked once\. Last heard \((just now|\d+ minutes? ago)\): "Hello Blue\."(\n|$)/);
    expect(blueNext.observation + blueAfter.observation).not.toContain('friendly');
    expect(events(store).filter((e) => e.type === 'person_note')).toEqual([expect.objectContaining({ agentId: RED, about: BLUE, text: 'friendly' })]);
    expect(inside<People>(c, 'people').lines(c.world, RED)).toEqual(['Blue: in sight now. Heard/talked once. Your note: "friendly"']);
  });
});

describe('jobs in a run (Task 4.11)', { timeout: HEAVY_MS }, () => {
  it("a job set is no news: Blue, waiting, isn't asked for it, and its next PEOPLE shows it beside Red's name", async () => {
    const job = reply({ tool: 'set_job', args: { text: 'fisher' } }, { tool: 'wait', args: { seconds: 120 } });
    const { c, store } = make([[LOOK, job, WAIT], [WAIT, LOOK, WAIT]]);
    c.start();
    await runFor(c, 200);
    const set = events(store).find((e): e is Of<'job'> => e.type === 'job')!;
    expect(set).toMatchObject({ agentId: RED, text: 'fisher' });
    const [first, next] = decisions(store, BLUE);
    expect(first.t).toBeLessThan(set.t);                                    // Blue was waiting when Red said its job
    expect(next.t).toBeGreaterThanOrEqual(first.t + 120 - 1e-6);            // not asked early for it (Review Focus 1)
    expect(next.observation).toMatch(/\nPEOPLE:\n- Red \(fisher\): in sight now\.(\n|$)/);
  });
});
