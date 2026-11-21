import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { bigWorld, classicWorld, defaultAgent, fullWorld, type SlotIndex, type WorldConfig } from '../shared/config';
import type { AgentBody, GeneratedWorld, WorldObject } from '../shared/entities';
import type { RunEvent, RunEventBody } from '../shared/events';
import { dist2, type XY } from '../shared/geometry';
import { ActionQueue } from './actionQueue';
import { bedTop, besideBed } from './beds';
import { killAgent } from './death';
import { DOORWAY_M, DOOR_OPEN_M, INWARD, ROOM_MAX_CELLS, findRoom, refreshRooms, stepDoors } from './doors';
import { Homes, inRect } from './law/homes';
import { NavGrid, navCellAt } from './nav';
import { buildObservation } from './observe';
import { Rng } from './rng';
import { indoors, sheltered, wallBetween, zombieBarred } from './shelter';
import { Sightings } from './sightings';
import { flatGenerated, withAgent } from './testing';
import { zombieHit } from './tools/combat';
import { CELL } from './voxels';
import { World } from './world';
import { generateWorld } from './worldgen';
import { WINDOW_SILL_M, type Side } from './worldgen/structures';
import type { Rect } from './worldgen/terrain';
import { ZombieDirector, type Zombie } from './zombies';

// Task 3.5 (Ruling LH, P4): doors open for agents and shut behind them; zombies never pass a doorway, open or shut; an
// agent is safe from them only inside a closed room whose door is shut. Full island, version 2, five houses unless said.

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const gens = new Map<string, GeneratedWorld>();
/** A fresh copy of an island (each generated once), zombies on. */
function island(base: WorldConfig, homes = 5): World {
  const cfg = { ...base, homes, events: { ...base.events, zombies: true } };
  const key = `${cfg.island}-${homes}-${cfg.law.enforcement}`;
  let gen = gens.get(key);
  if (!gen) gens.set(key, (gen = generateWorld(cfg)));
  return new World(cfg, { ...gen, grid: gen.grid.clone(), objects: clone(gen.objects), items: clone(gen.items), places: clone(gen.places), spawns: clone(gen.spawns) }, 3600);
}

const doorOf = (w: World, slot: number): WorldObject => [...w.objects.values()].find((o) => o.kind === 'door' && o.state.slot === slot)!;
const areaOf = (d: WorldObject): Rect => d.state.area as Rect;
/** `m` metres from the door straight in (negative: out). */
const along = (d: WorldObject, m: number): XY => {
  const n = INWARD[d.state.side as Side];
  return { x: d.pos.x + n.x * m, y: d.pos.y + n.y * m };
};
const put = (w: World, a: AgentBody, p: XY): void => { a.pos = { x: p.x, y: p.y, h: w.grid.standH(p.x, p.y) }; };
const NIGHT_22 = (w: World) => w.clock.tAt(1, 22, 0);

/** A night on an island: the zombie director, hits through the zombie-hit path, and the doors stepped every tick. */
function night(w: World) {
  const nav = new NavGrid(w);
  const dir = new ZombieDirector(new Rng(7));
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: w.t, ...e } as RunEvent); };
  const hits: [string, number][] = [];
  const kill = (a: AgentBody, cause: string) => killAgent(w, a, cause, new ActionQueue(), emit);
  const onHit = (a: AgentBody, dmg: number) => { hits.push([a.id, dmg]); zombieHit(w, a, dmg, kill); };
  w.clock.t = NIGHT_22(w);
  refreshRooms(w, nav);
  const run = (seconds: number, each?: () => void) => {
    for (let n = 0; n < Math.round(seconds / 0.1); n++) {
      w.clock.advance(0.1);
      w.clock.t = Math.round(w.clock.t * 1000) / 1000;
      stepDoors(w);
      dir.step(w, nav, 0.1, emit, onHit);
      each?.();
    }
  };
  const zombies = (...spots: XY[]): Zombie[] => {
    dir.restore({ night: 1, zombies: spots.map((p, i): Zombie => ({ id: `zombie#${i + 1}`, pos: { x: p.x, y: p.y, h: w.grid.standH(p.x, p.y) }, health: 100, targetId: null, lastHitT: -3 })) });
    return [...dir.zombies.values()];
  };
  return { nav, dir, events, hits, run, zombies };
}

describe('doors open and shut', () => {
  it('a door opens while an agent is within 1 m and shuts when it leaves', () => {
    const w = island(fullWorld(1));
    const d = doorOf(w, 1);
    const red = withAgent(w, 'Red');
    w.takeDelta();
    put(w, red, along(d, -0.9));
    stepDoors(w);
    expect(d.state.open).toBe(true);
    expect(w.takeDelta().objectsChanged.map((o) => o.id)).toEqual([d.id]);
    stepDoors(w);
    expect(w.takeDelta().objectsChanged).toEqual([]);                       // only a change is sent on
    put(w, red, along(d, -1.2));
    stepDoors(w);
    expect(d.state.open).toBe(false);
    put(w, red, along(d, 0.9));                                              // from inside too
    stepDoors(w);
    expect(d.state.open).toBe(true);
    red.pos = { ...red.pos, h: red.pos.h + DOOR_OPEN_M + 2 };                // on the roof above it: no
    stepDoors(w);
    expect(d.state.open).toBe(false);
    red.pos = { ...d.pos };
    red.alive = false;                                                       // a body doesn't hold it open
    stepDoors(w);
    expect(d.state.open).toBe(false);
    red.alive = true;
    red.stunnedUntil = w.t + 10;                                             // Ruling NB: nor one knocked down
    stepDoors(w);
    expect(d.state.open).toBe(false);
    red.stunnedUntil = undefined;
    red.sleep = { startT: 0, untilT: 99999, kind: 'night', bed: null };      // nor a sleeper
    stepDoors(w);
    expect(d.state.open).toBe(false);
    red.sleep = null;
    stepDoors(w);
    expect(d.state.open).toBe(true);                                          // awake and on its feet: open
  });

  it('Ruling NB: a sleeper lying 0.5 m inside its own door leaves it shut, and a housemate in bed stays safe', () => {
    const w = island(fullWorld(1));
    const d = doorOf(w, 1);
    const n = night(w);
    const red = withAgent(w, 'Red');
    const blue = withAgent(w, 'Blue');
    put(w, red, along(d, 0.5));
    red.sleep = { startT: 0, untilT: 99999, kind: 'night', bed: null };
    const bed = [...w.objects.values()].find((o) => o.kind === 'bed' && inRect(o.pos, areaOf(d)))!;
    blue.pos = bedTop(w, bed);
    blue.sleep = { startT: 0, untilT: 99999, kind: 'night', bed: bed.id };
    const [z] = n.zombies(along(d, -4));
    n.run(1);
    expect(d.state.open).toBe(false);
    expect(sheltered(w, blue.pos) && sheltered(w, red.pos)).toBe(true);
    expect(blue.sleep).not.toBeNull();
    expect(z.targetId).toBeNull();
  });

  it("Ruling NB: a sleeper lying 0.5 m outside a neighbour's door leaves that door shut: the neighbour is safe, the sleeper is prey", () => {
    const w = island(fullWorld(1));
    const d2 = doorOf(w, 2);
    const n = night(w);
    const red = withAgent(w, 'Red');
    const blue = withAgent(w, 'Blue');
    put(w, red, along(d2, -0.5));
    red.sleep = { startT: 0, untilT: 99999, kind: 'night', bed: null };
    put(w, blue, along(d2, 2.5));                                             // in its own home, awake
    const [z] = n.zombies(along(d2, -5));                                     // 4.5 m from Red: too far to wake it
    n.run(0.1);
    expect(d2.state.open).toBe(false);
    expect(sheltered(w, blue.pos)).toBe(true);
    expect(sheltered(w, red.pos)).toBe(false);
    expect(z.targetId).toBe(red.id);
    expect(red.sleep).not.toBeNull();
  });

  it('a zombie never opens one', () => {
    const w = island(fullWorld(1));
    const d = doorOf(w, 1);
    const n = night(w);
    n.zombies(along(d, -0.5));
    n.run(0.1);
    expect(d.state.open).toBe(false);
  });
});

describe('zombies and rooms', () => {
  it('zombies never pass a doorway, open or shut', () => {
    const w = island(fullWorld(1));
    const d = doorOf(w, 1);
    const n = night(w);
    const red = withAgent(w, 'Red');
    const blue = withAgent(w, 'Blue');
    put(w, red, along(d, 2.5));
    put(w, blue, along(d, 0.6));                                             // holds the door open from just inside
    const [z] = n.zombies(along(d, -4));
    let nearest = Infinity;
    let inside = false;
    n.run(120, () => {
      nearest = Math.min(nearest, dist2(z.pos, d.pos));
      if (inRect(z.pos, areaOf(d))) inside = true;
    });
    expect(d.state.open).toBe(true);
    expect(z.targetId).not.toBeNull();                                       // it went after them: the door was open
    expect(nearest).toBeGreaterThanOrEqual(DOORWAY_M);
    expect(inside).toBe(false);
    expect(n.hits).toEqual([]);
  });

  it('an agent inside is safe only while the door is shut', () => {
    const w = island(fullWorld(1));
    const d = doorOf(w, 1);
    const n = night(w);
    const red = withAgent(w, 'Red');
    const blue = withAgent(w, 'Blue');
    put(w, red, along(d, 2.5));
    put(w, blue, along(d, 2.5 + 0.8));
    const back = along(d, areaOf(d).y1 - areaOf(d).y0 + 1);                  // 1 m behind the back wall
    const [behind] = n.zombies(back);
    n.run(3);
    expect(sheltered(w, red.pos)).toBe(true);
    expect(behind.targetId).toBeNull();                                       // inside with the door shut: not prey

    blue.pos = { ...d.pos };                                                 // Blue stands in the doorway, on its threshold
    n.run(0.1);
    expect(d.state.open).toBe(true);
    expect(sheltered(w, red.pos)).toBe(false);
    expect(behind.targetId).toBe(red.id);                                     // now Red is prey, though out of reach
    const [, front] = [behind, ...n.zombies(back, along(d, -5)).slice(1)];
    n.run(30);
    expect(front.targetId).toBe(blue.id);
    expect(n.hits.some(([id]) => id === blue.id)).toBe(true);                 // the one in the doorway is hit
    expect(n.hits.some(([id]) => id === red.id)).toBe(false);

    put(w, blue, along(d, 1.5));                                             // Blue steps in: the door shuts
    n.run(0.2);
    expect(d.state.open).toBe(false);
    expect(sheltered(w, red.pos) && sheltered(w, blue.pos)).toBe(true);
    expect([...n.dir.zombies.values()].map((z) => z.targetId)).toEqual([null, null]);
  });

  it('a sleeper in a shut house sleeps through a zombie at its wall, in every house of every size', { timeout: 120_000 }, () => {
    const islands: [WorldConfig, number][] = [
      [fullWorld(1), 3], [fullWorld(1), 5], [fullWorld(1), 10], [classicWorld(1), 4], [classicWorld(1), 7], [classicWorld(1), 10], [bigWorld(1), 10],
    ];
    for (const [base, count] of islands) {
      const w = island(base, count);
      const n = night(w);
      const sleeper = withAgent(w, 'Red');
      for (const home of [...w.objects.values()].filter((o) => o.kind === 'home')) {
        const r = areaOf(doorOf(w, Number(home.state.slot)));
        const where = `${base.island} with ${count} houses, ${home.name}`;
        const bed = [...w.objects.values()].find((o) => o.kind === 'bed' && inRect(o.pos, r))!;
        sleeper.pos = bedTop(w, bed);
        sleeper.sleep = { startT: 0, untilT: 99999, kind: 'night', bed: bed.id };
        // Just outside the wall nearest the bed.
        const outside = [{ x: r.x0 - 0.4, y: bed.pos.y }, { x: r.x1 + 0.4, y: bed.pos.y }, { x: bed.pos.x, y: r.y0 - 0.4 }, { x: bed.pos.x, y: r.y1 + 0.4 }]
          .sort((a, b) => dist2(a, bed.pos) - dist2(b, bed.pos))[0];
        const [z] = n.zombies(outside);
        expect(dist2(z.pos, sleeper.pos), where).toBeLessThanOrEqual(3);
        expect(doorOf(w, Number(home.state.slot)).state.closed, where).toBe(true);
        n.run(0.1);
        expect(sleeper.sleep, where).not.toBeNull();
        expect(z.targetId, where).toBeNull();
      }
    }
  });

  it('a house with a hole in its wall is no shelter', () => {
    const w = island(fullWorld(1));
    const d = doorOf(w, 1);
    const n = night(w);
    const red = withAgent(w, 'Red');
    put(w, red, along(d, 2.5));
    expect(d.state.closed).toBe(true);
    punchHole(w, n.nav, d);
    refreshRooms(w, n.nav);
    expect(d.state.closed).toBe(false);
    expect(indoors(w, red.pos)).toBe(true);
    expect(sheltered(w, red.pos)).toBe(false);
    const [z] = n.zombies(along(d, -6));
    n.run(0.1);
    expect(z.targetId).toBe(red.id);
  });
});

describe('Ruling NC: no hit through a solid wall', () => {
  it('Red asleep in bed, a zombie at the outside wall by the bed, Blue steps into the doorway: no hit lands on Red', () => {
    const w = island(fullWorld(1));
    const d = doorOf(w, 1);
    const r = areaOf(d);
    const n = night(w);
    const red = withAgent(w, 'Red');
    const blue = withAgent(w, 'Blue');
    const bed = [...w.objects.values()].find((o) => o.kind === 'bed' && inRect(o.pos, r))!;
    red.pos = bedTop(w, bed);
    red.sleep = { startT: 0, untilT: 99999, kind: 'night', bed: bed.id };
    put(w, blue, along(d, 6));                                                // away for now
    const outside = [{ x: r.x0 - 0.1, y: bed.pos.y }, { x: r.x1 + 0.1, y: bed.pos.y }, { x: bed.pos.x, y: r.y0 - 0.1 }, { x: bed.pos.x, y: r.y1 + 0.1 }]
      .sort((a, b) => dist2(a, bed.pos) - dist2(b, bed.pos))[0];
    const [z] = n.zombies(outside);
    expect(dist2(z.pos, red.pos)).toBeLessThanOrEqual(1);                     // in reach, but for the wall
    blue.pos = { ...d.pos };                                                  // the door stands open: Red is prey
    n.run(30);
    expect(d.state.open).toBe(true);
    expect(z.targetId).toBe(red.id);
    expect(n.hits.filter(([id]) => id === red.id)).toEqual([]);
  });

  it('Ruling NE: a window counts as a wall: a zombie just outside it never hits the agent just inside, door open or not', () => {
    const w = island(fullWorld(1));
    const d = doorOf(w, 1);
    const r = areaOf(d);
    const n = night(w);
    const red = withAgent(w, 'Red');
    const blue = withAgent(w, 'Blue');
    // Home 1's door is in its south wall, so its windows are in the middle of its west and east walls (Task 3.2).
    expect(d.state.side).toBe('south');
    const cy = (r.y0 + r.y1) / 2;
    put(w, red, { x: r.x0 + 0.5, y: cy });                                    // just inside the west window
    const at = { x: r.x0 - 0.1, y: cy };                                      // just outside it, 0.6 m from Red
    expect(wallBetween(w, at, red.pos, d.pos.h)).toBe(false);                 // the opening: no wall at 1.0 or 1.5 m
    const wallAt = (dh: number) => w.grid.get(...w.grid.cellOf(r.x0 + CELL / 2, cy, d.pos.h + dh));
    expect([wallAt(WINDOW_SILL_M - CELL / 2), wallAt(WINDOW_SILL_M + CELL / 2)]).toEqual([B.Planks, B.Air]);   // the sill, then the opening
    blue.pos = { ...d.pos };                                                  // the door stands open: Red is prey
    const [z] = n.zombies(at);
    n.run(20);
    expect(d.state.open).toBe(true);
    expect(z.targetId).toBe(red.id);
    expect(n.hits.filter(([id]) => id === red.id)).toEqual([]);
  });

  it('a hit still lands through a real hole in the wall', () => {
    const w = island(fullWorld(1));
    const d = doorOf(w, 1);
    const n = night(w);
    punchHole(w, n.nav, d);
    refreshRooms(w, n.nav);
    const r = areaOf(d);
    const red = withAgent(w, 'Red');
    const x = Math.floor((r.x0 + r.x1) / 2 / 0.5) * 0.5 + 0.25;               // the middle of the gap's walk-map cell
    put(w, red, { x, y: r.y0 + 0.5 });                                         // just inside the hole in the back wall
    const at = { x, y: r.y0 - 0.2 };
    expect(wallBetween(w, at, red.pos, d.pos.h)).toBe(false);
    n.zombies(at);
    n.run(5);
    expect(n.hits.some(([id]) => id === red.id)).toBe(true);
  });

  it('a hit still lands across the doorway', () => {
    const w = island(fullWorld(1));
    const d = doorOf(w, 1);
    const n = night(w);
    const red = withAgent(w, 'Red');
    put(w, red, along(d, 0.2));                                               // just inside: it holds the door open
    expect(indoors(w, red.pos)).toBe(true);
    n.zombies(along(d, -0.77));                                               // as near as a zombie comes: 0.97 m off
    n.run(5);
    expect(n.hits.some(([id]) => id === red.id)).toBe(true);
  });
});

describe('a smashed door', () => {
  it('lets a zombie walk into the house after the agent inside', () => {
    const w = island(fullWorld(1));
    const d = doorOf(w, 1);
    const n = night(w);
    const red = withAgent(w, 'Red');
    put(w, red, along(d, 2.5));
    w.removeObject(d.id);
    const [z] = n.zombies(along(d, -4));
    let came = false;
    n.run(40, () => { if (inRect(z.pos, areaOf(d))) came = true; });
    expect(came).toBe(true);
    expect(n.hits.some(([id]) => id === red.id)).toBe(true);
  });
});

/**
 * A gap one walk-map cell wide and 2 m tall in a generated house's back wall, the walk map rebuilt round it: something a
 * body walks through. (One wall voxel alone leaves a cell nobody can stand in: the walk map stays as it was.)
 */
function punchHole(w: World, nav: NavGrid, d: WorldObject): void {
  const r = areaOf(d);
  const n = INWARD[d.state.side as Side];
  const across = n.y !== 0;                                                   // the wall runs east-west
  const mid = across ? (r.x0 + r.x1) / 2 : (r.y0 + r.y1) / 2;
  const cellStart = Math.floor((mid - (across ? w.grid.dims.x0 : w.grid.dims.y0)) / 0.5) * 0.5 + (across ? w.grid.dims.x0 : w.grid.dims.y0);
  const wallAt = n.y > 0 ? r.y1 - CELL / 2 : n.y < 0 ? r.y0 + CELL / 2 : n.x > 0 ? r.x1 - CELL / 2 : r.x0 + CELL / 2;   // the back wall
  const floor = d.pos.h;
  for (const off of [CELL / 2, CELL * 1.5]) {
    const [x, y] = across ? [cellStart + off, wallAt] : [wallAt, cellStart + off];
    for (let h = floor + CELL / 2; h < floor + 2; h += CELL) w.setBlock(...w.grid.cellOf(x, y, h), B.Air);
    nav.rebuildAround(x, y);
  }
}

describe('rooms (findRoom, refreshRooms)', () => {
  it('every generated building is a closed room: the houses of every size, the cabin, the police post and the Big village', { timeout: 120_000 }, () => {
    const police = (cfg: WorldConfig): WorldConfig => ({ ...cfg, law: { ...cfg.law, enforcement: 'police', officer: 'agent-1' } });
    const islands: [WorldConfig, number][] = [
      [police(fullWorld(1)), 1], [fullWorld(1), 4], [fullWorld(1), 5], [fullWorld(1), 7], [police(fullWorld(1)), 10],
      [classicWorld(1), 4], [classicWorld(1), 7], [classicWorld(1), 10], [bigWorld(1), 5], [bigWorld(1), 10],
    ];
    for (const [base, count] of islands) {
      const w = island(base, count);
      const nav = new NavGrid(w);
      for (const d of w.doors()) d.state.closed = false;
      refreshRooms(w, nav);
      for (const d of w.doors()) {
        const room = findRoom(w, nav, d, INWARD[d.state.side as Side], areaOf(d));
        const where = `${base.island} with ${count} houses: ${d.id} (${d.state.slot === undefined ? 'no home' : `home ${d.state.slot}`})`;
        expect(room.closed, where).toBe(true);
        expect(d.state.closed, where).toBe(true);
        // A real flood: at least half the walk-map cells inside the walls (the doorway and tall furniture keep out the rest).
        const inside = insideCells(w, areaOf(d));
        expect(room.cells.length, `${where}: ${room.cells.length} of ${inside}`).toBeGreaterThanOrEqual(inside / 2);
      }
      if (base.island === 'full' && count === 10) expect(w.doors().filter((d) => d.state.slot === undefined)).toHaveLength(2);   // the cabin and the post
      if (base.island === 'big') expect(w.doors()).toHaveLength(4 + count);
    }
  });

  it('refreshRooms works again only after a block changed (or a door came or went)', () => {
    const w = island(fullWorld(1));
    const nav = new NavGrid(w);
    refreshRooms(w, nav);
    const d = doorOf(w, 1);
    d.state.closed = 'stale';
    refreshRooms(w, nav);
    expect(d.state.closed).toBe('stale');                                     // nothing changed: no work
    punchHole(w, nav, d);
    refreshRooms(w, nav);
    expect(d.state.closed).toBe(false);
  });

  it('findRoom: a 2 × 2 m room with walls, a roof and one doorway is closed; without the roof, or with a gap, it is open', () => {
    const make = (roof: boolean, gap: boolean, at = { x: 1, y: 2 - CELL / 2 }) => {
      const w = new World(fullWorld(1), flatGenerated(60, 1), 3600);
      const set = (x0: number, x1: number, y0: number, y1: number, h0: number, h1: number, b: number) => {
        for (let x = x0 + CELL / 2; x < x1; x += CELL) for (let y = y0 + CELL / 2; y < y1; y += CELL) for (let h = h0 + CELL / 2; h < h1; h += CELL) w.setBlock(...w.grid.cellOf(x, y, h), b);
      };
      // Walls one voxel thick round x 0..2, y 0..2, 2.5 m tall, on the ground at h 1; a 1 m doorway in the south wall.
      set(0, 2, 0, CELL, 1, 3.5, B.StoneBrick);
      set(0, 2, 2 - CELL, 2, 1, 3.5, B.StoneBrick);
      set(0, CELL, 0, 2, 1, 3.5, B.StoneBrick);
      set(2 - CELL, 2, 0, 2, 1, 3.5, B.StoneBrick);
      set(0.5, 1.5, 2 - CELL, 2, 1, 3.25, B.Air);
      if (roof) set(0, 2, 0, 2, 3.5, 3.75, B.Roof);
      if (gap) set(0, CELL, 0.5, 1, 1, 3, B.Air);                               // a gap a walk-map cell wide in the west wall
      const nav = new NavGrid(w);
      const door = w.addObject('door', 'door', { ...at, h: 1 }, 0.5, { open: false, closed: true, side: 'south' });
      return findRoom(w, nav, door, INWARD.south, null);
    };
    const closed = make(true, false);
    expect(closed.closed).toBe(true);
    expect(closed.cells.length).toBeGreaterThan(0);
    expect(closed.cells.length).toBeLessThanOrEqual(ROOM_MAX_CELLS);
    expect(make(false, false).closed).toBe(false);
    expect(make(true, true).closed).toBe(false);
    // A door off the voxel grid's lines (Task 3.9, review of 3.5 (c)): the cell 1 m in lies in its doorway, so the flood
    // starts a step farther in rather than finding no room.
    expect(make(true, false, { x: 0.75, y: 2 })).toMatchObject({ closed: true, cells: expect.arrayContaining(closed.cells.slice(0, 1)) });
  });

  it('the cap fits a roomy house: ROOM_MAX_CELLS holds the 121 walk-map cells inside a 6 m house', () => {
    expect(ROOM_MAX_CELLS).toBeGreaterThanOrEqual(144);
  });

  it('a built door keeps its room in its state, and indoors goes by it', () => {
    const w = new World(fullWorld(1), flatGenerated(60, 1), 3600);
    for (let x = CELL / 2; x < 2; x += CELL) for (let y = CELL / 2; y < 2; y += CELL) {
      const edge = x < CELL || x > 2 - CELL || y < CELL || y > 2 - CELL;
      const doorway = y > 2 - CELL && x > 0.5 && x < 1.5;
      for (let h = 1 + CELL / 2; h < 3.75; h += CELL) {
        const b = h > 3.5 ? B.Roof : edge && !(doorway && h < 3.25) ? B.StoneBrick : B.Air;
        if (b !== B.Air) w.setBlock(...w.grid.cellOf(x, y, h), b);
      }
    }
    const nav = new NavGrid(w);
    const door = w.addObject('door', 'door', { x: 1, y: 2 - CELL / 2, h: 1 }, 0.5, { open: false, closed: false, side: 'south' });
    refreshRooms(w, nav);
    expect(door.state.closed).toBe(true);
    const room = door.state.room as number[];
    expect(room).toContain(navCellAt(w, 0.75, 0.75));
    expect(indoors(w, { x: 0.75, y: 0.75 })).toBe(true);
    expect(sheltered(w, { x: 0.75, y: 0.75 })).toBe(true);
    expect(zombieBarred(w, { x: 0.75, y: 0.75 })).toBe(true);
    expect(indoors(w, { x: 5, y: 5 })).toBe(false);
    expect(zombieBarred(w, { x: 5, y: 5 })).toBe(false);
  });
});

describe("besideBed's same-room rule", () => {
  it('a spot outside a window, in reach of the bed with no wall on the line, is not beside it; with the door gone it would be', () => {
    let found = 0;
    for (const count of [3, 5, 10]) {
      const w = island(fullWorld(1), count);
      for (const home of [...w.objects.values()].filter((o) => o.kind === 'home')) {
        const d = doorOf(w, Number(home.state.slot));
        const r = areaOf(d);
        const bed = [...w.objects.values()].find((o) => o.kind === 'bed' && inRect(o.pos, r))!;
        for (let x = bed.pos.x - 1.5; x <= bed.pos.x + 1.5; x += 0.05) {
          for (let y = bed.pos.y - 1.5; y <= bed.pos.y + 1.5; y += 0.05) {
            const p = { x, y, h: w.grid.standH(x, y) };
            if (inRect(p, r) || dist2(p, bed.pos) > 1.45 || Math.abs(p.h - bed.pos.h) > 0.4 || wallBetween(w, p, bed.pos, bed.pos.h)) continue;
            found++;
            expect(besideBed(w, p, bed), `${count} houses, ${home.name}, (${x.toFixed(2)}, ${y.toFixed(2)})`).toBe(false);
            if (found === 1) {
              w.removeObject(d.id);
              expect(besideBed(w, p, bed)).toBe(true);                       // only the room rule kept it out
              w.updateObject(d);                                              // hung again
            }
          }
        }
      }
    }
    expect(found).toBeGreaterThan(0);                                         // the windows do leave such spots
  });
});

/** How many walk-map cells have their centres inside a building's walls (its area less one voxel all round). */
function insideCells(w: World, r: Rect): number {
  let n = 0;
  for (let y = w.grid.dims.y0 + 0.25; y < r.y1; y += 0.5) {
    for (let x = w.grid.dims.x0 + 0.25; x < r.x1; x += 0.5) if (x > r.x0 + CELL && x < r.x1 - CELL && y > r.y0 + CELL && y < r.y1 - CELL) n++;
  }
  return n;
}

describe('the walk map and the rescue', () => {
  it('an agent inside a shut house is not trapped, and walks out through its door', () => {
    for (const [base, count] of [[fullWorld(1), 10], [classicWorld(1), 10], [fullWorld(1), 3]] as const) {
      const w = island(base, count);
      const nav = new NavGrid(w);
      const d = doorOf(w, 1);
      expect(d.state.closed).toBe(true);
      expect(d.state.open).toBe(false);
      const inside = along(d, 1.5);
      expect(nav.isTrapped(inside), `${base.island} ${count}`).toBe(false);
      const out = along(d, -3);
      expect(nav.findPath(inside, out)!.reached, `${base.island} ${count}`).toBe(true);
    }
  });
});

describe('zombieBarred, sheltered, indoors', () => {
  it("smashing a house's door leaves no shelter: zombies are no longer barred from it", () => {
    const w = island(fullWorld(1));
    const d = doorOf(w, 1);
    const mid = along(d, 2);
    expect(zombieBarred(w, mid) && sheltered(w, mid) && indoors(w, mid)).toBe(true);
    expect(zombieBarred(w, along(d, -0.5))).toBe(true);                       // the doorway, from outside
    expect(zombieBarred(w, along(d, -1))).toBe(false);
    w.removeObject(d.id);
    expect(zombieBarred(w, mid)).toBe(false);
    expect(sheltered(w, mid)).toBe(false);
    expect(indoors(w, mid)).toBe(false);
  });

  it('zombieBarred is cheap: 1000 calls on the Big island with ten homes in under 20 ms', () => {
    const w = island(bigWorld(1), 10);
    const spots = Array.from({ length: 1000 }, (_, i) => ({ x: -60 + (i % 40) * 3, y: -40 + Math.floor(i / 40) * 4 }));
    for (const p of spots) zombieBarred(w, p);                                // warm up
    // The best of five rounds, so a machine busy with other work doesn't fail it.
    const rounds = Array.from({ length: 5 }, () => {
      const t0 = performance.now();
      for (const p of spots) zombieBarred(w, p);
      return performance.now() - t0;
    });
    expect(Math.min(...rounds)).toBeLessThan(20);
  });
});

describe('the night notice', () => {
  it('the night notice says doors keep zombies out', () => {
    const w = island(fullWorld(1));
    w.clock.t = w.clock.tAt(1, 20, 0) - 0.1;
    w.clock.advance(0.1);
    const lines = new ZombieDirector(new Rng(1)).step(w, new NavGrid(w), 0.1, () => {}, () => {});
    expect(lines).toEqual(["Night falls. Zombies are coming out of the sea. They can't open doors: inside a building with its door shut you are safe from them, and they keep away from lit fires."]);
    const flat = new World({ ...fullWorld(1), events: { ...fullWorld(1).events, zombies: true } }, flatGenerated(), 3600);
    flat.clock.t = flat.clock.tAt(1, 20, 0);
    expect(new ZombieDirector(new Rng(1)).step(flat, new NavGrid(flat), 0.1, () => {}, () => {}))
      .toEqual(['Night falls. Zombies are coming out of the sea. They keep away from lit fires.']);
  });
});

describe('what agents see', () => {
  const look = (w: World, a: AgentBody, homes: Homes) => buildObservation({ world: w, agent: a, results: [], heard: [], events: [], nudge: false, notebookLength: 0, homes });

  it("YOU SEE says whether a door is shut or open, and whose home's door it is", () => {
    const w = island(fullWorld(1));
    const homes = new Homes(new Sightings());
    homes.assign(w, [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')]);
    const red = withAgent(w, 'Red');
    withAgent(w, 'Blue');
    const d1 = doorOf(w, 1);
    put(w, red, along(d1, -2));
    expect(look(w, red, homes)).toContain(`- ${d1.id} (door, shut) (yours) 2 m `);
    put(w, red, along(d1, -0.9));
    stepDoors(w);
    expect(look(w, red, homes)).toContain(`- ${d1.id} (door, open) (yours) `);
    const d2 = doorOf(w, 2);
    put(w, red, along(d2, -2));
    stepDoors(w);
    expect(look(w, red, homes)).toContain(`- ${d2.id} (door, shut) (Blue's) 2 m `);
    const cabin = w.doors().find((d) => d.state.slot === undefined)!;
    put(w, red, along(cabin, -2));
    expect(look(w, red, homes)).toContain(`- ${cabin.id} (door, shut) 2 m `);
  });

  it("an agent inside sees its room's door from anywhere inside, shut or open, however far it is", () => {
    for (const homesCount of [5, 3]) {                                         // 5 m houses (the presets') and 6 m ones
      const w = island(fullWorld(1), homesCount);
      const homes = new Homes(new Sightings());
      homes.assign(w, [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')]);
      const red = withAgent(w, 'Red');
      const blue = withAgent(w, 'Blue');
      const door = doorOf(w, 1);
      const bed = [...w.objects.values()].find((o) => o.kind === 'bed' && inRect(o.pos, areaOf(door)))!;
      red.pos = bedTop(w, bed);
      put(w, blue, along(door, -6));
      stepDoors(w);
      expect(dist2(red.pos, door.pos), `${homesCount} houses`).toBeGreaterThan(3);
      expect(look(w, red, homes), `${homesCount} houses`).toContain(`- ${door.id} (door, shut) (yours) `);
      blue.pos = { ...door.pos };                                               // Blue in the doorway
      stepDoors(w);
      expect(look(w, red, homes), `${homesCount} houses`).toContain(`- ${door.id} (door, open) (yours) `);
      expect(look(w, blue, homes)).toContain(`- ${door.id} (door, open) (Red's) `);
    }
  });

  it("Ruling MU: on Classic with ten houses, from where Red starts, other homes' furniture is left out and the island's things are back in view", () => {
    const w = island(classicWorld(1), 10);
    const homes = new Homes(new Sightings());
    homes.assign(w, Array.from({ length: 10 }, (_, i) => defaultAgent(i as SlotIndex, 'fake', 'm')));
    const red = withAgent(w, 'Red');
    const seen = look(w, red, homes);
    for (const kind of ['bed', 'table', 'home']) expect(seen, kind).not.toMatch(new RegExp(`\\(${kind}\\)`));
    expect(seen).not.toMatch(privateChestLine(w));
    // Before, from here it saw two of the island's things (block#4 and the big rock) among ten houses' beds, tables,
    // chests, nameplates and doors; now the four nearest: the blocks 8 and 9 m north are back.
    const nearest = [...w.items.values()].sort((x, y) => dist2(x.pos, red.pos) - dist2(y.pos, red.pos)).slice(0, 4);
    expect(nearest.map((i) => i.id).sort()).toEqual(['big_rock#1', 'block#1', 'block#2', 'block#4']);
    for (const it of nearest) expect(seen, it.id).toContain(`- ${it.id} (${it.kind})`);
    // Nameplates and doors only within 3 m: its own door, 2 m off, shows.
    for (const o of [...w.objects.values()].filter((x) => x.kind === 'nameplate' || x.kind === 'door')) {
      expect(seen.includes(`${o.id} (${o.kind}`), o.id).toBe(dist2(o.pos, red.pos) <= 3);
    }
    // Inside its own home it sees its own bed, table and chest.
    put(w, red, along(doorOf(w, 1), 1.5));
    const home = look(w, red, homes);
    for (const kind of ['bed', 'table', 'chest', 'home']) expect(home, kind).toMatch(new RegExp(`\\(${kind}\\)`));
  });
});

/** A regular expression for any private chest's line (one that is not common). */
function privateChestLine(w: World): RegExp {
  const ids = [...w.objects.values()].filter((o) => o.kind === 'chest' && o.state.common !== true).map((o) => o.id);
  return new RegExp(`- (${ids.join('|')}) \\(chest\\)`);
}
