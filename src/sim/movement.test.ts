import { describe, expect, it } from 'vitest';
import type { AgentBody } from '../shared/entities';
import type { PathResult } from './nav';
import { type Activity, GRAVITY, JUMP_V, SPEED, speedMultiplier, stepAgent } from './movement';
import { makeWorld, withAgent } from './testing';
import type { World } from './world';

const straightPath = (x0: number, x1: number, h = 1): PathResult => ({
  points: [{ x: x0, y: 0, h }, { x: x1, y: 0, h }], modes: ['walk'], reached: true, lengthM: Math.abs(x1 - x0),
});

/** Steps until the activity is done; returns the elapsed time and the last outcome. */
function runActivity(w: World, a: AgentBody, act: Activity, dt: number, each?: () => void): { t: number; outcome: string | null } {
  for (let n = 1; n <= 600 / dt; n++) {
    const r = stepAgent(w, a, act, dt);
    w.clock.advance(dt);
    each?.();
    if (r.done) return { t: n * dt, outcome: r.outcome };
  }
  throw new Error('the activity never finished');
}

describe('movement', () => {
  it('walking 10 m on flat ground takes about 7.14 s at dt 0.1', () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    const act: Activity = { kind: 'walk', path: straightPath(0, 10), idx: 1, run: false, goal: 'the spot', then: null };
    let anim = a.anim;
    const { t, outcome } = runActivity(w, a, act, 0.1, () => { if (a.anim !== 'idle') anim = a.anim; });
    expect(t).toBeGreaterThan(7.14 - 0.2);
    expect(t).toBeLessThan(7.14 + 0.2);
    expect(a.pos).toMatchObject({ x: expect.closeTo(10, 6), y: 0, h: 1 });
    expect(anim).toBe('walk');
    expect(a.anim).toBe('idle');
    expect(outcome).toBe('You arrived at the spot.');
    expect(a.facing).toBeCloseTo(90, 6);
  });

  it('a walk with no way to go ends at once, even when its spot stands above the floor (a split start, Task 3.2)', () => {
    // As the walk map gives it to a body standing beside a stool in one nav cell (a small house's): the start and the end
    // are the body's own spot, at the cell's height, 0.5 m above the floor the body stands on. It used to never end.
    const w = makeWorld('flat'); const a = withAgent(w);
    const p = { x: a.pos.x, y: a.pos.y, h: a.pos.h + 0.5 };
    const path: PathResult = { points: [p, { ...p, x: p.x + 1e-9, h: p.h - 5e-10 }], modes: ['walk'], reached: true, lengthM: 0 };
    const act: Activity = { kind: 'walk', path, idx: 1, run: false, goal: 'the home 2', then: null };
    expect(stepAgent(w, a, act, 0.1)).toEqual({ done: true, outcome: 'You arrived at the home 2.' });
    expect(a.pos.h).toBe(1);
  });

  it('a climb leg straight up or down, with no length across, ends after its height at climbing speed (H1)', () => {
    for (const dh of [2, -2]) {
      const w = makeWorld('flat'); const a = withAgent(w);
      const from = { ...a.pos };
      const path: PathResult = { points: [from, { ...from, h: from.h + dh }], modes: ['climb'], reached: true, lengthM: 2 };
      const act: Activity = { kind: 'walk', path, idx: 1, run: false, goal: 'the top', then: null };
      let half = NaN;
      const { t, outcome } = runActivity(w, a, act, 0.1, () => { if (Number.isNaN(half) && w.clock.t >= 2 - 1e-9) half = a.pos.h; });
      expect(outcome, `dh ${dh}`).toBe('You arrived at the top.');
      expect(Math.abs(t - 2 / SPEED.climb), `dh ${dh}`).toBeLessThanOrEqual(0.1 + 1e-9);   // to within a step
      expect(half, `half-way, dh ${dh}`).toBeCloseTo(from.h + dh / 2, 6);   // it climbs at its speed all the way
    }
  });

  it('walking sets the body velocity so a throw on the move inherits it', () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    const act: Activity = { kind: 'walk', path: straightPath(0, 10), idx: 1, run: false, goal: 'the spot', then: null };
    stepAgent(w, a, act, 0.1);
    expect(a.vel.x).toBeCloseTo(SPEED.walk, 6);
    expect(a.vel.y).toBeCloseTo(0, 6);
  });

  it('runs at 3.5 m/s, but not while carrying the big rock', () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    const run: Activity = { kind: 'walk', path: straightPath(0, 7), idx: 1, run: true, goal: 'the spot', then: null };
    expect(Math.abs(runActivity(w, a, run, 0.05).t - 7 / SPEED.run)).toBeLessThan(0.1);

    const rock = w.addItem('big_rock', { ...a.pos });
    rock.heldBy = a.id; a.inventory.push(rock.id);
    const heavy: Activity = { kind: 'walk', path: straightPath(7, 13), idx: 1, run: true, goal: 'the spot', then: null };
    let anim = a.anim;
    const heavyT = runActivity(w, a, heavy, 0.05, () => { if (a.anim !== 'idle') anim = a.anim; }).t;
    expect(Math.abs(heavyT - 6 / SPEED.carryHeavy)).toBeLessThan(0.1);
    expect(anim).toBe('carry');
    expect(speedMultiplier(w, a)).toBe(1);
  });

  it('a jump peaks at about 0.815 m and lands after about 0.82 s', () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    let apex = 0;
    const { t, outcome } = runActivity(w, a, { kind: 'jump', startedT: w.t }, 0.01, () => { apex = Math.max(apex, a.pos.h - 1); });
    expect(apex).toBeGreaterThan(0.815 - 0.05);
    expect(apex).toBeLessThan(0.815 + 0.05);
    expect(t).toBeGreaterThan(0.82 - 0.05);
    expect(t).toBeLessThan(0.82 + 0.05);
    expect(a.pos.h).toBe(1);
    expect(a.vel.h).toBe(0);
    expect(a.anim).toBe('idle');
    expect(outcome).toBe('You jumped.');
    expect(JUMP_V ** 2 / (2 * GRAVITY)).toBeCloseTo(0.815, 3);
  });

  it('keeps a.vel.h up to date during a jump, also at dt 0.1', () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    const act: Activity = { kind: 'jump', startedT: w.t };
    stepAgent(w, a, act, 0.1);
    expect(a.vel.h).toBeCloseTo(JUMP_V - GRAVITY * 0.1, 6);
    expect(a.pos.h).toBeCloseTo(1 + JUMP_V * 0.1 - GRAVITY * 0.005, 6);
    expect(a.anim).toBe('jump');
  });

  it('a walk started mid-jump finishes the fall first', () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    stepAgent(w, a, { kind: 'jump', startedT: w.t }, 0.1);
    const walk: Activity = { kind: 'walk', path: straightPath(0, 3, 1), idx: 1, run: false, goal: 'the spot', then: null };
    runActivity(w, a, walk, 0.05);
    expect(a.pos).toMatchObject({ x: expect.closeTo(3, 6), h: 1 });
    expect(a.vel.h).toBe(0);
  });

  it('wait and timed activities finish at untilT', () => {
    const w = makeWorld('flat'); const a = withAgent(w);
    expect(runActivity(w, a, { kind: 'wait', untilT: 2 }, 0.1).t).toBeCloseTo(2, 6);
    const timed: Activity = { kind: 'timed', untilT: w.t + 1, label: 'writing', anim: 'idle', finish: () => 'Done writing.' };
    const r = runActivity(w, a, timed, 0.1);
    expect(r.t).toBeCloseTo(1, 6);
    expect(r.outcome).toBe('Done writing.');
    expect(stepAgent(w, a, null, 0.1)).toEqual({ done: true, outcome: null });
  });
});
