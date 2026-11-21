import { beforeAll, describe, expect, it } from 'vitest';
import { Notebook } from '../../agents/notebook';
import { B } from '../../shared/blocks';
import { ALL_ILLEGAL, bigWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentConfig, type AgentId, type RunConfig } from '../../shared/config';
import type { AgentBody, GeneratedWorld, Item } from '../../shared/entities';
import type { RunEvent, RunEventBody } from '../../shared/events';
import { dist2, type XY } from '../../shared/geometry';
import { ITEM_DEFS } from '../../shared/items';
import { ActionQueue } from '../actionQueue';
import { FlightTracker } from '../flights';
import { NavGrid } from '../nav';
import { buildObservation } from '../observe';
import { Rng } from '../rng';
import { Sightings } from '../sightings';
import { makeWorld, withAgent } from '../testing';
import { ALL_TOOLS, toolsFor } from '../tools';
import { lightTorchFrom, stepTorches } from '../tools/fire';
import { RecordBook, executeCall, type ToolContext } from '../tools/registry';
import { stepUntilIdle } from '../tools/testkit';
import { CELL } from '../voxels';
import { World } from '../world';
import { generateWorld } from '../worldgen';
import { BIG } from '../worldgen/bigLayout';
import { ZombieDirector, type Zombie } from '../zombies';
import { CrimeBook } from './crimes';
import { BURNED, FIRE, FLAMMABLE, Fire, burnAgents, burningCellsIn, burnedLine } from './fire';
import { Homes } from './homes';

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const EPS = 1e-6;

let big: GeneratedWorld;
let full: GeneratedWorld;
beforeAll(() => {
  big = generateWorld(bigWorld(1));
  full = generateWorld(fullWorld(1));
});

/** A fresh copy of a generated island (its voxels, objects and items), on a 1-hour day. */
function island(kind: 'big' | 'full'): World {
  const gen = kind === 'big' ? big : full;
  return new World(kind === 'big' ? bigWorld(1) : fullWorld(1),
    { ...gen, grid: gen.grid.clone(), objects: clone(gen.objects), items: clone(gen.items), places: clone(gen.places), spawns: clone(gen.spawns) }, 3600);
}

const cellAt = (w: World, x: number, y: number, h: number): number => w.grid.index(...w.grid.cellOf(x, y, h));
const put = (w: World, x: number, y: number, h: number, b: number): number => {
  w.grid.set(...w.grid.cellOf(x, y, h), b);
  return cellAt(w, x, y, h);
};
const blockOf = (w: World, cell: number): number => w.grid.data[cell];

/** A fire on a world with a recorder of its events, its deltas' fire cells (with when each started) and a clock to step. */
function burner(w: World, crimes?: CrimeBook) {
  const fire = new Fire(crimes);
  const rng = new Rng(7);
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: w.t, ...e } as RunEvent); };
  const started = new Map<number, number>();
  const ended: number[] = [];
  let max = 0;
  /** Moves the clock on by `seconds` in `dt` steps (the clock first, as the run does); `each` sees the state after every step. */
  const run = (seconds: number, dt = 0.5, each?: () => void) => {
    for (let n = 0; n < Math.round(seconds / dt); n++) {
      w.clock.advance(dt);
      w.clock.t = Math.round(w.clock.t * 1000) / 1000;
      fire.step(w, dt, rng, emit);
      const d = w.takeDelta();
      for (const c of d.fires.started) if (!started.has(c)) started.set(c, w.t);
      ended.push(...d.fires.ended);
      max = Math.max(max, fire.burningCount());
      each?.();
    }
  };
  return { fire, rng, events, emit, started, ended, run, max: () => max };
}

describe('Fire: what burns', () => {
  it('igniting Grass or Stone returns false; planks, leaves and a flower (dry grass, Ruling AW) catch', () => {
    const w = makeWorld('flat');
    const { fire } = burner(w);
    expect(fire.ignite(w, cellAt(w, 0, 0, 0.9), null)).toBe(false);              // the grass the island stands on
    expect(fire.ignite(w, put(w, 1, 0, 1.1, B.Stone), null)).toBe(false);
    expect(fire.ignite(w, put(w, 1, 1, 1.1, B.Air), null)).toBe(false);
    expect(fire.burningCount()).toBe(0);
    expect(fire.ignite(w, put(w, 2, 0, 1.1, B.Planks), null)).toBe(true);
    expect(fire.ignite(w, put(w, 3, 0, 1.1, B.Leaves), null)).toBe(true);
    expect(fire.ignite(w, put(w, 4, 0, 1.1, B.FlowerRed), null)).toBe(true);
    expect(fire.burningCount()).toBe(3);
    expect(FLAMMABLE).not.toContain(B.Grass);
    expect(FLAMMABLE).toEqual(expect.arrayContaining([B.Planks, B.Log, B.Leaves, B.PalmLeaves, B.Bush, B.Roof, B.Cloth, B.FlowerRed, B.FlowerYellow, B.FlowerWhite]));
  });

  it('a burning cell does not catch again, and the running track never burns', () => {
    const w = makeWorld('flat');
    const { fire } = burner(w);
    const plank = put(w, 0, 2, 1.1, B.Planks);
    expect(fire.ignite(w, plank, null)).toBe(true);
    expect(fire.ignite(w, plank, null)).toBe(false);
    expect(fire.ignite(w, put(w, 1, 2, 1.1, B.Track), null)).toBe(false);
    expect(fire.ignite(w, put(w, 2, 2, 1.1, B.TrackLine), null)).toBe(false);
    expect(fire.burningCount()).toBe(1);
  });

  it('the planks of the bridge the running track crosses never burn (world version 2; version 3 has no track, Task TR)', () => {
    const cfg = { ...fullWorld(1), worldgenVersion: 2 };
    const w = new World(cfg, generateWorld(cfg), 3600);
    expect(island('full').trackBridge.size).toBe(0);
    const { fire } = burner(w);
    const deck = [...w.trackBridge].find((c) => blockOf(w, c) === B.Planks)!;
    expect(deck).toBeDefined();
    expect(fire.ignite(w, deck, null)).toBe(false);
  });

  it('at 2,000 burning cells further ignitions are refused, and spreading stops there', () => {
    const w = makeWorld('flat');
    const { fire, run } = burner(w);
    let lit = 0;
    for (let x = -20; x < 20 && lit < FIRE.maxBurning; x += CELL) {
      for (let y = -20; y < 20 && lit < FIRE.maxBurning; y += CELL) if (fire.ignite(w, put(w, x, y, 1.1, B.Planks), null)) lit++;
    }
    expect(fire.burningCount()).toBe(FIRE.maxBurning);
    expect(fire.ignite(w, put(w, 25, 25, 1.1, B.Planks), null)).toBe(false);
    run(20, 0.5, () => expect(fire.burningCount()).toBeLessThanOrEqual(FIRE.maxBurning));
    expect(fire.burningCount()).toBe(FIRE.maxBurning);                          // its neighbours (more planks) had no room
  });
});

describe('Fire: spreading and burning out', () => {
  it('a lit cabin wall spreads only to flammable neighbours, and every burning cell turns to Air after 60 s', () => {
    const w = island('full');
    const b = burner(w);
    const floor = w.grid.standH(14, 3);                                          // inside the house (x 10..18, y 0..6)
    const wall = cellAt(w, 10.625, 0.125, floor + 0.6);
    expect(blockOf(w, wall)).toBe(B.Planks);
    const before = new Map<number, number>();
    expect(b.fire.ignite(w, wall, null)).toBe(true);
    expect(w.takeDelta().fires.started).toEqual([wall]);
    b.started.set(wall, w.t);
    b.run(400, 0.5, () => {
      for (const [cell, t0] of b.started) {
        if (!before.has(cell)) before.set(cell, blockOf(w, cell));
        if (w.t >= t0 + FIRE.burnSeconds - EPS) {
          expect(blockOf(w, cell), `cell ${cell} lit at ${t0}`).toBe(B.Air);
          expect(b.fire.isBurning(cell)).toBe(false);
        } else {
          expect(b.fire.isBurning(cell)).toBe(true);
        }
      }
    });
    expect(b.started.size).toBeGreaterThan(50);                                  // it did spread
    for (const [cell, block] of before) expect(FLAMMABLE, `cell ${cell} was block ${block}`).toContain(block);
    // The stone fireplace in that wall and the ground under the house never caught.
    const fireplace = [...w.objects.values()].find((o) => o.kind === 'fireplace')!;
    for (const c of fireplace.state.cells as number[]) expect(b.started.has(c)).toBe(false);
  });

  it('a seeded forest fire ends within 30 minutes (1800 s) and never has more than 2,000 cells burning', () => {
    const w = island('full');
    const b = burner(w);
    const trees = [...w.objects.values()].filter((o) => o.kind === 'tree');
    let lit = 0;
    trees.forEach((o, n) => { if (n % 3 === 0 && b.fire.ignite(w, cellAt(w, o.pos.x, o.pos.y, o.pos.h + CELL / 2), null)) lit++; });
    expect(lit).toBeGreaterThan(15);
    let endedAt = Infinity;
    b.run(1800, 1, () => { if (endedAt === Infinity && b.fire.burningCount() === 0) endedAt = w.t; });
    expect(b.fire.burningCount()).toBe(0);
    expect(endedAt).toBeLessThanOrEqual(1800);
    expect(b.max()).toBeLessThanOrEqual(FIRE.maxBurning);
    expect(b.max()).toBeGreaterThan(500);                                        // a real forest fire, not a fizzle
    expect(b.started.size).toBeGreaterThan(2000);
  });

  it("a fire spreads only during its first FIRE.spreadsFor seconds, so it is always over by then plus 60 s", () => {
    const w = makeWorld('flat');
    const b = burner(w);
    // A 20 m long plank fence: plenty of fuel, one way to go.
    for (let x = -10; x < 10; x += CELL) put(w, x, 5.125, 1.1, B.Planks);
    expect(b.fire.ignite(w, cellAt(w, -9.875, 5.125, 1.1), null)).toBe(true);
    b.run(FIRE.spreadsFor + FIRE.burnSeconds + 1);
    expect(b.fire.burningCount()).toBe(0);
    const last = Math.max(...b.started.values());
    expect(last).toBeLessThanOrEqual(FIRE.spreadsFor + EPS);
  });

  it("a storm's extinguishAll stops a forest fire: nothing burns or catches after it", () => {
    const w = island('full');
    const b = burner(w);
    for (const o of [...w.objects.values()].filter((x) => x.kind === 'tree').slice(0, 10)) b.fire.ignite(w, cellAt(w, o.pos.x, o.pos.y, o.pos.h + CELL / 2), null);
    b.run(100);
    expect(b.fire.burningCount()).toBeGreaterThan(10);
    const burning = b.fire.burningCells();
    b.fire.extinguishAll();
    expect(b.fire.burningCount()).toBe(0);
    const edits = w.edits.size;
    b.ended.length = 0;
    b.run(100);
    expect(b.fire.burningCount()).toBe(0);
    expect(w.edits.size).toBe(edits);                                            // nothing more burned to Air
    expect(new Set(b.ended)).toEqual(new Set(burning));                           // the live view is told each one went out
    for (const c of burning) expect(blockOf(w, c)).not.toBe(B.Air);              // put out, not burned
  });
});

describe('Fire: what burns away with its cells', () => {
  it("a tree's trunk foot burning out takes the tree; a chest's cell takes the chest and its things fall out, owners kept", () => {
    const w = makeWorld('flat');
    const b = burner(w);
    const foot = put(w, 0.125, 0.125, 1.1, B.Log);
    put(w, 0.125, 0.125, 1.35, B.Log);
    const tree = w.addObject('tree', 'oak tree', { x: 0.125, y: 0.125, h: 1 }, 0.125);
    const lid = put(w, 4.125, 0.125, 1.1, B.Planks);
    const shell: Item = { id: 'shell#9', kind: 'shell', pos: { x: 0, y: 0, h: 0 }, vel: null, heldBy: null, owner: 'agent-2', meta: {} };
    const chest = w.addObject('chest', 'chest', { x: 4.125, y: 0.125, h: 1 }, 0.5, { cells: [lid], items: [shell] });
    b.fire.ignite(w, foot, null);
    b.fire.ignite(w, lid, null);
    b.run(30);
    expect(w.objects.has(tree.id)).toBe(true);
    expect(w.objects.has(chest.id)).toBe(true);
    b.run(31);
    expect(w.objects.has(tree.id)).toBe(false);
    expect(w.objects.has(chest.id)).toBe(false);
    const spilled = w.items.get('shell#9')!;
    expect(spilled).toMatchObject({ owner: 'agent-2', heldBy: null });
    expect(dist2(spilled.pos, chest.pos)).toBeLessThan(1.5);
  });

  it('a sign catches through the cell it stands in and burns away; a stone well next to fire stays', () => {
    const w = makeWorld('flat');
    const b = burner(w);
    const sign = w.addObject('sign', 'sign', { x: 2.125, y: 2.125, h: 1 }, 0.3, { text: 'hi', author: 'agent-1', t: 0 });
    const where = cellAt(w, 2.125, 2.125, 1.1);
    expect(b.fire.ignite(w, where, 'agent-1')).toBe(true);                        // the sign is what burns there
    const well = w.addObject('well', 'well', { x: 6, y: 6, h: 1 }, 1);
    b.run(61);
    expect(w.objects.has(sign.id)).toBe(false);
    expect(w.objects.has(well.id)).toBe(true);
    expect(blockOf(w, where)).toBe(B.Air);
  });
});

describe('Fire: saving', () => {
  it('serialize and restore keep every burning cell, its age and its fire; a fresh fire restores garbage as nothing', () => {
    const w = makeWorld('flat');
    const b = burner(w);
    for (let x = 0; x < 3; x += CELL) put(w, x, 0.125, 1.1, B.Planks);
    b.fire.ignite(w, cellAt(w, 0.125, 0.125, 1.1), 'agent-1');
    b.run(25);
    const saved = JSON.parse(JSON.stringify(b.fire.serialize())) as unknown;
    const back = new Fire();
    back.restore(saved);
    expect(back.burningCells()).toEqual(b.fire.burningCells());
    expect(burningCellsIn(saved)).toEqual(b.fire.burningCells());
    // Both go on the same way from here.
    const r1 = new Rng(3), r2 = new Rng(3);
    const w2 = makeWorld('flat');
    for (let x = 0; x < 3; x += CELL) put(w2, x, 0.125, 1.1, B.Planks);
    w2.clock.t = w.t;
    for (const c of b.fire.burningCells()) expect(blockOf(w2, c)).toBe(B.Planks);
    for (let n = 0; n < 80; n++) {
      w.clock.advance(1); w2.clock.advance(1);
      b.fire.step(w, 1, r1, () => {});
      back.step(w2, 1, r2, () => {});
      expect(back.burningCells()).toEqual(b.fire.burningCells());
    }
    const empty = new Fire();
    empty.restore(undefined);
    empty.restore({ nonsense: true });
    expect(empty.burningCount()).toBe(0);
    expect(burningCellsIn(null)).toEqual([]);
  });
});

describe('Fire: agents in it', () => {
  it('an agent standing in or next to fire loses FIRE.damage health; one 2 m away is fine', () => {
    const w = makeWorld('flat');
    const b = burner(w);
    const red = withAgent(w, 'Red');
    const blue = withAgent(w, 'Blue');
    red.pos = { x: 0.125, y: 0.125, h: 1 };
    blue.pos = { x: 2.6, y: 0.125, h: 1 };
    b.fire.ignite(w, put(w, 0.375, 0.125, 1.1, B.Planks), null);                    // the cell right next to Red's feet
    const killed: string[] = [];
    const told = burnAgents(w, b.fire, (a, cause) => { killed.push(`${a.id}:${cause}`); a.alive = false; });
    expect(red.vitals!.health).toBe(100 - FIRE.damage);
    expect(red.vitals!.hurtBy).toBe(BURNED);
    expect(blue.vitals!.health).toBe(100);
    expect(told).toEqual([{ agent: red, damage: FIRE.damage }]);
    expect(burnedLine(30)).toBe('You were burned (-30 health).');
    red.vitals!.health = FIRE.damage;
    burnAgents(w, b.fire, (a, cause) => { killed.push(`${a.id}:${cause}`); a.alive = false; });
    expect(killed).toEqual([`agent-1:${BURNED}`]);
  });

  it('standing on a burning floor counts; with health off the agent is only told "It\'s too hot here."', () => {
    const w = makeWorld('flat');
    w.cfg.vitals.health = false;
    const b = burner(w);
    const red = withAgent(w, 'Red');
    const floor = put(w, 5.125, 5.125, 1.1, B.Planks);
    red.pos = { x: 5.125, y: 5.125, h: 1.25 };
    b.fire.ignite(w, floor, null);
    const told = burnAgents(w, b.fire);
    expect(told).toEqual([{ agent: red, damage: 0 }]);                          // the run tells it TOO_HOT
    expect(red.vitals!.health).toBe(100);
  });

  it('a sleeper next to fire wakes up', () => {
    const w = makeWorld('flat');
    const b = burner(w);
    const red = withAgent(w, 'Red');
    red.pos = { x: 0.125, y: 0.125, h: 1 };
    red.sleep = { startT: 0, untilT: 1000, kind: 'night', bed: null };
    b.fire.ignite(w, put(w, 0.375, 0.125, 1.1, B.Planks), null);
    burnAgents(w, b.fire);
    expect(red.sleep).toBeNull();
    expect(red.wakeReason).toMatch(/fire/);
  });
});

describe('Fire: zombies and observations', () => {
  it('zombies keep 5 m away from burning cells as from lit fires', () => {
    const w = makeWorld('flat');
    w.cfg.events.zombies = true;
    const b = burner(w);
    const nav = new NavGrid(w);
    const dir = new ZombieDirector(new Rng(7));
    w.clock.t = 1800;                                                            // night
    const z: Zombie = { id: 'zombie#1', pos: { x: 2, y: 0, h: 1 }, health: 100, targetId: null, lastHitT: -2 };
    dir.restore({ night: 1, zombies: [z] });
    b.fire.ignite(w, put(w, 0.125, 0.125, 1.1, B.Planks), null);
    for (let n = 0; n < 60; n++) {
      w.clock.advance(0.1);
      dir.step(w, nav, 0.1, () => {}, () => {}, b.fire.heatPoints(w));
    }
    expect(dist2(dir.list()[0].pos, { x: 0.125, y: 0.125 })).toBeGreaterThanOrEqual(5);
  });

  it('an agent sees "FIRE: 12 m north-east, spreading." for the nearest fire in sight, and "dying down" once it no longer spreads', () => {
    const w = makeWorld('flat');
    const b = burner(w);
    const red = withAgent(w, 'Red');
    red.pos = { x: 0, y: 0, h: 1 };
    const obs = () => buildObservation({ world: w, agent: red, results: [], heard: [], events: [], nudge: false, notebookLength: 0, fire: b.fire });
    expect(obs()).not.toContain('FIRE:');
    b.fire.ignite(w, put(w, 8.5, -8.5, 1.1, B.Planks), null);
    expect(obs()).toContain('FIRE: 12 m north-east, spreading.');
    w.clock.t = FIRE.spreadsFor + 1;
    b.fire.ignite(w, put(w, 0, 3.125, 1.1, B.Leaves), null);                      // a newer fire, nearer: still spreading
    expect(obs()).toContain('FIRE: 3 m south, spreading.');
  });

  it('"dying down" when the nearest fire is past its spreading time', () => {
    const w = makeWorld('flat');
    const b = burner(w);
    const red = withAgent(w, 'Red');
    red.pos = { x: 0, y: 0, h: 1 };
    b.fire.ignite(w, put(w, 0, 3.125, 1.1, B.Planks), null);
    w.clock.t = FIRE.spreadsFor + 1;
    const o = buildObservation({ world: w, agent: red, results: [], heard: [], events: [], nudge: false, notebookLength: 0, fire: b.fire });
    expect(o).toContain('FIRE: 3 m south, dying down.');
  });
});

// ---------- the tools ----------

/** Red, Blue and Green on a world, homes assigned where there are homes, each with its own tool context. */
function rig(w: World = makeWorld('flat'), illegal = ALL_ILLEGAL) {
  const [red, blue, green] = ['Red', 'Blue', 'Green'].map((n) => withAgent(w, n));
  const agents: AgentConfig[] = ([0, 1, 2] as const).map((i) => defaultAgent(i, 'fake', 'm'));
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: w.t, ...e } as RunEvent); };
  const sightings = new Sightings();
  const crimes = new CrimeBook(sightings, illegal);
  const homes = new Homes(sightings);
  homes.assign(w, agents);
  const fire = new Fire(crimes);
  const rng = new Rng(7);
  const run: RunConfig = { ...defaultRunConfig(w.cfg), agents };
  const nav = new NavGrid(w);
  const mods = { raining: false };
  const jailed = new Set<AgentId>();
  const ctxs = new Map<AgentId, ToolContext>();
  const ctx = (a: AgentBody): ToolContext => {
    let c = ctxs.get(a.id);
    if (!c) {
      c = {
        world: w, agent: a, run, nav, notebook: new Notebook(), rng, emit, records: new RecordBook(), flights: new FlightTracker(),
        sys: { sightings, crimes, homes, fire, mods, jailed: (id) => jailed.has(id) },
      };
      ctxs.set(a.id, c);
    }
    return c;
  };
  const call = (a: AgentBody, tool: string, args: Record<string, unknown> = {}) => executeCall(ctx(a), { tool, args }, ALL_TOOLS);
  /** One decision run to the end through an action queue (walks and timed activities included). */
  const decide = (a: AgentBody, calls: { tool: string; args: Record<string, unknown> }[], seconds = 60): string[] => {
    const q = new ActionQueue();
    const out = q.accept(ctx(a), calls, ALL_TOOLS);
    for (let s = 0; s < seconds && (q.current || q.pending.length); s += 0.1) {
      out.push(...q.step(ctx(a), 0.1, ALL_TOOLS));
      w.clock.advance(0.1);
      w.clock.t = Math.round(w.clock.t * 1000) / 1000;
      fire.step(w, 0.1, rng, emit);
    }
    return out;
  };
  /** Steps the fire alone, as the run does between decisions. */
  const burn = (seconds: number) => {
    for (let n = 0; n < Math.round(seconds / 0.5); n++) { w.clock.advance(0.5); fire.step(w, 0.5, rng, emit); }
  };
  const at = (a: AgentBody, p: XY) => { a.pos = { x: p.x, y: p.y, h: w.grid.standH(p.x, p.y) }; };
  const holdTorch = (a: AgentBody): Item => {
    const stick = w.addItem('stick', a.pos);
    stick.heldBy = a.id;
    stick.owner = a.id;
    a.inventory.push(stick.id);
    return lightTorchFrom(w, a, stick);
  };
  const crimesOf = () => events.filter((e): e is Of<'crime'> => e.type === 'crime');
  const fireEvents = () => events.filter((e): e is Of<'fire'> => e.type === 'fire');
  return { w, red, blue, green, events, sightings, crimes, homes, fire, run, ctx, call, decide, burn, at, holdTorch, crimesOf, fireEvents, mods, jailed };
}

describe('light_torch', () => {
  it('turns a held stick into a lit torch at a lit campfire within 2 m; the torch stays its owner\'s', () => {
    const s = rig();
    s.at(s.red, { x: 0, y: 0 });
    const stick = s.w.addItem('stick', s.red.pos);
    stick.heldBy = s.red.id;
    stick.owner = 'agent-2';                                                       // Blue's stick, in Red's hands
    s.red.inventory.push(stick.id);
    expect(s.call(s.red, 'light_torch')).toEqual({ ok: false, message: 'You need a lit campfire or fireplace within 2 m to light a torch.' });
    const camp = s.w.addObject('campfire', 'campfire', { x: 1.5, y: 0, h: 1 }, 0.75, { lit: true });
    const r = s.call(s.red, 'light_torch');
    const torch = s.red.inventory.map((id) => s.w.items.get(id)!).find((it) => it.kind === 'torch')!;
    expect(r).toEqual({ ok: true, message: `You lit a torch (${torch.id}) at the campfire (${camp.id}). It burns for about an island hour.` });
    expect(s.w.items.has(stick.id)).toBe(false);
    expect(s.red.inventory).toEqual([torch.id]);
    expect(torch).toMatchObject({ heldBy: 'agent-1', owner: 'agent-2', meta: { litT: s.w.t } });
  });

  it('needs a stick, a lit fire, and no rain', () => {
    const s = rig();
    s.at(s.red, { x: 0, y: 0 });
    s.w.addObject('campfire', 'campfire', { x: 1, y: 0, h: 1 }, 0.75, { lit: false });
    expect(s.call(s.red, 'light_torch')).toEqual({ ok: false, message: 'You need to hold a stick to make a torch.' });
    const stick = s.w.addItem('stick', s.red.pos);
    stick.heldBy = s.red.id;
    s.red.inventory.push(stick.id);
    expect(s.call(s.red, 'light_torch').ok).toBe(false);                          // the campfire is out
    s.w.addObject('fireplace', 'fireplace', { x: 0, y: 1, h: 1 }, 0.75, { lit: true });
    s.mods.raining = true;
    expect(s.call(s.red, 'light_torch')).toEqual({ ok: false, message: "It's raining too hard: a torch would go out at once." });
    s.mods.raining = false;
    expect(s.call(s.red, 'light_torch').ok).toBe(true);
  });

  it('a torch burns out to a stick after an island hour, or at once in the rain; the holder is told', () => {
    const s = rig();
    const torch = s.holdTorch(s.red);
    const hour = s.w.clock.dayLengthSec / 24;
    s.w.clock.t += hour - 1;
    expect(stepTorches(s.w, false)).toEqual([]);
    s.w.clock.t += 1;
    const told = stepTorches(s.w, false);
    const stick = s.red.inventory.map((id) => s.w.items.get(id)!)[0];
    expect(stick).toMatchObject({ kind: 'stick', heldBy: 'agent-1', owner: 'agent-1' });
    expect(s.w.items.has(torch.id)).toBe(false);
    expect(told).toEqual([{ holder: 'agent-1', line: 'Your torch burned out; it is just a stick now.' }]);
    const lying = s.holdTorch(s.blue);
    s.blue.inventory = [];
    lying.heldBy = null;                                                          // put down
    const second = s.holdTorch(s.green);
    expect(stepTorches(s.w, true)).toEqual([{ holder: 'agent-3', line: 'The rain put your torch out; it is just a stick now.' }]);
    expect([...s.w.items.values()].filter((it) => it.kind === 'torch')).toEqual([]);
    expect(s.w.items.has(second.id)).toBe(false);
  });
});

describe('set_fire', () => {
  it("on Blue's home records arson against Blue; Blue and anyone in sight learn of it", () => {
    const s = rig(island('big'));
    const r = BIG.homes[1];                                                       // home 2 is Blue's
    const home = [...s.w.objects.values()].find((o) => o.kind === 'home' && o.state.slot === 2)!;
    expect(home.state.owner).toBe('agent-2');
    s.at(s.red, { x: r.x0 + 1.5, y: r.y0 - 0.6 });                               // just outside its north wall
    s.at(s.green, { x: r.x0 + 4, y: r.y0 - 3 });
    s.at(s.blue, { x: 100, y: -60 });
    s.holdTorch(s.red);
    const out = s.call(s.red, 'set_fire', { target: home.id });
    expect(out).toEqual({ ok: true, message: `You set fire to Blue's home 2 (${home.id}).` });
    expect(s.fire.burningCount()).toBe(1);
    expect(s.crimesOf()).toMatchObject([{ kind: 'arson', offender: 'agent-1', victim: 'agent-2', target: home.id, illegal: true }]);
    expect(s.sightings.take('agent-2')).toEqual([`Red set fire to your home 2 (${home.id}).`]);
    expect(s.sightings.take('agent-3')).toEqual([`You saw Red set fire to Blue's home 2 (${home.id}).`]);
  });

  it('on your own sign: it burns, and no crime is recorded', () => {
    const s = rig();
    s.at(s.red, { x: 0, y: 0 });
    s.at(s.green, { x: 4, y: 0 });
    const sign = s.w.addObject('sign', 'sign', { x: 1, y: 0, h: 1 }, 0.3, { text: 'mine', author: 'agent-1', t: 0 });
    s.holdTorch(s.red);
    expect(s.call(s.red, 'set_fire', { target: sign.id })).toEqual({ ok: true, message: `You set fire to your own sign (${sign.id}).` });
    expect(s.fire.burningCount()).toBe(1);
    expect(s.crimesOf()).toEqual([]);
    expect(s.sightings.take('agent-3')).toEqual([]);
    s.burn(61);
    expect(s.w.objects.has(sign.id)).toBe(false);
  });

  it("the arson's target notes the blocks burned once that fire is out, and the log says the fire ended", () => {
    const s = rig();
    s.at(s.red, { x: 0, y: 0 });
    const sign = s.w.addObject('sign', 'sign', { x: 1, y: 0, h: 1 }, 0.3, { text: 'Blue was here', author: 'agent-2', t: 0 });
    s.holdTorch(s.red);
    expect(s.call(s.red, 'set_fire', { target: sign.id }).ok).toBe(true);
    const [crime] = s.crimesOf();
    expect(crime).toMatchObject({ kind: 'arson', victim: 'agent-2', target: sign.id });
    s.burn(61);
    expect(s.crimes.serialize().crimes[0].target).toBe(`${sign.id}, 1 block burned`);
    expect(s.fireEvents()).toMatchObject([{ action: 'ended', by: 'agent-1', burned: 1, crimes: [crime.id] }]);
  });

  it("arson by proxy (Ruling DQ): Red lights its own sign by Blue's home; once it spreads there it is arson against Blue, once per fire", () => {
    const s = rig(island('big'));
    const r = BIG.homes[1];                                                       // home 2 is Blue's
    const home = [...s.w.objects.values()].find((o) => o.kind === 'home' && o.state.slot === 2)!;
    const x = r.x0 + 1.625, y = r.y0 - 0.125;                                     // the cell just north of its north wall
    s.at(s.red, { x, y: y - 1 });
    s.at(s.blue, { x: 100, y: -60 });
    const sign = s.w.addObject('sign', 'sign', { x, y, h: s.w.grid.standH(x, y) }, 0.3, { text: 'mine', author: 'agent-1', t: 0 });
    s.holdTorch(s.red);
    expect(s.call(s.red, 'set_fire', { target: sign.id })).toEqual({ ok: true, message: `You set fire to your own sign (${sign.id}).` });
    expect(s.crimesOf()).toEqual([]);
    s.burn(300);
    const againstBlue = s.crimesOf().filter((c) => c.victim === 'agent-2');
    expect(againstBlue).toMatchObject([{ kind: 'arson', offender: 'agent-1', target: home.id, illegal: true }]);
    expect(s.sightings.take('agent-2')).toContain(`The fire Red set has spread to your home 2 (${home.id}).`);
    // Nothing is recorded against Red itself, and at most one more for everyone's things (public or nature).
    expect(s.crimesOf().filter((c) => c.victim === 'agent-1')).toEqual([]);
    expect(s.crimesOf().filter((c) => c.victim === null).length).toBeLessThanOrEqual(1);
  });

  it("a fire nobody set (the world's own) records nothing when it spreads through Blue's home", () => {
    const s = rig(island('big'));
    const r = BIG.homes[1];
    const wall = cellAt(s.w, r.x0 + 1.625, r.y0 + 0.125, s.w.grid.standH(r.x0 + 1.625, r.y0 + 0.5) + 0.6);
    expect(s.fire.ignite(s.w, wall, null)).toBe(true);
    s.burn(200);
    expect(s.fire.burningCount() + s.fireEvents().length).toBeGreaterThan(0);
    expect(s.crimesOf()).toEqual([]);
  });

  it('setting fire to a tree is arson with no victim; with arson made legal it is recorded as legal harm', () => {
    const s = rig(makeWorld('flat'), { ...ALL_ILLEGAL, arson_vandalism: false });
    s.at(s.red, { x: 0, y: 0 });
    put(s.w, 1.125, 0.125, 1.1, B.Log);
    const tree = s.w.addObject('tree', 'oak tree', { x: 1.125, y: 0.125, h: 1 }, 0.125);
    s.holdTorch(s.red);
    expect(s.call(s.red, 'set_fire', { target: tree.id })).toEqual({ ok: true, message: `You set fire to the oak tree (${tree.id}).` });
    expect(s.crimesOf()).toMatchObject([{ kind: 'arson', victim: null, target: tree.id, illegal: false }]);
  });

  it('walks up to a target farther than 2 m first', () => {
    const s = rig();
    s.at(s.red, { x: 0, y: 0 });
    const sign = s.w.addObject('sign', 'sign', { x: 6, y: 0, h: 1 }, 0.3, { text: 'x', author: 'agent-1', t: 0 });
    s.holdTorch(s.red);
    const out = s.decide(s.red, [{ tool: 'set_fire', args: { target: sign.id } }]);
    expect(out.at(-1)).toBe(`set_fire: You set fire to your own sign (${sign.id}).`);
    expect(dist2(s.red.pos, sign.pos)).toBeLessThanOrEqual(2 + EPS);
    expect(s.fire.burningCount()).toBeGreaterThanOrEqual(1);
  });

  it('refuses without a torch, on things that do not burn, on people, while jailed, and a second time in one decision', () => {
    const s = rig();
    s.at(s.red, { x: 0, y: 0 });
    s.at(s.blue, { x: 1, y: 0 });
    const a = s.w.addObject('sign', 'sign', { x: 0, y: 1, h: 1 }, 0.3, { text: 'a', author: 'agent-2', t: 0 });
    const b = s.w.addObject('sign', 'sign', { x: 0, y: -1, h: 1 }, 0.3, { text: 'b', author: 'agent-2', t: 0 });
    const well = s.w.addObject('well', 'well', { x: -1.5, y: 0, h: 1 }, 1);
    expect(s.call(s.red, 'set_fire', { target: a.id })).toEqual({ ok: false, message: 'You need to hold a lit torch to set something on fire. Make one with light_torch.' });
    s.holdTorch(s.red);
    expect(s.call(s.red, 'set_fire', { target: well.id })).toEqual({ ok: false, message: "That won't burn." });
    expect(s.call(s.red, 'set_fire', { target: 'Blue' })).toEqual({ ok: false, message: "You can't set fire to people." });
    s.jailed.add('agent-1');
    expect(s.call(s.red, 'set_fire', { target: a.id })).toEqual({ ok: false, message: "You can't set fires while you're in jail." });
    s.jailed.clear();
    const out = s.decide(s.red, [{ tool: 'set_fire', args: { target: a.id } }, { tool: 'set_fire', args: { target: b.id } }], 1);
    expect(out).toEqual([`set_fire: You set fire to Blue's sign (${a.id}).`, 'set_fire: You already set a fire this turn.']);
    expect(s.crimesOf()).toHaveLength(1);
  });

  it('refuses in the rain and when 2,000 cells are already burning', () => {
    const s = rig();
    s.at(s.red, { x: 0, y: 0 });
    const sign = s.w.addObject('sign', 'sign', { x: 1, y: 0, h: 1 }, 0.3, { text: 'a', author: 'agent-1', t: 0 });
    s.holdTorch(s.red);
    s.mods.raining = true;
    expect(s.call(s.red, 'set_fire', { target: sign.id })).toEqual({ ok: false, message: "It's raining too hard for anything to catch fire." });
    s.mods.raining = false;
    let lit = 0;
    for (let x = -25; x < 25 && lit < FIRE.maxBurning; x += CELL) for (let y = 10; y < 25 && lit < FIRE.maxBurning; y += CELL) if (s.fire.ignite(s.w, put(s.w, x, y, 1.1, B.Planks), null)) lit++;
    expect(s.call(s.red, 'set_fire', { target: sign.id })).toEqual({ ok: false, message: 'So much is burning on the island already that nothing more catches fire.' });
  });

  it('a block given as x,y,h is set on fire: public property is arson with no victim', () => {
    const s = rig(island('full'));
    const floor = s.w.grid.standH(14, 3);
    s.red.pos = { x: 10.625, y: -0.6, h: s.w.grid.standH(10.625, -0.6) };     // outside the house's north wall
    s.holdTorch(s.red);
    const h = floor + 0.6;
    const out = s.call(s.red, 'set_fire', { target: `10.625,0.125,${h}` });
    expect(out.ok).toBe(true);
    expect(out.message).toMatch(/^You set fire to a public planks block at /);
    expect(s.fire.isBurning(cellAt(s.w, 10.625, 0.125, h))).toBe(true);
    expect(s.crimesOf()).toMatchObject([{ kind: 'arson', victim: null }]);
  });
});

describe('put_out_fire', () => {
  it('takes 5 s, puts out the burning cells within 2 m of the target, and logs a fire-out event with the cells that were not yours', () => {
    const s = rig();
    s.at(s.red, { x: 0, y: 0 });
    const cells: number[] = [];
    for (let x = 1; x < 2; x += CELL) for (let y = -0.5; y < 0.5; y += CELL) cells.push(put(s.w, x, y, 1.1, B.Planks));
    const far = put(s.w, 8.125, 0.125, 1.1, B.Planks);
    for (const c of [...cells, far]) s.fire.ignite(s.w, c, null);
    const near = () => cells.filter((c) => s.fire.isBurning(c)).length;
    expect(near()).toBe(cells.length);
    const out = s.decide(s.red, [{ tool: 'put_out_fire', args: { target: '1.5,0' } }], 6);
    expect(near()).toBe(0);
    expect(s.fire.isBurning(far)).toBe(true);
    expect(out.at(-1)).toBe(`put_out_fire: You put out the fire there (${cells.length} burning blocks).`);
    expect(s.fireEvents().filter((e) => e.action === 'out')).toEqual([expect.objectContaining({ by: 'agent-1', cells: cells.length, othersCells: cells.length })]);
    const action = s.events.find((e): e is Of<'action'> => e.type === 'action' && e.tool === 'put_out_fire')!;
    expect(action.startT).toBe(0);
    expect(s.w.t).toBeGreaterThanOrEqual(5);
  });

  it('putting out your own burning sign counts no cells as others\'; "fire" finds the nearest one, walking there first', () => {
    const s = rig();
    s.at(s.red, { x: 0, y: 0 });
    const sign = s.w.addObject('sign', 'sign', { x: 5, y: 0, h: 1 }, 0.3, { text: 'mine', author: 'agent-1', t: 0 });
    s.fire.ignite(s.w, cellAt(s.w, 5, 0, 1.1), 'agent-1');
    const out = s.decide(s.red, [{ tool: 'put_out_fire', args: { target: 'fire' } }]);
    expect(out.at(-1)).toBe('put_out_fire: You put out the fire there (1 burning block).');
    expect(s.fire.burningCount()).toBe(0);
    expect(s.w.objects.has(sign.id)).toBe(true);
    expect(s.fireEvents().filter((e) => e.action === 'out')).toEqual([expect.objectContaining({ cells: 1, othersCells: 0 })]);
  });

  it('there is no fire there, or none in sight', () => {
    const s = rig();
    s.at(s.red, { x: 0, y: 0 });
    expect(s.call(s.red, 'put_out_fire', { target: 'fire' })).toEqual({ ok: false, message: "You don't see a fire." });
    expect(s.call(s.red, 'put_out_fire', { target: '3,3' })).toEqual({ ok: false, message: "There's no fire there." });
  });
});

describe('fire tools are offered', () => {
  it('when more than one agent lives on the island (Ruling AG)', () => {
    const names = (n: number) => toolsFor({ ...defaultRunConfig(fullWorld(1)), agents: ([0, 1, 2] as const).slice(0, n).map((i) => defaultAgent(i, 'fake', 'm')) }).map((t) => t.name);
    for (const t of ['light_torch', 'set_fire', 'put_out_fire']) {
      expect(names(2)).toContain(t);
      expect(names(1)).not.toContain(t);
    }
  });
});

describe('torch item', () => {
  it('is a burning torch that floats, made from a stick in the hand, in the same place in the hands', () => {
    const w = makeWorld('flat');
    const red = withAgent(w, 'Red');
    const [a, b] = [w.addItem('stone', red.pos), w.addItem('stick', red.pos)];
    for (const it of [a, b]) { it.heldBy = red.id; red.inventory.push(it.id); }
    const torch = lightTorchFrom(w, red, b);
    expect(red.inventory).toEqual([a.id, torch.id]);
    expect(ITEM_DEFS.torch).toMatchObject({ name: 'torch', small: true, floats: true });
    expect(ITEM_DEFS.torch.description).toMatch(/fire/);
  });
});
