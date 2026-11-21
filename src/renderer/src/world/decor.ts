import { B, BLOCKS } from '../../../shared/blocks';
import { CELL, type VoxelGrid } from '../../../sim/voxels';
import { CHUNK, airRows, cellHash, rowIsAir } from './mesher';

/**
 * Small decorations drawn over the voxels (Task 8.0e, spec §14.4, Ruling FB): grass tufts, leaves hanging under the
 * canopies, frames round windows and doors with a sill under each window, and an edge along the eaves and gable ends of
 * a roof. They come from the grid alone, with a hash of each cell, so the same island always gets the very same ones,
 * and they follow every edit (a chunk's are worked out again when it is remeshed). They are pictures only: nothing here
 * is a block, so world generation, the sim and its hashes never see them.
 *
 * Task 5.10, still from the grid alone (so on every building, old runs' and agents' own too): a pane of glass in every
 * window, a roof's eaves overhang its walls with barge boards on its gable ends, and a dark cap runs along its ridge.
 * The kinds after those are a generated building's own pieces (`buildingDecor`), then (Task 5.11) the props of the
 * places and the town's buildings (`placeProps`).
 */
export type DecorKind = 'tuft' | 'leaf' | 'trim' | 'sill' | 'eave' | 'glass' | 'ridge'
  | 'footing' | 'post' | 'band' | 'shutter' | 'chimney' | 'cap'
  | 'awning' | 'stall' | 'goods' | 'board' | 'lantern' | 'fence' | 'bollard' | 'lamp' | 'crate' | 'cupola' | 'bell';

/** One decoration: a box (or, for a tuft, a little clump of blades filling the box), in three.js metres. */
export interface Decor {
  kind: DecorKind;
  /** The box's centre (x east, y up, z south). */
  x: number; y: number; z: number;
  /** The box's size along x, y and z. */
  sx: number; sy: number; sz: number;
  /** Quarter turns about the vertical (tufts only; boxes are never turned). */
  turn: number;
  /** sRGB 0xRRGGBB. */
  colour: number;
  /**
   * A sloped box (Task 5.12 fix round 1: the market's awning): its top and bottom rise `rise` metres from its end towards
   * −`along` to its end towards +`along`, its sides upright (a sheared box). `sy` is the whole height it spans: it is
   * sy − |rise| thick. None: a plain box.
   */
  slope?: { along: 'x' | 'z'; rise: number };
}

/** How many grass cells in a thousand get a tuft, and canopy cells in a thousand a hanging leaf. */
const TUFT_PER_MILLE = 45;
const LEAF_PER_MILLE = 300;
/** Lighter and yellower greens than the grass block, so a tuft reads against it. Original palette. */
const TUFT_GREENS = [0x7dbb52, 0x89c25b, 0x6ea944, 0x93c565, 0x78b04c];
const WOOD_TRIM = 0x5b3a22;
const STONE_TRIM = 0xc9c3b6;
const EAVE = 0x5e3b24;
/** How far a frame stands proud of the wall on each side, a sill sticks out, and an eave reaches past the roof (metres). */
const TRIM_PROUD = 0.035, SILL_OUT = 0.08, EAVE_OUT = 0.1;
const TRIM_THICK = 0.05;
/** The widest opening framed (cells across) and the tallest (cells up): a door is 4 × 9. */
const MAX_ACROSS = 6, MAX_UP = 12;
/** Task 5.10: a window's pane, pale and 0.04 m thick, in the middle of the wall. */
const GLASS = 0xbcd9e6, GLASS_THICK = 0.04;
/**
 * Task 5.10, a real roof's edges (a roof cell lying on a wall): along its eaves an overhang reaching `out` past the wall,
 * `thick` thick, from `drop` under the eaves' row; on its gable ends a barge board on each roof cell, standing `out` proud
 * and reaching `over` past its step below and above. A piece facing something solid across open air (the house next
 * door, 0.25 m away on the Full island) keeps GAP_KEEP short of the middle of the gap.
 */
const OVERHANG = { out: 0.3, thick: 0.12, drop: 0.03 };
const BARGE = { out: 0.06, over: 0.03 };
const GAP_KEEP = 0.01;
/**
 * The tallest body drawn, standing or walking, in metres: a taller agent (8.5/8 of a medium one, about 1.97 m with its hair)
 * in a hat stands 2.16 m and walks to 2.18 m (housekeeping part 2; Task 5.10's fix round 1 took a medium agent, 1.85 m). Its
 * hat's crown and its hair are about 0.6 m wide.
 */
export const TALLEST_BODY = 2.2;
/**
 * Task 5.10: the room a body needs under an overhang. On the 0.25 m grid an eave's underside stands 1.72, 1.97 or 2.22 m
 * over the ground beside it, so the tallest body takes the overhangs 1.97 m up too (a medium agent cleared them).
 */
const HEADROOM = TALLEST_BODY;
/**
 * Fix round 1: how far from an overhang's or a board's face (cells) a head 0.6 m wide can stand and still reach it, out
 * from the face and along it either side: its walk-map cell's middle is within 0.3 m of the piece, and the cell is 0.5 m
 * wide. And the air a body needs over the block it stands on (cells): the walk map's 1.75 m.
 */
const HEAD_OUT = 4, HEAD_ALONG = 3, STAND_CLEAR = 7;
/** Task 5.10: the ridge's cap, a dark tile `thick` thick over the roof's top row, reaching `over` past its steps' edges. */
const RIDGE = 0x5c2a20;
const CAP = { thick: 0.06, over: 0.03 };

const SOLID = new Uint8Array(256);
for (const b of BLOCKS) SOLID[b.id] = b.solid ? 1 : 0;
/** The blocks walls are built of, which get frames round their openings. */
const WALL = new Uint8Array(256);
WALL[B.Planks] = 1;
WALL[B.StoneBrick] = 1;
const CANOPY = new Uint8Array(256);
CANOPY[B.Leaves] = 1;
CANOPY[B.PalmLeaves] = 1;
CANOPY[B.Bush] = 1;

/**
 * How far (cells, across the ground) a block's change can reach another block's look: a frame looks along its wall to the
 * opening's far side (MAX_ACROSS), and a face's shading at its neighbours (1).
 */
export const EDIT_REACH = Math.max(1, MAX_ACROSS);

/**
 * The chunks [cx, cy] to mesh and decorate again when the block in column (i, j) changes: every chunk within EDIT_REACH
 * cells of it, so a window's frame in the next chunk follows when its far side is filled in (Task 8.0e fix round 1).
 */
export function chunksTouchedBy(i: number, j: number, nx: number, ny: number): [number, number][] {
  const span = (a: number, n: number): number[] => {
    const lo = Math.floor(Math.max(0, a - EDIT_REACH) / CHUNK), hi = Math.floor(Math.min(n - 1, a + EDIT_REACH) / CHUNK);
    return Array.from({ length: hi - lo + 1 }, (_, d) => lo + d);
  };
  return span(i, nx).flatMap((cx) => span(j, ny).map((cy): [number, number] => [cx, cy]));
}

/** Grid steps along the axes: 0 = i (east), 1 = j (south), 2 = k (up). */
const STEP: [number, number, number][] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
/** The four ways across the ground. */
const SIDES: readonly [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1]];

/**
 * The decorations of the chunk of columns [cx·32, cx·32+32) × [cy·32, cy·32+32): each belongs to the chunk of the block
 * it grows on, hangs from or frames, though it may reach over the chunk's edge.
 */
export function decorChunk(grid: VoxelGrid, cx: number, cy: number): Decor[] {
  const { nx, ny, nh, x0, y0, h0 } = grid.dims;
  const data = grid.data;
  const slab = nx * ny;
  const i0 = cx * CHUNK, j0 = cy * CHUNK;
  const i1 = Math.min(i0 + CHUNK, nx), j1 = Math.min(j0 + CHUNK, ny);
  const out: Decor[] = [];
  const get = (i: number, j: number, k: number): number =>
    (i < 0 || i >= nx || j < 0 || j >= ny || k < 0 || k >= nh ? B.Air : data[i + nx * j + slab * k]);
  const solid = (i: number, j: number, k: number): boolean => SOLID[get(i, j, k)] === 1;
  /** Air on both sides of (i, j, k) across axis n: a gap that goes right through a wall. */
  const through = (i: number, j: number, k: number, n: number): boolean => {
    const [a, b, c] = STEP[n];
    return !solid(i + a, j + b, k + c) && !solid(i - a, j - b, k - c);
  };
  /** A wall block one cell thick across axis n (open on both sides), not a post. */
  const thinWall = (i: number, j: number, k: number, n: number): boolean =>
    WALL[get(i, j, k)] === 1 && through(i, j, k, n) && !through(i, j, k, 1 - n);
  /** A box from grid-cell corner (gi, gj, gk) with size (si, sj, sk) in cells, as a decoration in metres. */
  const box = (kind: DecorKind, gi: number, gj: number, gk: number, si: number, sj: number, sk: number, colour: number, turn = 0): Decor => ({
    kind, turn, colour,
    x: x0 + (gi + si / 2) * CELL, y: h0 + (gk + sk / 2) * CELL, z: y0 + (gj + sj / 2) * CELL,
    sx: si * CELL, sy: sk * CELL, sz: sj * CELL,
  });

  const rows = airRows(data, i1 - i0, nx);
  for (let k = 0; k < nh; k++) {
    for (let j = j0; j < j1; j++) {
      let cell = i0 + nx * j + slab * k;
      if (rows && rowIsAir(rows, cell)) continue;
      for (let i = i0; i < i1; i++, cell++) {
        const b = data[cell];
        if (b === B.Grass) {
          if (get(i, j, k + 1) !== B.Air) continue;
          const h = cellHash(i, j, k, 1);
          if (h % 1000 >= TUFT_PER_MILLE) continue;
          const w = 0.6 + ((h >>> 10) % 5) * 0.05, tall = 0.4 + ((h >>> 13) % 5) * 0.08;     // in cells
          const off = (n: number) => ((n % 7) / 6) * (1 - w);
          out.push(box('tuft', i + off(h >>> 16), j + off(h >>> 19), k + 1, w, w, tall, TUFT_GREENS[(h >>> 22) % TUFT_GREENS.length], (h >>> 25) & 1));
        } else if (CANOPY[b] === 1) {
          if (get(i, j, k - 1) !== B.Air) continue;
          const h = cellHash(i, j, k, 2);
          if (h % 1000 >= LEAF_PER_MILLE) continue;
          const qi = (h >>> 10) & 1, qj = (h >>> 11) & 1, drop = 0.3 + ((h >>> 12) % 3) * 0.1;
          out.push(box('leaf', i + qi * 0.5, j + qj * 0.5, k - drop, 0.5, 0.5, drop, BLOCKS[b].color));
        } else if (WALL[b] === 1) {
          frames(i, j, k, b);
        } else if (b === B.Roof) {
          eaves(i, j, k);
          ridge(i, j, k);
        }
      }
    }
  }
  return out;

  /** Frames on the faces of the wall block (i, j, k) that border an opening right through its wall. */
  function frames(i: number, j: number, k: number, b: number): void {
    const n = thinWall(i, j, k, 1) ? 1 : thinWall(i, j, k, 0) ? 0 : -1;       // the axis the wall is thin across
    if (n < 0) return;
    const t = 1 - n;                                                             // the wall runs along this axis
    const colour = b === B.StoneBrick ? STONE_TRIM : WOOD_TRIM;
    for (const [axis, sign] of [[t, 1], [t, -1], [2, 1], [2, -1]] as const) {
      const [a, c, e] = STEP[axis];
      const oi = i + a * sign, oj = j + c * sign, ok = k + e * sign;            // the cell next to the wall block
      if (get(oi, oj, ok) !== B.Air || !through(oi, oj, ok, n)) continue;
      if (!acrossTo(oi, oj, ok, axis, sign, n)) continue;
      // The piece lies in the opening's cell, against the wall block, and stands proud of the wall on both faces.
      const lo = [oi, oj, ok], size = [1, 1, 1];
      const thick = TRIM_THICK / CELL;
      size[axis] = thick;
      if (sign < 0) lo[axis] = lo[axis] + 1 - thick;                             // against the block's far side
      const proud = (axis === 2 && sign > 0 ? SILL_OUT : TRIM_PROUD) / CELL;
      size[n] = 1 + 2 * proud;
      lo[n] -= proud;
      out.push(box(axis === 2 && sign > 0 ? 'sill' : 'trim', lo[0], lo[1], lo[2], size[0], size[1], size[2], colour));
      if (axis === 2 && sign > 0) pane(oi, oj, ok, n, t);
    }
  }

  /**
   * Task 5.10: the pane of glass of the window opening whose bottom row starts at (oi, oj, ok) (a cell over a wall block,
   * going through the wall across axis n), put once, by its first cell along the wall (axis t): the opening's whole width
   * and height, in the middle of the wall. None unless wall closes it along the wall and above.
   */
  function pane(oi: number, oj: number, ok: number, n: number, t: number): void {
    const [a, c] = STEP[t];
    if (!thinWall(oi - a, oj - c, ok, n)) return;                              // not the opening's first cell
    const open = (i: number, j: number, k: number): boolean => get(i, j, k) === B.Air && through(i, j, k, n);
    let w = 0, h = 0;
    while (w < MAX_ACROSS && open(oi + a * w, oj + c * w, ok)) w++;
    while (h < MAX_UP && open(oi, oj, ok + h)) h++;
    if (!w || !h || !thinWall(oi + a * w, oj + c * w, ok, n) || WALL[get(oi, oj, ok + h)] !== 1) return;
    const lo = [oi, oj, ok], size = [1, 1, h];
    size[t] = w;
    size[n] = GLASS_THICK / CELL;
    lo[n] += (1 - size[n]) / 2;
    out.push(box('glass', lo[0], lo[1], lo[2], size[0], size[1], size[2], GLASS));
  }

  /**
   * True when, going from the opening's cell (oi, oj, ok) on along `axis`, the gap stays right through the wall until it
   * meets the opening's other side: another wall block of the same wall across (for the sides and above a sill), or
   * anything solid below a top (a floor or a sill).
   */
  function acrossTo(oi: number, oj: number, ok: number, axis: number, sign: number, n: number): boolean {
    const [a, c, e] = STEP[axis];
    const max = axis === 2 && sign < 0 ? MAX_UP : MAX_ACROSS;
    for (let s = 0; s < max; s++) {
      const i = oi + a * sign * s, j = oj + c * sign * s, k = ok + e * sign * s;
      const there = get(i, j, k);
      if (there === B.Air) { if (!through(i, j, k, n)) return false; continue; }
      if (axis === 2 && sign < 0) return SOLID[there] === 1;                    // down from a top: a floor or a sill
      return thinWall(i, j, k, n);
    }
    return false;
  }

  /**
   * An edge on each outer face of the roof block (i, j, k) that sits on a wall (or roof) with open air beyond it. Task
   * 5.10: on a roof cell lying on a wall, an eave's face (the roof rises inward from it) gets an overhang and a gable end's
   * face (the roof steps up or down along it) a barge board; any other edge (a flat roof's, the well's) stays as it was.
   */
  function eaves(i: number, j: number, k: number): void {
    const below = get(i, j, k - 1);
    if (WALL[below] !== 1 && below !== B.Roof) return;
    // A roof block under a block one stands on (a plank, a log, stone) is no roof's edge: a book on a library shelf, under the
    // shelf's plank (housekeeping part 2: its 0.1 m edge met a head in the aisle). A roof or a toadstool's spots over it don't count.
    const over = BLOCKS[get(i, j, k + 1)];
    if (over.solid && !over.overhead) return;
    for (const [di, dj] of SIDES) {
      if (!openBeside(i, j, k, di, dj)) continue;
      const shape = WALL[below] === 1 ? edgeShape(i, j, k, di, dj) : 'edge';
      // Fix round 1: where the ground outside stands within a body's height of it, an eave gets no overhang and a gable end
      // no barge board.
      if (shape !== 'edge' && lowHeadroom(i, j, k, di, dj)) continue;
      if (shape === 'eave') {
        // Along the face, the overhang runs on under the barge board of a gable end beside it, closing the corner.
        let a0 = 0, a1 = 1;
        for (const s of [-1, 1]) {
          const [ti, tj] = [Math.abs(dj) * s, Math.abs(di) * s];
          if (!openBeside(i, j, k, ti, tj) || edgeShape(i, j, k, ti, tj) !== 'gable' || lowHeadroom(i, j, k, ti, tj)) continue;
          const board = Math.max(0, reachOut(i, j, k, ti, tj, BARGE.out)) / CELL;
          if (s < 0) a0 -= board; else a1 += board;
        }
        const reach = reachOut(i, j, k, di, dj, OVERHANG.out);
        outward('eave', i, j, k, di, dj, reach, a0, a1, -OVERHANG.drop, OVERHANG.thick, EAVE);
      } else if (shape === 'gable') {
        outward('eave', i, j, k, di, dj, reachOut(i, j, k, di, dj, BARGE.out), 0, 1, -BARGE.over, CELL + 2 * BARGE.over, EAVE);
      } else {
        outward('eave', i, j, k, di, dj, EAVE_OUT, 0, 1, -0.03, 0.1, EAVE);
      }
    }
  }

  /** Open air beside the block (i, j, k) towards (di, dj), on its layer and the one below: room for an edge. */
  function openBeside(i: number, j: number, k: number, di: number, dj: number): boolean {
    return get(i + di, j + dj, k) === B.Air && get(i + di, j + dj, k - 1) === B.Air;
  }

  /**
   * What the face of the roof cell (i, j, k) towards (di, dj) is (Task 5.10): an eave when a roof cell lies a layer up one
   * or two cells inward (the roof rises from it), a gable end's when one lies a layer up or down one or two cells along
   * the face (the roof steps along it), else a plain edge.
   */
  function edgeShape(i: number, j: number, k: number, di: number, dj: number): 'eave' | 'gable' | 'edge' {
    for (const s of [1, 2]) if (get(i - di * s, j - dj * s, k + 1) === B.Roof) return 'eave';
    const [ti, tj] = [Math.abs(dj), Math.abs(di)];
    for (const s of [1, 2, -1, -2]) for (const dk of [1, -1]) if (get(i + ti * s, j + tj * s, k + dk) === B.Roof) return 'gable';
    return 'edge';
  }

  /**
   * How far a piece on the face of (i, j, k) towards (di, dj) may reach out (metres): `want`, or GAP_KEEP short of the
   * middle of the open air it faces, when something solid stands within three cells on its layer, the one under it or the
   * one over it. Zero or less: no room.
   */
  function reachOut(i: number, j: number, k: number, di: number, dj: number, want: number): number {
    for (let s = 1; s <= 3; s++) {
      const a = i + di * s, b = j + dj * s;
      if (solid(a, b, k - 1) || solid(a, b, k) || solid(a, b, k + 1)) return Math.min(want, ((s - 1) * CELL) / 2 - GAP_KEEP);
    }
    return want;
  }

  /**
   * True when someone can stand less than HEADROOM under the face of the roof cell (i, j, k) towards (di, dj) (a house on
   * a slope): that face then gets no overhang or barge board at all (fix round 1). A head is up to 0.6 m wide (a hat),
   * round the middle of a walk-map cell (0.5 m) that can be as little as a cell out from the wall, so it reaches back to
   * the wall's face and meets any piece out from it there (the old 0.24 m overhang, and the old 0.1 m edge too). The heads
   * that can reach the piece stand on the columns up to HEAD_OUT cells out from the face and HEAD_ALONG cells either side
   * of it along the wall; one stands on a column's highest block under the piece that has a body's room of air over it
   * (STAND_CLEAR). A wall or a roof reaching up to the piece's level (the house next door) shuts off the columns beyond it.
   */
  function lowHeadroom(i: number, j: number, k: number, di: number, dj: number): boolean {
    const under = k * CELL - OVERHANG.drop;
    const lowest = k - 1 - Math.ceil(HEADROOM / CELL);
    const [ti, tj] = [Math.abs(dj), Math.abs(di)];
    for (let t = -HEAD_ALONG; t <= HEAD_ALONG; t++) {
      for (let s = 1; s <= HEAD_OUT; s++) {
        const a = i + di * s + ti * t, b = j + dj * s + tj * t;
        let kk = k - 1;
        while (kk >= lowest && !solid(a, b, kk)) kk--;
        if (kk < lowest) continue;                                   // nothing to stand on within a body's height of it
        if (!roomOver(a, b, kk)) { if (kk >= k - 2) break; continue; }
        if (under - (kk + 1) * CELL < HEADROOM) return true;
      }
    }
    return false;
  }

  /** A body's room of air (STAND_CLEAR cells) over the block (a, b, kk): someone can stand on it. */
  function roomOver(a: number, b: number, kk: number): boolean {
    for (let n = 1; n <= STAND_CLEAR; n++) if (solid(a, b, kk + n)) return false;
    return true;
  }

  /**
   * A piece on the face of the roof cell (i, j, k) towards (di, dj): `reach` metres out from it, from a0 to a1 cells along
   * it, and from `from` metres over the cell's floor, `tall` metres tall. Nothing when there is no room.
   */
  function outward(kind: DecorKind, i: number, j: number, k: number, di: number, dj: number, reach: number,
    a0: number, a1: number, from: number, tall: number, colour: number): void {
    if (reach <= 0) return;
    const r = reach / CELL;
    const gi = di > 0 ? i + 1 : di < 0 ? i - r : i + a0;
    const gj = dj > 0 ? j + 1 : dj < 0 ? j - r : j + a0;
    out.push(box(kind, gi, gj, k + from / CELL, di !== 0 ? r : a1 - a0, dj !== 0 ? r : a1 - a0, tall / CELL, colour));
  }

  /**
   * Task 5.10: the cap on a cell of a roof's ridge: a roof cell with nothing over it, no roof cell a layer up within two
   * cells (the top row), and a way down the roof's steps from it to a row lying on a wall (a real roof: not a toadstool's
   * cap, a flat roof or the well's). It reaches over the edge of each step down beside it.
   */
  function ridge(i: number, j: number, k: number): void {
    if (solid(i, j, k + 1)) return;
    for (const [di, dj] of SIDES) for (const s of [1, 2]) if (get(i + di * s, j + dj * s, k + 1) === B.Roof) return;
    if (!SIDES.some(([di, dj]) => downToWall(i, j, k, di, dj))) return;
    const lo = [i, j, k + 1], size = [1, 1, CAP.thick / CELL];
    const over = CAP.over / CELL;
    for (const [di, dj] of SIDES) {
      if (get(i + di, j + dj, k) !== B.Air || get(i + di, j + dj, k - 1) !== B.Roof) continue;
      const axis = di !== 0 ? 0 : 1;
      size[axis] += over;
      if (di + dj < 0) lo[axis] -= over;
    }
    out.push(box('ridge', lo[0], lo[1], lo[2], size[0], size[1], size[2], RIDGE));
  }

  /** True when, going from the roof cell (i, j, k) towards (di, dj), the roof steps down at least once to a row lying on a wall. */
  function downToWall(i: number, j: number, k: number, di: number, dj: number): boolean {
    let [ci, cj, ck] = [i, j, k];
    for (let n = 0; n < 64; n++) {
      if (get(ci, cj, ck) === B.Roof) {
        if (ck < k && WALL[get(ci, cj, ck - 1)] === 1) return true;
        ci += di;
        cj += dj;
      } else if (get(ci, cj, ck - 1) === B.Roof) {
        ck--;
      } else {
        return false;
      }
    }
    return false;
  }
}
