import { describe, expect, it } from 'vitest';
import { Notebook } from '../../agents/notebook';
import { lawFor, systemPrompt } from '../../agents/prompt';
import { B } from '../../shared/blocks';
import { ALL_ILLEGAL, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig, type SlotIndex, type WorldConfig } from '../../shared/config';
import type { AgentBody, GeneratedWorld, Item, ItemKind, WorldObject } from '../../shared/entities';
import type { RunEvent, RunEventBody } from '../../shared/events';
import { dist2 } from '../../shared/geometry';
import { ActionQueue } from '../actionQueue';
import { builtClusters } from '../builds';
import { INWARD, doorOfHome, refreshRooms, stepDoors } from '../doors';
import { FlightTracker } from '../flights';
import { CrimeBook } from '../law/crimes';
import { Homes, chestOwner, homeArea } from '../law/homes';
import { NavGrid } from '../nav';
import { Rng } from '../rng';
import { roomDoorAt, sheltered, zombieBarred } from '../shelter';
import { Sightings } from '../sightings';
import { flatGenerated, withAgent } from '../testing';
import { CELL } from '../voxels';
import { World, withoutDerived } from '../world';
import { generateWorld } from '../worldgen';
import type { Side } from '../worldgen/structures';
import { ZombieDirector } from '../zombies';
import { grab } from './hands';
import { ALL_TOOLS, toolsFor } from './index';
import { RecordBook, executeCall, type ToolContext } from './registry';
import { stepUntilIdle } from './testkit';

// Task 3.9: a door an agent made hangs in a doorway of something it built (or in its own home's empty doorway), and with
// it shut the room behind it keeps zombies out; a chest an agent made is set down on the ground and is its maker's. On a
// flat island whose ground is at h 5, Red (agent-1) builds what it builds of stone brick, as `build` does: its own cells.

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const FLOOR = 5;
const NOT_DOORWAY = "That isn't a doorway in something you built: it needs your walls on both sides and a block above it, at least 2 m up.";
const zombiesOn = (w: WorldConfig): WorldConfig => ({ ...w, events: { ...w.events, zombies: true } });

/** `partnerIn`: who lives in an owner's home with it (a partner who moved in, Ruling NW), as the run's relationships say. */
function setup(gen: GeneratedWorld = flatGenerated(60, FLOOR), cfg: WorldConfig = zombiesOn(fullWorld(1)), partnerIn?: (owner: AgentId) => AgentId | null) {
  const world = new World(cfg, gen, 3600);
  const [red, blue] = ['Red', 'Blue'].map((n) => withAgent(world, n));
  const agents = ([0, 1] as SlotIndex[]).map((i) => defaultAgent(i, 'fake', 'm'));
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
  const sightings = new Sightings();
  const crimes = new CrimeBook(sightings, ALL_ILLEGAL);
  const homes = new Homes(sightings, partnerIn);
  homes.assign(world, agents);
  const zombies = new ZombieDirector(new Rng(7));
  const nav = new NavGrid(world);
  const run: RunConfig = { ...defaultRunConfig(cfg), agents };
  const ctxs = new Map<string, ToolContext>();
  const ctx = (a: AgentBody): ToolContext => {
    let c = ctxs.get(a.id);
    if (!c) {
      c = {
        world, agent: a, run, nav, notebook: new Notebook(), rng: new Rng(1), emit, records: new RecordBook(),
        flights: new FlightTracker(), sys: { sightings, crimes, homes, zombies },
      };
      ctxs.set(a.id, c);
    }
    return c;
  };
  const call = (a: AgentBody, tool: string, args: Record<string, unknown>) => executeCall(ctx(a), { tool, args }, ALL_TOOLS);
  /** The call, timed work and all, to its end: its result lines ("build: You placed …"). */
  const act = (a: AgentBody, tool: string, args: Record<string, unknown>) => {
    const q = new ActionQueue();
    q.accept(ctx(a), [{ tool, args }], ALL_TOOLS);
    return stepUntilIdle(q, ctx(a), ALL_TOOLS, 60);
  };
  const at = (a: AgentBody, x: number, y: number, h = world.grid.standH(x, y)) => { a.pos = { x, y, h }; };
  const hold = (a: AgentBody, kind: ItemKind): Item => {
    const it = world.addItem(kind, a.pos);
    grab(world, a, it);
    it.owner = a.id;
    return it;
  };
  /** Fills the box [x0, x1) × [y0, y1), from h0 to h1 metres above the floor, with `b`: `owner`'s cells, as `build` makes them. */
  const fill = (owner: AgentBody | null, x0: number, x1: number, y0: number, y1: number, h0: number, h1: number, b: number = B.StoneBrick) => {
    for (let x = x0 + CELL / 2; x < x1; x += CELL) {
      for (let y = y0 + CELL / 2; y < y1; y += CELL) {
        for (let h = FLOOR + h0 + CELL / 2; h < FLOOR + h1; h += CELL) world.setBlock(...world.grid.cellOf(x, y, h), b, owner?.id);
      }
    }
    nav.rebuild(x0 - 1, y0 - 1, x1 + 1, y1 + 1);
  };
  /**
   * A 2 × 2 m room at x 10..12, y 10..12, walls one voxel thick and 2.5 m tall, with a 1 m doorway 2 m tall in the
   * middle of its south wall (x 10.5..11.5) under a lintel, and a roof over all but that wall: `owner`'s build.
   */
  const room = (owner: AgentBody, o: { roof?: boolean; lintel?: boolean } = {}) => {
    fill(owner, 10, 12, 10, 10 + CELL, 0, 2.5);
    fill(owner, 10, 10 + CELL, 10, 12, 0, 2.5);
    fill(owner, 12 - CELL, 12, 10, 12, 0, 2.5);
    fill(owner, 10, 10.5, 12 - CELL, 12, 0, 2.5);
    fill(owner, 11.5, 12, 12 - CELL, 12, 0, 2.5);
    if (o.lintel !== false) fill(owner, 10.5, 11.5, 12 - CELL, 12, 2, 2.5);
    if (o.roof !== false) fill(owner, 10, 12, 10, 12 - CELL, 2.5, 2.75);
  };
  const DOORWAY = '11,11.875';
  const INSIDE = { x: 11, y: 10.75 };                                       // the back of the room, beyond the doorway's reach
  const objectsOf = (kind: string): WorldObject[] => [...world.objects.values()].filter((x) => x.kind === kind);
  const crimesOf = () => events.filter((e): e is Of<'crime'> => e.type === 'crime');
  return { world, red, blue, homes, zombies, nav, events, ctx, call, act, at, hold, fill, room, DOORWAY, INSIDE, objectsOf, crimesOf };
}

const hungMessage = (id: string) => `You hung the door (${id}). With it shut, the room behind it is closed in.`;

describe('hanging a door (Task 3.9)', () => {
  it('hangs a door in the doorway of your own room, and the room keeps zombies out', () => {
    const s = setup();
    s.room(s.red);
    s.at(s.blue, -25, -25);                                                  // far off: no zombie's prey
    s.at(s.red, s.INSIDE.x, s.INSIDE.y, FLOOR);                              // on its floor, under its roof
    s.world.clock.t = s.world.clock.tAt(1, 22, 0);
    const zombie = () => ({ id: 'zombie#1', pos: { x: 11, y: 15.5, h: FLOOR }, health: 100, targetId: null, lastHitT: -2 });
    s.zombies.restore({ night: 1, zombies: [zombie()] });
    s.zombies.step(s.world, s.nav, 0.1, () => {}, () => {});
    expect(s.zombies.list()[0].targetId).toBe(s.red.id);                     // no door yet: Red is prey in its room
    s.zombies.restore({ night: 1, zombies: [] });
    s.at(s.red, 11, 13);                                                     // outside, before the doorway
    const door = s.hold(s.red, 'door');
    const r = s.call(s.red, 'place_block', { item: 'door', at: s.DOORWAY });
    const [hung] = s.objectsOf('door');
    expect(r).toEqual({ ok: true, message: hungMessage(hung.id) });
    expect(s.world.items.has(door.id)).toBe(false);
    expect(s.red.inventory).toEqual([]);
    expect(hung.pos).toEqual({ x: 11, y: 11.875, h: FLOOR });
    expect(hung.state).toMatchObject({ open: false, owner: s.red.id, built: true, side: 'south', closed: true });
    expect(INWARD[hung.state.side as Side]).toEqual({ x: 0, y: -1 });       // the room lies north of its door
    const was = JSON.stringify(hung.state);
    refreshRooms(s.world, s.nav);                                            // the run works rooms out again: the same room
    expect(JSON.stringify(hung.state)).toBe(was);
    expect(roomDoorAt(s.world, s.INSIDE)?.id).toBe(hung.id);
    expect(zombieBarred(s.world, s.INSIDE)).toBe(true);
    expect(zombieBarred(s.world, { x: 11, y: 12.4 })).toBe(true);            // its doorway, from outside
    s.at(s.red, s.INSIDE.x, s.INSIDE.y, FLOOR);                              // on its floor, under its roof
    stepDoors(s.world);
    expect(hung.state.open).toBe(false);
    expect(sheltered(s.world, s.red.pos)).toBe(true);
    s.zombies.restore({ night: 1, zombies: [zombie()] });
    s.zombies.step(s.world, s.nav, 0.1, () => {}, () => {});
    expect(s.zombies.list()[0].targetId).toBeNull();                        // at 22:00, Red behind its shut door is not prey
  });

  it('a room it can build from its floor (2 m walls, the roof at 2 m its lintel, the last roof block set from inside) closes; '
    + 'what it drops there lies on its floor', () => {
    const s = setup();
    s.fill(s.red, 10, 12, 10, 10 + CELL, 0, 2);                              // walls 2 m tall
    s.fill(s.red, 10, 10 + CELL, 10, 12, 0, 2);
    s.fill(s.red, 12 - CELL, 12, 10, 12, 0, 2);
    s.fill(s.red, 10, 10.5, 12 - CELL, 12, 0, 2);
    s.fill(s.red, 11.5, 12, 12 - CELL, 12, 0, 2);
    s.fill(s.red, 10, 12, 10, 12, 2, 2.25);                                  // the roof, over the doorway too
    s.fill(null, 10.75, 11, 10.5, 10.75, 2, 2.25, B.Air);                    // but one block, set below from inside
    s.at(s.red, s.INSIDE.x, s.INSIDE.y, FLOOR);
    s.hold(s.red, 'stone_block');
    expect(s.act(s.red, 'build', { material: 'stone block', at: '10.875,10.625', height: FLOOR + 2 }).at(-1)).toMatch(/^build: You placed a stone brick block at /);
    expect(s.nav.heightAt(s.INSIDE.x, s.INSIDE.y)).toBe(FLOOR);
    const shell = s.hold(s.red, 'shell');
    expect(s.call(s.red, 'drop', { item: shell.id }).ok).toBe(true);
    expect(shell.pos.h).toBe(FLOOR);                                         // on the floor, not on the roof
    s.at(s.red, 11, 13);
    s.hold(s.red, 'door');
    const r = s.call(s.red, 'place_block', { item: 'door', at: s.DOORWAY });
    const [hung] = s.objectsOf('door');
    expect(r).toEqual({ ok: true, message: hungMessage(hung.id) });
    expect(sheltered(s.world, s.INSIDE)).toBe(true);
  });

  it('a roof of its own blocks is walked under: its room has a floor, and a walk goes in by the doorway', () => {
    const s = setup();
    s.room(s.red);
    expect(s.nav.heightAt(s.INSIDE.x, s.INSIDE.y)).toBe(FLOOR);
    expect(s.nav.heightAt(11, 11.875)).toBe(FLOOR);                          // the doorway, under its lintel
    expect(s.nav.findPath({ x: 11, y: 14 }, s.INSIDE)?.reached).toBe(true);
    s.fill(s.red, 20, 20.5, 20, 20.5, 0, 3);                                 // a tower of its own: stood on top of
    expect(s.nav.heightAt(20.25, 20.25)).toBe(FLOOR + 3);
  });

  it("refuses a doorway in someone else's build, or a gap with nothing above it", () => {
    const s = setup();
    s.room(s.blue);
    s.at(s.red, 11, 13);
    s.hold(s.red, 'door');
    expect(s.call(s.red, 'place_block', { item: 'door', at: s.DOORWAY })).toEqual({ ok: false, message: NOT_DOORWAY });
    const t = setup();
    t.room(t.red, { lintel: false });
    t.at(t.red, 11, 13);
    t.hold(t.red, 'door');
    expect(t.call(t.red, 'place_block', { item: 'door', at: t.DOORWAY })).toEqual({ ok: false, message: NOT_DOORWAY });
    expect(t.call(t.red, 'place_block', { item: 'door', at: '13,13' })).toEqual({ ok: false, message: NOT_DOORWAY });   // open ground
    expect(t.objectsOf('door')).toEqual([]);
    expect(t.red.inventory).toHaveLength(1);
  });

  it("hangs a new door in its own home's empty doorway, and the house is a shelter again", { timeout: 30_000 }, () => {
    const cfg = zombiesOn({ ...fullWorld(1), homes: 2 });
    const s = setup(generateWorld(cfg), cfg);
    const home = [...s.world.objects.values()].find((o) => o.kind === 'home' && o.state.owner === s.red.id)!;
    const old = doorOfHome(s.world, home)!;
    const inward = INWARD[old.state.side as Side];
    const inside = { x: old.pos.x + inward.x * 1.5, y: old.pos.y + inward.y * 1.5 };
    s.world.removeObject(old.id);                                            // smashed (Task 3.5)
    expect(sheltered(s.world, inside)).toBe(false);
    s.at(s.red, old.pos.x - inward.x * 1.25, old.pos.y - inward.y * 1.25);   // just outside it
    s.hold(s.red, 'door');
    const r = s.call(s.red, 'place_block', { item: 'door', at: `${old.pos.x},${old.pos.y}` });
    const hung = doorOfHome(s.world, home)!;
    expect(r).toEqual({ ok: true, message: hungMessage(hung.id) });
    expect(hung.id).not.toBe(old.id);
    expect(hung.pos).toEqual(old.pos);
    expect(hung.state).toMatchObject({ slot: old.state.slot, side: old.state.side, area: homeArea(home), closed: true, open: false });
    expect(sheltered(s.world, inside)).toBe(true);
  });

  it('hangs a door in a room without a roof, but says it is no shelter', () => {
    const s = setup();
    s.room(s.red, { roof: false });
    s.at(s.red, 11, 13);
    s.hold(s.red, 'door');
    const r = s.call(s.red, 'place_block', { item: 'door', at: s.DOORWAY });
    const [hung] = s.objectsOf('door');
    expect(r).toEqual({ ok: true, message: `You hung the door (${hung.id}). The room behind it isn't closed in: walls or a roof are missing.` });
    expect(hung.state).toMatchObject({ closed: false, room: [] });
    expect(sheltered(s.world, s.INSIDE)).toBe(false);
  });

  it('walks to a doorway out of reach first; refuses a second door at the spot, and while a zombie stands in the doorway or the room', () => {
    const s = setup();
    s.room(s.red);
    s.at(s.red, 11, 16);
    s.hold(s.red, 'door');
    expect(s.call(s.red, 'place_block', { item: 'door', at: s.DOORWAY }).message).toMatch(/^You set off for the spot/);
    s.at(s.red, 11, 13);
    s.zombies.restore({ night: 1, zombies: [{ id: 'zombie#1', pos: { x: 11, y: 12.3, h: FLOOR }, health: 100, targetId: null, lastHitT: -2 }] });
    expect(s.call(s.red, 'place_block', { item: 'door', at: s.DOORWAY })).toEqual({ ok: false, message: 'A zombie is in the way.' });
    s.zombies.restore({ night: 1, zombies: [{ id: 'zombie#1', pos: { ...s.INSIDE, h: FLOOR }, health: 100, targetId: null, lastHitT: -2 }] });
    expect(s.call(s.red, 'place_block', { item: 'door', at: s.DOORWAY })).toEqual({ ok: false, message: 'A zombie is in the way.' });   // in the room
    s.zombies.restore({ night: 1, zombies: [] });
    expect(s.call(s.red, 'place_block', { item: 'door', at: s.DOORWAY }).ok).toBe(true);
    s.hold(s.red, 'door');
    expect(s.call(s.red, 'place_block', { item: 'door', at: s.DOORWAY })).toEqual({ ok: false, message: "There's already a door there." });
  });

  it("is its hanger's: Blue smashing it is vandalism against Red; and the log of its opening leaves out its room", () => {
    const s = setup();
    s.room(s.red);
    s.at(s.red, 11, 13);
    s.hold(s.red, 'door');
    s.call(s.red, 'place_block', { item: 'door', at: s.DOORWAY });
    const [hung] = s.objectsOf('door');
    expect((hung.state.room as number[]).length).toBeGreaterThan(0);
    const logged = withoutDerived(hung);
    expect(logged.state).not.toHaveProperty('room');
    expect(logged.state).toMatchObject({ owner: s.red.id, closed: true, side: 'south' });
    expect(hung.state.room).toBeDefined();                                   // the object itself keeps it (snapshots, shelter)
    s.at(s.blue, 11, 12.75);
    expect(s.call(s.blue, 'smash', { target: hung.id })).toEqual({ ok: true, message: `You smashed Red's door (${hung.id}).` });
    expect(s.crimesOf()).toMatchObject([{ kind: 'vandalism', offender: s.blue.id, victim: s.red.id, target: hung.id }]);
  });
});

describe('setting down a chest (Task 3.9)', () => {
  it("sets down a chest that is its maker's: another agent taking from it is a theft", () => {
    const s = setup();
    s.at(s.red, 5, 4.5);
    const made = s.hold(s.red, 'chest');
    const r = s.call(s.red, 'place_block', { item: 'chest', at: '5,3' });
    const [chest] = s.objectsOf('chest');
    expect(r).toEqual({ ok: true, message: `You set down your chest (${chest.id}).` });
    expect(s.world.items.has(made.id)).toBe(false);
    expect(chest.state).toMatchObject({ items: [], owner: s.red.id });
    expect(chestOwner(s.world, chest)).toBe(s.red.id);
    const cells = chest.state.cells as number[];
    expect(cells).toHaveLength(12);                                          // 3 × 2 columns, a plank and a log layer
    for (const c of cells) expect(s.world.cellOwner.get(c)).toBe(s.red.id);
    expect(cells.map((c) => s.world.grid.data[c]).sort()).toEqual([...Array(6).fill(B.Log), ...Array(6).fill(B.Planks)].sort());
    expect(builtClusters(s.world, s.red.pos, 10)).toEqual([]);              // a chest, not "Red's build"
    const shell = s.hold(s.red, 'shell');
    expect(s.call(s.red, 'put_in', { chest: chest.id, item: shell.id })).toEqual({ ok: true, message: `You put the shell (${shell.id}) in the chest (${chest.id}).` });
    s.at(s.blue, 5, 1.75);
    expect(s.call(s.blue, 'take_from', { chest: chest.id, item: 'shell' })).toEqual({ ok: true, message: `You took Red's shell (${shell.id}) out of the chest.` });
    expect(s.crimesOf()).toMatchObject([{ kind: 'theft', offender: s.blue.id, victim: s.red.id }]);
  });

  it("refuses where a chest can't stand: where someone stands, in water, in someone else's home", { timeout: 30_000 }, () => {
    const s = setup();
    s.at(s.red, 5, 4.5);
    s.hold(s.red, 'chest');
    expect(s.call(s.red, 'place_block', { item: 'chest', at: '5,4.5' })).toEqual({ ok: false, message: 'You are standing there.' });
    s.fill(null, 4, 6, 2, 4, -1, 0, B.Air);                                  // a pond: dug out a metre and filled with water
    s.fill(null, 4, 6, 2, 4, -1, -0.25, B.Water);
    expect(s.call(s.red, 'place_block', { item: 'chest', at: '5,3' }).ok).toBe(false);
    const cfg = zombiesOn({ ...fullWorld(1), homes: 2 });
    const t = setup(generateWorld(cfg), cfg);
    const blues = [...t.world.objects.values()].find((o) => o.kind === 'home' && o.state.owner === t.blue.id)!;
    t.at(t.red, blues.pos.x, blues.pos.y);
    t.hold(t.red, 'chest');
    expect(t.call(t.red, 'place_block', { item: 'chest', at: `${blues.pos.x + 1},${blues.pos.y}` })).toEqual({ ok: false, message: "That's Blue's home." });
  });
});

describe('a door or a chest in a chest (Task 3.9, P16)', () => {
  it('a door or a chest does not go into a chest', () => {
    const s = setup();
    s.at(s.red, 5, 4.5);
    s.hold(s.red, 'chest');
    s.call(s.red, 'place_block', { item: 'chest', at: '5,3' });
    const [chest] = s.objectsOf('chest');
    s.hold(s.red, 'door');
    s.hold(s.red, 'chest');
    expect(s.call(s.red, 'put_in', { chest: chest.id, item: 'door' })).toEqual({ ok: false, message: "A door doesn't fit in a chest." });
    expect(s.call(s.red, 'put_in', { chest: chest.id, item: 'chest' })).toEqual({ ok: false, message: "A chest doesn't fit in a chest." });
  });
});

/**
 * Red's 2 × 2 m room at x 10..12, y 10..12 with its doorway in its `side` wall: walls one voxel thick and 2.5 m tall, a 1 m
 * doorway 2 m tall in the middle of that wall under a lintel from 2 to 2.5 m, and a roof at 2.5 m over all of it (so over
 * the doorway the ceiling is three of Red's blocks thick). Returns the middle of the doorway.
 */
function roomWithDoorway(s: ReturnType<typeof setup>, side: Side): { x: number; y: number } {
  const walls: Record<Side, [number, number, number, number]> = {
    north: [10, 12, 10, 10 + CELL], south: [10, 12, 12 - CELL, 12], west: [10, 10 + CELL, 10, 12], east: [12 - CELL, 12, 10, 12],
  };
  const parts = [[10, 10.5, 0], [11.5, 12, 0], [10.5, 11.5, 2]];               // the jambs, and the lintel over the doorway
  for (const wall of Object.keys(walls) as Side[]) {
    const [x0, x1, y0, y1] = walls[wall];
    if (wall !== side) s.fill(s.red, x0, x1, y0, y1, 0, 2.5);
    else if (x1 - x0 > CELL) for (const [a, b, h0] of parts) s.fill(s.red, a, b, y0, y1, h0, 2.5);
    else for (const [a, b, h0] of parts) s.fill(s.red, x0, x1, a, b, h0, 2.5);
  }
  s.fill(s.red, 10, 12, 10, 12, 2.5, 2.75);
  const [x0, x1, y0, y1] = walls[side];
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
}

describe('a door in any wall of its room (Task 3.9 review)', () => {
  it.each(['north', 'south', 'west', 'east'] as Side[])('hangs a door in a doorway in the %s wall: the room lies behind it, and refreshRooms keeps it', (side) => {
    const s = setup();
    const mid = roomWithDoorway(s, side);
    const inward = INWARD[side];
    s.at(s.red, mid.x - inward.x * 1.25, mid.y - inward.y * 1.25);          // outside, before the doorway
    s.hold(s.red, 'door');
    const r = s.call(s.red, 'place_block', { item: 'door', at: `${mid.x},${mid.y}` });
    const [hung] = s.objectsOf('door');
    expect(r).toEqual({ ok: true, message: hungMessage(hung.id) });
    expect(hung.pos).toEqual({ ...mid, h: FLOOR });
    expect(hung.state).toMatchObject({ side, closed: true, owner: s.red.id });
    const was = JSON.stringify(hung.state);
    refreshRooms(s.world, s.nav);
    expect(JSON.stringify(hung.state)).toBe(was);
    const inside = { x: mid.x + inward.x * 1.25, y: mid.y + inward.y * 1.25 };
    expect(roomDoorAt(s.world, inside)?.id).toBe(hung.id);
    expect(sheltered(s.world, inside)).toBe(true);
  });
});

describe("an agent's top block is a ceiling only over a room it roofs (Task 3.9 review)", () => {
  /** The walk map's height at (x, y), checked to be where a thing let go of there comes to rest (World.floorH). */
  const floorAt = (s: ReturnType<typeof setup>, x: number, y: number): number | null => {
    const h = s.nav.heightAt(x, y);
    expect(s.world.floorH(x, y), `floorH at ${x},${y}`).toBe(h);
    return h;
  };

  it("a floor tile, a pillar and a low platform of Red's over a cave keep their tops, and the tile is walked onto", () => {
    const s = setup();
    s.fill(null, 8, 14, 8, 14, -4, -1, B.Air);                               // a cave from 1 to 4 m up, under 1 m of rock
    s.fill(s.red, 10.5, 11, 10.5, 11, 0, 0.25);                             // a floor tile on the ground
    s.fill(s.red, 12, 12.5, 10.5, 11, 0, 1.5);                              // a pillar 1.5 m tall
    s.fill(s.red, 8.5, 9.5, 12.5, 13.5, 1.5, 1.75);                         // a platform 1.5 m over the ground: no room under it
    expect(floorAt(s, 10.75, 10.75)).toBe(FLOOR + 0.25);
    expect(floorAt(s, 12.25, 10.75)).toBe(FLOOR + 1.5);
    expect(floorAt(s, 8.75, 12.75)).toBe(FLOOR + 1.75);
    expect(s.nav.findPath({ x: 9.75, y: 10.75 }, { x: 10.75, y: 10.75 })?.reached).toBe(true);
  });

  it("a deck of Red's across a pond 2 m deep is walked across, not along its bottom", () => {
    const s = setup();
    s.fill(null, 20, 24, 18, 23, -2, 0, B.Air);                              // a pond: water from 3 to 4.75 m
    s.fill(null, 20, 24, 18, 23, -2, -0.25, B.Water);
    s.fill(s.red, 19.5, 24.5, 20, 20.5, 0, 0.25, B.Planks);                 // a deck across it at the ground's level
    expect(floorAt(s, 22.25, 20.25)).toBe(FLOOR + 0.25);
    const way = s.nav.findPath({ x: 18.75, y: 20.25 }, { x: 25.25, y: 20.25 })!;
    expect(way.reached).toBe(true);
    expect([...new Set(way.modes)]).toEqual(['walk']);
    expect(Math.min(...way.points.map((p) => p.h))).toBeGreaterThanOrEqual(FLOOR);
  });

  it('its roofed room reads its floor, its doorway too (a lintel two blocks thick); a tower of its own is stood on', () => {
    const s = setup();
    s.room(s.red);
    expect(floorAt(s, s.INSIDE.x, s.INSIDE.y)).toBe(FLOOR);
    expect(floorAt(s, 11, 11.875)).toBe(FLOOR);
    s.fill(s.red, 20, 20.5, 20, 20.5, 0, 3);
    expect(floorAt(s, 20.25, 20.25)).toBe(FLOOR + 3);
  });

  it('a room under a roof two blocks thick reads its floor, and what is dropped there lies on it', () => {
    const s = setup();
    s.room(s.red);
    s.fill(s.red, 10, 12, 10, 12 - CELL, 2.75, 3);                           // a second layer on the roof
    expect(floorAt(s, s.INSIDE.x, s.INSIDE.y)).toBe(FLOOR);
    expect(s.nav.findPath({ x: 11, y: 14 }, s.INSIDE)?.reached).toBe(true);
    s.at(s.red, s.INSIDE.x, s.INSIDE.y, FLOOR);
    const shell = s.hold(s.red, 'shell');
    expect(s.call(s.red, 'drop', { item: shell.id }).ok).toBe(true);
    expect(shell.pos.h).toBe(FLOOR);
  });
});

// Housekeeping part 2 (H1 item 44): build, dig and mine at x,y with no height, from inside a room an agent roofed, work on
// its floor, not on its roof; from above a roof or deck of its own (on its tower beside it), on its top, as before.
describe('x,y with no height under a roof over you (housekeeping part 2)', () => {
  const blockAt = (s: ReturnType<typeof setup>, x: number, y: number, h: number): number => s.world.grid.get(...s.world.grid.cellOf(x, y, FLOOR + h));
  const inside = (s: ReturnType<typeof setup>) => `${s.INSIDE.x},${s.INSIDE.y}`;
  /** The call to its end, with what it says at once too (a refusal never starts anything). */
  const go = (s: ReturnType<typeof setup>, a: AgentBody, tool: string, args: Record<string, unknown>): string[] => {
    const q = new ActionQueue();
    const said = q.accept(s.ctx(a), [{ tool, args }], ALL_TOOLS);
    return [...said, ...stepUntilIdle(q, s.ctx(a), ALL_TOOLS, 60)];
  };

  it('build puts the block on the floor of the room, not on its roof', () => {
    const s = setup();
    s.room(s.red);
    s.at(s.red, 10.5, 10.5, FLOOR);
    s.hold(s.red, 'plank');
    expect(go(s, s.red, 'build', { material: 'plank', at: inside(s) }).at(-1)).toMatch(/^build: You placed a planks block at \(11\.\d+, 10\.\d+\), 5 m up\.$/);
    expect(blockAt(s, 11.1, 10.85, 0.1)).toBe(B.Planks);
    expect(blockAt(s, 11.1, 10.85, 2.85)).toBe(B.Air);                       // nothing on the roof
  });

  it('dig takes the grass of its floor, and mine the stone of its floor, not the roof', () => {
    const s = setup();
    s.room(s.red);
    s.at(s.red, 10.5, 10.5, FLOOR);
    expect(go(s, s.red, 'dig', { at: inside(s) }).at(-1)).toMatch(/^dig: You dug/);
    expect(blockAt(s, 11.1, 10.85, -0.1)).toBe(B.Air);
    expect(blockAt(s, 11.1, 10.85, 2.6)).toBe(B.StoneBrick);                // the roof is whole
    const t = setup();
    t.room(t.red);
    t.fill(null, 10.75, 11.25, 10.5, 11, -0.25, 0, B.Stone);                 // a stone floor under the back of the room
    t.at(t.red, 10.5, 10.5, FLOOR);
    t.hold(t.red, 'pickaxe');
    expect(go(t, t.red, 'mine', { at: inside(t) }).at(-1)).toMatch(/^mine: You mined/);
    expect(blockAt(t, 11.1, 10.85, -0.1)).toBe(B.Air);
    expect(blockAt(t, 11.1, 10.85, 2.6)).toBe(B.StoneBrick);
  });

  it('on its tower beside a deck of its own at the same height, build at the deck puts the block on the deck, as before', () => {
    const s = setup();
    s.fill(s.red, 20, 20.25, 20, 20.25, 0, 3, B.Planks);                    // a tower 3 m tall
    s.fill(s.red, 20.25, 20.5, 20, 20.25, 2.75, 3, B.Planks);               // a deck block on its side, 2.75 m of air under it
    s.at(s.red, 20.125, 20.125, FLOOR + 3);
    s.hold(s.red, 'plank');
    expect(go(s, s.red, 'build', { material: 'plank', at: '20.375,20.125' }).at(-1)).toMatch(/, 8 m up\.$/);
    expect(blockAt(s, 20.375, 20.125, 3.1)).toBe(B.Planks);
  });

  // The same floor rule reads a building's doorway as its threshold (World.floorUnder), as the walk map does: before, x,y
  // there named the lintel under the roof.
  it("in a building's doorway under its roof, x,y means the threshold: dig takes its grass, not the lintel", () => {
    const s = setup();
    s.fill(null, 14, 15, 16, 16 + CELL, 2, 2.5, B.Planks);                   // a building's lintel over a doorway 2 m tall
    s.fill(null, 13.5, 15.5, 15.75, 16.5, 2.5, 2.75, B.Roof);                // its roof lying on it
    s.at(s.red, 14.5, 17, FLOOR);
    expect(go(s, s.red, 'dig', { at: '14.5,16.125' }).at(-1)).toMatch(/^dig: You dug/);
    expect(blockAt(s, 14.6, 16.1, -0.1)).toBe(B.Air);
    expect(blockAt(s, 14.6, 16.1, 2.1)).toBe(B.Planks);                      // the lintel is whole
  });
});

describe("a room two agents build together, and Ruling OJ's cost (Task 3.9 review 2)", () => {
  const floorAt = (s: ReturnType<typeof setup>, x: number, y: number): number | null => {
    const h = s.nav.heightAt(x, y);
    expect(s.world.floorH(x, y), `floorH at ${x},${y}`).toBe(h);
    return h;
  };

  it("Red's walls and lintel under Blue's roof: the doorway and the inside read the floor, a walk in is reached, and Red hangs the door", () => {
    const s = setup();
    s.room(s.red, { roof: false });
    s.fill(s.blue, 10, 12, 10, 12, 2.5, 2.75);                               // Blue's roof, over the doorway too
    expect(floorAt(s, 11, 11.875)).toBe(FLOOR);
    expect(floorAt(s, s.INSIDE.x, s.INSIDE.y)).toBe(FLOOR);
    expect(s.nav.findPath({ x: 11, y: 14 }, s.INSIDE)?.reached).toBe(true);
    s.at(s.red, 11, 13);
    s.hold(s.red, 'door');
    const r = s.call(s.red, 'place_block', { item: 'door', at: s.DOORWAY });
    const [hung] = s.objectsOf('door');
    expect(r).toEqual({ ok: true, message: hungMessage(hung.id) });
  });

  it("Blue's second layer on Red's roof still leaves the inside of Red's room walkable", () => {
    const s = setup();
    s.room(s.red);
    s.fill(s.blue, 10, 12, 10, 12 - CELL, 2.75, 3);
    expect(floorAt(s, s.INSIDE.x, s.INSIDE.y)).toBe(FLOOR);
    expect(s.nav.findPath({ x: 11, y: 14 }, s.INSIDE)?.reached).toBe(true);
  });

  // Housekeeping part 2 (H1 item 49): an agent's block in a tree's leaves, or right under a building's roof. The walk map
  // read a block right under an overhead one by the old covered rule, and floorH by the ceiling rule, which stopped at the
  // leaves under it: with leaves under and over Red's block, floorH read its top (3.5 m up) and the walk map the ground.
  // Leaves, a roof and cloth are walked under, never stood on, so under an agent's block they count as the air does.
  it("an agent's block in a tree's leaves reads the ground under it, in the walk map and floorH alike, whether leaves lie over it or not", () => {
    const s = setup();
    s.fill(null, 20, 22, 20, 22, 3, 3.25, B.Leaves);                         // a canopy 3 m up
    s.fill(null, 20, 21, 20, 22, 3.5, 3.75, B.Leaves);                       // and more over its west half
    s.fill(s.red, 20.5, 20.75, 20.5, 20.75, 3.25, 3.5, B.Planks);           // Red's plank between the two
    s.fill(s.red, 21.5, 21.75, 20.5, 20.75, 3.25, 3.5, B.Planks);           // and one on the canopy, open to the sky
    expect(floorAt(s, 20.625, 20.625)).toBe(FLOOR);
    expect(floorAt(s, 21.625, 20.625)).toBe(FLOOR);
    expect(s.nav.findPath({ x: 18, y: 20.75 }, { x: 24, y: 20.75 })?.points.every((p) => p.h === FLOOR)).toBe(true);
    s.at(s.blue, 20.625, 20.625, FLOOR);
    const shell = s.hold(s.blue, 'shell');
    expect(s.call(s.blue, 'drop', { item: shell.id }).ok).toBe(true);
    expect(shell.pos.h).toBe(FLOOR);                                          // at its feet, not up in the tree
  });

  it('a doorway under a roof reads its floor in floorH as in the walk map, and what is dropped there lies on the floor', () => {
    const s = setup();
    s.fill(null, 14, 15, 16, 16 + CELL, 2, 2.5, B.Planks);                   // a building's lintel over a doorway 2 m tall
    s.fill(null, 13.5, 15.5, 15.75, 16.5, 2.5, 2.75, B.Roof);                // its roof lying on it
    expect(floorAt(s, 14.5, 16.125)).toBe(FLOOR);
    s.at(s.red, 14.5, 16.125, FLOOR);
    const shell = s.hold(s.red, 'shell');
    expect(s.call(s.red, 'drop', { item: shell.id }).ok).toBe(true);
    expect(shell.pos.h).toBe(FLOOR);                                          // not on the lintel, under the roof
  });

  it("Ruling OJ's cost, on purpose: a deck of Red's 2.5 m over dry ground, and one across a dry pit 3 m deep, read the ground below", () => {
    const s = setup();
    s.fill(s.red, 20, 22, 20, 22, 2.5, 2.75);                                // a deck 2.5 m up, nothing under it
    expect(floorAt(s, 21, 21)).toBe(FLOOR);
    s.fill(null, 20, 24, 24, 28, -3, 0, B.Air);                              // a dry pit 3 m deep
    s.fill(s.red, 19, 25, 25, 25.5, 0, 0.25);                                  // a bridge across it at the ground's level
    expect(floorAt(s, 22, 25.25)).toBe(FLOOR - 3);
  });
});

describe('a made door or chest lying loose (Task 3.9 review)', () => {
  it('craft names a made chest it leaves at the feet; "pick_up chest" and "pick_up door" find one lying near, though a chest and a door stand near', () => {
    const s = setup();
    s.at(s.red, 5, 4.5);
    s.hold(s.red, 'chest');
    s.call(s.red, 'place_block', { item: 'chest', at: '5,3' });
    const [standing] = s.objectsOf('chest');
    for (const kind of ['axe', 'pickaxe', 'fishing_rod', 'wooden_pickaxe', 'shell'] as ItemKind[]) s.hold(s.red, kind);   // a full bag
    for (let n = 0; n < 4; n++) s.world.addItem('plank', { x: 5.5, y: 4.5, h: FLOOR });
    const made = s.act(s.red, 'craft', { recipe: 'chest' }).at(-1);
    const lying = [...s.world.items.values()].find((it) => it.kind === 'chest')!;
    expect(made).toBe(`craft: You made 1 chest. Your bag is full, so it lies at your feet (${lying.id}).`);
    expect(s.call(s.red, 'drop', { item: 'shell' }).ok).toBe(true);
    expect(s.call(s.red, 'pick_up', { item: standing.id })).toEqual({ ok: false, message: "That isn't something you can pick up." });
    expect(s.call(s.red, 'pick_up', { item: 'chest' }).ok).toBe(true);
    expect(lying.heldBy).toBe(s.red.id);
    s.world.addObject('door', 'door', { x: 6, y: 4.5, h: FLOOR }, 0.5, { open: false });
    const door = s.world.addItem('door', { x: 5, y: 5, h: FLOOR });
    expect(s.call(s.red, 'drop', { item: 'axe' }).ok).toBe(true);
    expect(s.call(s.red, 'pick_up', { item: 'door' }).ok).toBe(true);
    expect(door.heldBy).toBe(s.red.id);
  });
});

describe("a home's empty doorway (Task 3.9 review)", () => {
  /** Red's home on a version-2 Full island, its door smashed (Task 3.5): the home, where the door was, and its inward normal. */
  const smashed = (s: ReturnType<typeof setup>) => {
    const home = [...s.world.objects.values()].find((o) => o.kind === 'home' && o.state.owner === s.red.id)!;
    const old = doorOfHome(s.world, home)!;
    s.world.removeObject(old.id);
    return { home, old, inward: INWARD[old.state.side as Side] };
  };

  it('hangs its door at "home" or from a spot inside it; elsewhere the refusal says where that doorway is; not while a zombie is inside', { timeout: 30_000 }, () => {
    const cfg = zombiesOn({ ...fullWorld(1), homes: 2 });
    const s = setup(generateWorld(cfg), cfg);
    const { home, old, inward } = smashed(s);
    const far = { x: old.pos.x - inward.x * 3, y: old.pos.y - inward.y * 3 };   // 3 m out from the doorway
    s.at(s.red, far.x, far.y);
    s.hold(s.red, 'door');
    expect(s.call(s.red, 'place_block', { item: 'door', at: `${far.x},${far.y}` }))
      .toEqual({ ok: false, message: `${NOT_DOORWAY} Your home's empty doorway is at ${old.pos.x.toFixed(1)},${old.pos.y.toFixed(1)}.` });
    const inside = { x: old.pos.x + inward.x * 1.5, y: old.pos.y + inward.y * 1.5 };
    s.at(s.red, old.pos.x - inward.x * 1.25, old.pos.y - inward.y * 1.25);  // just outside it
    s.zombies.restore({ night: 1, zombies: [{ id: 'zombie#1', pos: { ...inside, h: home.pos.h }, health: 100, targetId: null, lastHitT: -2 }] });
    expect(s.call(s.red, 'place_block', { item: 'door', at: 'home' })).toEqual({ ok: false, message: 'A zombie is in the way.' });
    s.zombies.restore({ night: 1, zombies: [] });
    const r = s.call(s.red, 'place_block', { item: 'door', at: 'home' });
    const hung = doorOfHome(s.world, home)!;
    expect(r).toEqual({ ok: true, message: hungMessage(hung.id) });
    expect(hung.pos).toEqual(old.pos);
    expect(sheltered(s.world, inside)).toBe(true);
    s.world.removeObject(hung.id);                                           // smashed again
    s.at(s.red, inside.x, inside.y);
    s.hold(s.red, 'door');
    expect(s.call(s.red, 'place_block', { item: 'door', at: `${inside.x},${inside.y}` }).ok).toBe(true);   // 1.5 m in from it
    expect(doorOfHome(s.world, home)?.pos).toEqual(old.pos);
  });

  it("a partner who moved in re-hangs the shared home's door, and sets a chest down in that home", { timeout: 30_000 }, () => {
    const cfg = zombiesOn({ ...fullWorld(1), homes: 2 });
    const s = setup(generateWorld(cfg), cfg, (owner) => (owner === 'agent-1' ? 'agent-2' : null));   // Blue lives in Red's home
    const { home, old, inward } = smashed(s);
    s.at(s.blue, old.pos.x - inward.x * 1.25, old.pos.y - inward.y * 1.25);
    s.hold(s.blue, 'door');
    const r = s.call(s.blue, 'place_block', { item: 'door', at: `${old.pos.x},${old.pos.y}` });
    const hung = doorOfHome(s.world, home)!;
    expect(r).toEqual({ ok: true, message: hungMessage(hung.id) });
    expect(hung.pos).toEqual(old.pos);
    const along = { x: inward.y, y: -inward.x };                             // along the door wall
    s.at(s.blue, old.pos.x + inward.x * 1.5, old.pos.y + inward.y * 1.5);
    s.hold(s.blue, 'chest');
    const spot = { x: old.pos.x + inward.x * 1.25 + along.x, y: old.pos.y + inward.y * 1.25 + along.y };
    const set = s.call(s.blue, 'place_block', { item: 'chest', at: `${spot.x},${spot.y}` });
    const chest = s.objectsOf('chest').find((c) => c.state.owner === s.blue.id);
    expect(set).toEqual({ ok: true, message: `You set down your chest (${chest?.id}).` });
  });

  // H1 fix round (leftover 48): while its home has no door, a doorway Red built inside it takes a door there; a spot
  // elsewhere inside still names the home's own doorway.
  it('a doorway Red built inside its doorless home takes the door; other spots inside still name the home\'s doorway', { timeout: 30_000 }, () => {
    const cfg = zombiesOn({ ...fullWorld(1), homes: 2 });
    const s = setup(generateWorld(cfg), cfg);
    const { home, old, inward } = smashed(s);
    const along = { x: inward.y, y: -inward.x };                             // along the door wall
    const at = (u: number, v: number) => ({ x: old.pos.x + inward.x * u + along.x * v, y: old.pos.y + inward.y * u + along.y * v });
    // An inner wall of Red's own 3 m in from the door wall, one voxel thick and 2.5 m tall, wall to wall, with a 1 m
    // opening in its middle under a lintel 2 m up.
    const inside = at(1.5, 0);
    const floor = s.world.grid.standH(inside.x, inside.y);
    const area = home.state.area as { x0: number; x1: number; y0: number; y1: number };
    for (let v = -3; v <= 3; v += 0.25) {
      for (let h = 0.125; h < 2.5; h += 0.25) {
        if (Math.abs(v) < 0.5 && h < 2) continue;                             // the opening
        const p = at(3.125, v);
        if (p.x <= area.x0 || p.x >= area.x1 || p.y <= area.y0 || p.y >= area.y1) continue;
        s.world.setBlock(...s.world.grid.cellOf(p.x, p.y, floor + h), B.StoneBrick, s.red.id);
      }
    }
    s.nav.rebuild(area.x0 - 1, area.y0 - 1, area.x1 + 1, area.y1 + 1);
    s.at(s.red, inside.x, inside.y);
    s.hold(s.red, 'door');
    const gap = at(3.125, 0);
    const r = s.call(s.red, 'place_block', { item: 'door', at: `${gap.x},${gap.y}` });
    expect(r.ok, r.message).toBe(true);
    const hung = s.objectsOf('door').find((d) => d.state.owner === s.red.id && dist2(d.pos, old.pos) > 1);
    expect(hung, 'a door in the inner doorway').toBeDefined();
    expect(dist2(hung!.pos, gap)).toBeLessThan(0.75);
    expect(doorOfHome(s.world, home)).toBeNull();                            // the home's own doorway is still empty
    s.hold(s.red, 'door');
    const r2 = s.call(s.red, 'place_block', { item: 'door', at: `${inside.x},${inside.y}` });   // a spot inside, no doorway there
    expect(r2.ok, r2.message).toBe(true);
    expect(doorOfHome(s.world, home)?.pos).toEqual(old.pos);
  });

  // H1 (Task 3.9 re-review, point 3): for a partner who moved in, "home" is the home it lives in, the shared one.
  it('a partner who moved in hangs the shared home\'s door at "home", and walks there with go_to home', { timeout: 30_000 }, () => {
    const cfg = zombiesOn({ ...fullWorld(1), homes: 2 });
    const s = setup(generateWorld(cfg), cfg, (owner) => (owner === 'agent-1' ? 'agent-2' : null));   // Blue lives in Red's home
    const { home, old, inward } = smashed(s);
    s.at(s.blue, old.pos.x - inward.x * 1.25, old.pos.y - inward.y * 1.25);
    s.hold(s.blue, 'door');
    expect(s.call(s.blue, 'place_block', { item: 'door', at: 'home' })).toEqual({ ok: true, message: hungMessage(doorOfHome(s.world, home)?.id ?? '') });
    expect(doorOfHome(s.world, home)?.pos).toEqual(old.pos);
    expect(s.call(s.blue, 'go_to', { target: 'home' }).message.startsWith(`You set off for the ${home.name} (${home.id})`)).toBe(true);
  });
});

describe("place_block's line (Task 3.9 review, Ruling GB)", () => {
  it('speaks of doors and chests only while the run has craft, which makes them', () => {
    const run: RunConfig = { ...defaultRunConfig(fullWorld(1)), agents: ([0, 1] as SlotIndex[]).map((i) => defaultAgent(i, 'fake', 'm')) };
    const line = (cfg: RunConfig): string => systemPrompt({
      name: 'Red', tools: toolsFor(cfg), askMood: true, personalPrompt: '', island: cfg.world.island, paceSeconds: 10, law: lawFor(cfg, 'agent-1'), home: null,
    }).split('\n').find((l) => l.startsWith('place_block('))!;
    // Task 4.12's shorter words, given to Stage 3's line at the lane merge.
    expect(line(run)).toContain(': Set a held block down there, on the ground or on blocks, a door you made into a doorway you built, '
      + 'or a chest you made onto the ground, from within 2 m.');
    const off = line({ ...run, world: { ...run.world, toolsOff: ['craft'] } });
    expect(off).toContain(': Set a held block down there, on the ground or on blocks, from within 2 m.');
    expect(off).not.toMatch(/door|chest/);
  });
});
