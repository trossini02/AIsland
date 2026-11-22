import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { dist2 } from '../shared/geometry';
import { NavGrid } from './nav';
import { separateAgents } from './separation';
import { makeWorld, withAgent } from './testing';

const NAMES = ['Red', 'Blue', 'Green', 'Yellow', 'Purple'];

function crowd(n: number, at = { x: 0, y: 0 }) {
  const w = makeWorld('flat');
  const bodies = NAMES.slice(0, n).map((name) => withAgent(w, name));
  for (const b of bodies) b.pos = { x: at.x, y: at.y, h: w.grid.standH(at.x, at.y) };
  return { w, bodies, nav: new NavGrid(w) };
}

const minGap = (bodies: { pos: { x: number; y: number } }[]) => {
  let m = Infinity;
  for (let i = 0; i < bodies.length; i++) for (let j = i + 1; j < bodies.length; j++) m = Math.min(m, dist2(bodies[i].pos, bodies[j].pos));
  return m;
};

describe('separateAgents', () => {
  it('pulls two agents standing on one spot apart, far enough that their heads and bodies do not overlap (2026-11-22 photo)', () => {
    const { w, bodies, nav } = crowd(2);
    separateAgents(w, nav);
    expect(minGap(bodies)).toBeGreaterThanOrEqual(0.7);
  });

  it('spreads five agents standing on one spot, deterministically', () => {
    const run = () => {
      const { w, bodies, nav } = crowd(5);
      separateAgents(w, nav);
      return bodies.map((b) => [b.pos.x, b.pos.y]);
    };
    const first = run();
    expect(run()).toEqual(first);
    const { w, bodies, nav } = crowd(5);
    separateAgents(w, nav);
    expect(minGap(bodies)).toBeGreaterThanOrEqual(0.7);
  });

  it('leaves agents that are already apart, dead, or in the air alone', () => {
    const { w, bodies, nav } = crowd(3);
    bodies[1].alive = false;
    bodies[2].anim = 'jump';
    const before = bodies.map((b) => ({ ...b.pos }));
    separateAgents(w, nav);
    expect(bodies[0].pos).toEqual(before[0]);
    expect(bodies[1].pos).toEqual(before[1]);
    expect(bodies[2].pos).toEqual(before[2]);
  });

  it('keeps agents on the land when they stand at the shore', () => {
    const { w, bodies, nav } = crowd(5, { x: 29.9, y: 0 });
    separateAgents(w, nav);
    for (const b of bodies) expect(w.isSea(b.pos.x, b.pos.y)).toBe(false);
  });

  it('does not throw or cross a wall when boxed in', () => {
    const w = makeWorld('flat');
    const bodies = [withAgent(w, 'Red'), withAgent(w, 'Blue')];
    const g = w.grid;
    const [ci, cj, k0] = g.cellOf(0.1, 0.1, 1);
    const i0 = ci - (ci % 2);
    const j0 = cj - (cj % 2);
    for (let j = j0 - 2; j < j0 + 4; j++) {
      for (let i = i0 - 2; i < i0 + 4; i++) {
        if (i >= i0 && i < i0 + 2 && j >= j0 && j < j0 + 2) continue;
        for (let k = k0; k < k0 + 8; k++) w.setBlock(i, j, k, B.Stone);
      }
    }
    const c = g.centerOf(i0, j0, 0);
    const mid = { x: c.x + 0.125, y: c.y + 0.125 };
    for (const b of bodies) b.pos = { x: mid.x, y: mid.y, h: 1 };
    const nav = new NavGrid(w);
    expect(() => separateAgents(w, nav)).not.toThrow();
    for (const b of bodies) {
      expect(Math.abs(b.pos.x - mid.x)).toBeLessThanOrEqual(0.25);
      expect(Math.abs(b.pos.y - mid.y)).toBeLessThanOrEqual(0.25);
    }
  });
});
