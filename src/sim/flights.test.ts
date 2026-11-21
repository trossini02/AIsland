import { describe, expect, it } from 'vitest';
import { FlightTracker } from './flights';
import { makeWorld, withAgent } from './testing';
import { RecordBook } from './tools/registry';
import type { World } from './world';

/** Steps until nothing is in the air; returns the outcome lines. */
function flyAll(world: World, t: FlightTracker): string[] {
  const out: string[] = [];
  for (let s = 0; s < 60 && t.flying > 0; s += 0.05) {
    out.push(...t.step({ world, emit: () => {}, records: new RecordBook() }, 0.05).map((o) => o.text));
    world.clock.advance(0.05);
  }
  return out;
}

describe('FlightTracker', () => {
  it('serializes and restores flights in the air', () => {
    const world = makeWorld('flat');
    const red = withAgent(world, 'Red');
    const stone = world.addItem('stone', red.pos);
    const a = new FlightTracker();
    a.start(stone, red, { bearing: 90, elevation: 45, strength: 0.5 }, 0);
    const state = JSON.parse(JSON.stringify(a.serialize()));
    const b = new FlightTracker();
    b.restore(state);
    expect(b.has(stone.id)).toBe(true);
    expect(b.flying).toBe(1);
    expect(b.serialize()).toEqual(a.serialize());
  });

  it('a flight whose thrower died still lands, and nobody is told', () => {
    const world = makeWorld('flat');
    const red = withAgent(world, 'Red');
    const ball = world.addItem('ball', red.pos);
    const t = new FlightTracker();
    t.start(ball, red, { bearing: 90, elevation: 45, strength: 0.5 }, 0);
    t.detach(red.id);
    expect(flyAll(world, t)).toEqual([]);
    expect(t.flying).toBe(0);
    expect(ball.vel).toBeNull();
  });

  it('a new life starts every catch streak again', () => {
    const world = makeWorld('flat');
    const red = withAgent(world, 'Red');
    const t = new FlightTracker();
    t.restore({ flights: [], streaks: [['agent-1', 3]] });
    t.newLife(true);
    const ball = world.addItem('ball', red.pos);
    t.start(ball, red, { bearing: 0, elevation: 90, strength: 1 }, 0);
    expect(flyAll(world, t)).toEqual(['You caught ball#1 (1 in a row).']);
  });

  it('on a kept island, a new life keeps things flying but tells the thrower nothing', () => {
    const world = makeWorld('flat');
    const red = withAgent(world, 'Red');
    const t = new FlightTracker();
    const stone = world.addItem('stone', red.pos);
    t.start(stone, red, { bearing: 90, elevation: 45, strength: 0.5 }, 0);
    t.newLife(true);
    expect(t.flying).toBe(1);
    expect(flyAll(world, t)).toEqual([]);
    expect(t.flying).toBe(0);
    expect(stone.vel).toBeNull();
    expect(stone.pos.x).toBeGreaterThan(red.pos.x + 3);
  });

  it('on a new island, a new life drops everything in the air', () => {
    const world = makeWorld('flat');
    const red = withAgent(world, 'Red');
    const t = new FlightTracker();
    t.start(world.addItem('stone', red.pos), red, { bearing: 90, elevation: 45, strength: 0.5 }, 0);
    t.newLife(false);
    expect(t.flying).toBe(0);
  });
});
