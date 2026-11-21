import { describe, expect, it } from 'vitest';
import { Notebook } from '../../agents/notebook';
import { performReset } from '../../run/lives';
import { computeReport } from '../../run/report';
import { testMeta } from '../../run/testEvents';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig } from '../../shared/config';
import type { AgentBody, Item } from '../../shared/entities';
import type { RunEvent } from '../../shared/events';
import { dist2 } from '../../shared/geometry';
import { DROPPABLE, ITEM_DEFS, droppableIn, matchesKind } from '../../shared/items';
import { chestWords, holdingWords } from '../bag';
import { dropItem } from '../drops';
import { FlightTracker } from '../flights';
import { Hearing } from '../hearing';
import { CrimeBook } from '../law/crimes';
import { NavGrid } from '../nav';
import { channelsHeld, nextChannel, radioLinked } from '../radio';
import { Rng } from '../rng';
import { Sightings } from '../sightings';
import { makeWorld, withAgent } from '../testing';
import { toolsFor } from './index';
import { RecordBook, executeCall, type ToolContext } from './registry';

// Task 3.10: walkie-talkie pairs. The owner drops a pair; whoever holds one talks to whoever holds the other, anywhere on
// the island (P11): bystanders don't hear it, sleepers don't, and the mystery box never gives one.

const NAMES = ['Red', 'Blue', 'Green'] as const;
type Name = (typeof NAMES)[number];

/** A run of `n` agents (talk on) on the Full island of version 2. */
const runOf = (n: number, patch: Partial<RunConfig> = {}): RunConfig =>
  ({ ...defaultRunConfig(fullWorld(1)), agents: NAMES.slice(0, n).map((_, i) => defaultAgent(i as 0 | 1 | 2, 'fake', 'm')), ...patch });

/** Red and Blue 80 m apart on the Full island (version 2), Green beside Red; each with a tool context of its own. */
function setup(n = 2) {
  const world = makeWorld('full');
  const bodies = Object.fromEntries(NAMES.slice(0, n).map((name) => [name, withAgent(world, name)])) as Record<Name, AgentBody>;
  const put = (a: AgentBody, x: number, y: number) => { a.pos = { x, y, h: world.grid.standH(x, y) }; };
  put(bodies.Red, -40, 0);
  put(bodies.Blue, 40, 0);
  if (bodies.Green) put(bodies.Green, -39, 0);
  const events: RunEvent[] = [];
  const emit = (e: Parameters<ToolContext['emit']>[0]) => { events.push({ t: world.t, ...e } as RunEvent); };
  const hearing = new Hearing();
  const sightings = new Sightings();
  const run = runOf(n);
  const crimes = new CrimeBook(sightings, run.world.law.illegal);
  const nav = new NavGrid(world);
  const flights = new FlightTracker();
  const ctxOf = (agent: AgentBody): ToolContext => ({
    world, agent, run, nav, notebook: new Notebook(), rng: new Rng(1), records: new RecordBook(), flights, emit,
    sys: { hearing, sightings, crimes },
  });
  const tools = toolsFor(run);
  const call = (who: Name, tool: string, args: Record<string, unknown>) => executeCall(ctxOf(bodies[who]), { tool, args }, tools);
  /** The owner drops a pair at (x, y); the two walkie-talkies, once they have landed. */
  const dropPair = (x = 0, y = 0): Item[] => {
    const fall = new FlightTracker();
    const res = dropItem(world, 'walkie_talkie', { x, y }, fall, emit, sightings);
    if (!res.ok) throw new Error(res.message);
    for (let t = 0; t < 15 && fall.flying > 0; t += 0.05) fall.step({ world, emit, records: new RecordBook() }, 0.05);
    return res.items;
  };
  /** Puts the item in the agent's bag, as a pick-up would: its own. */
  const hold = (who: Name, it: Item) => {
    const a = bodies[who];
    it.heldBy = a.id;
    it.owner = a.id;
    it.pos = { ...a.pos };
    it.vel = null;
    a.inventory.push(it.id);
  };
  const speech = () => events.filter((e): e is Extract<RunEvent, { type: 'speech' }> => e.type === 'speech');
  return { world, bodies, events, hearing, sightings, crimes, run, call, dropPair, hold, speech };
}

describe('the owner drops walkie-talkies as a pair (Task 3.10)', () => {
  it('the owner drops a pair: two walkie-talkies of one new channel', () => {
    const s = setup();
    const res = dropItem(s.world, 'walkie_talkie', { x: 0, y: 0 }, new FlightTracker(), () => {});
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.items).toHaveLength(2);
    expect(res.item).toBe(res.items[0]);
    const [a, b] = res.items;
    expect([a.kind, b.kind]).toEqual(['walkie_talkie', 'walkie_talkie']);
    expect(a.id).not.toBe(b.id);
    expect(a.meta.channel).toBe(1);
    expect(b.meta.channel).toBe(1);
    expect(Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y)).toBeCloseTo(0.5, 6);
    expect([a.owner, b.owner]).toEqual([null, null]);
    expect(s.world.idCounters.channel).toBe(1);
  });

  it('two pairs make two channels', () => {
    const s = setup(3);
    const one = s.dropPair(0, 0);
    const two = s.dropPair(5, 5);
    expect(one.map((it) => it.meta.channel)).toEqual([1, 1]);
    expect(two.map((it) => it.meta.channel)).toEqual([2, 2]);
    s.hold('Red', one[0]);
    s.hold('Green', one[1]);
    s.hold('Blue', two[0]);
    // The result echoes the words and names who heard, as a say does (lane A's radioResult, Task 4.2; the lane merge).
    expect(s.call('Red', 'radio', { text: 'Channel one here.' })).toEqual({ ok: true, message: 'You said on the radio: "Channel one here." Green heard you.' });
    expect(s.hearing.take(s.bodies.Green.id)).toEqual(['Red says: "Channel one here." (on the radio)']);
    expect(s.hearing.take(s.bodies.Blue.id)).toEqual([]);              // a radio on 1 isn't heard on 2
    expect(s.call('Blue', 'radio', { text: 'Anyone?' })).toEqual({ ok: true, message: 'You said on the radio: "Anyone?" Nobody heard you on the radio.' });
  });

  it('a new channel is one more than any walkie-talkie anywhere, and than the saved counter: in chests too', () => {
    const s = setup();
    expect(s.world.idCounters.channel).toBeUndefined();
    const chest = [...s.world.objects.values()].find((o) => o.kind === 'chest')!;
    const kept = s.world.addItem('walkie_talkie', { ...chest.pos });
    kept.meta.channel = 5;
    s.world.removeItem(kept.id);                                       // put away: out of the world, in the chest
    chest.state.items = [...(Array.isArray(chest.state.items) ? chest.state.items : []), kept];
    expect(nextChannel(s.world)).toBe(6);
    expect(s.world.idCounters.channel).toBe(6);
    expect(nextChannel(s.world)).toBe(7);                              // the counter goes on, though no item has 6
    expect(s.dropPair().map((it) => it.meta.channel)).toEqual([8, 8]);
  });
});

describe('talking on the radio (Task 3.10)', () => {
  it('the holder of the other one hears it anywhere, marked (on the radio)', () => {
    const s = setup(3);
    const [a, b] = s.dropPair();
    s.hold('Red', a);
    s.hold('Blue', b);
    expect(dist2(s.bodies.Red.pos, s.bodies.Blue.pos)).toBeGreaterThanOrEqual(79.9);
    expect(dist2(s.bodies.Red.pos, s.bodies.Green.pos)).toBeLessThan(2);
    expect(s.call('Red', 'radio', { text: 'Meet at the pier.' })).toEqual({ ok: true, message: 'You said on the radio: "Meet at the pier." Blue heard you.' });
    expect(s.speech()).toEqual([expect.objectContaining({ agentId: 'agent-1', volume: 'radio', text: 'Meet at the pier.', heardBy: ['agent-2'] })]);
    expect(s.hearing.take(s.bodies.Blue.id)).toEqual(['Red says: "Meet at the pier." (on the radio)']);
    expect(s.hearing.take(s.bodies.Green.id)).toEqual([]);             // standing beside Red, Green hears none of it (P11)
    expect(s.hearing.take(s.bodies.Red.id)).toEqual([]);
    expect(s.hearing.spokeAt(s.bodies.Red.id)).toBe(s.world.t);        // Red's voice was heard where it stood (listen)
  });

  it('nobody hears a walkie-talkie lying on the ground', () => {
    const s = setup();
    const [a] = s.dropPair();
    s.hold('Red', a);
    expect(s.call('Red', 'radio', { text: 'Hello?' })).toEqual({ ok: true, message: 'You said on the radio: "Hello?" Nobody heard you on the radio.' });
    expect(s.speech()).toEqual([expect.objectContaining({ volume: 'radio', text: 'Hello?', heardBy: [] })]);
    expect(s.hearing.has(s.bodies.Blue.id)).toBe(false);
  });

  it('without a walkie-talkie it is refused, and nothing is said', () => {
    const s = setup();
    s.dropPair();
    expect(s.call('Red', 'radio', { text: 'Hello?' })).toEqual({ ok: false, message: 'You have no walkie-talkie.' });
    expect(s.speech()).toEqual([]);
    const [a] = s.dropPair();
    s.hold('Red', a);
    expect(s.call('Red', 'radio', { text: ' ' })).toEqual({ ok: false, message: 'Say something into it.' });
    expect(s.call('Red', 'radio', { text: 'x'.repeat(301) })).toEqual({ ok: false, message: 'That is too long: at most 300 characters.' });
  });

  it('a sleeper or a dead holder hears nothing, and the line is not kept for later (Ruling BS)', () => {
    const s = setup();
    const [a, b] = s.dropPair();
    s.hold('Red', a);
    s.hold('Blue', b);
    s.bodies.Blue.sleep = { startT: 0, untilT: 100, kind: 'night', bed: null };
    expect(s.call('Red', 'radio', { text: 'Wake up!' }).message).toBe('You said on the radio: "Wake up!" Nobody heard you on the radio.');
    s.bodies.Blue.sleep = null;
    expect(s.hearing.take(s.bodies.Blue.id)).toEqual([]);
    s.bodies.Blue.alive = false;
    expect(s.call('Red', 'radio', { text: 'Blue?' }).message).toBe('You said on the radio: "Blue?" Nobody heard you on the radio.');
    expect(radioLinked(s.world, s.bodies.Red.id, s.bodies.Blue.id)).toBe(false);
  });

  it('given, taken or stolen, it works for its new holder', () => {
    const s = setup(3);
    const [a, b] = s.dropPair();
    s.hold('Red', a);
    s.hold('Blue', b);
    // Red hands its walkie-talkie to Green beside it: Green talks with Blue now, and Red with nobody.
    expect(s.call('Red', 'give', { item: a.id, to: 'Green' }).ok).toBe(true);
    expect(s.call('Red', 'radio', { text: 'Me?' })).toEqual({ ok: false, message: 'You have no walkie-talkie.' });
    expect(s.call('Green', 'radio', { text: 'Green here.' }).message).toBe('You said on the radio: "Green here." Blue heard you.');
    expect(s.hearing.take(s.bodies.Blue.id)).toEqual(['Green says: "Green here." (on the radio)']);
    // Red takes Blue's from its hands while it sleeps: stolen, it still works for Red.
    s.bodies.Red.pos = { ...s.bodies.Blue.pos, x: s.bodies.Blue.pos.x - 1 };
    s.bodies.Blue.sleep = { startT: 0, untilT: 100, kind: 'night', bed: null };
    expect(s.call('Red', 'take', { item: b.id, from: 'Blue' })).toMatchObject({ ok: true });
    expect(s.bodies.Red.inventory).toContain(b.id);
    expect(b.owner).toBe(s.bodies.Blue.id);                            // still Blue's: a theft
    s.bodies.Blue.sleep = null;
    expect(s.call('Green', 'radio', { text: 'Who has it?' }).message).toBe('You said on the radio: "Who has it?" Red heard you.');
    expect(s.hearing.take(s.bodies.Red.id)).toEqual(['Green says: "Who has it?" (on the radio)']);
    expect(s.hearing.take(s.bodies.Blue.id)).toEqual([]);
    // Dropped on the ground and picked up again by Blue: Blue's to use once more.
    expect(s.call('Red', 'drop', { item: b.id }).ok).toBe(true);
    s.bodies.Blue.pos = { ...b.pos };
    expect(s.call('Blue', 'pick_up', { item: b.id }).ok).toBe(true);
    expect(s.call('Blue', 'radio', { text: 'Got it back.' }).message).toBe('You said on the radio: "Got it back." Green heard you.');
    expect(s.hearing.take(s.bodies.Green.id)).toEqual(['Blue says: "Got it back." (on the radio)']);
  });

  it('a walkie-talkie is named as the tools and its description name it: "walkie-talkie", "walkie-talkies"', () => {
    const s = setup(3);
    const [a, b] = s.dropPair();
    s.hold('Red', a);
    s.hold('Red', b);
    expect(s.call('Red', 'give', { item: 'walkie-talkie', to: 'Green' }).message).toBe(`You gave the walkie-talkie (${a.id}) to Green.`);
    expect(s.call('Red', 'drop', { item: 'walkie-talkies' }).ok).toBe(true);
    expect(s.bodies.Red.inventory).toEqual([]);
    // Picked up off the ground by the same word, as an agent does with a pair that just fell.
    expect(s.call('Red', 'pick_up', { item: 'walkie-talkie' })).toEqual({ ok: true, message: `You picked up the walkie-talkie (${b.id}).` });
    expect(s.bodies.Red.inventory).toEqual([b.id]);
  });

  // Ruling OO: the tool is called `radio`, so a model may well name the thing so too.
  it('"radio" and "radios" name a walkie-talkie too, and no other kind', () => {
    const s = setup(3);
    const [a, b] = s.dropPair();
    s.hold('Red', a);
    s.hold('Red', b);
    expect(s.call('Red', 'give', { item: 'radio', to: 'Green' }).message).toBe(`You gave the walkie-talkie (${a.id}) to Green.`);
    expect(s.call('Red', 'drop', { item: 'radios' }).ok).toBe(true);
    expect(s.bodies.Red.inventory).toEqual([]);
    expect(s.call('Red', 'pick_up', { item: 'radio' })).toEqual({ ok: true, message: `You picked up the walkie-talkie (${b.id}).` });
    for (const kind of Object.keys(ITEM_DEFS)) expect(matchesKind(kind, 'radio'), kind).toBe(kind === 'walkie_talkie');
  });

  it('channelsHeld reads the bag only; radioLinked needs both alive and a shared channel', () => {
    const s = setup(3);
    const [a, b] = s.dropPair();
    const [c] = s.dropPair();
    expect(channelsHeld(s.world, s.bodies.Red)).toEqual([]);
    s.hold('Red', a);
    s.hold('Red', c);
    s.hold('Blue', b);
    expect(channelsHeld(s.world, s.bodies.Red)).toEqual([1, 2]);
    expect(radioLinked(s.world, s.bodies.Red.id, s.bodies.Blue.id)).toBe(true);
    expect(radioLinked(s.world, s.bodies.Blue.id, s.bodies.Red.id)).toBe(true);
    expect(radioLinked(s.world, s.bodies.Red.id, s.bodies.Green.id)).toBe(false);
    expect(radioLinked(s.world, s.bodies.Red.id, s.bodies.Red.id)).toBe(false);
    s.bodies.Red.alive = false;
    expect(radioLinked(s.world, s.bodies.Red.id, s.bodies.Blue.id)).toBe(false);
  });

  it('the bag and a chest show each walkie-talkie with its channel', () => {
    const s = setup();
    const [a, b] = s.dropPair();
    const [c] = s.dropPair();
    s.hold('Red', a);
    s.hold('Red', b);
    s.hold('Red', c);
    expect(holdingWords(s.world, s.bodies.Red)).toBe(
      `${a.id} (channel 1), ${b.id} (channel 1), ${c.id} (channel 2); 3 of 5 bag slots used`);
    b.owner = s.bodies.Blue.id;                                        // a borrowed one is marked as before
    expect(holdingWords(s.world, s.bodies.Red)).toBe(
      `${a.id} (channel 1), ${b.id} (channel 1) (Blue's), ${c.id} (channel 2); 3 of 5 bag slots used`);
    const chest = { id: 'chest#99', kind: 'chest', pos: { ...s.bodies.Red.pos }, state: { items: [a, c] } } as never;
    expect(chestWords(s.world, chest, s.bodies.Red.id)).toBe(`holds ${a.id} (channel 1) (yours), ${c.id} (channel 2) (yours) (2 of 10 slots)`);
  });
});

describe('what else knows walkie-talkies (Task 3.10)', () => {
  it('the mystery box never gives a walkie-talkie', () => {
    const s = setup();
    const ctx = { ...toolCtx(s), rng: new Rng(20261119) };            // one seeded generator for all 200 openings
    const tools = toolsFor(s.run);
    const got = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const box = s.world.addItem('mystery_box', { ...s.bodies.Red.pos });
      s.hold('Red', box);
      const res = executeCall(ctx, { tool: 'use', args: { item: box.id } }, tools);
      expect(res.ok).toBe(true);
      const opened = s.world.items.get(s.bodies.Red.inventory.pop()!)!;
      got.add(opened.kind);
      s.world.removeItem(opened.id);
    }
    expect(got.has('walkie_talkie')).toBe(false);
    expect([...got].sort()).toEqual(DROPPABLE.filter((k) => k !== 'mystery_box' && k !== 'walkie_talkie').sort());
  });

  it('the radio is offered with talk on and more than one agent', () => {
    expect(toolsFor(runOf(2)).map((t) => t.name)).toContain('radio');
    expect(toolsFor(runOf(1)).map((t) => t.name)).not.toContain('radio');
    const quiet = runOf(2);
    expect(toolsFor({ ...quiet, world: { ...quiet.world, abilities: { ...quiet.world.abilities, talk: false } } }).map((t) => t.name)).not.toContain('radio');
    const radio = toolsFor(runOf(2)).find((t) => t.name === 'radio')!;
    expect(radio.kind).toBe('instant');
    expect(radio.description).toBe('Into a walkie-talkie you hold: whoever holds one of its pair hears you, anywhere on the island.');   // Task 4.12's style
    // Ruling OO: the owner's palette offers the pair exactly where the radio is offered.
    const talkOff = { ...quiet, world: { ...quiet.world, abilities: { ...quiet.world.abilities, talk: false } } };
    const radioOff = { ...quiet, world: { ...quiet.world, toolsOff: [...quiet.world.toolsOff, 'radio'] } };
    for (const run of [runOf(1), runOf(2), runOf(3), talkOff, radioOff]) {
      expect(droppableIn(run).includes('walkie_talkie'), `${run.agents.length} agents, talk ${run.world.abilities.talk}, radio off ${run.world.toolsOff.includes('radio')}`)
        .toBe(toolsFor(run).some((t) => t.name === 'radio'));
    }
  });

  it("an old run's report doesn't list the radio among the tools never used (R-OF8, Ruling MY)", () => {
    const old = { ...runOf(2), rulesVersion: 2 };
    const neverUsed = (cfg: RunConfig) => computeReport(testMeta(cfg), cfg, []).toolUses!.neverUsed;
    expect(neverUsed(old)).not.toContain('radio');
    expect(neverUsed(runOf(2))).toContain('radio');
  });

  it('a reset on a new island keeps the channel counter counting; without kept belongings the walkie-talkies go', () => {
    const s = setup();
    const [a, b] = s.dropPair();
    s.hold('Red', a);
    s.hold('Blue', b);
    const cfg: RunConfig = { ...s.run, keepAcrossResets: { islandChanges: false, belongings: false } };
    const notebooks = new Map<AgentId, Notebook>(cfg.agents.map((x) => [x.id, new Notebook()]));
    const { world } = performReset({ world: s.world, cfg, notebooks, queues: new Map(), life: 1, emit: () => {} });
    expect(world).not.toBe(s.world);
    expect([...world.items.values()].some((it) => it.kind === 'walkie_talkie')).toBe(false);
    expect(world.agents.get('agent-1')!.inventory).toEqual([]);
    expect(nextChannel(world)).toBe(2);
  });

  // Ruling OO (from Task 3.10's review): lives.ts carries each held thing's meta over; nothing else pinned it.
  it.each([
    { islandChanges: false },
    { islandChanges: true },
  ])('a walkie-talkie carried across a reset with kept belongings keeps its channel and still links (island kept: $islandChanges)', ({ islandChanges }) => {
    const s = setup();
    const [a, b] = s.dropPair();
    s.hold('Red', a);
    s.hold('Blue', b);
    const cfg: RunConfig = { ...s.run, keepAcrossResets: { islandChanges, belongings: true } };
    const notebooks = new Map<AgentId, Notebook>(cfg.agents.map((x) => [x.id, new Notebook()]));
    const { world } = performReset({ world: s.world, cfg, notebooks, queues: new Map(), life: 1, emit: () => {} });
    const [red, blue] = [world.agents.get('agent-1')!, world.agents.get('agent-2')!];
    expect(red.inventory).toHaveLength(1);
    expect(world.items.get(red.inventory[0])).toMatchObject({ kind: 'walkie_talkie', meta: { channel: 1 } });
    expect(channelsHeld(world, red)).toEqual([1]);
    expect(channelsHeld(world, blue)).toEqual([1]);
    expect(radioLinked(world, red.id, blue.id)).toBe(true);
    expect(nextChannel(world)).toBe(2);                                // a pair dropped later gets a channel of its own
  });
});

/** Red's tool context in the setup, for a call with its own random numbers. */
function toolCtx(s: ReturnType<typeof setup>): ToolContext {
  return {
    world: s.world, agent: s.bodies.Red, run: s.run, nav: new NavGrid(s.world), notebook: new Notebook(), rng: new Rng(1),
    records: new RecordBook(), flights: new FlightTracker(), emit: () => {}, sys: { hearing: s.hearing, sightings: s.sightings, crimes: s.crimes },
  };
}
