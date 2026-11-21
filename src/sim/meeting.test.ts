import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { dist2 } from '../shared/geometry';
import { NAV_CELL } from './nav';
import { MIN_GAP, separateAgents } from './separation';
import { makeWorld } from './testing';
import { makeParty, type Party, type PartyName } from './tools/party';

/**
 * Bug check 2026-11-14 F4: walks whose ways meet. Steps as the controller does (every queue, then the spreading apart,
 * then the clock), which the party's own tick leaves out.
 */
function stepAll(p: Party, seconds: number, dt = 0.1, each?: (out: Record<'Red' | 'Blue', string[]>) => void): Record<'Red' | 'Blue', string[]> {
  const out = { Red: [] as string[], Blue: [] as string[] };
  const nav = p.ctx('Red').nav;
  for (let s = 0; s < seconds - 1e-9; s += dt) {
    each?.(out);
    for (const n of ['Red', 'Blue'] as const) out[n].push(...p.q(n).step(p.ctx(n), dt, p.tools));
    separateAgents(p.world, nav);
    p.world.clock.advance(dt);
    p.world.clock.t = Math.round(p.world.clock.t * 1000) / 1000;
  }
  return out;
}

/** The centre of the walk-map cell holding (x, y): ways run through these. */
const centre = (v: number) => (Math.floor(v / NAV_CELL) + 0.5) * NAV_CELL;

function go(p: Party, n: PartyName, x: number, y: number): void {
  p.decide(n, [{ tool: 'go_to', args: { target: `${x},${y}` } }]);
}

const ARRIVED = 'go_to: You arrived at the spot.';

/** Blue in the south-east corner of a cell walled on its east, south and south-east, where it can't be pushed anywhere; Red 3 m off. */
function hemmedIn(count = 2): { p: Party; cx: number; cy: number } {
  const world = makeWorld('flat');
  const [cx, cy] = [centre(2.1), centre(0.1)];
  const g = world.grid;
  const k0 = g.cellOf(cx, cy, 1)[2];
  for (const [dx, dy] of [[0.5, 0], [0, 0.5], [0.5, 0.5]]) {
    const [i, j] = g.cellOf(cx + dx - 0.125, cy + dy - 0.125, 1);
    for (let di = 0; di < 2; di++) for (let dj = 0; dj < 2; dj++) for (let k = k0; k < k0 + 8; k++) world.setBlock(i + di, j + dj, k, B.Stone);
  }
  const p = makeParty(count, world);
  p.place('Blue', cx + 0.24, cy + 0.24);
  p.place('Red', cx - 3, cy - 3);
  return { p, cx, cy };
}

describe('walks whose ways meet (Bug check 2026-11-14 F4)', () => {
  it('two agents walking at each other along one line both get where they were going', () => {
    const p = makeParty(2);
    const y = centre(0.1);
    p.place('Red', -4.25, y);
    p.place('Blue', 3.75, y);
    go(p, 'Red', 3.75, y);
    go(p, 'Blue', -4.25, y);
    const out = stepAll(p, 20);
    expect(out.Red).toContain(ARRIVED);
    expect(out.Blue).toContain(ARRIVED);
  });

  it('two agents walking to one spot from either side both arrive', () => {
    const p = makeParty(2);
    const y = centre(0.1);
    p.place('Red', -2.75, y);
    p.place('Blue', 3.25, y);
    go(p, 'Red', 0.25, y);
    go(p, 'Blue', 0.25, y);
    const out = stepAll(p, 20);
    expect(out.Red).toContain(ARRIVED);
    expect(out.Blue).toContain(ARRIVED);
  });

  it("an agent walking at another that stands where it can't give way still arrives", () => {
    const { p, cx, cy } = hemmedIn();
    go(p, 'Red', cx + 0.1, cy + 0.1);
    const out = stepAll(p, 20);
    expect(out.Red).toContain(ARRIVED);
  });

  it('gets out though its model sends the same go_to again and again, sooner than the stuck clock runs (review M7)', () => {
    const { p, cx, cy } = hemmedIn();
    let next = 0;
    const out = stepAll(p, 30, 0.1, (o) => {
      if (o.Red.includes(ARRIVED) || p.world.t < next - 1e-9) return;
      go(p, 'Red', cx + 0.1, cy + 0.1);                             // "about 1 m left" every time: it asks again
      next = p.world.t + 2;
    });
    expect(out.Red).toContain(ARRIVED);
  });

  it('a pass still on when a walk gets there ends with it: the next walk, to a spot nearby, keeps clear of whoever is in its way (review C-2)', () => {
    const { p, cx, cy } = hemmedIn(3);
    p.place('Green', cx + 0.1, cy + 0.1 - 0.6);                   // stands on the second walk's first metre
    // "go_to Blue's spot, then go_to 2 m north of it": the first walk stalls against Blue and goes through; the second never stalls.
    p.decide('Red', [{ tool: 'go_to', args: { target: `${cx + 0.1},${cy + 0.1}` } }, { tool: 'go_to', args: { target: `${cx + 0.1},${cy + 0.1 - 2}` } }]);
    const names = ['Red', 'Blue', 'Green'] as const;
    const nav = p.ctx('Red').nav;
    let arrived = 0;
    let closest = Infinity;
    for (let s = 0; s < 30 && arrived < 2; s += 0.1) {
      const red = p.q('Red').step(p.ctx('Red'), 0.1, p.tools);
      for (const n of names.slice(1)) p.q(n).step(p.ctx(n), 0.1, p.tools);
      separateAgents(p.world, nav);
      p.world.clock.advance(0.1);
      p.world.clock.t = Math.round(p.world.clock.t * 1000) / 1000;
      if (arrived === 1) closest = Math.min(closest, dist2(p.body('Red').pos, p.body('Green').pos));
      arrived += red.filter((l) => l === ARRIVED).length;
    }
    expect(arrived).toBe(2);
    expect(closest).toBeGreaterThanOrEqual(MIN_GAP - 1e-6);
  });

  it('the same meeting always plays out the same way', () => {
    const run = () => {
      const p = makeParty(2);
      const y = centre(0.1);
      p.place('Red', -4.25, y);
      p.place('Blue', 3.75, y);
      go(p, 'Red', 3.75, y);
      go(p, 'Blue', -4.25, y);
      stepAll(p, 20);
      return [p.body('Red').pos, p.body('Blue').pos];
    };
    expect(run()).toEqual(run());
  });
});
