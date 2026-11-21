import { BLOCKS, isSolid } from '../shared/blocks';
import type { AgentId } from '../shared/config';
import type { AgentBody, Item, ItemKind } from '../shared/entities';
import { dist2, type Pos, type XY } from '../shared/geometry';
import { ITEM_DEFS } from '../shared/items';
import { roomFor } from './bag';
import { GRAVITY, surfaceBelow, waterTop } from './movement';
import type { Rng } from './rng';
import { CELL } from './voxels';
import type { World } from './world';

export const THROW = { minSpeed: 4, maxSpeed: 18, heavyFactor: 0.3, handHeight: 1.5, catchRadius: 1.0 };
/** A kick (Task 7.2): launched from where the item lies, this many degrees above level, at strength × maxSpeed m/s. */
export const KICK = { angleDeg: 10, maxSpeed: 14 };

/**
 * One item in the air. `start` is where it left the hand; `maxH` is the highest h it has reached. `releasesOwner`:
 * thrown by its owner (or nobody's), so it is nobody's once it lands and the catcher's once caught (Ruling BT);
 * a flight saved before this was kept counts as true. `kick` (Task 7.2): kicked off the ground, so its kicker can't
 * catch it, and its distance is the kicker's `longest kick`.
 */
export interface Flight {
  itemId: string; throwerId: AgentId | null; start: Pos; maxH: number; startT: number; bounces: number; releasesOwner?: boolean; kick?: boolean;
}
/** Where a flight ended. Distance and height are measured from the ground at the throw point. */
export interface Landing { pos: Pos; inWater: boolean; caughtBy: AgentId | null; distanceM: number; maxHeightM: number; surface: string }

const BOUNCE_MIN_SPEED = 1.5;          // a ball bounces while it hits the ground faster than this (m/s)
const CATCH_RISE = 0.25;               // a catch needs the item to come down from at least this far above the hand
const EPS = 1e-9;
const MAX_SUBSTEP_S = 0.01;
const MAX_SUBSTEP_M = 0.1;             // well under a voxel, so no wall is skipped
const BREAK_FALL_M = 0.5;
const BREAK_R = { min: 0.5, max: 1.3 }; // plus at most half a cell diagonal (0.18 m) after snapping: within 1.5 m

/** Throw speed for strength 0..1 (heavy items fly at 30 %), along a compass bearing and an elevation, plus the thrower's own velocity. */
export function launchVelocity(bearingDeg: number, elevationDeg: number, strength: number, thrower: AgentBody, heavy: boolean): Pos {
  const s = Math.min(1, Math.max(0, strength));
  const speed = (THROW.minSpeed + (THROW.maxSpeed - THROW.minSpeed) * s) * (heavy ? THROW.heavyFactor : 1);
  const b = (bearingDeg * Math.PI) / 180;
  const e = (elevationDeg * Math.PI) / 180;
  const flat = speed * Math.cos(e);
  return {
    x: flat * Math.sin(b) + thrower.vel.x,
    y: -flat * Math.cos(b) + thrower.vel.y,          // north is -y
    h: speed * Math.sin(e) + thrower.vel.h,
  };
}

interface Rest { top: number; restH: number; inWater: boolean; surface: string }

/** Block items lying in the column of (x, y) between `floor` and h, other than `exceptId`. */
function stackedBlocks(w: World, x: number, y: number, floor: number, h: number, exceptId: string): number {
  const [ci, cj] = w.grid.cellOf(x, y, 0);
  let n = 0;
  for (const it of w.items.values()) {
    if (it.kind !== 'block' || it.id === exceptId || it.heldBy !== null || it.vel !== null) continue;
    if (it.pos.h < floor - 0.01 || it.pos.h > h + 0.01) continue;
    const [i, j] = w.grid.cellOf(it.pos.x, it.pos.y, 0);
    if (i === ci && j === cj) n++;
  }
  return n;
}

/**
 * What an item coming down at (x, y) from height h meets (Ruling O): the floor below it plus the
 * blocks stacked on it, or the water over them. `top` is where it touches; `restH` where it stays.
 */
function restAt(w: World, item: { id: string; floats: boolean }, x: number, y: number, h: number): Rest {
  const floor = w.grid.floorBelow(x, y, h);
  const stack = stackedBlocks(w, x, y, floor, h, item.id);
  const ground = floor + CELL * stack;
  const water = waterTop(w, x, y, floor);
  if (water !== null && water > ground) {
    const surface = w.isSea(x, y) ? 'the sea' : 'the water';
    return { top: water, restH: item.floats ? water : ground, inWater: true, surface };
  }
  const [i, j, k] = w.grid.cellOf(x, y, floor - CELL / 2);
  const under = BLOCKS[w.grid.get(i, j, k)];
  const surface = stack > 0 ? 'a block' : under?.solid ? under.name.toLowerCase() : 'the ground';
  return { top: ground, restH: ground, inWater: false, surface };
}

/** Where an item lying still at its spot comes to rest now (after the ground under it changed): on the floor and blocks under it, or in water. */
export function restingHeightOf(w: World, item: Item): number {
  return restAt(w, { id: item.id, floats: ITEM_DEFS[item.kind].floats }, item.pos.x, item.pos.y, item.pos.h).restH;
}

function canCatch(w: World, a: AgentBody, item: Item): boolean {
  if (!a.alive || (a.anim !== 'idle' && a.anim !== 'jump')) return false;   // walking, swimming, climbing or carrying can't
  return ITEM_DEFS[item.kind].small && roomFor(w, a, item.kind) > 0;    // into the bag, by its slots (Task 3.6)
}

/** Seconds into a substep at which height h0 + v t - g t²/2 comes down to `top` (clamped to [0, dt]). */
function contactTime(h0: number, v: number, top: number, dt: number): number {
  const disc = v * v + 2 * GRAVITY * (h0 - top);
  const t = (v + Math.sqrt(Math.max(0, disc))) / GRAVITY;
  return Math.min(dt, Math.max(0, t));
}

/**
 * Advances a flying item by dt, in substeps short enough to stay exact at 0.1 s steps. It bounces off
 * solid voxels (a ball keeps half its speed, anything else stops against a wall), stops beyond the
 * island boundary and drops straight down (Ruling E), may be caught by its thrower, and comes to
 * rest on the floor, on stacked blocks, or in water (floating at the surface or sinking). Returns
 * the landing when it stops, else null.
 */
export function stepItem(w: World, item: Item, f: Flight, dt: number): Landing | null {
  const v = item.vel ?? { x: 0, y: 0, h: 0 };
  item.vel = v;
  const p = item.pos;
  const bounce = item.kind === 'ball' ? ITEM_DEFS.ball.bounce : 0;
  const thrower = f.throwerId && !f.kick ? w.agents.get(f.throwerId) : undefined;   // only a thrower catches
  const self = { id: item.id, floats: ITEM_DEFS[item.kind].floats };
  const speed = Math.hypot(v.x, v.y, v.h) + GRAVITY * dt;
  const n = Math.min(10_000, Math.max(Math.ceil(dt / MAX_SUBSTEP_S - EPS), Math.ceil((speed * dt) / MAX_SUBSTEP_M), 1));
  const sdt = dt / n;

  for (let s = 0; s < n; s++) {
    if (Math.hypot(p.x, p.y) > w.boundaryR) v.x = v.y = 0;

    // Sideways: a solid voxel in the way stops it (a ball bounces back).
    let nx = p.x + v.x * sdt;
    let ny = p.y + v.y * sdt;
    if (solidAt(w, nx, p.y, p.h)) { nx = p.x; v.x *= -bounce; }
    if (solidAt(w, nx, ny, p.h)) { ny = p.y; v.y *= -bounce; }

    // Up and down: an exact parabola over the substep.
    let nh = p.h + v.h * sdt - (GRAVITY * sdt * sdt) / 2;
    let nvh = v.h - GRAVITY * sdt;
    if (v.h > 0 && solidAt(w, nx, ny, nh)) { nh = p.h; nvh = -v.h * bounce; }    // a ceiling
    if (v.h > 0 && nvh <= 0) f.maxH = Math.max(f.maxH, p.h + (v.h * v.h) / (2 * GRAVITY));
    f.maxH = Math.max(f.maxH, nh);

    // The thrower catches it on the way down past their hand.
    if (thrower && nvh < 0 && canCatch(w, thrower, item)) {
      const hand = thrower.pos.h + THROW.handHeight;
      if (p.h > hand && nh <= hand && f.maxH >= hand + CATCH_RISE) {
        const u = (p.h - hand) / (p.h - nh);
        const at = { x: p.x + (nx - p.x) * u, y: p.y + (ny - p.y) * u };
        if (dist2(at, thrower.pos) <= THROW.catchRadius) return caught(w, item, f, thrower, at, hand);
      }
    }

    const rest = restAt(w, self, nx, ny, p.h);
    if (nh <= rest.top && nvh < 0) {
      const t = contactTime(p.h, v.h, rest.top, sdt);
      const cx = p.x + (nx - p.x) * (t / sdt);
      const cy = p.y + (ny - p.y) * (t / sdt);
      const impact = GRAVITY * t - v.h;
      if (!rest.inWater && bounce > 0 && impact > BOUNCE_MIN_SPEED) {
        f.bounces++;
        p.x = cx; p.y = cy; p.h = rest.top;
        v.h = impact * bounce;
        continue;
      }
      return land(w, item, f, cx, cy, rest);
    }

    p.x = nx; p.y = ny; p.h = nh;
    v.h = nvh;
  }
  return null;
}

function solidAt(w: World, x: number, y: number, h: number): boolean {
  const [i, j, k] = w.grid.cellOf(x, y, h);
  return isSolid(w.grid.get(i, j, k));
}

/** Metres above the ground at the throw point. */
function heightAboveStart(w: World, f: Flight): number {
  return f.maxH - surfaceBelow(w, f.start.x, f.start.y, f.start.h);
}

/** Where a thing that lands or is put down at (x, y) sits: a block on the centre of its voxel cell, anything else right there. */
export function restingSpot(w: World, kind: ItemKind, x: number, y: number): XY {
  if (kind !== 'block') return { x, y };
  const [i, j] = w.grid.cellOf(x, y, 0);
  const c = w.grid.centerOf(i, j, 0);
  return { x: c.x, y: c.y };
}

function land(w: World, item: Item, f: Flight, x: number, y: number, rest: Rest): Landing {
  const at = restingSpot(w, item.kind, x, y);
  item.pos = { x: at.x, y: at.y, h: rest.restH };
  item.vel = null;
  return {
    pos: { ...item.pos }, inWater: rest.inWater, caughtBy: null,
    distanceM: dist2(item.pos, f.start), maxHeightM: heightAboveStart(w, f), surface: rest.surface,
  };
}

function caught(w: World, item: Item, f: Flight, a: AgentBody, at: { x: number; y: number }, hand: number): Landing {
  item.pos = { x: a.pos.x, y: a.pos.y, h: hand };
  item.vel = null;
  item.heldBy = a.id;
  a.inventory.push(item.id);
  return {
    pos: { ...item.pos }, inWater: false, caughtBy: a.id,
    distanceM: dist2(at, f.start), maxHeightM: heightAboveStart(w, f), surface: 'hands',
  };
}

/**
 * A big rock that falls at least 0.5 m sheds 1–3 blocks, each resting on its cell within 1.5 m of
 * the rock (the rock stays). A softer fall sheds nothing. Returns the new block items.
 */
export function breakBigRock(w: World, rock: Item, fallH: number, rng: Rng): Item[] {
  if (fallH < BREAK_FALL_M) return [];
  const want = rng.int(1, 3);
  const out: Item[] = [];
  for (let tries = 0; out.length < want && tries < 30; tries++) {
    const angle = rng.next() * 2 * Math.PI;
    const r = BREAK_R.min + rng.next() * (BREAK_R.max - BREAK_R.min);
    const [i, j] = w.grid.cellOf(rock.pos.x + r * Math.cos(angle), rock.pos.y + r * Math.sin(angle), 0);
    const c = w.grid.centerOf(i, j, 0);
    if (!w.inBounds(c.x, c.y)) continue;
    const rest = restAt(w, { id: '', floats: ITEM_DEFS.block.floats }, c.x, c.y, rock.pos.h + 2 * CELL);
    if (solidAt(w, c.x, c.y, rest.restH + CELL / 2)) continue;      // that spot is inside a wall
    out.push(w.addItem('block', { x: c.x, y: c.y, h: rest.restH }));
  }
  return out;
}
