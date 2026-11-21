import { beforeAll, describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { bigWorld, defaultAgent, fullWorld, type WorldConfig } from '../shared/config';
import type { GeneratedWorld } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import type { Pos, XY } from '../shared/geometry';
import { ActionQueue } from './actionQueue';
import { Homes, homeArea, homeRect, inRect } from './law/homes';
import { Police } from './law/police';
import { NavGrid, TRAP, WAY_OUT } from './nav';
import { RESCUE, RESCUED_TEXT, StuckWatch } from './rescue';
import { Sightings } from './sightings';
import { flatGenerated } from './testing';
import { ALL_TOOLS } from './tools/index';
import type { ToolContext } from './tools/registry';
import { makeRig, stepUntilIdle, type Rig } from './tools/testkit';
import { CELL } from './voxels';
import { World } from './world';
import { generateWorld } from './worldgen';

// Task 1.3 (Rulings LL, LM): an agent that is trapped (every cell a walk from it reaches fits in a box under 6 m both ways)
// is lifted to the nearest open spot after 3 failed walks in a row, or after an island hour of being trapped while it
// keeps trying to walk.

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const copyOf = (cfg: WorldConfig, gen: GeneratedWorld): World =>
  new World(cfg, { ...gen, grid: gen.grid.clone(), objects: clone(gen.objects), items: clone(gen.items), places: clone(gen.places), spawns: clone(gen.spawns) }, 3600);

/** A flat grass square with its top at h 5, so a hole stays above the sea; spawn 0 at (0, 0). Its island hour is 150 s. */
const flat = (): World => new World(fullWorld(1), flatGenerated(60, 5), 3600);
const HOUR = 3600 / 24;

const rescues = (rig: Rig) => rig.events.filter((e): e is Extract<RunEvent, { type: 'rescue' }> => e.type === 'rescue');

/** Puts the rig's agent on the floor at p, with a fresh watch; returns the watch. */
function place(rig: Rig, p: XY): StuckWatch {
  rig.ctx.agent.pos = { x: p.x, y: p.y, h: rig.ctx.world.grid.standH(p.x, p.y) };
  rig.ctx.agent.vel = { x: 0, y: 0, h: 0 };
  rig.events.length = 0;
  rig.q = new ActionQueue();
  const watch = new StuckWatch();
  rig.ctx.sys.stuck = watch;
  return watch;
}

/** Calls walkFailed n times; returns what the last call said. */
function fail(watch: StuckWatch, ctx: ToolContext, n: number): string | null {
  let said: string | null = null;
  for (let k = 0; k < n; k++) said = watch.walkFailed(ctx);
  return said;
}

/** Ticks the watch every second for `seconds` island seconds, the agent walking all the while; returns any line it said. */
function tickFor(watch: StuckWatch, ctx: ToolContext, seconds: number, walking = true): string | null {
  for (let s = 0; s < seconds; s++) {
    const said = watch.tick(ctx, walking);
    if (said) return said;
    ctx.world.clock.advance(1);
  }
  return null;
}

/** A stone wall one voxel thick and 3 m high (too high to climb) round the square [x0, x1] × [y0, y1], on a floor at h `floor`. */
function walls(w: World, x0: number, y0: number, x1: number, y1: number, floor = 5): void {
  const [i0, j0] = w.grid.cellOf(x0, y0, 0);
  const [i1, j1] = w.grid.cellOf(x1, y1, 0);
  const k0 = Math.round((floor - w.grid.dims.h0) / CELL);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      if (i !== i0 && i !== i1 && j !== j0 && j !== j1) continue;
      for (let k = k0; k < k0 + 12; k++) w.grid.set(i, j, k, B.Stone);
    }
  }
}

/** Takes the top n blocks of the voxel column at p. */
function carve(w: World, p: XY, n: number): void {
  const [i, j] = w.grid.cellOf(p.x, p.y, 0);
  for (let m = 0; m < n; m++) w.grid.set(i, j, Math.round((w.grid.standH(p.x, p.y) - w.grid.dims.h0) / CELL) - 1, B.Air);
}

/** Whether a body standing at p is in a walk-map cell the run's island reaches from spawn 0. */
const reachedFromSpawn = (rig: Rig, p: XY): boolean => rig.ctx.nav.findPath(rig.ctx.world.spawns[0], p)!.reached;

describe('the search boxes are big enough for their answers', () => {
  it('a walk that gets awayM away, or the size of a trap, is always found inside the box searched (Rulings LL, LM)', () => {
    // A cell is at most 0.71 m (half a diagonal) from a point in it: the first cell a walk reaches at awayM is inside.
    expect(WAY_OUT.searchM).toBeGreaterThanOrEqual(WAY_OUT.awayM + 0.71);
    expect(TRAP.searchM).toBeGreaterThanOrEqual(TRAP.sizeM + 0.71);
    expect(RESCUE).toEqual({ failedWalks: 3, movedM: TRAP.sizeM, islandHours: 1 });
    // Ruling LO: the words fit a pit, a walled-in yard and a ledge alike.
    expect(RESCUED_TEXT).toBe('You were stuck with no way out, so you were lifted to open ground nearby.');
  });
});

// Red's shaft, from the owner's Haiku run (Full 742526634, all places on): he dug 13 blocks down from h 11 and stayed at
// the bottom, h 7.75, for 14 island hours. Task 1.2 stops the digging; this is the safety net.
describe("Red's shaft (the owner's run, Full 742526634)", () => {
  const cfg: WorldConfig = { ...fullWorld(742526634), places: { market: true, onsen: true, port: true } };
  let gen: GeneratedWorld;
  beforeAll(() => { gen = generateWorld(cfg); }, 60_000);

  it('lifts Red out of his shaft after 3 failed walks', () => {
    const w = copyOf(cfg, gen);
    const [i, j] = w.grid.cellOf(-1.1, -20.8, 0);
    for (let k = Math.round((7.75 - w.grid.dims.h0) / CELL); k < Math.round((11 - w.grid.dims.h0) / CELL); k++) w.grid.set(i, j, k, B.Air);
    const rig = makeRig(w);
    const red = rig.ctx.agent;
    red.pos = { x: -1.1, y: -20.8, h: 7.75 };
    expect(w.grid.standH(red.pos.x, red.pos.y)).toBe(7.75);
    rig.ctx.sys.stuck = new StuckWatch();
    const lines: string[] = [];
    const goSpring = () => lines.push(...rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'spring' } }], ALL_TOOLS), ...stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 30));

    goSpring();
    goSpring();
    expect(rescues(rig)).toEqual([]);
    expect(red.pos.h).toBe(7.75);
    goSpring();
    expect(lines.filter((l) => l.startsWith('go_to: You can\'t get all the way there'))).toHaveLength(3);
    expect(rig.ctx.nav.findPath(red.pos, w.spawns[0])!.reached).toBe(true);
    expect(rescues(rig)).toHaveLength(1);
    expect(rescues(rig)[0]).toMatchObject({ agentId: red.id, from: { x: -1.1, y: -20.8, h: 7.75 }, to: red.pos });
    expect(lines).toContain(RESCUED_TEXT);
    expect(Math.hypot(red.pos.x + 1.1, red.pos.y + 20.8)).toBeLessThan(2);   // the nearest spot, not far away
    expect(red.pos.h).toBe(w.grid.standH(red.pos.x, red.pos.y));             // on the ground, not above it
    expect(rig.ctx.nav.isTrapped(red.pos)).toBe(false);
  });
});

// Green's strip, from the owner's 5-agent run (Big 909146722). For 26 island hours his x stayed in [-20, -15.5] and his y in
// [-52.3, -51.5]: a 4.5 m × 0.8 m strip, its 9 × 2 walk-map cells. The walk map read it as the cave floor at h 1 with
// every cell round it 8-17 m higher. Task 1.1 fixed that cause, so the strip is rebuilt here as the walk map saw it:
// those cells cut down to the cave floor. From its ends a walk gets 4 m away (hasWayOut is true there); the trap is
// judged by the size of what he can reach (Ruling LM).
// Each test here walks and rescues on a whole Big island (one builds its own): about 1 s alone, but beside a second full
// suite one took over 5 s, so each has 30 s (H1: load flakes).
describe("Green's strip (the owner's 5-agent run, Big 909146722; Ruling LM)", { timeout: 30_000 }, () => {
  const cfg: WorldConfig = { ...bigWorld(909146722), places: { market: true, onsen: true, port: true } };
  const inStrip = (p: XY) => p.x >= -20 && p.x < -15.5 && p.y >= -52.5 && p.y < -51.5;
  const cells: XY[] = [];
  for (let x = -19.75; x <= -15.75; x += 0.5) for (const y of [-52.25, -51.75]) cells.push({ x, y });
  let w: World;
  let rig: Rig;
  beforeAll(() => {
    w = copyOf(cfg, generateWorld(cfg));
    const [i0, j0] = w.grid.cellOf(-20, -52.5, 0);
    const [i1, j1] = w.grid.cellOf(-15.5 - 1e-6, -51.5 - 1e-6, 0);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) for (let k = Math.round((1 - w.grid.dims.h0) / CELL); k < w.grid.dims.nh; k++) w.grid.set(i, j, k, B.Air);
    rig = makeRig(w);
  }, 60_000);

  it('is a trap from every one of its cells, though from its ends a walk gets 4 m away', () => {
    expect(cells).toHaveLength(18);
    for (const c of cells) {
      expect(rig.ctx.nav.heightAt(c.x, c.y), `(${c.x}, ${c.y})`).toBe(1);
      expect(rig.ctx.nav.reachableExtent(c, TRAP.searchM), `(${c.x}, ${c.y})`).toEqual({ x: 4.5, y: 1 });
      expect(rig.ctx.nav.isTrapped(c), `(${c.x}, ${c.y})`).toBe(true);
    }
    for (const end of [{ x: -19.75, y: -52.25 }, { x: -15.75, y: -51.75 }]) expect(rig.ctx.nav.hasWayOut(end)).toBe(true);
    expect(rig.ctx.nav.hasWayOut({ x: -17.75, y: -52.25 })).toBe(false);
  });

  it('lifts Green out whichever of its cells he stands on, to the nearest open spot beside it', () => {
    for (const c of cells) {
      const watch = place(rig, c);
      const at = `(${c.x}, ${c.y})`;
      expect(fail(watch, rig.ctx, 2), at).toBeNull();
      expect(watch.walkFailed(rig.ctx), at).toBe(RESCUED_TEXT);
      const green = rig.ctx.agent;
      expect(rescues(rig), at).toEqual([{ t: w.t, type: 'rescue', agentId: green.id, from: { ...c, h: 1 }, to: green.pos }]);
      expect(inStrip(green.pos), at).toBe(false);
      expect(Math.hypot(green.pos.x - c.x, green.pos.y - c.y), at).toBeLessThan(1.5);
      expect(green.pos.h, at).toBe(w.grid.standH(green.pos.x, green.pos.y));
      expect(reachedFromSpawn(rig, green.pos), at).toBe(true);
      expect(rig.ctx.nav.isTrapped(green.pos), at).toBe(false);
    }
  });

  it("lifts him after 3 walks to the square fail, from the strip's east end", () => {
    place(rig, { x: -15.75, y: -51.75 });
    const lines: string[] = [];
    for (let n = 0; n < 3; n++) {
      lines.push(...rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: 'square', run: true } }], ALL_TOOLS), ...stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 30));
    }
    expect(lines.filter((l) => l.startsWith("go_to: You can't get all the way there"))).toHaveLength(3);
    expect(lines.at(-1)).toBe(RESCUED_TEXT);
    expect(rescues(rig)).toHaveLength(1);
    const square = w.places.find((p) => p.name === 'square')!.center;
    expect(rig.ctx.nav.findPath(rig.ctx.agent.pos, square)!.reached).toBe(true);
  });

  it("never lands in another agent's home: walled in inside Blue's home Red lands outside it, inside his own he stays in", () => {
    const home = copyOf(cfg, generateWorld(cfg));
    const homes = new Homes(new Sightings());
    homes.assign(home, [0, 1].map((n) => defaultAgent(n as 0, 'fake', 'fake')));
    // A 1 m square walled in 3 m high on each home's floor (h 1), 2 m in from its west wall, clear of the furniture.
    const corner = (slot: number): XY => ({ x: homeRect({ slot }).x0 + 2.9, y: 47.9 });
    const [blue, own] = [corner(2), corner(1)];
    for (const p of [blue, own]) walls(home, p.x - 0.9, 47, p.x + 0.6, 48.5, 1);
    const r = makeRig(home);
    r.ctx.sys.homes = homes;
    expect(homes.ownerAt(blue.x, blue.y)).toBe('agent-2');
    expect(homes.ownerAt(own.x, own.y)).toBe('agent-1');
    for (const [p, inside] of [[blue, false], [own, true]] as const) {
      const watch = place(r, p);
      const at = `from (${p.x}, ${p.y})`;
      expect(r.ctx.nav.isTrapped(p), at).toBe(true);
      expect(fail(watch, r.ctx, 3), at).toBe(RESCUED_TEXT);
      const to = r.ctx.agent.pos;
      expect(homes.ownerAt(to.x, to.y), at).toBe(inside ? 'agent-1' : null);
      expect(r.ctx.nav.isTrapped(to), at).toBe(false);
      expect(Math.hypot(to.x - p.x, to.y - p.y), at).toBeLessThan(inside ? 1.5 : 3);
      expect(inRect(to, homeRect({ slot: 2 })), at).toBe(false);
    }
  }, 60_000);
});

describe("never in another agent's doorway either (Task 3.4 review, minor 1)", () => {
  it("walled in just inside Grey's door (Full, ten houses), Red lands outside its walls, not on its doorstep", () => {
    // Home 10 stands off the walk-map grid: the cell just outside its south door has its centre on the wall line, which is
    // not the home's inside but is its footprint.
    const cfg: WorldConfig = { ...fullWorld(1), homes: 10 };
    const w = copyOf(cfg, generateWorld(cfg));
    const homes = new Homes(new Sightings());
    homes.assign(w, Array.from({ length: 10 }, (_, i) => defaultAgent(i as 0, 'fake', 'fake')));
    const home = [...w.objects.values()].find((o) => o.kind === 'home' && o.state.slot === 10)!;
    const r = homeArea(home);
    const doorX = (r.x0 + r.x1) / 2;
    walls(w, doorX - 0.6, r.y1 - 1.65, doorX + 0.6, r.y1 - 0.45, home.pos.h);
    const rig = makeRig(w);
    rig.ctx.sys.homes = homes;
    const p = { x: doorX, y: r.y1 - 1.05 };
    expect(homes.ownerAt(p.x, p.y)).toBe('agent-10');
    const watch = place(rig, p);
    expect(rig.ctx.nav.isTrapped(p)).toBe(true);
    expect(fail(watch, rig.ctx, 3)).toBe(RESCUED_TEXT);
    const to = rig.ctx.agent.pos;
    expect(inRect(to, r), JSON.stringify(to)).toBe(false);
    expect(Math.hypot(to.x - p.x, to.y - p.y)).toBeLessThan(3);
  }, 60_000);
});

describe('who is trapped, and when the watch lifts (Ruling LM)', () => {
  const PIT: XY = { x: -18.4, y: -18.4 };          // inside a walled pit 3 m across (its floor 2.5 m across)
  let w: World;
  let rig: Rig;
  beforeAll(() => {
    w = flat();
    walls(w, -20, -20, -17, -17);
    rig = makeRig(w);
  });

  it('a small walled yard someone can walk out of is not a trap and gets no rescue; with its gate shut it is one', () => {
    const yard = flat();
    walls(yard, 10, 10, 14, 14);
    const [gi, gj0] = yard.grid.cellOf(14, 11.5, 0);
    const [, gj1] = yard.grid.cellOf(14, 12.5 - 1e-6, 0);
    for (let j = gj0; j <= gj1; j++) for (let k = 32; k < 44; k++) yard.grid.set(gi, j, k, B.Air);   // a 1 m gate
    const r = makeRig(yard);
    const inside: XY = { x: 11.1, y: 11.1 };
    const watch = place(r, inside);
    expect(r.ctx.nav.isTrapped(inside)).toBe(false);
    expect(fail(watch, r.ctx, 5)).toBeNull();
    expect(tickFor(watch, r.ctx, 3 * HOUR)).toBeNull();
    expect(rescues(r)).toEqual([]);

    for (let j = gj0; j <= gj1; j++) for (let k = 32; k < 44; k++) yard.grid.set(gi, j, k, B.Stone);
    r.ctx.nav.rebuild(13, 11, 15, 13);
    const shut = place(r, inside);
    expect(r.ctx.nav.isTrapped(inside)).toBe(true);
    expect(fail(shut, r.ctx, 3)).toBe(RESCUED_TEXT);
    expect(inRect(r.ctx.agent.pos, { x0: 10, y0: 10, x1: 14.25, y1: 14.25 })).toBe(false);
  });

  it('does not lift after failed walks that had a way out (a goal inside a walled pit)', () => {
    place(rig, { x: 0.1, y: 0.1 });
    const lines: string[] = [];
    for (let n = 0; n < 3; n++) {
      lines.push(...rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: '-18.4,-18.4' } }], ALL_TOOLS), ...stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 60));
    }
    expect(lines.filter((l) => l.startsWith("go_to: You can't get all the way there"))).toHaveLength(3);
    expect(lines).not.toContain(RESCUED_TEXT);
    expect(rescues(rig)).toEqual([]);
  });

  it('a block built on spawn 0 makes nobody look trapped, and a rescue still finds its spot', () => {
    const w2 = flat();
    walls(w2, -20, -20, -17, -17);
    const [i, j] = w2.grid.cellOf(w2.spawns[0].x, w2.spawns[0].y, 0);
    for (let k = 32; k < 44; k++) w2.grid.set(i, j, k, B.Stone);     // a 3 m pillar: nobody on it gets down
    const r = makeRig(w2);
    expect(r.ctx.nav.nearestOpen({ ...PIT, h: 5 }, w2.spawns[0])).toBeNull();
    const open = place(r, { x: 5.1, y: 5.1 });
    expect(r.ctx.nav.isTrapped({ x: 5.1, y: 5.1 })).toBe(false);
    expect(fail(open, r.ctx, 3)).toBeNull();
    const pit = place(r, PIT);
    expect(fail(pit, r.ctx, 3)).toBe(RESCUED_TEXT);                  // found from the next spawn
    expect(r.ctx.nav.isTrapped(r.ctx.agent.pos)).toBe(false);
    expect(Math.hypot(r.ctx.agent.pos.x - PIT.x, r.ctx.agent.pos.y - PIT.y)).toBeLessThan(2.5);
  });

  it('a failed walk never resets the count; an arrived walk does, and so does a body that moved more than 6 m', () => {
    let watch = place(rig, PIT);
    expect(fail(watch, rig.ctx, 2)).toBeNull();
    watch.walkArrived(rig.ctx.agent.id);                 // a walk inside the pit got there
    expect(fail(watch, rig.ctx, 2)).toBeNull();
    expect(watch.walkFailed(rig.ctx)).toBe(RESCUED_TEXT);

    // Two failures in the pit, then one with a way out (the wall opened for a moment), then one more in the pit.
    watch = place(rig, PIT);
    expect(fail(watch, rig.ctx, 2)).toBeNull();
    const [i, j] = w.grid.cellOf(-17, -18.4, 0);
    const opened = [-1, 0, 1].map((dj) => [i, j + dj] as const);
    for (const [ci, cj] of opened) for (let k = 32; k < 44; k++) w.grid.set(ci, cj, k, B.Air);
    rig.ctx.nav.rebuild(-17.5, -19, -16.5, -18);
    expect(rig.ctx.nav.isTrapped(PIT)).toBe(false);
    expect(watch.walkFailed(rig.ctx)).toBeNull();
    for (const [ci, cj] of opened) for (let k = 32; k < 44; k++) w.grid.set(ci, cj, k, B.Stone);
    rig.ctx.nav.rebuild(-17.5, -19, -16.5, -18);
    expect(watch.walkFailed(rig.ctx)).toBe(RESCUED_TEXT);

    // Two failures in one pit, then the body is carried 10 m away into another: its count starts again there.
    const w3 = flat();
    walls(w3, -20, -20, -17, -17);
    walls(w3, -10, -20, -7, -17);
    const r = makeRig(w3);
    watch = place(r, PIT);
    expect(fail(watch, r.ctx, 2)).toBeNull();
    r.ctx.agent.pos = { x: PIT.x + 10, y: PIT.y, h: 5 };
    expect(fail(watch, r.ctx, 2)).toBeNull();
    expect(watch.walkFailed(r.ctx)).toBe(RESCUED_TEXT);
  });

  it('a walk stopped by a block put in its way counts as a failed walk', () => {
    const watch = place(rig, PIT);
    expect(fail(watch, rig.ctx, 2)).toBeNull();
    const lines = rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: '-17.4,-17.4' } }], ALL_TOOLS);
    // A wall across the pit, between Red and where he is going, with no way round it.
    for (let x = -19.875; x <= -17.1; x += CELL) for (let h = 5.1; h < 7.9; h += CELL) w.setBlock(...w.grid.cellOf(x, -17.9, h), B.Stone);
    rig.ctx.nav.rebuild(-20, -18.5, -17, -17.5);
    lines.push(...stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 10));
    expect(lines).toContain('go_to: Your way is blocked.');
    expect(lines.at(-1)).toBe(RESCUED_TEXT);
    expect(rescues(rig)).toHaveLength(1);
    for (let x = -19.875; x <= -17.1; x += CELL) for (let h = 5.1; h < 7.9; h += CELL) w.setBlock(...w.grid.cellOf(x, -17.9, h), B.Air);
    rig.ctx.nav.rebuild(-20, -18.5, -17, -17.5);
  });

  /**
   * Red, in the pit, keeps trying through the queue until `untilT` or a rescue: there, nowhere, a 20 s wait (longer than
   * the watch's interval: waiting is awake time), back, nowhere, so his walks never fail 3 times in a row. Returns what
   * he was told.
   */
  function keepTrying(untilT: number): string[] {
    const calls = [['go_to', '-19.1,-19.1'], ['go_to', '0,0'], ['wait', 20], ['go_to', '-17.6,-17.6'], ['go_to', '0,0']] as const;
    const lines: string[] = [];
    for (let n = 0; rescues(rig).length === 0 && w.t < untilT - 1e-9;) {
      if (!rig.q.current && rig.q.pending.length === 0) {
        const [tool, arg] = calls[n++ % calls.length];
        lines.push(...rig.q.accept(rig.ctx, [tool === 'wait' ? { tool, args: { seconds: arg } } : { tool, args: { target: arg } }], ALL_TOOLS));
      }
      lines.push(...rig.q.step(rig.ctx, 0.1, ALL_TOOLS));
      w.clock.advance(0.1);
    }
    return lines;
  }

  it('lifts an agent trapped for an island hour while it keeps trying to walk, though its walks inside arrive', () => {
    place(rig, PIT);
    const t0 = w.t;
    const lines = keepTrying(t0 + 2 * HOUR);
    expect(lines.filter((l) => l.startsWith('go_to: You arrived')).length).toBeGreaterThan(5);
    expect(lines.filter((l) => l === 'wait: You finished waiting.').length).toBeGreaterThan(3);
    const [rescue] = rescues(rig);
    expect(rescue).toBeDefined();
    expect(rescue.t).toBeGreaterThanOrEqual(t0 + HOUR - 1e-6);
    expect(rescue.t).toBeLessThanOrEqual(t0 + 1.25 * HOUR);
    expect(lines.at(-1)).toBe(RESCUED_TEXT);
    // It stays where it was put: no walk planned from the pit pulls it back.
    const to = { ...rig.ctx.agent.pos };
    expect(rig.q.current).toBeNull();
    for (let s = 0; s < 30; s++) { rig.q.step(rig.ctx, 0.1, ALL_TOOLS); w.clock.advance(0.1); }
    expect(rig.ctx.agent.pos).toEqual(to);
    expect(rig.ctx.nav.isTrapped(to)).toBe(false);
  });

  it('time asleep is not time spent trying: after a night the hour starts again', () => {
    place(rig, PIT);
    w.clock.t = w.clock.tAt(w.clock.dayNumber() + 1, 20, 0);            // an evening: a sleep lasts the night, until 06:00 (Task 2.5)
    expect(keepTrying(w.t + 0.8 * HOUR)).not.toContain(RESCUED_TEXT);    // trapped and trying for most of an hour
    const lines = [...rig.q.accept(rig.ctx, [{ tool: 'sleep', args: {} }], ALL_TOOLS)];
    expect(lines).toEqual([]);
    expect(rig.q.current?.kind).toBe('timed');
    lines.push(...stepUntilIdle(rig.q, rig.ctx, ALL_TOOLS, 12 * HOUR, 0.5));
    expect(lines).toEqual(['sleep: You woke up in the morning after sleeping 9 hours.']);
    const woke = w.t;
    expect(keepTrying(woke + 0.9 * HOUR)).not.toContain(RESCUED_TEXT);   // the hour before the night doesn't count
    expect(rescues(rig)).toEqual([]);
    keepTrying(woke + 2 * HOUR);
    const [rescue] = rescues(rig);
    expect(rescue).toBeDefined();
    expect(rescue.t).toBeGreaterThanOrEqual(woke + HOUR - 1e-6);
    expect(rescue.t).toBeLessThanOrEqual(woke + 1.25 * HOUR);
  });

  it('does not lift a trapped agent that has stopped trying to walk', () => {
    const watch = place(rig, PIT);
    expect(tickFor(watch, rig.ctx, 3 * HOUR, false)).toBeNull();
    expect(rescues(rig)).toEqual([]);
  });

  it('a lift while walking ends the walk, and the body stays where it was put', () => {
    const put: Pos = { x: 5, y: 5, h: 5 };
    class LiftAtOnce extends StuckWatch {
      override tick(ctx: ToolContext, walking: boolean): string | null {
        if (!walking) return null;
        ctx.agent.pos = { ...put };
        return RESCUED_TEXT;
      }
    }
    place(rig, { x: 0.1, y: 0.1 });
    rig.ctx.sys.stuck = new LiftAtOnce();
    rig.q.accept(rig.ctx, [{ tool: 'go_to', args: { target: '20,0' } }], ALL_TOOLS);
    expect(rig.q.current?.kind).toBe('walk');
    const lines = rig.q.step(rig.ctx, 0.1, ALL_TOOLS);
    expect(lines).toEqual([RESCUED_TEXT]);
    expect(rig.q.current).toBeNull();
    for (let s = 0; s < 20; s++) { rig.q.step(rig.ctx, 0.1, ALL_TOOLS); w.clock.advance(0.1); }
    expect(rig.ctx.agent.pos).toEqual(put);
  });
});

describe('never the wrong agent', () => {
  it('never lifts a jailed, riding, climbing, sleeping or dead agent, and starts its count again once it is not', () => {
    const w = flat();
    walls(w, -20, -20, -17, -17);
    const rig = makeRig(w);
    const red = rig.ctx.agent;
    const pit: XY = { x: -18.4, y: -18.4 };
    const police = new Police('agent-2');
    let boat = '';
    const cases: [what: string, on: () => void, off: () => void][] = [
      ['jailed', () => { police.restore({ reports: [], jailed: [{ agentId: red.id, until: 1e9, cell: { x0: -20, y0: -20, x1: -17, y1: -17 } }] }); rig.ctx.sys.police = police; },
        () => { rig.ctx.sys.police = undefined; }],
      ['riding', () => { boat = w.addObject('boat', 'boat', { ...red.pos }, 1, { stop: null, riderId: red.id }).id; }, () => { w.objects.delete(boat); }],
      ['up a tree', () => { red.upIn = 'tree#1'; }, () => { red.upIn = null; }],
      ['asleep', () => { red.sleep = { startT: w.t, untilT: w.t + 1e9, kind: 'night', bed: null }; }, () => { red.sleep = null; }],
      ['dead', () => { red.alive = false; }, () => { red.alive = true; }],
    ];
    for (const [what, on, off] of cases) {
      const watch = place(rig, pit);
      expect(fail(watch, rig.ctx, 2), what).toBeNull();
      on();
      expect(fail(watch, rig.ctx, 3), what).toBeNull();
      expect(tickFor(watch, rig.ctx, 3 * HOUR), what).toBeNull();
      expect(rescues(rig), what).toEqual([]);
      expect(Math.hypot(red.pos.x - pit.x, red.pos.y - pit.y), what).toBeLessThan(1e-9);
      off();
      expect(fail(watch, rig.ctx, 2), what).toBeNull();                // its count was dropped meanwhile
      expect(watch.walkFailed(rig.ctx), what).toBe(RESCUED_TEXT);
    }
  });
});

describe('never the wrong place', () => {
  it('never lands in water, in a blocked cell, on top of the shaft or where `ok` refuses', () => {
    const w = flat();
    const g = w.grid;
    const shaft: XY = { x: 10.125, y: 10.125 };          // one voxel column, 3 m deep, in the walk-map cell [10, 10.5)²
    carve(w, shaft, 12);
    for (let x = 9.125; x < 11.5; x += CELL) {
      for (let y = 9.125; y < 11.5; y += CELL) {
        const [i, j] = g.cellOf(x, y, 0);
        if (x < 10) g.set(i, j, 31, B.Water);                         // a pond to the west
        else if (x > 10.5) g.set(i, j, 35, B.Leaves);                 // leaves 0.75 m up to the east: blocked cells
      }
    }
    const nav = new NavGrid(w);
    const near: Pos = { ...shaft, h: 2 };
    expect(nav.isTrapped(shaft)).toBe(true);
    // Without a filter the nearest open cell is the one just north of the shaft's own (that cell is not flat: no).
    expect(nav.nearestOpen(near, w.spawns[0])).toEqual({ x: 10.25, y: 9.75, h: 5 });
    // Refusing the column of cells the shaft is in leaves the dry ground past the pond.
    const ok = (at: XY) => !(at.x > 10 && at.x < 10.5);
    expect(nav.nearestOpen(near, w.spawns[0], ok)).toEqual({ x: 8.75, y: 10.25, h: 5 });
  });

  it('gives no spot when nothing open is reached, and lifts nobody into a trap no better than its own', () => {
    const w = flat();
    walls(w, -20, -20, -17, -17);
    for (const s of w.spawns) walls(w, s.x - 0.75, -0.75, s.x + 0.75, 0.75);   // every spawn walled into a square 1 m across
    const rig = makeRig(w);
    expect(rig.ctx.nav.nearestOpen({ x: -18.4, y: -18.4, h: 5 }, { x: -50, y: 50 })).toBeNull();   // past the island's edge
    const pit: XY = { x: -18.4, y: -18.4 };
    const watch = place(rig, pit);
    expect(fail(watch, rig.ctx, 3)).toBeNull();
    expect(rescues(rig)).toEqual([]);
    expect(rig.ctx.agent.pos).toMatchObject(pit);
  });
});
