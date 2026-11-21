import { B, BLOCKS } from '../../shared/blocks';
import type { AgentId } from '../../shared/config';
import type { AgentBody, ObjectKind, WorldObject } from '../../shared/entities';
import type { RunEventBody } from '../../shared/events';
import { dist2, type Pos, type XY } from '../../shared/geometry';
import type { Rng } from '../rng';
import { crossed } from '../clock';
import { wake } from '../tools/survival';
import { centreOf as centre, spill, xyz } from '../tools/vandal';
import { hurt } from '../vitals';
import { CELL } from '../voxels';
import type { Settled, World } from '../world';
import { TREE_KINDS } from '../worldgen/structures';
import { ownerOfCell, type CrimeBook, type CrimeRecord } from './crimes';
import { homeArea, inRect } from './homes';

/**
 * Every number that shapes a fire, in sim seconds (Ruling AX). Review Focus 1 (fire runs away): only flammable cells
 * catch, each burns away after `burnSeconds`, at most `maxBurning` burn at once (then nothing more catches), rain puts
 * every fire out, and a fire spreads only during its first `spreadsFor` seconds, so every fire is over within
 * spreadsFor + burnSeconds of being set, whatever it finds to burn.
 */
export const FIRE = {
  spreadEvery: 10, spreadChance: 0.25, burnSeconds: 60, maxBurning: 2000, damage: 10, damageEvery: 2,
  spreadsFor: 1200,
} as const;

/** What burns: wood, leaves, needles, roofs, cloth, and the flowers (the island's dry grass, Ruling AW). Grass itself does not. */
export const FLAMMABLE: number[] = [
  B.Planks, B.Log, B.Leaves, B.PalmLeaves, B.Bush, B.Roof, B.Cloth, B.FlowerRed, B.FlowerYellow, B.FlowerWhite,
];
const BURNS = new Uint8Array(256);
for (const b of FLAMMABLE) BURNS[b] = 1;

/** Things without blocks of their own that burn in the cell they stand in: a wooden sign, a washed-up crate. */
const FUEL_OBJECTS = new Set<ObjectKind>(['sign', 'crate']);
/**
 * What is gone once its cells burn away: furniture (by its own cells), and trees, bushes, logs, mushrooms, signs and
 * crates (by the cell at their foot). Buildings and other structures lose blocks, as with smash, and stay.
 */
const BURNS_AWAY = new Set<ObjectKind>(['bed', 'table', 'chest', 'nameplate', 'sign', 'crate', 'tree', 'palm', 'bush', 'mushroom_patch', 'fallen_log']);

/** The death cause of an agent the fire killed, and what agents in a fire are told (once per decision). */
export const BURNED = 'burned in a fire';
export const TOO_HOT = "It's too hot here.";
/** What an agent the fire hurt is told at its next decision: every burn since the last one, summed. */
export const burnedLine = (damage: number): string => `You were burned (-${damage} health).`;
const WOKEN = 'The heat of a fire woke you up.';

/** How near a burning cell's centre a body is "in or next to" it, across; and how tall a body is, for the same test. */
const NEXT_TO = 0.5;
const BODY_H = 2;
const EPS = 1e-6;


/** The cell an object stands in: just above the ground at its position. Null off the grid. */
export function footCell(w: World, o: WorldObject): number | null {
  const [i, j, k] = w.grid.cellOf(o.pos.x, o.pos.y, o.pos.h + CELL / 2);
  const { nx, ny, nh } = w.grid.dims;
  return i < 0 || i >= nx || j < 0 || j >= ny || k < 0 || k >= nh ? null : w.grid.index(i, j, k);
}

/** The cells the signs and crates stand in. */
export function fuelObjectCells(w: World): Set<number> {
  const out = new Set<number>();
  for (const o of w.objects.values()) {
    const c = FUEL_OBJECTS.has(o.kind) ? footCell(w, o) : null;
    if (c !== null) out.add(c);
  }
  return out;
}

/** True for a cell that can burn: a flammable block, or a sign or crate standing in it. Never the running track. */
export function isFuel(w: World, cell: number, objectCells: Set<number> = fuelObjectCells(w)): boolean {
  if (w.isTrackCell(cell)) return false;
  return BURNS[w.grid.data[cell]] === 1 || objectCells.has(cell);
}

/** Whose a burning cell is, for the law: a sign's author for the cell it stands in, else the law's rule (ownerOfCell). */
export function fireOwner(w: World, cell: number, objectCells?: Set<number>): AgentId | 'public' | 'nature' {
  if (!objectCells || objectCells.has(cell)) for (const o of w.objects.values()) {
    if (o.kind !== 'sign' || footCell(w, o) !== cell) continue;
    return typeof o.state.author === 'string' ? (o.state.author as AgentId) : 'public';
  }
  return ownerOfCell(w, cell);
}

/** The six cells sharing a face with this one, in a fixed order. */
function neighbours(w: World, cell: number): number[] {
  const { nx, ny, nh } = w.grid.dims;
  const slab = nx * ny;
  const [i, j, k] = w.grid.fromIndex(cell);
  const out: number[] = [];
  if (i > 0) out.push(cell - 1);
  if (i < nx - 1) out.push(cell + 1);
  if (j > 0) out.push(cell - nx);
  if (j < ny - 1) out.push(cell + nx);
  if (k > 0) out.push(cell - slab);
  if (k < nh - 1) out.push(cell + slab);
  return out;
}

/** Objects standing on (or made of) cells that just burned away are gone; a chest's things fall out, each keeping its owner. */
function burnAway(w: World, burned: number[]): void {
  const gone = new Set(burned);
  for (const o of [...w.objects.values()]) {
    if (!BURNS_AWAY.has(o.kind)) continue;
    // Trees and palms know their cells (Task 6.1) but still go by their foot: one burned leaf leaves the tree standing.
    const cells = Array.isArray(o.state.cells) && !TREE_KINDS.has(o.kind) ? (o.state.cells as number[]) : [footCell(w, o)];
    if (!cells.some((c) => c !== null && gone.has(c))) continue;
    w.removeObject(o.id);
    if (o.kind === 'chest') spill(w, o);
  }
}

/**
 * What a burning cell is part of, for an arson's words and target: the sign standing in it, the furniture made of it, the
 * home it belongs to, or else the block itself ("planks block at x,y,h"). `what(whose)` names it for one reader.
 */
function burningThing(
  w: World, cell: number, owner: AgentId | 'public' | 'nature', objectCells: Set<number>,
): { target: string; what: (whose: string | null) => string } {
  const named = (o: WorldObject) => ({ target: o.id, what: (whose: string | null) => `${whose ?? 'the'} ${o.name} (${o.id})` });
  const p = centre(w, cell);
  for (const o of w.objects.values()) {
    if (o.kind === 'sign' && objectCells.has(cell) && footCell(w, o) === cell) return named(o);
    if (BURNS_AWAY.has(o.kind) && Array.isArray(o.state.cells) && (o.state.cells as number[]).includes(cell)) return named(o);
  }
  if (w.structures.has(cell)) {
    for (const o of w.objects.values()) if (o.kind === 'home' && inRect(p, homeArea(o))) return named(o);
  }
  const block = `${BLOCKS[w.grid.data[cell]].name.toLowerCase()} block at ${xyz(p)}`;
  return { target: block, what: (whose) => (whose ? `${whose} ${block}` : owner === 'public' ? `a public ${block}` : `a ${block}`) };
}

/** One cell on fire: when it caught, and the fire it belongs to. */
interface Burning { startT: number; fire: string }

/**
 * One fire: what a single ignition started, with every cell it spread to. `crimes` are the arson it was: at its setting
 * and each time it first spread to another victim's things (Ruling DQ); `victims` are those already recorded ('' for
 * public property and nature), so each victim is one crime per fire. The crimes' targets note the blocks burned at the end.
 * (null when it was not one), so its target can note the blocks burned once the fire is out.
 */
interface FireRecord {
  id: string; by: AgentId | null; startT: number; crimes: { id: string; target: string }[]; victims: string[]; burning: number; burned: number;
}

/** What a snapshot keeps (Snapshot.extra.fire): the burning cells oldest first, and the fires they belong to. */
interface FireState { count: number; burning: [cell: number, startT: number, fire: string][]; fires: FireRecord[] }

/** The burning cells in a saved fire state, oldest first; none for anything else (a snapshot from before fire). */
export function burningCellsIn(s: unknown): number[] {
  const st = s as Partial<FireState> | null | undefined;
  return Array.isArray(st?.burning) ? st.burning.filter((b) => Array.isArray(b) && typeof b[0] === 'number').map((b) => b[0]) : [];
}

/**
 * The island's fires (spec §11.3, Task 4.5). Fire starts only from `ignite` (set_fire), catches only flammable cells,
 * spreads every 10 s to each flammable face neighbour with chance 0.25 (from the run's rng, so a seeded run burns the
 * same way), and burns each cell to Air after 60 s, taking what stands on it. The world hears every cell that starts
 * or stops burning (`World.fireChanged`), so the live view and replays show the flames. Stepped by the run after the
 * clock moved; saved in `Snapshot.extra.fire`.
 */
export class Fire {
  /** Oldest first: cells only ever catch "now", so the ones to burn out next are at the front. */
  private burning = new Map<number, Burning>();
  private fires = new Map<string, FireRecord>();
  private count = 0;
  /** Cells put out by extinguishAll, which has no world to tell: the next step tells it. */
  private outPending: number[] = [];

  /** `crimes`: where an arson's target notes the blocks burned once its fire is out. */
  constructor(private readonly crimes?: CrimeBook) {}

  burningCount(): number { return this.burning.size; }

  burningCells(): number[] { return [...this.burning.keys()]; }

  isBurning(cell: number): boolean { return this.burning.has(cell); }

  /** True when the cell can catch now: it burns, is not burning yet, and fewer than FIRE.maxBurning cells burn. */
  canIgnite(w: World, cell: number): boolean {
    return !this.burning.has(cell) && this.burning.size < FIRE.maxBurning && isFuel(w, cell);
  }

  /**
   * Sets one cell burning as a new fire, started by `by` (null: nobody). False when it can't catch (not flammable,
   * already burning, or at the cap). `crime`: the arson this is (set_fire records it), linked so its target is amended
   * when the fire is out and its victim is not recorded again when the fire spreads to more of their things.
   */
  ignite(w: World, cell: number, by: AgentId | null, crime: Pick<CrimeRecord, 'id' | 'target' | 'victim'> | null = null): boolean {
    if (!this.canIgnite(w, cell)) return false;
    const f: FireRecord = {
      id: `fire#${++this.count}`, by, startT: w.t, crimes: crime ? [{ id: crime.id, target: crime.target }] : [],
      victims: crime ? [crime.victim ?? ''] : [], burning: 0, burned: 0,
    };
    this.fires.set(f.id, f);
    this.light(w, cell, f);
    return true;
  }

  /** The burning cells whose centres lie within `radius` metres of `at`, across (any height). */
  burningNear(w: World, at: XY, radius: number): number[] {
    return this.burningCells().filter((c) => dist2(centre(w, c), at) <= radius + EPS);
  }

  /** Puts out every burning cell within `radius` metres of `at` (any height); they stay as they are. Returns how many. */
  extinguishNear(w: World, at: XY, radius: number): number {
    const cells = this.burningNear(w, at, radius);
    for (const c of cells) {
      this.unlight(c);
      w.fireChanged(c, false);
    }
    return cells.length;
  }

  /** Rain: every fire goes out at once (the live view hears it on the next step). */
  extinguishAll(): void {
    for (const c of [...this.burning.keys()]) {
      this.unlight(c);
      this.outPending.push(c);
    }
  }

  /**
   * One tick, after the clock moved by dt: cells 60 s alight burn to Air (and what stands on them is gone, while whoever
   * and whatever stood on them comes down: World.settleAround, once per column), the fire spreads when the clock crosses
   * a multiple of FIRE.spreadEvery, and each fire with nothing left burning ends (`fire` ended event; an arson's target
   * notes the blocks burned). `fell`: the agents that came down, for the run to tell those a fall hurt.
   */
  step(w: World, dt: number, rng: Rng, emit: (e: RunEventBody) => void): { burnedCells: number[]; fell: Settled[] } {
    for (const c of this.outPending) w.fireChanged(c, false);
    this.outPending = [];
    const burned = this.burnOut(w);
    const fell: Settled[] = [];
    if (burned.length) {
      burnAway(w, burned);
      const slab = w.grid.dims.nx * w.grid.dims.ny;
      for (const col of new Set(burned.map((c) => c % slab))) {
        const p = centre(w, col);
        fell.push(...w.settleAround(p.x, p.y));
      }
    }
    if (crossed(w.t - dt, w.t, FIRE.spreadEvery)) this.spread(w, rng, emit);
    this.endFires(emit);
    return { burnedCells: burned, fell };
  }

  /** The burning cell nearest `from` within `range` metres (across), and whether its fire still spreads. */
  nearest(w: World, from: XY, range: number): { at: XY; spreading: boolean } | null {
    let best: { at: XY; fire: string } | null = null;
    let bestD = range + EPS;
    for (const [cell, b] of this.burning) {
      const c = centre(w, cell);
      const d = dist2(from, c);
      if (d < bestD) [best, bestD] = [{ at: { x: c.x, y: c.y }, fire: b.fire }, d];
    }
    if (!best) return null;
    const f = this.fires.get(best.fire);
    return { at: best.at, spreading: !!f && w.t - f.startT <= FIRE.spreadsFor + EPS };
  }

  /** Where the fire is, one point per burning column: zombies keep away from these as from lit fires. */
  heatPoints(w: World): XY[] {
    const cols = new Map<number, XY>();
    const { nx, ny } = w.grid.dims;
    for (const cell of this.burning.keys()) {
      const col = cell % (nx * ny);
      if (!cols.has(col)) { const c = centre(w, cell); cols.set(col, { x: c.x, y: c.y }); }
    }
    return [...cols.values()];
  }

  /** True when a burning cell is in or next to a body standing at `pos`: from the block under its feet to above its head. */
  touches(w: World, pos: Pos): boolean {
    if (!this.burning.size) return false;
    const g = w.grid;
    const { nx, ny, nh } = g.dims;
    const [i0, j0, k0] = g.cellOf(pos.x - NEXT_TO, pos.y - NEXT_TO, pos.h - CELL);
    const [i1, j1, k1] = g.cellOf(pos.x + NEXT_TO, pos.y + NEXT_TO, pos.h + BODY_H);
    for (let k = Math.max(0, k0); k <= Math.min(nh - 1, k1); k++) {
      for (let j = Math.max(0, j0); j <= Math.min(ny - 1, j1); j++) {
        for (let i = Math.max(0, i0); i <= Math.min(nx - 1, i1); i++) {
          const cell = g.index(i, j, k);
          if (this.burning.has(cell) && dist2(centre(w, cell), pos) <= NEXT_TO + EPS) return true;
        }
      }
    }
    return false;
  }

  serialize(): FireState {
    return {
      count: this.count,
      burning: [...this.burning].map(([cell, b]): [number, number, string] => [cell, b.startT, b.fire]),
      fires: [...this.fires.values()].map((f) => ({ ...f })),
    };
  }

  /** Puts back a saved state; anything else (a snapshot from before fire) leaves nothing burning. */
  restore(s: unknown): void {
    const st = (s ?? {}) as Partial<FireState>;
    this.burning = new Map();
    this.fires = new Map();
    this.outPending = [];
    if (!Array.isArray(st.burning) || !Array.isArray(st.fires)) { this.count = 0; return; }
    for (const f of st.fires) this.fires.set(f.id, { ...f });
    for (const [cell, startT, fire] of st.burning) this.burning.set(cell, { startT, fire });
    this.count = typeof st.count === 'number' ? st.count : this.fires.size;
  }

  private light(w: World, cell: number, f: FireRecord): void {
    this.burning.set(cell, { startT: w.t, fire: f.id });
    f.burning++;
    w.fireChanged(cell, true);
  }

  private unlight(cell: number): void {
    const b = this.burning.get(cell);
    if (!b) return;
    this.burning.delete(cell);
    const f = this.fires.get(b.fire);
    if (f) f.burning--;
  }

  /** The cells alight for FIRE.burnSeconds go: a flammable block becomes Air. Returns them. */
  private burnOut(w: World): number[] {
    const out: number[] = [];
    for (const [cell, b] of this.burning) {
      if (w.t - b.startT < FIRE.burnSeconds - EPS) break;               // oldest first: the rest are younger
      this.unlight(cell);
      const f = this.fires.get(b.fire);
      if (f) f.burned++;
      if (BURNS[w.grid.data[cell]] === 1) w.setBlock(...w.grid.fromIndex(cell), B.Air);
      w.fireChanged(cell, false);
      out.push(cell);
    }
    return out;
  }

  /**
   * Each burning cell of a fire still spreading may light each flammable neighbour, until FIRE.maxBurning burn. A fire
   * an agent set that first reaches someone else's things is arson against them (Ruling DQ).
   */
  private spread(w: World, rng: Rng, emit: (e: RunEventBody) => void): void {
    const objectCells = fuelObjectCells(w);
    for (const [cell, b] of [...this.burning]) {
      const f = this.fires.get(b.fire);
      if (!f || w.t - f.startT > FIRE.spreadsFor + EPS) continue;
      for (const n of neighbours(w, cell)) {
        if (this.burning.size >= FIRE.maxBurning) return;
        if (this.burning.has(n) || !isFuel(w, n, objectCells)) continue;
        if (rng.next() >= FIRE.spreadChance) continue;
        this.light(w, n, f);
        if (f.by !== null) this.byProxy(w, f, n, objectCells, emit);
      }
    }
  }

  /**
   * Arson by proxy (Ruling DQ): the fire `f`'s setter is the offender when it first reaches a cell of a victim not yet
   * recorded for it: the cell's owner, or nobody for public property and nature. Never the setter's own things. The
   * owner and anyone in sight of the setter are told, as for any crime; the legal flag is the run's (Ruling DA).
   */
  private byProxy(w: World, f: FireRecord, cell: number, objectCells: Set<number>, emit: (e: RunEventBody) => void): void {
    if (!this.crimes || f.by === null) return;
    const owner = fireOwner(w, cell, objectCells);
    if (owner === f.by) return;
    const victimId = owner === 'public' || owner === 'nature' ? null : owner;
    if (f.victims.includes(victimId ?? '')) return;
    f.victims.push(victimId ?? '');
    const offender = w.agents.get(f.by);
    if (!offender) return;
    const victim = victimId ? w.agents.get(victimId) ?? null : null;
    const thing = burningThing(w, cell, owner, objectCells);
    const theirs = victimId ? `${victim?.name ?? 'someone'}'s` : null;
    const o = offender.name;
    const rec = this.crimes.record(w, 'arson', offender, victim, thing.target, emit, (witness) => (witness.id === victimId
      ? `The fire ${o} set has spread to ${thing.what('your')}.`
      : `You saw the fire ${o} set spread to ${thing.what(theirs)}.`));
    if (rec) f.crimes.push({ id: rec.id, target: rec.target });
  }

  private endFires(emit: (e: RunEventBody) => void): void {
    for (const f of [...this.fires.values()]) {
      if (f.burning > 0) continue;
      this.fires.delete(f.id);
      for (const c of f.crimes) this.crimes?.amendTarget(c.id, `${c.target}, ${f.burned} ${f.burned === 1 ? 'block' : 'blocks'} burned`);
      emit({ type: 'fire', action: 'ended', fire: f.id, by: f.by, burned: f.burned, crimes: f.crimes.map((c) => c.id) });
    }
  }
}

/**
 * The fire's hurt path, every FIRE.damageEvery seconds (the run calls it when the clock crosses a multiple): each living
 * agent in or next to a burning cell wakes up, and with health on loses FIRE.damage (a fire that empties it kills
 * through `kill`, or at the next vitals step, which names the same cause; the one hurt path); with health off it is
 * only too hot (damage 0). Returns the damage each took: the run sums it into one line per decision (`burnedLine`).
 */
export function burnAgents(w: World, fire: Fire, kill?: (a: AgentBody, cause: string) => void): { agent: AgentBody; damage: number }[] {
  if (!fire.burningCount()) return [];
  const out: { agent: AgentBody; damage: number }[] = [];
  for (const a of w.agents.values()) {
    if (!a.alive || !fire.touches(w, a.pos)) continue;
    wake(a, WOKEN);
    if (w.cfg.vitals.health && a.vitals) {
      hurt(a, FIRE.damage, BURNED, kill);
      out.push({ agent: a, damage: FIRE.damage });
    } else {
      out.push({ agent: a, damage: 0 });
    }
  }
  return out;
}
