import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import type { AgentBody } from '../shared/entities';
import type { RunEvent, RunEventBody } from '../shared/events';
import { dist2 } from '../shared/geometry';
import { killAgent } from './death';
import { ActionQueue } from './actionQueue';
import { NavGrid } from './nav';
import { Rng } from './rng';
import { stepDoors } from './doors';
import { roomDoorAt, sheltered } from './shelter';
import { buildObservation } from './observe';
import { makeWorld, withAgent } from './testing';
import { zombieHit } from './tools/combat';
import { ZombieDirector, type Zombie } from './zombies';
import type { World } from './world';

// Ruling BZ: the night's notice says how to be safe, the same for every model (Task 3.5: by doors, on any island with one).
const NIGHT_FALLS_DOORS = "Night falls. Zombies are coming out of the sea. They can't open doors: inside a building with its door shut you are safe from them, and they keep away from lit fires.";
const NIGHT_FALLS_NO_HOUSE = 'Night falls. Zombies are coming out of the sea. They keep away from lit fires.';
const NIGHT = 1800;                               // 20:00 on the first day (dayLengthSec 3600, the clock starts at 08:00)
const DAWN = 3150;                                // 05:00 on the second day

function rig(kind: 'flat' | 'full' = 'flat', opts: { zombies?: boolean } = {}) {
  const world = makeWorld(kind);
  world.cfg.events.zombies = opts.zombies ?? true;
  const nav = new NavGrid(world);
  const rng = new Rng(7);
  const dir = new ZombieDirector(rng);
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
  const hits: [string, number][] = [];
  const queues = new Map<string, ActionQueue>();
  const kill = (a: AgentBody, cause: string) => killAgent(world, a, cause, queues.get(a.id) ?? new ActionQueue(), emit);
  const onHit = (a: AgentBody, dmg: number) => { hits.push([a.id, dmg]); zombieHit(world, a, dmg, kill); };
  const lines: string[] = [];
  /** Steps `seconds` of island time from the world's current clock; `each` sees the state after every tick. */
  const run = (seconds: number, each?: () => void) => {
    for (let n = 0; n < Math.round(seconds / 0.1); n++) {
      world.clock.advance(0.1);
      world.clock.t = Math.round(world.clock.t * 1000) / 1000;
      stepDoors(world);                                            // as the run does, after everyone has moved (Task 3.5)
      lines.push(...dir.step(world, nav, 0.1, emit, onHit));
      each?.();
    }
  };
  const at = (a: AgentBody, x: number, y: number) => { a.pos = { x, y, h: world.grid.standH(x, y) }; };
  /** Puts zombies in as if they had spawned earlier this night. */
  const put = (...spots: [number, number][]): Zombie[] => {
    const zombies = spots.map(([x, y], i): Zombie => ({ id: `zombie#${i + 1}`, pos: { x, y, h: world.grid.standH(x, y) }, health: 100, targetId: null, lastHitT: -2 }));
    dir.restore({ night: 1, zombies });
    return [...dir.zombies.values()];
  };
  const attacks = () => events.filter((e): e is Extract<RunEvent, { type: 'attack' }> => e.type === 'attack');
  return { world, nav, rng, dir, events, hits, lines, run, at, put, attacks, onHit };
}

const sandUnder = (w: World, z: Zombie): boolean => {
  const [i, j] = w.grid.cellOf(z.pos.x, z.pos.y, 0);
  return w.grid.get(i, j, w.grid.topSolid(i, j)) === B.Sand;
};

describe('zombies at night', () => {
  it('at 20:00 on the first night three zombies come out on sand, and everyone is told once', () => {
    const r = rig('full');
    r.world.clock.t = NIGHT - 0.1;
    r.run(0.1);
    expect(r.world.clock.hourOfDay()).toBeCloseTo(20, 6);
    expect(r.dir.zombies.size).toBe(3);
    for (const z of r.dir.zombies.values()) {
      expect(sandUnder(r.world, z)).toBe(true);
      expect(z.health).toBe(100);
    }
    expect([...r.dir.zombies.keys()]).toEqual(['zombie#1', 'zombie#2', 'zombie#3']);
    expect(r.lines).toEqual([NIGHT_FALLS_DOORS]);
    expect(r.events.filter((e) => e.type === 'world_event')).toMatchObject([{ kind: 'zombies', text: NIGHT_FALLS_DOORS }]);
    r.run(5);
    expect(r.dir.zombies.size).toBe(3);                            // no second batch the same night
    expect(r.lines).toHaveLength(1);
  });

  // Three Full islands are built here (about 2 s alone), so it gets room when the machine is busy.
  it('the batch grows by one a night (2 + the day) and stops at 8', { timeout: 20_000 }, () => {
    for (const [day, count] of [[2, 4], [6, 8], [9, 8]] as const) {
      const r = rig('full');
      r.world.clock.t = r.world.clock.tAt(day, 20, 0);
      r.run(0.1);
      expect(r.dir.zombies.size).toBe(count);
    }
  });

  it('a zombie closes in on an agent standing 20 m away', () => {
    const r = rig();
    const a = withAgent(r.world);
    r.at(a, 0, 0);
    r.world.clock.t = NIGHT;
    const [z] = r.put([-20, 0]);
    r.run(10);
    expect(z.targetId).toBe(a.id);
    const d = dist2(z.pos, a.pos);
    expect(d).toBeGreaterThan(8);
    expect(d).toBeLessThan(11.5);                                  // 1.0 m/s: about 10 m in 10 s
    r.run(15);
    expect(dist2(z.pos, a.pos)).toBeLessThan(1.5);
  });

  it('ignores an agent farther than 25 m and wanders instead', () => {
    const r = rig();
    const a = withAgent(r.world);
    r.at(a, 0, 0);
    r.world.clock.t = NIGHT;
    const [z] = r.put([-29, 0]);
    r.run(0.1);
    expect(z.targetId).toBeNull();
    expect(r.hits).toEqual([]);
  });

  it('within 1 m it does 5 damage every 3 s (Ruling BZ), emitting an attack by the zombie each time', () => {
    const r = rig();
    const a = withAgent(r.world);
    r.at(a, 0, 0);
    r.world.clock.t = NIGHT;
    r.put([0.6, 0]);
    r.run(7);
    expect(r.hits).toEqual([['agent-1', 5], ['agent-1', 5], ['agent-1', 5]]);
    expect(a.vitals!.health).toBe(85);
    expect(r.attacks()).toEqual([
      { t: 1800.1, type: 'attack', by: 'zombie', zombie: 'zombie#1', target: 'agent-1', damage: 5 },
      { t: 1803.1, type: 'attack', by: 'zombie', zombie: 'zombie#1', target: 'agent-1', damage: 5 },
      { t: 1806.1, type: 'attack', by: 'zombie', zombie: 'zombie#1', target: 'agent-1', damage: 5 },
    ]);
    expect(r.events.some((e) => e.type === 'crime')).toBe(false);
  });

  it("a zombie's attack event names it (Task 5.3: the island draws which one struck)", () => {
    const r = rig();
    r.world.cfg.vitals = { hunger: false, thirst: false, sleep: false, health: true };
    const [a, b] = [withAgent(r.world), withAgent(r.world, 'Blue')];
    r.at(a, 0, 0);
    r.at(b, 20, 0);
    r.world.clock.t = NIGHT;
    r.put([0.6, 0], [20.6, 0]);
    r.run(0.2);
    expect(r.attacks().map((e) => [e.zombie, e.target]).sort()).toEqual([['zombie#1', 'agent-1'], ['zombie#2', 'agent-2']]);
    expect(r.attacks().every((e) => e.by === 'zombie')).toBe(true);
  });

  it('a full-health agent next to one zombie lives about a minute, two decision turns (Ruling BZ)', () => {
    const r = rig();
    const a = withAgent(r.world);
    r.at(a, 0, 0);
    r.world.clock.t = NIGHT;
    r.put([0.6, 0]);
    r.run(55);
    expect(a.alive).toBe(true);
    r.run(5);
    expect(a.alive).toBe(false);
    expect(r.hits).toHaveLength(20);
  });

  it('on an island without a door the notice names lit fires only (Ruling BZ)', () => {
    const r = rig();
    r.world.clock.t = NIGHT - 0.1;
    r.run(0.1);
    expect(r.lines).toEqual([NIGHT_FALLS_NO_HOUSE]);
  });

  it('a zombie 1.5 m away does not hit', () => {
    const r = rig();
    const a = withAgent(r.world);
    r.at(a, 0, 0);
    r.world.clock.t = NIGHT;
    const [z] = r.put([1.5, 0]);
    r.run(0.1);
    expect(r.hits).toEqual([]);
    expect(z.pos.x).toBeLessThan(1.5);                             // it is stepping closer
  });

  it('kills an agent with 5 health or less left: "killed by a zombie"', () => {
    const r = rig();
    const a = withAgent(r.world);
    r.at(a, 0, 0);
    a.vitals!.health = 5;
    r.world.clock.t = NIGHT;
    r.put([0.6, 0]);
    r.run(0.5);
    expect(a.alive).toBe(false);
    expect(r.events.filter((e) => e.type === 'death')).toMatchObject([{ agentId: 'agent-1', cause: 'killed by a zombie' }]);
    r.run(5);
    expect(r.hits).toHaveLength(1);                                // nothing left to hit
  });

  it('with every vital off a hit knocks the agent down, never a crash or a silent nothing (Review Focus 1)', () => {
    const r = rig();
    r.world.cfg.vitals = { hunger: false, thirst: false, sleep: false, health: false };
    const a = withAgent(r.world);
    expect(a.vitals).toBeUndefined();
    r.at(a, 0, 0);
    const ball = r.world.addItem('ball', { x: 0, y: 0, h: 1 });
    ball.heldBy = a.id;
    ball.owner = a.id;
    a.inventory.push(ball.id);
    r.world.clock.t = NIGHT;
    r.put([0.6, 0]);
    r.run(0.2);
    expect(r.hits).toEqual([['agent-1', 5]]);
    expect(a.alive).toBe(true);
    expect(a.stunnedUntil).toBeCloseTo(r.world.t - 0.1 + 10, 6);
    expect(a.inventory).toEqual([]);
    expect(ball).toMatchObject({ heldBy: null, owner: 'agent-1' });   // Ruling OG: knocked loose, it keeps its owner
    expect(r.attacks()).toHaveLength(1);
  });

  it('does not hit an agent that is already knocked down: three zombies around it for 25 s knock it down once each time it is up', () => {
    const r = rig();
    r.world.cfg.vitals = { hunger: false, thirst: false, sleep: false, health: false };
    const a = withAgent(r.world);
    r.at(a, 0, 0);
    r.world.clock.t = NIGHT;
    r.put([0.6, 0], [-0.6, 0], [0, 0.6]);
    r.run(25);
    // Down at 20:00 for 10 s, up and down again at once, and again: three knock-downs, not one every 3 s from each zombie.
    expect(r.attacks().map((e) => e.t)).toEqual([1800.1, 1810.1, 1820.1]);
    expect(a.alive).toBe(true);
  });

  it('an agent inside the house is never reached, while one outside the door is', () => {
    const r = rig('full');
    const inside = withAgent(r.world);
    r.at(inside, 14, 3);
    r.world.clock.t = NIGHT;
    const [z] = r.put([14, 9]);
    let intruded = false;
    r.run(90, () => { if (z.pos.x >= 10 && z.pos.x <= 18 && z.pos.y >= 0 && z.pos.y <= 6) intruded = true; });
    expect(intruded).toBe(false);
    expect(r.hits).toEqual([]);
    expect(inside.vitals!.health).toBe(100);
    expect(z.targetId).toBeNull();

    const outside = withAgent(r.world, 'Blue');
    r.at(outside, 14, 7.2);
    z.pos = { x: 14, y: 12, h: r.world.grid.standH(14, 12) };
    r.run(20);
    expect(r.hits.some(([id]) => id === 'agent-2')).toBe(true);
    expect(r.hits.some(([id]) => id === 'agent-1')).toBe(false);
  });

  it('a zombie right at the door cannot step in and the agent just inside (more than 1 m from the door) is untouched', () => {
    const r = rig('full');
    const inside = withAgent(r.world);
    r.at(inside, 14, 4.7);                                         // 1.2 m in from the cabin's door (14, 5.875): it stays shut
    r.world.clock.t = NIGHT;
    const [z] = r.put([14, 6.7]);
    let intruded = false;
    r.run(30, () => { if (z.pos.x >= 10 && z.pos.x <= 18 && z.pos.y >= 0 && z.pos.y <= 6) intruded = true; });
    expect(r.hits).toEqual([]);
    expect(intruded).toBe(false);
    expect(Math.hypot(z.pos.x - 14, z.pos.y - 5.875)).toBeGreaterThanOrEqual(0.75);   // never in the doorway
  });

  it('a lit campfire keeps zombies 5 m or more away', () => {
    const r = rig();
    const a = withAgent(r.world);
    r.at(a, 0, 0);
    r.world.addObject('campfire', 'campfire', { x: 0, y: 0.5, h: r.world.grid.standH(0, 0.5) }, 1.5, { lit: true });
    r.world.clock.t = NIGHT;
    const [z] = r.put([-20, 0], [9, 3]);
    const [z2] = [...r.dir.zombies.values()].slice(1);
    let nearest = Infinity;
    r.run(90, () => { for (const q of [z, z2]) nearest = Math.min(nearest, dist2(q.pos, { x: 0, y: 0.5 })); });
    expect(nearest).toBeGreaterThanOrEqual(5);
    expect(dist2(z.pos, { x: 0, y: 0.5 })).toBeLessThan(6.5);     // it did come up to the edge
    expect(r.hits).toEqual([]);
  });

  it('a fire lit under a zombie drives it out to 5 m', () => {
    const r = rig();
    r.world.clock.t = NIGHT;
    const [z] = r.put([2, 0]);
    r.world.addObject('campfire', 'campfire', { x: 0, y: 0, h: r.world.grid.standH(0, 0) }, 1.5, { lit: true });
    r.run(6);
    expect(dist2(z.pos, { x: 0, y: 0 })).toBeGreaterThanOrEqual(5);
  });

  it('an unlit campfire does not stop them', () => {
    const r = rig();
    const a = withAgent(r.world);
    r.at(a, 0, 0);
    r.world.addObject('campfire', 'campfire', { x: 0, y: 0.5, h: r.world.grid.standH(0, 0.5) }, 1.5, { lit: false });
    r.world.clock.t = NIGHT;
    r.put([-12, 0]);
    r.run(20);
    expect(r.hits.length).toBeGreaterThan(0);
  });

  it('wakes a sleeper within 3 m and says why; one farther off sleeps on', () => {
    const r = rig();
    const near = withAgent(r.world);
    const far = withAgent(r.world, 'Blue');
    r.at(near, 0, 0);
    r.at(far, 0, 12);
    for (const a of [near, far]) a.sleep = { startT: 0, untilT: 99999, kind: 'night', bed: null };
    r.world.clock.t = NIGHT;
    r.put([2.5, 0]);
    r.run(0.1);
    expect(near.sleep).toBeNull();
    expect(near.wakeReason).toBe('A zombie came close and woke you up.');
    expect(far.sleep).not.toBeNull();
  });

  it('a sleeper in the house is not woken by a zombie outside the wall; one in the open still is (Task 1.10)', () => {
    const r = rig('full');
    const inside = withAgent(r.world);
    r.at(inside, 14, 4.5);                                         // its door shut: more than 1 m from it (Task 3.5)
    const open = withAgent(r.world, 'Blue');
    r.at(open, -20, -20);
    for (const a of [inside, open]) a.sleep = { startT: 0, untilT: 99999, kind: 'night', bed: null };
    r.world.clock.t = NIGHT;
    r.put([14, 7.2], [-18.5, -20]);
    r.run(0.1);
    expect(inside.sleep).not.toBeNull();
    expect(open.sleep).toBeNull();
  });

  it('a sleeper in a room that is not closed is still not woken through its wall, as it is never hit through one (whole-branch review sim m-3)', () => {
    const r = rig('full');
    const inside = withAgent(r.world);
    r.at(inside, 14, 1.2);                                         // by the north wall, far from the door (south)
    inside.sleep = { startT: 0, untilT: 99999, kind: 'night', bed: null };
    const door = roomDoorAt(r.world, inside.pos)!;
    door.state.closed = false;                                     // a hole somewhere: not safe, so prey
    r.world.clock.t = NIGHT;
    r.put([14, -0.8]);                                             // outside that wall, 2 m off
    r.run(0.1);
    expect(sheltered(r.world, inside.pos)).toBe(false);
    expect(inside.sleep).not.toBeNull();
  });

  it('one rule for safe (Task 3.5): a sleeper out in a boat is not prey, so a zombie on the shore beside it does not wake it either', () => {
    const r = rig();
    const rider = withAgent(r.world);
    r.at(rider, 0, 0);
    rider.sleep = { startT: 0, untilT: 99999, kind: 'night', bed: null };
    r.world.addObject('boat', 'boat', { ...rider.pos }, 1, { stop: null, riderId: rider.id });
    r.world.clock.t = NIGHT;
    const [z] = r.put([2, 0]);
    r.run(0.1);
    expect(rider.sleep).not.toBeNull();
    expect(z.targetId).toBeNull();
  });

  it('at dawn (05:00) every zombie crumbles into sand', () => {
    const r = rig('full');
    r.world.clock.t = NIGHT - 0.1;
    r.run(0.1);
    expect(r.dir.zombies.size).toBe(3);
    r.world.clock.t = DAWN - 0.2;
    r.run(0.1);
    expect(r.dir.zombies.size).toBe(3);                            // 04:59
    r.run(0.1);
    expect(r.world.clock.hourOfDay()).toBeGreaterThanOrEqual(5);
    expect(r.dir.zombies.size).toBe(0);
    expect(r.lines.at(-1)).toBe('The zombies crumble into sand.');
    expect(r.events.filter((e) => e.type === 'world_event').map((e) => (e as { text: string }).text)).toEqual([
      NIGHT_FALLS_DOORS, 'The zombies crumble into sand.',
    ]);
    r.run(3);
    expect(r.lines).toHaveLength(2);
  });

  it('with the zombies toggle off none ever spawn, through a whole night', () => {
    const r = rig('full', { zombies: false });
    r.world.clock.t = NIGHT - 0.1;
    r.run(0.1);
    r.run(100);
    r.world.clock.t = r.world.clock.tAt(2, 2, 0);
    r.run(10);
    expect(r.dir.zombies.size).toBe(0);
    expect(r.lines).toEqual([]);
    expect(r.events).toEqual([]);
  });

  it('serializes and restores mid-night: the same zombies, no new batch, and the same future', () => {
    const a = rig('full');
    a.world.clock.t = NIGHT - 0.1;
    a.run(30);
    const saved = JSON.parse(JSON.stringify(a.dir.serialize())) as unknown;
    const b = rig('full');
    b.world.clock.t = a.world.t;
    b.rng.state = a.rng.state;                                     // the run's snapshot keeps the rng too
    b.dir.restore(saved);
    expect([...b.dir.zombies.values()]).toEqual([...a.dir.zombies.values()]);
    a.run(20);
    b.run(20);
    expect(b.dir.zombies.size).toBe(3);
    expect(b.lines).toEqual([]);                                   // it does not announce the night again
    expect([...b.dir.zombies.values()]).toEqual([...a.dir.zombies.values()]);
  });

  it('is deterministic: the same seed gives the same night', () => {
    const go = () => {
      const r = rig('full');
      r.world.clock.t = NIGHT - 0.1;
      r.run(40);
      return JSON.stringify(r.dir.serialize());
    };
    expect(go()).toBe(go());
  });

  it('reset() clears every zombie; the rest of that night stays quiet, and the next night brings a batch', () => {
    const r = rig('full');
    r.world.clock.t = NIGHT - 0.1;
    r.run(0.1);
    r.dir.reset();
    expect(r.dir.zombies.size).toBe(0);
    r.run(5);
    expect(r.dir.zombies.size).toBe(0);
    r.world.clock.t = r.world.clock.tAt(2, 20, 0);
    r.run(0.1);
    expect(r.dir.zombies.size).toBe(4);
  });

  it('hurt() takes health and removes a zombie at 0: 34 a hit, three hits', () => {
    const r = rig();
    r.world.clock.t = NIGHT;
    r.put([5, 5]);
    expect(r.dir.hurt('zombie#1', 34)).toEqual({ health: 66, killed: false });
    expect(r.dir.hurt('zombie#1', 34)).toEqual({ health: 32, killed: false });
    expect(r.dir.hurt('zombie#1', 34)).toEqual({ health: 0, killed: true });
    expect(r.dir.zombies.size).toBe(0);
    expect(r.dir.hurt('zombie#1', 34)).toBeNull();
  });
});

describe('zombies in observations', () => {
  const observe = (r: ReturnType<typeof rig>, a: AgentBody) =>
    buildObservation({ world: r.world, agent: a, results: [], heard: [], events: [], nudge: false, notebookLength: 0, zombies: [...r.dir.zombies.values()] });

  it('lists a zombie in sight like "zombie#2 (zombie) 8 m north, coming closer"', () => {
    const r = rig();
    const a = withAgent(r.world);
    r.at(a, 0, 0);
    r.world.clock.t = NIGHT;
    const zs = r.put([30, 30], [0, -8], [0, -9]);
    zs[1].targetId = a.id;
    const text = observe(r, a);
    expect(r.world.clock.sightRange()).toBe(8);
    expect(text).toContain('- zombie#2 (zombie) 8 m north, coming closer');
    expect(text).not.toContain('zombie#1');                         // 42 m away
    expect(text).not.toContain('zombie#3');                         // 9 m: out of sight at night
  });

  it('a zombie that is not after this agent is wandering or after someone else', () => {
    const r = rig();
    const a = withAgent(r.world);
    const b = withAgent(r.world, 'Blue');
    r.at(a, 0, 0);
    r.at(b, 10, 10);
    r.world.clock.t = NIGHT;
    const zs = r.put([0, 5], [5, 0]);
    zs[1].targetId = b.id;
    const text = observe(r, a);
    expect(text).toContain('- zombie#1 (zombie) 5 m south, wandering');
    expect(text).toContain('- zombie#2 (zombie) 5 m east, going after Blue');
  });
});
