import { B, BLOCKS } from '../../../shared/blocks';
import { CELL, type VoxelGrid } from '../../../sim/voxels';

/** Chunks are CHUNK × CHUNK columns, each the grid's full height. */
export const CHUNK = 32;

export interface MeshData { positions: Float32Array; normals: Float32Array; colors: Float32Array; indices: Uint32Array }

/**
 * How a chunk is meshed (Task 5.8). `zoneOf`: the roof zone of a cell (−1 for none, `roofCut.zoneOf`); each column's zone
 * runs from some layer up to the top of the grid, so the mesher reads it a column at a time. `hidden` (Task 5.9): grid cells
 * meshed as air (a chest's, drawn as a mesh of its own), so the floor under them and their neighbours' faces show.
 */
export interface MeshOptions { zoneOf?: (i: number, j: number, k: number) => number; hidden?: ReadonlySet<number> }

// Lookup tables by block id.
const OPAQUE = new Uint8Array(256);
const LIQUID = new Uint8Array(256);
for (const b of BLOCKS) {
  OPAQUE[b.id] = b.solid ? 1 : 0;
  LIQUID[b.id] = b.liquid ? 1 : 0;
}

/**
 * The six faces in three.js axes (X = i east, Y = k up, Z = j south): the neighbour step in grid
 * cells, the normal, the four corners counter-clockwise seen from outside, and the face shade.
 */
export interface Face { di: number; dj: number; dk: number; n: [number, number, number]; corners: number[]; shade: number }
export const FACES: readonly Face[] = [
  { di: 1, dj: 0, dk: 0, n: [1, 0, 0], corners: [1, 0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1], shade: 0.8 },
  { di: -1, dj: 0, dk: 0, n: [-1, 0, 0], corners: [0, 0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0], shade: 0.8 },
  { di: 0, dj: 0, dk: 1, n: [0, 1, 0], corners: [0, 1, 0, 0, 1, 1, 1, 1, 1, 1, 1, 0], shade: 1.0 },
  { di: 0, dj: 0, dk: -1, n: [0, -1, 0], corners: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1], shade: 0.5 },
  { di: 0, dj: 1, dk: 0, n: [0, 0, 1], corners: [0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1], shade: 0.7 },
  { di: 0, dj: -1, dk: 0, n: [0, 0, -1], corners: [0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0], shade: 0.7 },
];
/** The index of the bottom face in FACES. */
export const BOTTOM = 3;

/**
 * Ambient occlusion (Task 8.0e): how much light reaches a face's corner, by how many of the three blocks round it in front
 * of the face are solid (both sides, or 3 − the count). Level 3 is the open corner; level 0 an inside corner. Each is a
 * brightness factor on the block's colour.
 */
export const AO_LEVELS: readonly [number, number, number, number] = [0.57, 0.73, 0.87, 1];

/**
 * For each face and each of its four corners: the three cells in front of the face that shade that corner, as
 * [di, dj, dk] steps from the block (the two sides, then the diagonal), in grid axes (i east, j south, k up).
 */
const AO_STEPS: number[][][] = FACES.map((f) => {
  const normal = [f.di, f.dj, f.dk];
  // Corners are given as (x, y, z) = (i, k, j) offsets in 0..1; the tangent axes are the two the normal doesn't use.
  const axes = [0, 1, 2].filter((a) => normal[a] === 0);                       // grid axes: 0 = i, 1 = j, 2 = k
  const steps: number[][] = [];
  for (let q = 0; q < 4; q++) {
    const c = f.corners.slice(q * 3, q * 3 + 3);
    const grid = [c[0], c[2], c[1]];                                           // (x, y, z) → (i, j, k)
    const side = (a: number): number[] => { const s = [...normal]; s[a] += grid[a] === 1 ? 1 : -1; return s; };
    const s1 = side(axes[0]), s2 = side(axes[1]);
    const diag = [...normal];
    diag[axes[0]] = s1[axes[0]];
    diag[axes[1]] = s2[axes[1]];
    steps.push([...s1, ...s2, ...diag]);
  }
  return steps;
});

/**
 * Colour variation (Task 8.0e): each block's colour steps in lightness by up to ±`amp` from a hash of its cell and a
 * gentle patch of its column, so a meadow or a beach is never one flat colour. Natural ground varies most; snow, the track
 * and dressed stone least. Every step stays within ±6 %, so labels keep their contrast over the island.
 */
const TINTS = 13;
const MID = (TINTS - 1) / 2;
const AMP = new Float32Array(256).fill(0.04);
for (const [b, amp] of [
  [B.Grass, 0.06], [B.Dirt, 0.06], [B.Leaves, 0.06], [B.PalmLeaves, 0.06], [B.Bush, 0.06],
  [B.Sand, 0.045], [B.Stone, 0.05], [B.Rock, 0.05], [B.CaveRock, 0.05], [B.Gravel, 0.05],
  [B.Snow, 0.02], [B.Track, 0.03], [B.TrackLine, 0.02], [B.Path, 0.04], [B.StoneBrick, 0.03], [B.Cloth, 0.03],
  [B.Water, 0.03], [B.HotWater, 0.03],
  // Task 5.10: a roof's own variation is smaller, so with its tile rows (COURSE.roofStep) it still stays within ±6 %.
  [B.Roof, 0.025],
] as const) AMP[b] = amp;

/**
 * Courses (Task 5.10), so a wall reads as planks and a roof as rows of tiles: the side faces of Planks are `darken`
 * darker on every second pair of rows (layer k with floor(k / rows) odd); the top faces of Roof cells are `roofStep`
 * lighter and darker by turns, row by row (layer k even, odd). Every other face, and every other block, is as it was.
 */
export const COURSE = { rows: 2, darken: 0.1, roofStep: 0.03 };

const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

/** One block id's entries in a colour table: [face][tint][ao][rgb]. */
const ENTRY = 6 * TINTS * 4 * 3;

/**
 * Linear vertex colours for ids 0…count−1, [block][face][tint][ao][rgb], so the hot loop never calls pow(). Shading is
 * applied in sRGB; `gainOf` scales an id's every face (a course's shade, Task 5.10). Ids with the same colour, variation
 * and gain share one computed entry.
 */
function colourTable(count: number, colourOf: (id: number) => number, ampOf: (id: number) => number, gainOf: (id: number) => number = () => 1): Float32Array {
  const t = new Float32Array(count * ENTRY);
  const done = new Map<string, number>();
  for (let id = 0; id < count; id++) {
    const hex = colourOf(id), amp = ampOf(id), gain = gainOf(id);
    const key = `${hex}:${amp}:${gain}`;
    const same = done.get(key);
    if (same !== undefined) { t.copyWithin(id * ENTRY, same * ENTRY, (same + 1) * ENTRY); continue; }
    done.set(key, id);
    const rgb = [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((c) => c / 255);
    for (let f = 0; f < 6; f++) {
      for (let s = 0; s < TINTS; s++) {
        for (let a = 0; a < 4; a++) {
          const k = FACES[f].shade * (1 + ((s - MID) / MID) * amp) * gain * AO_LEVELS[a];
          const o = id * ENTRY + ((f * TINTS + s) * 4 + a) * 3;
          for (let c = 0; c < 3; c++) t[o + c] = srgbToLinear(Math.min(1, rgb[c] * k));
        }
      }
    }
  }
  return t;
}
// Every id a grid byte can hold (an unknown one shows magenta, one shared entry), then the courses' shades (Task 5.10):
// a plank on a darker course, and a roof tile on a lighter and on a darker row.
const PLANK_COURSE = 256, ROOF_LIGHT = 257, ROOF_DARK = 258;
const COURSE_OF: Record<number, [block: number, gain: number]> = {
  [PLANK_COURSE]: [B.Planks, 1 - COURSE.darken], [ROOF_LIGHT]: [B.Roof, 1 + COURSE.roofStep], [ROOF_DARK]: [B.Roof, 1 - COURSE.roofStep],
};
const COLOURS = colourTable(259, (id) => BLOCKS[COURSE_OF[id]?.[0] ?? id]?.color ?? 0xff00ff, (id) => AMP[COURSE_OF[id]?.[0] ?? id],
  (id) => COURSE_OF[id]?.[1] ?? 1);
const at = (b: number, f: number, tint: number, ao: number): number => (((b * 6 + f) * TINTS + tint) * 4 + ao) * 3;
/** The index of the top face in FACES. */
const TOP = 2;
/**
 * The colour id each face of each block is drawn with on a layer, by layer k mod 2 × COURSE.rows: [face × 256 + block].
 * The block's own id but for the courses (Task 5.10).
 */
const FACE_IDS: Uint16Array[] = Array.from({ length: 2 * COURSE.rows }, (_, v) => {
  const ids = new Uint16Array(6 * 256);
  for (let f = 0; f < 6; f++) for (let b = 0; b < 256; b++) ids[f * 256 + b] = b;
  if (Math.floor(v / COURSE.rows) % 2 === 1) for (const f of [0, 1, 4, 5]) ids[f * 256 + B.Planks] = PLANK_COURSE;
  ids[TOP * 256 + B.Roof] = v % 2 === 0 ? ROOF_LIGHT : ROOF_DARK;
  return ids;
});
/** The face colour ids of layer k. */
const faceIds = (k: number): Uint16Array => FACE_IDS[k % (2 * COURSE.rows)];

// A flower's parts (Task 8.0e: a head of four petals round a centre, a leaf on the stem). Original colours.
const STEM_COLOUR = 0x4f8a3a;
const STEM = colourTable(1, () => STEM_COLOUR, () => 0.04);                         // read at id 0
const CENTRE = colourTable(2, (n) => (n === 1 ? 0xd9822b : 0xf3c64a), () => 0.03);   // 0 gold, 1 orange (a yellow flower's)

/** A hash of a grid cell (and an optional salt, so each use gets its own pattern), the same on every run. */
export function cellHash(i: number, j: number, k: number, salt = 0): number {
  let h = Math.imul(i, 73856093) ^ Math.imul(j, 19349663) ^ Math.imul(k, 83492791) ^ Math.imul(salt, 2654435761);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

/** A value from −1 to 1 for a lattice point of the patch noise. */
const lattice = (i: number, j: number): number => (cellHash(i, j, 977) % 2001) / 1000 - 1;
/** Patches about 3 m across (12 cells): smooth value noise over the columns. */
const PATCH = 12;
function patchAt(i: number, j: number): number {
  const fi = i / PATCH, fj = j / PATCH;
  const i0 = Math.floor(fi), j0 = Math.floor(fj);
  const u = fi - i0, v = fj - j0;
  const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
  const a = lattice(i0, j0) + (lattice(i0 + 1, j0) - lattice(i0, j0)) * su;
  const b = lattice(i0, j0 + 1) + (lattice(i0 + 1, j0 + 1) - lattice(i0, j0 + 1)) * su;
  return a + (b - a) * sv;
}

/** The tint step of a cell: mostly its own, partly its patch. */
function tintOf(i: number, j: number, k: number, patch: number): number {
  const own = (cellHash(i, j, k) % 2001) / 1000 - 1;
  return Math.round((own * 0.6 + patch * 0.4 + 1) * MID);
}

/**
 * The grid read four cells at a time, so a chunk's row of 32 cells that is all air (most of the sky over the island) is
 * skipped with eight reads instead of 32. Null when the data can't be read that way: a row shorter than a chunk, a grid
 * `nx` cells wide that isn't a multiple of four (its rows wouldn't start on a whole word), or unaligned data. Then every
 * cell is visited.
 */
export function airRows(data: Uint8Array, rowLength: number, nx: number): Uint32Array | null {
  if (rowLength !== CHUNK || nx % 4 !== 0 || data.byteOffset % 4 !== 0 || data.byteLength % 4 !== 0) return null;
  return new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4);
}

/** True when the 32 cells from `cell` (a multiple of 4: see airRows) are all air. */
export function rowIsAir(rows: Uint32Array, cell: number): boolean {
  const w = cell >> 2;
  return (rows[w] | rows[w + 1] | rows[w + 2] | rows[w + 3] | rows[w + 4] | rows[w + 5] | rows[w + 6] | rows[w + 7]) === 0;
}

/** A growable vertex buffer, reused between calls; `take()` returns trimmed copies. */
class Builder {
  pos = new Float32Array(3 * 4096);
  nrm = new Float32Array(3 * 4096);
  col = new Float32Array(3 * 4096);
  idx = new Uint32Array(6 * 1024);
  /** Each vertex's roof zone (the roof mesh only: `zoneQuad`). */
  zone = new Float32Array(4096);
  verts = 0;
  inds = 0;

  reset(): void { this.verts = 0; this.inds = 0; }

  private grow(): void {
    const g = (a: Float32Array<ArrayBuffer>): Float32Array<ArrayBuffer> => { const b = new Float32Array(a.length * 2); b.set(a); return b; };
    this.pos = g(this.pos); this.nrm = g(this.nrm); this.col = g(this.col); this.zone = g(this.zone);
    const idx = new Uint32Array(this.idx.length * 2);
    idx.set(this.idx);
    this.idx = idx;
  }

  /**
   * One quad: corner offsets scaled by (sx, sy, sz) from (x, y, z), each corner coloured from `table` at its own offset
   * (c0…c3). With `flip` it is split along its other diagonal (corners 1–3 instead of 0–2).
   */
  quad(f: Face, x: number, y: number, z: number, sx: number, sy: number, sz: number, table: Float32Array,
    c0: number, c1 = c0, c2 = c0, c3 = c0, flip = false): void {
    if ((this.verts + 4) * 3 > this.pos.length || this.inds + 6 > this.idx.length) this.grow();
    const v = this.verts;
    let o = v * 3;
    const cs = f.corners;
    for (let q = 0; q < 4; q++, o += 3) {
      this.pos[o] = x + cs[q * 3] * sx;
      this.pos[o + 1] = y + cs[q * 3 + 1] * sy;
      this.pos[o + 2] = z + cs[q * 3 + 2] * sz;
      this.nrm[o] = f.n[0]; this.nrm[o + 1] = f.n[1]; this.nrm[o + 2] = f.n[2];
      const c = q === 0 ? c0 : q === 1 ? c1 : q === 2 ? c2 : c3;
      this.col[o] = table[c]; this.col[o + 1] = table[c + 1]; this.col[o + 2] = table[c + 2];
    }
    const ix = this.idx;
    let n = this.inds;
    if (flip) {
      ix[n++] = v + 1; ix[n++] = v + 2; ix[n++] = v + 3;
      ix[n++] = v + 1; ix[n++] = v + 3; ix[n++] = v;
    } else {
      ix[n++] = v; ix[n++] = v + 1; ix[n++] = v + 2;
      ix[n++] = v; ix[n++] = v + 2; ix[n++] = v + 3;
    }
    this.inds = n;
    this.verts = v + 4;
  }

  /** A small box without its bottom face (it sits on something), one colour per face from `table`. */
  box(x: number, y: number, z: number, sx: number, sy: number, sz: number, table: Float32Array, b: number, tint: number): void {
    for (let f = 0; f < 6; f++) if (f !== BOTTOM) this.quad(FACES[f], x, y, z, sx, sy, sz, table, at(b, f, tint, 3));
  }

  /** Gives the quad just added the roof zone `z`. */
  zoneQuad(z: number): void { this.zone.fill(z, this.verts - 4, this.verts); }

  take(): MeshData {
    const n = this.verts * 3;
    return {
      positions: this.pos.slice(0, n), normals: this.nrm.slice(0, n),
      colors: this.col.slice(0, n), indices: this.idx.slice(0, this.inds),
    };
  }
}

const opaqueOut = new Builder();
const waterOut = new Builder();
const roofOut = new Builder();

/**
 * The roof zone of every column of the chunk [i0, i1) × [j0, j1) and the ring of columns round it (the faces and shading
 * read one cell across), with the layer each starts at: `zoneOf` once at the top of each column, then a binary search down
 * a zoned one. Null when none of them has a zone, so the chunk is meshed exactly as without zones.
 */
function columnZones(zoneOf: NonNullable<MeshOptions['zoneOf']>, i0: number, i1: number, j0: number, j1: number, nh: number) {
  const w = i1 - i0 + 2, h = j1 - j0 + 2;
  const zone = new Int8Array(w * h).fill(-1), from = new Int16Array(w * h);
  let any = false;
  for (let dj = 0; dj < h; dj++) {
    for (let di = 0; di < w; di++) {
      const i = i0 - 1 + di, j = j0 - 1 + dj;
      const z = zoneOf(i, j, nh - 1);
      if (z < 0) continue;
      let lo = 0, hi = nh - 1;                                  // the lowest layer of the zone: zoneOf(i, j, hi) is z
      while (lo < hi) { const mid = (lo + hi) >> 1; if (zoneOf(i, j, mid) === z) hi = mid; else lo = mid + 1; }
      zone[dj * w + di] = z;
      from[dj * w + di] = hi;
      any = true;
    }
  }
  if (!any) return null;
  let lowest = nh;
  for (let c = 0; c < zone.length; c++) if (zone[c] >= 0) lowest = Math.min(lowest, from[c]);
  return {
    /** No cell below this layer has a zone. */
    lowest,
    at: (i: number, j: number, k: number): number => {
      const c = (j - j0 + 1) * w + (i - i0 + 1);
      return k >= from[c] ? zone[c] : -1;
    },
  };
}

type ColumnZones = NonNullable<ReturnType<typeof columnZones>>;

/**
 * A flower: a thin stem and a head of petals in a cross round a raised centre, all inside its cell (no bottom faces; they
 * sit on the ground). The petals take the block's colour; the centre is gold (orange on a yellow flower).
 */
function plant(out: Builder, b: number, x: number, y: number, z: number, tint: number): void {
  // Petal arms 0.66 of the cell across and 0.16 thick, so a meadow still reads from the default camera's distance.
  const stemW = CELL * 0.14, petal = CELL * 0.22, head = y + CELL * 0.42;
  const at0 = (w: number): number => (CELL - w) / 2;
  out.box(x + at0(stemW), y, z + at0(stemW), stemW, CELL * 0.46, stemW, STEM, 0, tint);
  out.box(x + at0(3 * petal), head, z + at0(petal), 3 * petal, CELL * 0.16, petal, COLOURS, b, tint);
  out.box(x + at0(petal), head, z + at0(3 * petal), petal, CELL * 0.16, 3 * petal, COLOURS, b, tint);
  out.box(x + at0(petal), head + CELL * 0.04, z + at0(petal), petal, CELL * 0.16, petal, CENTRE, b === B.FlowerYellow ? 1 : 0, tint);
}

/**
 * Task 5.9: writes Air into the hidden cells of the chunk [i0, i1) × [j0, j1) and the ring round it (the faces and shading
 * read one cell across), and returns how to put them back, or null when none is in reach. Both mesh loops then read them
 * as air with no check of their own, so the island meshes at its old speed.
 */
function hideCells(grid: VoxelGrid, hidden: ReadonlySet<number> | undefined, i0: number, i1: number, j0: number, j1: number): (() => void) | null {
  if (!hidden?.size) return null;
  const { nx, ny } = grid.dims;
  const data = grid.data;
  const saved: number[] = [];
  for (const cell of hidden) {
    if (!Number.isInteger(cell) || cell < 0 || cell >= data.length) continue;
    const i = cell % nx, j = Math.floor(cell / nx) % ny;
    if (i < i0 - 1 || i > i1 || j < j0 - 1 || j > j1) continue;
    saved.push(cell, data[cell]);
    data[cell] = B.Air;
  }
  if (!saved.length) return null;
  return () => { for (let n = saved.length - 2; n >= 0; n -= 2) data[saved[n]] = saved[n + 1]; };
}

/** The cells of a chunk being meshed, as its zoned layers read them (Task 5.8). */
interface ChunkScan {
  data: Uint8Array; nx: number; ny: number; nh: number; x0: number; y0: number; h0: number;
  i0: number; i1: number; j0: number; j1: number; patch: Float32Array; rows: Uint32Array | null;
}

/**
 * One layer `k` of a chunk with a roof zone in reach (Task 5.8): the faces of solid cells in a zone go to the roof mesh with
 * their zone. A cell hides a face of a cell in zone `cz` (and shades its corners) when it is solid and in no zone or in
 * `cz`: to every other cell a zone's cells are air. Kept apart from `meshChunk`'s loop, so the rest of the island meshes
 * at its old speed (a closure there over a cell's zone made every cell slower).
 */
function meshZonedLayer(c: ChunkScan, k: number, zones: ColumnZones): void {
  const { data, nx, ny, nh, x0, y0, h0, i0, i1, j0, j1, patch, rows } = c;
  const slab = nx * ny;
  const ao = [0, 0, 0, 0];
  const ids = faceIds(k);
  const hides = (i: number, j: number, kk: number, cz: number): number => {
    if (i < 0 || i >= nx || j < 0 || j >= ny || kk < 0 || kk >= nh || OPAQUE[data[i + nx * j + slab * kk]] === 0) return 0;
    const nz = zones.at(i, j, kk);
    return nz < 0 || nz === cz ? 1 : 0;
  };
  for (let j = j0; j < j1; j++) {
    let cell = i0 + nx * j + slab * k;
    if (rows && rowIsAir(rows, cell)) continue;
    for (let i = i0; i < i1; i++, cell++) {
      const b = data[cell];
      if (b === B.Air) continue;
      const x = x0 + i * CELL, y = h0 + k * CELL, z = y0 + j * CELL;
      const tint = tintOf(i, j, k, patch[(j - j0) * CHUNK + (i - i0)]);
      const solid = OPAQUE[b] === 1;
      if (!solid && LIQUID[b] === 0) { plant(opaqueOut, b, x, y, z, tint); continue; }
      const cz = solid ? zones.at(i, j, k) : -1;
      const out = cz >= 0 ? roofOut : opaqueOut;
      for (let f = 0; f < 6; f++) {
        const F = FACES[f];
        const ni = i + F.di, nj = j + F.dj, nk = k + F.dk;
        if (nk < 0) continue;
        const n = ni < 0 || ni >= nx || nj < 0 || nj >= ny || nk >= nh ? B.Air : data[ni + nx * nj + slab * nk];
        if (solid) {
          if (hides(ni, nj, nk, cz)) continue;
          const steps = AO_STEPS[f];
          for (let q = 0; q < 4; q++) {
            const s = steps[q];
            const s1 = hides(i + s[0], j + s[1], k + s[2], cz), s2 = hides(i + s[3], j + s[4], k + s[5], cz);
            ao[q] = s1 && s2 ? 0 : 3 - s1 - s2 - hides(i + s[6], j + s[7], k + s[8], cz);
          }
          const base = ((ids[f * 256 + b] * 6 + f) * TINTS + tint) * 4 * 3;
          out.quad(F, x, y, z, CELL, CELL, CELL, COLOURS,
            base + ao[0] * 3, base + ao[1] * 3, base + ao[2] * 3, base + ao[3] * 3, ao[1] + ao[3] > ao[0] + ao[2]);
          if (cz >= 0) roofOut.zoneQuad(cz);
        } else if (n === B.Air) {
          waterOut.quad(F, x, y, z, CELL, CELL, CELL, COLOURS, at(b, f, tint, 3));
        }
      }
    }
  }
}

/**
 * Meshes the chunk of columns [cx·32, cx·32+32) × [cy·32, cy·32+32). Solid blocks show a face
 * wherever the neighbour is not solid, across chunk borders too; liquids show a face only against
 * Air. The grid's floor is never seen from below. Positions are world metres in three.js axes.
 * Each corner of a solid face is shaded by the blocks round it (ambient occlusion, which reads the
 * neighbouring chunks too: an edit must remesh the diagonal neighbours as well).
 *
 * Task 5.8: with `opts.zoneOf`, the faces of solid cells in a roof zone go to `roof`, each vertex with its zone, so a
 * roof can fade while its walls stay. To every other cell a zone's cells are air (for its faces and its shading), so the
 * walls' tops are drawn, lit as open sky, and a roof's edit never changes `opaque`; a roof cell is hidden only by cells of
 * its own zone and cells in none (`meshZonedLayer`). Without `zoneOf` (or with no zone in reach), `opaque` is exactly as
 * before and `roof` empty.
 *
 * Task 5.9: with `opts.hidden`, those cells are meshed as air (`hideCells`); the grid is as it was once the call returns.
 */
export function meshChunk(grid: VoxelGrid, cx: number, cy: number, opts: MeshOptions = {}): { opaque: MeshData; water: MeshData; roof: MeshData & { zone: Float32Array } } {
  const i0 = cx * CHUNK, j0 = cy * CHUNK;
  const restore = hideCells(grid, opts.hidden, i0, Math.min(i0 + CHUNK, grid.dims.nx), j0, Math.min(j0 + CHUNK, grid.dims.ny));
  try {
    return meshCells(grid, cx, cy, opts);
  } finally {
    restore?.();
  }
}

/** `meshChunk`'s meshing, of the grid as it stands. */
function meshCells(grid: VoxelGrid, cx: number, cy: number, opts: MeshOptions): { opaque: MeshData; water: MeshData; roof: MeshData & { zone: Float32Array } } {
  const { nx, ny, nh, x0, y0, h0 } = grid.dims;
  const data = grid.data;
  const slab = nx * ny;
  const i0 = cx * CHUNK, j0 = cy * CHUNK;
  const i1 = Math.min(i0 + CHUNK, nx), j1 = Math.min(j0 + CHUNK, ny);
  opaqueOut.reset();
  waterOut.reset();
  roofOut.reset();
  const zones = opts.zoneOf ? columnZones(opts.zoneOf, i0, i1, j0, j1, nh) : null;

  const patch = new Float32Array(CHUNK * CHUNK);
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) patch[(j - j0) * CHUNK + (i - i0)] = patchAt(i, j);
  /** 1 when the cell at (i, j, k) is a solid block; outside the grid is open. */
  const solidAt = (i: number, j: number, k: number): number =>
    (i < 0 || i >= nx || j < 0 || j >= ny || k < 0 || k >= nh ? 0 : OPAQUE[data[i + nx * j + slab * k]]);
  // The same three cells as flat index steps, for blocks away from the grid's edges (no bounds to check).
  const aoOff = AO_STEPS.map((steps) => steps.map((s) => [0, 3, 6].map((o) => s[o] + nx * s[o + 1] + slab * s[o + 2])));
  const ao = [0, 0, 0, 0];
  const rows = airRows(data, i1 - i0, nx);
  const scan: ChunkScan = { data, nx, ny, nh, x0, y0, h0, i0, i1, j0, j1, patch, rows };

  for (let k = 0; k < nh; k++) {
    // A layer with a roof zone in reach (its cells' faces and shading look one cell up at most) is meshed apart.
    if (zones && k >= zones.lowest - 1) { meshZonedLayer(scan, k, zones); continue; }
    const ids = faceIds(k);
    for (let j = j0; j < j1; j++) {
      let cell = i0 + nx * j + slab * k;
      if (rows && rowIsAir(rows, cell)) continue;
      for (let i = i0; i < i1; i++, cell++) {
        const b = data[cell];
        if (b === B.Air) continue;
        const x = x0 + i * CELL, y = h0 + k * CELL, z = y0 + j * CELL;
        const tint = tintOf(i, j, k, patch[(j - j0) * CHUNK + (i - i0)]);
        const solid = OPAQUE[b] === 1;
        if (!solid && LIQUID[b] === 0) { plant(opaqueOut, b, x, y, z, tint); continue; }
        const inside = i > 0 && i < nx - 1 && j > 0 && j < ny - 1 && k > 0 && k < nh - 1;
        for (let f = 0; f < 6; f++) {
          const F = FACES[f];
          const ni = i + F.di, nj = j + F.dj, nk = k + F.dk;
          if (nk < 0) continue;                                   // under the grid floor: never visible
          const n = ni < 0 || ni >= nx || nj < 0 || nj >= ny || nk >= nh ? B.Air : data[ni + nx * nj + slab * nk];
          if (solid) {
            if (OPAQUE[n] === 1) continue;
            if (inside) {
              const offs = aoOff[f];
              for (let q = 0; q < 4; q++) {
                const o = offs[q];
                const s1 = OPAQUE[data[cell + o[0]]], s2 = OPAQUE[data[cell + o[1]]];
                ao[q] = s1 && s2 ? 0 : 3 - s1 - s2 - OPAQUE[data[cell + o[2]]];
              }
            } else {
              const steps = AO_STEPS[f];
              for (let q = 0; q < 4; q++) {
                const s = steps[q];
                const s1 = solidAt(i + s[0], j + s[1], k + s[2]), s2 = solidAt(i + s[3], j + s[4], k + s[5]);
                ao[q] = s1 && s2 ? 0 : 3 - s1 - s2 - solidAt(i + s[6], j + s[7], k + s[8]);
              }
            }
            const base = ((ids[f * 256 + b] * 6 + f) * TINTS + tint) * 4 * 3;
            opaqueOut.quad(F, x, y, z, CELL, CELL, CELL, COLOURS,
              base + ao[0] * 3, base + ao[1] * 3, base + ao[2] * 3, base + ao[3] * 3, ao[1] + ao[3] > ao[0] + ao[2]);
          } else if (n === B.Air) {
            waterOut.quad(F, x, y, z, CELL, CELL, CELL, COLOURS, at(b, f, tint, 3));
          }
        }
      }
    }
  }
  return { opaque: opaqueOut.take(), water: waterOut.take(), roof: { ...roofOut.take(), zone: roofOut.zone.slice(0, roofOut.verts) } };
}
