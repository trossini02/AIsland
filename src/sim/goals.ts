import type { AgentBody, Place, WorldObject } from '../shared/entities';
import type { RunEvent, RunEventBody } from '../shared/events';
import { dist2, type XY } from '../shared/geometry';
import { goalDef, goalReachedLine, type RunGoal } from '../shared/goals';
import { ATTEND_MARGIN } from './plans';
import { CAUGHT_A_FISH } from './tools/survival';
import { CELL } from './voxels';
import type { World } from './world';

/**
 * How far beyond a place's own radius an agent still counts as at it, for "Everyone together at a place" (Task 8.0i): the
 * calendar's own margin for who came to an event (Ruling JD), so an arrival there (go_to stops within reach of a small
 * place, or anywhere in a big one) always counts, and agents pushed apart as they crowd in do too.
 */
export const TOGETHER_MARGIN = ATTEND_MARGIN;

/** An agent at `pos` is at the place, as the together goal reads it. */
export const insidePlace = (pos: XY, p: Pick<Place, 'center' | 'radius'>): boolean => dist2(pos, p.center) <= p.radius + TOGETHER_MARGIN + 1e-6;

/** What a snapshot keeps of the tracker (Ruling IO): this life's number, its start, whether it is reached, and its counts. */
export interface GoalTrackerState {
  life: number; t0: number; reached: boolean;
  fish: number; crafts: number; tower: number; trees: number;
  /** An agent died in this life (everyone survives), or someone did an illegal act (a life without crime). */
  failed: boolean;
  /** The cells built in this life, in the order built (Ruling JU: a kept island's older cells never count). Tower only. */
  built: number[];
  /** The calendar events made in this life (Ruling JU: only those can be its gathering). Gathering only. */
  events: string[];
}

type Emit = (e: RunEventBody) => void;

const living = (w: World): AgentBody[] => [...w.agents.values()].filter((a) => a.alive);

/**
 * The run's shared goal, life by life (spec §16.1, Task 8.0i). Counts start at 0 with each life and come only from that
 * life's events and the island as it is: fish caught, crafts made, the tallest unbroken run of cells built in this life
 * (Ruling JU: on a kept island, older cells below or between don't count), saplings of this life grown into trees, the
 * living agents' coins, a calendar event made in this life that every living agent attended (Ruling JU), and every living
 * agent at the place at once. "Everyone survives" and "A life without crime" are decided as the life ends (`endLife`). A life reaches its goal
 * once: one `goal` event, the moment its condition first holds. "Your own goal" is the owner's to tick, so nothing here
 * decides it. Saved in the snapshot, so a resumed life keeps its counts and never says it twice (Ruling IO).
 */
export class GoalTracker {
  private s: GoalTrackerState;

  constructor(readonly goal: RunGoal, life = 1, t0 = 0) {
    this.s = fresh(life, t0);
  }

  get reached(): boolean { return this.s.reached; }
  /** "Everyone survives" or "A life without crime" can no longer be reached in this life: someone died, or broke the law. */
  get missed(): boolean { return goalDef(this.goal.id).atEnd && this.s.failed && !this.s.reached; }
  get life(): number { return this.s.life; }

  /** The feed's line for this life's goal reached at `t`: "Goal reached: … (12 min into this life)." */
  reachedLine(t: number): string { return goalReachedLine(this.goal, t - this.s.t0); }

  /** Every event the run logs: fish that bit, crafts that worked, gatherings, deaths and illegal acts. */
  note(e: RunEvent, w: World, emit: Emit): void {
    const id = this.goal.id;
    if (e.type === 'action' && e.ok) {
      if (id === 'fish' && e.tool === 'fish' && e.message.startsWith(CAUGHT_A_FISH)) this.count('fish', 1, emit);
      if (id === 'crafts' && e.tool === 'craft') this.count('crafts', 1, emit);
    } else if (e.type === 'calendar' && id === 'gathering') {
      // Ruling JU: only an event made in this life, so its attendance was all taken in this life too.
      if (e.action === 'create') this.s.events.push(e.eventId);
      if (e.action !== 'attended' || !this.s.events.includes(e.eventId)) return;
      const alive = living(w);
      if (alive.length > 0 && alive.every((a) => e.invitees.includes(a.id))) this.reach(emit);
    } else if ((e.type === 'death' && id === 'survive') || (e.type === 'crime' && e.illegal !== false && id === 'no_crime')) {
      this.s.failed = true;
    }
  }

  /**
   * A block was built at `cell` (the build tool): the run of cells built in this life, one on another through it and still
   * standing, is measured (Ruling JU). A cell an earlier life built, or one gone since, ends the run.
   */
  noteBuilt(cell: number, w: World, emit: Emit): void {
    if (this.goal.id !== 'tower') return;
    if (!this.s.built.includes(cell)) this.s.built.push(cell);
    const mine = new Set(this.s.built);
    const slab = w.grid.dims.nx * w.grid.dims.ny;
    const counts = (c: number): boolean => mine.has(c) && w.cellOwner.has(c);
    let n = 1;
    for (let c = cell - slab; c >= 0 && counts(c); c -= slab) n++;
    for (let c = cell + slab; c < w.grid.data.length && counts(c); c += slab) n++;
    this.s.tower = Math.max(this.s.tower, n * CELL);
    if (this.s.tower >= (this.goal.n ?? Infinity) - 1e-9) this.reach(emit);
  }

  /**
   * The log says this life has already reached its goal (Ruling IO, review M3): a snapshot saved just before its `goal`
   * event, at the same moment, is resumed without saying it again.
   */
  markReached(): void { this.s.reached = true; }

  /** A sapling grew into a tree: it counts when it was planted in this life. */
  noteGrown(sapling: WorldObject, emit: Emit): void {
    if (this.goal.id !== 'trees') return;
    const at = typeof sapling.state.plantedAt === 'number' ? sapling.state.plantedAt : -Infinity;
    if (at >= this.s.t0 - 1e-6) this.count('trees', 1, emit);
  }

  /** Every tick: the coins the living hold between them, and whether every living agent is at the place. */
  step(w: World, emit: Emit): void {
    if (this.s.reached) return;
    const alive = living(w);
    if (this.goal.id === 'coins') {
      if (alive.length > 0 && alive.reduce((sum, a) => sum + a.coins, 0) >= (this.goal.n ?? Infinity)) this.reach(emit);
    } else if (this.goal.id === 'together') {
      const place = w.places.find((p) => p.name === this.goal.place);
      if (place && alive.length > 0 && alive.every((a) => insidePlace(a.pos, place))) this.reach(emit);
    }
  }

  /** The life ends (a reset, or the run's end): "Everyone survives" and "A life without crime" are decided now. */
  endLife(emit: Emit): void {
    if (goalDef(this.goal.id).atEnd && !this.s.failed) this.reach(emit);
  }

  /** A new life is a new try: its counts start at 0. */
  newLife(life: number, t0: number): void {
    this.s = fresh(life, t0);
  }

  serialize(): GoalTrackerState { return { ...this.s, built: [...this.s.built], events: [...this.s.events] }; }

  /** A snapshot's tracker; one from before goals has none, and this one stays as it is. */
  restore(saved: unknown): void {
    if (!saved || typeof saved !== 'object') return;
    const v = saved as Partial<GoalTrackerState>;
    const num = (x: unknown, d: number): number => (typeof x === 'number' && Number.isFinite(x) ? x : d);
    const list = <T>(x: unknown, ok: (y: unknown) => y is T): T[] => (Array.isArray(x) ? x.filter(ok) : []);
    this.s = {
      life: num(v.life, this.s.life), t0: num(v.t0, this.s.t0), reached: v.reached === true, failed: v.failed === true,
      fish: num(v.fish, 0), crafts: num(v.crafts, 0), tower: num(v.tower, 0), trees: num(v.trees, 0),
      built: list(v.built, (y): y is number => Number.isInteger(y)), events: list(v.events, (y): y is string => typeof y === 'string'),
    };
  }

  private count(key: 'fish' | 'crafts' | 'trees', by: number, emit: Emit): void {
    this.s[key] += by;
    if (this.s[key] >= (this.goal.n ?? Infinity)) this.reach(emit);
  }

  private reach(emit: Emit): void {
    if (this.s.reached) return;
    this.s.reached = true;
    emit({ type: 'goal', life: this.s.life, action: 'reached', reached: true });
  }
}

const fresh = (life: number, t0: number): GoalTrackerState =>
  ({ life, t0, reached: false, fish: 0, crafts: 0, tower: 0, trees: 0, failed: false, built: [], events: [] });
