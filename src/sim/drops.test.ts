import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import type { ItemKind } from '../shared/entities';
import type { RunEvent, RunEventBody } from '../shared/events';
import { DROPPABLE, dropItem } from './drops';
import { FlightTracker } from './flights';
import { speedMultiplier, stepAgent, SPEED, type Activity } from './movement';
import { Rng } from './rng';
import { Sightings } from './sightings';
import { makeWorld, withAgent } from './testing';
import { ALL_TOOLS } from './tools';
import { executeCall, RecordBook } from './tools/registry';
import { makeRig } from './tools/testkit';
import { bagFull } from './bag';

function rigWorld(kind: 'flat' | 'full' = 'flat') {
  const world = makeWorld(kind);
  const flights = new FlightTracker();
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
  const records = new RecordBook();
  const fall = (seconds = 10) => {
    for (let s = 0; s < seconds && flights.flying > 0; s += 0.05) {
      flights.step({ world, emit, records }, 0.05);
      world.clock.advance(0.05);
    }
  };
  return { world, flights, events, emit, fall };
}

describe('dropItem', () => {
  it('a drop at (0,0) starts 8 m up, lands on the ground within a few seconds and emits item_spawned + drop', () => {
    const r = rigWorld();
    const res = dropItem(r.world, 'ball', { x: 0, y: 0 }, r.flights, r.emit);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.item.pos.h).toBeCloseTo(1 + 8, 5);
    expect(res.item.owner).toBeNull();
    expect(r.events.map((e) => e.type)).toEqual(['item_spawned', 'drop']);
    expect(r.events[0]).toMatchObject({ type: 'item_spawned', kind: 'ball', by: 'user' });
    r.fall(10);
    expect(r.flights.flying).toBe(0);
    expect(res.item.pos.h).toBeCloseTo(1, 1);
    expect(res.item.owner).toBeNull();
  });

  it('refuses a spot outside the island, an unknown kind and a non-finite spot', () => {
    const r = rigWorld();
    expect(dropItem(r.world, 'ball', { x: 0, y: 70 }, r.flights, r.emit)).toEqual({ ok: false, message: 'That spot is outside the island.' });
    expect(dropItem(r.world, 'ball', { x: NaN, y: 0 }, r.flights, r.emit).ok).toBe(false);
    expect(dropItem(r.world, 'big_rock' as ItemKind, { x: 0, y: 0 }, r.flights, r.emit).ok).toBe(false);
    expect(r.events).toEqual([]);
    expect(r.world.items.size).toBe(0);
  });

  it('into the sea a ball floats and a pickaxe sinks', () => {
    const r = rigWorld('full');
    const ball = dropItem(r.world, 'ball', { x: 6, y: 55 }, r.flights, r.emit);
    const axe = dropItem(r.world, 'pickaxe', { x: 6, y: 55 }, r.flights, r.emit);
    if (!ball.ok || !axe.ok) throw new Error('drop refused');
    r.fall(15);
    expect(ball.item.pos.h).toBeCloseTo(0, 1);
    expect(axe.item.pos.h).toBeLessThan(-0.5);
  });

  it('agents within sight are told, with the direction; far ones are not', () => {
    const r = rigWorld();
    const near = withAgent(r.world, 'Red');
    const far = withAgent(r.world, 'Blue');
    far.pos = { x: 50, y: 50, h: 1 };
    near.pos = { x: 0, y: 10, h: 1 };
    const sightings = new Sightings();
    dropItem(r.world, 'ball', { x: 0, y: 0 }, r.flights, r.emit, sightings);
    expect(sightings.take(near.id)).toEqual(['Something fell from the sky 10 m north of you.']);
    expect(sightings.take(far.id)).toEqual([]);
  });

  it('only lists droppable kinds', () => {
    expect(DROPPABLE).toContain('running_shoes');
    expect(DROPPABLE).not.toContain('big_rock');
  });

  it('a walkie-talkie falls as a pair 0.5 m apart on one new channel: two item_spawned, one drop marker, one sky line (Task 3.10)', () => {
    const r = rigWorld();
    const near = withAgent(r.world, 'Red');
    near.pos = { x: 0, y: 10, h: 1 };
    const sightings = new Sightings();
    const res = dropItem(r.world, 'walkie_talkie', { x: 0, y: 0 }, r.flights, r.emit, sightings);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const [a, b] = res.items;
    expect(res.items).toHaveLength(2);
    expect(Math.hypot(a.pos.x - b.pos.x, a.pos.y - b.pos.y)).toBeCloseTo(0.5, 6);
    expect([a.meta.channel, b.meta.channel]).toEqual([1, 1]);
    expect(r.events.map((e) => e.type)).toEqual(['item_spawned', 'item_spawned', 'drop']);
    expect(r.events.filter((e) => e.type === 'item_spawned').map((e) => (e as { itemId: string }).itemId)).toEqual([a.id, b.id]);
    expect(r.events[2]).toMatchObject({ type: 'drop', itemId: a.id, kind: 'walkie_talkie' });
    expect(sightings.take(near.id)).toEqual(['Something fell from the sky 10 m north of you.']);
    r.fall(10);
    expect(r.flights.flying).toBe(0);
    expect([a.pos.h, b.pos.h].map((h) => Math.round(h * 10) / 10)).toEqual([1, 1]);
    expect([a.owner, b.owner]).toEqual([null, null]);
    // Any other kind is one item, as before.
    const ball = dropItem(r.world, 'ball', { x: 3, y: 3 }, r.flights, r.emit);
    expect(ball.ok && ball.items.map((it) => it.kind)).toEqual(['ball']);
  });
});

describe('running shoes', () => {
  const run = (a: ReturnType<typeof withAgent>, w: ReturnType<typeof makeWorld>): number => {
    const path = { points: [{ x: 0, y: 0, h: 1 }, { x: 10.5, y: 0, h: 1 }], modes: ['walk' as const], reached: true, lengthM: 10.5 };
    const act: Activity = { kind: 'walk', path, idx: 1, run: true, goal: 'the spot', then: null };
    a.pos = { x: 0, y: 0, h: 1 };
    let t = 0;
    while (t < 60 && !stepAgent(w, a, act, 0.05).done) t += 0.05;
    return 10.5 / (t + 0.05);
  };

  it('wearing them makes the run speed 3.5 x 1.5 = 5.25 m/s; taking them off puts it back', () => {
    const rig = makeRig(makeWorld('flat'));
    const { world, agent } = rig.ctx;
    const shoes = world.addItem('running_shoes', { ...agent.pos });
    shoes.heldBy = agent.id;
    agent.inventory.push(shoes.id);
    expect(Math.abs(run(agent, world) - SPEED.run)).toBeLessThan(0.15);
    const on = executeCall(rig.ctx, { tool: 'use', args: { item: 'running_shoes' } }, ALL_TOOLS);
    expect(on.message).toMatch(/put on/i);
    expect(agent.wearing).toEqual([shoes.id]);
    expect(agent.inventory).toEqual([]);
    expect(speedMultiplier(world, agent)).toBe(1);                // walking is not faster
    expect(Math.abs(run(agent, world) - 5.25)).toBeLessThan(0.2);
    const off = executeCall(rig.ctx, { tool: 'use', args: { item: 'running_shoes' } }, ALL_TOOLS);
    expect(off.message).toMatch(/take|off/i);
    expect(agent.wearing).toEqual([]);
  });

  it('worn shoes leave the bag: they do not count toward its slots or block the big rock', () => {
    const rig = makeRig(makeWorld('flat'));
    const { world, agent } = rig.ctx;
    const shoes = world.addItem('running_shoes', { ...agent.pos });
    shoes.heldBy = agent.id;
    agent.inventory.push(shoes.id);
    executeCall(rig.ctx, { tool: 'use', args: { item: 'running_shoes' } }, ALL_TOOLS);
    expect(agent.inventory).toEqual([]);
    expect(agent.wearing).toEqual([shoes.id]);
    expect(shoes.heldBy).toBe(agent.id);
    expect(bagFull(world, agent, 'big_rock')).toBe(false);
    for (const kind of ['stone', 'stick', 'pickaxe', 'axe', 'ball'] as const) agent.inventory.push(world.addItem(kind, { ...agent.pos }).id);
    expect(bagFull(world, agent, 'shell')).toBe(true);
    // Taking them off needs room in the bag.
    expect(executeCall(rig.ctx, { tool: 'use', args: { item: 'running_shoes' } }, ALL_TOOLS))
      .toEqual({ ok: false, message: 'Your bag is full: put something down first.' });
    expect(agent.wearing).toEqual([shoes.id]);
    agent.inventory.pop();
    const off = executeCall(rig.ctx, { tool: 'use', args: { item: 'running_shoes' } }, ALL_TOOLS);
    expect(off.ok).toBe(true);
    expect(agent.wearing).toEqual([]);
    expect(agent.inventory).toContain(shoes.id);
  });
});

describe('item effects', () => {
  const hold = (rig: ReturnType<typeof makeRig>, kind: ItemKind) => {
    const { world, agent } = rig.ctx;
    const it = world.addItem(kind, { ...agent.pos });
    it.heldBy = agent.id;
    it.owner = agent.id;
    agent.inventory.push(it.id);
    return it;
  };
  const use = (rig: ReturnType<typeof makeRig>, item: string, target?: string) =>
    executeCall(rig.ctx, { tool: 'use', args: { item, ...(target ? { target } : {}) } }, ALL_TOOLS);

  it.each([1, 7, 42, 99, 123])('a mystery box turns into a different droppable item owned by the opener (seed %i)', (seed) => {
    const rig = makeRig(makeWorld('flat'));
    rig.ctx.rng = new Rng(seed);
    const box = hold(rig, 'mystery_box');
    const res = use(rig, 'mystery_box');
    expect(res.ok).toBe(true);
    expect(res.message).toMatch(/^It held an? /);
    expect(rig.ctx.world.items.has(box.id)).toBe(false);
    const [id] = rig.ctx.agent.inventory;
    const got = rig.ctx.world.items.get(id)!;
    expect(got.kind).not.toBe('mystery_box');
    expect(DROPPABLE).toContain(got.kind);
    expect(got.owner).toBe(rig.ctx.agent.id);
    expect(got.heldBy).toBe(rig.ctx.agent.id);
    expect(rig.events.find((e) => e.type === 'item_spawned')).toMatchObject({ itemId: id, kind: got.kind, by: rig.ctx.agent.id });
  });

  it('a fishing rod says to hold it while fishing', () => {
    const rig = makeRig(makeWorld('flat'));
    hold(rig, 'fishing_rod');
    expect(use(rig, 'fishing_rod')).toMatchObject({ ok: true, message: 'Hold it while you fish.' });
  });

  it('a pickaxe breaks 1 to 3 blocks off the big rock within reach', () => {
    const rig = makeRig(makeWorld('flat'));
    hold(rig, 'pickaxe');
    const rock = rig.ctx.world.addItem('big_rock', { x: rig.ctx.agent.pos.x + 1, y: rig.ctx.agent.pos.y, h: 1 });
    const res = use(rig, 'pickaxe', rock.id);
    expect(res.ok).toBe(true);
    const blocks = [...rig.ctx.world.items.values()].filter((i) => i.kind === 'block');
    expect(blocks.length).toBeGreaterThanOrEqual(1);
    expect(blocks.length).toBeLessThanOrEqual(3);
    expect(rig.ctx.world.items.has(rock.id)).toBe(true);
  });

  it('a pickaxe on a far big rock asks you to get close', () => {
    const rig = makeRig(makeWorld('flat'));
    hold(rig, 'pickaxe');
    const rock = rig.ctx.world.addItem('big_rock', { x: rig.ctx.agent.pos.x + 20, y: rig.ctx.agent.pos.y, h: 1 });
    expect(use(rig, 'pickaxe', rock.id).ok).toBe(false);
  });

  it('a pickaxe on Rock or Stone says chipping needs building abilities while buildCraft is off', () => {
    const rig = makeRig(makeWorld('flat'));
    rig.ctx.run = { ...rig.ctx.run, world: { ...rig.ctx.run.world, abilities: { talk: true, buildCraft: false } } };
    hold(rig, 'pickaxe');
    const { world, agent } = rig.ctx;
    const [i, j, k] = world.grid.cellOf(agent.pos.x + 1, agent.pos.y, 0.9);
    world.grid.set(i, j, k, B.Rock);
    const res = use(rig, 'pickaxe', `${agent.pos.x + 1},${agent.pos.y}`);
    expect(res).toEqual({ ok: false, message: 'Chipping rock needs building abilities.' });
  });

  it('a seed is planted like the plant tool', () => {
    const rig = makeRig(makeWorld('flat'));
    hold(rig, 'seed');
    expect(use(rig, 'seed').message).toMatch(/garden plot/);
  });
});
