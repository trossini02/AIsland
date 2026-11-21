import { B, isSolid } from '../../shared/blocks';
import type { ObjectKind, WorldObject } from '../../shared/entities';
import type { Pos, XY } from '../../shared/geometry';
import type { Rng } from '../rng';
import { CELL, VoxelGrid } from '../voxels';
import { STREAM_HALF, polylineDist, type Rect } from './terrain';

/** A world object before it gets its id. */
export type ObjectSpec = Omit<WorldObject, 'id'>;
export type TreeKind = 'oak' | 'pine' | 'birch';

/** The objects that are trees: a forest tree or a palm. Their `state.cells` are derived from the seed (Ruling FI). */
export const TREE_KINDS: ReadonlySet<ObjectKind> = new Set<ObjectKind>(['tree', 'palm']);
/** The blocks a tree or palm is made of: its trunk (a birch's pale bark too), its leaves, pine needles and palm fronds. */
export const TREE_BLOCKS: ReadonlySet<number> = new Set<number>([B.Log, B.Cloth, B.Leaves, B.Bush, B.PalmLeaves]);

// The farthest any voxel of a feature reaches from its centre, in metres. Placement uses these to
// keep features apart and off the track (Ruling D).
export const TREE_REACH: Record<TreeKind, number> = { oak: 1.75, pine: 1.5, birch: 1.25 };
export const TRUNK_REACH = 0.25;
export const BUSH_REACH = 1.0;
export const MUSHROOM_REACH = 0.75;

const TRUNK_CELLS: Record<TreeKind, number> = { oak: 2, pine: 2, birch: 1 };
const CANOPY_CLEAR = 9;                      // at least 2.25 m of bare trunk, so agents walk under every canopy
const HALF_DIAG = (CELL * Math.SQRT2) / 2;   // from a cell's centre to its corner
const FLOWERS: number[] = [B.FlowerRed, B.FlowerYellow, B.FlowerWhite];
const SOLID = Uint8Array.from({ length: 256 }, (_, b) => (isSolid(b) ? 1 : 0));

// ---------- grid helpers (every stamp works on its own grid's dims: Ruling AS) ----------

/** Index of the cell containing x (or y). */
const cellX = (g: VoxelGrid, x: number) => Math.floor((x - g.dims.x0) / CELL);
const cellY = (g: VoxelGrid, y: number) => Math.floor((y - g.dims.y0) / CELL);
/** Index of the grid line at x (or y), which lies on one. */
const lineX = (g: VoxelGrid, x: number) => Math.round((x - g.dims.x0) / CELL);
const lineY = (g: VoxelGrid, y: number) => Math.round((y - g.dims.y0) / CELL);
const centreX = (g: VoxelGrid, i: number) => g.dims.x0 + (i + 0.5) * CELL;
const centreY = (g: VoxelGrid, j: number) => g.dims.y0 + (j + 0.5) * CELL;
/** Top face of cell k, in metres. */
const faceH = (g: VoxelGrid, k: number) => g.dims.h0 + (k + 1) * CELL;

/**
 * Top cell of the solid run that starts at the bottom of the column: the ground, even under a
 * canopy, a roof or a bridge deck. Call it before stamping on the column, since anything standing
 * straight on the ground (a trunk, a wall) extends the run.
 */
export function groundK(grid: VoxelGrid, i: number, j: number): number {
  let k = 0;
  while (k < grid.dims.nh && isSolid(grid.get(i, j, k))) k++;
  return k - 1;
}

/** Height of the ground at (x, y), in metres (see groundK). */
export function groundH(grid: VoxelGrid, x: number, y: number): number {
  return faceH(grid, groundK(grid, cellX(grid, x), cellY(grid, y)));
}

/** The nearest grid corner, where 2x2 columns meet. */
export function snapCorner(grid: VoxelGrid, p: XY): XY {
  return { x: grid.dims.x0 + lineX(grid, p.x) * CELL, y: grid.dims.y0 + lineY(grid, p.y) * CELL };
}

/** The centre of the cell containing p. */
export function snapCentre(grid: VoxelGrid, p: XY): XY {
  return { x: centreX(grid, cellX(grid, p.x)), y: centreY(grid, cellY(grid, p.y)) };
}

// ---------- the structure mask (Ruling AV) ----------

/**
 * The grid as the stamps of buildings and other man-made structures see it. It writes straight through to `grid`'s
 * voxels, and notes in `cells` every solid cell it lays (a cell it empties again, for a door or a window, is dropped).
 * The law reads those cells as public, or as a home owner's (`ownerOfCell`); every other cell is nature. The mask is
 * rebuilt with the island from the seed, so a snapshot never needs to carry it.
 */
export class StructureGrid extends VoxelGrid {
  /** The cells the object being stamped by `own` has laid so far. */
  private taking: Set<number> | null = null;

  constructor(grid: VoxelGrid, readonly cells: Set<number>) {
    super(grid.dims, grid.data);
  }

  override set(i: number, j: number, k: number, b: number): void {
    super.set(i, j, k, b);
    const { nx, ny, nh } = this.dims;
    if (i < 0 || i >= nx || j < 0 || j >= ny || k < 0 || k >= nh) return;
    const cell = this.index(i, j, k);
    if (SOLID[b]) {
      this.cells.add(cell);
      this.taking?.add(cell);
    } else {
      this.cells.delete(cell);
      this.taking?.delete(cell);
    }
  }

  /** Runs the stamp of one structure object and gives the object the cells it laid (`state.cells`): what it is made of. */
  own(stamp: () => ObjectSpec): ObjectSpec {
    const mine = new Set<number>();
    this.taking = mine;
    try {
      const spec = stamp();
      return { ...spec, state: { ...spec.state, cells: [...mine] } };
    } finally {
      this.taking = null;
    }
  }
}

function setIfAir(grid: VoxelGrid, i: number, j: number, k: number, b: number): void {
  if (grid.get(i, j, k) === B.Air) grid.set(i, j, k, b);
}

/**
 * Lays a tree's or a palm's voxels on `grid` exactly as `set` and `setIfAir` would, and notes each cell it lays: what the
 * tree is made of (`state.cells`, Task 6.1), so chopping it takes those cells and no others. Off the grid nothing is noted.
 */
class TreeCells {
  readonly cells: number[] = [];
  constructor(private readonly grid: VoxelGrid) {}

  set(i: number, j: number, k: number, b: number): void {
    this.grid.set(i, j, k, b);
    if (this.grid.get(i, j, k) === b) this.cells.push(this.grid.index(i, j, k));
  }

  setIfAir(i: number, j: number, k: number, b: number): void {
    if (this.grid.get(i, j, k) === B.Air) this.set(i, j, k, b);
  }
}

/** Columns whose whole cell lies within r of c, each with the distance from c to the cell's centre. */
function columnsWithin(grid: VoxelGrid, c: XY, r: number): [i: number, j: number, d: number][] {
  const out: [number, number, number][] = [];
  for (let j = cellY(grid, c.y - r); j <= cellY(grid, c.y + r); j++) {
    for (let i = cellX(grid, c.x - r); i <= cellX(grid, c.x + r); i++) {
      const d = Math.hypot(centreX(grid, i) - c.x, centreY(grid, j) - c.y);
      if (d + HALF_DIAG <= r) out.push([i, j, d]);
    }
  }
  return out;
}

/** Fills cells i0..i1 × j0..j1 × k0..k1 (inclusive) with b. */
function box(grid: VoxelGrid, i0: number, i1: number, j0: number, j1: number, k0: number, k1: number, b: number): void {
  for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) grid.set(i, j, k, b);
}

/** A rounded heap of `b` on the ground, `height` cells tall in the middle and r m across. */
function dome(grid: VoxelGrid, c: XY, r: number, height: number, b: number): void {
  for (const [i, j, d] of columnsWithin(grid, c, r)) {
    const cells = Math.max(1, Math.round(height * Math.sqrt(1 - (d / r) ** 2)));
    const g = groundK(grid, i, j);
    for (let k = g + 1; k <= g + cells; k++) setIfAir(grid, i, j, k, b);
  }
}

// ---------- forest ----------

/** Where a trunk of this kind can stand nearest p: a grid corner for a 2x2 trunk, a cell centre for a thin one. */
export function trunkAxis(grid: VoxelGrid, kind: TreeKind, p: XY): XY {
  return TRUNK_CELLS[kind] === 2 ? snapCorner(grid, p) : snapCentre(grid, p);
}

/** A canopy layer: cells above the canopy's bottom, and radius in metres. */
type Layer = [dz: number, r: number];
interface TreeShape { clear: number; trunkTop: number; layers: Layer[]; leaves: number; bark: number }

/** A broad, rounded crown on a stout trunk. */
function oakShape(rng: Rng): TreeShape {
  const r = 1.25 + 0.25 * rng.int(0, 2);               // up to TREE_REACH.oak
  const height = 8 + rng.int(0, 2);                    // 2–2.5 m of leaves
  const layers: Layer[] = [];
  for (let z = 0; z < height; z++) {
    const u = ((z + 0.5) / height) * 2 - 1;            // -1 at the bottom, 1 at the top
    layers.push([z, r * Math.cbrt(1 - Math.abs(u) ** 3)]);
  }
  return { clear: CANOPY_CLEAR + rng.int(0, 2), trunkTop: height >> 1, layers, leaves: B.Leaves, bark: B.Log };
}

/** Three stacked, narrowing skirts of dark needles and a pointed tip. */
function pineShape(rng: Rng): TreeShape {
  const r = 1.25 + 0.25 * rng.int(0, 1);               // up to TREE_REACH.pine
  const layers: Layer[] = [];
  for (let tier = 0; tier < 3; tier++) {
    const tierR = r * (1 - 0.3 * tier);
    for (let z = 0; z < 5; z++) layers.push([tier * 4 + z, tierR * (1 - 0.15 * z)]);
  }
  layers.push([13, 0.36], [14, 0.36]);                 // just wide enough to cap the 2x2 trunk
  return { clear: CANOPY_CLEAR + rng.int(0, 1), trunkTop: 12, layers, leaves: B.Bush, bark: B.Log };
}

/** A tall, narrow oval on a thin, pale trunk. */
function birchShape(rng: Rng): TreeShape {
  const r = 0.875 + 0.125 * rng.int(0, 3);             // up to TREE_REACH.birch
  const height = 9 + rng.int(0, 2);                    // 2.25–2.75 m of leaves
  const layers: Layer[] = [];
  for (let z = 0; z < height; z++) {
    const u = ((z + 0.5) / height) * 2 - 1;
    layers.push([z, r * Math.sqrt(1 - u * u)]);
  }
  return { clear: CANOPY_CLEAR + 2 + rng.int(0, 2), trunkTop: height - 2, layers, leaves: B.Leaves, bark: B.Cloth };
}

const SHAPES: Record<TreeKind, (rng: Rng) => TreeShape> = { oak: oakShape, pine: pineShape, birch: birchShape };

/**
 * A forest tree whose trunk axis is `at` (see trunkAxis). No voxel reaches farther than
 * TREE_REACH[kind] from the axis. Leaves fill only empty cells; a trunk overwrites a neighbour's leaves (so a cell
 * may be noted by two trees: the Placer leaves it to the later one). The tree notes its cells (`state.cells`).
 */
export function stampTree(grid: VoxelGrid, at: XY, kind: TreeKind, rng: Rng): ObjectSpec {
  const laid = new TreeCells(grid);
  const w = TRUNK_CELLS[kind];
  const i0 = Math.round((at.x - grid.dims.x0) / CELL - w / 2);
  const j0 = Math.round((at.y - grid.dims.y0) / CELL - w / 2);
  const trunk: [number, number, number][] = [];
  for (let dj = 0; dj < w; dj++) for (let di = 0; di < w; di++) trunk.push([i0 + di, j0 + dj, groundK(grid, i0 + di, j0 + dj)]);
  const base = Math.max(...trunk.map(([, , g]) => g));
  const shape = SHAPES[kind](rng);
  const bottom = base + 1 + shape.clear;               // the canopy's lowest layer
  for (const [i, j, g] of trunk) {
    for (let k = g + 1; k <= bottom + shape.trunkTop; k++) {
      laid.set(i, j, k, shape.bark === B.Cloth && rng.next() < 0.25 ? B.Log : shape.bark);   // birch bark has dark marks
    }
  }
  for (const [dz, r] of shape.layers) {
    for (const [i, j, d] of columnsWithin(grid, at, r)) {
      if (d + HALF_DIAG > r - CELL && rng.next() < 0.3) continue;   // a ragged outline
      laid.setIfAir(i, j, bottom + dz, shape.leaves);
    }
  }
  return {
    kind: 'tree', name: `${kind} tree`, pos: { x: at.x, y: at.y, h: faceH(grid, base) }, radius: (w * CELL) / 2, state: { kind, cells: laid.cells },
  };
}

/** A round berry bush on the ground, centred on the grid corner nearest `at`. */
export function stampBush(grid: VoxelGrid, at: XY, rng: Rng): ObjectSpec {
  const c = snapCorner(grid, at);
  const h = groundH(grid, c.x, c.y);
  const r = rng.int(0, 1) === 0 ? 0.75 : BUSH_REACH;
  dome(grid, c, r, 2 + rng.int(0, 1), B.Bush);
  return { kind: 'bush', name: 'berry bush', pos: { ...c, h }, radius: r, state: { berries: 3, growT: 0 } };
}

/** 3–5 toadstools (a pale stem under a red cap, or just a cap) on the ground near `at`. */
export function stampMushroomPatch(grid: VoxelGrid, at: XY, rng: Rng): ObjectSpec {
  const c = snapCorner(grid, at);
  const h = groundH(grid, c.x, c.y);
  const spots = columnsWithin(grid, c, MUSHROOM_REACH);
  const n = 3 + rng.int(0, 2);
  for (let m = 0; m < n; m++) {
    const [i, j] = spots[rng.int(0, spots.length - 1)];
    const g = groundK(grid, i, j);
    if (grid.get(i, j, g + 1) !== B.Air) continue;
    if (rng.next() < 0.5) grid.set(i, j, g + 1, B.Roof);
    else if (grid.get(i, j, g + 2) === B.Air) {
      grid.set(i, j, g + 1, B.Cloth);
      grid.set(i, j, g + 2, B.Roof);
    }
  }
  return { kind: 'mushroom_patch', name: 'mushroom patch', pos: { ...c, h }, radius: MUSHROOM_REACH, state: { mushrooms: 2, growT: 0 } };
}

/** The 2x2-thick cells of a log `lengthCells` long centred on the grid corner `at`. */
function logCells(grid: VoxelGrid, at: XY, alongX: boolean, lengthCells: number): [number, number][] {
  const [L, M] = [lineX(grid, at.x), lineY(grid, at.y)];
  const cells: [number, number][] = [];
  for (let a = -lengthCells / 2; a < lengthCells / 2; a++) {
    for (let b = -1; b < 1; b++) cells.push(alongX ? [L + a, M + b] : [L + b, M + a]);
  }
  return cells;
}

/** A log lying on the highest ground under it. Returns that ground's height. */
function layLog(grid: VoxelGrid, at: XY, alongX: boolean, lengthCells: number): number {
  const cells = logCells(grid, at, alongX, lengthCells);
  const base = Math.max(...cells.map(([i, j]) => groundK(grid, i, j)));
  for (const [i, j] of cells) {
    setIfAir(grid, i, j, base + 1, B.Log);
    setIfAir(grid, i, j, base + 2, B.Log);
  }
  return faceH(grid, base);
}

/** A fallen log 0.5 m thick and `lengthCells` long, centred on the grid corner `at`, lying east-west or north-south. */
export function stampFallenLog(grid: VoxelGrid, at: XY, alongX: boolean, lengthCells: number): ObjectSpec {
  const h = layLog(grid, at, alongX, lengthCells);
  return { kind: 'fallen_log', name: 'fallen log', pos: { ...at, h }, radius: (lengthCells * CELL) / 2, state: {} };
}

// ---------- buildings ----------

export const WALL_CELLS = 11;    // 2.75 m walls
const DOOR_CELLS = 9;     // a 2.25 m door
const SILL = 5;           // windows from 1.0 m to 1.75 m above the floor
const SILL_TOP = 7;
/**
 * How high above its floor a building's windows start (metres; the floor is voxel f, the first layer above it f + 1, so
 * the opening from f + SILL starts SILL - 1 layers up): the wall below is solid (Ruling NE reads it).
 */
export const WINDOW_SILL_M = (SILL - 1) * CELL;

export type Side = 'north' | 'south' | 'east' | 'west';

/** A 1 m window opening from 1.0 m to 1.75 m above the floor, starting `from` metres along its wall from the west (or north) corner. */
export interface Window { side: Side; from: number }

export interface BuildingSpec {
  rect: Rect;
  /** The door's wall, and the door's centre along it in map metres (x on a north or south wall, y on a west or east one). */
  door: { side: Side; at: number };
  windows: readonly Window[];
  /** The wall block (and the gable ends'). Default Planks. */
  wall?: number;
}

/** A stamped building, and helpers to furnish it in metres from its north-west corner and in levels above its floor. */
export interface Building {
  /** The floor's cell level, its top face in metres, and the highest roof cell. */
  f: number;
  floorH: number;
  ridge: number;
  /** Fills [x0, x1) × [y0, y1) at levels l0..l1 with b. */
  put(x0: number, x1: number, y0: number, y1: number, l0: number, l1: number, b: number): void;
  /** Four legs (levels 1–2) under a top (level 3). */
  table(x0: number, x1: number, y0: number, y1: number): void;
  /** Fills [x0, x1) × [y0, y1) from level l0 up to just under the roof with b. */
  toRoof(x0: number, x1: number, y0: number, y1: number, l0: number, b: number): void;
  /** The solid cells in [x0, x1) × [y0, y1) at levels l0..l1, as grid indices: what a piece of furniture is made of. */
  cells(x0: number, x1: number, y0: number, y1: number, l0: number, l1: number): number[];
  /** A point on the floor. */
  at(dx: number, dy: number): Pos;
}

/**
 * A building on `rect`: a plank floor, walls 2.75 m high with a 1 m × 2.25 m door and 1 m windows,
 * and a stepped gable roof whose ridge runs along the longer side (east-west if square). The roof
 * sits straight on the eaves walls, so a door there stands at the floor under its lintel (Ruling U).
 */
export function stampBuilding(grid: VoxelGrid, spec: BuildingSpec): Building {
  const R = spec.rect;
  const wall = spec.wall ?? B.Planks;
  const ridgeX = R.x1 - R.x0 >= R.y1 - R.y0;
  const [i0, i1, j0, j1] = [lineX(grid, R.x0), lineX(grid, R.x1) - 1, lineY(grid, R.y0), lineY(grid, R.y1) - 1];
  const f = groundK(grid, lineX(grid, (R.x0 + R.x1) / 2), lineY(grid, (R.y0 + R.y1) / 2));   // the floor (the ground is flat here)
  const wallTop = f + WALL_CELLS;
  const X = (dx: number) => lineX(grid, R.x0 + dx);
  const Y = (dy: number) => lineY(grid, R.y0 + dy);

  // Floor and walls.
  box(grid, i0, i1, j0, j1, f, f, B.Planks);
  box(grid, i0, i1, j0, j0, f + 1, wallTop, wall);
  box(grid, i0, i1, j1, j1, f + 1, wallTop, wall);
  box(grid, i0, i0, j0, j1, f + 1, wallTop, wall);
  box(grid, i1, i1, j0, j1, f + 1, wallTop, wall);

  // The door, and the windows: openings in a wall over cells a0..a1 along it.
  const open = (side: Side, a0: number, a1: number, k0: number, k1: number) => {
    if (side === 'north' || side === 'south') box(grid, a0, a1, side === 'north' ? j0 : j1, side === 'north' ? j0 : j1, k0, k1, B.Air);
    else box(grid, side === 'west' ? i0 : i1, side === 'west' ? i0 : i1, a0, a1, k0, k1, B.Air);
  };
  const across = (side: Side) => side === 'north' || side === 'south';
  const door = across(spec.door.side) ? lineX(grid, spec.door.at) : lineY(grid, spec.door.at);
  open(spec.door.side, door - 2, door + 1, f + 1, f + DOOR_CELLS);
  for (const w of spec.windows) {
    const [a0, a1] = across(w.side) ? [X(w.from), X(w.from + 1) - 1] : [Y(w.from), Y(w.from + 1) - 1];
    open(w.side, a0, a1, f + SILL, f + SILL_TOP);
  }

  // Roof: rising one cell every two cells in from the eaves walls, with filled gable ends.
  const roofK = (i: number, j: number) => wallTop + 1 + ((ridgeX ? Math.min(j - j0, j1 - j) : Math.min(i - i0, i1 - i)) >> 1);
  let ridge = 0;
  if (ridgeX) {
    for (let j = j0; j <= j1; j++) {
      const k = roofK(i0, j);
      ridge = Math.max(ridge, k);
      box(grid, i0, i1, j, j, k, k, B.Roof);
      for (const i of [i0, i1]) box(grid, i, i, j, j, wallTop + 1, k - 1, wall);
    }
  } else {
    for (let i = i0; i <= i1; i++) {
      const k = roofK(i, j0);
      ridge = Math.max(ridge, k);
      box(grid, i, i, j0, j1, k, k, B.Roof);
      for (const j of [j0, j1]) box(grid, i, i, j, j, wallTop + 1, k - 1, wall);
    }
  }

  const floorH = faceH(grid, f);
  const put: Building['put'] = (x0, x1, y0, y1, l0, l1, b) => box(grid, X(x0), X(x1) - 1, Y(y0), Y(y1) - 1, f + l0, f + l1, b);
  const table: Building['table'] = (x0, x1, y0, y1) => {
    for (const x of [x0, x1 - CELL]) for (const y of [y0, y1 - CELL]) put(x, x + CELL, y, y + CELL, 1, 2, B.Planks);
    put(x0, x1, y0, y1, 3, 3, B.Planks);
  };
  const toRoof: Building['toRoof'] = (x0, x1, y0, y1, l0, b) => {
    for (let j = Y(y0); j < Y(y1); j++) for (let i = X(x0); i < X(x1); i++) box(grid, i, i, j, j, f + l0, roofK(i, j) - 1, b);
  };
  const cells: Building['cells'] = (x0, x1, y0, y1, l0, l1) => {
    const out: number[] = [];
    for (let k = f + l0; k <= f + l1; k++) {
      for (let j = Y(y0); j < Y(y1); j++) for (let i = X(x0); i < X(x1); i++) if (SOLID[grid.get(i, j, k)]) out.push(grid.index(i, j, k));
    }
    return out;
  };
  return { f, floorH, ridge, put, table, toRoof, cells, at: (dx, dy) => ({ x: R.x0 + dx, y: R.y0 + dy, h: floorH }) };
}

const JAIL_TOP = 11;                                 // a jail cell's walls and bars count up to the eaves (2.75 m)

/**
 * A jail cell `c` in the south-east corner of the building `b` stamped on `r`: stone-brick walls up to the roof on its
 * two room sides, with a 1 m gap facing the room. Cloth "bars" hang in the gap from 2 m up (Ruling AT): Air up to 2 m
 * keeps the gap walkable for nav, which counts a solid voxel up to 2 m above the floor; the police keep a prisoner in
 * (Task 4.6). The object carries its walls and bars (`state.cells`) and its rectangle (`state.area`), which the police read.
 */
export function stampJailCell(b: Building, r: Rect, c: Rect): ObjectSpec {
  const [cx0, cy0, cx1, cy1] = [c.x0 - r.x0, c.y0 - r.y0, c.x1 - r.x0, c.y1 - r.y0];
  b.toRoof(cx0, cx0 + CELL, cy0, cy1, 1, B.StoneBrick);            // the cell's west wall
  b.toRoof(cx0, cx1, cy0, cy0 + CELL, 1, B.StoneBrick);            // and its north wall, facing the room,
  const gap = (cx0 + cx1) / 2;                                     // with a 1 m gap in the middle
  b.put(gap - 0.5, gap + 0.5, cy0, cy0 + CELL, 1, 8, B.Air);
  b.toRoof(gap - 0.5, gap + 0.5, cy0, cy0 + CELL, 9, B.Cloth);
  return {
    kind: 'jail_cell', name: 'jail cell', pos: b.at((cx0 + cx1) / 2, (cy0 + cy1) / 2), radius: Math.min(cx1 - cx0, cy1 - cy0) / 2,
    state: { cells: b.cells(cx0, cx1, cy0, cy1, 1, JAIL_TOP), area: { x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1 } },
  };
}

/**
 * Makes the ground under `r` flat at the level of its middle (where a building's floor goes): lower columns are filled
 * with dirt, and what stands above that level (the grass's bumps and its flowers) is cleared. For a spot the caller
 * has checked holds only terrain (the police post, and a version-2 village's houses, Task 3.2).
 */
export function levelGround(grid: VoxelGrid, r: Rect): void {
  const f = groundK(grid, lineX(grid, (r.x0 + r.x1) / 2), lineY(grid, (r.y0 + r.y1) / 2));
  for (let j = lineY(grid, r.y0); j < lineY(grid, r.y1); j++) {
    for (let i = lineX(grid, r.x0); i < lineX(grid, r.x1); i++) {
      for (let k = groundK(grid, i, j) + 1; k <= f; k++) grid.set(i, j, k, B.Dirt);
      for (let k = f + 1; k < grid.dims.nh && grid.get(i, j, k) !== B.Air; k++) grid.set(i, j, k, B.Air);
    }
  }
}

/**
 * The Full island's police post on `r` (police runs only, Task 4.6): a stone building with its door in the north wall,
 * a desk with a stool in the west half and the jail cell `c` in the south-east corner, with no window in the cell's
 * walls. The ground is levelled first through `ground` (it stays nature); the building goes through `built`, so its
 * cells are structures. Returns the desk and the cell.
 */
export function stampPolicePost(ground: VoxelGrid, built: StructureGrid, r: Rect, c: Rect): ObjectSpec[] {
  levelGround(ground, r);
  const post = stampBuilding(built, {
    rect: r, door: { side: 'north', at: r.x0 + 1.5 }, wall: B.StoneBrick,
    windows: [{ side: 'north', from: 3.5 }, { side: 'west', from: 2 }, { side: 'south', from: 1 }],
  });
  const cell = stampJailCell(post, r, c);
  post.table(0.75, 2.25, 3, 3.75);                                        // the desk,
  post.put(1.25, 1.5, 4, 4.25, 1, 2, B.Planks);                           // and its stool
  return [
    { kind: 'police_desk', name: 'police desk', pos: post.at(1.5, 3.375), radius: 0.75, state: { cells: post.cells(0.75, 2.25, 3, 3.75, 1, 3) } },
    cell,
  ];
}

/**
 * The Full island's house: a building with its door in the middle of the south wall and a window in
 * each wall. Inside, along the walls: a bed (south-west), a chest and a fireplace with its chimney
 * (north), a desk (north-east) and a table with two stools in the middle, leaving the floor between
 * them clear. Returns the bed, table, chest, fireplace and desk, each with its cells (`state.cells`): the bed,
 * table and chest are smashed whole, the fireplace and desk a block at a time (Task 4.4).
 */
export function stampHouse(grid: VoxelGrid, H: Rect & { door: XY }): ObjectSpec[] {
  const { f, ridge, put, table, cells, at } = stampBuilding(grid, {
    rect: H, door: { side: 'south', at: H.door.x },
    windows: [
      { side: 'north', from: 1 }, { side: 'north', from: 6 }, { side: 'south', from: 1 }, { side: 'south', from: 6 },
      { side: 'west', from: 2 }, { side: 'east', from: 2.5 },
    ],
  });

  put(3.25, 4.75, 1, 2, 0, 0, B.Cloth);                       // a rug in front of the fireplace
  put(0.25, 1.25, 3.75, 5.75, 1, 1, B.Planks);                // bed: frame,
  put(0.25, 1.25, 3.75, 5.75, 2, 2, B.Cloth);                 // mattress,
  put(0.25, 1.25, 5.5, 5.75, 2, 3, B.Planks);                 // headboard,
  put(0.25, 1.25, 5, 5.5, 3, 3, B.Cloth);                     // and pillow
  table(4.75, 5.75, 2.5, 3.5);
  put(4.25, 4.5, 2.75, 3, 1, 2, B.Planks);                    // stools either side
  put(6, 6.25, 3, 3.25, 1, 2, B.Planks);
  put(1.75, 2.5, 0.25, 0.75, 1, 1, B.Planks);                 // chest, with a darker lid
  put(1.75, 2.5, 0.25, 0.75, 2, 2, B.Log);
  put(3.5, 4.5, 0.25, 0.75, 1, 4, B.StoneBrick);              // fireplace,
  put(3.75, 4.25, 0.5, 0.75, 1, 2, B.Air);                    // its opening,
  put(3.75, 4.25, 0.25, 0.75, 5, ridge + 2 - f, B.StoneBrick); // and its chimney, up through the roof
  table(7.25, 7.75, 0.75, 1.75);                              // desk,
  put(7.25, 7.5, 1, 1.25, 4, 4, B.Cloth);                     // the journal on it,
  put(6.75, 7, 1.25, 1.5, 1, 2, B.Planks);                    // and its stool

  return [
    { kind: 'bed', name: 'bed', pos: at(0.75, 4.75), radius: 1, state: { cells: cells(0.25, 1.25, 3.75, 5.75, 1, 3) } },
    { kind: 'table', name: 'table', pos: at(5.25, 3), radius: 0.75, state: { cells: cells(4.75, 5.75, 2.5, 3.5, 1, 3) } },
    { kind: 'chest', name: 'chest', pos: at(2.125, 0.5), radius: 0.5, state: { cells: cells(1.75, 2.5, 0.25, 0.75, 1, 2) } },
    { kind: 'fireplace', name: 'fireplace', pos: at(4, 0.5), radius: 0.75, state: { lit: false, cells: cells(3.5, 4.5, 0.25, 0.75, 1, ridge + 2 - f) } },
    { kind: 'desk', name: 'desk with the journal', pos: at(7.5, 1.25), radius: 0.5, state: { cells: cells(7.25, 7.75, 0.75, 1.75, 1, 4) } },
  ];
}

// ---------- garden and well ----------

/** Island seconds a starting crop was planted: long enough ago to be ripe on any day length (at most 86,400 s); finite, so it survives JSON. */
const PLANTED_LONG_AGO = -1e9;

/**
 * Raised beds of dirt in plank edging, `side` m square, with their north-west corners at `corners`.
 * The first `ripe` start with a ripe vegetable, so there is food from the start (Ruling CA); the
 * rest are empty for planting. Each bed carries its cells (`state.cells`, Task 4.4).
 */
export function stampGardenBeds(grid: VoxelGrid, corners: readonly XY[], side: number, ripe: number): ObjectSpec[] {
  return corners.map((b, index) => {
    const [i0, j0, n] = [lineX(grid, b.x), lineY(grid, b.y), Math.round(side / CELL)];
    const h = groundH(grid, b.x + side / 2, b.y + side / 2);
    const cells: number[] = [];
    for (let j = j0; j < j0 + n; j++) {
      for (let i = i0; i < i0 + n; i++) {
        const edge = i === i0 || j === j0 || i === i0 + n - 1 || j === j0 + n - 1;
        const k = groundK(grid, i, j) + 1;
        grid.set(i, j, k, edge ? B.Planks : B.Dirt);
        cells.push(grid.index(i, j, k));
      }
    }
    const state = index < ripe ? { crop: 'vegetable', plantedT: PLANTED_LONG_AGO, cells } : { cells };
    return { kind: 'garden_plot', name: 'garden plot', pos: { x: b.x + side / 2, y: b.y + side / 2, h }, radius: side / 2, state };
  });
}

/**
 * The Full island's garden: four beds 1.5 m square, two either side of the house path that runs
 * through it. Returns them north-west, north-east, south-west, south-east; the two north beds,
 * nearest the house, start ripe.
 */
export function stampGarden(grid: VoxelGrid, G: Rect): ObjectSpec[] {
  const SIDE = 1.5;
  return stampGardenBeds(grid, [
    { x: G.x0, y: G.y0 + 0.25 }, { x: G.x1 - SIDE, y: G.y0 + 0.25 },
    { x: G.x0, y: G.y1 - 0.25 - SIDE }, { x: G.x1 - SIDE, y: G.y1 - 0.25 - SIDE },
  ], SIDE, 2);
}

/**
 * A round stone-brick well 1.5 m across and 0.75 m high on the grid corner `at`, with water 0.5 m
 * below the ground in its shaft, two log posts and a little gable roof.
 */
export function stampWell(grid: VoxelGrid, at: XY): ObjectSpec {
  const c = snapCorner(grid, at);
  const [L, M] = [lineX(grid, c.x), lineY(grid, c.y)];
  const h = groundH(grid, c.x, c.y);
  const ring = columnsWithin(grid, c, 0.93);
  const base = Math.max(...ring.map(([i, j]) => groundK(grid, i, j)));
  for (const [i, j, d] of ring) {
    if (d < 0.3) {
      for (let k = base - 4; k <= base; k++) grid.set(i, j, k, k <= base - 2 ? B.Water : B.Air);
    } else {
      for (let k = groundK(grid, i, j) + 1; k <= base + 3; k++) grid.set(i, j, k, B.StoneBrick);
    }
  }
  box(grid, L - 3, L - 3, M - 1, M, base + 4, base + 7, B.Log);
  box(grid, L + 2, L + 2, M - 1, M, base + 4, base + 7, B.Log);
  box(grid, L - 4, L + 3, M - 2, M + 1, base + 8, base + 8, B.Roof);
  box(grid, L - 4, L + 3, M - 1, M, base + 9, base + 9, B.Roof);
  return { kind: 'well', name: 'well', pos: { ...c, h }, radius: 0.75, state: {} };
}

// ---------- beach ----------

const DIRS8: [number, number][] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];

/** A palm: a thin trunk 4–5.5 m tall that leans a little, under a crown of eight drooping fronds. It notes its cells (`state.cells`). */
export function stampPalm(grid: VoxelGrid, at: XY, rng: Rng): ObjectSpec {
  const laid = new TreeCells(grid);
  const [bi, bj] = [cellX(grid, at.x), cellY(grid, at.y)];
  const g = groundK(grid, bi, bj);
  const height = 16 + rng.int(0, 6);
  const [li, lj] = rng.pick(DIRS8);
  const bendFrom = Math.floor(height / 3);
  let [i, j] = [bi, bj];
  const top = g + height;
  for (let k = g + 1; k <= top; k++) {
    laid.set(i, j, k, B.Log);
    if (k - g > bendFrom && (k - g - bendFrom) % 4 === 0) {   // step over, keeping the trunk joined face to face
      if (li !== 0) laid.set((i += li), j, k, B.Log);
      if (lj !== 0) laid.set(i, (j += lj), k, B.Log);
    }
  }
  for (const [di, dj] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) laid.setIfAir(i + di, j + dj, top + 1, B.PalmLeaves);
  for (const [di, dj] of DIRS8) {
    const diagonal = di !== 0 && dj !== 0;
    const len = (diagonal ? 4 : 6) + rng.int(0, 1);           // about 1.5–1.75 m either way
    for (let s = 1; s <= len; s++) {
      const k = top + 1 - Math.floor(3 * (s / len) ** 2);
      laid.setIfAir(i + s * di, j + s * dj, k, B.PalmLeaves);
      if (diagonal) laid.setIfAir(i + s * di, j + (s - 1) * dj, k, B.PalmLeaves);
    }
  }
  return {
    kind: 'palm', name: 'palm tree', pos: { x: centreX(grid, bi), y: centreY(grid, bj), h: faceH(grid, g) }, radius: CELL / 2, state: { cells: laid.cells },
  };
}

/** A beach umbrella: a 2.75 m pole under a sloping canopy, striped red and white, about 1.75 m across. */
export function stampUmbrella(grid: VoxelGrid, at: XY): ObjectSpec {
  const [i, j] = [cellX(grid, at.x), cellY(grid, at.y)];
  const c = { x: centreX(grid, i), y: centreY(grid, j) };
  const g = groundK(grid, i, j);
  box(grid, i, i, j, j, g + 1, g + 11, B.Log);
  for (const [ci, cj, d] of columnsWithin(grid, c, 1.1)) {
    const k = d > 0.7 ? g + 10 : d > 0.35 ? g + 11 : g + 12;   // the rim is 2.25 m up
    const sector = Math.floor((Math.atan2(centreY(grid, cj) - c.y, centreX(grid, ci) - c.x) + Math.PI) / (Math.PI / 4));
    grid.set(ci, cj, k, d > 0 && sector % 2 === 1 ? B.Roof : B.Cloth);
  }
  return { kind: 'umbrella', name: 'beach umbrella', pos: { ...c, h: faceH(grid, g) }, radius: 1, state: {} };
}

/** A lounger 0.5 m wide and 1.75 m long, its back raised at the north end, centred on the grid line x = at.x. */
export function stampLounger(grid: VoxelGrid, at: XY): ObjectSpec {
  const [L, J] = [lineX(grid, at.x), cellY(grid, at.y)];
  const cols: [number, number, number][] = [];
  for (let j = J - 3; j <= J + 3; j++) for (const i of [L - 1, L]) cols.push([i, j, groundK(grid, i, j)]);
  const g = Math.max(...cols.map(([, , k]) => k));
  const seat = g + 2;
  for (const [i, j, k] of cols) {
    if (j === J - 3 || j === J + 3) box(grid, i, i, j, j, k + 1, seat - 1, B.Planks);   // legs
    grid.set(i, j, seat, B.Cloth);
    if (j <= J - 2) grid.set(i, j, seat + 1, B.Cloth);
    if (j === J - 3) grid.set(i, j, seat + 2, B.Cloth);
  }
  return { kind: 'lounger', name: 'beach lounger', pos: { x: grid.dims.x0 + L * CELL, y: centreY(grid, J), h: faceH(grid, g) }, radius: 1, state: {} };
}

const PIER_DECK_TOP = 0.75;

/**
 * A fishing pier that runs south from the beach, `P.from` to `P.to`: a plank deck with its top at
 * 0.75 m, on log posts every 2 m along both edges, two bollards at the far end, and steps up from
 * the sand.
 */
export function stampPier(grid: VoxelGrid, P: { from: XY; to: XY; width: number }): ObjectSpec {
  const [i0, i1] = [lineX(grid, P.from.x - P.width / 2), lineX(grid, P.from.x + P.width / 2) - 1];
  const [j0, j1] = [lineY(grid, P.from.y), lineY(grid, P.to.y) - 1];
  const deck = Math.round((PIER_DECK_TOP - grid.dims.h0) / CELL) - 1;
  box(grid, i0, i1, j0, j1, deck, deck, B.Planks);
  for (let j = j0 + 3; j <= j1; j += 8) {
    for (const i of [i0, i1]) box(grid, i, i, j, j, groundK(grid, i, j) + 1, deck - 1, B.Log);
  }
  for (const i of [i0, i1]) box(grid, i, i, j1, j1, deck + 1, deck + 2, B.Log);
  for (let s = 1; s <= 3; s++) {
    for (let j = j0 - 2 * s; j < j0 - 2 * s + 2; j++) {
      for (let i = i0; i <= i1; i++) box(grid, i, i, j, j, groundK(grid, i, j) + 1, deck - s, B.Planks);
    }
  }
  const pos = { x: (P.from.x + P.to.x) / 2, y: (P.from.y + P.to.y) / 2, h: PIER_DECK_TOP };
  return { kind: 'pier', name: 'pier', pos, radius: (P.to.y - P.from.y) / 2, state: {} };
}

/**
 * A lit campfire on the grid corner nearest `at`: logs inside a ring of stones, with two log seats
 * facing each other across it.
 */
export function stampCampfire(grid: VoxelGrid, at: XY, rng: Rng): ObjectSpec {
  const c = snapCorner(grid, at);
  const h = groundH(grid, c.x, c.y);
  for (const [i, j, d] of columnsWithin(grid, c, 0.85)) {
    if (d > 0.45) grid.set(i, j, groundK(grid, i, j) + 1, B.Stone);
  }
  const logsAlongX = rng.next() < 0.5;
  for (const [i, j] of logCells(grid, c, logsAlongX, 4)) setIfAir(grid, i, j, groundK(grid, i, j) + 1, B.Log);
  for (const [i, j] of logCells(grid, c, logsAlongX, 2)) setIfAir(grid, i, j, groundK(grid, i, j) + 1, B.Log);
  const seatsAlongX = rng.next() < 0.5;          // seats north and south of the fire, or east and west
  for (const side of [-1.75, 1.75]) {
    layLog(grid, seatsAlongX ? { x: c.x, y: c.y + side } : { x: c.x + side, y: c.y }, seatsAlongX, 6);
  }
  return { kind: 'campfire', name: 'campfire', pos: { ...c, h }, radius: 0.75, state: { lit: true } };
}

/**
 * A shallow pool dug into the sand on the grid corner nearest `at`, an ellipse of radii rx and ry:
 * sea water 0.5 m deep with its surface 0.25 m below the sand, inside a broken rim of rocks.
 */
export function stampTidePool(grid: VoxelGrid, at: XY, rx: number, ry: number, rng: Rng): ObjectSpec {
  const c = snapCorner(grid, at);
  const h = groundH(grid, c.x, c.y);
  const reach = Math.max(rx, ry) + 0.5;
  const rim = 1 + (1.5 * CELL) / Math.min(rx, ry);
  for (let j = cellY(grid, c.y - reach); j <= cellY(grid, c.y + reach); j++) {
    for (let i = cellX(grid, c.x - reach); i <= cellX(grid, c.x + reach); i++) {
      const e = Math.hypot((centreX(grid, i) - c.x) / rx, (centreY(grid, j) - c.y) / ry);
      const g = groundK(grid, i, j);
      if (e <= 1) {
        grid.set(i, j, g, B.Air);
        grid.set(i, j, g - 1, B.Water);
        grid.set(i, j, g - 2, B.Water);
      } else if (e <= rim && rng.next() < 0.75) {
        grid.set(i, j, g + 1, B.Rock);
      }
    }
  }
  return { kind: 'tide_pool', name: 'tide pool', pos: { ...c, h }, radius: Math.max(rx, ry), state: {} };
}

/** A rounded rock r m across on the grid corner nearest `at`. */
export function stampBoulder(grid: VoxelGrid, at: XY, r: number, rng: Rng): void {
  dome(grid, snapCorner(grid, at), r, 2 + rng.int(0, 2), B.Rock);
}

// ---------- mountain and stream ----------

/** A 3 m log flagpole in the cell containing `at`, flying a red and white striped flag 1 m long to the east. */
export function stampFlag(grid: VoxelGrid, at: XY): ObjectSpec {
  const [i, j] = [cellX(grid, at.x), cellY(grid, at.y)];
  const g = groundK(grid, i, j);
  const top = g + 12;
  box(grid, i, i, j, j, g + 1, top, B.Log);
  [B.Roof, B.Cloth, B.Roof].forEach((b, s) => box(grid, i + 1, i + 4, j, j, top - s, top - s, b));
  return { kind: 'flag', name: 'flag', pos: { x: centreX(grid, i), y: centreY(grid, j), h: faceH(grid, g) }, radius: CELL, state: {} };
}

/**
 * Ruling N: a plank footbridge `width` m wide at ground level where `path` crosses `stream`. Like
 * the track bridge, it spans the stream and 0.25 m of each bank, and the water under it is lowered
 * to leave a cell of air below the deck.
 */
export function stampFootbridge(grid: VoxelGrid, path: readonly XY[], width: number, stream: readonly XY[]): void {
  const xs = path.map((p) => p.x);
  const ys = path.map((p) => p.y);
  for (let j = cellY(grid, Math.min(...ys) - width); j <= cellY(grid, Math.max(...ys) + width); j++) {
    for (let i = cellX(grid, Math.min(...xs) - width); i <= cellX(grid, Math.max(...xs) + width); i++) {
      const [x, y] = [centreX(grid, i), centreY(grid, j)];
      if (polylineDist(x, y, path) > width / 2 || polylineDist(x, y, stream) > STREAM_HALF + CELL) continue;
      const top = grid.topAny(i, j);
      if (grid.get(i, j, top) === B.Water) {
        grid.set(i, j, top + 1, B.Planks);
        grid.set(i, j, top, B.Air);
        grid.set(i, j, top - 2, B.Water);
      } else {
        grid.set(i, j, top, B.Planks);
      }
    }
  }
}

// ---------- flowers ----------

/**
 * Flowers of mixed colours, each one cell above grass that has nothing on it or over it, on a share
 * `density(x, y)` of those cells.
 */
export function stampFlowers(grid: VoxelGrid, density: (x: number, y: number) => number, rng: Rng): void {
  // The voxels are read straight from the array: on the Big grid this scans a million columns.
  const { nx, ny, nh } = grid.dims;
  const { data } = grid;
  const slab = nx * ny;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const base = i + nx * j;
      let k = nh - 1;                                    // the highest solid cell (grid.topSolid)
      while (k >= 0 && !SOLID[data[base + slab * k]]) k--;
      if (k < 0 || data[base + slab * k] !== B.Grass || (k + 1 < nh && data[base + slab * (k + 1)] !== B.Air)) continue;
      if (rng.next() < density(centreX(grid, i), centreY(grid, j))) grid.set(i, j, k + 1, rng.pick(FLOWERS));
    }
  }
}

// ---------- notice board ----------

/**
 * A notice board: two log posts 1.5 m apart (2.25 m tall) holding a plank board from 1 m to 2 m up,
 * under a little roof strip, facing south. Centred on the grid corner nearest `at`.
 */
export function stampNoticeBoard(grid: VoxelGrid, at: XY): ObjectSpec {
  const c = snapCorner(grid, at);
  const [L, M] = [lineX(grid, c.x), lineY(grid, c.y)];
  const h = groundH(grid, c.x, c.y);
  const base = Math.max(...[L - 3, L + 2].map((i) => groundK(grid, i, M - 1)));
  box(grid, L - 3, L - 3, M - 1, M - 1, base + 1, base + 9, B.Log);
  box(grid, L + 2, L + 2, M - 1, M - 1, base + 1, base + 9, B.Log);
  box(grid, L - 2, L + 1, M - 1, M - 1, base + 5, base + 8, B.Planks);
  box(grid, L - 3, L + 2, M - 1, M - 1, base + 9, base + 9, B.Roof);
  return { kind: 'notice_board', name: 'notice board', pos: { ...c, h }, radius: 1, state: {} };
}

// ---------- optional places: market, onsen and port (Task 5.1) ----------

const AWNING_LEVEL = 10;                 // a stall's awning, 2.25–2.5 m up: clear of the 2 m nav headroom, like the jail bars
const COUNTER_LEVELS = 4;                // a counter 1 m high
const POOL_CELLS = 3;                    // an onsen pool 0.75 m deep
export const ONSEN_RIM = 0.5;            // the stone rim round an onsen pool
/** Ground an onsen never digs into: the mountain trail (Ruling CC), paths and the track. */
const KEEP_GROUND: number[] = [B.Gravel, B.Path, B.Track, B.TrackLine];

/** True when any cell of the column is part of a structure: a place never cuts one (Ruling EJ). */
function builtColumn(built: StructureGrid, i: number, j: number): boolean {
  for (let k = 0; k < built.dims.nh; k++) if (built.cells.has(built.index(i, j, k))) return true;
  return false;
}

/**
 * A dirt path along `path` (PATH_HALF either side of it, like the terrain's paths), laid on the grass only, so it never
 * covers the track, another path or a structure. Flowers on it go.
 */
export function layPath(grid: VoxelGrid, path: readonly XY[], half: number): void {
  const xs = path.map((p) => p.x);
  const ys = path.map((p) => p.y);
  for (let j = cellY(grid, Math.min(...ys) - half); j <= cellY(grid, Math.max(...ys) + half); j++) {
    for (let i = cellX(grid, Math.min(...xs) - half); i <= cellX(grid, Math.max(...xs) + half); i++) {
      if (polylineDist(centreX(grid, i), centreY(grid, j), path) > half) continue;
      const g = groundK(grid, i, j);
      if (grid.get(i, j, g) !== B.Grass) continue;
      grid.set(i, j, g, B.Path);
      if (FLOWERS.includes(grid.get(i, j, g + 1))) grid.set(i, j, g + 1, B.Air);
    }
  }
}

/**
 * The Full island's market stall: the market rectangle `market` levelled (its flowers cleared) through `ground`, then,
 * through `built`, a plank post at each corner of `stall` holding a flat cloth awning over it with a red trim, high
 * enough to walk under.
 */
export function stampMarketStall(ground: VoxelGrid, built: StructureGrid, market: Rect, stall: Rect): void {
  levelGround(ground, market);
  const [i0, i1, j0, j1] = [lineX(built, stall.x0), lineX(built, stall.x1) - 1, lineY(built, stall.y0), lineY(built, stall.y1) - 1];
  const f = groundK(built, lineX(built, (stall.x0 + stall.x1) / 2), lineY(built, (stall.y0 + stall.y1) / 2));
  for (const i of [i0, i1]) for (const j of [j0, j1]) box(built, i, i, j, j, f + 1, f + AWNING_LEVEL - 1, B.Planks);
  box(built, i0, i1, j0, j1, f + AWNING_LEVEL, f + AWNING_LEVEL, B.Cloth);
  for (let i = i0 + 1; i < i1; i++) for (const j of [j0, j1]) built.set(i, j, f + AWNING_LEVEL - 1, B.Roof);
  for (let j = j0 + 1; j < j1; j++) for (const i of [i0, i1]) built.set(i, j, f + AWNING_LEVEL - 1, B.Roof);
}

/** A plank counter 1 m high filling `r` on the floor (or the ground) under its middle. */
export function stampCounter(grid: VoxelGrid, r: Rect): ObjectSpec {
  const [i0, i1, j0, j1] = [lineX(grid, r.x0), lineX(grid, r.x1) - 1, lineY(grid, r.y0), lineY(grid, r.y1) - 1];
  const f = groundK(grid, lineX(grid, (r.x0 + r.x1) / 2), lineY(grid, (r.y0 + r.y1) / 2));
  box(grid, i0, i1, j0, j1, f + 1, f + COUNTER_LEVELS, B.Planks);
  const pos = { x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2, h: faceH(grid, f) };
  return { kind: 'market_counter', name: 'market counter', pos, radius: Math.max(r.x1 - r.x0, r.y1 - r.y0) / 2, state: {} };
}

/**
 * An onsen at `c`: a round pool r m across of hot water 0.75 m deep, its surface at the ground level of its middle,
 * on a stone-brick floor and inside a stone-brick rim ONSEN_RIM wide and 0.25 m high. The ground across it is levelled
 * through `ground` (a rise is cut, a dip filled with dirt); the floor and the rim go through `built`. A column of the
 * mountain trail, a path, the track or a structure is left as it is (Ruling CC: the trail's gravel wins; Ruling EJ).
 */
export function stampOnsen(ground: VoxelGrid, built: StructureGrid, c: XY, r: number): ObjectSpec {
  const base = groundK(ground, cellX(ground, c.x), cellY(ground, c.y));
  const R = r + ONSEN_RIM;
  for (let j = cellY(ground, c.y - R); j <= cellY(ground, c.y + R); j++) {
    for (let i = cellX(ground, c.x - R); i <= cellX(ground, c.x + R); i++) {
      const d = Math.hypot(centreX(ground, i) - c.x, centreY(ground, j) - c.y);
      const g = groundK(ground, i, j);
      if (d > R || KEEP_GROUND.includes(ground.get(i, j, g)) || builtColumn(built, i, j)) continue;
      for (let k = g + 1; k <= base; k++) ground.set(i, j, k, B.Dirt);
      for (let k = base + 1; k < ground.dims.nh; k++) if (ground.get(i, j, k) !== B.Air) ground.set(i, j, k, B.Air);
      if (d <= r) {
        built.set(i, j, base - POOL_CELLS, B.StoneBrick);
        for (let k = base - POOL_CELLS + 1; k <= base; k++) ground.set(i, j, k, B.HotWater);
      } else {
        built.set(i, j, base, B.StoneBrick);
        built.set(i, j, base + 1, B.StoneBrick);
      }
    }
  }
  return { kind: 'onsen_pool', name: 'onsen pool', pos: { x: c.x, y: c.y, h: faceH(ground, base) }, radius: r, state: {} };
}

/**
 * A dock over `D` running out to sea: a plank deck with its top at 0.75 m like the pier's, on log posts every 2 m along
 * both long edges. It fills only empty cells, so where the beach is as high as the deck the sand (or a path) carries on.
 */
export function stampDock(grid: VoxelGrid, D: Rect): void {
  const [i0, i1, j0, j1] = [lineX(grid, D.x0), lineX(grid, D.x1) - 1, lineY(grid, D.y0), lineY(grid, D.y1) - 1];
  const deck = Math.round((PIER_DECK_TOP - grid.dims.h0) / CELL) - 1;
  for (let i = i0 + 3; i <= i1; i += 8) {
    for (const j of [j0, j1]) for (let k = groundK(grid, i, j) + 1; k < deck; k++) setIfAir(grid, i, j, k, B.Log);
  }
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) setIfAir(grid, i, j, deck, B.Planks);
}
