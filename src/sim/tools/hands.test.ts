import { beforeEach, describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import { defaultAppearance } from '../../shared/appearance';
import type { Item, ItemKind } from '../../shared/entities';
import { ITEM_DEFS, pluralOf } from '../../shared/items';
import type { PathResult } from '../nav';
import { THROW } from '../physics';
import { makeWorld } from '../testing';
import { REACH_UP } from '../world';
import { letGo } from '../law/ownership';
import { kindKey, matchesKind, stopWithin } from './hands';
import { ALL_TOOLS } from './index';
import { executeCall } from './registry';
import { makeRig, stepUntilIdle, type Rig } from './testkit';

const tools = ALL_TOOLS;
let rig: Rig;
beforeEach(() => { rig = makeRig(makeWorld('flat')); });
const call = (tool: string, args: Record<string, unknown> = {}) => executeCall(rig.ctx, { tool, args }, tools);
const near = (kind: ItemKind, dx: number, dy = 0): Item => {
  const { pos } = rig.ctx.agent;
  return rig.ctx.world.addItem(kind, { x: pos.x + dx, y: pos.y + dy, h: pos.h });
};
const hold = (kind: ItemKind): Item => {
  const it = near(kind, 0);
  it.heldBy = rig.ctx.agent.id;
  rig.ctx.agent.inventory.push(it.id);
  return it;
};
/** Steps the flight tracker (and the clock) until nothing is in the air; returns the outcome lines. */
function fly(maxSeconds = 60): string[] {
  const out: string[] = [];
  for (let s = 0; s < maxSeconds && rig.ctx.flights.flying > 0; s += 0.05) {
    out.push(...rig.ctx.flights.step(rig.ctx, 0.05).map((o) => o.text));
    rig.ctx.world.clock.advance(0.05);
  }
  return out;
}
function pickUpAgain(item: Item): void {
  item.pos = { ...rig.ctx.agent.pos };
  expect(call('pick_up', { item: item.id }).ok).toBe(true);
}

describe('stopWithin', () => {
  const path = (second: 'walk' | 'climb', topH: number): PathResult => ({
    points: [{ x: 0, y: -5, h: 1 }, { x: 0, y: 0, h: 1 }, { x: 0, y: 0.5, h: topH }], modes: ['walk', second], reached: true, lengthM: 6.6,
  });

  it('ends a cut climb at the height of the cell it is nearer, never part-way up the rock face', () => {
    const low = stopWithin(path('climb', 2.5), { x: 0, y: 1.85 }, 2);       // cut 0.15 m along the 0.5 m leg
    expect(low.points.at(-1)).toMatchObject({ x: 0, h: 1 });
    expect(low.points.at(-1)!.y).toBeCloseTo(0.15, 6);
    expect(low.modes).toEqual(['walk', 'climb']);
    const high = stopWithin(path('climb', 2.5), { x: 0, y: 2 }, 2);          // cut 0.3 m along it
    expect(high.points.at(-1)).toMatchObject({ x: 0, h: 2.5 });
    expect(high.points.at(-1)!.y).toBeCloseTo(0.3, 6);
  });

  it('keeps following the floor on a cut walk', () => {
    const cut = stopWithin(path('walk', 1.25), { x: 0, y: 2 }, 2);
    expect(cut.points.at(-1)!.h).toBeCloseTo(1.15, 6);
  });
});

describe('naming a held item by its kind', () => {
  it('reads a kind in the singular or the plural, and no two kinds share a key (Task 5.4B)', () => {
    expect([kindKey('berries'), kindKey('Berry'), kindKey('running_shoes'), kindKey('running shoe')]).toEqual(['berry', 'berry', 'running shoe', 'running shoe']);
    const keys = Object.keys(ITEM_DEFS).map(kindKey);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('item names in the singular, everywhere (Task 5.5)', () => {
  it('reads -ches, -shes and -xes plurals as whole words, never as a prefix', () => {
    expect([kindKey('torches'), kindKey('Torch'), kindKey('boxes'), kindKey('brushes')]).toEqual(['torch', 'torch', 'box', 'brush']);
    expect(matchesKind('axe', 'axes')).toBe(true);
    expect(matchesKind('berries', 'berr')).toBe(false);
    expect(matchesKind('berries', 'berry')).toBe(true);
    expect(matchesKind('torch', 'torches')).toBe(true);
  });
  it("reads back every pile word the Holding line uses, and a measure's singular (Task 3.6 review, Important 1)", () => {
    for (const kind of Object.keys(ITEM_DEFS) as ItemKind[]) expect(matchesKind(kind, pluralOf(kind)), pluralOf(kind)).toBe(true);
    expect([matchesKind('juice', 'cup of juice'), matchesKind('running_shoes', 'Pair of running shoes'), matchesKind('flowers', 'bunch of flowers')])
      .toEqual([true, true, true]);
    expect([matchesKind('sand', 'isle of sand'), matchesKind('juice', 'cups of soup'), matchesKind('dirt', 'clumps')]).toEqual([false, false, false]);
  });
  it('pick_up takes "berry" and "torches" from the ground', () => {
    const berries = near('berries', 1);
    expect(call('pick_up', { item: 'berry' }).ok).toBe(true);
    expect(rig.ctx.agent.inventory).toEqual([berries.id]);
    const torch = near('torch', 1);
    expect(call('pick_up', { item: 'torches' }).ok).toBe(true);
    expect(rig.ctx.agent.inventory).toContain(torch.id);
    expect(call('pick_up', { item: 'berr' }).ok).toBe(false);
  });
  it('use finds a worn item by its singular or plural name', () => {
    const shoes = hold('running_shoes');
    expect(call('use', { item: 'running shoe' }).ok).toBe(true);
    expect(rig.ctx.agent.wearing).toEqual([shoes.id]);
    expect(call('use', { item: 'running_shoes' }).ok).toBe(true);
    expect(rig.ctx.agent.wearing).toEqual([]);
    call('use', { item: 'running_shoe' });
    expect(call('use', { item: 'running shoe' }).ok).toBe(true);
    expect(rig.ctx.agent.wearing).toEqual([]);
  });
});

describe('pick_up', () => {
  it('asks which item when none is named, not where (Task 6.4B)', () => {
    near('stick', 0.5);
    const which = { ok: false, message: 'Say which item: an id like stone#3, or a kind like stone.' };
    expect(call('pick_up', { item: '' })).toEqual(which);                   // Blue's call in the 6.4B run, four times
    expect(call('pick_up', { item: '  ' })).toEqual(which);
    expect(rig.ctx.agent.inventory).toEqual([]);
  });
  it('takes a stone 1 m away at once', () => {
    const stone = near('stone', 1);
    expect(call('pick_up', { item: stone.id }).ok).toBe(true);
    expect(rig.ctx.agent.inventory).toContain(stone.id);
    expect(stone.heldBy).toBe('agent-1');
  });
  it('walks to a stone 6 m away, then takes it', () => {
    const stone = near('stone', 6);
    expect(call('pick_up', { item: stone.id }).activity?.kind).toBe('walk');
    rig.q.accept(rig.ctx, [{ tool: 'pick_up', args: { item: stone.id } }], tools);
    stepUntilIdle(rig.q, rig.ctx, tools, 60);
    expect(stone.heldBy).toBe('agent-1');
    expect(rig.ctx.agent.inventory).toContain(stone.id);
  });
  it('refuses an item that is still in the air', () => {
    const ball = hold('ball');
    call('throw', { item: ball.id, direction: 'east' });
    expect(rig.ctx.flights.has(ball.id)).toBe(true);
    expect(call('pick_up', { item: ball.id })).toEqual({ ok: false, message: "It's still in the air." });
  });
  it('never moves or lands an item grabbed mid-flight', () => {
    const ball = hold('ball');
    call('throw', { item: ball.id, direction: 'east' });
    rig.ctx.flights.step(rig.ctx, 0.05);
    ball.heldBy = 'agent-1';
    const pos = { ...ball.pos };
    expect(rig.ctx.flights.step(rig.ctx, 0.05)).toEqual([]);
    expect(rig.ctx.flights.has(ball.id)).toBe(false);
    expect(ball.pos).toEqual(pos);
  });
  it('a sixth kind does not fit', () => {
    for (const kind of ['stone', 'stick', 'ball', 'pickaxe', 'axe'] as ItemKind[]) hold(kind);
    const shell = near('shell', 1);
    expect(call('pick_up', { item: shell.id })).toEqual({ ok: false, message: 'Your bag is full.' });
    expect(call('pick_up', { item: near('stone', 1).id }).ok).toBe(true);           // a stone still joins its pile
  });
  it('takes the big rock only into an empty bag, and then nothing else', () => {
    const rock = near('big_rock', 1);
    hold('stone');
    expect(call('pick_up', { item: rock.id }).message).toBe('Your bag is full.');
    rig.ctx.agent.inventory = [];
    expect(call('pick_up', { item: rock.id }).ok).toBe(true);
    expect(call('pick_up', { item: near('stone', 1).id }).message).toBe('Your bag is full.');
  });
  it('picks up six sticks with one pick_up', () => {
    const sticks = [0.2, 0.4, 0.6, 0.8, 1.0, -0.5].map((dx) => near('stick', dx));
    near('stick', 3);                                                                 // out of reach
    expect(call('pick_up', { item: sticks[0].id, count: 6 })).toEqual({ ok: true, message: 'You picked up 6 sticks.' });
    expect([...rig.ctx.agent.inventory].sort()).toEqual(sticks.map((s) => s.id).sort());
    expect(sticks.every((s) => s.owner === 'agent-1')).toBe(true);
  });
  it('says when fewer were within reach, or the bag had no room for more', () => {
    near('stick', 0.5);
    near('stick', 0.7);
    expect(call('pick_up', { item: 'stick', count: 5 })).toEqual({ ok: true, message: 'You picked up 2 sticks. There were only 2 within reach.' });
    near('shell', 0.5);
    expect(call('pick_up', { item: 'shell', count: 3 }))
      .toEqual({ ok: true, message: expect.stringMatching(/^You picked up the shell \(shell#\d+\)\. There was only 1 within reach\.$/) });
    for (const kind of ['ball', 'pickaxe', 'axe'] as ItemKind[]) hold(kind);
    for (let n = 0; n < 9; n++) near('stone', 0.3);
    expect(call('pick_up', { item: 'stone', count: 9 })).toEqual({ ok: false, message: 'Your bag is full.' });
    rig.ctx.agent.inventory = rig.ctx.agent.inventory.filter((id) => !id.startsWith('axe'));
    for (let n = 0; n < 8; n++) hold('shell');                                           // 9 shells: room for 1 more of them
    expect(call('pick_up', { item: 'stone', count: 9 })).toEqual({ ok: true, message: 'You picked up 9 stones.' });
    for (let n = 0; n < 3; n++) near('shell', 0.4);
    expect(call('pick_up', { item: 'shell', count: 3 }))
      .toEqual({ ok: true, message: expect.stringMatching(/^You picked up the shell \(shell#\d+\)\. Your bag has no room for more\.$/) });
  });
  it("gathers only nobody's things and its own besides the one named", () => {
    rig.ctx.world.addAgent({ id: 'agent-2', name: 'Blue', color: 'blue', provider: 'fake', model: 'fake', prompt: '', onReset: 'keep_notebook', powers: [], sex: 'none', appearance: defaultAppearance(1) }, 1);
    const free = near('stick', 0.4);
    const blues = near('stick', 0.3);
    blues.owner = 'agent-2';
    const mine = near('stick', 0.6);
    mine.owner = 'agent-1';
    // Ruling NL: a skipped thing of someone else's is said truthfully, never "There were only 2 within reach".
    expect(call('pick_up', { item: free.id, count: 3 })).toEqual({ ok: true, message: "You picked up 2 sticks. The other one within reach is someone else's." });
    expect(blues.heldBy).toBeNull();
    expect(rig.ctx.agent.inventory).toEqual([free.id, mine.id]);
    near('stick', 0.5).owner = 'agent-2';
    const last = near('stick', 0.2);
    expect(call('pick_up', { item: last.id, count: 5 }))
      .toEqual({ ok: true, message: `You picked up the stick (${last.id}). The other 2 within reach are someone else's.` });
    expect(rig.events.filter((e) => e.type === 'crime' || e.type === 'take')).toEqual([]);
  });
  it('gathers by count only within reach up and down: nothing from a roof above or down a pit (Ruling NL)', () => {
    const named = near('stick', 0.3);
    const roof = near('stick', 0.4);
    roof.pos.h += REACH_UP + 0.5;
    const pit = near('stick', 0.5);
    pit.pos.h -= REACH_UP + 0.5;
    const shelf = near('stick', 0.6);
    shelf.pos.h += REACH_UP - 0.2;
    expect(call('pick_up', { item: named.id, count: 4 })).toEqual({ ok: true, message: 'You picked up 2 sticks. There were only 2 within reach.' });
    expect([roof.heldBy, pit.heldBy, shelf.heldBy]).toEqual([null, null, 'agent-1']);
  });
  it('walks to a far stick, then picks up the count asked for there', () => {
    const far = [6, 5.9, 6.1].map((dx) => near('stick', dx));               // the walk ends within reach of the first
    rig.q.accept(rig.ctx, [{ tool: 'pick_up', args: { item: far[0].id, count: 3 } }], tools);
    const lines = stepUntilIdle(rig.q, rig.ctx, tools, 60);
    expect(lines.at(-1)).toBe('pick_up: You picked up 3 sticks.');
    expect(far.every((s) => s.heldBy === 'agent-1')).toBe(true);
  });
  it('says who is holding it', () => {
    rig.ctx.world.addAgent({ id: 'agent-2', name: 'Blue', color: 'blue', provider: 'fake', model: 'fake', prompt: '', onReset: 'keep_notebook', powers: [], sex: 'none', appearance: defaultAppearance(1) }, 1);
    const stone = near('stone', 1);
    stone.heldBy = 'agent-2';
    expect(call('pick_up', { item: stone.id })).toEqual({ ok: false, message: 'Blue is holding it.' });
  });
  it('refuses a block with another block on top', () => {
    const low = near('block', 1);
    const high = near('block', 1);
    high.pos.h = low.pos.h + 0.25;
    expect(call('pick_up', { item: low.id })).toEqual({ ok: false, message: 'Something is on top of it.' });
    expect(call('pick_up', { item: high.id }).ok).toBe(true);
  });
  it('fails clearly on an unknown item', () => {
    expect(call('pick_up', { item: 'stone#999' }).ok).toBe(false);
  });
});

describe('drop', () => {
  it('puts the held item at your feet', () => {
    const stone = hold('stone');
    expect(call('drop', { item: stone.id }).ok).toBe(true);
    expect(stone.heldBy).toBeNull();
    expect(rig.ctx.agent.inventory).toEqual([]);
    expect(stone.pos.h).toBeCloseTo(rig.ctx.world.restingHeight(rig.ctx.agent.pos.x, rig.ctx.agent.pos.y), 6);
  });
  it('drops the last held item when none is named', () => {
    hold('stone');
    const ball = hold('ball');
    call('drop');
    expect(ball.heldBy).toBeNull();
    expect(rig.ctx.agent.inventory).toHaveLength(1);
  });
  it('drops 3 of 7 sticks', () => {
    const sticks = Array.from({ length: 7 }, () => hold('stick'));
    expect(call('drop', { item: 'stick', count: 3 })).toEqual({ ok: true, message: 'You dropped 3 sticks.' });
    expect(rig.ctx.agent.inventory).toEqual(sticks.slice(3).map((s) => s.id));
    expect(sticks.slice(0, 3).every((s) => s.heldBy === null)).toBe(true);
    expect(call('drop', { item: sticks[5].id, count: 2 })).toEqual({ ok: true, message: 'You dropped 2 sticks.' });
    expect(sticks[5].heldBy).toBeNull();
    expect(rig.ctx.agent.inventory).toHaveLength(2);
    expect(call('drop', { item: 'stick', count: 10 })).toEqual({ ok: true, message: 'You dropped 2 sticks.' });
  });
  it('fails with empty hands', () => {
    expect(call('drop')).toEqual({ ok: false, message: 'You are not holding anything.' });
  });
  it('asked for more than 10 at once, says the limit and how to do it in parts, and drops nothing (the demo run: 12 bunches of flowers)', () => {
    const flowers = Array.from({ length: 12 }, () => hold('flowers'));
    expect(call('drop', { item: 'bunch of flowers', count: 12 })).toEqual({
      ok: false, message: 'count must be between 1 and 10. You can drop at most 10 at a time: call drop with count 10, then with count 2.',
    });
    expect(rig.ctx.agent.inventory).toHaveLength(12);
    // Doing as it says drops them all.
    expect(call('drop', { item: 'flowers', count: 10 }).ok).toBe(true);
    expect(call('drop', { item: 'flowers', count: 2 }).ok).toBe(true);
    expect(flowers.every((f) => f.heldBy === null)).toBe(true);
    // Other counts over the limit, a count given as text, and the other tools with a count say it in their own name.
    const refused = (tool: string, count: unknown) => call(tool, { item: 'stick', count }).message;
    expect(refused('drop', 20)).toBe('count must be between 1 and 10. You can drop at most 10 at a time: call drop with count 10, 2 times.');
    expect(refused('drop', 25)).toBe('count must be between 1 and 10. You can drop at most 10 at a time: call drop with count 10, 2 times, then with count 5.');
    expect(refused('drop', '11')).toBe('count must be between 1 and 10. You can drop at most 10 at a time: call drop with count 10, then with count 1.');
    expect(refused('pick_up', 13)).toBe('count must be between 1 and 10. You can pick_up at most 10 at a time: call pick_up with count 10, then with count 3.');
    // Too few, or not a whole number, keeps the plain line; so does any other number param out of its range.
    expect(refused('drop', 0)).toBe('count must be between 1 and 10.');
    expect(refused('drop', 10.5)).toBe('count must be between 1 and 10.');
    expect(refused('drop', 'lots')).toBe('count must be a number.');
    expect(call('throw', { item: 'stick', strength: 3 }).message).toBe('strength must be between 0 and 1.');
  });
  it('sets a block on the centre of its cell, at the resting height', () => {
    const block = hold('block');
    const a = rig.ctx.agent;
    a.pos = { ...a.pos, x: a.pos.x + 0.1, y: a.pos.y + 0.07 };
    expect(call('drop', { item: block.id }).ok).toBe(true);
    const g = rig.ctx.world.grid;
    const c = g.centerOf(...g.cellOf(a.pos.x, a.pos.y, 0));
    expect(block.pos).toEqual({ x: c.x, y: c.y, h: rig.ctx.world.restingHeight(c.x, c.y) });
  });
  it("letGo (shared with deaths and resets, Task 3.8) lets go of the item and sets it at the holder's feet", () => {
    const stone = hold('stone');
    const ball = hold('ball');
    letGo(rig.ctx.world, rig.ctx.agent, stone);
    expect(stone.heldBy).toBeNull();
    expect(stone.vel).toBeNull();
    expect(rig.ctx.agent.inventory).toEqual([ball.id]);
    const { x, y } = rig.ctx.agent.pos;
    expect(stone.pos).toEqual({ x, y, h: rig.ctx.world.restingHeight(x, y) });
  });
  it('dropping the big rock breaks blocks off it', () => {
    const rock = near('big_rock', 0);
    call('pick_up', { item: rock.id });
    expect(call('drop').message).toMatch(/blocks broke off/);
    const blocks = [...rig.ctx.world.items.values()].filter((i) => i.kind === 'block');
    expect(blocks.length).toBeGreaterThanOrEqual(1);
    expect(blocks.length).toBeLessThanOrEqual(3);
  });
  it('says "1 block broke off" when one does (final review sim M3)', () => {
    const rock = near('big_rock', 0);
    call('pick_up', { item: rock.id });
    rig.ctx.rng.int = () => 1;                       // one block wanted
    expect(call('drop').message).toMatch(/^You dropped the big rock \(big_rock#\d+\), and 1 block broke off\.$/);
  });
});

describe('throw', () => {
  it('reports distance, height and surface when a ball lands', () => {
    const ball = hold('ball');
    expect(call('throw', { item: ball.id, direction: 'east', strength: 0.5 }).ok).toBe(true);
    expect(ball.heldBy).toBeNull();
    expect(fly().join('\n')).toMatch(/^ball#1 flew \d+\.\d m, up to \d+\.\d m high, and landed on /);
  });
  it('reads a direction in degrees as a compass bearing', () => {
    const ball = hold('ball');
    const x0 = ball.pos.x;
    expect(call('throw', { item: ball.id, direction: '90' }).ok).toBe(true);
    fly();
    expect(ball.pos.x).toBeGreaterThan(x0 + 3);
  });
  it('lands near a target when no strength is given', () => {
    const ball = hold('stone');
    rig.ctx.world.addObject('flag', 'flag', { x: 8, y: 0, h: 1 }, 0.1);
    expect(call('throw', { item: ball.id, target: 'flag#1' }).ok).toBe(true);
    fly();
    expect(Math.abs(ball.pos.x - 8)).toBeLessThan(1.5);
  });
  it('rejects things not held and bad directions', () => {
    expect(call('throw', { item: 'ball#9' }).message).toBe("You aren't holding that.");
    const ball = hold('ball');
    expect(call('throw', { item: ball.id, direction: 'sideways' }).ok).toBe(false);
  });
  it('emits record events as catch streaks grow, and resets on a miss', () => {
    const ball = hold('ball');
    const lines: string[] = [];
    for (let n = 0; n < 3; n++) {
      expect(call('throw', { item: ball.id, angle: 90, strength: 0.3 }).ok).toBe(true);
      lines.push(...fly());
    }
    expect(lines.filter((l) => l.startsWith('You caught'))).toEqual([
      'You caught ball#1 (1 in a row).', 'You caught ball#1 (2 in a row).', 'You caught ball#1 (3 in a row).',
    ]);
    const streaks = rig.events.filter((e) => e.type === 'record' && e.what === 'catch streak');
    expect(streaks).toHaveLength(2);
    expect(streaks).toEqual(expect.arrayContaining([expect.objectContaining({ value: 3, unit: 'catches', agentId: 'agent-1' })]));
    // A throw that is not caught ends the streak.
    call('throw', { item: ball.id, direction: 'east', angle: 20, strength: 0.6 });
    fly();
    pickUpAgain(ball);
    call('throw', { item: ball.id, angle: 90, strength: 0.3 });
    expect(fly().join('\n')).toMatch(/\(1 in a row\)/);
  });
  it('records a longer throw as a new best', () => {
    const ball = hold('ball');
    call('throw', { item: ball.id, direction: 'east', strength: 0.3 });
    fly();
    pickUpAgain(ball);
    call('throw', { item: ball.id, direction: 'east', strength: 0.9 });
    fly();
    expect(rig.events).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'record', what: 'throw distance', unit: 'm' })]));
  });
  it('starts the item at hand height', () => {
    const ball = hold('ball');
    call('throw', { item: ball.id, direction: 'east' });
    expect(ball.pos.h).toBeCloseTo(rig.ctx.agent.pos.h + THROW.handHeight, 6);
    expect(ball.vel).not.toBeNull();
  });
});

describe('place_block', () => {
  it('walks over, then sets the block at the cell centre; a second one sits 0.25 higher', () => {
    const a = hold('block');
    const b = hold('block');
    expect(call('place_block', { item: a.id, at: '20,5' }).activity?.kind).toBe('walk');
    rig.q.accept(rig.ctx, [{ tool: 'place_block', args: { item: a.id, at: '20,5' } }], tools);
    stepUntilIdle(rig.q, rig.ctx, tools, 120);
    const g = rig.ctx.world.grid;
    const [i, j] = g.cellOf(20, 5, 0);
    expect(a.heldBy).toBeNull();
    expect(a.pos.x).toBeCloseTo(g.centerOf(i, j, 0).x, 6);
    expect(a.pos.y).toBeCloseTo(g.centerOf(i, j, 0).y, 6);
    expect(call('place_block', { item: b.id, at: '20,5' }).ok).toBe(true);
    expect(b.pos.h).toBeCloseTo(a.pos.h + 0.25, 6);
  });
  it('stops within 2 m of the spot, not on its cell', () => {
    const a = hold('block');
    rig.q.accept(rig.ctx, [{ tool: 'place_block', args: { item: a.id, at: '20,5' } }], tools);
    stepUntilIdle(rig.q, rig.ctx, tools, 120);
    expect(a.heldBy).toBeNull();
    const { agent, world } = rig.ctx;
    expect(Math.hypot(agent.pos.x - a.pos.x, agent.pos.y - a.pos.y)).toBeLessThanOrEqual(2);
    expect(world.grid.cellOf(agent.pos.x, agent.pos.y, 0).slice(0, 2)).not.toEqual(world.grid.cellOf(a.pos.x, a.pos.y, 0).slice(0, 2));
  });
  it('puts a block at a place name using the place centre, not the origin (Full island)', () => {
    rig = makeRig(makeWorld('full'));
    const meadow = rig.ctx.world.places.find((p) => p.name === 'meadow')!;
    const a = hold('block');
    rig.q.accept(rig.ctx, [{ tool: 'place_block', args: { item: a.id, at: 'meadow' } }], tools);
    stepUntilIdle(rig.q, rig.ctx, tools, 300);
    expect(a.heldBy).toBeNull();
    expect(Math.hypot(a.pos.x - meadow.center.x, a.pos.y - meadow.center.y)).toBeLessThanOrEqual(meadow.radius);
    expect(Math.hypot(a.pos.x, a.pos.y)).toBeGreaterThan(meadow.radius);
  });
  it('places at an object id using that object, and stacks repeated blocks 0.25 m apart', () => {
    rig = makeRig(makeWorld('full'));
    const obj = [...rig.ctx.world.objects.values()][0];
    const [a, b, c] = [hold('block'), hold('block'), hold('block')];
    const to = { item: a.id, at: obj.id };
    rig.q.accept(rig.ctx, [{ tool: 'place_block', args: to }], tools);
    stepUntilIdle(rig.q, rig.ctx, tools, 300);
    expect(Math.hypot(a.pos.x - obj.pos.x, a.pos.y - obj.pos.y)).toBeLessThanOrEqual(0.25);
    expect(call('place_block', { item: b.id, at: obj.id }).ok).toBe(true);
    expect(call('place_block', { item: c.id, at: obj.id }).ok).toBe(true);
    expect(b.pos.h).toBeCloseTo(a.pos.h + 0.25, 6);
    expect(c.pos.h).toBeCloseTo(a.pos.h + 0.5, 6);
  });
  it('needs a held block', () => {
    const stone = hold('stone');
    expect(call('place_block', { item: stone.id, at: '3,3' }).ok).toBe(false);
    expect(call('place_block', { item: 'block#77', at: '3,3' }).message).toBe("You aren't holding that.");
  });
  it('place_block with a stone block builds it, as build does', () => {
    const { agent, world } = rig.ctx;
    const stone = hold('stone_block');
    const x = agent.pos.x + 1.125, y = agent.pos.y + 0.125;
    const cell = world.grid.index(...world.grid.cellOf(x, y, world.grid.surfaceH(x, y) + 0.1));
    rig.q.accept(rig.ctx, [{ tool: 'place_block', args: { item: stone.id, at: `${x},${y}` } }], tools);
    const lines = stepUntilIdle(rig.q, rig.ctx, tools, 10);
    expect(lines.join(' ')).toMatch(/You placed a .* block at/);
    expect(world.grid.data[cell]).toBe(B.StoneBrick);
    expect(world.cellOwner.get(cell)).toBe(agent.id);
    expect(world.items.has(stone.id)).toBe(false);
  });
  it('builds with a material named by kind, held or lying within 2 m', () => {
    const { agent, world } = rig.ctx;
    hold('plank');
    const x = agent.pos.x + 1.125, y = agent.pos.y + 0.125;
    rig.q.accept(rig.ctx, [{ tool: 'place_block', args: { item: 'plank', at: `${x},${y}` } }], tools);
    expect(stepUntilIdle(rig.q, rig.ctx, tools, 10).join(' ')).toContain('You placed a planks block');
    expect(world.cellOwner.size).toBe(1);
  });
  it('place_block with a plank from far away walks there first, then builds', () => {
    const { agent, world } = rig.ctx;
    const plank = hold('plank');
    const x = agent.pos.x + 9.125, y = agent.pos.y + 0.125;
    const cell = world.grid.index(...world.grid.cellOf(x, y, world.grid.surfaceH(x, y) + 0.1));
    rig.q.accept(rig.ctx, [{ tool: 'place_block', args: { item: plank.id, at: `${x},${y}` } }], tools);
    stepUntilIdle(rig.q, rig.ctx, tools, 60);
    expect(world.grid.data[cell]).toBe(B.Planks);
    expect(world.cellOwner.get(cell)).toBe(agent.id);
  });
  it('builds with a plank lying within reach, named by its id or by its kind', () => {
    const { agent, world } = rig.ctx;
    const lying = near('plank', 0.5);
    const log = near('log', -0.5);
    const x = agent.pos.x + 1.125, y = agent.pos.y + 0.125;
    for (const name of [lying.id, 'log']) {
      const at = name === 'log' ? `${x},${y + 0.5}` : `${x},${y}`;
      rig.q.accept(rig.ctx, [{ tool: 'place_block', args: { item: name, at } }], tools);
      expect(stepUntilIdle(rig.q, rig.ctx, tools, 10).join(' ')).toContain('You placed a');
    }
    expect(world.items.has(lying.id) || world.items.has(log.id)).toBe(false);
    expect(world.cellOwner.size).toBe(2);
  });
  it('says which things can be placed, with building on', () => {
    const stone = hold('stone');
    const words = 'Only a block can be placed, or a plank, stone block, log, dirt or sand to build with.';
    expect(call('place_block', { item: stone.id, at: '3,3' })).toEqual({ ok: false, message: words });
    const run = rig.ctx.run;
    rig.ctx.run = { ...run, world: { ...run.world, toolsOff: ['build'] } };
    expect(call('place_block', { item: stone.id, at: '3,3' }).message).toBe('Only a block can be placed.');
    const plank = hold('plank');
    expect(call('place_block', { item: plank.id, at: '3,3' }).message).toBe('Only a block can be placed.');
    rig.ctx.run = { ...run, world: { ...run.world, abilities: { ...run.world.abilities, buildCraft: false } } };
    expect(call('place_block', { item: plank.id, at: '3,3' }).message).toBe('Only a block can be placed.');
  });
  it('a held toy block is still set down as an item', () => {
    const a = hold('block');
    const { pos } = rig.ctx.agent;
    expect(call('place_block', { item: a.id, at: `${pos.x + 1},${pos.y}` }).ok).toBe(true);
    expect(a.heldBy).toBeNull();
    expect(rig.ctx.world.cellOwner.size).toBe(0);
  });
});

describe('use', () => {
  it('does nothing special in stage 1', () => {
    const stone = hold('stone');
    expect(call('use', { item: stone.id })).toEqual({ ok: true, message: 'Nothing special happens.' });
  });
});
