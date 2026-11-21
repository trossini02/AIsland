import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { END_OF_DAY_HEADING } from '../agents/endOfDay';
import type { CompletionRequest, CompletionResult, Provider } from '../agents/providers/types';
import type { ToolCall } from '../shared/agentTypes';
import { classicWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig, type WorldConfig } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { Frame, RunEvent } from '../shared/events';
import type { LiveState } from '../shared/live';
import { B } from '../shared/blocks';
import { SimClock } from '../sim/clock';
import { CELL } from '../sim/voxels';
import { sheltered } from '../sim/shelter';
import { inwardOf } from '../sim/doors';
import { cropStatus } from '../sim/tools/survival';
import { lightTorchFrom } from '../sim/tools/fire';
import type { ZombieDirector } from '../sim/zombies';
import { readCalls } from './calls';
import { DT, EVERYONE_GONE, RunController, SKIP_STEPS_MAX, type ControllerDeps, type Driver } from './controller';
import { getReplay } from './replay';
import { RunStore } from './store';
import { TurnSchedule } from './turns';

// Stage 2 Task 2.7 (R-OF5, R-OF9): when every living agent sleeps at bedtime, island time runs on to 06:00 in bounded
// bursts with nobody asked; the skipped night is island time, so vitals, plants and fires move as if it had passed.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-nightskip-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const EPS = 1e-6;
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const manualDriver = (): Driver => ({ start() {}, stop() {} });
const call = (tool: string, args: Record<string, unknown> = {}): ToolCall => ({ tool, args });
const SLEEP = (): ToolCall[] => [call('sleep')];
const LOOK = (): ToolCall[] => [call('look_around')];
const NOTE = (): ToolCall[] => [call('write_notebook', { text: 'A good day.' })];

const askedOf = (req: CompletionRequest): string => req.messages[req.messages.length - 1].content;
const isEndOfDay = (req: CompletionRequest): boolean => askedOf(req).includes(END_OF_DAY_HEADING);

/** A model that acts by `act` on an ordinary turn (per agent) and writes in its notebook on an end-of-day one. */
class Policy implements Provider {
  readonly id = 'fake' as const;
  readonly calls: CompletionRequest[] = [];
  constructor(private readonly act: (id: AgentId) => ToolCall[]) {}

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    this.calls.push(req);
    const answer = isEndOfDay(req) ? NOTE() : this.act(req.agentId as AgentId);
    const text = JSON.stringify({ thought: 't', actions: answer.map((a) => ({ tool: a.tool, args: JSON.stringify(a.args) })) });
    return { text, usage: { inputTokens: 100, cachedInputTokens: 0, outputTokens: 10, reasoningTokens: 0 }, costUsd: 0, latencyMs: 0, format: 'schema' };
  }

  async listModels() { return []; }
}

/** `n` agents on the Full island on a quiet night: no zombies or daily events, no resets, 30-minute days at the 10 s pace. */
function config(patch: Partial<RunConfig> = {}, world: Partial<WorldConfig> = {}, n = 2): RunConfig {
  return {
    ...defaultRunConfig({ ...fullWorld(1), events: { zombies: false, daily: NO_DAILY }, ...world }),
    agents: Array.from({ length: n }, (_, i) => defaultAgent(i as 0, 'fake', 'fake')), spendingLimitUsd: null, askMood: false,
    resetEveryHours: null, lengthHours: 48, dayLengthMinutes: 30, paceSeconds: 10, interview: { atEnd: false, custom: [] }, ...patch,
  };
}

/** A run at Day `day`, `hour`:00 whose wall clock never moves (only SKIP_STEPS_MAX bounds a burst), unless `deps` says. */
function make(cfg: RunConfig, provider: Provider, at: { day: number; hour: number } | null, deps: Partial<ControllerDeps> = {}) {
  const store = deps.store ?? RunStore.create(root, cfg);
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider, realNow: () => 0, ...deps });
  if (at) c.world.clock.t = c.world.clock.tAt(at.day, at.hour, 0);
  const lives: LiveState[] = [];
  c.on((e) => { if (e.type === 'live') lives.push(e.state); });
  return { c, store, lives };
}

const body = (c: RunController, id: AgentId): AgentBody => c.world.agents.get(id)!;
const eventsOf = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const ofType = <T extends RunEvent['type']>(store: RunStore, type: T): Of<T>[] => eventsOf(store).filter((e): e is Of<T> => e.type === type);
const skips = (store: RunStore): Of<'night_skip'>[] => ofType(store, 'night_skip');
const allAsleep = (c: RunController): boolean => [...c.world.agents.values()].every((a) => !a.alive || !!a.sleep);
const runner = (c: RunController) => c as unknown as {
  agents: { cfg: { id: AgentId }; body: AgentBody }[]; kill(a: unknown, cause: string): void; zombies: ZombieDirector; pending: Map<AgentId, unknown>;
};

/**
 * Ticks one at a time until `done`, letting the model's answers settle (a tick that waits for one moves no time), for at
 * most one island day. Returns how far each tick moved the clock.
 */
async function tickUntil(c: RunController, done: () => boolean): Promise<number[]> {
  const moved: number[] = [];
  const limit = c.world.t + c.world.clock.dayLengthSec;
  let stalls = 0;
  while (!done() && c.status === 'running' && c.world.t < limit) {
    const before = c.world.t;
    await c.tick(DT);
    moved.push(c.world.t - before);
    if (c.world.t > before) { stalls = 0; continue; }
    if (++stalls > 200) throw new Error(`stalled at ${c.world.clock.label()}`);
    await new Promise((r) => setImmediate(r));
  }
  if (!done() && c.status === 'running') throw new Error(`not done by ${c.world.clock.label()}`);
  return moved;
}

/** A burst moved the clock more than one step. */
const burst = (dt: number): boolean => dt > DT + EPS;

describe('the night is skipped when everyone sleeps (Task 2.7)', { timeout: 120_000 }, () => {
  it('when everyone sleeps the island runs on to 06:00', async () => {
    const p = new Policy(SLEEP);
    const { c, store, lives } = make(config(), p, { day: 1, hour: 21 });
    const dawn = c.world.clock.nextDawnT();
    c.start();
    await tickUntil(c, () => c.liveState().nightPassing);
    const from = c.world.t;                                       // after the first burst
    let ticks = 1;
    const moved = await tickUntil(c, () => c.world.t >= dawn - EPS);
    ticks += moved.length;
    expect(c.world.t).toBe(dawn);
    const [skip, ...more] = skips(store);
    expect(more).toEqual([]);
    expect(skip).toMatchObject({ t: dawn, to: dawn });
    expect(skip.from).toBeLessThan(from);
    expect(ticks).toBeLessThanOrEqual(Math.ceil((dawn - skip.from) / DT / SKIP_STEPS_MAX));
    // It began once every end-of-day answer had been used, and nobody was asked while the night passed.
    const notes = ofType(store, 'action').filter((a) => a.tool === 'write_notebook');
    expect(notes.map((a) => a.agentId).sort()).toEqual(['agent-1', 'agent-2']);
    for (const n of notes) expect(skip.from).toBeGreaterThanOrEqual(n.t);
    expect(readCalls(store.dir).filter((x) => x.t > skip.from - EPS && x.t < dawn - EPS)).toEqual([]);
    // The live screen was told the night was passing, and then, in the burst that ended it, that it no longer is (fix round
    // 1, review item 1: the last push of a stretch must not linger as passing).
    expect(lives.some((s) => s.nightPassing)).toBe(true);
    expect(lives.at(-1)!.nightPassing).toBe(false);
    expect(c.liveState().nightPassing).toBe(false);
  });

  it('the last skipped night stays in every later push, once per stretch (Task 2.8, Ruling NF)', async () => {
    const p = new Policy(SLEEP);
    const { c, store, lives } = make(config(), p, { day: 1, hour: 21 });
    const dawn = c.world.clock.nextDawnT();
    expect(c.liveState().lastNightSkip).toBeUndefined();
    c.start();
    await tickUntil(c, () => c.world.t >= dawn - EPS);
    const [skip] = skips(store);
    const last = c.liveState().lastNightSkip!;
    expect(last).toEqual({ seq: 1, from: skip.from, to: dawn, fromHour: c.world.clock.hourOfDay(skip.from) });
    expect(last.fromHour).toBeGreaterThanOrEqual(19);
    await tickUntil(c, () => c.world.t >= dawn + 60);               // the morning: later pushes still carry it
    expect(c.liveState().lastNightSkip).toEqual(last);
    expect(lives.at(-1)!.lastNightSkip).toEqual(last);
    expect(lives.filter((s) => s.nightPassing).every((s) => s.lastNightSkip === undefined)).toBe(true);
    expect(new Set(lives.flatMap((s) => (s.lastNightSkip ? [s.lastNightSkip.seq] : [])))).toEqual(new Set([1]));
  });

  it('vitals, plants and fires move as if the night had passed (R-OF9)', async () => {
    const p = new Policy(SLEEP);
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    const clock = c.world.clock;
    const day = clock.dayLengthSec;
    const dawn = clock.nextDawnT();
    // A plot planted so it is ripe at 02:00 (one island day after planting), and a torch in Red's hand that burns out at 00:30.
    const plot = [...c.world.objects.values()].find((o) => o.kind === 'garden_plot')!;
    Object.assign(plot.state, { crop: 'vegetable', plantedT: clock.tAt(2, 2, 0) - day, plantedBy: 'agent-1' });
    const red = body(c, 'agent-1');
    const stick = c.world.addItem('stick', red.pos);
    stick.heldBy = red.id;
    red.inventory.push(stick.id);
    const torch = lightTorchFrom(c.world, red, stick);
    const outAt = clock.tAt(2, 0, 30);
    torch.meta.litT = outAt - day / 24;
    c.start();
    await tickUntil(c, () => c.liveState().nightPassing);
    expect(cropStatus(plot, c.world)).toBe('growing');
    // One burst of 300 s: energy and water as 300 s of a night in bed (450/day restored, 100/day of water lost).
    const sleeper = [...c.world.agents.values()].find((a) => a.sleep?.bed)!;
    expect(sleeper).toBeDefined();
    sleeper.vitals!.energy = 10;
    const water = sleeper.vitals!.thirst;
    const t0 = c.world.t;
    await c.tick(DT);
    const dt = c.world.t - t0;
    expect(dt).toBeCloseTo(SKIP_STEPS_MAX * DT, 6);
    expect(sleeper.vitals!.energy).toBeCloseTo(Math.min(100, 10 + 450 * (dt / day)), 6);
    expect(sleeper.vitals!.thirst).toBeCloseTo(water - 100 * (dt / day), 6);
    await tickUntil(c, () => c.world.t >= dawn - EPS);
    expect(c.world.t).toBe(dawn);
    expect(cropStatus(plot, c.world)).toBe('ripe');
    // The torch went back to a stick in Red's hand at 00:30, while the night passed.
    expect(c.world.items.has(torch.id)).toBe(false);
    const gone = ofType(store, 'world_delta').find((d) => d.itemsRemoved.includes(torch.id))!;
    expect(gone.t).toBeCloseTo(outAt, 6);
    expect(red.inventory.map((id) => c.world.items.get(id)?.kind)).toContain('stick');
    expect(skips(store)).toEqual([expect.objectContaining({ to: dawn })]);
  });

  it('one agent awake: no skip, and only the awake one is asked (Review Focus 1)', async () => {
    const p = new Policy((id) => (id === 'agent-1' ? SLEEP() : LOOK()));
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    const dawn = c.world.clock.nextDawnT();
    c.start();
    const moved = await tickUntil(c, () => c.world.t >= dawn - EPS);
    expect(moved.some(burst)).toBe(false);
    expect(skips(store)).toEqual([]);
    const calls = readCalls(store.dir);
    const blue = calls.filter((x) => x.agentId === 'agent-2');
    expect(blue.length).toBeGreaterThanOrEqual(Math.floor((dawn - c.world.clock.tAt(1, 21, 0)) / 10) - 2);   // about one a pace
    const red = calls.filter((x) => x.agentId === 'agent-1');
    expect(red.map((x) => x.purpose)).toEqual(['decision', 'end_of_day']);            // its sleep, then its one end-of-day call
  });

  const quiet: [string, WorldConfig][] = [['Classic', classicWorld(1)], ['the sleep tool off', { ...fullWorld(1), toolsOff: ['sleep'] }]];
  for (const [name, world] of quiet) {
    it(`${name}: no end-of-day call and no skip (Review Focus 1)`, async () => {
      const p = new Policy(LOOK);
      const cfg = config({}, { ...world, events: { zombies: false, daily: NO_DAILY } });
      const { c, store } = make(cfg, p, { day: 1, hour: 21 });
      const dawn = c.world.clock.nextDawnT();
      c.start();
      const moved = await tickUntil(c, () => c.world.t >= dawn - EPS);
      expect(moved.some(burst)).toBe(false);
      expect(skips(store)).toEqual([]);
      expect(readCalls(store.dir).filter((x) => x.purpose === 'end_of_day')).toEqual([]);
    });
  }

  it('a zombie hit wakes a sleeper and the skip stops there; that agent is asked at its next slot', async () => {
    const p = new Policy(SLEEP);
    const { c, store, lives } = make(config({}, { events: { zombies: true, daily: NO_DAILY } }), p, { day: 1, hour: 21 });
    // Stage 3 (the lane merge): every house has a bed; with every bed but Red's gone, Blue lies down outside, as the one bed
    // of the Full island's house made it before (sleep.test.ts does the same).
    const home = [...c.world.objects.values()].find((o) => o.kind === 'home' && o.state.owner === 'agent-1')!;
    const area = home.state.area as { x0: number; x1: number; y0: number; y1: number };
    const inRed = (o: { pos: { x: number; y: number } }) => o.pos.x >= area.x0 && o.pos.x <= area.x1 && o.pos.y >= area.y0 && o.pos.y <= area.y1;
    for (const o of [...c.world.objects.values()]) if (o.kind === 'bed' && !inRed(o)) c.world.removeObject(o.id);
    c.start();
    await c.tick(DT);
    const director = runner(c).zombies;
    director.zombies.clear();                                     // tonight's batch is spent: only the zombie placed below comes
    await tickUntil(c, () => c.liveState().nightPassing);
    // One sleeper lies outside (Blue, with no bed of its own left): a zombie comes up right beside it.
    const outside = [...c.world.agents.values()].find((a) => a.sleep && !sheltered(c.world, a.pos))!;
    expect(outside).toBeDefined();
    director.zombies.set('zombie#9', {
      id: 'zombie#9', pos: { x: outside.pos.x + 0.5, y: outside.pos.y, h: outside.pos.h }, health: 100, targetId: null,
      lastHitT: -Infinity, wander: null, route: null,
    });
    const before = c.world.t;
    const pushed = lives.length;
    const frames: Frame[] = [];
    c.on((e) => { if (e.type === 'frame') frames.push(e.frame); });
    await c.tick(DT);
    expect(c.world.t).toBeCloseTo(before + DT, 6);
    expect(outside.sleep).toBeNull();
    // The frame the cut-short night ends with draws the hit (Task 5.3's effects, the lane merge).
    expect(frames.at(-1)!.fx).toEqual([expect.objectContaining({ kind: 'strike', by: 'zombie#9', target: outside.id })]);
    expect(lives.slice(pushed).at(-1)!.nightPassing).toBe(false);   // a night cut short is not shown passing on to dawn
    const hit = ofType(store, 'attack').find((a) => a.by === 'zombie' && a.target === outside.id)!;
    const [skip] = skips(store);
    expect(skip.to).toBe(hit.t);
    expect(c.liveState().nightPassing).toBe(false);
    // Its next turn is its own slot within a pace, and it hears why it woke.
    await tickUntil(c, () => ofType(store, 'decision').some((d) => d.agentId === outside.id && d.t > hit.t));
    const next = ofType(store, 'decision').find((d) => d.agentId === outside.id && d.t > hit.t)!;
    expect(next.t - hit.t).toBeLessThanOrEqual(10 + EPS);
    expect(next.observation).toContain('A zombie came close and woke you up.');
    expect(readCalls(store.dir).filter((x) => x.t > skip.from + EPS && x.t < skip.to - EPS)).toEqual([]);
  });

  // Task 5.12 (lane merge review, minor 7): the merged default. Every agent sleeps in its own house, behind its shut door,
  // and a zombie comes up at each door: nobody is hit or woken, the night passes on to dawn, and no frame draws a strike.
  it('each sleeper behind its own shut door, a zombie at every door: the night still passes to 06:00, nobody hit', async () => {
    const { c, store } = make(config({}, { events: { zombies: true, daily: NO_DAILY } }), new Policy(SLEEP), { day: 1, hour: 21 });
    const dawn = c.world.clock.nextDawnT();
    c.start();
    await c.tick(DT);
    const director = runner(c).zombies;
    director.zombies.clear();                                     // tonight's batch is spent: only the zombies placed below come
    await tickUntil(c, () => c.liveState().nightPassing);
    for (const a of c.world.agents.values()) expect(sheltered(c.world, a.pos), `${a.id} sleeps behind its shut door`).toBe(true);
    const doors = [...c.world.objects.values()].filter((o) => o.kind === 'door' && typeof o.state.slot === 'number' && o.state.slot <= 2);
    expect(doors).toHaveLength(2);
    for (const d of doors) {
      const inward = inwardOf(d)!;
      const at = { x: d.pos.x - inward.x * 1.2, y: d.pos.y - inward.y * 1.2 };   // on the doorstep, outside
      director.zombies.set(`zombie#${d.state.slot}`, {
        id: `zombie#${d.state.slot}`, pos: { ...at, h: c.world.grid.standH(at.x, at.y) }, health: 100, targetId: null,
        lastHitT: -Infinity, wander: null, route: null,
      });
    }
    const frames: Frame[] = [];
    c.on((e) => { if (e.type === 'frame') frames.push(e.frame); });
    await tickUntil(c, () => c.world.t >= dawn - EPS);
    expect(c.world.t).toBe(dawn);
    expect(skips(store)).toEqual([expect.objectContaining({ to: dawn })]);
    expect(ofType(store, 'attack')).toEqual([]);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.flatMap((f) => f.fx ?? [])).toEqual([]);
  });

  // The lane merge: while the night passes, the rooms follow the walls as on any other tick (Task 3.5's refreshRooms), so a
  // house whose wall breaks in the night is open at once, not only at dawn.
  it("a wall broken while the night passes opens its house's room at once", async () => {
    const { c } = make(config(), new Policy(SLEEP), { day: 1, hour: 21 });
    c.start();
    await tickUntil(c, () => c.liveState().nightPassing);
    const home = [...c.world.objects.values()].find((o) => o.kind === 'home' && o.state.owner === 'agent-1')!;
    const door = [...c.world.objects.values()].find((o) => o.kind === 'door' && o.state.slot === home.state.slot)!;
    expect(door.state.closed).toBe(true);
    // A hole one walk-map cell wide and a body high through the middle of the house's west and east walls (as doors.test's
    // punchHole makes one).
    const r = home.state.area as { x0: number; x1: number; y0: number; y1: number };
    const dy = c.world.grid.dims.y0;
    const mid = Math.floor(((r.y0 + r.y1) / 2 - dy) / 0.5) * 0.5 + dy;
    for (const x of [r.x0 + CELL / 2, r.x1 - CELL / 2]) {
      for (const y of [mid + CELL / 2, mid + CELL * 1.5]) {
        for (let h = door.pos.h + CELL / 2; h < door.pos.h + 2; h += CELL) c.world.setBlock(...c.world.grid.cellOf(x, y, h), B.Air);
      }
    }
    await c.tick(DT);
    expect(c.liveState().nightPassing).toBe(true);                // still the same skipped night
    expect(door.state.closed).toBe(false);
  });

  it('a respawn ends the skip', async () => {
    const p = new Policy(SLEEP);
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    c.start();
    const r = runner(c);
    r.kill(r.agents.find((a) => a.cfg.id === 'agent-2'), 'a test');
    await tickUntil(c, () => body(c, 'agent-2').alive);           // 180 s on: inside the night's first burst
    const [back] = ofType(store, 'respawn');
    const [skip, ...more] = skips(store);
    expect(more).toEqual([]);
    expect(skip.from).toBeLessThan(back.t);
    expect(skip.to).toBe(back.t);
    expect(c.liveState().nightPassing).toBe(false);
  });

  it('nobody alive: no skip', async () => {
    const p = new Policy(SLEEP);
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    c.start();
    const r = runner(c);
    for (const a of r.agents) r.kill(a, 'a test');
    const moved = await tickUntil(c, () => [...c.world.agents.values()].some((a) => a.alive));
    expect(moved.some(burst)).toBe(false);
    expect(skips(store)).toEqual([]);
  });

  it('everyone napping by day: no skip', async () => {
    const p = new Policy(SLEEP);
    const { c, store } = make(config(), p, { day: 1, hour: 12 });
    for (const a of c.world.agents.values()) a.vitals!.energy = 30;   // tired: a nap is allowed by day
    c.start();
    await tickUntil(c, () => allAsleep(c));
    expect([...c.world.agents.values()].map((a) => a.sleep?.kind)).toEqual(['nap', 'nap']);
    const moved = await tickUntil(c, () => !allAsleep(c) || c.world.t >= c.world.clock.tAt(1, 13, 0));
    expect(moved.some(burst)).toBe(false);
    expect(skips(store)).toEqual([]);
  });

  it('the run ends on time inside a skip (Review Focus 3)', async () => {
    const p = new Policy(SLEEP);
    const cfg = config();
    const end = new SimClock(1800).tAt(2, 2, 0);                  // 02:00
    const { c, store } = make(cfg, p, { day: 1, hour: 21 }, { lengthSecondsOverride: end });
    c.start();
    await tickUntil(c, () => c.status !== 'running');
    expect(c.status).toBe('finished');
    expect(c.world.t).toBe(end);
    expect(skips(store)).toEqual([expect.objectContaining({ t: end, to: end })]);
    expect(ofType(store, 'finished')).toEqual([expect.objectContaining({ t: end })]);
  });

  it('a reset falls on its time inside a skip (Review Focus 3)', async () => {
    const p = new Policy(SLEEP);
    const three = new SimClock(1800).tAt(2, 3, 0);                // 03:00
    const { c, store } = make(config({ resetEveryHours: three / 3600 }), p, { day: 1, hour: 21 });
    c.start();
    await tickUntil(c, () => ofType(store, 'world_event').some((e) => e.kind === 'reset'));
    const reset = ofType(store, 'world_event').find((e) => e.kind === 'reset')!;
    expect(reset.t).toBe(three);
    expect(skips(store)[0]).toMatchObject({ to: three });
    // The new life's turns are asked at the reset's instant, in that same tick, as an ordinary tick asks them (fix round 1).
    expect(c.world.t).toBe(three);
    expect(runner(c).pending.size).toBeGreaterThan(0);
  });

  it('the run ends on the step the last living agent dies inside a skip, not one step later (fix round 1)', async () => {
    const p = new Policy(SLEEP);
    const { c, store } = make(config({}, { death: 'out_until_reset' }), p, { day: 1, hour: 21 });
    c.start();
    const r = runner(c);
    r.kill(r.agents.find((a) => a.cfg.id === 'agent-2'), 'a test');
    await tickUntil(c, () => c.liveState().nightPassing);
    const red = body(c, 'agent-1');
    expect(red.sleep).not.toBeNull();
    [red.vitals!.thirst, red.vitals!.health] = [0, 2];             // already parched and below 30: it dies asleep within the next burst
    await tickUntil(c, () => c.status !== 'running');
    const death = ofType(store, 'death').find((d) => d.agentId === 'agent-1')!;
    expect(ofType(store, 'finished')).toEqual([expect.objectContaining({ t: death.t, message: EVERYONE_GONE })]);
    expect(c.world.t).toBe(death.t);
    expect(skips(store)).toEqual([expect.objectContaining({ to: death.t })]);
  });

  it('pausing during a skip and resuming goes on to dawn, asking nothing twice (Review Focus 2)', async () => {
    const p = new Policy(SLEEP);
    const cfg = config();
    const first = make(cfg, p, { day: 1, hour: 21 });
    const dawn = first.c.world.clock.nextDawnT();
    first.c.start();
    await tickUntil(first.c, () => first.c.liveState().nightPassing);
    const pausedAt = first.c.world.t;
    expect(pausedAt).toBeLessThan(dawn);
    first.c.pause('user');
    expect(first.c.liveState().nightPassing).toBe(false);
    const asked = ofType(first.store, 'decision').length;
    const calls = readCalls(first.store.dir).length;

    const store = RunStore.open(first.store.dir);
    const second = make(cfg, p, null, { store, snapshot: store.latestSnapshot() });
    expect(second.c.world.t).toBe(pausedAt);
    second.c.start();
    await tickUntil(second.c, () => second.c.world.t >= dawn - EPS);
    expect(second.c.world.t).toBe(dawn);
    expect(ofType(store, 'decision')).toHaveLength(asked);
    expect(readCalls(store.dir)).toHaveLength(calls);
    const spans = skips(store);
    expect(spans.map((s) => s.to)).toEqual([pausedAt, dawn]);
    expect(spans[1].from).toBe(pausedAt);
  });

  it('a tick never runs more than 3000 steps (Review Focus 5): a 1440-minute day', async () => {
    const p = new Policy(SLEEP);
    const { c } = make(config({ dayLengthMinutes: 1440 }), p, { day: 1, hour: 21 });
    c.start();
    await tickUntil(c, () => c.liveState().nightPassing);
    for (let i = 0; i < 3; i++) {
      const before = c.world.t;
      await c.tick(DT);
      expect(c.world.t - before).toBeCloseTo(300, 6);
    }
    expect(c.liveState().nightPassing).toBe(true);
  });

  it('the 40 ms budget ends a burst after one step when the wall clock is slow', async () => {
    const p = new Policy(SLEEP);
    let now = 0;
    const { c } = make(config(), p, { day: 1, hour: 21 }, { realNow: () => (now += 50) });
    c.start();
    await tickUntil(c, () => c.liveState().nightPassing);
    for (let i = 0; i < 5; i++) {
      const before = c.world.t;
      await c.tick(DT);
      expect(c.world.t - before).toBeCloseTo(DT, 6);
    }
    expect(c.liveState().nightPassing).toBe(true);
  });

  it('frames are stored every 5 s while the night passes', async () => {
    const p = new Policy(SLEEP);
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    const dawn = c.world.clock.nextDawnT();
    c.start();
    await tickUntil(c, () => c.world.t >= dawn + 5);
    const [skip] = skips(store);
    const inside = store.readFrames(skip.from + 0.05, skip.to - 0.05).map((f) => f.t);
    expect(inside.length).toBeGreaterThan(100);
    for (const t of inside) expect(Math.abs(t / 5 - Math.round(t / 5))).toBeLessThan(EPS);
    for (let i = 1; i < inside.length; i++) expect(inside[i] - inside[i - 1]).toBeCloseTo(5, 6);
    // Outside the skip they are stored every 0.5 s again.
    const after = store.readFrames(dawn + 1, dawn + 4).map((f) => f.t);
    expect(after.length).toBeGreaterThanOrEqual(5);
  });

  it('the morning keeps each agent on its own phase: its first turn after 06:00 is on its slot', async () => {
    const p = new Policy(SLEEP);
    const cfg = config();
    const { c, store } = make(cfg, p, { day: 1, hour: 21 });
    const dawn = c.world.clock.nextDawnT();
    c.start();
    await tickUntil(c, () => c.world.t >= dawn + 30);
    expect(skips(store)).toEqual([expect.objectContaining({ to: dawn })]);
    const clock = c.world.clock;
    const phases = new TurnSchedule(cfg.agents.map((a) => a.id), cfg.paceSeconds, cfg.world.seed, (t) => clock.dawnDay(t));
    for (const id of ['agent-1', 'agent-2'] as AgentId[]) {
      const first = ofType(store, 'decision').find((d) => d.agentId === id && d.t >= dawn - EPS)!;
      expect(first.t - dawn).toBeLessThanOrEqual(cfg.paceSeconds + EPS);
      const k = (first.t - phases.offsetOf(id, first.t)) / cfg.paceSeconds;
      expect(Math.abs(k - Math.round(k)), `${id} at ${first.t}`).toBeLessThan(EPS);
    }
  });

  it('a replay over the night gets its skipped span; one elsewhere gets none', async () => {
    const p = new Policy(SLEEP);
    const { c, store } = make(config(), p, { day: 1, hour: 21 });
    const dawn = c.world.clock.nextDawnT();
    c.start();
    await tickUntil(c, () => c.world.t >= dawn + 30);
    c.pause('user');
    const [skip] = skips(store);
    expect(getReplay(store, dawn - 20, dawn + 20).nightSkips).toEqual([{ from: skip.from, to: skip.to }]);
    expect(getReplay(store, dawn + 10, dawn + 30).nightSkips ?? []).toEqual([]);
  });
});
