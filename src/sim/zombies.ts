import { B } from '../shared/blocks';
import type { AgentId } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { RunEventBody } from '../shared/events';
import { dist2, type Pos, type XY } from '../shared/geometry';
import { isStunned } from './actionQueue';
import { riderIds } from './boats';
import type { SimClock } from './clock';
import type { MoveMode, NavGrid } from './nav';
import type { Rng } from './rng';
import { REACH_UP } from './world';
import { HIT_CHECK_H, roomDoorAt, sheltered, wallBetween, zombieBarred } from './shelter';
import { wake } from './tools/survival';
import type { World } from './world';

/** Every number that shapes a zombie, in one place. Metres, seconds, health points. */
export const ZOMBIE = {
  health: 100,
  /** Chasing speed; they dawdle at half of it while wandering. */
  speed: 1.0, wanderSpeed: 0.5,
  /** The hit on an agent: this much, at most once per `hitEvery`, from within `hitRange`. A full-health agent lasts about a minute, two turns (Ruling BZ). */
  hitDamage: 5, hitEvery: 3, hitRange: 1,
  /** They stop this close to their prey rather than stand on it. */
  standOff: 0.8,
  /** They go for the nearest agent within this far. */
  chaseRange: 25,
  /** They never come nearer than this to a lit fire. */
  fireDistance: 5,
  /** A sleeper this close wakes up. */
  wakeRange: 3,
  /** A new path at most this often per zombie. */
  repathEvery: 1,
  /** A night's batch is 2 + the day, at most 8. */
  batchBase: 2, batchMax: 8,
  /** What one hit from an agent takes off: 3 hits kill (Task 3.5). */
  agentHit: 34,
} as const;

export const NIGHT_FALLS = 'Night falls. Zombies are coming out of the sea.';
/**
 * What the night's notice adds about being safe (Ruling BZ): the same world knowledge for every model. On an island with
 * any door it says how doors keep them out (Task 3.5); without one, only the fires.
 */
const safeLine = (w: World): string => (w.doors().length
  ? "They can't open doors: inside a building with its door shut you are safe from them, and they keep away from lit fires."
  : 'They keep away from lit fires.');
export const ZOMBIES_CRUMBLE = 'The zombies crumble into sand.';
const WOKEN = 'A zombie came close and woke you up.';

const EPS = 1e-6;
/** Wander goals are this far off (metres). */
const WANDER_MIN = 4, WANDER_MAX = 12;
/** A zombie's vertical reach: it does not hit someone on a roof or in a pit. */
const HIT_HEIGHT = REACH_UP;

/** A path a zombie is walking: the points after the first are still to come. */
export interface ZombieRoute { points: Pos[]; modes: MoveMode[]; i: number; nextT: number }

export interface Zombie {
  id: string; pos: Pos; health: number; targetId: AgentId | null; lastHitT: number;
  /** Where it drifts when nobody is in range. */
  wander?: XY | null;
  /** Saved with the zombie, so a resumed night goes on exactly as it would have. */
  route?: ZombieRoute | null;
}

interface ZombieState { night: number; zombies: Zombie[] }

const litFires = (w: World): XY[] =>
  [...w.objects.values()].filter((o) => (o.kind === 'campfire' || o.kind === 'fireplace') && o.state.lit === true).map((o) => o.pos);

/** The night a moment belongs to: the day it fell on (the hours after midnight belong to the night before). */
function nightOf(c: SimClock): number {
  return c.hourOfDay() >= 20 ? c.dayNumber() : c.dayNumber() - 1;
}

/**
 * The night's undead (spec §4.5). They climb out of the sea at nightfall, walk at the nearest agent within 25 m
 * (or drift about), hit anyone within 1 m, shun lit fires, never come into a building or near a doorway, and crumble at
 * dawn. An agent inside a closed room with its door shut, or out in a boat, is safe from them (src/sim/shelter.ts).
 * The director owns no rules about agents: damage goes through `onHit`, so the run decides what a hit does.
 */
export class ZombieDirector {
  zombies = new Map<string, Zombie>();
  /** The night that already had its batch (0: none yet). */
  private night = 0;

  constructor(private readonly rng: Rng) {}

  list(): Zombie[] { return [...this.zombies.values()]; }

  /** Takes `damage` off a zombie; at 0 it crumbles. Null for an id that is not there. */
  hurt(id: string, damage: number): { health: number; killed: boolean } | null {
    const z = this.zombies.get(id);
    if (!z) return null;
    z.health = Math.max(0, z.health - damage);
    if (z.health > 0) return { health: z.health, killed: false };
    this.zombies.delete(id);
    return { health: 0, killed: true };
  }

  /** A reset clears every zombie. The night that had its batch stays spent: the rest of it is quiet. */
  reset(): void { this.zombies.clear(); }

  /**
   * One tick (the clock has already moved). Returns the lines every living agent is told, and emits their
   * `world_event`s. `onHit` applies a zombie's hit to an agent. `heat`: where cells are burning (Task 4.5), shunned like lit fires.
   */
  step(
    w: World, nav: NavGrid, dt: number, emit: (e: RunEventBody) => void, onHit: (a: AgentBody, dmg: number) => void, heat: XY[] = [],
  ): string[] {
    if (!w.cfg.events.zombies) return [];
    const lines: string[] = [];
    const say = (text: string) => { lines.push(text); emit({ type: 'world_event', kind: 'zombies', text }); };
    if (w.clock.isNight()) {
      const night = nightOf(w.clock);
      if (night !== this.night) {
        this.night = night;
        this.spawn(w, Math.min(ZOMBIE.batchBase + Math.max(1, night), ZOMBIE.batchMax), heat);
        say(`${NIGHT_FALLS} ${safeLine(w)}`);
      }
    } else if (this.zombies.size) {
      this.zombies.clear();
      say(ZOMBIES_CRUMBLE);
    }
    if (!this.zombies.size) return lines;

    const fires = [...litFires(w), ...heat];
    const atSea = riderIds(w);                                   // out in a boat (Task 5.3): out of their reach
    // One rule for safe (Task 3.5): behind a shut door in a closed room, or out in a boat. The safe are not prey, and a
    // zombie near them doesn't wake them either.
    const prey = [...w.agents.values()].filter((a) => a.alive && !sheltered(w, a.pos) && !atSea.has(a.id));
    for (const z of this.zombies.values()) {
      // Never through a wall (whole-branch review sim m-3): what can't hit a sleeper doesn't wake it either.
      for (const a of prey) if (a.sleep && dist2(z.pos, a.pos) <= ZOMBIE.wakeRange && !this.throughWall(w, z, a)) wake(a, WOKEN);
      const target = nearest(z.pos, prey.filter((a) => a.alive), ZOMBIE.chaseRange);
      z.targetId = target?.id ?? null;
      this.move(w, nav, z, target, fires, dt);
      if (target && this.canHit(w, z, target)) {
        z.lastHitT = w.t;
        emit({ type: 'attack', by: 'zombie', zombie: z.id, target: target.id, damage: ZOMBIE.hitDamage });
        onHit(target, ZOMBIE.hitDamage);
      }
    }
    return lines;
  }

  /**
   * In reach, its own 2 s are up, and the agent isn't already knocked down (no health): a hit on someone down adds nothing.
   * Rulings NC and NE: someone indoors is hit only with no wall between (across the doorway, or through a hole), never
   * through a solid wall or a (glazed) window.
   */
  private canHit(w: World, z: Zombie, a: AgentBody): boolean {
    if (!(a.alive && !isStunned(w, a) && w.t - z.lastHitT >= ZOMBIE.hitEvery - EPS && dist2(z.pos, a.pos) <= ZOMBIE.hitRange + EPS
      && Math.abs(z.pos.h - a.pos.h) <= HIT_HEIGHT)) return false;
    return !this.throughWall(w, z, a);
  }

  /**
   * Whether a wall stands between the zombie and an agent indoors (Rulings NC, NE): not across the doorway or through a
   * hole a body walks through, but a solid wall or a (glazed) window. The one test for its hits and for waking a sleeper.
   */
  private throughWall(w: World, z: Zombie, a: AgentBody): boolean {
    const room = roomDoorAt(w, a.pos);
    return !!room && wallBetween(w, z.pos, a.pos, room.pos.h, HIT_CHECK_H);
  }

  // ---------- spawning ----------

  /** `count` zombies on random beach cells (sand above the sea, clear of fires, buildings and doorways). */
  private spawn(w: World, count: number, heat: XY[]): void {
    const fires = [...litFires(w), ...heat];
    let made = 0;
    for (let tries = 0; tries < count * 300 && made < count; tries++) {
      const angle = this.rng.next() * Math.PI * 2;
      const r = this.rng.next() * w.boundaryR;
      const at = { x: Math.cos(angle) * r, y: Math.sin(angle) * r };
      if (!isBeach(w, at) || zombieBarred(w, at) || nearFire(fires, at, ZOMBIE.fireDistance + 1)) continue;
      const id = w.nextId('zombie');
      this.zombies.set(id, { id, pos: { x: at.x, y: at.y, h: w.grid.standH(at.x, at.y) }, health: ZOMBIE.health, targetId: null, lastHitT: -ZOMBIE.hitEvery, wander: null, route: null });
      made++;
    }
  }

  // ---------- moving ----------

  private move(w: World, nav: NavGrid, z: Zombie, target: AgentBody | null, fires: XY[], dt: number): void {
    const fire = fires.filter((f) => dist2(z.pos, f) < ZOMBIE.fireDistance).sort((a, b) => dist2(z.pos, a) - dist2(z.pos, b))[0];
    if (fire) return this.flee(w, z, fire, dt);                       // a fire lit under it drives it out
    if (target && dist2(z.pos, target.pos) <= ZOMBIE.standOff) return;
    const goal = target ? target.pos : this.wanderGoal(w, z, fires);
    let route = z.route;
    if (!route || w.t >= route.nextT - EPS) {
      const found = goal ? nav.findPath(z.pos, goal) : null;
      route = z.route = { points: found?.points ?? [], modes: found?.modes ?? [], i: 1, nextT: w.t + ZOMBIE.repathEvery };
    }
    this.walk(w, z, route, (target ? ZOMBIE.speed : ZOMBIE.wanderSpeed) * dt, fires);
  }

  /** Straight away from a fire it stands too near to. */
  private flee(w: World, z: Zombie, fire: XY, dt: number): void {
    const dx = z.pos.x - fire.x, dy = z.pos.y - fire.y;
    const d = Math.hypot(dx, dy);
    const [ux, uy] = d > EPS ? [dx / d, dy / d] : [1, 0];
    const [x, y] = [z.pos.x + ux * ZOMBIE.speed * dt, z.pos.y + uy * ZOMBIE.speed * dt];
    z.route = null;
    if (!zombieBarred(w, { x, y }) && !w.isWater(x, y)) z.pos = { x, y, h: w.grid.standH(x, y) };
  }

  /** The spot a loafing zombie is heading for; a new one (from the run's rng) once it has got there or had none. */
  private wanderGoal(w: World, z: Zombie, fires: XY[]): XY | null {
    if (z.wander && dist2(z.pos, z.wander) > 1) return z.wander;
    z.wander = null;
    for (let tries = 0; tries < 6 && !z.wander; tries++) {
      const angle = this.rng.next() * Math.PI * 2;
      const r = WANDER_MIN + this.rng.next() * (WANDER_MAX - WANDER_MIN);
      const at = { x: z.pos.x + Math.cos(angle) * r, y: z.pos.y + Math.sin(angle) * r };
      if (w.inBounds(at.x, at.y) && !w.isWater(at.x, at.y) && w.grid.standH(at.x, at.y) >= 0 && !zombieBarred(w, at) && !nearFire(fires, at, ZOMBIE.fireDistance)) z.wander = at;
    }
    return z.wander ?? null;
  }

  /**
   * Follows the route for `reach` metres. A step into a building or a doorway (`zombieBarred`), within 5 m of a lit fire
   * or into water is refused: it slides along the edge if one axis is free, otherwise it waits for the next path.
   */
  private walk(w: World, z: Zombie, route: ZombieRoute, reach: number, fires: XY[]): void {
    const ok = (x: number, y: number) => !zombieBarred(w, { x, y }) && !nearFire(fires, { x, y }, ZOMBIE.fireDistance);
    let left = reach;
    while (left > EPS && route.i < route.points.length) {
      if (route.modes[route.i - 1] === 'swim') { route.i = route.points.length; z.wander = null; return; }   // they do not swim
      const p = route.points[route.i];
      const dx = p.x - z.pos.x, dy = p.y - z.pos.y;
      const d = Math.hypot(dx, dy);
      const step = Math.min(left, d);
      const [mx, my] = d > EPS ? [(dx / d) * step, (dy / d) * step] : [0, 0];
      const [x, y] = [z.pos.x + mx, z.pos.y + my];
      if (!ok(x, y)) {
        const slide = ok(z.pos.x + mx, z.pos.y) && Math.abs(mx) > EPS ? [z.pos.x + mx, z.pos.y]
          : ok(z.pos.x, z.pos.y + my) && Math.abs(my) > EPS ? [z.pos.x, z.pos.y + my] : null;
        if (slide) z.pos = { x: slide[0], y: slide[1], h: z.pos.h };
        else z.wander = null;
        return;
      }
      const f = d > EPS ? step / d : 1;
      z.pos = { x, y, h: z.pos.h + (p.h - z.pos.h) * f };
      left -= step;
      if (step >= d - EPS) route.i++;
    }
  }

  // ---------- saving ----------

  serialize(): ZombieState {
    return JSON.parse(JSON.stringify({ night: this.night, zombies: this.list() })) as ZombieState;
  }

  restore(s: unknown): void {
    const state = s as Partial<ZombieState> | null | undefined;
    const saved = JSON.parse(JSON.stringify(state?.zombies ?? [])) as Zombie[];
    this.night = typeof state?.night === 'number' ? state.night : 0;
    this.zombies = new Map(saved.map((z) => [z.id, z]));
  }
}

const nearest = (from: XY, agents: AgentBody[], range: number): AgentBody | null => {
  let best: AgentBody | null = null;
  let bestD = range + EPS;
  for (const a of agents) {
    const d = dist2(from, a.pos);
    if (d < bestD) [best, bestD] = [a, d];
  }
  return best;
};

const nearFire = (fires: XY[], p: XY, within: number): boolean => fires.some((f) => dist2(p, f) < within);

/** Dry sand above the sea. */
function isBeach(w: World, p: XY): boolean {
  if (!w.inBounds(p.x, p.y) || w.isWater(p.x, p.y) || w.grid.standH(p.x, p.y) < 0) return false;
  const [i, j] = w.grid.cellOf(p.x, p.y, 0);
  const k = w.grid.topSolid(i, j);
  return k >= 0 && w.grid.get(i, j, k) === B.Sand;
}
