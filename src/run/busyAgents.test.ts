import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import type { ToolCall } from '../shared/agentTypes';
import { bigWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig, type WorldConfig } from '../shared/config';
import { B } from '../shared/blocks';
import type { AgentBody } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import type { XY } from '../shared/geometry';
import { SimClock } from '../sim/clock';
import type { Fire } from '../sim/law/fire';
import { NavGrid } from '../sim/nav';
import { PRIVATE_LINE } from '../sim/owner';
import { hurt } from '../sim/vitals';
import type { Plans } from '../sim/plans';
import { toolsFor } from '../sim/tools';
import { executeCall, type ToolContext } from '../sim/tools/registry';
import type { ZombieDirector } from '../sim/zombies';
import { RunController, runFor, type Driver } from './controller';
import { RunStore } from './store';
import { phaseOrder, type TurnsState } from './turns';

// Task 2.4: an agent that walks, works, waits or sleeps is not asked at its turn until something happens to it, or (a
// walk or timed job only) until DORMANT_MAX_S has gone by since it was last asked.

const HEAVY_MS = 30_000;
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-busy-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const RED: AgentId = 'agent-1';
const NO_DAILY = { storm: false, crate: false, heatwave: false, fog: false, fish_run: false, shooting_stars: false };
const manualDriver = (): Driver => ({ start() {}, stop() {} });
const reply = (...actions: ToolCall[]) => JSON.stringify({ thought: 'ok', actions });
const LOOK = reply({ tool: 'look_around', args: {} });
const wait = (seconds: number): ToolCall => ({ tool: 'wait', args: { seconds } });
const goTo = (target: string): ToolCall => ({ tool: 'go_to', args: { target } });

/** A quiet island (no zombies, no daily events, no resets) at the 10 s pace; each agent's replies are its script. */
function make(scripts: string[][], world: WorldConfig = fullWorld(1), patch: Partial<RunConfig> = {}) {
  const cfg: RunConfig = {
    ...defaultRunConfig({ ...world, events: { zombies: false, daily: NO_DAILY } }),
    agents: scripts.map((_, i) => defaultAgent(i as 0 | 1, 'fake', 'fake')), spendingLimitUsd: null, askMood: false,
    resetEveryHours: null, lengthHours: 8, paceSeconds: 10, interview: { atEnd: false, custom: [] }, ...patch,
  };
  const store = RunStore.create(root, cfg);
  const providers = new Map<string, FakeProvider>();
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {},
    providerFor: (a) => {
      const p = new FakeProvider({ script: scripts[cfg.agents.findIndex((x) => x.id === a.id)] });
      providers.set(a.id, p);
      return p;
    },
  });
  return { c, store, calls: (id: AgentId = RED) => providers.get(id)!.calls.length };
}

const events = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const decisions = (store: RunStore, id: AgentId = RED) =>
  events(store).filter((e): e is Of<'decision'> => e.type === 'decision' && e.agentId === id);
const body = (c: RunController, id: AgentId = RED): AgentBody => c.world.agents.get(id)!;
const standAt = (c: RunController, id: AgentId, at: XY) => { body(c, id).pos = { x: at.x, y: at.y, h: c.world.grid.standH(at.x, at.y) }; };
/** One of the run's own parts, for a test to act on it as the run's code does. */
const inside = <T>(c: RunController, key: string): T => (c as unknown as Record<string, T>)[key];
const tell = (c: RunController, id: AgentId, line: string) => inside<{ tell(id: AgentId, line: string): void }>(c, 'sightings').tell(id, line);
/** The snapshot's saved turns and sightings. */
const savedOf = (store: RunStore) => store.latestSnapshot()!.extra as { turns: TurnsState; sightings: Record<string, string[]> };
/** Invites the agent to an event at the pond at `at` (island seconds), as invite_to_event does: its invitation line waits in its plans. */
function invite(c: RunController, id: AgentId, at: number, by: AgentId = 'agent-2'): void {
  const plans = inside<Plans>(c, 'plans');
  const pond = c.world.places.find((p) => p.name === 'pond')!;
  const e = plans.createEvent(by, 'Picnic', { name: pond.name, center: pond.center, radius: pond.radius }, at, c.world);
  if (by !== id) plans.invite(e, id, `Blue invited you to 'Picnic' at the pond (${e.id}).`, by);
}
const RADIO = (text: string) => reply({ tool: 'radio', args: { text } });
/** Puts one walkie-talkie of a new pair in each agent's bag (Task 3.10), as if each had picked up its own. */
function pairOf(c: RunController, a: AgentId, b: AgentId): void {
  for (const id of [a, b]) {
    const it = c.world.addItem('walkie_talkie', { ...body(c, id).pos });
    Object.assign(it, { heldBy: id, owner: id, meta: { channel: 1 } });
    body(c, id).inventory.push(it.id);
  }
}
/** The agent says `text` on the radio now, through its own tools, as one of its decisions would. */
function radioOf(c: RunController, id: AgentId, text: string): { ok: boolean; message: string } {
  const a = inside<{ cfg: { id: AgentId }; ctx: ToolContext }[]>(c, 'agents').find((x) => x.cfg.id === id)!;
  return executeCall(a.ctx, { tool: 'radio', args: { text } }, toolsFor(inside<RunConfig>(c, 'cfg')));
}

/** The spot `m` metres along a walk's path. */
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

describe('agents that are busy or waiting are not asked (Task 2.4)', { timeout: HEAVY_MS }, () => {
  it('a long walk is not interrupted by questions', async () => {
    const { c, store } = make([[reply(goTo('north beach')), LOOK]]);
    const way = new NavGrid(c.world).findPath(body(c).pos, c.world.places.find((p) => p.name === 'north beach')!.center)!;
    expect(way.lengthM).toBeGreaterThan(55);                      // about 60 m: some 45 s on foot
    c.start();
    await runFor(c, 100);
    const arrived = events(store).find((e): e is Of<'action'> => e.type === 'action' && e.tool === 'go_to')!;
    expect(arrived.ok).toBe(true);
    expect(arrived.t).toBeGreaterThan(40);
    const ds = decisions(store);
    expect(ds.filter((d) => d.t < arrived.t).map((d) => d.t)).toEqual([0]);   // one call until it arrives
    expect(ds[1].t).toBeGreaterThan(arrived.t);                  // then the next slot, which has the walk's result
    expect(ds[1].t).toBeLessThanOrEqual(arrived.t + 10.1);
    expect(ds[1].observation).toContain('go_to: You arrived at the north beach.');
  });

  it('wait(60) is honoured fully', async () => {
    const { c, calls } = make([[reply(wait(60), { tool: 'look_around', args: {} })]]);
    c.start();
    await runFor(c, 60);                                         // asked at 0, applied at 5, waits until 65
    expect(calls()).toBe(1);
    await runFor(c, 20);                                         // asked at 70 (the look is done), and waits again from 75
    expect(calls()).toBe(2);
  });

  it('a wait(120) is capped as a job is: the agent is asked again 120 s after its ask (Ruling MA)', async () => {
    const { c, store, calls } = make([[reply(wait(120), { tool: 'look_around', args: {} })]]);
    c.start();
    await runFor(c, 119);                                        // asked at 0, applied at 5, waits until 125
    expect(calls()).toBe(1);
    await runFor(c, 6);
    expect(calls()).toBe(2);
    expect(decisions(store).map((d) => d.t)).toEqual([0, 120]);  // its answer applied at 125
  });

  it('five waits of 120 s in one decision: asked every 120 s all the same (Ruling MA)', async () => {
    const W = wait(120);
    const { c, store } = make([[reply(W, W, W, W, W)]]);
    c.start();
    await runFor(c, 250);
    expect(decisions(store).map((d) => d.t)).toEqual([0, 120, 240]);
  });

  it('a call that failed is news: a walk refused at once, then a wait (Ruling LZ)', async () => {
    const { c, store } = make([[reply(goTo('atlantis'), wait(60))]]);
    c.start();
    await runFor(c, 16);                                         // applied at 5: the go_to fails, the wait runs until 65
    const ds = decisions(store);
    expect(ds.map((d) => d.t)).toEqual([0, 10]);
    expect(ds[1].observation).toContain('go_to: ');
  });

  it('a call that failed is news: a walk blocked midway, then a wait (Ruling LZ)', async () => {
    const { c, store } = make([[reply(goTo('north beach'), wait(60))]]);
    c.start();
    await runFor(c, 20);
    expect(decisions(store).map((d) => d.t)).toEqual([0]);       // walking
    // A stone ring 3 m high round where it walks: its way is blocked and no new way gets out.
    const w = c.world, at = body(c).pos;
    const [ci, cj, ck] = w.grid.cellOf(at.x, at.y, at.h + 0.1);
    for (let j = cj - 3; j <= cj + 3; j++) for (let i = ci - 3; i <= ci + 3; i++) {
      if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== 3) continue;
      for (let k = ck; k < ck + 12; k++) w.setBlock(i, j, k, B.Stone);
    }
    await runFor(c, 16);
    const walk = events(store).find((e): e is Of<'action'> => e.type === 'action' && e.tool === 'go_to')!;
    expect(walk.ok).toBe(false);
    expect(walk.t).toBeLessThan(30);
    const ds = decisions(store);
    expect(ds.map((d) => d.t)).toEqual([0, 30]);                 // the next slot, though the wait after it runs on
    expect(ds[1].observation).toContain('go_to: ');
  });

  it('a reset clears the marks and the told flags', async () => {
    const { c, store } = make([[reply(wait(120))]], fullWorld(1), { resetEveryHours: 0.25 });
    c.start();
    await runFor(c, 894);                                        // asked every 120 s (Ruling MA): at 840, waits from 845 until 965
    const saved = (): TurnsState => savedOf(store).turns;
    expect(saved().marks[RED]).toBeDefined();                    // the periodic snapshot at 600 has its mark
    tell(c, RED, 'Something happened to you.');
    await runFor(c, 12);                                         // the reset at 900, then its first turn in the new life
    expect(saved().marks).toEqual({});                           // the reset's snapshot, saved before anyone is asked again
    expect(saved().told).toEqual([]);
    expect(saved().failed).toEqual([]);
    expect(decisions(store).filter((d) => d.t > 840).map((d) => [d.t, d.life])).toEqual([[900, 2]]);
  });

  it('a turn a snapshot rewinds gives back its told flag with its lines, and keeps the mark of the turn before', async () => {
    const { c, store } = make([[reply(wait(120))]]);
    c.start();
    await runFor(c, 1);                                          // asked at 0; waits from 5 until 125
    tell(c, RED, 'Something happened to you.');
    await runFor(c, 9);                                          // news: asked at 10, its answer not applied yet
    c.pause('user');
    const extra = savedOf(store);
    expect(extra.turns.next[RED]).toBe(10);                      // the turn at 10 is asked again on a resume
    expect(extra.sightings[RED]).toEqual(['Something happened to you.']);
    expect(extra.turns.told).toEqual([RED]);                     // so it is news again, as it was
    expect(extra.turns.marks[RED].t).toBe(0);                    // the mark of the turn applied at 5
  });

  it('a rewound turn woken by a plans line gives the flag back: its lines come back as sightings', async () => {
    const { c, store } = make([[reply(wait(120))]]);
    c.start();
    await runFor(c, 1);
    invite(c, RED, 600);
    await runFor(c, 9);                                          // news: asked at 10, its answer not applied yet
    c.pause('user');
    const extra = savedOf(store);
    expect(extra.turns.next[RED]).toBe(10);
    expect(extra.sightings[RED]).toEqual([expect.stringContaining('invited you')]);
    expect(extra.turns.told).toEqual([RED]);
  });

  it('a rewound turn woken by a failed call gives its failed flag back (Ruling LZ)', async () => {
    const { c, store } = make([[reply(goTo('atlantis'), wait(60))]]);
    c.start();
    await runFor(c, 10);                                         // the failure at 5 asks it at 10; its answer not applied yet
    c.pause('user');
    const extra = savedOf(store);
    expect(extra.turns.next[RED]).toBe(10);
    expect(extra.turns.failed).toEqual([RED]);
  });

  it('someone speaking near a walker gets it asked at its next slot', async () => {
    const SAY = (to: string) => reply({ tool: 'say', args: { text: `Hello, ${to}.` } });
    const [walker, speaker] = phaseOrder(fullWorld(1).seed, new SimClock(3600).dawnDay(0), [RED, 'agent-2']);   // a 60-minute day
    const walkerName = defaultAgent(walker === RED ? 0 : 1, 'fake', 'fake').name;
    const scripts: Record<string, string[]> = { [walker]: [reply(goTo('north beach')), LOOK], [speaker]: [LOOK, SAY(walkerName)] };
    const { c, store } = make([scripts[RED], scripts['agent-2']]);
    const from = body(c, walker).pos;
    standAt(c, speaker, along(new NavGrid(c.world).findPath(from, c.world.places.find((p) => p.name === 'north beach')!.center)!.points, 15));
    c.start();
    await runFor(c, 26);                                         // the walker asked at 0; the speaker at 5 (look) and 15 (say)
    const said = events(store).find((e): e is Of<'speech'> => e.type === 'speech')!;
    expect(said.heardBy).toEqual([walker]);
    const ds = decisions(store, walker);
    expect(ds.map((d) => d.t)).toEqual([0, 20]);                  // nothing at 10, while it walked with nothing new
    expect(ds[1].observation).toContain('YOU HEAR:');
    expect(ds[1].observation).toContain(`says: "Hello, ${walkerName}."`);
    expect(ds[1].observation).toContain('Busy: walking to the north beach');
  });

  it('a radio line asks a busy walker at its next slot (spec 2b, Task 3.10)', async () => {
    const [walker, speaker] = phaseOrder(fullWorld(1).seed, new SimClock(3600).dawnDay(0), [RED, 'agent-2']);
    const scripts: Record<string, string[]> = { [walker]: [reply(goTo('north beach')), LOOK], [speaker]: [LOOK, RADIO('Where are you?')] };
    const { c, store } = make([scripts[RED], scripts['agent-2']]);
    standAt(c, speaker, { x: -30, y: 30 });                      // some 45 m from the walker's way north, and more as it walks
    pairOf(c, walker, speaker);
    c.start();
    await runFor(c, 26);                                         // the walker asked at 0; the speaker at 5 (look) and 15 (radio)
    const said = events(store).find((e): e is Of<'speech'> => e.type === 'speech')!;
    expect(said).toMatchObject({ agentId: speaker, volume: 'radio', heardBy: [walker] });
    expect(said.t).toBeLessThan(20);                             // applied before the walker looks: they are linked (P11)
    expect(Math.hypot(body(c, walker).pos.x - body(c, speaker).pos.x, body(c, walker).pos.y - body(c, speaker).pos.y)).toBeGreaterThan(40);
    const ds = decisions(store, walker);
    expect(ds.map((d) => d.t)).toEqual([0, 20]);                  // nothing at 10, while it walked with nothing new
    expect(ds[1].observation).toContain('says: "Where are you?" (on the radio)');
    expect(ds[1].observation).toContain('Busy: walking to the north beach');
  });

  it('a radio line does not wake a sleeper, and is not heard later (Ruling BS, Task 3.10)', async () => {
    const SLEEP = reply({ tool: 'sleep', args: {} });
    const { c, store, calls } = make([[SLEEP, LOOK], [LOOK]], fullWorld(1), { dayLengthMinutes: 30, lengthHours: 48 });
    const clock = c.world.clock;
    clock.t = clock.tAt(1, 22, 0);
    const dawn = clock.tAt(2, 6, 0);
    standAt(c, 'agent-2', { x: -30, y: 30 });
    pairOf(c, RED, 'agent-2');
    c.start();
    await runFor(c, 60);                                          // asked at 22:00; walks to the bed in its house and lies in it
    expect(body(c).sleep).toMatchObject({ kind: 'night' });
    const asleepCalls = calls();
    expect(radioOf(c, 'agent-2', 'Red, are you awake?').message).toBe('You said on the radio: "Red, are you awake?" Nobody heard you on the radio.');
    await runFor(c, 30);
    expect(body(c).sleep).toMatchObject({ kind: 'night' });       // still asleep, and not asked
    expect(calls()).toBe(asleepCalls);
    await runFor(c, dawn - c.world.t + 20);                       // 06:00: it wakes, and its next turn asks it
    expect(body(c).sleep).toBeNull();
    const after = decisions(store).filter((d) => d.t >= dawn);
    expect(after.length).toBeGreaterThan(0);
    expect(after[0].observation).not.toContain('are you awake?');
  });

  it('an owner message reaches a waiting agent at its next slot', async () => {
    const { c, store, calls } = make([[reply(wait(120))]]);
    c.start();
    await runFor(c, 30);
    expect(calls()).toBe(1);
    expect(c.sendMessage(RED, 'Hello there.').ok).toBe(true);
    await runFor(c, 16);
    const ds = decisions(store);
    expect(ds.map((d) => d.t)).toEqual([0, 40]);
    expect(ds[1].observation).toContain(PRIVATE_LINE('Hello there.'));
  });

  it("a message read earlier today doesn't ask a waiting agent again", async () => {
    const { c, store, calls } = make([[reply(wait(120))]]);
    c.start();
    await runFor(c, 1);
    expect(c.sendMessage(RED, 'Hello there.').ok).toBe(true);
    await runFor(c, 9);                                          // the message is news: asked at 10, and it reads the line
    expect(calls()).toBe(2);
    await runFor(c, 100);                                        // waits until 130: the line, read today, is not news
    expect(calls()).toBe(2);
    expect(decisions(store).map((d) => d.t)).toEqual([0, 10]);
    expect(c.sendMessage(RED, 'A second word.').ok).toBe(true);  // a still-unread message is news, the read one is not
    await runFor(c, 20);
    expect(calls()).toBe(3);
    const last = decisions(store).at(-1)!.observation;
    expect(last).toContain(PRIVATE_LINE('A second word.'));
    expect(last).toMatch(/MESSAGES FROM THE SKY \(today\):\n- \d\d:\d\d .*Hello there\./);
  });

  it('a hurt walker is asked at its next slot', async () => {
    const { c, store } = make([[reply(goTo('north beach')), reply(wait(10))]]);
    c.start();
    await runFor(c, 22);
    expect(decisions(store).map((d) => d.t)).toEqual([0]);
    hurt(body(c), 10, 'a falling coconut');
    await runFor(c, 14);
    const ds = decisions(store);
    expect(ds.map((d) => d.t)).toEqual([0, 30]);
    expect(ds[1].observation).toContain('health 90/100');
    expect(ds[1].observation).toContain('Busy: walking to the north beach');
  });

  it('a vital crossing a warning line asks a waiting agent', async () => {
    const { c, store } = make([[reply(wait(120))]]);
    body(c).vitals!.thirst = 60.5;                               // water runs out at 100 a day: below 60 after 18 s of a 60-minute day
    c.start();
    await runFor(c, 30);
    const ds = decisions(store);
    expect(ds.map((d) => d.t)).toEqual([0, 20]);
    expect(ds[0].observation).not.toContain('(getting thirsty)');
    expect(ds[1].observation).toContain('(getting thirsty)');
  });

  // Task 4.10 (Review Focus 1): Company and Fun are never news. The same runs with the switch on and off ask at the same times.
  it("falling lonely doesn't ask a walker or wake a sleeper", { timeout: 60_000 }, async () => {
    const BLUE: AgentId = 'agent-2';
    const farOff = (c: RunController) => standAt(c, BLUE, c.world.places.find((p) => p.name === 'south beach')!.center);   // 40 m and more from Red
    const times = (store: RunStore, id: AgentId = RED) => decisions(store, id).map((d) => d.t);

    // A walk of some 45 s to the north beach, alone: company crosses 60, then 30, on the way.
    const walk = async (on: boolean) => {
      const { c, store } = make([[reply(goTo('north beach')), reply(wait(10))], [reply(wait(120))]], { ...fullWorld(1), socialNeeds: on });
      farOff(c);
      if (on) body(c).needs!.company = 60.5;                     // -120 a day: below 60 after 15 s of a 60-minute day
      c.start();
      await runFor(c, 22);
      if (on) {
        expect(body(c).needs!.company).toBeLessThan(60);
        expect(body(c).needs!.company).toBeGreaterThan(59);       // alone all the way: it only fell
        body(c).needs!.company = 30.2;                            // below 30 within 6 s
      }
      await runFor(c, 60);                                        // it arrives, and its next turn is applied
      return store;
    };
    const [on, off] = [await walk(true), await walk(false)];
    const arrived = events(on).find((e): e is Of<'action'> => e.type === 'action' && e.tool === 'go_to')!;
    expect(arrived.t).toBeGreaterThan(40);
    expect(times(on).filter((t) => t < arrived.t)).toEqual([0]);   // one call until it arrives
    expect(times(on)).toEqual(times(off));
    expect(times(on, BLUE)).toEqual(times(off, BLUE));
    const next = decisions(on)[1];
    expect(next.observation).toMatch(/company \d+\/100 \(lonely\), fun \d+\/100\./);
    expect(next.observation).toContain('- You feel lonely.');
    expect(decisions(off)[1].observation).not.toMatch(/company|fun \d|lonely/);

    // H1 (Task 4.10 review, point 4): a waiter too. Waiting 120 s alone, company falls past 30, and it is asked again only
    // when its wait is up (Ruling MA), as with the switch off.
    const waiter = async (on: boolean) => {
      const { c, store } = make([[reply(wait(120))], [reply(wait(120))]], { ...fullWorld(1), socialNeeds: on });
      farOff(c);
      if (on) body(c).needs!.company = 30.5;                     // below 30 after 15 s
      c.start();
      await runFor(c, 60);
      if (on) expect(body(c).needs!.company).toBeLessThan(30);
      await runFor(c, 70);
      return store;
    };
    const [waitedOn, waitedOff] = [await waiter(true), await waiter(false)];
    expect(times(waitedOn)).toEqual(times(waitedOff));
    expect(times(waitedOn).filter((t) => t > 0 && t < 120)).toEqual([]);

    // A night's sleep: with company and fun at 0 it sleeps on, asked only for its end-of-day call, and neither moves.
    const night = async (on: boolean) => {
      const sleep = reply({ tool: 'sleep', args: {} });
      const note = reply({ tool: 'write_notebook', args: { text: 'Day 1: I rested.' } });
      const { c, store, calls } = make([[sleep, note, LOOK], [reply(wait(120))]], { ...fullWorld(1), socialNeeds: on });
      farOff(c);
      c.world.clock.t = c.world.clock.tAt(1, 21, 0);
      c.start();
      await runFor(c, 60);
      expect(body(c).sleep?.kind).toBe('night');
      if (on) body(c).needs = { company: 0, fun: 0 };
      await runFor(c, 300);
      expect(body(c).sleep?.kind).toBe('night');
      if (on) expect(body(c).needs).toEqual({ company: 0, fun: 0 });
      return { store, calls: calls() };
    };
    const [sleptOn, sleptOff] = [await night(true), await night(false)];
    expect(sleptOn.calls).toBe(2);                                 // the sleep, then its end-of-day call
    expect(times(sleptOn.store)).toEqual(times(sleptOff.store));
    expect(times(sleptOn.store, BLUE)).toEqual(times(sleptOff.store, BLUE));
  });

  it('a starving walker is not asked every slot: a slow drain of health is no hurt (Ruling MC)', async () => {
    const { c, store } = make([[reply(goTo('north beach')), reply(wait(10))]]);
    body(c).vitals!.hunger = 0;                                  // sick: health drains 150 a day, about 0.4 a slot
    c.start();
    await runFor(c, 50);
    expect(body(c).vitals!.sick).toBe(true);
    expect(decisions(store).filter((d) => d.t < 40).map((d) => d.t)).toEqual([0]);
  });

  it('a zombie coming into sight asks a waiting agent', async () => {
    const { c, store } = make([[reply(wait(120))]]);
    c.start();
    await runFor(c, 21);
    const at = body(c).pos;
    inside<ZombieDirector>(c, 'zombies').restore({
      night: 0, zombies: [{ id: 'zombie#1', pos: { x: at.x + 10, y: at.y, h: c.world.grid.standH(at.x + 10, at.y) }, health: 100, targetId: null, lastHitT: -10 }],
    });
    await runFor(c, 14);
    const ds = decisions(store);
    expect(ds.map((d) => d.t)).toEqual([0, 30]);
    expect(ds[1].observation).toContain('zombie');
  });

  it('an event it was invited to starting asks a waiting agent', async () => {
    const { c, store } = make([[reply(wait(120))]]);
    c.start();
    await runFor(c, 1);
    invite(c, RED, 50);
    await runFor(c, 55);
    const ds = decisions(store);
    expect(ds.map((d) => d.t)).toEqual([0, 10, 50]);              // the invitation, then the start
    expect(ds[2].observation).toContain("The 'Picnic' event at the pond starts now.");
  });

  it('the reminder asks a waiting invitee at its next slot', async () => {
    const { c, store } = make([[reply(wait(120))]]);
    c.start();
    await runFor(c, 1);
    invite(c, RED, 220);                                         // at 09:28; an island hour is 150 s, so the reminder comes at 70
    await runFor(c, 84);
    const ds = decisions(store);
    expect(ds.map((d) => d.t)).toEqual([0, 10, 70]);              // the invitation, then the reminder
    const REMINDER = "The 'Picnic' event at the pond starts at 09:28.";
    expect(ds[2].observation).toContain(`EVENTS:\n- ${REMINDER}`);
    await runFor(c, 100);
    const lines = decisions(store).map((d) => d.observation.split(REMINDER).length - 1);
    expect(lines.reduce((n, x) => n + x, 0)).toBe(1);             // told once
  });

  it('an UPCOMING line alone asks nobody', async () => {
    const { c, store } = make([[reply(wait(120))]]);
    c.start();
    await runFor(c, 1);                                          // asked at 0; waits from 5 until 125
    invite(c, RED, 2000, RED);                                   // its own event at 21:20: known to it, but nothing waits for it
    await runFor(c, 125);
    const ds = decisions(store);
    expect(ds.map((d) => d.t)).toEqual([0, 120]);                 // only the 120 s cap (Ruling MA)
    expect(ds[1].observation).toContain("UPCOMING:\n- event#1 'Picnic' at the pond, today 21:20 (you made it)");
  });

  it('a burn asks a waiting agent', async () => {
    const { c, store } = make([[reply(wait(120))]]);
    c.start();
    await runFor(c, 21);
    const w = c.world, at = body(c).pos;
    const [i, j, k] = w.grid.cellOf(at.x + 0.3, at.y, at.h + 0.1);
    w.setBlock(i, j, k, B.Planks);
    expect(inside<Fire>(c, 'fire').ignite(w, w.grid.index(i, j, k), null)).toBe(true);
    await runFor(c, 14);
    const ds = decisions(store);
    expect(ds.map((d) => d.t)).toEqual([0, 30]);
    expect(ds[1].observation).toContain('You were burned');
  });

  it('a gesture aimed at it and a thing handed to it ask a waiting agent (Ruling MB)', async () => {
    for (const [kind, action] of [
      ['wave', { tool: 'gesture', args: { kind: 'wave', target: 'Red' } }],
      ['give', { tool: 'give', args: { item: 'stone', to: 'Red' } }],
    ] as [string, ToolCall][]) {
      // Red waits; Blue, beside it, looks, waves at it or hands it a stone once, then looks on.
      const scripts: Record<string, string[]> = { [RED]: [reply(wait(120))], 'agent-2': [LOOK, reply(action), LOOK] };
      const { c, store } = make([scripts[RED], scripts['agent-2']]);
      standAt(c, 'agent-2', { x: body(c).pos.x + 1, y: body(c).pos.y });
      const stone = c.world.addItem('stone', { ...body(c, 'agent-2').pos });
      stone.heldBy = 'agent-2';
      stone.owner = 'agent-2';
      body(c, 'agent-2').inventory.push(stone.id);
      c.start();
      await runFor(c, 40);
      const ds = decisions(store, RED);
      const blueSecond = decisions(store, 'agent-2')[1].t;      // Blue's turn that waved or gave, applied 5 s or less later
      expect(ds.length, kind).toBe(2);
      expect(ds[1].t, kind).toBeGreaterThan(blueSecond);
      expect(ds[1].t, kind).toBeLessThanOrEqual(blueSecond + 15);
      expect(ds[1].observation, kind).toContain(kind === 'wave' ? 'Blue waved at you.' : `Blue gave you a stone (${stone.id}).`);
    }
  });

  it('a sitter is still asked every turn', async () => {
    const { c, store } = make([[reply({ tool: 'sit', args: {} })]]);
    c.start();
    await runFor(c, 46);
    expect(body(c).anim).toBe('sit');
    expect(decisions(store).map((d) => d.t)).toEqual([0, 10, 20, 30, 40]);
  });

  it('an agent on a very long walk is asked again after 120 s', async () => {
    const { c, store } = make([[reply(goTo('pier')), reply(wait(10))]], bigWorld(1));
    const start = c.world.places.find((p) => p.name === 'north beach')!.center;
    standAt(c, RED, start);
    const way = new NavGrid(c.world).findPath(body(c).pos, c.world.places.find((p) => p.name === 'pier')!.center)!;
    expect(way.lengthM).toBeGreaterThan(200);                    // over 140 s on foot
    c.start();
    await runFor(c, 130);
    const ds = decisions(store);
    expect(ds.map((d) => d.t)).toEqual([0, 120]);                 // the job cap: the first slot 120 s after the ask
    expect(ds[1].observation).toContain('Busy: walking to the pier');
    expect(events(store).some((e) => e.type === 'action' && e.tool === 'go_to')).toBe(false);   // still walking: the wait let it go on
  });
});
