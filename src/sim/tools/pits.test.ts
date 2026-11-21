import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import { fullWorld } from '../../shared/config';
import type { GeneratedWorld, ItemKind } from '../../shared/entities';
import type { XY } from '../../shared/geometry';
import { CLIMB_LIMIT_M, NavGrid } from '../nav';
import { flatGenerated } from '../testing';
import { World } from '../world';
import { generateWorld } from '../worldgen';
import { ALL_TOOLS } from './index';
import { STANDING_ON_IT, TOO_DEEP, pitRefusal } from './pits';
import { executeCall } from './registry';
import { makeRig, stepUntilIdle, type Rig } from './testkit';

// Task 1.2 (Rulings LB and LL): no self-dug pits. An agent can't take the block it stands on, nor a column's top block
// whose removal would leave a body on that spot with no way out (no walk from it gets 4 m away).

// Red's pit, rebuilt from the owner's run's seed (Full 742526634, all places on). The hole's voxel column is (251, 172):
// rock, its top at h 11, on a slope rising east and south. Its 0.5 m walk-map cell also holds (250, 172) to the west.
const cfg = { ...fullWorld(742526634), places: { market: true, onsen: true, port: true } };
const HOLE: XY = { x: -1.125, y: -20.875 };
const WEST: XY = { x: -1.375, y: -20.875 };        // the other column of the hole's walk-map cell, top at 10.75
const EAST: XY = { x: -0.875, y: -20.875 };        // the next walk-map cell, top at 11.25
const NORTH: XY = { x: -1.125, y: -21.125 };       // the walk-map cell to the north (standing at 10.75), top at 10.75
const NORTH_WEST: XY = { x: -1.375, y: -21.125 };  // the same cell, top at 10.5: the lowest of the hole's 8 neighbours
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

let gen: GeneratedWorld;
beforeAll(() => { gen = generateWorld(cfg); });

/** A fresh copy of the owner's island. */
function island(): World {
  return new World(cfg, { ...gen, grid: gen.grid.clone(), objects: clone(gen.objects), items: clone(gen.items), places: clone(gen.places), spawns: clone(gen.spawns) }, 3600);
}

const floorAt = (w: World, p: XY): number => w.grid.standH(p.x, p.y);
const spot = (p: XY): string => `${p.x},${p.y}`;

function stand(rig: Rig, p: XY): void {
  rig.ctx.agent.pos = { x: p.x, y: p.y, h: floorAt(rig.ctx.world, p) };
}

function hold(rig: Rig, kind: ItemKind): void {
  const who = rig.ctx.agent;
  const it = rig.ctx.world.addItem(kind, { ...who.pos });
  it.heldBy = who.id;
  it.owner = who.id;
  who.inventory.push(it.id);
}

/** Mines (or digs) at p as a decision and steps the queue until it is done; returns the last line the agent was told. */
function mine(rig: Rig, p: XY, tool = 'mine'): string {
  const lines = rig.q.accept(rig.ctx, [{ tool, args: { at: spot(p) } }], ALL_TOOLS);
  return [...lines, ...stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 30)].at(-1)!;
}
const dig = (rig: Rig, p: XY): string => mine(rig, p, 'dig');

/** Whether a body standing on the floor at p has a way out (Ruling LL). */
const out = (rig: Rig, p: XY): boolean => rig.ctx.nav.hasWayOut(p);

/** The lowest floor of the 8 voxel columns round p. */
function lowestNeighbour(w: World, p: XY): number {
  let low = Infinity;
  for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) low = Math.min(low, floorAt(w, { x: p.x + dx * 0.25, y: p.y + dy * 0.25 }));
  return low;
}

const MINED = /^mine: You mined a (rock|stone) block at /;

describe("Red's pit (the owner's run, Full 742526634)", () => {
  let w: World;
  let rig: Rig;
  beforeEach(() => {
    w = island();
    rig = makeRig(w);
    stand(rig, { x: -1.1, y: -20.8 });
    hold(rig, 'pickaxe');
  });

  it('is the spot of the run: rock, its top at h 11, reached from spawn 0', () => {
    expect(rig.ctx.agent.pos.h).toBe(11);
    expect(w.grid.data[w.grid.index(...w.grid.cellOf(HOLE.x, HOLE.y, 10.9))]).toBe(B.Rock);
    expect(rig.ctx.nav.findPath(HOLE, w.spawns[0])!.reached).toBe(true);
  });

  it('refuses to mine the block Red stands on (he dug 13 of them and sank into a 3 m shaft), and when he steps onto it while he works', () => {
    const r = executeCall(rig.ctx, { tool: 'mine', args: { at: '-1.1,-20.8' } }, ALL_TOOLS);
    expect(r).toMatchObject({ ok: false, message: STANDING_ON_IT });      // today: "You start mining."
    expect(floorAt(w, HOLE)).toBe(11);

    stand(rig, EAST);
    rig.q.accept(rig.ctx, [{ tool: 'mine', args: { at: '-1.1,-20.8' } }], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 10);
    stand(rig, HOLE);                                                     // steps onto it while he works
    expect(stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 10)).toEqual([`mine: ${STANDING_ON_IT}`]);
    expect(floorAt(w, HOLE)).toBe(11);
  });

  it('refuses to deepen a hole beside you past what a body could climb out of', () => {
    // Red stands on the column to the north-west, in the next walk-map cell: low enough that the block which would trap
    // is still within his reach (2 m below his feet). Each mine takes one block of the hole's column; every one goes
    // through while a body at its new floor still has a way out, and so does Red.
    stand(rig, NORTH_WEST);
    const floors: number[] = [];
    let last = '';
    for (let n = 0; n < 20; n++) {
      last = mine(rig, HOLE);
      if (!MINED.test(last)) break;
      floors.push(floorAt(w, HOLE));
      expect(out(rig, HOLE), `a body at ${floorAt(w, HOLE)}`).toBe(true);
      expect(out(rig, rig.ctx.agent.pos), 'Red').toBe(true);
    }
    expect(floors).toEqual([10.75, 10.5, 10.25, 10, 9.75, 9.5, 9.25, 9, 8.75]);
    expect(last).toBe(`mine: ${TOO_DEEP}`);
    // The block refused would have left the floor at 8.5: no deeper than the climb limit below the lowest of its 8 neighbours.
    expect(lowestNeighbour(w, HOLE) - (floorAt(w, HOLE) - 0.25)).toBeLessThanOrEqual(CLIMB_LIMIT_M);
  });

  it('a refused mine leaves the block, the walk map and the record of changes as they were', () => {
    stand(rig, NORTH_WEST);
    for (let n = 0; n < 9; n++) expect(mine(rig, HOLE)).toMatch(MINED);
    const cell = w.grid.index(...w.grid.cellOf(HOLE.x, HOLE.y, 8.6));
    const before = { b: w.grid.data[cell], height: rig.ctx.nav.heightAt(HOLE.x, HOLE.y), path: rig.ctx.nav.findPath(HOLE, w.spawns[0]) };
    const changes = { count: w.blockChanges, edits: w.edits.size };
    expect(executeCall(rig.ctx, { tool: 'mine', args: { at: spot(HOLE) } }, ALL_TOOLS)).toEqual({ ok: false, message: TOO_DEEP });
    expect(w.grid.data[cell]).toBe(before.b);
    expect(rig.ctx.nav.heightAt(HOLE.x, HOLE.y)).toBe(before.height);
    expect(rig.ctx.nav.findPath(HOLE, w.spawns[0])).toEqual(before.path);
    expect({ count: w.blockChanges, edits: w.edits.size }).toEqual(changes);
    expect(floorAt(w, HOLE)).toBe(8.75);
  });

  it("a block that isn't its column's floor gets no reachability check, even where the floor already has no way out", () => {
    stand(rig, NORTH_WEST);
    for (let n = 0; n < 9; n++) expect(mine(rig, HOLE)).toMatch(MINED);
    const at = (h: number) => w.grid.index(...w.grid.cellOf(HOLE.x, HOLE.y, h));
    w.grid.data[at(8.6)] = B.Air;                                           // one block deeper by hand: a body there is trapped
    rig.ctx.nav.rebuildAround(HOLE.x, HOLE.y);
    expect(out(rig, HOLE)).toBe(false);
    expect(pitRefusal(rig.ctx, at(8.4))).toEqual({ ok: false, message: TOO_DEEP });         // the floor
    expect(pitRefusal(rig.ctx, at(8.1))).toBeNull();                                        // the block under it
  });

  it('checks again when the time is up: a rim built higher meanwhile makes the same block too deep', () => {
    stand(rig, NORTH_WEST);
    for (let n = 0; n < 8; n++) expect(mine(rig, HOLE)).toMatch(MINED);
    expect(floorAt(w, HOLE)).toBe(9);
    rig.q.accept(rig.ctx, [{ tool: 'mine', args: { at: spot(HOLE) } }], ALL_TOOLS);
    stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 10);
    for (const p of [NORTH, WEST]) {                                      // someone puts a block on both low sides of the rim
      const [i, j] = w.grid.cellOf(p.x, p.y, 0);
      w.setBlock(i, j, Math.round((floorAt(w, p) - w.grid.dims.h0) / 0.25), B.Rock);
      rig.ctx.nav.rebuildAround(p.x, p.y);
    }
    expect(stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 10)).toEqual([`mine: ${TOO_DEEP}`]);
    expect(floorAt(w, HOLE)).toBe(9);
  });

  it('refuses the second column of a 2-wide shaft that would trap', () => {
    // Red works the hole's column and the one west of it in turn, standing in one while he mines the other: the rule
    // "more than the climb limit below every neighbour" never fires here, as each column has the other 0.25 m away.
    const cols = [HOLE, WEST];
    const log: string[] = [];
    let last = '';
    for (let n = 0; n < 40; n++) {
      const [dug, on] = [cols[n % 2], cols[(n + 1) % 2]];
      stand(rig, on);
      last = mine(rig, dug);
      if (!MINED.test(last)) break;
      log.push(`${n % 2 ? 'W' : 'H'} ${floorAt(w, dug)}`);
      expect(out(rig, dug), `a body at ${log.at(-1)}`).toBe(true);
      expect(out(rig, rig.ctx.agent.pos), 'Red').toBe(true);
    }
    expect(log.at(-1)).toBe('H 8.75');
    expect(floorAt(w, WEST)).toBe(8.75);
    expect(last).toBe(`mine: ${TOO_DEEP}`);                                // the west column, 8.75 -> 8.5
    expect(floorAt(w, HOLE) - (floorAt(w, WEST) - 0.25)).toBe(0.25);        // the literal rule would have let it go
  });

  it('still lets you dig a block beside you that leaves a climbable step', () => {
    expect(mine(rig, EAST)).toMatch(MINED);
    expect(floorAt(w, EAST)).toBe(11);
    expect(out(rig, EAST)).toBe(true);
  });

  it('allows three blocks down beside you in the same walk-map cell', () => {
    // Red and the dug column share one 0.5 m cell: the 0.75 m hole is fine.
    for (let n = 0; n < 3; n++) expect(mine(rig, WEST)).toMatch(MINED);
    expect(floorAt(w, WEST)).toBe(10);
    expect(out(rig, WEST)).toBe(true);
  });
});


/** A flat grass square with its top at h 5, so a hole stays above the sea; spawn 0 at (0, 0). */
function flat(): { w: World; nav: NavGrid } {
  const w = new World(fullWorld(1), flatGenerated(60, 5), 3600);
  return { w, nav: new NavGrid(w) };
}

/** Takes the top `n` blocks of the column at p straight from the grid, and rebuilds the walk map round it. */
function carve(w: World, nav: NavGrid, p: XY, n: number): void {
  const [i, j] = w.grid.cellOf(p.x, p.y, 0);
  for (let m = 0; m < n; m++) w.grid.set(i, j, Math.round((w.grid.standH(p.x, p.y) - w.grid.dims.h0) / 0.25) - 1, B.Air);
  nav.rebuildAround(p.x, p.y);
}

/** A stone wall one voxel thick and 3 m high (too high to climb) round the square [x0, x1] × [y0, y1] on the flat ground. */
function walls(w: World, x0: number, y0: number, x1: number, y1: number): void {
  const [i0, j0] = w.grid.cellOf(x0, y0, 0);
  const [i1, j1] = w.grid.cellOf(x1, y1, 0);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      if (i !== i0 && i !== i1 && j !== j0 && j !== j1) continue;
      for (let k = 32; k < 44; k++) w.grid.set(i, j, k, B.Stone);
    }
  }
}

describe('hasWayOut (Ruling LL)', () => {
  const A: XY = { x: 10.125, y: 10.125 };          // the first column of a walk-map cell
  const B2: XY = { x: 10.375, y: 10.125 };         // the column beside it in the same cell
  const C: XY = { x: 10.625, y: 10.125 };          // the next cell's first column

  it('a 2 m hole gets out, a 2.25 m one does not', () => {
    const { w, nav } = flat();
    carve(w, nav, A, 8);
    expect(w.grid.standH(A.x, A.y)).toBe(3);
    expect(nav.hasWayOut(A)).toBe(true);
    carve(w, nav, A, 1);
    expect(nav.hasWayOut(A)).toBe(false);
  });

  it('the same for a hole 2 columns wide, in one walk-map cell or across two', () => {
    for (const pair of [[A, B2], [B2, C]]) {
      const { w, nav } = flat();
      for (const p of pair) carve(w, nav, p, 8);
      for (const p of pair) expect(nav.hasWayOut(p)).toBe(true);
      for (const p of pair) carve(w, nav, p, 1);
      for (const p of pair) expect(nav.hasWayOut(p)).toBe(false);
    }
  });

  it('is local: a walled yard 10 m across has a way out, a walled pit 3 m across has none, wherever spawn 0 is', () => {
    const { w } = flat();
    walls(w, 10, 10, 20, 20);
    walls(w, -20, -20, -17, -17);
    const nav = new NavGrid(w);
    expect(nav.findPath({ x: 15.1, y: 15.1 }, w.spawns[0])!.reached).toBe(false);
    expect(nav.hasWayOut({ x: 15.1, y: 15.1 })).toBe(true);
    expect(nav.hasWayOut({ x: -18.4, y: -18.4 })).toBe(false);
    expect(nav.hasWayOut({ x: 0.1, y: 0.1 })).toBe(true);
  });
});

describe('the pit check has no anchor (Ruling LL)', () => {
  it('refuses a trap dug within 2 m of spawn 0', () => {
    const { w } = flat();
    const rig = makeRig(w);                                               // Red on spawn 0, at (0, 0)
    const hole: XY = { x: 1.125, y: 0.125 };
    expect(Math.hypot(hole.x - w.spawns[0].x, hole.y - w.spawns[0].y)).toBeLessThan(2);
    carve(w, rig.ctx.nav, hole, 8);                                       // 2 m deep: a body there still gets out
    expect(rig.ctx.nav.hasWayOut(hole)).toBe(true);
    // The next block is out of Red's reach as well, but the pit check comes first (Ruling LC let this one through).
    expect(executeCall(rig.ctx, { tool: 'dig', args: { at: spot(hole) } }, ALL_TOOLS)).toEqual({ ok: false, message: TOO_DEEP });
    expect(w.grid.standH(hole.x, hole.y)).toBe(3);
  });

  it("allows a shallow dig on a spot that can't reach spawn 0 but can walk 4 m away", () => {
    const { w } = flat();
    walls(w, 10, 10, 20, 20);                                             // a walled yard, nowhere near spawn 0
    const rig = makeRig(w);
    stand(rig, { x: 15.1, y: 15.1 });
    const beside: XY = { x: 15.375, y: 15.125 };
    expect(rig.ctx.nav.findPath(beside, w.spawns[0])!.reached).toBe(false);
    expect(dig(rig, beside)).toMatch(/^dig: You dug up a grass block at /);
    expect(w.grid.standH(beside.x, beside.y)).toBe(4.75);
  });
});
