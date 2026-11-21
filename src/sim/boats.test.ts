import { beforeEach, describe, expect, it } from 'vitest';
import type { AgentBody, WorldObject } from '../shared/entities';
import { bigWorld, defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { RunEvent, RunEventBody } from '../shared/events';
import { dist2, type XY } from '../shared/geometry';
import { performReset } from '../run/lives';
import { ActionQueue } from './actionQueue';
import { BIG_RING_R, BIG_SEA_STOPS, BOAT, SEA_STOPS, isRiding, mooringSpots, routeBetween, stepBoats } from './boats';
import { killAgent, respawn } from './death';
import { NavGrid } from './nav';
import { Rng } from './rng';
import { makeWorld, withAgent } from './testing';
import { ALL_TOOLS, toolsFor } from './tools/index';
import { executeCall, type ToolContext } from './tools/registry';
import { makeRig, type Rig } from './tools/testkit';
import { World } from './world';
import { generateWorld } from './worldgen';
import { ZombieDirector, type Zombie } from './zombies';

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const tools = ALL_TOOLS;
const DT = 0.1;
const FULL_MOORINGS: XY[] = [{ x: 55, y: 7 }, { x: 55, y: 11 }];
const BIG_MOORINGS: XY[] = [{ x: 106, y: 7.5 }, { x: 106, y: 15.5 }];
const BOAT_RADIUS = 1.25;
const NO_BOAT_ANYWHERE = "There's no boat at this stop. No boat is moored at any stop right now.";
const STOPS = 'Stops: port, pier, campfire beach, west beach, north beach, tide pools.';

const angle = (p: XY): number => Math.atan2(p.y, p.x);
const stop = (stops: typeof SEA_STOPS, name: string) => stops.find((s) => s.name === name)!;

let rig: Rig;
let w: World;
let red: AgentBody;

/** One agent's own context and queue on the rig's world. */
interface Body { a: AgentBody; ctx: ToolContext; q: ActionQueue }

function bodyOf(a: AgentBody): Body {
  return a === rig.ctx.agent ? { a, ctx: rig.ctx, q: rig.q } : { a, ctx: { ...rig.ctx, agent: a }, q: new ActionQueue() };
}

function setUp(world: World): void {
  w = world;
  rig = makeRig(w);
  red = rig.ctx.agent;
}

const stopsOf = (world: World) => (world.cfg.island === 'big' ? BIG_SEA_STOPS : SEA_STOPS);
/** Puts the agent on a stop's landing point, or `dx` metres west of it. */
function atStop(a: AgentBody, name: string, dx = 0): void {
  const s = stopsOf(w).find((x) => x.name === name)!;
  a.pos = { x: s.land.x - dx, y: s.land.y, h: w.grid.standH(s.land.x - dx, s.land.y) };
}
/** True when the boat lies at one of that stop's two mooring spots. */
const mooredAtSpot = (boat: WorldObject, name: string): boolean =>
  mooringSpots(w, stopsOf(w).find((s) => s.name === name)!).some((p) => dist2(p, boat.pos) < 1e-6);

const boats = (): WorldObject[] => [...w.objects.values()].filter((o) => o.kind === 'boat');

/** Gives a decision to an agent; its result lines. */
const decide = (b: Body, calls: { tool: string; args: Record<string, unknown> }[]): string[] => b.q.accept(b.ctx, calls, tools);
const sail = (b: Body, destination: string): string[] => decide(b, [{ tool: 'sail', args: { destination } }]);

/**
 * Steps the world as the run does: every agent's queue, then the boats; an agent whose boat came in finishes its sail
 * in the same tick; then the clock. Returns every result line.
 */
function tick(seconds: number, bodies: Body[]): string[] {
  const out: string[] = [];
  for (let n = 0; n < Math.round(seconds / DT); n++) {
    for (const b of bodies) out.push(...b.q.step(b.ctx, DT, tools));
    if (stepBoats(w, DT).length) {
      for (const b of bodies) {
        const cur = b.q.current;
        if (cur?.kind === 'timed' && cur.endWhen?.(w, b.a)) out.push(...b.q.step(b.ctx, 0, tools));
      }
    }
    w.clock.advance(DT);
    w.clock.t = Math.round(w.clock.t * 1000) / 1000;
  }
  return out;
}

const sailActions = (): Of<'action'>[] => rig.events.filter((e): e is Of<'action'> => e.type === 'action' && e.tool === 'sail');

describe('the sea stops and the boat ring', () => {
  const islands = { full: makeWorld('full'), big: new World(bigWorld(1), generateWorld(bigWorld(1)), 3600) };

  it('has the Full and Big stops (Rulings BE and EP: no stop lies on a deck; the ports lie at their first mooring)', () => {
    expect(BOAT).toEqual({ speed: 3, ringR: 56 });
    expect(BIG_RING_R).toBe(108);
    expect(SEA_STOPS).toEqual([
      { name: 'port', at: { x: 55, y: 7 }, land: { x: 47, y: 9 } },
      { name: 'pier', at: { x: 5, y: 55.8 }, land: { x: 0, y: 51 } },
      { name: 'campfire beach', at: { x: -32, y: 45 }, land: { x: -27, y: 40 } },
      { name: 'west beach', at: { x: -55, y: 2 }, land: { x: -48, y: 2 } },
      { name: 'north beach', at: { x: 0, y: -54 }, land: { x: 0, y: -47 } },
      { name: 'tide pools', at: { x: 40, y: -38 }, land: { x: 35, y: -32 } },
    ]);
    expect(BIG_SEA_STOPS).toEqual([
      { name: 'port', at: { x: 106, y: 7.5 }, land: { x: 92, y: 11 } },
      { name: 'pier', at: { x: 5, y: 108 }, land: { x: 0, y: 104 } },
      { name: 'campfire beach', at: { x: -60, y: 90 }, land: { x: -50, y: 80 } },
      { name: 'west beach', at: { x: -106, y: 4 }, land: { x: -97, y: 4 } },
      { name: 'north beach', at: { x: 0, y: -100 }, land: { x: 0, y: -93 } },
      { name: 'tide pools', at: { x: 70, y: -76 }, land: { x: 64, y: -68 } },
    ]);
  });

  it.each(['full', 'big'] as const)('on the %s island every stop\'s `at` and every mooring spot is open sea: not deck, not land, inside boundaryR (Rulings EP, ES)', (island) => {
    const world = islands[island];
    const stops = stopsOf(world);
    expect(mooringSpots(world, stops[0])).toEqual(island === 'big' ? BIG_MOORINGS : FULL_MOORINGS);   // the port keeps the generator's
    for (const s of stops) {
      const spots = mooringSpots(world, s);
      expect(spots).toHaveLength(2);
      for (const p of [s.at, ...spots]) {
        expect(world.isSea(p.x, p.y), `${s.name} (${p.x.toFixed(2)},${p.y.toFixed(2)})`).toBe(true);
        expect(Math.hypot(p.x, p.y) + BOAT_RADIUS).toBeLessThan(world.boundaryR);
      }
      if (s.name === 'port') continue;                             // the generator's moorings touch the dock's edge (Task 5.1 note)
      expect(dist2(spots[0], spots[1])).toBeGreaterThanOrEqual(2 * BOAT_RADIUS);
      for (const p of spots) {
        for (let k = 0; k < 16; k++) {                             // the whole boat clears every deck and the shore
          const a = (k / 16) * 2 * Math.PI;
          expect(world.isSea(p.x + BOAT_RADIUS * Math.cos(a), p.y + BOAT_RADIUS * Math.sin(a)), `${s.name} boat at (${p.x.toFixed(2)},${p.y.toFixed(2)})`).toBe(true);
        }
      }
    }
  });

  it.each([['full', BOAT.ringR], ['big', BIG_RING_R]] as const)('on the %s island every trip between mooring spots goes the shorter way round and never leaves the island\'s waters', (island, ringR) => {
    const world = islands[island];
    const spots = stopsOf(world).flatMap((s) => mooringSpots(world, s));
    for (const from of spots) {
      for (const to of spots) {
        const r = routeBetween(from, to, ringR);
        let turn = Math.abs(angle(to) - angle(from));
        if (turn > Math.PI) turn = 2 * Math.PI - turn;
        expect(r.length).toBeLessThanOrEqual(ringR * turn + Math.abs(Math.hypot(from.x, from.y) - ringR) + Math.abs(Math.hypot(to.x, to.y) - ringR) + 1e-6);
        for (let s = 0; s <= r.length; s += 0.5) {
          const p = r.at(s);
          expect(Math.hypot(p.x, p.y) + BOAT_RADIUS).toBeLessThan(world.boundaryR);
        }
        expect(dist2(r.at(r.length), to)).toBeLessThan(1e-6);
        expect(dist2(r.at(0), from)).toBeLessThan(1e-6);
      }
    }
  });
});

describe('sail on the Full island', () => {
  beforeEach(() => setUp(makeWorld('full')));

  it('takes the port to the pier in about the arc length at 3 m/s; the rider lands at (0,51) and the boat moors at the pier', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    expect(sail(r, 'pier')).toEqual([]);
    const boat = boats().find((b) => b.state.riderId === red.id)!;
    expect(boat.id).toBe('boat#1');
    expect(r.q.doing()).toBe('sailing to the pier');
    expect(dist2(red.pos, boat.pos)).toBeLessThan(1e-9);
    const lines = tick(40, [r]);

    const [done] = sailActions();
    expect(done).toMatchObject({ ok: true, message: 'You sailed to the pier and stepped ashore.', category: 'exploring', args: { destination: 'pier' } });
    expect(lines).toEqual(['sail: You sailed to the pier and stepped ashore.']);
    const arc = BOAT.ringR * Math.abs(angle(stop(SEA_STOPS, 'pier').at) - angle(stop(SEA_STOPS, 'port').at));
    const took = done.t - done.startT!;
    expect(took).toBeGreaterThan((arc / 3) * 0.9);
    expect(took).toBeLessThan((arc / 3) * 1.1);
    expect(red.pos.x).toBe(0);
    expect(red.pos.y).toBe(51);
    expect(red.pos.h).toBe(w.grid.standH(0, 51));
    expect(boat.state).toEqual({ stop: 'pier', riderId: null });
    expect(boat.pos.h).toBe(0);
    expect(mooredAtSpot(boat, 'pier')).toBe(true);
    expect(isRiding(w, red)).toBe(false);
  });

  it('two boats sent to the same stop moor at its two spots, never on one (Ruling ES)', () => {
    const blue = bodyOf(withAgent(w, 'Blue'));
    const r = bodyOf(red);
    atStop(red, 'port');
    atStop(blue.a, 'port');
    sail(r, 'tide pools');
    sail(blue, 'tide pools');
    tick(50, [r, blue]);
    const [one, two] = boats();
    expect([one.state, two.state]).toEqual([{ stop: 'tide pools', riderId: null }, { stop: 'tide pools', riderId: null }]);
    expect(mooredAtSpot(one, 'tide pools')).toBe(true);
    expect(mooredAtSpot(two, 'tide pools')).toBe(true);
    expect(dist2(one.pos, two.pos)).toBeGreaterThanOrEqual(2 * BOAT_RADIUS);
    expect(sailActions().map((e) => e.ok)).toEqual([true, true]);
  });

  it('a second agent at the port takes the other boat; a third finds the boats taken, then gone, then moored elsewhere, and never walks for nothing', () => {
    const [blue, green] = [withAgent(w, 'Blue'), withAgent(w, 'Green')].map(bodyOf);
    const r = bodyOf(red);
    for (const b of [r, blue]) atStop(b.a, 'port');
    atStop(green.a, 'port', 10);                                   // near enough to walk there, if there were a boat
    sail(r, 'pier');
    sail(blue, 'west beach');
    expect(boats().map((b) => b.state.riderId)).toEqual([red.id, blue.a.id]);
    expect(sail(green, 'pier')).toEqual(['sail: Someone is already in that boat.']);
    tick(5, [r, blue, green]);
    expect(sail(green, 'pier')).toEqual([`sail: ${NO_BOAT_ANYWHERE}`]);
    tick(40, [r, blue, green]);
    expect(boats().map((b) => b.state)).toEqual([{ stop: 'pier', riderId: null }, { stop: null, riderId: blue.a.id, voyage: expect.anything() }]);
    expect(sail(green, 'pier')).toEqual(["sail: There's no boat at this stop. Boats are at: pier."]);
    expect(green.a.pos).toMatchObject({ x: 37, y: 9 });
    expect(green.q.current).toBeNull();
    expect(rig.events.filter((e) => e.type === 'action' && !e.ok).map((e) => (e as Of<'action'>).message)).toEqual([
      'Someone is already in that boat.', NO_BOAT_ANYWHERE, "There's no boat at this stop. Boats are at: pier.",
    ]);
  });

  it('refuses the stop the agent is at, an unknown stop and an agent away from every stop, plainly', () => {
    const call = (destination: string) => executeCall(rig.ctx, { tool: 'sail', args: { destination } }, tools);
    atStop(red, 'port');
    expect(call('port')).toEqual({ ok: false, message: "You're already at the port." });
    expect(call('the Harbour')).toEqual({ ok: false, message: "You're already at the port." });
    expect(call('moon')).toEqual({
      ok: false, message: 'There\'s no boat stop called "moon". Stops: port, pier, campfire beach, west beach, north beach, tide pools.',
    });
    atStop(red, 'port', 10);
    expect(call('port')).toEqual({ ok: false, message: "You're already at the port." });
    red.pos = { x: 13, y: 7.5, h: w.grid.standH(13, 7.5) };
    expect(call('pier')).toEqual({ ok: false, message: `You aren't at a boat stop. The nearest is the port, at 47,9, 34 m away. ${STOPS}` });
    expect(boats().every((b) => b.state.riderId === null)).toBe(true);
  });

  it('within 15 m of a stop it walks there first, then sails (Ruling EQ)', () => {
    const r = bodyOf(red);
    atStop(red, 'port', 10);
    expect(sail(r, 'pier')).toEqual([]);
    expect(r.q.doing()).toBe('walking to the port');
    const lines = tick(60, [r]);
    expect(lines).toEqual(['sail: You reached the port.', 'sail: You sailed to the pier and stepped ashore.']);
    expect(red.pos).toMatchObject({ x: 0, y: 51 });
    expect(sailActions().map((e) => [e.ok, e.message])).toEqual([[true, 'You sailed to the pier and stepped ashore.']]);
  });

  it('checks the boat again when it gets there: if the last one has gone meanwhile, it says so', () => {
    const [blue, green] = [withAgent(w, 'Blue'), withAgent(w, 'Green')].map(bodyOf);
    const r = bodyOf(red);
    atStop(red, 'port');
    sail(r, 'pier');                                               // one boat left at the port
    atStop(blue.a, 'port', 10);
    expect(sail(blue, 'north beach')).toEqual([]);                 // Blue sets off for the port
    atStop(green.a, 'port');
    sail(green, 'west beach');                                     // and Green takes the last boat
    tick(15, [r, blue, green]);
    expect(rig.events.filter((e) => e.type === 'action' && e.agentId === blue.a.id).map((e) => (e as Of<'action'>).message))
      .toEqual([NO_BOAT_ANYWHERE]);
    expect(isRiding(w, blue.a)).toBe(false);
  });

  it('accepts a stop by any of its names (the Pier, JETTY, campfire_beach)', () => {
    for (const name of ['the Pier', 'JETTY', 'campfire_beach']) {
      setUp(makeWorld('full'));
      atStop(red, 'port');
      const r = executeCall(rig.ctx, { tool: 'sail', args: { destination: name } }, tools);
      expect(r.ok, r.message).toBe(true);
    }
  });

  it('refuses a jailed agent, and an island without boats (a run saved before the port was built), without throwing', () => {
    atStop(red, 'port');
    rig.ctx.sys.jailed = () => true;
    expect(executeCall(rig.ctx, { tool: 'sail', args: { destination: 'pier' } }, tools)).toEqual({ ok: false, message: "You can't sail while you're in jail." });
    rig.ctx.sys.jailed = () => false;
    for (const b of boats()) w.removeObject(b.id);
    expect(executeCall(rig.ctx, { tool: 'sail', args: { destination: 'pier' } }, tools)).toEqual({ ok: false, message: 'There are no boats on this island.' });
  });

  it('at sea the rider can talk, look and write in its notebook, but anything else waits until it is ashore', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    sail(r, 'west beach');
    tick(5, [r]);
    const at = { ...red.pos };
    const lines = decide(r, [
      { tool: 'say', args: { text: 'Hello from the sea' } }, { tool: 'look_around', args: {} },
      { tool: 'write_notebook', args: { text: 'Sailing west.' } }, { tool: 'go_to', args: { target: 'pond' } }, { tool: 'sail', args: { destination: 'pier' } },
    ]);
    const refusal = "You're in a boat on the way to the west beach. You can do that once you're ashore.";
    expect(lines.slice(3)).toEqual([`go_to: ${refusal}`, `sail: ${refusal}`]);
    expect(lines[0]).toMatch(/^say: /);
    expect(lines[1]).toMatch(/^look_around: /);
    expect(lines[2]).toMatch(/^write_notebook: /);
    expect(rig.ctx.notebook.text).toContain('Sailing west.');
    expect(r.q.doing()).toBe('sailing to the west beach');
    tick(1, [r]);
    expect(dist2(red.pos, at)).toBeGreaterThan(2);                 // still under way, with its boat
    expect(isRiding(w, red)).toBe(true);
  });

  it('a new decision at sea with something lasting in it replaces the old plan, as ashore: what was left of the old one does not run on landing', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    decide(r, [{ tool: 'sail', args: { destination: 'west beach' } }, { tool: 'go_to', args: { target: 'pond' } }]);
    tick(5, [r]);
    expect(decide(r, [{ tool: 'go_to', args: { target: 'campfire' } }]))
      .toEqual(["go_to: You're in a boat on the way to the west beach. You can do that once you're ashore."]);
    expect(r.q.pending).toEqual([]);
    expect(r.q.doing()).toBe('sailing to the west beach');          // the trip itself carries on
    const lines = tick(65, [r]);
    expect(lines).toEqual(['sail: You sailed to the west beach and stepped ashore.']);
    expect(red.pos).toMatchObject({ x: -48, y: 2 });
  });

  it('a decision at sea of only instant calls leaves the plan as it was, as ashore: the walk it planned runs on landing', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    decide(r, [{ tool: 'sail', args: { destination: 'west beach' } }, { tool: 'go_to', args: { target: 'pond' } }]);
    tick(5, [r]);
    expect(decide(r, [{ tool: 'say', args: { text: 'Nearly there' } }])[0]).toMatch(/^say: /);
    expect(r.q.pending.map((c) => c.tool)).toEqual(['go_to']);
    tick(65, [r]);
    expect(r.q.doing()).toBe('walking to the pond');
    expect(dist2(red.pos, { x: -48, y: 2 })).toBeGreaterThan(2);
  });

  it('a wait at sea keeps the trip going, as a wait keeps any timed activity going (Ruling FT): it says so, and the plan is left as it was', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    decide(r, [{ tool: 'sail', args: { destination: 'west beach' } }, { tool: 'go_to', args: { target: 'pond' } }]);
    tick(5, [r]);
    expect(r.q.busy(r.ctx)).toEqual({ what: 'sailing to the west beach', left: expect.any(Number), unit: 's' });
    const left = r.q.busy(r.ctx)!.left!;
    expect(left).toBeGreaterThan(20);
    expect(decide(r, [{ tool: 'wait', args: { seconds: 30 } }])).toEqual([`wait: You keep sailing to the west beach (about ${left} s left).`]);
    expect(r.q.pending.map((c) => c.tool)).toEqual(['go_to']);
    const lines = tick(left + 2, [r]);
    expect(lines[0]).toBe('sail: You sailed to the west beach and stepped ashore.');
    expect(r.q.doing()).toBe('walking to the pond');
  });

  it('stop at sea is refused as anything lasting is: the trip goes on (Ruling FX)', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    sail(r, 'west beach');
    tick(5, [r]);
    expect(decide(r, [{ tool: 'stop', args: {} }])).toEqual(["stop: You're in a boat on the way to the west beach. You can do that once you're ashore."]);
    expect(r.q.doing()).toBe('sailing to the west beach');
  });

  it('a knocked-down rider: the decision it made meanwhile is still refused at sea when it can act again', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    sail(r, 'west beach');
    tick(5, [r]);
    const refusal = "You're in a boat on the way to the west beach. You can do that once you're ashore.";
    red.stunnedUntil = w.t + 2;
    expect(tick(0.5, [r])).toContain('sail: You were knocked down.');
    expect(decide(r, [{ tool: 'go_to', args: { target: 'pond' } }])).toEqual([]);   // parked until it can act again
    const lines = tick(3, [r]);
    expect(lines).toContain(`go_to: ${refusal}`);
    expect(r.q.doing()).not.toBe('walking to the pond');
    expect(isRiding(w, red)).toBe(true);
  });

  it("the boat's moves reach the renderer as object changes: when it sets off, about once a second at sea, and when it moors", () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    w.takeDelta();
    sail(r, 'pier');
    const changes: WorldObject[][] = [w.takeDelta().objectsChanged.map((o) => JSON.parse(JSON.stringify(o)) as WorldObject)];
    for (let n = 0; n < 400 && isRiding(w, red); n++) {
      tick(DT, [r]);
      changes.push(w.takeDelta().objectsChanged.map((o) => JSON.parse(JSON.stringify(o)) as WorldObject));
    }
    const seen = changes.flat().filter((o) => o.id === 'boat#1');
    expect(seen[0].state).toMatchObject({ stop: null, riderId: red.id });
    const took = sailActions()[0];
    const secs = took.t - took.startT!;
    expect(seen.length).toBeGreaterThanOrEqual(Math.floor(secs));
    expect(seen.length).toBeLessThanOrEqual(Math.ceil(secs) + 3);
    expect(seen.at(-1)).toMatchObject({ pos: { h: 0 }, state: { stop: 'pier', riderId: null } });
    expect(mooredAtSpot(seen.at(-1)!, 'pier')).toBe(true);
    const xs = seen.map((o) => o.pos.x);
    expect(new Set(xs).size).toBeGreaterThan(5);                   // it moved between updates
  });

  it('a boat that comes back to the port moors at a free mooring beside the dock, not on it', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    sail(r, 'pier');
    tick(40, [r]);
    sail(r, 'port');
    tick(40, [r]);
    const boat = boats()[0];
    expect(boat.state).toEqual({ stop: 'port', riderId: null });
    expect({ x: boat.pos.x, y: boat.pos.y }).toEqual(FULL_MOORINGS[0]);
    expect(w.isSea(boat.pos.x, boat.pos.y)).toBe(true);
    expect(red.pos).toMatchObject({ x: 47, y: 9 });
  });

  it('a rider who dies at sea: its boat carries on empty and moors at its stop (Ruling ER); the rider comes back on land and stays there', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    sail(r, 'west beach');
    tick(20, [r]);
    const boat = boats()[0];
    const where = { ...boat.pos };
    killAgent(w, red, 'thirst', r.q, rig.ctx.emit);
    tick(1, [r]);
    expect(boat.state).toMatchObject({ stop: null, riderId: null, voyage: { to: 'west beach' } });
    expect(dist2(boat.pos, where)).toBeGreaterThan(2);            // still under way
    respawn(w, red, 0, 70, true);
    const back = { ...red.pos };
    tick(60, [r]);
    expect(red.pos).toEqual(back);
    expect(w.isSea(red.pos.x, red.pos.y)).toBe(false);
    expect(boat.state).toEqual({ stop: 'west beach', riderId: null });
    expect(mooredAtSpot(boat, 'west beach')).toBe(true);
    expect(sailActions()).toEqual([]);                             // the trip was never Red's to finish
  });

  it('a rider moved off its boat by anything else (an arrest): the boat carries on empty and moors; the agent stays where it was put', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    sail(r, 'pier');
    tick(0.5, [r]);
    const boat = boats()[0];
    red.pos = { x: 20, y: 20, h: w.grid.standH(20, 20) };
    tick(40, [r]);
    expect(boat.state).toEqual({ stop: 'pier', riderId: null });
    expect(mooredAtSpot(boat, 'pier')).toBe(true);
    expect(red.pos).toMatchObject({ x: 20, y: 20 });
    expect(sailActions().map((e) => [e.ok, e.message])).toEqual([[false, 'Your boat trip to the pier ended early.']]);
    expect(boats().every((b) => b.state.stop !== null)).toBe(true);   // nothing left adrift
  });

  it('a zombie never goes for a rider at sea', () => {
    const night = 1800;
    w.cfg.events.zombies = true;
    const dir = new ZombieDirector(new Rng(7));
    const r = bodyOf(red);
    atStop(red, 'port');
    sail(r, 'pier');
    w.clock.t = night;
    const z: Zombie = { id: 'zombie#1', pos: { x: red.pos.x + 0.6, y: red.pos.y, h: red.pos.h }, health: 100, targetId: null, lastHitT: -2 };
    dir.restore({ night: 1, zombies: [z] });
    const hits: string[] = [];
    const nav = new NavGrid(w);
    for (let n = 0; n < 30; n++) dir.step(w, nav, DT, () => {}, (a) => hits.push(a.id));
    expect(hits).toEqual([]);
    expect(dir.list()[0].targetId).toBeNull();
  });
});

describe('sail on the Big island', () => {
  // Each test builds a fresh Big island and its walk map (about 4 s alone, more beside a parallel suite): 60 s, as the
  // other Big-island hooks have (H1: load flakes).
  beforeEach(() => setUp(new World(bigWorld(1), generateWorld(bigWorld(1)), 3600)), 60_000);

  it('uses the Big stops on a ring of 108 m: port to pier in about the arc length at 3 m/s, landing at (0,104)', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    sail(r, 'pier');
    tick(80, [r]);
    const [done] = sailActions();
    expect(done?.ok).toBe(true);
    const arc = BIG_RING_R * Math.abs(angle(stop(BIG_SEA_STOPS, 'pier').at) - angle(stop(BIG_SEA_STOPS, 'port').at));
    const took = done.t - done.startT!;
    expect(took).toBeGreaterThan((arc / 3) * 0.9);
    expect(took).toBeLessThan((arc / 3) * 1.1);
    expect(red.pos).toMatchObject({ x: 0, y: 104 });
    expect(boats()[0].state).toEqual({ stop: 'pier', riderId: null });
    expect(mooredAtSpot(boats()[0], 'pier')).toBe(true);
  });

  it('an agent at the middle of the port (9 m from its landing point) can sail: it walks to the landing point first (Ruling EQ)', () => {
    const r = bodyOf(red);
    const port = w.places.find((p) => p.name === 'port')!;
    red.pos = { x: port.center.x, y: port.center.y, h: w.grid.standH(port.center.x, port.center.y) };
    expect(sail(r, 'pier')).toEqual([]);
    tick(80, [r]);
    expect(sailActions().map((e) => e.ok)).toEqual([true]);
    expect(red.pos).toMatchObject({ x: 0, y: 104 });
  });

  it('an agent who did go_to port can sail from there', () => {
    const r = bodyOf(red);
    decide(r, [{ tool: 'go_to', args: { target: 'port' } }]);
    tick(120, [r]);
    expect(r.q.current).toBeNull();
    expect(rig.events.filter((e) => e.type === 'action').map((e) => (e as Of<'action'>).message)).toEqual(['You arrived at the port.']);
    expect(sail(r, 'west beach')).toEqual([]);
    tick(150, [r]);
    expect(sailActions().map((e) => e.ok)).toEqual([true]);
    expect(red.pos).toMatchObject({ x: -97, y: 4 });
  });
});

describe('a reset while an agent is at sea', () => {
  const cfgOf = (islandChanges: boolean): RunConfig => ({
    ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'fake')], keepAcrossResets: { islandChanges, belongings: false },
  });
  const reset = (cfg: RunConfig, q: ActionQueue): World => {
    const events: RunEventBody[] = [];
    return performReset({
      world: w, cfg, notebooks: new Map(), queues: new Map([[red.id, q]]), life: 1, emit: (e) => events.push(e),
    }).world;
  };

  beforeEach(() => setUp(makeWorld('full')));

  it('on a kept island the agent respawns on land, and its boat carries on empty and moors at its stop (Ruling ER)', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    sail(r, 'west beach');
    tick(20, [r]);
    const boat = boats()[0];
    const after = reset(cfgOf(true), r.q);
    expect(after).toBe(w);
    expect(boat.state).toMatchObject({ stop: null, riderId: null, voyage: { to: 'west beach' } });
    expect(r.q.current).toBeNull();
    expect(w.isSea(red.pos.x, red.pos.y)).toBe(false);
    const back = { ...red.pos };
    tick(60, [r]);
    expect(red.pos).toEqual(back);
    expect(boat.state).toEqual({ stop: 'west beach', riderId: null });
    expect(mooredAtSpot(boat, 'west beach')).toBe(true);
  });

  it('on a new island the agent respawns on land and both boats are back at the port', () => {
    const r = bodyOf(red);
    atStop(red, 'port');
    sail(r, 'west beach');
    tick(20, [r]);
    const after = reset(cfgOf(false), r.q);
    expect(after).not.toBe(w);
    const fresh = [...after.objects.values()].filter((o) => o.kind === 'boat');
    expect(fresh.map((b) => [b.pos.x, b.pos.y, b.state])).toEqual(FULL_MOORINGS.map((m) => [m.x, m.y, { stop: 'port', riderId: null }]));
    const body = after.agents.get(red.id)!;
    expect(after.isSea(body.pos.x, body.pos.y)).toBe(false);
    expect(isRiding(after, body)).toBe(false);
  });
});

describe('who gets the tools', () => {
  it('sail exists only with the port on, bathe only with the onsen on, the same for every agent', () => {
    const names = (places: { market: boolean; onsen: boolean; port: boolean }) =>
      toolsFor({ ...defaultRunConfig({ ...fullWorld(1), places }), agents: [defaultAgent(0, 'fake', 'a'), defaultAgent(1, 'fake', 'b')] }).map((t) => t.name);
    expect(names({ market: false, onsen: false, port: true })).toContain('sail');
    expect(names({ market: false, onsen: false, port: true })).not.toContain('bathe');
    expect(names({ market: false, onsen: true, port: false })).toContain('bathe');
    expect(names({ market: false, onsen: true, port: false })).not.toContain('sail');
    const sailDef = ALL_TOOLS.find((t) => t.name === 'sail')!;
    expect(sailDef).toMatchObject({ stage: 5, kind: 'activity' });
    expect(sailDef.description).not.toMatch(/crime|illegal|theft|steal/i);
  });
});
