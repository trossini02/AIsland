import { describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import { fullWorld } from '../../shared/config';
import type { AgentBody } from '../../shared/entities';
import { dist2, type XY } from '../../shared/geometry';
import { flatGenerated, withAgent } from '../testing';
import { World } from '../world';
import { NO_BARE_ROCK, mineableNear } from './mineTarget';
import { TOO_DEEP, pitRefusal } from './pits';
import { makeRig, type Rig } from './testkit';
import { centreOf } from './vandal';

// Task 1.5 (Review Focus 3): which block "mine at <place>" takes, and "mine at x,y" beside a spot with no stone on top. It
// must never take a built, public or furniture block, a block someone stands on, or one whose removal would trap anyone.

/** The first layer on the grass of flatGenerated(60, 5), whose top is at 5 m. */
const ON = 32;

function rigOn(): Rig {
  return makeRig(new World(fullWorld(1), { ...flatGenerated(60, 5), structures: new Set<number>() }, 3600));
}

/** Puts block `b` at (x, y) in layer k (by `owner`, or nobody's) and mends the walk map there; returns its cell. */
function put(rig: Rig, x: number, y: number, b: number, k = ON, owner?: AgentBody): number {
  const w = rig.ctx.world;
  const [i, j] = w.grid.cellOf(x, y, 0);
  w.setBlock(i, j, k, b, owner?.id);
  rig.ctx.nav.rebuildAround(x, y);
  return w.grid.index(i, j, k);
}

/** Stands an agent on top of whatever is at (x, y). */
function standOn(rig: Rig, a: AgentBody, x: number, y: number): void {
  a.pos = { x, y, h: rig.ctx.world.grid.standH(x, y) };
}

const near = (rig: Rig, at: XY, r: number, natureOnly: boolean) => mineableNear(rig.ctx, at, r, natureOnly);

describe('mineableNear (Task 1.5)', () => {
  it('takes the bare stone nearest the agent, and a stand on the walk map, nearest the agent, from which it is in reach', () => {
    const rig = rigOn();
    const red = rig.ctx.agent;
    const first = put(rig, 2.125, 0.125, B.Stone);
    put(rig, 4.125, 0.125, B.Stone);
    const got = near(rig, { x: 3, y: 0 }, 3, true)!;
    expect(got.cell).toBe(first);
    const c = centreOf(rig.ctx.world, first);
    expect(dist2(got.stand, c)).toBeLessThanOrEqual(2);
    expect(got.stand.h).toBe(rig.ctx.nav.heightAt(got.stand.x, got.stand.y));
    expect(c.h).toBeGreaterThanOrEqual(got.stand.h - 2);
    expect(c.h).toBeLessThanOrEqual(got.stand.h + 2.25);
    expect(dist2(got.stand, red.pos)).toBeCloseTo(Math.SQRT2 / 4, 6);  // Red at (0, 0): the walk-map cell beside it
  });

  // H1 fix round (review half 1, Minor 4): a sleeper in a bed walks from where it gets up (walkFrom), so the block nearest
  // that spot is the nearest, not the one nearest the bed it lies in.
  it('for a sleeper in a bed, takes the bare stone nearest where it gets up', () => {
    const rig = rigOn();
    const red = rig.ctx.agent;
    const byBed = put(rig, -1.875, 0.125, B.Stone);                       // 2 m from where it lies, 6 m from where it gets up
    const byGetUp = put(rig, 5.875, 0.125, B.Stone);                      // 6 m from where it lies, 2 m from where it gets up
    red.pos = { x: 0, y: 0, h: rig.ctx.world.grid.standH(0, 0) };
    expect(near(rig, { x: 2, y: 0 }, 6, true)!.cell).toBe(byBed);        // awake: the nearer to it
    red.sleep = { startT: 0, untilT: 1e9, kind: 'night', bed: 'bed#1', getUpAt: { x: 4, y: 0, h: rig.ctx.world.grid.standH(4, 0) } };
    expect(near(rig, { x: 2, y: 0 }, 6, true)!.cell).toBe(byGetUp);
  });

  it('between two as near to the agent, takes the one nearer the spot asked about', () => {
    const rig = rigOn();
    const south = put(rig, 0.125, 2.125, B.Stone);
    const north = put(rig, 0.125, -2.125, B.Stone);
    expect(near(rig, { x: 0, y: -3 }, 6, true)!.cell).toBe(north);
    expect(near(rig, { x: 0, y: 3 }, 6, true)!.cell).toBe(south);
  });

  it('passes over stone with no open side, stone under water and stone below the sea, and looks only within the radius', () => {
    const rig = rigOn();
    const w = rig.ctx.world;
    put(rig, 1.125, 0.125, B.Stone, 20);                                  // inside the ground
    put(rig, 1.625, 0.125, B.Stone);
    put(rig, 1.625, 0.125, B.Water, ON + 1);                              // under water
    const [i, j] = w.grid.cellOf(2.125, 0.125, 0);
    for (let k = 3; k < ON; k++) w.grid.set(i, j, k, B.Air);             // a shaft to the third layer, under the sea
    w.grid.set(i, j, 2, B.Stone);
    rig.ctx.nav.rebuildAround(2.125, 0.125);
    const bare = put(rig, 3.125, 0.125, B.Stone);
    const far = put(rig, 0.125, 9.125, B.Stone);
    expect(near(rig, { x: 2, y: 0 }, 1.5, true)!.cell).toBe(bare);
    expect(near(rig, { x: 0, y: 9 }, 1, true)!.cell).toBe(far);
    expect(near(rig, { x: -6, y: 0 }, 3, true)).toBeNull();
  });

  it("in a place, never a built, public or furniture block, one someone stands on, or the agent's own floor; else the agent's own built ones too (Ruling LP)", () => {
    const rig = rigOn();
    const w = rig.ctx.world;
    const red = rig.ctx.agent;
    const blue = withAgent(w, 'Blue');
    put(rig, 0.125, 0.125, B.Stone);
    standOn(rig, red, 0.125, 0.125);                                     // Red's own floor
    const built = put(rig, 0.625, 0.125, B.StoneBrick, ON, blue);        // Blue built it
    const pub = put(rig, 1.125, 0.125, B.Stone);
    (w.structures as Set<number>).add(pub);                              // part of a public building
    const furniture = put(rig, 1.625, 0.125, B.Stone);
    w.addObject('table', 'table', { ...centreOf(w, furniture), h: 5.25 }, 0.5, { cells: [furniture] });
    put(rig, 2.125, 0.125, B.Stone);
    standOn(rig, blue, 2.125, 0.125);                                    // Blue stands on it
    const reds = put(rig, 3.125, 0.125, B.StoneBrick, ON, red);          // Red built it
    const wild = put(rig, 4.125, 0.125, B.Stone);
    expect(near(rig, { x: 2, y: 0 }, 3, true)!.cell).toBe(wild);
    expect(near(rig, { x: 2, y: 0 }, 3, false)!.cell).toBe(reds);        // beside a spot named: nature's or one's own only
    w.setBlock(...w.grid.fromIndex(reds), B.Air);
    expect(near(rig, { x: 2, y: 0 }, 3, false)!.cell).toBe(wild);
    for (const c of [built, pub, furniture]) expect(w.grid.data[c]).not.toBe(B.Air);
  });

  it("prefers a block that isn't its column's floor when one is about as near, so no dip is dug in the ground (MINOR 2)", () => {
    for (const [x, wall] of [[2.625, true], [3.625, false]] as const) {
      const rig = rigOn();
      const floor = put(rig, 2.125, 0.125, B.Stone, ON - 1);               // the ground's top block: its column's floor
      const side = put(rig, x, 0.125, B.Stone);
      put(rig, x, 0.125, B.Planks, ON + 1);                                // with a plank on it, its column's floor is the plank
      expect(near(rig, { x: 3, y: 0 }, 3, true)!.cell).toBe(wall ? side : floor);   // 0.5 m farther: the side one; 1.5 m: the floor
    }
  });

  it('passes over a floor whose removal would leave a hole nobody could climb out of (pitRefusal, Ruling LL)', () => {
    const rig = rigOn();
    const w = rig.ctx.world;
    const trap = put(rig, 2.125, 0.125, B.Stone, ON - 1);                 // the floor of a spot walled 2 m high all round
    const [i, j] = w.grid.cellOf(2.125, 0.125, 0);
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      for (let k = ON; k < ON + 8; k++) w.grid.set(i + di, j + dj, k, B.Planks);
    }
    rig.ctx.nav.rebuildAround(2.125, 0.125);
    const good = put(rig, 6.125, 0.125, B.Stone);
    expect(pitRefusal(rig.ctx, trap)).toEqual({ ok: false, message: TOO_DEEP });
    expect(near(rig, { x: 4, y: 0 }, 3, true)!.cell).toBe(good);
    expect(w.grid.data[trap]).toBe(B.Stone);
  });

  it('checks at most 30 candidates', () => {
    for (const n of [29, 30]) {
      const rig = rigOn();
      const w = rig.ctx.world;
      const cells = Array.from({ length: n }, (_, m) => put(rig, 0.625 + 0.25 * m, 0.125, B.Stone));
      w.addObject('table', 'table', { x: 4, y: 0.125, h: 5.25 }, 4, { cells });   // all of them a table's
      const good = put(rig, 0.125, 9.125, B.Stone);
      const got = near(rig, { x: 0, y: 4 }, 10, false);
      if (n === 29) expect(got!.cell).toBe(good);
      else expect(got).toBeNull();
    }
  });

  it('needs somewhere to stand: not water, and on the walk from the agent', () => {
    const rig = rigOn();
    const w = rig.ctx.world;
    const pool = { x: 10.125, y: 0.125 };
    const [pi, pj] = w.grid.cellOf(pool.x, pool.y, 0);
    for (let dj = -12; dj <= 12; dj++) for (let di = -12; di <= 12; di++) for (let k = 28; k < ON; k++) w.grid.set(pi + di, pj + dj, k, B.Water);
    for (let k = 28; k <= ON; k++) w.grid.set(pi, pj, k, B.Stone);       // a stone pillar standing out of a 6 m pool
    rig.ctx.nav.rebuild();
    expect(near(rig, pool, 3, true)).toBeNull();
    const dry = { x: pool.x + 1.125, y: pool.y + 0.125 };                 // the centre of one walk-map cell of grass in the pool, swum to
    const [di, dj] = w.grid.cellOf(dry.x, dry.y, 0);
    for (const [a, b] of [[0, 0], [-1, 0], [0, -1], [-1, -1]]) for (let k = 28; k < ON; k++) w.grid.set(di + a, dj + b, k, B.Grass);
    rig.ctx.nav.rebuild();
    const got = near(rig, pool, 3, true)!;
    expect(got.cell).toBe(w.grid.index(pi, pj, ON));
    expect(got.stand).toEqual({ x: dry.x, y: dry.y, h: 5 });
    const yard = { x: -10.125, y: 0.125 };
    const [yi, yj] = w.grid.cellOf(yard.x, yard.y, 0);
    for (let d = -20; d <= 20; d++) {
      for (let k = ON; k < ON + 12; k++) {                                // a wall 3 m high round a 10 m yard
        for (const [i, j] of [[yi + d, yj - 20], [yi + d, yj + 20], [yi - 20, yj + d], [yi + 20, yj + d]]) w.grid.set(i, j, k, B.Planks);
      }
    }
    w.grid.set(yi, yj, ON, B.Stone);
    rig.ctx.nav.rebuild();
    expect(near(rig, yard, 3, true)).toBeNull();
    rig.ctx.agent.pos = { x: yard.x + 1, y: yard.y, h: 5 };               // from inside the yard it is found
    expect(near(rig, yard, 3, true)!.cell).toBe(w.grid.index(yi, yj, ON));
  });

  it('searches at most 4 failed walks for a block and 12 for a search (MINOR 8)', () => {
    const rig = rigOn();
    const w = rig.ctx.world;
    const yard = { x: -10.125, y: 0.125 };
    const [yi, yj] = w.grid.cellOf(yard.x, yard.y, 0);
    for (let d = -20; d <= 20; d++) {
      for (let k = ON; k < ON + 12; k++) {                                // a wall 3 m high round a 10 m yard
        for (const [i, j] of [[yi + d, yj - 20], [yi + d, yj + 20], [yi - 20, yj + d], [yi + 20, yj + d]]) w.grid.set(i, j, k, B.Planks);
      }
    }
    for (const [di, dj] of [[0, 0], [-12, -12], [12, -12], [-12, 12], [12, 12]]) w.grid.set(yi + di, yj + dj, ON, B.Stone);   // 5 stones, 3 m apart
    rig.ctx.nav.rebuild();
    const nav = rig.ctx.nav;
    const walks: boolean[] = [];
    const findPath = nav.findPath.bind(nav);
    nav.findPath = (from, to, within) => { const p = findPath(from, to, within); walks.push(p?.reached ?? false); return p; };
    expect(mineableNear(rig.ctx, yard, 5, true)).toBeNull();               // Red is outside: every walk in fails
    expect(walks.length).toBe(12);
    expect(walks.every((ok) => !ok)).toBe(true);
    walks.length = 0;
    expect(mineableNear(rig.ctx, { x: yard.x - 3, y: yard.y - 3 }, 0.2, true)).toBeNull();   // one stone: 4 at most
    expect(walks.length).toBe(4);
  });

  it('says plainly when there is none', () => {
    expect(NO_BARE_ROCK(3, 'the cave')).toBe("There's no bare stone or rock within 3 m of the cave.");
  });
});
