import type { AgentId } from '../shared/config';
import type { AgentBody, WorldObject } from '../shared/entities';
import { bearingDeg, dist2, type XY } from '../shared/geometry';
import { crossed } from './clock';
import { THROW } from './physics';
import type { World } from './world';
import { BOATS as BIG_MOORINGS } from './worldgen/big';
import { BOATS as FULL_MOORINGS } from './worldgen/full';

/**
 * The port's boats (Task 5.3, spec §4.2). A boat is a world object: `state.stop` is the stop it is moored at (null while
 * under way) and `state.riderId` who is in it; while it sails, `state.voyage` holds the trip. Boats go round the island
 * on a ring of sea, the shorter way, at BOAT.speed m/s of island time, and never leave the island's waters. A trip is
 * always finished: a boat whose rider died or was taken off it carries on empty and moors (Ruling ER), so no boat is ever
 * left adrift. Each stop has two mooring spots (Ruling ES). Their moves reach the live view as object changes.
 */
export const BOAT = { speed: 3, ringR: 56 };
/** The Big island's ring (spec §11.2): its stops lie round it, as the Full island's lie round BOAT.ringR. */
export const BIG_RING_R = 108;
/** How near a stop's landing point an agent must stand to take a boat there. */
export const STOP_REACH = 6;
/** Within this of a stop's landing point, `sail` walks there first (Ruling EQ); farther away it says where the stops are. */
export const WALK_TO_STOP = 15;
/** How far along the ring each side of a stop's `at` its two mooring spots are (Ruling ES; the port has the generator's). */
export const MOORING_GAP = 2;

export interface SeaStop { name: string; at: XY; land: XY }

/**
 * The Full island's stops: where boats moor (round `at`) and where a rider steps ashore (`land`). Every `at` is open sea
 * (Ruling EP): the port's is the first of its moorings beside the dock (the dock's end is deck), and the pier's lies on
 * the ring far enough east of the deck that both its mooring spots clear it (Ruling BE moved it off the deck to (3,56)).
 */
export const SEA_STOPS: SeaStop[] = [
  { name: 'port', at: { x: 55, y: 7 }, land: { x: 47, y: 9 } },
  { name: 'pier', at: { x: 5, y: 55.8 }, land: { x: 0, y: 51 } },
  { name: 'campfire beach', at: { x: -32, y: 45 }, land: { x: -27, y: 40 } },
  { name: 'west beach', at: { x: -55, y: 2 }, land: { x: -48, y: 2 } },
  { name: 'north beach', at: { x: 0, y: -54 }, land: { x: 0, y: -47 } },
  { name: 'tide pools', at: { x: 40, y: -38 }, land: { x: 35, y: -32 } },
];

/**
 * The Big island's stops, used when `world.cfg.island === 'big'`. Ruling BE: the campfire beach's `at` is (−60,90), out at
 * sea. Ruling EP: the port's `at` is the first of its moorings, and the pier's is on the ring beside the deck.
 */
export const BIG_SEA_STOPS: SeaStop[] = [
  { name: 'port', at: { x: 106, y: 7.5 }, land: { x: 92, y: 11 } },
  { name: 'pier', at: { x: 5, y: 108 }, land: { x: 0, y: 104 } },
  { name: 'campfire beach', at: { x: -60, y: 90 }, land: { x: -50, y: 80 } },
  { name: 'west beach', at: { x: -106, y: 4 }, land: { x: -97, y: 4 } },
  { name: 'north beach', at: { x: 0, y: -100 }, land: { x: 0, y: -93 } },
  { name: 'tide pools', at: { x: 70, y: -76 }, land: { x: 64, y: -68 } },
];

/** A trip under way: the stops it goes from and to, where it set off and where it will moor, and how far it has come (m). */
export interface Voyage { from: string; to: string; start: XY; dest: XY; along: number }

const SEA_LEVEL = 0;
/** A rider sits on its boat's floor, one cell above the water. */
const RIDE_H = 0.25;
/** How often (island seconds) a moving boat is sent to the live view; it draws the boat moving smoothly in between (Task 5.4). */
const UPDATE_EVERY = 1;
const EPS = 1e-9;

export const seaStops = (w: World): SeaStop[] => (w.cfg.island === 'big' ? BIG_SEA_STOPS : SEA_STOPS);
const ringOf = (w: World): number => (w.cfg.island === 'big' ? BIG_RING_R : BOAT.ringR);
const mooringsOf = (w: World): readonly XY[] => (w.cfg.island === 'big' ? BIG_MOORINGS : w.cfg.island === 'full' ? FULL_MOORINGS : []);

export const boatsOf = (w: World): WorldObject[] => [...w.objects.values()].filter((o) => o.kind === 'boat');
export const voyageOf = (boat: WorldObject): Voyage | null => (boat.state.voyage as Voyage | undefined) ?? null;

/** The boat the agent is in, if any. */
export const boatOf = (w: World, id: AgentId): WorldObject | undefined => boatsOf(w).find((b) => b.state.riderId === id);
/** True while the agent is in a boat: out at sea, where it can talk, look and use its notebook, and nothing else. */
export const isRiding = (w: World, a: AgentBody): boolean => boatOf(w, a.id) !== undefined;
/** The agents in boats now. */
export const riderIds = (w: World): Set<AgentId> => new Set(boatsOf(w).map((b) => b.state.riderId).filter((id): id is AgentId => typeof id === 'string'));

/** What a rider is told when it tries anything but talking, looking and its notebook; null for an agent ashore. */
export function atSeaRefusal(w: World, a: AgentBody): string | null {
  const boat = boatOf(w, a.id);
  const v = boat ? voyageOf(boat) : null;
  return v ? `You're in a boat on the way to the ${v.to}. You can do that once you're ashore.` : null;
}

/** The way a boat goes from `start` to `dest`: out (or in) to the ring, round it the shorter way, then in (or out) to `dest`. */
export interface Route { length: number; at(s: number): XY }

export function routeBetween(start: XY, dest: XY, ringR: number): Route {
  const [r0, r1] = [Math.hypot(start.x, start.y), Math.hypot(dest.x, dest.y)];
  const [a0, a1] = [Math.atan2(start.y, start.x), Math.atan2(dest.y, dest.x)];
  let turn = a1 - a0;
  while (turn > Math.PI) turn -= 2 * Math.PI;
  while (turn <= -Math.PI) turn += 2 * Math.PI;
  const out = Math.abs(ringR - r0), arc = ringR * Math.abs(turn), inward = Math.abs(r1 - ringR);
  const polar = (r: number, a: number): XY => ({ x: r * Math.cos(a), y: r * Math.sin(a) });
  const part = (s: number, len: number): number => (len > EPS ? Math.min(1, Math.max(0, s / len)) : 1);
  return {
    length: out + arc + inward,
    at(s: number): XY {
      if (s <= out) return polar(r0 + (ringR - r0) * part(s, out), a0);
      if (s <= out + arc) return polar(ringR, a0 + Math.sign(turn) * ((s - out) / ringR));
      return polar(ringR + (r1 - ringR) * part(s - out - arc, inward), a1);
    },
  };
}

/** Island seconds until the agent's boat comes in; 0 when it isn't in one under way (Ruling FT's busy line). */
export function tripSecondsLeft(w: World, a: AgentBody): number {
  const boat = boatOf(w, a.id);
  const v = boat ? voyageOf(boat) : null;
  return v ? Math.max(0, routeBetween(v.start, v.dest, ringOf(w)).length - v.along) / BOAT.speed : 0;
}

/** The stop named `text` (any of its names: "the Pier", "jetty", "campfire_beach"), if there is one. */
export function findStop(w: World, text: string): SeaStop | undefined {
  const norm = (s: string): string => s.trim().toLowerCase().replace(/[_\s]+/g, ' ').replace(/^the /, '');
  const key = norm(text);
  return seaStops(w).find((s) => {
    const place = w.places.find((p) => p.name === s.name);
    return [s.name, ...(place?.aliases ?? [])].some((n) => norm(n) === key);
  });
}

/** The stop whose landing point is nearest `p`, and how far that is. */
export function nearestStop(w: World, p: XY): { stop: SeaStop; dist: number } {
  return seaStops(w).map((stop) => ({ stop, dist: dist2(p, stop.land) })).sort((a, b) => a.dist - b.dist)[0];
}

/**
 * A stop's two mooring spots (Ruling ES): the port's are the generator's, either side of the dock; every other stop's lie
 * MOORING_GAP m along the ring each side of its `at`, at the same distance from the middle of the island.
 */
export function mooringSpots(w: World, stop: SeaStop): XY[] {
  const port = stop.name === 'port' ? mooringsOf(w) : [];
  if (port.length) return port.map((p) => ({ x: p.x, y: p.y }));
  const r = Math.hypot(stop.at.x, stop.at.y);
  const a = Math.atan2(stop.at.y, stop.at.x);
  return [-1, 1].map((side) => ({ x: r * Math.cos(a + (side * MOORING_GAP) / r), y: r * Math.sin(a + (side * MOORING_GAP) / r) }));
}

/** Where a boat bound for `to` will moor: a spot no other boat is moored at or bound for, so two never share one. */
function mooringFor(w: World, boat: WorldObject, to: SeaStop): XY {
  const others = boatsOf(w).filter((b) => b !== boat);
  const taken = (p: XY): boolean => others.some((b) => {
    const dest = voyageOf(b)?.dest;
    return dest ? dist2(dest, p) < b.radius : dist2(b.pos, p) < b.radius;
  });
  const spots = mooringSpots(w, to);
  return spots.find((p) => !taken(p)) ?? spots[0];
}

/** The agent's held things go where it is now (it moved without walking). */
function carryHeld(w: World, a: AgentBody): void {
  for (const id of a.inventory) {
    const it = w.items.get(id);
    if (it) it.pos = { x: a.pos.x, y: a.pos.y, h: a.pos.h + THROW.handHeight };
  }
}

/** The agent gets into `boat`, moored at `from`, and it sets off for `to`. The caller has checked everything. */
export function board(w: World, boat: WorldObject, a: AgentBody, from: SeaStop, to: SeaStop): void {
  const voyage: Voyage = { from: from.name, to: to.name, start: { x: boat.pos.x, y: boat.pos.y }, dest: mooringFor(w, boat, to), along: 0 };
  boat.state = { stop: null, riderId: a.id, voyage };
  w.updateObject(boat);
  a.pos = { x: boat.pos.x, y: boat.pos.y, h: RIDE_H };
  a.vel = { x: 0, y: 0, h: 0 };
  carryHeld(w, a);
}

/** True for a boat that set off from `stop` with its rider and is still within reach of where it left. */
export const leaving = (boat: WorldObject, stop: SeaStop): boolean => {
  const v = voyageOf(boat);
  return v !== null && boat.state.riderId !== null && v.from === stop.name && dist2(boat.pos, v.start) <= STOP_REACH;
};

/** The rider is no longer in the boat; a boat under way carries on empty to its stop and moors there (Ruling ER). */
export function dropRider(w: World, boat: WorldObject): void {
  boat.state.riderId = null;
  w.updateObject(boat);
}

/** A reset on a kept island (performReset): every rider is respawned on land, and each boat it was in sails on empty. */
export function releaseBoats(w: World): void {
  for (const b of boatsOf(w)) if (b.state.riderId !== null) dropRider(w, b);
}

/**
 * Moves every boat under way through the island-time interval [w.t, w.t + dt], its rider with it (the caller advances the
 * clock afterwards). A boat that reaches its stop moors at its spot there, and its rider steps ashore at the stop's landing
 * point. A rider who is dead, or was moved off its boat (an arrest), is no longer in it: the boat carries on empty and
 * moors all the same (Ruling ER). Returns a line for each rider who came in ("Red sailed to the pier.").
 */
export function stepBoats(w: World, dt: number): string[] {
  const lines: string[] = [];
  for (const boat of boatsOf(w)) {
    const v = voyageOf(boat);
    if (!v) continue;
    let rider = typeof boat.state.riderId === 'string' ? w.agents.get(boat.state.riderId as AgentId) : undefined;
    if (boat.state.riderId !== null && (!rider?.alive || dist2(rider.pos, boat.pos) > boat.radius)) {
      dropRider(w, boat);
      rider = undefined;
    }
    const route = routeBetween(v.start, v.dest, ringOf(w));
    const from = { x: boat.pos.x, y: boat.pos.y };
    v.along = Math.min(route.length, v.along + BOAT.speed * dt);
    if (v.along >= route.length - EPS) {
      boat.pos = { x: v.dest.x, y: v.dest.y, h: SEA_LEVEL };
      boat.state = { stop: v.to, riderId: null };
      w.updateObject(boat);
      if (!rider) continue;
      const land = seaStops(w).find((s) => s.name === v.to)!.land;
      rider.pos = { x: land.x, y: land.y, h: w.grid.standH(land.x, land.y) };
      carryHeld(w, rider);
      lines.push(`${rider.name} sailed to the ${v.to}.`);
      continue;
    }
    const p = route.at(v.along);
    boat.pos = { x: p.x, y: p.y, h: SEA_LEVEL };
    if (rider) {
      rider.pos = { x: p.x, y: p.y, h: RIDE_H };
      if (dist2(from, p) > EPS) rider.facing = bearingDeg(from, p);
    }
    if (crossed(w.t, w.t + dt, UPDATE_EVERY)) w.updateObject(boat);
  }
  return lines;
}
