import { beforeAll, describe, expect, it } from 'vitest';
import { ALL_ILLEGAL, bigWorld, classicWorld, defaultAgent, fullWorld, type AgentId, type SlotIndex } from '../shared/config';
import type { GeneratedWorld } from '../shared/entities';
import { ActionQueue } from './actionQueue';
import { killAgent, stepDeaths } from './death';
import { Homes, homeArea, homeOwnerAt } from './law/homes';
import { NavGrid } from './nav';
import { Rng } from './rng';
import { comebackPlace, sheltered, zombieBarred } from './shelter';
import { Sightings } from './sightings';
import { makeWorld, withAgent } from './testing';
import { World } from './world';
import { generateWorld } from './worldgen';
import { BIG } from './worldgen/bigLayout';
import { FULL } from './worldgen/layout';
import { ZombieDirector } from './zombies';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
/** Task 3.5's door opening distance (P4): a body within 1 m of a door holds it open. */
const DOOR_OPEN_M = 1;
let gen: GeneratedWorld;
beforeAll(() => { gen = generateWorld(bigWorld(1)); });

function bigIsland(): World {
  const cfg = bigWorld(1);
  return new World(cfg, { ...gen, objects: clone(gen.objects), items: clone(gen.items), places: clone(gen.places), spawns: clone(gen.spawns) }, 3600);
}

const middle = (r: { x0: number; x1: number; y0: number; y1: number }) => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });
const inRect = (p: { x: number; y: number }, r: { x0: number; x1: number; y0: number; y1: number }) => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;

const NIGHT_FALLS_DOORS = "Night falls. Zombies are coming out of the sea. They can't open doors: inside a building with its door shut you are safe from them, and they keep away from lit fires.";

describe('shelters on the Big island', () => {
  it('every home and the town hall, police station, library and shop keep zombies out (Task 3.5: by their doors); the square does not', () => {
    const w = bigIsland();
    for (const r of [...BIG.homes, BIG.townHall, BIG.police, BIG.library, BIG.shop]) expect(zombieBarred(w, middle(r)) && sheltered(w, middle(r))).toBe(true);
    expect(zombieBarred(w, { x: 28, y: 22 })).toBe(false);
    expect(zombieBarred(w, { x: -45, y: 30 })).toBe(false);
  });

  it("the night's notice says they can't open doors", () => {
    const w = bigIsland();
    w.cfg.events.zombies = true;
    w.clock.t = w.clock.tAt(1, 20, 0);
    const lines = new ZombieDirector(new Rng(1)).step(w, new NavGrid(w), 0.1, () => {}, () => {});
    expect(lines).toEqual([NIGHT_FALLS_DOORS]);
  });
});

describe('the Full police post as a shelter (Ruling DT)', () => {
  const night = (w: World) => {
    w.cfg.events.zombies = true;
    w.clock.t = w.clock.tAt(1, 20, 0);
    return new ZombieDirector(new Rng(1)).step(w, new NavGrid(w), 0.1, () => {}, () => {});
  };

  it("in a police run zombies can't get into the post either, and the night's notice names it", () => {
    const cfg = { ...fullWorld(1), law: { enforcement: 'police' as const, officer: 'agent-1' as AgentId, illegal: { ...ALL_ILLEGAL } } };
    const w = new World(cfg, generateWorld(cfg), 3600);
    expect(zombieBarred(w, middle(FULL.police))).toBe(true);
    expect(zombieBarred(w, middle(FULL.police.cell))).toBe(true);
    expect(zombieBarred(w, middle(FULL.house))).toBe(true);
    expect(night(w)).toEqual([NIGHT_FALLS_DOORS]);
  });

  it('a laws-only Full island has only the house', () => {
    const w = makeWorld('full');
    expect(zombieBarred(w, middle(FULL.police))).toBe(false);
    expect(zombieBarred(w, middle(FULL.house))).toBe(true);
    expect(night(w)).toEqual([NIGHT_FALLS_DOORS]);
  });
});

describe('coming back to life (one rule for the place and the words)', () => {
  it('on the Big island an agent comes back inside its own home', () => {
    const w = bigIsland();
    const red = withAgent(w, 'Red');
    const blue = withAgent(w, 'Blue');
    new Homes(new Sightings()).assign(w, [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')]);
    expect(comebackPlace(w, 'agent-2')?.words).toBe('at your home');
    killAgent(w, blue, 'thirst', new ActionQueue(), () => {});
    w.clock.t = 1000;
    stepDeaths(w, w.cfg, new Map<AgentId, number>([[blue.id, 0]]), () => {});
    expect(blue.alive).toBe(true);
    expect(inRect(blue.pos, BIG.homes[1])).toBe(true);
    expect(blue.pos.h).toBe(w.grid.standH(blue.pos.x, blue.pos.y));
    expect(sheltered(w, blue.pos)).toBe(true);
    expect(red.alive).toBe(true);
  });

  it('a Big agent without a home (none assigned) comes back where it started', () => {
    const w = bigIsland();
    const red = withAgent(w, 'Red');
    expect(comebackPlace(w, 'agent-1')).toBeNull();
    killAgent(w, red, 'thirst', new ActionQueue(), () => {});
    w.clock.t = 1000;
    stepDeaths(w, w.cfg, new Map<AgentId, number>([[red.id, 0]]), () => {});
    expect(red.pos).toEqual(w.spawns[0]);
  });

  it('a dead agent comes back to life in its own house, on the Full and Classic islands too, every house size (Task 3.4)', { timeout: 120_000 }, () => {
    const inwardOf = (side: unknown) => (side === 'north' ? { x: 0, y: 1 } : side === 'south' ? { x: 0, y: -1 } : side === 'west' ? { x: 1, y: 0 } : { x: -1, y: 0 });
    for (const [base, count] of [[fullWorld(1), 2], [fullWorld(1), 5], [fullWorld(1), 10], [classicWorld(1), 2], [classicWorld(1), 5], [classicWorld(1), 10], [bigWorld(1), 2], [bigWorld(1), 10]] as const) {
      const cfg = { ...base, homes: count };
      const w = new World(cfg, generateWorld(cfg), 3600);
      const ten = Array.from({ length: count }, (_, i) => defaultAgent(i as SlotIndex, 'fake', 'm'));
      new Homes(new Sightings()).assign(w, ten);
      const sides = new Set<unknown>();
      for (const a of ten) {
        const where = `${cfg.island} (${count} houses) ${a.name}`;
        const home = [...w.objects.values()].find((o) => o.kind === 'home' && o.state.owner === a.id)!;
        const door = [...w.objects.values()].find((o) => o.kind === 'door' && o.state.slot === home.state.slot)!;
        sides.add(door.state.side);
        const back = comebackPlace(w, a.id);
        expect(back?.words, where).toBe('at your home');
        const spot = back!.spot();
        expect(homeOwnerAt(w, spot), where).toBe(a.id);                       // inside its own home, not in the doorway
        expect(spot.h, where).toBe(w.grid.standH(spot.x, spot.y));
        expect(spot.h, where).toBe(home.pos.h);                                // on its floor
        expect(Math.hypot(spot.x - door.pos.x, spot.y - door.pos.y), where).toBeGreaterThan(DOOR_OPEN_M);
        // 1.5 m in from the door, straight in
        const n = inwardOf(door.state.side);
        expect((spot.x - door.pos.x) * n.x + (spot.y - door.pos.y) * n.y, where).toBeCloseTo(1.5, 6);
      }
      if (cfg.island === 'classic' && count === 10) expect([...sides].sort()).toEqual(['east', 'north', 'south', 'west']);
    }
  });

  it('dying on the Full island, an agent comes back in its own house, and is told so', { timeout: 30_000 }, () => {
    const w = makeWorld('full');
    const red = withAgent(w, 'Red');
    const blue = withAgent(w, 'Blue');
    new Homes(new Sightings()).assign(w, [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')]);
    killAgent(w, blue, 'thirst', new ActionQueue(), () => {});
    w.clock.t = 1000;
    stepDeaths(w, w.cfg, new Map<AgentId, number>([[blue.id, 0]]), () => {});
    expect(blue.alive).toBe(true);
    expect(homeOwnerAt(w, blue.pos)).toBe('agent-2');
    expect(red.alive).toBe(true);
  });

  it('without a home it comes back where it started; a home whose door is gone still takes it in, in its middle', () => {
    const w = makeWorld('classic');
    expect(comebackPlace(w, 'agent-1')).toBeNull();                         // no homes assigned
    new Homes(new Sightings()).assign(w, [defaultAgent(0, 'fake', 'm')]);
    const home = [...w.objects.values()].find((o) => o.kind === 'home' && o.state.owner === 'agent-1')!;
    for (const o of [...w.objects.values()]) if (o.kind === 'door' && o.state.slot === home.state.slot) w.removeObject(o.id);
    const spot = comebackPlace(w, 'agent-1')!.spot();
    const r = homeArea(home);
    expect(spot).toMatchObject({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2, h: home.pos.h });
    expect(homeOwnerAt(w, spot)).toBe('agent-1');
  });
});
