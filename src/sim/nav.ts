import { BLOCKS } from '../shared/blocks';
import type { Pos, XY } from '../shared/geometry';
import { CELL } from './voxels';
import type { World } from './world';
import type { Rect } from './worldgen/terrain';

/** Side of a nav cell in metres: 2×2 voxel columns. */
export const NAV_CELL = 0.5;
/** The highest step a body climbs, in metres: anything higher is a wall. */
export const CLIMB_LIMIT_M = 2.0;
/** Ruling LL (NavGrid.hasWayOut): a body has a way out if it can walk `awayM` from where it is, searched within `searchM`. */
export const WAY_OUT = { awayM: 4, searchM: 8 } as const;
/**
 * Ruling LM (NavGrid.isTrapped): a body is trapped when every cell a walk from it reaches, searched within `searchM`, fits
 * in a box under `sizeM` both ways (east-west and north-south).
 */
export const TRAP = { searchM: 10, sizeM: 6 } as const;
export type MoveMode = 'walk' | 'swim' | 'climb';
/**
 * points[0] is the exact start; the last point is the exact target if `reached`, else the centre of
 * the reachable cell nearest it. Points in between are cell centres; every h is its cell's height.
 * modes[i] is how the leg from points[i] to points[i + 1] is travelled.
 */
export interface PathResult { points: Pos[]; modes: MoveMode[]; reached: boolean; lengthM: number }

const MODES: MoveMode[] = ['walk', 'swim', 'climb'];
const [WALK, SWIM, CLIMB, NONE] = [0, 1, 2, -1];
const SPEED = [1.4, 0.8, 0.5];                        // m/s for walk, swim, climb: the costs are in seconds
const FASTEST = 1.4;                                  // keeps the time heuristic admissible
const TIE = 1 + 1e-6;                                 // among equal f, expand the cell nearer the goal first
const STEP_COST = [0, 1, 2].map((m) => [NAV_CELL / SPEED[m], (NAV_CELL * Math.SQRT2) / SPEED[m]]);

// Heights are counted in voxel layers.
const WALK_MAX = Math.round(0.5 / CELL);              // a step of up to 0.5 m is walked,
const CLIMB_MAX = Math.round(CLIMB_LIMIT_M / CELL);   // up to CLIMB_LIMIT_M climbed, and more is a wall
// A solid voxel from the feet up to 1.75 m above a cell blocks it. The feet count too: where a roof lies
// straight on a wall top, that wall top is not a ledge to stand on.
const CLEAR_FROM = 0;
const CLEAR_TO = Math.round(1.75 / CELL);
const PER_SIDE = Math.round(NAV_CELL / CELL);         // voxel columns along each side of a nav cell

const WATER = 1;
const BLOCKED = 2;

const SOLID = 1;
const LIQUID = 2;
const OVERHEAD = 4;
const KIND = new Uint8Array(256);
for (const b of BLOCKS) KIND[b.id] = (b.solid ? SOLID : 0) | (b.liquid ? LIQUID : 0) | (b.overhead ? OVERHEAD : 0);

const DIRS: [di: number, dj: number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/**
 * A way out of a split start cell (see NavGrid.findPath) into one neighbour cell: how that move is made, and the voxel
 * column of the start cell it leaves from, when that is not the agent's own (with the move onto it and its level).
 */
interface Exit { mode: number; via: { i: number; j: number; level: number; mode: number } | null }

/** The walk-map cell holding (x, y) on this world's grid, as an index (−1 off the grid): which 0.5 m cell a body is in. */
export function navCellAt(w: World, x: number, y: number): number {
  const d = w.grid.dims;
  const nx = Math.floor(d.nx / PER_SIDE);
  const i = Math.floor((x - d.x0) / NAV_CELL);
  const j = Math.floor((y - d.y0) / NAV_CELL);
  return i >= 0 && i < nx && j >= 0 && j < Math.floor(d.ny / PER_SIDE) ? i + nx * j : -1;
}

/** The middle of the walk-map cell with index `c` (`navCellAt`'s numbering). */
export function navCellCentre(w: World, c: number): XY {
  const d = w.grid.dims;
  const nx = Math.floor(d.nx / PER_SIDE);
  return { x: d.x0 + ((c % nx) + 0.5) * NAV_CELL, y: d.y0 + (Math.floor(c / nx) + 0.5) * NAV_CELL };
}

/** How a move onto a cell at level lb from one at la is made, or NONE. Water is swum into. */
function edgeMode(la: number, lb: number, waterB: boolean): number {
  const d = Math.abs(lb - la);
  if (waterB) return d <= CLIMB_MAX ? SWIM : NONE;
  return d <= WALK_MAX ? WALK : d <= CLIMB_MAX ? CLIMB : NONE;
}

/** Binary min-heap of cell indices keyed by f. Stale entries are skipped by the caller. */
class MinHeap {
  private keys = new Float64Array(1024);
  private vals = new Int32Array(1024);
  size = 0;

  push(v: number, key: number): void {
    if (this.size === this.keys.length) {
      const keys = new Float64Array(this.size * 2);
      const vals = new Int32Array(this.size * 2);
      keys.set(this.keys);
      vals.set(this.vals);
      [this.keys, this.vals] = [keys, vals];
    }
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= key) break;
      this.keys[i] = this.keys[p];
      this.vals[i] = this.vals[p];
      i = p;
    }
    this.keys[i] = key;
    this.vals[i] = v;
  }

  pop(): number {
    const top = this.vals[0];
    const n = --this.size;
    if (n > 0) {
      const key = this.keys[n];
      const v = this.vals[n];
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && this.keys[c + 1] < this.keys[c]) c++;
        if (this.keys[c] >= key) break;
        this.keys[i] = this.keys[c];
        this.vals[i] = this.vals[c];
        i = c;
      }
      this.keys[i] = key;
      this.vals[i] = v;
    }
    return top;
  }
}

/**
 * A 0.5 m walkability grid over the world's voxel grid (sized from `world.grid.dims`, so it fits
 * any island), searched with 8-neighbour A* where cost is travel time.
 *
 * A cell stands at the highest standing height of its 2×2 voxel columns (Ruling O: `standH`; a
 * water column at its surface; the sea at 0). One refinement: a surface with a solid voxel right on
 * top of it (a door's lintel under the roof), or a top block an agent built (its roof, Task 3.9),
 * gives way to the highest floor below it with 1.75 m of headroom, so doorways stand at the
 * threshold. A cell is blocked beyond `boundaryR` or when a solid voxel sits anywhere from its height
 * up to 1.75 m above it in any of its columns.
 */
export class NavGrid {
  readonly nx: number;
  readonly ny: number;
  private readonly x0: number;
  private readonly y0: number;
  private readonly h0: number;
  private readonly seaLevel: number;
  /** Per cell: standing height in voxel layers above h0. */
  private readonly level: Int16Array;
  /** Per cell: WATER and BLOCKED bits. */
  private readonly flags: Uint8Array;

  // A* scratch, reused by every search; a cell's g and parent count only if seen[c] is this search's id.
  private readonly g: Float64Array;
  private readonly parent: Int32Array;
  private readonly seen: Uint32Array;
  private readonly closed: Uint32Array;
  private readonly heap = new MinHeap();
  private searchId = 0;
  // An agent may start in a blocked cell (say a wall's column); it then moves off its own voxel column.
  private startCell = -1;
  private startLevel = 0;
  private startWater = false;
  /** A split start's ways out, by neighbour cell (null when the start is not split): see findPath. */
  private startExits: Map<number, Exit> | null = null;

  constructor(private readonly world: World) {
    const d = world.grid.dims;
    this.nx = Math.floor(d.nx / PER_SIDE);
    this.ny = Math.floor(d.ny / PER_SIDE);
    [this.x0, this.y0, this.h0] = [d.x0, d.y0, d.h0];
    this.seaLevel = Math.round(-d.h0 / CELL);
    const n = this.nx * this.ny;
    this.level = new Int16Array(n);
    this.flags = new Uint8Array(n);
    this.g = new Float64Array(n);
    this.parent = new Int32Array(n);
    this.seen = new Uint32Array(n);
    this.closed = new Uint32Array(n);
    this.rebuild();
  }

  /** Recomputes the cells overlapping the map rectangle [x0, x1] × [y0, y1] in metres (default: all). */
  rebuild(x0 = -Infinity, y0 = -Infinity, x1 = Infinity, y1 = Infinity): void {
    for (let j = this.rowOf(y0); j <= this.rowOf(y1); j++) for (let i = this.colOf(x0); i <= this.colOf(x1); i++) this.computeCell(i, j);
  }

  /**
   * Recomputes the walk map round an edited voxel column at (x, y): ±0.5 m (Ruling FJ; a nav cell depends only on its own
   * columns). The run does it for every edit it publishes; Stage 6's tools also do it at once, so a walk planned in the
   * same moment already sees the change.
   */
  rebuildAround(x: number, y: number): void {
    this.rebuild(x - 0.5, y - 0.5, x + 0.5, y + 0.5);
  }

  /**
   * The way from `from` to `to`, or to the reachable cell closest to `to`. Null only if `from` is off the grid.
   * `within`: the way keeps to the cells whose centres lie in that rectangle (a jailed agent's cell, Task 4.6), so a
   * `to` outside it is never reached.
   *
   * A split start (Stage 6 Review Focus 3): a cell stands at the highest of its four voxel columns, so an agent on a free
   * column beside a tall one in the same cell (a pillar, a wall's end) would be planned as if on its top. Then the way
   * leaves from the agent's own column, at its feet's level, and only into the neighbours that column borders, or that
   * a column beside it in the cell borders when the agent can step onto that one; the cell's centre is not a waypoint,
   * so the body never crosses the tall column. A goal on another column of that cell is reached only by a step onto it
   * (`inStartCell`: the foot of a step of the ground, say, to the spot beside it; housekeeping part 2), else not at all.
   */
  findPath(from: XY, to: XY, within?: Rect): PathResult | null {
    const start = this.begin(from);
    if (start < 0) return null;
    const [i, j] = this.world.grid.cellOf(from.x, from.y, 0);
    const goal = this.cellAt(to.x, to.y);
    const [gi, gj] = this.world.grid.cellOf(to.x, to.y, 0);
    const elsewhere = this.startExits !== null && goal === start && (gi !== i || gj !== j);
    const near = elsewhere ? this.inStartCell(from, to, i, j, gi, gj) : null;
    if (near) return near;
    const found = this.search(start, goal, to, within ?? null);
    const reached = found.reached && !(this.startExits && found.end === start && (gi !== i || gj !== j));
    const cells: number[] = [];
    for (let c = found.end; c !== -1; c = this.parent[c]) cells.push(c);
    cells.reverse();
    return this.result(cells, from, reached ? to : null);
  }

  /**
   * Whether a body at `from` has a way out (Ruling LL): a walk from it, by the same moves any walk makes and keeping
   * within WAY_OUT.searchM of it, reaches a cell whose centre is at least WAY_OUT.awayM away. It is local, with no anchor:
   * a walled yard has a way out and a pit too deep to climb out of has none, wherever the spawns are. A walk that gets
   * awayM away crosses only nearer cells before that, so the bound changes no answer; it keeps the search small.
   */
  hasWayOut(from: XY): boolean {
    const box = this.flood(from, WAY_OUT.searchM);
    if (!box) return false;
    for (let j = box.j0; j <= box.j1; j++) {
      for (let i = box.i0; i <= box.i1; i++) {
        if (this.closed[i + this.nx * j] === this.searchId && Math.hypot(this.cx(i) - from.x, this.cy(j) - from.y) >= WAY_OUT.awayM) return true;
      }
    }
    return false;
  }

  /**
   * How far the cells a walk from `from` reaches, keeping within `searchM` of it, stretch east-west (x) and north-south (y),
   * in metres from the outer edge of one end cell to that of the other (one cell alone is 0.5 × 0.5); null off the grid.
   */
  reachableExtent(from: XY, searchM: number): { x: number; y: number } | null {
    const box = this.flood(from, searchM);
    if (!box) return null;
    let [i0, i1, j0, j1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let j = box.j0; j <= box.j1; j++) {
      for (let i = box.i0; i <= box.i1; i++) {
        if (this.closed[i + this.nx * j] !== this.searchId) continue;
        [i0, i1, j0, j1] = [Math.min(i0, i), Math.max(i1, i), Math.min(j0, j), Math.max(j1, j)];
      }
    }
    return { x: (i1 - i0 + 1) * NAV_CELL, y: (j1 - j0 + 1) * NAV_CELL };
  }

  /**
   * Whether a body at `from` is trapped (Ruling LM): all a walk from it reaches fits in a box under TRAP.sizeM both ways. A
   * walk that leaves the TRAP.searchM box has crossed more than TRAP.sizeM before it does, so the bound changes no answer.
   * Like hasWayOut it answers for the walk-map level of the body's column, and knows nothing of a jail cell's bounds.
   */
  isTrapped(from: XY): boolean {
    const e = this.reachableExtent(from, TRAP.searchM);
    return e !== null && e.x < TRAP.sizeM && e.y < TRAP.sizeM;
  }

  /**
   * The open spot nearest `near` (in 2D) among the cells a walk from `from` reaches, anywhere on the island: a cell that is
   * not blocked, whose four voxel columns are all dry ground within a walked step (0.5 m) of its height, and that `ok`
   * allows; at its centre, standing on the voxel column there. Ties go to the cell whose height is nearer `near.h`, then
   * to the lower index. Null when there is none (or `from` is off the grid). `maxM`: no cell centre farther than this from
   * `near` is looked at, for an `ok` that holds only close by (beds.ts's bedside): the ring scan and `ok` stop there, so a
   * bed with no spot beside it costs no scan of the island's rings and no `ok` call far off. The walk's flood from `from`
   * still covers everything it reaches (a spot by the bed is often reached only through a door farther off).
   */
  nearestOpen(near: Pos, from: XY, ok: (at: XY) => boolean = () => true, maxM = Infinity): Pos | null {
    const start = this.begin(from);
    if (start < 0) return null;
    this.search(start, -1, from, null);
    const id = this.searchId;
    const ni = Math.floor((near.x - this.x0) / NAV_CELL);
    const nj = Math.floor((near.y - this.y0) / NAV_CELL);
    let best = -1;
    let [bestD, bestDh] = [Infinity, Infinity];
    // Ring by ring outwards from near's cell: a cell r rings out is at least (r - 0.5) cells from near.
    for (let r = 0; r <= this.nx + this.ny && (r - 0.5) * NAV_CELL <= Math.min(bestD, maxM); r++) {
      for (let j = nj - r; j <= nj + r; j++) {
        if (j < 0 || j >= this.ny) continue;
        const step = j === nj - r || j === nj + r ? 1 : 2 * r;             // the ring's top and bottom rows, else its two sides
        for (let i = ni - r; i <= ni + r; i += Math.max(1, step)) {
          if (i < 0 || i >= this.nx) continue;
          const c = i + this.nx * j;
          if (this.closed[c] !== id || this.flags[c] & (BLOCKED | WATER)) continue;
          const d = Math.hypot(this.cx(i) - near.x, this.cy(j) - near.y);
          const dh = Math.abs(this.h0 + this.level[c] * CELL - near.h);
          if (d > maxM || d > bestD || (d === bestD && (dh > bestDh || (dh === bestDh && c > best)))) continue;
          if (!this.flatDry(i, j) || !ok({ x: this.cx(i), y: this.cy(j) })) continue;
          [best, bestD, bestDh] = [c, d, dh];
        }
      }
    }
    if (best < 0) return null;
    const [bi, bj] = [best % this.nx, Math.floor(best / this.nx)];
    const [vi, vj] = this.world.grid.cellOf(this.cx(bi), this.cy(bj), 0);
    return { x: this.cx(bi), y: this.cy(bj), h: this.h0 + (this.column(vi, vj) >> 1) * CELL };
  }

  /** True when all four voxel columns of cell (i, j) are dry and stand within a walked step of the cell's height. */
  private flatDry(i: number, j: number): boolean {
    const level = this.level[i + this.nx * j];
    for (let dj = 0; dj < PER_SIDE; dj++) {
      for (let di = 0; di < PER_SIDE; di++) {
        const col = this.column(i * PER_SIDE + di, j * PER_SIDE + dj);
        if ((col & 1) === 1 || level - (col >> 1) > WALK_MAX) return false;
      }
    }
    return true;
  }

  /**
   * Runs a walk's search from `from`, kept to the cells whose centres lie within r of it both ways, and returns that box of
   * cells (those it reached are `closed` with this search's id); null off the grid. hasWayOut and isTrapped share it.
   */
  private flood(from: XY, r: number): { i0: number; j0: number; i1: number; j1: number } | null {
    const start = this.begin(from);
    if (start < 0) return null;
    this.search(start, -1, from, { x0: from.x - r, y0: from.y - r, x1: from.x + r, y1: from.y + r });
    return { i0: this.colOf(from.x - r), j0: this.rowOf(from.y - r), i1: this.colOf(from.x + r), j1: this.rowOf(from.y + r) };
  }

  /** The column (i) and row (j) of the cell holding x or y, clamped to the grid. */
  private colOf(x: number): number { return Math.min(this.nx - 1, Math.max(0, Math.floor((x - this.x0) / NAV_CELL))); }
  private rowOf(y: number): number { return Math.min(this.ny - 1, Math.max(0, Math.floor((y - this.y0) / NAV_CELL))); }

  /**
   * Sets up a search from `from`: its start cell (returned; −1 off the grid), its level and, if split, its ways out.
   * A blocked start (a cell half in a house's wall under its roof, say) leaves from the agent's own column into any open
   * neighbour, the wall's far side too. No body comes to rest in such a cell (housekeeping part 2, H1 item 45): a walk never
   * ends in a blocked cell (A* never steps into one, and its legs and cuts keep to open ones), and getting up, shoving and
   * rescues pick open spots. Checked: go_to every free column of a blocked cell inside a Classic house stops in an open
   * cell, and 44,298 awake bodies sampled over Demo runs (Full 10, Big 10, Classic 7, builders and sleepers among them)
   * were never in one. A block built beside an agent in its own cell can still make one (its walk then leaves either way).
   */
  private begin(from: XY): number {
    const start = this.cellAt(from.x, from.y);
    if (start < 0) return -1;
    this.startCell = start;
    this.startExits = null;
    const [i, j] = this.world.grid.cellOf(from.x, from.y, 0);
    const own = this.column(i, j);
    if (this.flags[start] & BLOCKED || this.level[start] - (own >> 1) > WALK_MAX) {
      this.startLevel = own >> 1;
      this.startWater = (own & 1) === 1;
      if (!(this.flags[start] & BLOCKED)) this.startExits = this.exitsFrom(start, i, j);
    } else {
      this.startLevel = this.level[start];
      this.startWater = (this.flags[start] & WATER) !== 0;
    }
    return start;
  }

  /**
   * The ways out of a split start cell from the agent's own voxel column (i, j): into the neighbours it borders (across
   * an edge, or at its outer corner when both cells beside that corner can be stepped to), and into those that each
   * column beside it in the cell borders, when the agent can step onto that column and it has headroom.
   */
  private exitsFrom(start: number, i: number, j: number): Map<number, Exit> {
    const { nx, ny } = this;
    const ci = start % nx;
    const cj = (start - ci) / nx;
    const side = (local: number) => (local === 0 ? -1 : 1);             // which way out a column's outer edge faces
    const exits = new Map<number, Exit>();
    const into = (bi: number, bj: number, fromLevel: number): number => {
      if (bi < 0 || bi >= nx || bj < 0 || bj >= ny) return NONE;
      const b = bi + nx * bj;
      return this.flags[b] & BLOCKED ? NONE : edgeMode(fromLevel, this.level[b], (this.flags[b] & WATER) !== 0);
    };
    const add = (bi: number, bj: number, mode: number, via: Exit['via']) => {
      const b = bi + nx * bj;
      if (mode !== NONE && !exits.has(b)) exits.set(b, { mode, via });
    };
    const di = side(i - ci * PER_SIDE);
    const dj = side(j - cj * PER_SIDE);
    const own = this.startLevel;
    const across = into(ci + di, cj, own);
    const along = into(ci, cj + dj, own);
    add(ci + di, cj, across, null);
    add(ci, cj + dj, along, null);
    if (across !== NONE && along !== NONE) add(ci + di, cj + dj, into(ci + di, cj + dj, own), null);
    // The column beside it in its row, which borders the cell across the other way, and the one in its column likewise.
    for (const [vi, vj, bi, bj] of [[i - di, j, ci - di, cj], [i, j - dj, ci, cj - dj]] as const) {
      const col = this.column(vi, vj);
      const level = col >> 1;
      const mode = edgeMode(own, level, false);
      if ((col & 1) === 1 || mode === NONE || !this.clear(vi, vj, level)) continue;
      add(bi, bj, into(bi, bj, level), { i: vi, j: vj, level, mode });
    }
    return exits;
  }

  /**
   * A split start's way from its own voxel column (i, j) to `to` on column (gi, gj) of the same cell (housekeeping part 2,
   * H1 item 45: the cell's level is a taller column's, so the search can't tell its columns apart): one step onto it when it
   * is the column beside the agent's in its row or its column, or two round the cell's corner through such a column, each
   * step onto dry ground the agent can walk or climb onto with a body's headroom (as `exitsFrom`'s via). Null when there is
   * no such way: the tall column itself, or one behind it. It needs no `within` check (a jailed agent's cell, Task 4.6):
   * findPath calls it only for a goal in the start's own walk-map cell, so the way never leaves the cell the agent already
   * stands in and can't take a prisoner anywhere new. A change that lets it reach beyond that cell must check `within` too.
   */
  private inStartCell(from: XY, to: XY, i: number, j: number, gi: number, gj: number): PathResult | null {
    const step = (fromLevel: number, ci: number, cj: number): { level: number; mode: number } | null => {
      const col = this.column(ci, cj);
      const level = col >> 1;
      const mode = edgeMode(fromLevel, level, false);
      return (col & 1) === 1 || mode === NONE || !this.clear(ci, cj, level) ? null : { level, mode };
    };
    const at = (p: XY, level: number): Pos => ({ x: p.x, y: p.y, h: this.h0 + level * CELL });
    const way = (points: Pos[], modes: number[]): PathResult => ({
      points, modes: modes.map((m) => MODES[m]), reached: true,
      lengthM: points.slice(1).reduce((s, p, n) => s + Math.hypot(p.x - points[n].x, p.y - points[n].y, p.h - points[n].h), 0),
    });
    const start = at(from, this.startLevel);
    if (gi === i || gj === j) {
      const s = step(this.startLevel, gi, gj);
      return s ? way([start, at(to, s.level)], [s.mode]) : null;
    }
    for (const [vi, vj] of [[gi, j], [i, gj]] as const) {
      const a = step(this.startLevel, vi, vj);
      const b = a && step(a.level, gi, gj);
      if (a && b) return way([start, at(this.world.grid.centerOf(vi, vj, 0), a.level), at(to, b.level)], [a.mode, b.mode]);
    }
    return null;
  }

  /** True when voxel column (i, j) has no solid voxel from `level` up through the headroom a body needs. */
  private clear(i: number, j: number, level: number): boolean {
    const { data, dims } = this.world.grid;
    const base = i + dims.nx * j;
    for (let k = level + CLEAR_FROM; k <= Math.min(level + CLEAR_TO, dims.nh - 1); k++) if (KIND[data[base + dims.nx * dims.ny * k]] & SOLID) return false;
    return true;
  }

  /**
   * A*'s own edge rule between two cells (Task 3.5's room flood): neither is blocked and the step from a's height onto b's is
   * walked, climbed or swum. It reads the cells as they are, never a split start's column, so it is the same whatever
   * search ran last. False for a cell off the grid.
   */
  passable(a: number, b: number): boolean {
    const n = this.nx * this.ny;
    if (a < 0 || b < 0 || a >= n || b >= n || (this.flags[a] | this.flags[b]) & BLOCKED) return false;
    return edgeMode(this.level[a], this.level[b], (this.flags[b] & WATER) !== 0) !== NONE;
  }

  /** True when the walk-map cell `c` is dry ground a body can stand in (Task 3.9: where a chest is set down). */
  walkable(c: number): boolean {
    return c >= 0 && c < this.nx * this.ny && (this.flags[c] & (BLOCKED | WATER)) === 0;
  }

  /** Metres: the standing height of the walk-map cell holding (x, y), or null off the grid. */
  heightAt(x: number, y: number): number | null {
    const c = this.cellAt(x, y);
    return c < 0 ? null : this.h0 + this.level[c] * CELL;
  }

  /**
   * True if a body at `from` may shift a short way to `to`: onto a cell that is not blocked, that is
   * water only if `from` is, and no higher than a walked step. Staying in the same cell always works.
   */
  canShift(from: XY, to: XY): boolean {
    const a = this.cellAt(from.x, from.y);
    const b = this.cellAt(to.x, to.y);
    if (a < 0 || b < 0) return false;
    if (a === b) return true;
    if (this.flags[b] & BLOCKED) return false;
    if (((this.flags[a] & WATER) !== 0) !== ((this.flags[b] & WATER) !== 0)) return false;
    return Math.abs(this.level[b] - this.level[a]) <= WALK_MAX;
  }

  // ---------- building ----------

  private computeCell(ci: number, cj: number): void {
    const { data, dims } = this.world.grid;
    const slab = dims.nx * dims.ny;
    let top = -1;
    let water = false;
    for (let dj = 0; dj < PER_SIDE; dj++) {
      for (let di = 0; di < PER_SIDE; di++) {
        const col = this.column(ci * PER_SIDE + di, cj * PER_SIDE + dj);
        const l = col >> 1;
        const w = (col & 1) === 1;
        if (l > top) {
          top = l;
          water = w;
        } else if (l === top && !w) water = false;        // on a tie, dry ground wins
      }
    }
    let blocked = Math.hypot(this.cx(ci), this.cy(cj)) > this.world.boundaryR;
    for (let dj = 0; dj < PER_SIDE && !blocked; dj++) {
      for (let di = 0; di < PER_SIDE && !blocked; di++) {
        const base = ci * PER_SIDE + di + dims.nx * (cj * PER_SIDE + dj);
        for (let k = top + CLEAR_FROM; k <= Math.min(top + CLEAR_TO, dims.nh - 1); k++) {
          if (KIND[data[base + slab * k]] & SOLID) { blocked = true; break; }
        }
      }
    }
    const c = ci + this.nx * cj;
    this.level[c] = top;
    this.flags[c] = (water ? WATER : 0) | (blocked ? BLOCKED : 0);
  }

  /**
   * Standing level of voxel column (i, j), encoded as level × 2 + 1 if it is water. Its highest block a body could stand on
   * gives way to the floor under it by `World.floorUnder`, the rule floorH reads by too (housekeeping part 2): a top block an
   * agent built (Task 3.9: `cellOwner`) with air, leaves or a roof down to a floor 2 m below (`World.ceilingFloorUnder`: no
   * walls are tested) is a ceiling, walked under as a roof is: agents build roofs of planks or stone, never of Roof blocks,
   * so their rooms have floors. A tower of their own, a block on the ground, a deck over water and a build over a cave are
   * stood on top of; a deck, an upper floor or a bridge over a dry pit with 2 m of air under it is walked under too (Ruling
   * OJ's known cost), and since housekeeping part 2 a block laid on leaves, a generated roof or cloth with 2 m under it (no
   * longer stood on). Any other block with something solid right on it (a doorway's lintel under the roof) gives way to the
   * highest floor below it with a body's room over it.
   */
  private column(i: number, j: number): number {
    const { data, dims } = this.world.grid;
    const slab = dims.nx * dims.ny;
    const base = i + dims.nx * j;
    let k = dims.nh - 1;
    for (let at = base + slab * k; k >= 0; k--, at -= slab) {
      const f = KIND[data[at]];
      if (f & LIQUID) return ((k + 1) << 1) | 1;
      if ((f & (SOLID | OVERHEAD)) === SOLID) break;
    }
    if (k >= 0) k = this.world.floorUnder(i, j, k);
    const level = k + 1;
    return level < this.seaLevel ? (this.seaLevel << 1) | 1 : level << 1;
  }

  // ---------- searching ----------

  private cx(i: number): number { return this.x0 + (i + 0.5) * NAV_CELL; }
  private cy(j: number): number { return this.y0 + (j + 0.5) * NAV_CELL; }
  private inside(i: number, j: number, r: Rect): boolean {
    const [x, y] = [this.cx(i), this.cy(j)];
    return x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
  }

  private cellAt(x: number, y: number): number {
    const i = Math.floor((x - this.x0) / NAV_CELL);
    const j = Math.floor((y - this.y0) / NAV_CELL);
    if (!(i >= 0 && i < this.nx && j >= 0 && j < this.ny)) return -1;   // also rejects NaN
    return i + this.nx * j;
  }

  private levelOf(c: number): number { return c === this.startCell ? this.startLevel : this.level[c]; }
  private waterOf(c: number): boolean { return c === this.startCell ? this.startWater : (this.flags[c] & WATER) !== 0; }

  /** A move from cell a onto cell b: its mode, or NONE if b is blocked or the step too high. */
  private move(a: number, b: number): number {
    const f = this.flags[b];
    return f & BLOCKED ? NONE : edgeMode(this.levelOf(a), this.level[b], (f & WATER) !== 0);
  }

  /**
   * A* from start towards goal (-1 when `to` is off the grid), stepping only onto cells whose centres lie in `within`
   * when given. Unreached, it ends at the closed cell nearest `to`.
   */
  private search(start: number, goal: number, to: XY, within: Rect | null): { end: number; reached: boolean } {
    const { nx, ny, g, parent, seen, closed, heap } = this;
    const id = ++this.searchId;
    const hx = goal >= 0 ? this.cx(goal % nx) : to.x;
    const hy = goal >= 0 ? this.cy(Math.floor(goal / nx)) : to.y;
    const h = (i: number, j: number) => (Math.hypot(this.cx(i) - hx, this.cy(j) - hy) / FASTEST) * TIE;

    heap.size = 0;
    g[start] = 0;
    parent[start] = -1;
    seen[start] = id;
    heap.push(start, h(start % nx, Math.floor(start / nx)));
    let best = start;
    let bestD = Infinity;
    while (heap.size > 0) {
      const a = heap.pop();
      if (closed[a] === id) continue;
      closed[a] = id;
      if (a === goal) return { end: a, reached: true };
      const ai = a % nx;
      const aj = (a - ai) / nx;
      const d = Math.hypot(this.cx(ai) - to.x, this.cy(aj) - to.y);
      if (d < bestD) [best, bestD] = [a, d];
      for (const [di, dj] of DIRS) {
        const bi = ai + di;
        const bj = aj + dj;
        if (bi < 0 || bi >= nx || bj < 0 || bj >= ny) continue;
        const b = bi + nx * bj;
        if (closed[b] === id) continue;
        if (within && !this.inside(bi, bj, within)) continue;
        const split = a === start && this.startExits !== null;
        const mode = split ? this.startExits!.get(b)?.mode ?? NONE : this.move(a, b);
        if (mode === NONE) continue;
        const diagonal = di !== 0 && dj !== 0;
        // No corner cutting (a split start's exits were checked for it already).
        if (diagonal && !split && (this.move(a, a + di) === NONE || this.move(a, a + nx * dj) === NONE)) continue;
        const ng = g[a] + STEP_COST[mode][diagonal ? 1 : 0];
        if (seen[b] !== id || ng < g[b]) {
          seen[b] = id;
          g[b] = ng;
          parent[b] = a;
          heap.push(b, ng + h(bi, bj));
        }
      }
    }
    return { end: best, reached: false };
  }

  // ---------- the result ----------

  private posOf(c: number, at?: XY): Pos {
    const i = c % this.nx;
    return { x: at ? at.x : this.cx(i), y: at ? at.y : this.cy((c - i) / this.nx), h: this.h0 + this.levelOf(c) * CELL };
  }

  /**
   * The exact start, every cell's centre, then the exact end (if reached), pulled straight wherever a
   * run of same-mode legs can be replaced by one straight leg that crosses only cells it could step on.
   * Climb legs are never merged: a climb goes straight between its two heights, so a merged one up a
   * ridge and down the far side would pass through the rock (walk and swim legs follow the floor).
   * A split start goes from the exact start (through its via column's centre, if any) straight to the first neighbour's
   * centre, never through its own cell's centre, and those first legs are kept as they are.
   */
  private result(cells: number[], from: XY, to: XY | null): PathResult {
    const pts: Pos[] = [];
    const legs: number[] = [];
    const add = (p: Pos, mode: number) => {
      const last = pts[pts.length - 1];
      if (last && last.x === p.x && last.y === p.y) return;
      if (last) legs.push(mode);
      pts.push(p);
    };
    const inCell = (c: number) => (this.waterOf(c) ? SWIM : WALK);
    const first = cells[0];
    const last = cells[cells.length - 1];
    const exit = this.startExits && cells.length > 1 ? this.startExits.get(cells[1])! : null;
    let fixed = 0;                                                       // no leg starting before this point is pulled straight
    add(this.posOf(first, from), NONE);
    if (exit) {
      if (exit.via) add({ ...this.world.grid.centerOf(exit.via.i, exit.via.j, 0), h: this.h0 + exit.via.level * CELL }, exit.via.mode);
      add(this.posOf(cells[1]), exit.mode);
      fixed = pts.length - 1;
    } else if (!this.startExits) add(this.posOf(first), inCell(first));
    for (let k = exit ? 2 : 1; k < cells.length; k++) add(this.posOf(cells[k]), this.move(cells[k - 1], cells[k]));
    if (to) add(this.posOf(last, to), inCell(last));

    const points: Pos[] = [pts[0]];
    const modes: MoveMode[] = [];
    let lengthM = 0;
    for (let a = 0; a < pts.length - 1;) {
      const m = legs[a];
      let b = a + 1;
      while (a >= fixed && m !== CLIMB && b + 1 < pts.length && legs[b] === m && this.straight(pts[a], pts[b + 1], m)) b++;
      lengthM += Math.hypot(pts[b].x - pts[a].x, pts[b].y - pts[a].y, pts[b].h - pts[a].h);
      points.push(pts[b]);
      modes.push(MODES[m]);
      a = b;
    }
    return { points, modes, reached: to !== null, lengthM };
  }

  /**
   * True if the straight line p→q crosses only cells that each step onto from the one before in
   * `mode`. Where it passes exactly through a corner, both side cells must pass too.
   */
  private straight(p: XY, q: XY, mode: number): boolean {
    const u0 = (p.x - this.x0) / NAV_CELL;
    const v0 = (p.y - this.y0) / NAV_CELL;
    const u1 = (q.x - this.x0) / NAV_CELL;
    const v1 = (q.y - this.y0) / NAV_CELL;
    const i = Math.floor(u0);
    const j = Math.floor(v0);
    const si = Math.sign(u1 - u0);
    const sj = Math.sign(v1 - v0);
    const dtx = Math.abs(1 / (u1 - u0));
    const dty = Math.abs(1 / (v1 - v0));
    let tx = si > 0 ? (i + 1 - u0) * dtx : si < 0 ? (u0 - i) * dtx : Infinity;
    let ty = sj > 0 ? (j + 1 - v0) * dty : sj < 0 ? (v0 - j) * dty : Infinity;
    let steps = Math.abs(Math.floor(u1) - i) + Math.abs(Math.floor(v1) - j);
    let c = i + this.nx * j;
    const ok = (from: number, to: number) => this.move(from, to) === mode;
    while (steps > 0) {
      if (steps >= 2 && Math.abs(tx - ty) < 1e-9) {
        const d = c + si + this.nx * sj;
        if (!ok(c, c + si) || !ok(c, c + this.nx * sj) || !ok(c, d)) return false;
        c = d;
        tx += dtx;
        ty += dty;
        steps -= 2;
      } else if (tx < ty) {
        if (!ok(c, c + si)) return false;
        c += si;
        tx += dtx;
        steps--;
      } else {
        if (!ok(c, c + this.nx * sj)) return false;
        c += this.nx * sj;
        ty += dty;
        steps--;
      }
    }
    return true;
  }
}
