import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newLifeOpening } from '../agents/lifeText';
import { FakeProvider } from '../agents/providers/fake';
import { B } from '../shared/blocks';
import { bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type RunConfig, type SlotIndex, type WorldConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import type { FeedItem } from '../shared/live';
import { dist2 } from '../shared/geometry';
import type { FlightTracker } from '../sim/flights';
import type { NavGrid } from '../sim/nav';
import type { NoticeBoard } from '../sim/noticeBoard';
import type { People } from '../sim/people';
import { LINE_KEPT_MAX, keptText } from '../sim/observe';
import type { Plans } from '../sim/plans';
import { toolsFor } from '../sim/tools';
import { executeCall, type ToolContext } from '../sim/tools/registry';
import { Homes, homeOwnerAt } from '../sim/law/homes';
import { Sightings } from '../sim/sightings';
import { withAgent } from '../sim/testing';
import { World, type WorldDelta } from '../sim/world';
import { generateWorld } from '../sim/worldgen';
import { DT, RunController, runFor, type ControllerDeps, type Driver } from './controller';
import { performReset, resetDue } from './lives';
import type { SmarterRun } from './smarter';
import { RunStore } from './store';
import { phaseOrder } from './turns';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-lives-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });

/** Red keeps its notebook, Blue starts from scratch; a reset every 15 minutes (t = 900, 1800, ...). */
function config(patch: Partial<RunConfig> = {}, world: WorldConfig = classicWorld(1)): RunConfig {
  const agents = [defaultAgent(0, 'fake', 'fake'), { ...defaultAgent(1, 'fake', 'fake'), onReset: 'from_scratch' as const }];
  return { ...defaultRunConfig(world), agents, spendingLimitUsd: null, resetEveryHours: 0.25, paceSeconds: 30, ...patch };
}

function make(cfg: RunConfig, provider: (id: string) => FakeProvider = () => new FakeProvider(), extra: Partial<ControllerDeps> = {}) {
  const store = extra.store ?? RunStore.create(root, cfg);
  const providers = new Map<string, FakeProvider>();
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {},
    providerFor: (a) => {
      const p = provider(a.id);
      providers.set(a.id, p);
      return p;
    },
    ...extra,
  });
  return { c, store, providers };
}

function events(store: RunStore): RunEvent[] {
  store.flush();
  return store.readEvents();
}
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const decisions = (store: RunStore) => events(store).filter((e): e is Of<'decision'> => e.type === 'decision');
const lifeStarts = (store: RunStore) => events(store).filter((e): e is Of<'life_started'> => e.type === 'life_started');

/** The controller's private parts these tests look at. */
interface Inside {
  agents: { cfg: { id: string }; results: string[]; ctx: ToolContext }[];
  board: NoticeBoard; plans: Plans; flights: FlightTracker; nav: NavGrid; people: People; smarter: SmarterRun;
}
const inside = (c: RunController) => c as unknown as Inside;

/** Who thinks first (R-OF7): classicWorld(1) and fullWorld(1) share seed 1, whose day 1 has Red at 0 and Blue at pace/2. */
const PHASES = phaseOrder(1, 1, ['agent-1', 'agent-2']);

const WAIT = JSON.stringify({ thought: 'rest', mood: null, actions: [{ tool: 'wait', args: { seconds: 30 } }] });
const lastCall = (p: FakeProvider) => p.calls[p.calls.length - 1];

describe('resetDue', () => {
  it('is due once a whole period of run hours has passed since the last reset', () => {
    expect(resetDue(5000, null, 0)).toBe(false);
    expect(resetDue(899.9, 0.25, 0)).toBe(false);
    expect(resetDue(900, 0.25, 0)).toBe(true);
    expect(resetDue(1799.9, 0.25, 900)).toBe(false);
    expect(resetDue(1800, 0.25, 900)).toBe(true);
  });
});

// Each test ticks through 15 or more island minutes, which takes a few seconds when the whole suite runs at once.
describe('resets and lives', { timeout: 30_000 }, () => {
  it('starts life 2 at the reset: Red keeps its notebook, Blue starts from scratch, both with a fresh conversation', async () => {
    const { c, store, providers } = make(config());
    const feed: FeedItem[] = [];
    c.on((e) => { if (e.type === 'feed') feed.push(e.item); });
    c.start();
    await runFor(c, 899);
    const red = c.notebooks.get('agent-1')!.text;
    const blue = c.notebooks.get('agent-2')!.text;
    expect(red).not.toBe('');
    expect(blue).not.toBe('');
    expect(c.liveState().life).toBe(1);

    await runFor(c, 6);                                      // t = 905: the reset came at t = 900
    expect(c.liveState().life).toBe(2);
    expect(c.liveState().resets).toBe(1);
    expect(store.meta.life).toBe(2);
    const started = lifeStarts(store);
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({ t: 900, life: 2, notebookKept: { 'agent-1': true, 'agent-2': false } });
    const all = events(store);
    const reset = all.findIndex((e) => e.type === 'world_event' && e.kind === 'reset');
    expect(all[reset]).toMatchObject({ t: 900, text: 'The island resets. A new life begins.' });
    expect(reset).toBeLessThan(all.findIndex((e) => e.type === 'life_started'));
    expect(feed).toContainEqual(expect.objectContaining({ agentId: null, kind: 'event', text: 'The island resets. A new life begins.' }));

    expect(c.notebooks.get('agent-1')!.text).toBe(red);
    expect(c.notebooks.get('agent-2')!.text).toBe('');

    // Stage 2 Task 2.3: Red thinks at 0, 30, ... and Blue at 15, 45, ...: Red's turn at 900 and Blue's at 915 are the first
    // of life 2: one message each, with only the notebook carried over.
    expect(PHASES).toEqual(['agent-1', 'agent-2']);
    await runFor(c, 16);
    for (const id of ['agent-1', 'agent-2']) expect(lastCall(providers.get(id)!).messages).toHaveLength(1);
    // Task 4.7 (R-OF1): a new life opens with the kept notebook (Red), or says it is empty (Blue).
    expect(lastCall(providers.get('agent-1')!).messages[0].content.startsWith(newLifeOpening(2, true, red))).toBe(true);
    expect(lastCall(providers.get('agent-2')!).messages[0].content.startsWith(newLifeOpening(2, false, ''))).toBe(true);
    const ds = decisions(store);
    expect(ds.filter((d) => d.t === 870 || d.t === 885).map((d) => d.life)).toEqual([1, 1]);
    expect(ds.filter((d) => d.t === 900 || d.t === 915).map((d) => d.life)).toEqual([2, 2]);

    // The snapshot was saved straight away, in the new life.
    const snap = store.latestSnapshot()!;
    expect(snap.t).toBe(900);
    expect(snap.life).toBe(2);
    expect(snap.notebooks).toEqual({ 'agent-1': red, 'agent-2': '' });
  });

  it.each([
    { islandChanges: false },
    { islandChanges: true },
  ])('keeps or rebuilds the island (islandChanges $islandChanges), and the live view is told', async ({ islandChanges }) => {
    const cfg = config({ keepAcrossResets: { islandChanges, belongings: false } });
    const { c } = make(cfg);
    const pushed: WorldDelta[] = [];
    c.on((e) => { if (e.type === 'delta') pushed.push(e.delta); });
    c.start();
    await runFor(c, 890);
    const life1 = c.world;
    const sign = life1.addObject('sign', 'sign', { x: 5, y: 5, h: life1.grid.standH(5, 5) }, 0.3, { text: 'Remember the pond', author: 'agent-1', t: life1.t });
    const [i, j] = life1.grid.cellOf(5, 3, 0);
    const k = life1.grid.topSolid(i, j) + 1;
    const cell = life1.grid.index(i, j, k);
    const before = life1.grid.get(i, j, k);
    life1.setBlock(i, j, k, B.Stone, 'agent-1');                    // a block Red built (Ruling FM: its owner goes with the island)
    const moved = [...life1.items.values()].find((it) => it.heldBy === null)!;
    moved.pos = { x: 3, y: 3, h: life1.grid.standH(3, 3) };
    pushed.length = 0;
    await runFor(c, 15);

    expect(c.liveState().life).toBe(2);
    if (islandChanges) {
      expect(c.world).toBe(life1);
      expect(c.world.objects.get(sign.id)?.state.text).toBe('Remember the pond');
      expect(c.world.edits.get(cell)).toBe(B.Stone);
      expect(c.world.cellOwner.get(cell)).toBe('agent-1');
      return;
    }
    expect(c.world).not.toBe(life1);
    expect(c.world.objects.has(sign.id)).toBe(false);
    expect(c.world.edits.size).toBe(0);
    expect(c.world.cellOwner.size).toBe(0);
    expect(c.world.grid.data[cell]).toBe(before);
    const generated = generateWorld(cfg.world).items.find((it) => it.id === moved.id)!;
    expect(c.world.items.get(moved.id)?.pos).toEqual(generated.pos);
    // The live view turns its island into the new one: the edit undone, the sign gone, the item back in place.
    const swap = pushed.find((d) => d.objectsRemoved.includes(sign.id));
    expect(swap).toBeDefined();
    expect(swap!.blocks).toContainEqual([cell, before]);
    expect(swap!.itemsAdded.find((it) => it.id === moved.id)?.pos).toEqual(generated.pos);
  });

  it("a reset to a new island tells the live view and the log of a tree without its cells (Ruling FI)", async () => {
    const cfg = config({ keepAcrossResets: { islandChanges: false, belongings: false } });
    const { c, store } = make(cfg);
    const pushed: WorldDelta[] = [];
    c.on((e) => { if (e.type === 'delta') pushed.push(e.delta); });
    c.start();
    await runFor(c, 890);
    c.world.removeObject('palm#1');                                  // chopped: the new island brings it back
    await runFor(c, 15);
    expect(c.liveState().life).toBe(2);
    const sent = pushed.flatMap((d) => d.objectsChanged).filter((o) => o.id === 'palm#1');
    expect(sent).toHaveLength(1);
    expect(sent[0].state.cells).toBeUndefined();
    expect(c.world.objects.get('palm#1')!.state.cells).toBeDefined();
    const logged = events(store).flatMap((e) => (e.type === 'world_delta' ? e.objectsChanged : [])).filter((o) => o.id === 'palm#1');
    expect(logged).toHaveLength(1);
    expect(logged[0].state.cells).toBeUndefined();
  });

  it('with belongings off and the island kept, what Red held lies where Red stood, and Red respawns empty-handed', async () => {
    const cfg = config({ askMood: false, keepAcrossResets: { islandChanges: true, belongings: false } });
    const { c } = make(cfg, () => new FakeProvider({ script: [WAIT] }));
    c.start();
    await runFor(c, 890);
    const red = c.world.agents.get('agent-1')!;
    const spawn = c.world.spawns[0];
    red.pos = { x: spawn.x + 6, y: spawn.y, h: c.world.grid.standH(spawn.x + 6, spawn.y) };
    const stood = { ...red.pos };
    const stick = c.world.addItem('stick', stood);
    stick.heldBy = 'agent-1';
    stick.owner = 'agent-1';
    red.inventory.push(stick.id);
    red.coins = 5;
    await runFor(c, 15);

    expect(c.liveState().life).toBe(2);
    expect(red.inventory).toEqual([]);
    expect(red.coins).toBe(0);
    expect(homeOwnerAt(c.world, red.pos)).toBe('agent-1');           // Ruling MV: the new life starts in its own house
    expect(stick.heldBy).toBeNull();
    expect(stick.owner).toBeNull();
    expect(dist2(stick.pos, stood)).toBeLessThan(1);
    expect(stick.pos.h).toBeCloseTo(c.world.grid.standH(stick.pos.x, stick.pos.y), 6);
  });

  it('worn shoes follow the belongings rule at a reset', async () => {
    const wearShoes = (c: RunController) => {
      const red = c.world.agents.get('agent-1')!;
      const shoes = c.world.addItem('running_shoes', { ...red.pos });
      shoes.heldBy = 'agent-1';
      shoes.owner = 'agent-1';
      red.wearing.push(shoes.id);
      return { red, shoes };
    };
    const off = make(config({ askMood: false, keepAcrossResets: { islandChanges: true, belongings: false } }), () => new FakeProvider({ script: [WAIT] }));
    off.c.start();
    await runFor(off.c, 890);
    const a = wearShoes(off.c);
    await runFor(off.c, 15);
    expect(a.red.wearing).toEqual([]);
    expect(a.shoes.heldBy).toBeNull();
    expect(a.shoes.owner).toBeNull();

    const on = make(config({ askMood: false, keepAcrossResets: { islandChanges: true, belongings: true } }), () => new FakeProvider({ script: [WAIT] }));
    on.c.start();
    await runFor(on.c, 890);
    const b = wearShoes(on.c);
    await runFor(on.c, 15);
    expect(b.red.wearing).toEqual([b.shoes.id]);
    expect(b.shoes.heldBy).toBe('agent-1');
  });

  it.each([
    { belongings: true },
    { belongings: false },
  ])('on a new island, what Red held comes along only with belongings on ($belongings)', async ({ belongings }) => {
    const cfg = config({ askMood: false, keepAcrossResets: { islandChanges: false, belongings } });
    const { c } = make(cfg, () => new FakeProvider({ script: [WAIT] }));
    const held = [...c.world.items.values()][0];                // an item the new island has too, under the same id
    c.start();
    await runFor(c, 890);
    const red = c.world.agents.get('agent-1')!;
    held.heldBy = 'agent-1';
    red.inventory.push(held.id);
    await runFor(c, 15);

    expect(c.world.agents.get('agent-1')).toBe(red);
    expect(c.world.items.get(held.id)?.heldBy).toBeNull();     // the new island's own one lies where it was made
    if (!belongings) {
      expect(red.inventory).toEqual([]);
      expect([...c.world.items.values()].some((it) => it.heldBy === 'agent-1')).toBe(false);
      return;
    }
    expect(red.inventory).toHaveLength(1);
    const carried = c.world.items.get(red.inventory[0])!;
    expect(carried.id).not.toBe(held.id);
    expect(carried).toMatchObject({ kind: held.kind, heldBy: 'agent-1' });
  });

  it('a reset that falls due while a round is held waits for that round, which is logged in the old life', async () => {
    const cfg = config({ resetEveryHours: 902 / 3600 });       // due at t = 902, while Red's turn of t = 900 waits
    const { c, store, providers } = make(cfg, () => new FakeProvider({ manual: true }));
    // Stage 2 Task 2.3: Red's turns of t = 0 ... 870 and Blue's of t = 15 ... 885 go through.
    for (const p of providers.values()) for (let n = 0; n < 30; n++) p.release();
    c.start();
    await runFor(c, 910);
    expect(c.world.t).toBeCloseTo(905, 6);                      // held at the reaction gate
    expect(c.liveState().life).toBe(1);
    expect(lifeStarts(store)).toHaveLength(0);

    for (const p of providers.values()) p.release();
    await runFor(c, 10);
    expect(c.liveState().life).toBe(2);
    expect(decisions(store).filter((d) => d.t === 900).map((d) => [d.agentId, d.life])).toEqual([['agent-1', 1]]);
    expect(lifeStarts(store)[0].t).toBeGreaterThanOrEqual(905);
    for (const p of providers.values()) p.release();
    await runFor(c, 20);                                        // Blue's turn of t = 915 and Red's of 930 are life 2's first
    expect(decisions(store).filter((d) => d.t === 915 || d.t === 930).map((d) => d.life)).toEqual([2, 2]);
    for (const id of ['agent-1', 'agent-2']) expect(lastCall(providers.get(id)!).messages).toHaveLength(1);
  });

  it.each([
    { islandChanges: true },
    { islandChanges: false },
  ])('a new life forgets to-dos, heard lines, pending events and results; notices and the calendar go with the island ($islandChanges)', async ({ islandChanges }) => {
    const cfg = config({ askMood: false, keepAcrossResets: { islandChanges, belongings: false } }, fullWorld(1));
    const { c, providers } = make(cfg, () => new FakeProvider({ script: [WAIT] }));
    c.start();
    await runFor(c, 890);
    const [red, blue] = inside(c).agents;
    for (const a of [red, blue]) a.ctx.agent.pos = { ...a.ctx.agent.pos, x: 19.5, y: 4 };
    const tools = toolsFor(cfg);
    const act = (a: Inside['agents'][number], tool: string, args: Record<string, unknown>) =>
      expect(executeCall(a.ctx, { tool, args }, tools).ok).toBe(true);
    act(red, 'add_todo', { text: 'Fish at dawn' });
    act(red, 'post_notice', { text: 'Gone fishing' });
    act(red, 'create_event', { title: 'Picnic', place: 'lake', time: '18:00' });
    act(red, 'invite', { agent: 'Blue', event: 'event#1' });
    act(blue, 'read_board', {});
    expect(inside(c).board.unreadFor('agent-2')).toBe(0);
    expect(inside(c).board.unreadFor('agent-1')).toBe(0);               // Red's own notes are no news to Red, for now
    act(red, 'say', { text: 'zebra' });
    act(red, 'gesture', { kind: 'wave', target: 'Blue' });
    blue.results.push('look_around: a leftover line');
    await runFor(c, 15);

    expect(c.liveState().life).toBe(2);
    const blueFirst = JSON.stringify(lastCall(providers.get('agent-2')!));
    for (const gone of ['zebra', 'waved', 'Picnic', 'leftover']) expect(blueFirst).not.toContain(gone);
    expect(JSON.stringify(lastCall(providers.get('agent-1')!))).not.toContain('Fish at dawn');
    const { board, plans } = inside(c);
    expect(plans.todos('agent-1')).toEqual([]);
    expect(board.list().filter((n) => !n.auto).map((n) => n.text)).toEqual(islandChanges ? ['Gone fishing'] : []);
    expect(board.unreadFor('agent-2')).toBe(board.list().length);       // what Blue read went with its old life
    expect(board.unreadFor('agent-1')).toBe(board.list().length);       // and Red's notes to its future self are news now
    expect(plans.events().map((e) => e.title)).toEqual(islandChanges ? ['Picnic'] : []);
  });

  it('on a kept island, what is in the air lands but its thrower is not told, and catch streaks start again', async () => {
    const cfg = config({ askMood: false, keepAcrossResets: { islandChanges: true, belongings: false } });
    const { c, store } = make(cfg, () => new FakeProvider({ script: [WAIT] }));
    c.start();
    await runFor(c, 899.5);
    const red = c.world.agents.get('agent-1')!;
    const { flights } = inside(c);
    flights.restore({ flights: [], streaks: [['agent-1', 3]] });
    const stone = c.world.addItem('stone', red.pos);
    flights.start(stone, red, { bearing: 90, elevation: 45, strength: 0.5 }, c.world.t);
    await runFor(c, 0.6);
    expect(c.liveState().life).toBe(2);
    expect(flights.flying).toBe(1);                              // still in the air in the new life
    expect(flights.serialize().streaks).toEqual([]);
    await runFor(c, 10);

    expect(flights.flying).toBe(0);
    expect(stone.vel).toBeNull();
    expect(c.world.items.has(stone.id)).toBe(true);
    const late = events(store).filter((e) => e.t >= 900 && (e.type === 'outcome' || e.type === 'record'));
    expect(late).toEqual([]);
  });

  it('on a kept island, an event from life 1 tells its old creator and invitee nothing, but agents nearby still hear it start (Ruling BL)', async () => {
    const cfg = config({ askMood: false, keepAcrossResets: { islandChanges: true, belongings: false } }, fullWorld(1));
    const { c, providers } = make(cfg, () => new FakeProvider({ script: [WAIT] }));
    c.start();
    await runFor(c, 890);
    const [red, blue] = inside(c).agents;
    const tools = toolsFor(cfg);
    expect(executeCall(red.ctx, { tool: 'create_event', args: { title: 'Picnic', place: 'lake', time: '18:00' } }, tools).ok).toBe(true);
    expect(executeCall(red.ctx, { tool: 'invite', args: { agent: 'Blue', event: 'event#1' } }, tools).ok).toBe(true);
    await runFor(c, 15);
    expect(c.liveState().life).toBe(2);
    const picnic = inside(c).plans.events()[0];
    expect(picnic.invitees).toEqual([]);
    expect(picnic.at).toBe(1500);

    await runFor(c, 1490 - c.world.t);
    // Ruling MV: life 2 started in Red's house, 14 m from the lake; Red waits where life 1 started, out of earshot.
    red.ctx.agent.pos = { ...c.world.spawns[0] };
    expect(dist2(red.ctx.agent.pos, picnic.center)).toBeGreaterThan(15);
    blue.ctx.agent.pos = { ...blue.ctx.agent.pos, x: picnic.center.x + 6, y: picnic.center.y };
    await runFor(c, 27);                                         // Stage 2 Task 2.3: Blue's first turn after 1500 is at 1515
    const starts = (id: string) => providers.get(id)!.calls.filter((k) => JSON.stringify(k.messages.at(-1)).includes('starts now'));
    expect(starts('agent-1')).toHaveLength(0);
    expect(starts('agent-2')).toHaveLength(1);
  });

  it('a new island drops what was in the air and gets its own walk map', async () => {
    const cfg = config({ askMood: false, keepAcrossResets: { islandChanges: false, belongings: false } });
    const { c } = make(cfg, () => new FakeProvider({ script: [WAIT] }));
    c.start();
    await runFor(c, 899.5);
    const ball = c.world.addItem('ball', { x: 0, y: 6, h: 10 });
    ball.vel = { x: 0, y: 0, h: 20 };
    inside(c).flights.start(ball, null);
    const oldNav = inside(c).nav;
    await runFor(c, 1);

    expect(c.liveState().life).toBe(2);
    expect(inside(c).flights.flying).toBe(0);
    expect(c.world.items.has(ball.id)).toBe(false);
    expect(inside(c).nav).not.toBe(oldNav);
    for (const a of inside(c).agents) {
      expect(a.ctx.world).toBe(c.world);
      expect(a.ctx.nav).toBe(inside(c).nav);
      expect(a.ctx.agent).toBe(c.world.agents.get(a.ctx.agent.id));
    }
  });

  it('after a crash, resumes from the snapshot the reset saved, in the new life, with the right notebooks and no second reset', async () => {
    const cfg = config();
    const first = make(cfg);
    first.c.start();
    await runFor(first.c, 902);                                  // reset at t = 900; Red's turn of t = 900 is not applied yet
    const red = first.c.notebooks.get('agent-1')!.text;
    expect(red).not.toBe('');

    // A crash: nothing more is saved. The next launch reads the store as it is on disk.
    const store = RunStore.open(first.store.dir);
    expect(store.meta.status).toBe('running');
    const snapshot = store.latestSnapshot()!;
    expect(snapshot.t).toBe(900);
    expect(snapshot.life).toBe(2);
    const second = make(cfg, () => new FakeProvider(), { store, snapshot });
    expect(second.c.liveState().life).toBe(2);
    expect(second.c.notebooks.get('agent-1')!.text).toBe(red);
    expect(second.c.notebooks.get('agent-2')!.text).toBe('');
    second.c.start();
    await runFor(second.c, 25);                                  // Stage 2 Task 2.3: Red's turn of t = 900 and Blue's of 915
    expect(decisions(store).filter((d) => d.t === 900 || d.t === 915).map((d) => d.life)).toEqual([2, 2]);
    for (const id of ['agent-1', 'agent-2']) expect(second.providers.get(id)!.calls[0].messages).toHaveLength(1);
    // Task 4.7: the snapshot the reset saved keeps the new life's opening, so the resumed first turn still opens with it.
    expect(second.providers.get('agent-1')!.calls[0].messages[0].content.startsWith(newLifeOpening(2, true, red))).toBe(true);
    expect(second.c.liveState().life).toBe(2);
    expect(lifeStarts(store)).toHaveLength(1);
  });

  it('does not reset at the moment the run ends', async () => {
    // The memory check off (Task 8.0f): this is about how the run ends; the interview after it has its own tests.
    const { c, store } = make(config({ interview: { atEnd: false, custom: [] } }), () => new FakeProvider(), { lengthSecondsOverride: 900 });
    c.start();
    await runFor(c, 1000);
    expect(c.liveState().status).toBe('finished');
    expect(c.liveState().life).toBe(1);
    expect(lifeStarts(store)).toHaveLength(0);
  });
});

// Task 4.7 (R-OF1): the agents know about resets and lives; at a reset every memory goes, and the notebook (kept or empty)
// opens the new life, once.
describe('lives the agents know about (Task 4.7, R-OF1)', { timeout: 30_000 }, () => {
  const SMART = { on: true, dayPlans: true, thinkBack: false, remember: true };
  const OPENS = 'A NEW LIFE BEGINS:';
  const prompts = (store: RunStore) => events(store).filter((e): e is Of<'prompt'> => e.type === 'prompt');
  /** The calls whose newest message opens a new life. */
  const openings = (p: FakeProvider) => p.calls.filter((x) => x.messages[x.messages.length - 1].content.startsWith(OPENS));
  const decisionAt = (store: RunStore, id: string, t: number) => decisions(store).find((d) => d.agentId === id && d.t === t)!;

  it('a reset wipes every memory, keep_notebook agents too', async () => {
    const { c, store, providers } = make(config({}, { ...classicWorld(1), smarter: SMART }));
    c.start();
    await runFor(c, 850);
    // Life 1 leaves traces for Red (keep_notebook): a history, memories, a note about Blue and a plan that is on now.
    const plan = { from: '00:00', to: '23:00', place: 'beach', group: 'look' as const, start: 0, end: 1e9, center: { x: 0, y: 0 }, within: 5 };
    inside(c).smarter.dayPlans!.set('agent-1', [plan]);
    inside(c).people.setNote('agent-1', 'agent-2', 'owes me a fish');
    await runFor(c, 49);                                            // t = 899
    const life1 = decisions(store).filter((d) => d.agentId === 'agent-1' && d.t > 850).at(-1)!;
    for (const trace of ['\nYOU REMEMBER:\n', '(your plan)', 'Your note: "owes me a fish"']) expect(life1.observation).toContain(trace);
    expect(lastCall(providers.get('agent-1')!).messages.length).toBeGreaterThan(1);
    expect(inside(c).people.lastSeen('agent-1', 'agent-2')).not.toBeNull();   // Red has seen Blue somewhere in life 1

    while (c.liveState().life === 1) await c.tick(DT);              // the reset at 900; Red's first turn of life 2 is asked
    // Blue out of Red's sight for a moment: only a spot remembered from life 1 could still place it (lines() writes nothing).
    const blue = c.world.agents.get('agent-2')!;
    const spawn = blue.pos;
    blue.pos = { ...spawn, x: spawn.x + 40 };
    expect(inside(c).people.lines(c.world, 'agent-1')).toEqual(['Blue: not seen yet.']);
    blue.pos = spawn;
    await runFor(c, 16);                                            // Red's first turn of life 2 is applied
    const saved = store.latestSnapshot()!;
    expect(saved.t).toBe(900);
    const memories = (saved.extra.smarter as { memories: Record<string, { records: unknown[] }> }).memories;
    expect(memories['agent-1'].records).toEqual([]);                // Ruling IM reversed: kept notebook, memories gone
    expect(memories['agent-2'].records).toEqual([]);
    expect(saved.minds['agent-1'].history).toEqual([]);
    const first = decisionAt(store, 'agent-1', 900).observation;
    expect(first).not.toContain('YOU REMEMBER:');
    expect(first).not.toContain('(your plan)');
    // Each wakes in its own house (Ruling MV, Stage 3: the lane merge), out of the other's sight: the whole line is that
    // Blue is not seen yet, so nothing of life 1 is left (no place seen, nothing done together, no note).
    expect(first).toMatch(/^- Blue: not seen yet\.$/m);
    expect(openings(providers.get('agent-1')!)[0].messages).toHaveLength(1);
  });

  it('the first observation of life 2 opens with the notebook in full, once', async () => {
    const { c, store, providers } = make(config());
    c.start();
    await runFor(c, 899);
    const red = c.notebooks.get('agent-1')!.shown();
    expect(red).not.toBe('');
    await runFor(c, 36);                                            // Red's turns of 900 and 930
    const p = providers.get('agent-1')!;
    const opened = openings(p);
    expect(opened).toHaveLength(1);
    expect(opened[0].messages).toEqual([{ role: 'user', content: newLifeOpening(2, true, red) + decisionAt(store, 'agent-1', 900).observation }]);
    const second = lastCall(p).messages;
    expect(second).toHaveLength(3);
    expect(second[2].content).toBe(decisionAt(store, 'agent-1', 930).observation);   // no opening
    expect(second[0].content.startsWith(keptText(newLifeOpening(2, true, red)))).toBe(true);   // its history keeps it, in its short form
    expect(second[0].content.length).toBeLessThan(opened[0].messages[0].content.length);
  });

  it('a notebook line of 1,000 characters opens life 2 whole, and the history keeps it cut to 300 (Ruling LI P2)', async () => {
    const { c, store, providers } = make(config(), () => new FakeProvider({ script: [WAIT] }));
    c.start();
    await runFor(c, 850);
    const long = `Fish at the pier at dawn. ${'The reeds by the pond hide frogs. '.repeat(30)}`.trim();
    expect(long.length).toBeGreaterThan(1000);
    c.notebooks.get('agent-1')!.replace(`Short line.\n${long}`);
    await runFor(c, 120);                                           // Red's first two turns of life 2 (it waits 30 s each)
    const p = providers.get('agent-1')!;
    const [opened] = openings(p);
    expect(opened.messages).toEqual([{ role: 'user', content: newLifeOpening(2, true, `Short line.\n${long}`) + decisionAt(store, 'agent-1', 900).observation }]);
    const kept = p.calls[p.calls.indexOf(opened) + 1].messages[0].content;
    expect(kept).not.toContain(long);
    const lines = kept.split('\n');
    expect(lines).toContain('Short line.');
    const cut = lines.find((l) => l.startsWith('Fish at the pier'))!;
    expect(cut).toHaveLength(LINE_KEPT_MAX);
    expect(cut).toBe(`${long.slice(0, LINE_KEPT_MAX - 1)}…`);
  });

  it('a from_scratch agent is told its notebook is empty', async () => {
    const { c, providers } = make(config());
    c.start();
    await runFor(c, 899);
    const lived = c.notebooks.get('agent-2')!.text;
    expect(lived).not.toBe('');
    await runFor(c, 20);                                            // Blue's first turn of life 2 is at 915
    const opened = openings(providers.get('agent-2')!);
    expect(opened).toHaveLength(1);
    const text = opened[0].messages[0].content;
    expect(text.startsWith(newLifeOpening(2, false, ''))).toBe(true);
    expect(text).toContain('your notebook is empty');
    expect(text).not.toContain(lived);
    expect(opened[0].system).toContain('your notebook starts empty: nothing carries over');
  });

  it("life 2's system prompt says life 2, and a prompt event is logged for it", async () => {
    const { c, store, providers } = make(config());
    c.start();
    await runFor(c, 935);
    const p = providers.get('agent-1')!;
    const at = p.calls.indexOf(openings(p)[0]);
    expect(p.calls.slice(0, at).every((x) => x.system.includes('You are now in life 1.'))).toBe(true);
    expect(p.calls.slice(at).every((x) => x.system.includes('You are now in life 2.'))).toBe(true);
    const all = events(store);
    const logged = all.filter((e): e is Of<'prompt'> => e.type === 'prompt' && e.agentId === 'agent-1');
    expect(logged.map((e) => e.system)).toEqual([p.calls[0].system, p.calls[at].system]);
    expect(all.indexOf(logged[1])).toBeGreaterThan(all.findIndex((e) => e.type === 'life_started'));
    expect(logged[1].t).toBe(900);
    expect(prompts(store).filter((e) => e.agentId === 'agent-2')).toHaveLength(2);
    expect(c.liveState().life).toBe(2);
  });

  it('a run resumed in life 2 still says life 2, and logs no new prompt event', async () => {
    const cfg = config();
    const first = make(cfg);
    first.c.start();
    await runFor(first.c, 902);
    first.c.pause('user');
    const before = prompts(first.store);
    expect(before).toHaveLength(4);                                 // each agent's at the start and at the reset

    const store = RunStore.open(first.store.dir);
    const second = make(cfg, () => new FakeProvider(), { store, snapshot: store.latestSnapshot()! });
    second.c.start();
    await runFor(second.c, 40);
    for (const id of ['agent-1', 'agent-2']) {
      const calls = second.providers.get(id)!.calls;
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.every((x) => x.system.includes('You are now in life 2.'))).toBe(true);
    }
    expect(prompts(store)).toEqual(before);
  });

  it('a rewound first turn of life 2 still opens with the notebook, once', async () => {
    const cfg = config();
    const first = make(cfg);
    first.c.start();
    await runFor(first.c, 899);
    const red = first.c.notebooks.get('agent-1')!.shown();
    await runFor(first.c, 3);                                       // t = 902: Red's turn of 900 is answered, not applied
    expect(openings(first.providers.get('agent-1')!)).toHaveLength(1);
    first.c.pause('user');                                          // its snapshot winds that turn back

    const store = RunStore.open(first.store.dir);
    const second = make(cfg, () => new FakeProvider(), { store, snapshot: store.latestSnapshot()! });
    second.c.start();
    await runFor(second.c, 35);                                     // Red's turns of 900 and 930, Blue's of 915
    const p = second.providers.get('agent-1')!;
    expect(openings(p)).toHaveLength(1);
    expect(p.calls[0].messages).toHaveLength(1);
    expect(p.calls[0].messages[0].content.startsWith(newLifeOpening(2, true, red))).toBe(true);
    expect(p.calls[1].messages[2].content.startsWith(OPENS)).toBe(false);
    expect(openings(second.providers.get('agent-2')!)).toHaveLength(1);
    expect(decisions(store).filter((d) => d.t === 900 && d.agentId === 'agent-1')).toHaveLength(1);
  });
});

describe('a new life after a reset starts in each agent\'s own house (Ruling MV)', { timeout: 120_000 }, () => {
  const NAMES = ['Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Orange', 'Pink', 'Teal', 'Brown', 'Grey'];
  /** `n` agents on `world` (one house each), on a fresh copy of the island, homes assigned as a run assigns them. */
  function island(world: WorldConfig, n: number, islandChanges: boolean) {
    const agents = NAMES.slice(0, n).map((_, i) => defaultAgent(i as SlotIndex, 'fake', 'fake'));
    const cfg: RunConfig = { ...defaultRunConfig({ ...world, homes: n }), agents, keepAcrossResets: { islandChanges, belongings: false } };
    const w = new World(cfg.world, generateWorld(cfg.world), 3600);
    for (const name of NAMES.slice(0, n)) withAgent(w, name);
    new Homes(new Sightings()).assign(w, agents);
    return { cfg, w };
  }
  const reset = (cfg: RunConfig, w: World) => performReset({
    world: w, cfg, notebooks: new Map(), queues: new Map(), life: 1, emit: () => {},
  }).world;
  const doorOf = (w: World, id: string) => {
    const home = [...w.objects.values()].find((o) => o.kind === 'home' && o.state.owner === id)!;
    return [...w.objects.values()].find((o) => o.kind === 'door' && o.state.slot === home.state.slot)!;
  };

  it('on a fresh island and a kept one, on the Full, Classic and Big islands (homes 6 to 10 too), every agent wakes in its own house', () => {
    for (const world of [fullWorld(1), classicWorld(1), bigWorld(1)]) {
      for (const islandChanges of [false, true]) {
        const { cfg, w } = island(world, 10, islandChanges);
        for (const a of w.agents.values()) a.pos = { ...w.spawns[0] };                       // all elsewhere when the life ends
        const next = reset(cfg, w);
        expect(next === w, `${world.island}: the island is kept or not`).toBe(islandChanges);
        for (const a of cfg.agents) {
          const body = next.agents.get(a.id)!;
          const where = `${world.island} ${islandChanges ? 'kept' : 'fresh'} ${a.name}`;
          expect(homeOwnerAt(next, body.pos), where).toBe(a.id);
          const door = doorOf(next, a.id);
          expect(Math.hypot(body.pos.x - door.pos.x, body.pos.y - door.pos.y), where).toBeGreaterThan(1);
          expect(body.pos.h, where).toBe(next.grid.standH(body.pos.x, body.pos.y));
        }
      }
    }
  });

  it('an island without houses (version 1 Full and Classic) still starts each life at the spawn spots', () => {
    for (const world of [{ ...fullWorld(1), worldgenVersion: 1 }, { ...classicWorld(1), worldgenVersion: 1 }]) {
      for (const islandChanges of [false, true]) {
        const { cfg, w } = island(world, 2, islandChanges);
        const next = reset(cfg, w);
        cfg.agents.forEach((a, i) => expect(next.agents.get(a.id)!.pos, `${world.island} ${a.name}`).toEqual(next.spawns[i]));
      }
    }
  });

  it('in a run: the first life starts at the spawn spots, the next on a fresh island in each one\'s own house', async () => {
    const cfg = config({ askMood: false }, fullWorld(1));
    const { c } = make(cfg, () => new FakeProvider({ script: [WAIT] }));
    for (const [i, a] of cfg.agents.entries()) expect(c.world.agents.get(a.id)!.pos, a.name).toEqual(c.world.spawns[i]);
    c.start();
    await runFor(c, 905);
    expect(c.liveState().life).toBe(2);
    for (const a of cfg.agents) expect(homeOwnerAt(c.world, c.world.agents.get(a.id)!.pos), a.name).toBe(a.id);
  });
});
