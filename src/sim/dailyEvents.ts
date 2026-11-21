import { B } from '../shared/blocks';
import type { DailyEventKind, WorldConfig } from '../shared/config';
import type { Item, ItemKind } from '../shared/entities';
import type { RunEventBody } from '../shared/events';
import { dist2, type XY } from '../shared/geometry';
import { waterTop } from './movement';
import type { Rng } from './rng';
import { indoors } from './shelter';
import type { World } from './world';

/** One event of the island day. `data` carries what it does (see `EventMods`) and anything it needs to go on after a save. */
export interface ActiveEvent { kind: DailyEventKind; startT: number; endT: number; data: Record<string, unknown> }

/** What today's events do to the island, combined: the smallest sight wins, multipliers multiply. */
export interface EventMods { sightRange: number | null; thirstMult: number; fishMult: number; firesOut: boolean }

interface State { scheduledDay: number; pending: ActiveEvent[]; active: ActiveEvent[] }

/** Every number that shapes an event. Hours are island hours; they scale with the day length. */
export const EVENTS = {
  stormHours: 2, fogHours: 3, fishRunHours: 3,
  /** The heatwave covers the daylight: from 08:00 (or the run's start on day 1) to 20:00. */
  heatFrom: 8, heatUntil: 20,
  starsFrom: 21, starsHours: 7,
  /** Other events start at a random hour from this to that (inclusive on day 2 on; on day 1 it is after now). */
  startFrom: 8, startUntil: 20,
  stormSight: 10, fogSight: 6, heatThirst: 2, fishRunFish: 2,
  /** A storm pushes light things every 10 island minutes, this far. */
  pushEveryMin: 10, pushMin: 0.5, pushMax: 3,
  /** The fish run helps within this far of the pier. */
  pierReach: 15,
  crateItems: 3,
  /** A crate lands at once; it stays among the events that are on this long, so the live screen can show its badge. */
  crateBadgeHours: 3,
} as const;

const LIGHT: ItemKind[] = ['ball', 'shell', 'stick'];
const CRATE_ITEMS: ItemKind[] = ['berries', 'fish', 'ball', 'fishing_rod', 'seed', 'running_shoes', 'mystery_box', 'stick'];

export const SHOOTING_STARS = 'Shooting stars cross the night sky.';
const START_LINE: Partial<Record<DailyEventKind, string>> = {
  storm: 'A storm breaks over the island. Rain and wind sweep in, outdoor fires go out and you can only see 10 m.',
  heatwave: 'A heatwave settles over the island. It is hot, and you will get thirsty faster.',
  fog: 'A thick fog rolls in. You can only see 6 m.',
  fish_run: 'A run of fish is passing the pier. Fishing near it is easier.',
  shooting_stars: SHOOTING_STARS,
};
const END_LINE: Partial<Record<DailyEventKind, string>> = {
  storm: 'The storm has passed.',
  heatwave: 'The heat eases.',
  fog: 'The fog lifts.',
  fish_run: 'The fish have moved on.',
};

const pierOf = (w: World) => [...w.objects.values()].find((o) => o.kind === 'pier');
const beachesOf = (w: World) => w.places.filter((p) => / ?beach$/.test(p.name));

/** The kinds that can happen on this island now. */
function possible(w: World, cfg: WorldConfig): DailyEventKind[] {
  const on = (Object.keys(cfg.events.daily) as DailyEventKind[]).filter((k) => cfg.events.daily[k]);
  return on.filter((k) => (k === 'crate' ? beachesOf(w).length > 0 : k === 'fish_run' ? !!pierOf(w) : true));
}

const num = (v: unknown): number | null => (typeof v === 'number' ? v : null);

const sandAt = (w: World, p: XY): boolean => {
  const [i, j] = w.grid.cellOf(p.x, p.y, 0);
  const k = w.grid.topSolid(i, j);
  return k >= 0 && w.grid.get(i, j, k) === B.Sand && !w.isWater(p.x, p.y) && w.inBounds(p.x, p.y);
};

/**
 * One random event per island day (spec §5.1 call 4). It is picked from the enabled kinds that fit this island and
 * scheduled for the day; day 1 is scheduled at the run start. It owns no clock: `step` runs after the island clock moved.
 */
export class DailyEvents {
  private scheduledDay = 0;
  private pending: ActiveEvent[] = [];
  private current: ActiveEvent[] = [];

  constructor(private readonly rng: Rng) {}

  /** Events that are on now, oldest first. */
  active(): ActiveEvent[] { return this.current; }

  mods(): EventMods {
    let sight: number | null = null, thirst = 1, fish = 1, firesOut = false;
    for (const e of this.current) {
      const s = num(e.data.sightRange);
      if (s !== null) sight = sight === null ? s : Math.min(sight, s);
      thirst *= num(e.data.thirstMult) ?? 1;
      fish *= num(e.data.fishMult) ?? 1;
      if (e.data.firesOut === true) firesOut = true;
    }
    return { sightRange: sight, thirstMult: thirst, fishMult: fish, firesOut };
  }

  /** A fresh island has none of the old one's weather; the schedule goes on. */
  clear(): void { this.current = []; }

  serialize(): State {
    return JSON.parse(JSON.stringify({ scheduledDay: this.scheduledDay, pending: this.pending, active: this.current })) as State;
  }

  restore(s: unknown): void {
    const st = JSON.parse(JSON.stringify(s)) as State;
    this.scheduledDay = st.scheduledDay;
    this.pending = st.pending;
    this.current = st.active;
  }

  /** Runs the day's schedule and the active events. Returns the EVENTS lines every agent is told. */
  step(w: World, cfg: WorldConfig, _dt: number, emit: (e: RunEventBody) => void): string[] {
    const lines: string[] = [];
    const day = w.clock.dayNumber();
    if (day > this.scheduledDay) {
      this.scheduledDay = day;
      this.schedule(w, cfg, day);
    }
    for (const e of this.pending.filter((p) => p.startT <= w.t + 1e-9)) {
      this.pending.splice(this.pending.indexOf(e), 1);
      lines.push(...this.begin(w, e, emit));
    }
    for (const e of [...this.current]) {
      if (e.endT <= w.t + 1e-9) {
        this.current.splice(this.current.indexOf(e), 1);
        const end = END_LINE[e.kind];
        if (end) lines.push(end);
      }
    }
    if (this.mods().firesOut) this.putFiresOut(w);
    for (const e of this.current) if (e.kind === 'storm') this.pushThings(w, e);
    return lines;
  }

  /** Starts a kind now, whatever the schedule says (for tests; `data` adds or overrides what the event does). */
  force(w: World, kind: DailyEventKind, emit: (e: RunEventBody) => void, data: Record<string, unknown> = {}): string[] {
    const e = this.make(w, kind, w.t);
    Object.assign(e.data, data);
    return this.begin(w, e, emit);
  }

  private schedule(w: World, cfg: WorldConfig, day: number): void {
    const kinds = possible(w, cfg);
    if (!kinds.length) return;
    const kind = this.rng.pick(kinds);
    const now = w.clock.hourOfDay();
    let from: number;
    if (kind === 'shooting_stars') from = EVENTS.starsFrom;
    else if (kind === 'heatwave') from = day === 1 ? now : EVENTS.heatFrom;
    else if (day === 1) from = now + this.rng.next() * Math.max(0, EVENTS.startUntil - now);   // after now, by 20:00
    else from = this.rng.int(EVENTS.startFrom, EVENTS.startUntil);
    this.pending.push(this.make(w, kind, Math.max(w.clock.tAt(day, from, 0), w.t)));
  }

  private make(w: World, kind: DailyEventKind, startT: number): ActiveEvent {
    const hour = w.clock.dayLengthSec / 24;
    const data: Record<string, unknown> = {};
    let hours = 0;
    if (kind === 'storm') {
      hours = EVENTS.stormHours;
      Object.assign(data, { sightRange: EVENTS.stormSight, firesOut: true, wind: this.rng.next() * Math.PI * 2, nextPushT: startT + (EVENTS.pushEveryMin / 60) * hour });
    } else if (kind === 'fog') {
      hours = EVENTS.fogHours;
      data.sightRange = EVENTS.fogSight;
    } else if (kind === 'fish_run') {
      hours = EVENTS.fishRunHours;
      data.fishMult = EVENTS.fishRunFish;
    } else if (kind === 'heatwave') {
      hours = Math.max(0, EVENTS.heatUntil - w.clock.hourOfDay(startT));
      data.thirstMult = EVENTS.heatThirst;
    } else if (kind === 'shooting_stars') {
      hours = EVENTS.starsHours;
    } else if (kind === 'crate') {
      hours = EVENTS.crateBadgeHours;                                  // no effect: only the live badge
    }
    return { kind, startT, endT: startT + hours * hour, data };
  }

  /** The event starts: it takes effect, tells everyone and emits `world_event`. A crate lands at once and changes nothing after. */
  private begin(w: World, e: ActiveEvent, emit: (ev: RunEventBody) => void): string[] {
    let line = START_LINE[e.kind] ?? '';
    if (e.kind === 'crate') line = this.dropCrate(w);
    this.current.push(e);
    if (e.kind === 'storm') this.putFiresOut(w);
    if (!line) return [];
    emit({ type: 'world_event', kind: e.kind, text: line });
    return [line];
  }

  /** Outdoor campfires go out (a fire indoors, in a building or a room behind a door, stays as it is: Task 3.5). */
  private putFiresOut(w: World): void {
    for (const o of w.objects.values()) {
      if (o.kind !== 'campfire' || indoors(w, o.pos) || o.state.lit !== true) continue;
      o.state.lit = false;
      w.updateObject(o);
    }
  }

  /** Every 10 island minutes the wind pushes the light things lying outdoors 0.5–3 m downwind. */
  private pushThings(w: World, e: ActiveEvent): void {
    const every = (EVENTS.pushEveryMin / 60) * (w.clock.dayLengthSec / 24);
    let next = num(e.data.nextPushT) ?? w.t + every;
    const wind = num(e.data.wind) ?? 0;
    while (next <= w.t + 1e-9) {
      next += every;
      for (const it of [...w.items.values()]) {
        if (!LIGHT.includes(it.kind) || it.heldBy !== null || it.vel !== null || indoors(w, it.pos)) continue;
        const d = EVENTS.pushMin + this.rng.next() * (EVENTS.pushMax - EVENTS.pushMin);
        this.blow(w, it, { x: it.pos.x + Math.cos(wind) * d, y: it.pos.y + Math.sin(wind) * d });
      }
    }
    e.data.nextPushT = next;
  }

  /** Moves an item to `to` if that is open ground or sea: not outside the boundary, indoors or into a wall. */
  private blow(w: World, it: Item, to: XY): void {
    if (!w.inBounds(to.x, to.y) || indoors(w, to)) return;
    const ground = w.grid.standH(to.x, to.y);
    if (ground > it.pos.h + 0.3) return;                                     // a wall, a trunk, a rock
    const sea = w.isWater(to.x, to.y);
    const h = sea
      ? (it.kind === 'shell' ? ground : waterTop(w, to.x, to.y, ground) ?? ground)   // a shell sinks, the rest float
      : w.restingHeight(to.x, to.y);
    it.pos = { x: to.x, y: to.y, h };
  }

  /** A crate and 3 items wash up on a random beach. Returns the message. */
  private dropCrate(w: World): string {
    const beaches = beachesOf(w);
    const beach = this.rng.pick(beaches);
    const spot = (around: XY, radius: number, tries: number): XY | null => {
      for (let n = 0; n < tries; n++) {
        const a = this.rng.next() * Math.PI * 2, r = radius * Math.sqrt(this.rng.next());
        const p = { x: around.x + Math.cos(a) * r, y: around.y + Math.sin(a) * r };
        if (sandAt(w, p)) return p;
      }
      return null;
    };
    const at = spot(beach.center, beach.radius, 60) ?? beach.center;
    w.addObject('crate', 'crate', { x: at.x, y: at.y, h: w.grid.standH(at.x, at.y) }, 0.5);
    for (let n = 0; n < EVENTS.crateItems; n++) {
      const p = spot(at, 1.5, 20) ?? at;
      w.addItem(this.rng.pick(CRATE_ITEMS), { x: p.x, y: p.y, h: w.restingHeight(p.x, p.y) });
    }
    return `Something washed ashore on the ${beach.name}.`;
  }

  /** True when `p` is within reach of the pier, where a fish run helps. */
  static nearPier(w: World, p: XY): boolean {
    const pier = pierOf(w);
    return !!pier && dist2(p, pier.pos) <= EVENTS.pierReach + pier.radius;
  }
}
