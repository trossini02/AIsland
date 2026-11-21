import { beforeAll, describe, expect, it, vi } from 'vitest';
import { B } from '../shared/blocks';
import { bigWorld, classicWorld, defaultAgent, fullWorld, type AgentId } from '../shared/config';
import type { AgentBody, GeneratedWorld, WorldObject } from '../shared/entities';
import { bedFor, bedTop, bedside, besideBed } from './beds';
import { Homes, homeArea } from './law/homes';
import { NavGrid } from './nav';
import { CELL } from './voxels';
import { Relationships } from './relationships';
import { Sightings } from './sightings';
import { makeWorld, withAgent } from './testing';
import type { ToolContext } from './tools/registry';
import { makeRig } from './tools/testkit';
import { World } from './world';
import { generateWorld } from './worldgen';

const NAMES = ['Red', 'Blue', 'Green', 'Yellow', 'Purple'];
// The Big island is generated once; each test gets its own copy of the objects, items and places (the voxels are only read).
let gen: GeneratedWorld;
beforeAll(() => { gen = generateWorld(bigWorld(1)); });
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const big = (): World => new World(bigWorld(1), { ...gen, objects: clone(gen.objects), items: clone(gen.items), places: clone(gen.places), spawns: clone(gen.spawns) }, 3600);
const bedsOf = (w: World): WorldObject[] => [...w.objects.values()].filter((o) => o.kind === 'bed');

/**
 * `names` on `world` (Red first, at the rig), each with its own tool context. On an island with homes, `residents` says
 * who moved into whose home (Task 7.7), by the owner's id.
 */
function party(world: World, names: string[], residents: Partial<Record<AgentId, AgentId>> = {}, housed = names.length) {
  const rig = makeRig(world);
  const bodies: AgentBody[] = [rig.ctx.agent, ...names.slice(1).map((n) => withAgent(world, n))];
  const homes = new Homes(new Sightings(), (owner) => residents[owner] ?? null);
  homes.assign(world, names.slice(0, housed).map((_, i) => defaultAgent(i as 0, 'fake', 'm')));
  const relationships = new Relationships((id) => world.agents.get(id)?.name ?? id);
  rig.ctx.sys.homes = homes;
  rig.ctx.sys.relationships = relationships;
  const ctx = (a: AgentBody): ToolContext => ({ ...rig.ctx, agent: a });
  return { bodies, homes, relationships, ctx };
}

/** `a` asleep in `bed` from now until a far-off time. */
const asleepIn = (a: AgentBody, bed: WorldObject): void => { a.sleep = { startT: 0, untilT: 1e9, kind: 'night', bed: bed.id }; };

describe('bedFor', { timeout: 30_000 }, () => {
  it("Big island: each agent's bed is the one in its own home", () => {
    const world = big();
    const { bodies, homes, ctx } = party(world, NAMES);
    for (const [k, a] of bodies.entries()) {
      const found = bedFor(ctx(a));
      expect(found, a.name).not.toBeNull();
      expect(found!.own).toBe(true);
      expect(found!.bed.kind).toBe('bed');
      expect(homes.homeAt(found!.bed.pos)?.slot, a.name).toBe(k + 1);                   // agent-k sleeps in home k
    }
    // A sleeper already in its own bed doesn't make it someone else's: each still gets its own.
    asleepIn(bodies[0], bedFor(ctx(bodies[0]))!.bed);
    expect(homes.homeAt(bedFor(ctx(bodies[0]))!.bed.pos)?.slot).toBe(1);
  });

  it('Big island: one with no home of its own gets the nearest bed in a home with nobody in it, never one with an owner', () => {
    const world = big();
    const { bodies, homes, ctx } = party(world, NAMES.slice(0, 4), {}, 3);                // Yellow (agent-4) has no home
    const empty = bedsOf(world).filter((b) => homes.ownerAt(b.pos.x, b.pos.y) === null);
    expect(empty.map((b) => homes.homeAt(b.pos)?.slot).sort()).toEqual([4, 5]);
    const yellow = bodies[3];
    expect(homes.homeOf(yellow.id)).toBeNull();
    for (const bed of bedsOf(world)) {                                                     // wherever it stands
      yellow.pos = { ...bed.pos };
      const found = bedFor(ctx(yellow))!;
      expect(found.own).toBe(false);
      expect(homes.ownerAt(found.bed.pos.x, found.bed.pos.y)).toBeNull();
      const nearest = empty.sort((a, b) => Math.hypot(a.pos.x - bed.pos.x, a.pos.y - bed.pos.y) - Math.hypot(b.pos.x - bed.pos.x, b.pos.y - bed.pos.y))[0];
      expect(found.bed).toBe(nearest);
    }
  });

  it("Full island: each agent's bed is the one in its own house (Task 3.2: the village of world version 2)", () => {
    const world = makeWorld('full');
    const { bodies, homes, ctx } = party(world, NAMES);
    expect(bedsOf(world)).toHaveLength(6);                                                 // the cabin's and one per house
    for (const [k, a] of bodies.entries()) {
      const found = bedFor(ctx(a))!;
      expect(found.own, a.name).toBe(true);
      expect(homes.homeAt(found.bed.pos)?.slot, a.name).toBe(k + 1);
    }
  });

  it("Full island: with the houses' beds gone and no house of its own, the cabin bed goes to the first sleeper, then it is taken", () => {
    const world = makeWorld('full');
    for (const bed of bedsOf(world).slice(1)) world.removeObject(bed.id);                // Task 3.2: leaves the cabin's, bed#1
    const { bodies: [red, blue, green], relationships, ctx } = party(world, NAMES.slice(0, 3), {}, 0);
    const cabin = bedsOf(world);
    expect(cabin.map((b) => b.id)).toEqual(['bed#1']);
    expect(bedFor(ctx(red))).toEqual({ bed: cabin[0], own: false });
    asleepIn(red, cabin[0]);
    expect(bedFor(ctx(red))).toEqual({ bed: cabin[0], own: false });                       // its own place in it stays its own
    expect(bedFor(ctx(blue))).toBeNull();
    // A partner doesn't count as taking it: Red's date shares it, Green still finds it taken.
    relationships.ask(blue.id, red.id, 'date', 0, 1e9);
    relationships.accept(blue.id, red.id);
    expect(bedFor(ctx(blue))).toEqual({ bed: cabin[0], own: false });
    expect(bedFor(ctx(green))).toBeNull();
    // A sleeper who is gone (dead) doesn't hold it.
    red.alive = false;
    expect(bedFor(ctx(green))).toEqual({ bed: cabin[0], own: false });
  });

  it("Classic island: each agent's bed is the one in its own house (Task 3.3: world version 2)", () => {
    const world = makeWorld('classic');
    const { bodies, homes, ctx } = party(world, NAMES);
    expect(bedsOf(world)).toHaveLength(5);                                                 // one per house: the presets' five
    for (const [k, a] of bodies.entries()) {
      const found = bedFor(ctx(a))!;
      expect(found.own, a.name).toBe(true);
      expect(homes.homeAt(found.bed.pos)?.slot, a.name).toBe(k + 1);
    }
  });

  it('version 1 Classic: no bed', () => {
    // Version 1's Classic island: version 2 has a house with a bed for each agent (Task 3.3).
    const v1 = { ...classicWorld(1), worldgenVersion: 1 };
    const world = new World(v1, generateWorld(v1), 3600);
    expect(bedsOf(world)).toEqual([]);
    const { bodies: [red], ctx } = party(world, ['Red']);
    expect(bedFor(ctx(red))).toBeNull();
  });

  it("a partner who moved in shares the owner's bed", () => {
    const world = big();
    const { bodies: [red, blue, green], homes, ctx } = party(world, NAMES.slice(0, 3), { 'agent-1': 'agent-2' });   // Blue lives in Red's home
    const redBed = bedFor(ctx(red))!;
    expect(homes.homeAt(redBed.bed.pos)?.slot).toBe(1);
    expect(bedFor(ctx(blue))).toEqual({ bed: redBed.bed, own: true });
    asleepIn(red, redBed.bed);
    expect(bedFor(ctx(blue))).toEqual({ bed: redBed.bed, own: true });
    expect(homes.homeAt(bedFor(ctx(green))!.bed.pos)?.slot).toBe(3);                       // the others keep their own
    // A host's home with no bed sends the partner back to the bed in its own home (review minor 5).
    world.removeObject(redBed.bed.id);
    expect(homes.homeAt(bedFor(ctx(blue))!.bed.pos)?.slot).toBe(2);
    expect(bedFor(ctx(blue))!.own).toBe(true);
  });

  it('without the homes system every bed is nobody\'s', () => {
    const world = big();
    const rig = makeRig(world);
    const found = bedFor(rig.ctx)!;
    const nearest = bedsOf(world).sort((a, b) => Math.hypot(a.pos.x - rig.ctx.agent.pos.x, a.pos.y - rig.ctx.agent.pos.y)
      - Math.hypot(b.pos.x - rig.ctx.agent.pos.x, b.pos.y - rig.ctx.agent.pos.y))[0];
    expect(found).toEqual({ bed: nearest, own: false });
  });
});

describe('bedside', { timeout: 120_000 }, () => {
  // H1 fix round (review half 1, Minor 5): bedside asks nearestOpen to look no farther than a bed's reach and a cell.
  it('looks for its spot only within reach of the bed (nearestOpen maxM)', () => {
    const world = big();
    const nav = new NavGrid(world);
    const bed = bedsOf(world)[0];
    const asked = vi.spyOn(nav, 'nearestOpen');
    bedside(world, nav, world.spawns[0], bed);
    expect(asked).toHaveBeenCalledTimes(1);
    const maxM = asked.mock.calls[0][3]!;
    expect(maxM).toBeGreaterThan(1);
    expect(maxM).toBeLessThan(2);                                          // a bed's reach and a cell, never the island
  });

  it('is on the floor beside the bed, never up on its head: every house of a Full island with 6 to 10 houses (Task 3.4)', () => {
    // The back row (homes 6, 7 and 10) stands a quarter of a walk-map cell off its grid, so one cell in home 6 (6 to 10
    // houses) and home 10 held only the headboard and the pillow, no wall: the walk to bed ended up on the bed, and its
    // owner slept on the ground.
    for (const homes of [6, 7, 8, 9, 10]) {
      const cfg = { ...fullWorld(1), homes };
      const w = new World(cfg, generateWorld(cfg), 3600);
      const nav = new NavGrid(w);
      const objects = [...w.objects.values()];
      for (const home of objects.filter((o) => o.kind === 'home')) {
        const r = homeArea(home);
        const bed = bedsOf(w).find((b) => b.pos.x > r.x0 && b.pos.x < r.x1 && b.pos.y > r.y0 && b.pos.y < r.y1)!;
        const door = objects.find((o) => o.kind === 'door' && o.state.slot === home.state.slot)!;
        const spot = bedside(w, nav, door.pos, bed);
        const where = `${homes} houses, home ${home.state.slot}`;
        expect(spot, where).not.toBeNull();
        // All four voxel columns of the walk-map cell it stands in are floor.
        for (const dx of [-CELL / 2, CELL / 2]) for (const dy of [-CELL / 2, CELL / 2]) expect(w.grid.standH(spot!.x + dx, spot!.y + dy), where).toBe(home.pos.h);
        expect(besideBed(w, spot!, bed), where).toBe(true);
      }
    }
  });
});

describe('bedTop', { timeout: 30_000 }, () => {
  it("is the bed's own spot on top of its mattress, never inside it, a little above the floor (Big, Full and Classic; H1)", () => {
    const classic = new World(classicWorld(1), generateWorld(classicWorld(1)), 3600);
    for (const world of [big(), makeWorld('full'), classic]) {
      expect(bedsOf(world).length).toBeGreaterThan(0);
      for (const bed of bedsOf(world)) {
        const top = bedTop(world, bed);
        expect([top.x, top.y]).toEqual([bed.pos.x, bed.pos.y]);
        const [i, j, k] = world.grid.cellOf(top.x, top.y, top.h - CELL / 2);
        expect(world.grid.get(i, j, k), `${bed.id}: the block under the sleeper`).toBe(B.Cloth);        // the mattress
        expect(world.grid.get(i, j, k + 1), `${bed.id}: the sleeper's own block`).toBe(B.Air);
        expect(top.h).toBeGreaterThan(bed.pos.h);
        expect(top.h - bed.pos.h).toBeLessThan(1);
      }
    }
  });

  it('a cloth awning or roof is still walked under: only a bed is lain on (H1)', () => {
    const w = makeWorld('flat');
    const [i, j, k] = w.grid.cellOf(0.1, 0.1, w.grid.standH(0.1, 0.1) + 2);
    w.setBlock(i, j, k, B.Cloth);
    expect(w.grid.standH(0.1, 0.1)).toBe(1);                         // the ground, under the awning
  });
});
