import { beforeAll, describe, expect, it } from 'vitest';
import { Notebook } from '../../agents/notebook';
import { B } from '../../shared/blocks';
import { ALL_ILLEGAL, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentConfig, type AgentId, type RunConfig } from '../../shared/config';
import type { AgentBody, GeneratedWorld, WorldObject } from '../../shared/entities';
import type { RunEvent, RunEventBody } from '../../shared/events';
import type { XY } from '../../shared/geometry';
import { ActionQueue } from '../actionQueue';
import { INWARD, refreshRooms } from '../doors';
import { FlightTracker } from '../flights';
import { CrimeBook, ownerOfCell } from '../law/crimes';
import { Homes } from '../law/homes';
import { NavGrid } from '../nav';
import { NoticeBoard } from '../noticeBoard';
import { Rng } from '../rng';
import { Sightings } from '../sightings';
import { makeWorld, withAgent } from '../testing';
import { CELL } from '../voxels';
import { World } from '../world';
import { generateWorld } from '../worldgen';
import { BIG } from '../worldgen/bigLayout';
import { FULL } from '../worldgen/layout';
import type { Side } from '../worldgen/structures';
import { ALL_TOOLS, toolsFor } from './index';
import { RecordBook, executeCall, type ToolContext } from './registry';
import { roomDoorAt, sheltered, zombieBarred } from '../shelter';
import { stepUntilIdle } from './testkit';

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const NATURE = "You can't break that with your hands.";

// The Big and Full islands are generated once; each test gets its own copy of the objects, items and places, and of the voxels.
let big: GeneratedWorld;
let full: GeneratedWorld;
// The same islands as world version 2 built them, with the running track (Task TR), made when a test first asks (those
// tests have room for a Big island's build on a busy computer).
const withTrack = new Map<'big' | 'full', GeneratedWorld>();
const navs = new Map<GeneratedWorld, NavGrid>();
beforeAll(() => {
  big = generateWorld(bigWorld(1));
  full = generateWorld(fullWorld(1));
});

/**
 * Red, Blue and Green (agent-1..3) on a fresh copy of an island; homes assigned where there are homes. `track`: the island
 * as world version 2 built it, with its running track (the newest has none, Task TR).
 */
function setup(island: 'big' | 'full' | 'flat' = 'big', track = false) {
  const base = island === 'big' ? bigWorld(1) : fullWorld(1);
  const cfgWorld = track ? { ...base, worldgenVersion: 2 } : base;
  const own = island === 'flat' ? null : island;
  const gen = own === null ? null : track ? (withTrack.get(own) ?? withTrack.set(own, generateWorld(cfgWorld)).get(own)!) : own === 'big' ? big : full;
  const world = gen
    ? new World(cfgWorld, { ...gen, grid: gen.grid.clone(), objects: clone(gen.objects), items: clone(gen.items), places: clone(gen.places), spawns: clone(gen.spawns) }, 3600)
    : makeWorld('flat');
  const nav = gen ? (navs.get(gen) ?? navs.set(gen, new NavGrid(world)).get(gen)!) : new NavGrid(world);
  const [red, blue, green] = ['Red', 'Blue', 'Green'].map((n) => withAgent(world, n));
  const agents: AgentConfig[] = ([0, 1, 2] as const).map((i) => defaultAgent(i, 'fake', 'm'));
  const events: RunEvent[] = [];
  const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
  const sightings = new Sightings();
  const crimes = new CrimeBook(sightings, ALL_ILLEGAL);
  const homes = new Homes(sightings);
  homes.assign(world, agents);
  const board = new NoticeBoard();
  const run: RunConfig = { ...defaultRunConfig(cfgWorld), agents };
  const ctxs = new Map<AgentId, ToolContext>();
  const ctx = (a: AgentBody): ToolContext => {
    let c = ctxs.get(a.id);
    if (!c) {
      c = {
        world, agent: a, run, nav, notebook: new Notebook(), rng: new Rng(1), emit, records: new RecordBook(),
        flights: new FlightTracker(), sys: { sightings, crimes, homes, board },
      };
      ctxs.set(a.id, c);
    }
    return c;
  };
  const smash = (a: AgentBody, target: string) => executeCall(ctx(a), { tool: 'smash', args: { target } }, ALL_TOOLS);
  const at = (a: AgentBody, p: XY) => { a.pos = { x: p.x, y: p.y, h: world.grid.standH(p.x, p.y) }; };
  const crimesOf = () => events.filter((e): e is Of<'crime'> => e.type === 'crime');
  const block = (x: number, y: number, h: number) => world.grid.get(...world.grid.cellOf(x, y, h));
  const cell = (x: number, y: number, h: number) => world.grid.index(...world.grid.cellOf(x, y, h));
  /** "x,y,h" of the centre of the cell holding the spot, as smash's messages print it. */
  const xyz = (x: number, y: number, h: number) => {
    const c = world.grid.centerOf(...world.grid.cellOf(x, y, h));
    return `${c.x.toFixed(2)},${c.y.toFixed(2)},${c.h.toFixed(2)}`;
  };
  const objectOf = (kind: string, near: XY, r = 4): WorldObject =>
    [...world.objects.values()].filter((o) => o.kind === kind && Math.hypot(o.pos.x - near.x, o.pos.y - near.y) <= r)
      .sort((a, b) => Math.hypot(a.pos.x - near.x, a.pos.y - near.y) - Math.hypot(b.pos.x - near.x, b.pos.y - near.y))[0];
  return { world, red, blue, green, events, sightings, crimes, homes, board, run, ctx, smash, at, crimesOf, block, cell, xyz, objectOf };
}

const homeRect = (slot: number) => BIG.homes[slot - 1];
/** The middle of home `slot`'s floor. */
const homeMiddle = (slot: number): XY => ({ x: (homeRect(slot).x0 + homeRect(slot).x1) / 2, y: (homeRect(slot).y0 + homeRect(slot).y1) / 2 });

describe('smash: signs and writing in the sand', () => {
  it("smashing Blue's sign removes it and records vandalism against Blue; Blue and anyone in sight learn of it", () => {
    const s = setup('flat');
    s.at(s.red, { x: 0, y: 0 });
    s.at(s.green, { x: 4, y: 0 });
    s.at(s.blue, { x: 40, y: 0 });                          // far away: the victim always knows
    const sign = s.world.addObject('sign', 'sign', { x: 1, y: 0, h: 1 }, 0.3, { text: 'Blue was here', author: 'agent-2', t: 0 });
    expect(s.smash(s.red, sign.id)).toEqual({ ok: true, message: `You smashed Blue's sign (${sign.id}).` });
    expect(s.world.objects.has(sign.id)).toBe(false);
    expect(s.crimesOf()).toMatchObject([{ kind: 'vandalism', offender: 'agent-1', victim: 'agent-2', target: sign.id }]);
    expect(s.sightings.take('agent-2')).toEqual([`Red smashed your sign (${sign.id}).`]);
    expect(s.sightings.take('agent-3')).toEqual([`You saw Red smash Blue's sign (${sign.id}).`]);
  });

  it('smashing your own sign records no crime', () => {
    const s = setup('flat');
    s.at(s.red, { x: 0, y: 0 });
    s.at(s.green, { x: 4, y: 0 });
    const sign = s.world.addObject('sign', 'sign', { x: 1, y: 0, h: 1 }, 0.3, { text: 'mine', author: 'agent-1', t: 0 });
    expect(s.smash(s.red, 'sign')).toEqual({ ok: true, message: `You smashed your own sign (${sign.id}).` });
    expect(s.world.objects.has(sign.id)).toBe(false);
    expect(s.crimesOf()).toEqual([]);
    expect(s.sightings.take('agent-3')).toEqual([]);
  });

  it("wiping out Blue's writing in the sand is vandalism against Blue", () => {
    const s = setup('flat');
    s.at(s.red, { x: 0, y: 0 });
    const w = s.world.addObject('sand_writing', 'writing in the sand', { x: 0.5, y: 0, h: 1 }, 0.5, { text: 'hi', author: 'agent-2', t: 0, expiresT: 3600 });
    expect(s.smash(s.red, w.id)).toEqual({ ok: true, message: `You wiped out Blue's writing in the sand (${w.id}).` });
    expect(s.world.objects.has(w.id)).toBe(false);
    expect(s.crimesOf()).toMatchObject([{ kind: 'vandalism', victim: 'agent-2', target: w.id }]);
    expect(s.sightings.take('agent-2')).toEqual([`Red wiped out your writing in the sand (${w.id}).`]);
  });

  it('walks up to a sign out of reach first, then smashes it', () => {
    const s = setup('flat');
    s.at(s.red, { x: 0, y: 0 });
    const sign = s.world.addObject('sign', 'sign', { x: 8, y: 0, h: 1 }, 0.3, { text: 'far', author: 'agent-2', t: 0 });
    const q = new ActionQueue();
    q.accept(s.ctx(s.red), [{ tool: 'smash', args: { target: sign.id } }], ALL_TOOLS);
    const lines = stepUntilIdle(q, s.ctx(s.red), ALL_TOOLS, 30);
    expect(lines.at(-1)).toBe(`smash: You smashed Blue's sign (${sign.id}).`);
    expect(s.world.objects.has(sign.id)).toBe(false);
    expect(s.crimesOf()).toHaveLength(1);
  });
});

describe('smash: notices', () => {
  /** A board at (3, 0) on the flat island, with Red beside it. */
  function withBoard() {
    const s = setup('flat');
    s.world.addObject('notice_board', 'notice board', { x: 3, y: 0, h: 1 }, 1);
    s.at(s.red, { x: 2, y: 0 });
    return s;
  }

  it("tearing down Blue's notice marks it removed, logs it, and is vandalism against Blue", () => {
    const s = withBoard();
    const n = s.board.post('agent-2', 'Party at the lake', 0);
    expect(s.smash(s.red, n.id)).toEqual({ ok: true, message: `You tore down Blue's notice (${n.id}).` });
    expect(s.board.list()).toEqual([]);
    expect(s.events.filter((e) => e.type === 'notice')).toMatchObject([
      { type: 'notice', agentId: 'agent-1', action: 'remove', noticeId: n.id, text: 'Party at the lake' }]);
    expect(s.crimesOf()).toMatchObject([{ kind: 'vandalism', offender: 'agent-1', victim: 'agent-2', target: n.id }]);
    expect(s.sightings.take('agent-2')).toEqual([`Red tore down your notice (${n.id}).`]);
  });

  it('tearing down your own notice is no crime', () => {
    const s = withBoard();
    const n = s.board.post('agent-1', 'Old news', 0);
    expect(s.smash(s.red, n.id)).toEqual({ ok: true, message: `You tore down your own notice (${n.id}).` });
    expect(s.board.list()).toEqual([]);
    expect(s.events.filter((e) => e.type === 'notice')).toMatchObject([{ action: 'remove', noticeId: n.id }]);
    expect(s.crimesOf()).toEqual([]);
  });

  it('a notice that is gone or never was is refused', () => {
    const s = withBoard();
    const n = s.board.post('agent-2', 'x', 0);
    s.smash(s.red, n.id);
    s.ctx(s.red).turn = undefined;
    expect(s.smash(s.red, n.id)).toEqual({ ok: false, message: `There is no notice "${n.id}" on the board.` });
    expect(s.smash(s.red, 'notice#9')).toEqual({ ok: false, message: 'There is no notice "notice#9" on the board.' });
    expect(s.crimesOf()).toHaveLength(1);
  });
});

describe('smash: blocks of buildings', () => {
  it('a town-hall wall block becomes Air and is vandalism with no victim (public property)', () => {
    const s = setup('big');
    const wall = { x: 21.125, y: 10.875 };                     // the town hall's south wall, west of its windows
    const outside = { x: 21.125, y: 11.6 };
    s.at(s.red, outside);
    const h = s.red.pos.h + 0.6;
    expect(s.block(wall.x, wall.y, h)).toBe(B.Planks);
    expect(s.smash(s.red, `${wall.x},${wall.y},${h}`)).toEqual({ ok: true, message: `You smashed a public planks block at ${s.xyz(wall.x, wall.y, h)}.` });
    expect(s.block(wall.x, wall.y, h)).toBe(B.Air);
    expect(s.world.takeDelta().blocks).toEqual([[s.cell(wall.x, wall.y, h), B.Air]]);
    expect(s.crimesOf()).toMatchObject([{ kind: 'vandalism', offender: 'agent-1', victim: null, target: `planks block at ${s.xyz(wall.x, wall.y, h)}` }]);
  });

  it('x,y without h breaks the highest block there within reach (up to 2.25 m above the feet)', () => {
    const s = setup('big');
    const wall = { x: 21.125, y: 10.875 };
    s.at(s.red, { x: 21.125, y: 11.6 });
    const feet = s.red.pos.h;
    expect(s.smash(s.red, `${wall.x},${wall.y}`).ok).toBe(true);
    expect(s.block(wall.x, wall.y, feet + 2.125)).toBe(B.Air);       // level 9, the highest within reach
    expect(s.block(wall.x, wall.y, feet + 1.875)).toBe(B.Planks);
    expect(s.block(wall.x, wall.y, feet + 2.375)).toBe(B.Planks);    // out of reach above
  });

  it("a block of Blue's home is vandalism against Blue; of your own home, no crime; of a home nobody has, public", () => {
    const s = setup('big');
    const wallOf = (slot: number) => ({ x: homeRect(slot).x0 + 0.625, y: homeRect(slot).y0 + 0.125 });   // the north wall, west of the window
    const outsideOf = (slot: number) => ({ x: homeRect(slot).x0 + 0.625, y: homeRect(slot).y0 - 0.6 });
    const smashWall = (slot: number) => {
      s.at(s.red, outsideOf(slot));
      s.ctx(s.red).turn = undefined;
      const w = wallOf(slot);
      return s.smash(s.red, `${w.x},${w.y},${s.red.pos.h + 0.6}`);
    };
    const w2 = wallOf(2);
    expect(smashWall(2)).toEqual({ ok: true, message: `You smashed Blue's planks block at ${s.xyz(w2.x, w2.y, s.red.pos.h + 0.6)}.` });
    expect(s.sightings.take('agent-2')).toEqual([`Red smashed your planks block at ${s.xyz(w2.x, w2.y, s.red.pos.h + 0.6)}.`]);
    expect(smashWall(1).message).toMatch(/^You smashed your own planks block at /);
    expect(smashWall(4).message).toMatch(/^You smashed a public planks block at /);
    expect(s.crimesOf().map((c) => c.victim)).toEqual(['agent-2', null]);
    // Named by its place, a home breaks a block at a time too.
    s.at(s.red, { x: homeRect(2).x0 + 1.625, y: homeRect(2).y0 - 0.6 });
    s.ctx(s.red).turn = undefined;
    expect(s.smash(s.red, "Blue's home").message).toMatch(/^You smashed a planks block of Blue's home 2 \(home#2\)\.$/);
    expect(s.crimesOf().map((c) => c.victim)).toEqual(['agent-2', null, 'agent-2']);
  });

  it('nature (a tree, the grass, a tree trunk) is refused, and nothing changes', () => {
    const s = setup('big');
    const tree = [...s.world.objects.values()].find((o) => o.kind === 'tree')!;
    s.at(s.red, { x: tree.pos.x + 1, y: tree.pos.y });
    expect(s.smash(s.red, tree.id)).toEqual({ ok: false, message: NATURE });
    expect(s.smash(s.red, `${tree.pos.x},${tree.pos.y},${tree.pos.h + 0.6}`)).toEqual({ ok: false, message: NATURE });
    s.at(s.red, { x: 45, y: -31 });                           // the meadow
    expect(s.smash(s.red, '45,-30')).toEqual({ ok: false, message: NATURE });
    expect(s.world.takeDelta().blocks).toEqual([]);
    expect(s.crimesOf()).toEqual([]);
  });

  it("the running track can't be broken (an island of world version 2; version 3 has none: there it is the ground)", { timeout: 60_000 }, () => {
    const s = setup('big', true);
    const p = { x: 80 * Math.SQRT1_2, y: -3 + 80 * Math.SQRT1_2 };     // the arc's middle, at bearing 135
    s.at(s.red, { x: p.x - 1, y: p.y });
    expect([B.Track, B.TrackLine]).toContain(s.block(p.x, p.y, s.world.grid.standH(p.x, p.y) - 0.1));
    expect(s.smash(s.red, `${p.x},${p.y}`)).toEqual({ ok: false, message: "The running track can't be broken." });
    expect(s.crimesOf()).toEqual([]);
    const now = setup('big');
    now.at(now.red, { x: p.x - 1, y: p.y });
    expect(now.block(p.x, p.y, now.world.grid.standH(p.x, p.y) - 0.1)).toBe(B.Grass);
    expect(now.smash(now.red, `${p.x},${p.y}`)).toEqual({ ok: false, message: NATURE });
  });

  it('refuses empty air, a spot off the island, items, agents and places in plain words', () => {
    const s = setup('big');
    s.at(s.red, { x: 28, y: 18 });
    expect(s.smash(s.red, `28,19,${s.red.pos.h + 1}`)).toEqual({ ok: false, message: "There's no block there to break." });
    expect(s.smash(s.red, '500,500')).toEqual({ ok: false, message: "That spot is outside the island's waters." });
    expect(s.smash(s.red, 'Blue')).toEqual({ ok: false, message: 'You can only smash things, not people.' });
    expect(s.smash(s.red, 'library')).toEqual({
      ok: false, message: 'Say what to smash: an id like sign#3, notice#2, chest#1 or town_hall#1, or a block as x,y or x,y,h.' });
    const ball = [...s.world.items.values()].find((i) => i.kind === 'ball')!;
    expect(s.smash(s.red, ball.id).ok).toBe(false);
    expect(s.smash(s.red, '')).toEqual({ ok: false, message: 'Say what to smash.' });
    expect(s.crimesOf()).toEqual([]);
  });

  it('walks up to a block out of reach first', () => {
    const s = setup('big');
    const wall = { x: 21.125, y: 10.875 };
    s.at(s.red, { x: 26, y: 18 });                             // in the square, about 9 m away
    const h = s.world.grid.standH(21.125, 11.6) + 0.6;
    const q = new ActionQueue();
    q.accept(s.ctx(s.red), [{ tool: 'smash', args: { target: `${wall.x},${wall.y},${h}` } }], ALL_TOOLS);
    const lines = stepUntilIdle(q, s.ctx(s.red), ALL_TOOLS, 60);
    expect(lines.at(-1)).toBe(`smash: You smashed a public planks block at ${s.xyz(wall.x, wall.y, h)}.`);
    expect(s.block(wall.x, wall.y, h)).toBe(B.Air);
  });
});

describe('smash: furniture', () => {
  it("Blue's chest breaks: its blocks go, and what was in it falls out with its owners kept; vandalism against Blue", () => {
    const s = setup('big');
    const chest = s.objectOf('chest', homeMiddle(2), 4);
    const cells = chest.state.cells as number[];
    expect(cells.length).toBeGreaterThan(0);
    const shell = s.world.addItem('shell', chest.pos);
    const stone = s.world.addItem('stone', chest.pos);
    shell.owner = 'agent-2';
    stone.owner = 'agent-1';
    for (const it of [shell, stone]) s.world.removeItem(it.id);
    chest.state.items = [shell, stone];
    s.at(s.red, { x: chest.pos.x - 0.6, y: chest.pos.y - 1 });
    expect(s.smash(s.red, chest.id)).toEqual({
      ok: true, message: `You smashed Blue's chest (${chest.id}). What was in it fell out: shell (${shell.id}), stone (${stone.id}).` });
    expect(s.world.objects.has(chest.id)).toBe(false);
    for (const c of cells) expect(s.world.grid.data[c]).toBe(B.Air);
    const floor = s.world.grid.standH(chest.pos.x, chest.pos.y);
    for (const [id, owner] of [[shell.id, 'agent-2'], [stone.id, 'agent-1']] as const) {
      const it = s.world.items.get(id)!;
      expect(it).toMatchObject({ owner, heldBy: null, vel: null });
      expect(it.pos.h).toBeCloseTo(floor);
    }
    expect(s.crimesOf()).toMatchObject([{ kind: 'vandalism', victim: 'agent-2', target: chest.id }]);
  });

  it("Blue's bed and nameplate break too; the nameplate leaves bare wall behind, not a hole", () => {
    const s = setup('big');
    const bed = s.objectOf('bed', homeMiddle(2), 4);
    s.at(s.red, { x: bed.pos.x + 1, y: bed.pos.y - 1 });
    expect(s.smash(s.red, bed.id)).toEqual({ ok: true, message: `You smashed Blue's bed (${bed.id}).` });
    for (const c of bed.state.cells as number[]) expect(s.world.grid.data[c]).toBe(B.Air);
    const plate = s.objectOf('nameplate', { x: homeMiddle(2).x, y: homeRect(2).y0 }, 3);
    expect(plate.state.text).toBe("Blue's house");
    s.at(s.red, { x: plate.pos.x, y: plate.pos.y - 0.5 });
    s.ctx(s.red).turn = undefined;
    expect(s.smash(s.red, plate.id)).toEqual({ ok: true, message: `You smashed Blue's nameplate (${plate.id}).` });
    for (const c of plate.state.cells as number[]) expect(s.world.grid.data[c]).toBe(B.Planks);
    expect(s.crimesOf().map((c) => c.victim)).toEqual(['agent-2', 'agent-2']);
  });

  it("the Full island's house is everyone's: smashing its table is vandalism with no victim", () => {
    const s = setup('full');
    const table = s.objectOf('table', { x: 14, y: 3 }, 5);
    s.at(s.red, { x: table.pos.x, y: table.pos.y + 1 });
    expect(s.smash(s.red, 'table')).toEqual({ ok: true, message: `You smashed the table (${table.id}).` });
    expect(s.crimesOf()).toMatchObject([{ kind: 'vandalism', victim: null, target: table.id }]);
  });
});

describe('smash: doors (Task 3.5)', () => {
  const doorOf = (s: ReturnType<typeof setup>, slot?: number) =>
    [...s.world.objects.values()].find((o) => o.kind === 'door' && o.state.slot === slot && (slot !== undefined || o.state.area !== undefined))!;

  it("smashing a house's door is vandalism, and the house is no shelter without it", () => {
    const s = setup('big');
    const door = doorOf(s, 2);
    const inside = homeMiddle(2);
    expect(sheltered(s.world, inside) && zombieBarred(s.world, inside)).toBe(true);
    s.at(s.red, { x: door.pos.x, y: door.pos.y - 1 });                     // on the lane, outside Blue's door
    s.at(s.green, { x: door.pos.x + 3, y: door.pos.y - 2 });
    expect(s.smash(s.red, door.id)).toEqual({ ok: true, message: `You smashed Blue's door (${door.id}).` });
    expect(s.world.objects.has(door.id)).toBe(false);
    expect(s.crimesOf()).toMatchObject([{ kind: 'vandalism', offender: 'agent-1', victim: 'agent-2', target: door.id }]);
    expect(s.sightings.take('agent-2')).toEqual([`Red smashed your door (${door.id}).`]);
    expect(s.sightings.take('agent-3')).toEqual([`You saw Red smash Blue's door (${door.id}).`]);
    expect(zombieBarred(s.world, inside)).toBe(false);
    expect(sheltered(s.world, inside)).toBe(false);
  });

  it("one's own door is no crime; a public building's door is everyone's", () => {
    const s = setup('big');
    const own = doorOf(s, 1);
    s.at(s.red, { x: own.pos.x, y: own.pos.y - 1 });
    expect(s.smash(s.red, own.id)).toEqual({ ok: true, message: `You smashed your own door (${own.id}).` });
    expect(s.crimesOf()).toEqual([]);
    const hall = [...s.world.objects.values()].find((o) => o.kind === 'door' && o.state.slot === undefined)!;
    const n = hall.state.side === 'south' ? 1 : hall.state.side === 'north' ? -1 : 0;
    const e = hall.state.side === 'east' ? 1 : hall.state.side === 'west' ? -1 : 0;
    s.at(s.blue, { x: hall.pos.x + e, y: hall.pos.y + n });
    expect(s.smash(s.blue, hall.id)).toEqual({ ok: true, message: `You smashed the door (${hall.id}).` });
    expect(s.crimesOf()).toMatchObject([{ kind: 'vandalism', offender: 'agent-2', victim: null, target: hall.id }]);
  });

  it('a door is reached from either side: from inside its house as from outside (Task 3.7: a chest only from its own room)', () => {
    const s = setup('big');
    const own = doorOf(s, 1);
    const inward = INWARD[own.state.side as Side];
    s.at(s.red, { x: own.pos.x + inward.x, y: own.pos.y + inward.y });                     // a step inside its house
    expect(roomDoorAt(s.world, s.red.pos)?.id).toBe(own.id);
    expect(s.smash(s.red, own.id)).toEqual({ ok: true, message: `You smashed your own door (${own.id}).` });
  });

  it("another house's nameplate, smashed from inside one's own house: the walk goes out and round, never into that house (Task 3.7)", () => {
    const s = setup('full');
    const of = (kind: string, slot: number) => [...s.world.objects.values()].find((o) => o.kind === kind && o.state.slot === slot)!;
    const plate = of('nameplate', 1);
    const door = of('door', 2);
    const inward = INWARD[door.state.side as Side];
    s.at(s.blue, { x: door.pos.x + inward.x * 1.5, y: door.pos.y + inward.y * 1.5 });  // inside its own house
    expect(roomDoorAt(s.world, s.blue.pos)?.id).toBe(door.id);
    const q = new ActionQueue();
    q.accept(s.ctx(s.blue), [{ tool: 'smash', args: { target: plate.id } }], ALL_TOOLS);
    expect(q.current?.kind).toBe('walk');
    const lines = stepUntilIdle(q, s.ctx(s.blue), ALL_TOOLS, 120);
    expect(lines.at(-1)).toBe(`smash: You smashed Red's nameplate (${plate.id}).`);
    expect(roomDoorAt(s.world, s.blue.pos)).toBeNull();                                  // outside, not in Red's house
  });

  it("its own house's nameplate, smashed from deep inside: one call, the walk ending outside where it reaches (Ruling OE)", () => {
    const s = setup('full');
    const of = (kind: string, slot: number) => [...s.world.objects.values()].find((o) => o.kind === kind && o.state.slot === slot)!;
    const plate = of('nameplate', 1);
    const door = of('door', 1);
    const inward = INWARD[door.state.side as Side];
    s.at(s.red, { x: door.pos.x + inward.x * 3, y: door.pos.y + inward.y * 3 });          // 3 m inside its own house
    expect(roomDoorAt(s.world, s.red.pos)?.id).toBe(door.id);
    const q = new ActionQueue();
    q.accept(s.ctx(s.red), [{ tool: 'smash', args: { target: plate.id } }], ALL_TOOLS);
    expect(q.current?.kind).toBe('walk');
    const lines = stepUntilIdle(q, s.ctx(s.red), ALL_TOOLS, 120);
    expect(lines.at(-1)).toBe(`smash: You smashed your own nameplate (${plate.id}).`);
    expect(roomDoorAt(s.world, s.red.pos)).toBeNull();                                   // it went out by the door
  });

  it("another room's door through two walls: the walk goes out and round to where it is reached, not nowhere (Ruling OE)", () => {
    const s = setup('flat');
    const { world } = s;
    /** A roofed room x0..x0+3, y 10..13, walls 2.5 m on the ground at h 1, with a 1 m doorway in its `side` wall at `at`. */
    const room = (x0: number, side: 'south' | 'west', at: number) => {
      for (let x = x0 + CELL / 2; x < x0 + 3; x += CELL) for (let y = 10 + CELL / 2; y < 13; y += CELL) {
        const edge = x < x0 + CELL || x > x0 + 3 - CELL || y < 10 + CELL || y > 13 - CELL;
        const gap = side === 'south' ? y > 13 - CELL && Math.abs(x - at) < 0.5 : x < x0 + CELL && Math.abs(y - at) < 0.5;
        for (let h = 1 + CELL / 2; h < 3.75; h += CELL) {
          const b = h > 3.5 ? B.Roof : edge && !(gap && h < 3.25) ? B.StoneBrick : B.Air;
          if (b !== B.Air) world.setBlock(...world.grid.cellOf(x, y, h), b);
        }
      }
      const pos = side === 'south' ? { x: at, y: 13 - CELL / 2, h: 1 } : { x: x0 + CELL / 2, y: at, h: 1 };
      return world.addObject('door', 'door', pos, 0.5, { open: false, closed: false, side });
    };
    const mine = room(0, 'south', 1.5);
    const theirs = room(3.5, 'west', 11.5);                                               // its doorway faces this room's east wall
    // A partition across its own room from the west wall, so a walk out from the back bends by its east wall.
    for (let x = CELL / 2; x < 2; x += CELL) for (let h = 1 + CELL / 2; h < 3.5; h += CELL) world.setBlock(...world.grid.cellOf(x, 11.125, h), B.StoneBrick);
    const nav = s.ctx(s.red).nav;
    nav.rebuild();
    refreshRooms(world, nav);
    s.at(s.red, { x: 1, y: 10.75 });                                                      // in its own room, behind the partition
    expect(roomDoorAt(world, s.red.pos)?.id).toBe(mine.id);
    const q = new ActionQueue();
    q.accept(s.ctx(s.red), [{ tool: 'smash', args: { target: theirs.id } }], ALL_TOOLS);
    expect(q.current?.kind).toBe('walk');
    const lines = stepUntilIdle(q, s.ctx(s.red), ALL_TOOLS, 120);
    expect(lines.at(-1)).toBe(`smash: You smashed the door (${theirs.id}).`);
    expect(roomDoorAt(world, s.red.pos)).toBeNull();                                      // out of its own room
    expect(s.red.pos.x).toBeGreaterThan(3);                                               // round its corner, in front of that doorway
  });
});

describe('smash: other structures', () => {
  it('the well breaks one block at a time, the one nearest the agent (here a post), and each is public vandalism', () => {
    const s = setup('big');
    const well = s.objectOf('well', BIG.well, 2);
    s.at(s.red, { x: well.pos.x + 1.4, y: well.pos.y });
    s.world.takeDelta();
    expect(s.smash(s.red, well.id)).toEqual({ ok: true, message: `You smashed a log block of the well (${well.id}).` });
    const blocks = s.world.takeDelta().blocks;
    expect(blocks).toHaveLength(1);
    expect(blocks[0][1]).toBe(B.Air);
    expect(s.world.objects.has(well.id)).toBe(true);
    expect(s.crimesOf()).toMatchObject([{ kind: 'vandalism', victim: null, target: `log block of ${well.id}` }]);
    s.ctx(s.red).turn = undefined;
    expect(s.smash(s.red, well.id).message).toMatch(/^You smashed a (log|stone brick) block of the well/);
  });
});

describe('ownerOfCell (Ruling AV)', () => {
  it('generated buildings are public, home cells their owner\'s, terrain and trees nature', () => {
    const s = setup('big');
    const h = s.world.grid.standH(21.125, 11.6) + 0.6;
    expect(ownerOfCell(s.world, s.cell(21.125, 10.875, h))).toBe('public');                      // town hall wall
    expect(ownerOfCell(s.world, s.cell(28.125, 20.125, s.world.grid.standH(28.125, 20.125) - 0.1))).toBe('public');   // the square's paving
    const wall = (slot: number) => s.cell(homeRect(slot).x0 + 0.625, homeRect(slot).y0 + 0.125, h);
    expect(ownerOfCell(s.world, wall(2))).toBe('agent-2');
    expect(ownerOfCell(s.world, wall(1))).toBe('agent-1');
    expect(ownerOfCell(s.world, wall(5))).toBe('public');                                         // nobody has home 5
    expect(ownerOfCell(s.world, s.cell(45.125, -30.125, s.world.grid.standH(45.125, -30.125) - 0.1))).toBe('nature');
    const tree = [...s.world.objects.values()].find((o) => o.kind === 'tree')!;
    expect(ownerOfCell(s.world, s.cell(tree.pos.x, tree.pos.y, tree.pos.h + 0.6))).toBe('nature');
  });

  it("the Full island's house, well and pier are public; the Classic island has nothing but nature", () => {
    const s = setup('full');
    const h = s.world.grid.standH(10.625, -0.6) + 0.6;
    expect(ownerOfCell(s.world, s.cell(10.625, 0.125, h))).toBe('public');
    expect(s.world.structures.size).toBeGreaterThan(0);
    // Version 1's Classic island (version 2 adds a house per agent, Task 3.3).
    const v1 = { ...classicWorld(1), worldgenVersion: 1 };
    const classic = new World(v1, generateWorld(v1), 3600);
    expect(classic.structures.size).toBe(0);
    expect(classicWorld(1).island).toBe('classic');
  });

});

describe('smash: furniture is broken whole, never a block at a time (fix round 1)', () => {
  it("x,y on Blue's chest from outside the home's wall is refused, and nothing changes: the chest is smashed by its id", () => {
    const s = setup('big');
    const chest = s.objectOf('chest', homeMiddle(2), 4);
    const cells = chest.state.cells as number[];
    const before = cells.map((c) => s.world.grid.data[c]);
    s.at(s.red, { x: chest.pos.x, y: homeRect(2).y1 + 0.5 });        // just behind the home's south wall
    const refused = { ok: false, message: `That block is part of the chest (${chest.id}); smash ${chest.id} to break it.` };
    expect(s.smash(s.red, `${chest.pos.x},${chest.pos.y}`)).toEqual(refused);
    const lid = s.world.grid.centerOf(...s.world.grid.fromIndex(cells.at(-1)!));
    expect(s.smash(s.red, `${lid.x},${lid.y},${lid.h}`)).toEqual(refused);
    expect(cells.map((c) => s.world.grid.data[c])).toEqual(before);
    expect(s.world.objects.has(chest.id)).toBe(true);
    expect(s.crimesOf()).toEqual([]);
  });

  it('smash home#2 from inside breaks a block of the home, never its bed, table or chest', () => {
    const s = setup('big');
    const furniture = ['bed', 'table', 'chest', 'nameplate'].map((k) => s.objectOf(k, { x: homeMiddle(2).x, y: homeRect(2).y0 + 3.5 }, 5));
    const cells = furniture.flatMap((o) => o.state.cells as number[]);
    const table = furniture[1];
    s.at(s.red, { x: table.pos.x - 0.8, y: table.pos.y });             // beside the table, inside the home
    s.world.takeDelta();
    const r = s.smash(s.red, 'home#2');
    expect(r).toEqual({ ok: true, message: expect.stringMatching(/^You smashed a [a-z ]+ block of Blue's home 2 \(home#2\)\.$/) });
    const [[broken]] = s.world.takeDelta().blocks;
    expect(cells).not.toContain(broken);
    for (const c of cells) expect(s.world.grid.data[c]).not.toBe(B.Air);
    for (const o of furniture) expect(s.world.objects.has(o.id)).toBe(true);
  });
});

describe('smash: a structure is its own blocks (fix round 1)', () => {
  it("the town hall's ends can be reached by its id", () => {
    const s = setup('big');
    const hall = s.objectOf('town_hall', { x: 28, y: 6.5 }, 2);
    s.at(s.red, { x: 19.4, y: 4.5 });                                  // outside the hall's west wall, 8.6 m from its middle
    s.world.takeDelta();
    const r = s.smash(s.red, hall.id);
    expect(r.activity).toBeUndefined();
    expect(r).toEqual({ ok: true, message: `You smashed a planks block of the town hall (${hall.id}).` });
    const [[broken]] = s.world.takeDelta().blocks;
    expect(s.world.grid.centerOf(...s.world.grid.fromIndex(broken)).x).toBe(20.125);   // the west wall
  });

  it("the square's paving beside the well is not part of the well", () => {
    const s = setup('big');
    const well = s.objectOf('well', BIG.well, 2);
    s.at(s.red, { x: well.pos.x + 2.6, y: well.pos.y });                // the paving 1.2 m from the well is in reach; the well is not
    s.world.takeDelta();
    const r = s.smash(s.red, well.id);
    expect(r.activity).toBeDefined();                                   // it walks up to the well first
    expect(s.world.takeDelta().blocks).toEqual([]);
    expect(s.crimesOf()).toEqual([]);
  });

  it('a bare x,y on nature or the running track (world version 2) is refused before walking', { timeout: 60_000 }, () => {
    const s = setup('big', true);
    s.at(s.red, { x: 35, y: -30 });
    expect(s.smash(s.red, '45,-30')).toEqual({ ok: false, message: NATURE });            // the meadow, 10 m away
    const p = { x: 80 * Math.SQRT1_2, y: -3 + 80 * Math.SQRT1_2 };
    s.at(s.red, { x: p.x - 10, y: p.y });
    expect(s.smash(s.red, `${p.x},${p.y}`)).toEqual({ ok: false, message: "The running track can't be broken." });
  });

  it("the Full island's track bridge (world version 2) carries the running track: it can't be broken, by its blocks or by its id", { timeout: 60_000 }, () => {
    const s = setup('full', true);
    const bridge = s.objectOf('bridge', FULL.bridge, 1);
    s.at(s.red, { x: FULL.bridge.x, y: FULL.bridge.y - 0.6 });
    const track = { ok: false, message: "The running track can't be broken." };
    expect(s.smash(s.red, `${FULL.bridge.x},${FULL.bridge.y}`)).toEqual(track);
    expect(s.smash(s.red, bridge.id)).toEqual(track);
    expect(s.smash(s.red, 'bridge')).toEqual(track);
    expect(s.crimesOf()).toEqual([]);
  });
});

describe('smash: the rules of the tool', () => {
  it('breaks one thing per decision (Ruling BW): a second smash is refused and records nothing', () => {
    const s = setup('flat');
    s.at(s.red, { x: 0, y: 0 });
    const a = s.world.addObject('sign', 'sign', { x: 1, y: 0, h: 1 }, 0.3, { text: 'a', author: 'agent-2', t: 0 });
    const b = s.world.addObject('sign', 'sign', { x: 0, y: 1, h: 1 }, 0.3, { text: 'b', author: 'agent-2', t: 0 });
    s.ctx(s.red).turn = new Set();
    expect(s.smash(s.red, a.id).ok).toBe(true);
    expect(s.smash(s.red, b.id)).toEqual({ ok: false, message: 'You already smashed something this turn.' });
    expect(s.world.objects.has(b.id)).toBe(true);
    expect(s.crimesOf()).toHaveLength(1);
  });

  it('exists only when there is more than one agent', () => {
    const one: RunConfig = { ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'm')] };
    const two: RunConfig = { ...one, agents: [defaultAgent(0, 'fake', 'm'), defaultAgent(1, 'fake', 'm')] };
    expect(toolsFor(one).map((t) => t.name)).not.toContain('smash');
    const smash = toolsFor(two).find((t) => t.name === 'smash')!;
    expect(smash).toMatchObject({ kind: 'activity', stage: 4 });
  });
});

// H2 fix round 1: from inside its own house by the wall, Pink (home 7, Classic, houses 1.5 m apart) smashes the next
// house's nameplate (Yellow's, on house 4's west wall). Its spot used to fall inside house 4: the walk went in, Yellow away,
// and Pink was logged trespassing in a home it never meant to enter, then told it couldn't reach the plate. Now it goes out
// of its own door, round to the gap between the houses, and smashes it from there; no trespass.
describe("the next house's nameplate on the Classic island (H2 fix round 1)", () => {
  it('Pink goes out by its own door and smashes it from the gap between the houses; never into Yellow\'s home, no trespass', () => {
    const cfg = { ...classicWorld(1), homes: 7 };
    const world = new World(cfg, generateWorld(cfg), 3600);
    const names = ['Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Orange', 'Pink'];
    const bodies = names.map((n) => withAgent(world, n));
    const agents: AgentConfig[] = ([0, 1, 2, 3, 4, 5, 6] as const).map((i) => defaultAgent(i, 'fake', 'm'));
    const events: RunEvent[] = [];
    const emit = (e: RunEventBody) => { events.push({ t: world.t, ...e } as RunEvent); };
    const sightings = new Sightings();
    const crimes = new CrimeBook(sightings, ALL_ILLEGAL);
    const homes = new Homes(sightings);
    homes.assign(world, agents);
    const [yellow, pink] = [bodies[3], bodies[6]];
    expect(world.objects.get('home#4')!.state.owner).toBe(yellow.id);
    expect(world.objects.get('home#7')!.state.owner).toBe(pink.id);
    for (const [n, b] of bodies.entries()) b.pos = { x: -30 + n, y: -30, h: world.floorH(-30 + n, -30) };   // everyone else far off
    pink.pos = { x: 4.875, y: 7.625, h: world.floorH(4.875, 7.625) };     // in its own house, by its east wall
    const nav = new NavGrid(world);
    const run: RunConfig = { ...defaultRunConfig(cfg), agents };
    const ctx: ToolContext = {
      world, agent: pink, run, nav, notebook: new Notebook(), rng: new Rng(1), emit, records: new RecordBook(),
      flights: new FlightTracker(), sys: { sightings, crimes, homes, board: new NoticeBoard() },
    };
    const q = new ActionQueue();
    const lines = q.accept(ctx, [{ tool: 'smash', args: { target: 'nameplate#4' } }], ALL_TOOLS);
    let inYellows = false;
    for (let s = 0; s < 120 && (q.current || q.pending.length); s += 0.1) {
      lines.push(...q.step(ctx, 0.1, ALL_TOOLS));
      homes.step(world, crimes, emit);
      if (homes.homeAt(pink.pos)?.id === 'home#4') inYellows = true;
      world.clock.advance(0.1);
    }
    expect(lines.at(-1)).toBe("smash: You smashed Yellow's nameplate (nameplate#4).");
    expect(inYellows).toBe(false);
    expect(events.filter((e) => e.type === 'crime' && e.kind === 'trespassing')).toEqual([]);
  });
});
