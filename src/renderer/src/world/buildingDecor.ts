import { B, isSolid } from '../../../shared/blocks';
import { colorOfAgent } from '../../../shared/config';
import type { WorldObject } from '../../../shared/entities';
import { CELL, type VoxelGrid } from '../../../sim/voxels';
import { WALL_CELLS } from '../../../sim/worldgen/structures';
import { AGENT_COLOURS } from './agentColours';
import { WALL_TOP_M, type Building } from './buildings';
import type { Decor, DecorKind } from './decor';

/**
 * How a generated building's own pieces look (Task 5.10), in metres and sRGB:
 * - `footing`: stone round the outside of the walls, from the floor's underside to `above` over the floor, `proud` out;
 * - `post`: a corner post `size` square, `proud` out on both faces, from the floor to the walls' top;
 * - `band`: dark wood round the walls' top, `tall` tall, under the eaves;
 * - `shutter`: one beside each side of a window, `wide` wide and as tall as the window, `thick` out from the wall, in the
 *   home owner's colour, else `colour`;
 * - `chimney` (homes only): stone, `size` square, from the roof up to `over` over the ridge, on the ridge line `inset` in
 *   from the gable end farthest from the door, under a dark cap `capTall` tall reaching `capOut` past it.
 */
export const BUILT = {
  footing: { colour: 0x8d8f96, above: 0.3, proud: 0.06 },
  post: { colour: 0x4a3020, size: 0.3, proud: 0.05 },
  band: { colour: 0x4a3020, tall: 0.15, proud: 0.04 },
  shutter: { colour: 0x6b4a2e, wide: 0.3, thick: 0.04 },
  chimney: { colour: 0x8d8f96, size: 0.5, over: 0.6, inset: 0.75, sink: 0.05, cap: 0x3a3a3f, capTall: 0.08, capOut: 0.04 },
};
/** How far over the walls' top a post reaches, so it covers the wall's top face at its corner instead of meeting it. */
const POST_OVER = 0.01;
/** How many layers over the walls' top a roof is looked for (a 16 m hall's roof rises 9). */
const ROOF_LAYERS = 40;

type Side = Building['door']['side'];
/** A wall of a building: its cells along it (`at`), the way out of it, and which map axis runs along it. */
interface Wall { side: Side; out: [number, number]; alongX: boolean; n: number; at(a: number, k: number): [number, number, number] }

/**
 * The pieces that make a generated building look built (Task 5.10): a stone footing round the outside of its walls with a
 * gap at the door, a post at each corner, a dark band round the walls' top, shutters beside its windows, and on a home a
 * chimney, unless the building already has stone standing out of its roof (the Full cabin's own chimney). `owner` is the
 * colour of whoever lives there now (sRGB, from the live home objects: `BuildingLooks.colour`), or null for nobody.
 *
 * They are drawn from the grid as it stands, so a piece goes with the wall under it: a post with a corner that is smashed
 * through, the footing where a wall's foot is gone, a shutter beside a window whose wall is broken, the chimney with the
 * roof. Pictures only, never a block; none stands in a doorway or where a body walks.
 */
export function buildingDecor(grid: Pick<VoxelGrid, 'dims' | 'get' | 'surfaceH'>, b: Building, owner: number | null): Decor[] {
  const { nx, ny, nh, x0: gx, y0: gy, h0 } = grid.dims;
  const { x0, x1, y0, y1 } = b.area;
  const [i0, i1] = [Math.round((x0 - gx) / CELL), Math.round((x1 - gx) / CELL) - 1];
  const [j0, j1] = [Math.round((y0 - gy) / CELL), Math.round((y1 - gy) / CELL) - 1];
  const f = Math.round((b.floorH - h0) / CELL) - 1;                       // the floor's layer: the walls stand on it
  const top = b.floorH + WALL_TOP_M;
  const get = (i: number, j: number, k: number): number => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nh ? B.Air : grid.get(i, j, k));
  const solid = (c: [number, number, number]): boolean => isSolid(get(...c));
  const wallBlock = (c: [number, number, number]): boolean => { const v = get(...c); return v === B.Planks || v === B.StoneBrick; };
  const out: Decor[] = [];
  /** A box from metre corners (x, y up, z south). */
  const box = (kind: DecorKind, xa: number, xb: number, ya: number, yb: number, za: number, zb: number, colour: number): void => {
    out.push({ kind, x: (xa + xb) / 2, y: (ya + yb) / 2, z: (za + zb) / 2, sx: xb - xa, sy: yb - ya, sz: zb - za, turn: 0, colour });
  };

  const walls: Wall[] = [
    { side: 'north', out: [0, -1], alongX: true, n: i1 - i0 + 1, at: (a, k) => [i0 + a, j0, k] },
    { side: 'south', out: [0, 1], alongX: true, n: i1 - i0 + 1, at: (a, k) => [i0 + a, j1, k] },
    { side: 'west', out: [-1, 0], alongX: false, n: j1 - j0 + 1, at: (a, k) => [i0, j0 + a, k] },
    { side: 'east', out: [1, 0], alongX: false, n: j1 - j0 + 1, at: (a, k) => [i1, j0 + a, k] },
  ];
  /** Where cell a along a wall starts (metres along it). */
  const along = (w: Wall, a: number): number => (w.alongX ? x0 : y0) + a * CELL;
  /** A box against a wall's outside, from `pa` to `pb` metres along it, `proud` out, from height ya to yb. */
  const against = (kind: DecorKind, w: Wall, pa: number, pb: number, proud: number, ya: number, yb: number, colour: number): void => {
    const face = w.side === 'north' ? y0 : w.side === 'south' ? y1 : w.side === 'west' ? x0 : x1;
    const [oa, ob] = w.out[0] + w.out[1] < 0 ? [face - proud, face] : [face, face + proud];
    if (w.alongX) box(kind, pa, pb, ya, yb, oa, ob, colour);
    else box(kind, oa, ob, ya, yb, pa, pb, colour);
  };
  /**
   * The runs of cells along a wall where `keep(a)` holds, as metre spans; a north or south wall's runs that reach its
   * corners go on `proud` past them, round the corner (the west and east walls' stop at the corners, so none overlap).
   */
  const runs = (w: Wall, keep: (a: number) => boolean, proud: number): [number, number][] => {
    const spans: [number, number][] = [];
    for (let a = 0; a < w.n; a++) {
      if (!keep(a)) continue;
      let e = a;
      while (e + 1 < w.n && keep(e + 1)) e++;
      const round = w.alongX ? proud : 0;
      spans.push([along(w, a) - (a === 0 ? round : 0), along(w, e + 1) + (e === w.n - 1 ? round : 0)]);
      a = e;
    }
    return spans;
  };

  // The footing: under each run of wall whose foot stands, but never across the door.
  const door = b.door.side === 'north' || b.door.side === 'south' ? b.door.x : b.door.y;
  for (const w of walls) {
    const clear = (a: number): boolean => w.side !== b.door.side || along(w, a + 1) <= door - 0.5 + 1e-6 || along(w, a) >= door + 0.5 - 1e-6;
    for (const [pa, pb] of runs(w, (a) => solid(w.at(a, f + 1)) && clear(a), BUILT.footing.proud)) {
      against('footing', w, pa, pb, BUILT.footing.proud, b.floorH - CELL, b.floorH + BUILT.footing.above, BUILT.footing.colour);
    }
  }

  // The corner posts, where the corner stands whole from the floor to the walls' top.
  const { size, proud } = BUILT.post;
  for (const [i, j, east, south] of [[i0, j0, false, false], [i1, j0, true, false], [i0, j1, false, true], [i1, j1, true, true]] as const) {
    let whole = true;
    for (let k = f + 1; k <= f + WALL_CELLS && whole; k++) whole = solid([i, j, k]);
    if (!whole) continue;
    const xa = east ? x1 - CELL : x0 - proud, za = south ? y1 - CELL : y0 - proud;
    box('post', xa, xa + size, b.floorH, top + POST_OVER, za, za + size, BUILT.post.colour);
  }

  // The band round the walls' top, under each run of wall whose top layer stands.
  for (const w of walls) {
    for (const [pa, pb] of runs(w, (a) => solid(w.at(a, f + WALL_CELLS)), BUILT.band.proud)) {
      against('band', w, pa, pb, BUILT.band.proud, top - BUILT.band.tall, top, BUILT.band.colour);
    }
  }

  // Shutters: a window is an opening whose bottom row lies on a wall block over the floor; one shutter each side of it
  // where the wall beside it stands (two cells, clear of the corner post) as high as the window.
  const shutterColour = owner ?? BUILT.shutter.colour;
  for (const w of walls) {
    for (let k = f + 2; k <= f + WALL_CELLS; k++) {
      const sill = (a: number): boolean => get(...w.at(a, k)) === B.Air && wallBlock(w.at(a, k - 1));
      for (let a = 0; a < w.n; a++) {
        if (!sill(a)) continue;
        let e = a;
        while (e + 1 < w.n && sill(e + 1)) e++;
        let h = 0;
        while (k + h <= f + WALL_CELLS && get(...w.at(a, k + h)) === B.Air) h++;
        const wallBeside = (c: number): boolean => c > 0 && c < w.n - 1 && Array.from({ length: h }, (_, d) => k + d).every((kk) => wallBlock(w.at(c, kk)));
        const ya = h0 + k * CELL, yb = ya + h * CELL;
        if (wallBeside(a - 1) && wallBeside(a - 2)) against('shutter', w, along(w, a) - BUILT.shutter.wide, along(w, a), BUILT.shutter.thick, ya, yb, shutterColour);
        if (wallBeside(e + 1) && wallBeside(e + 2)) against('shutter', w, along(w, e + 1), along(w, e + 1) + BUILT.shutter.wide, BUILT.shutter.thick, ya, yb, shutterColour);
        a = e;
      }
    }
  }

  if (b.home !== null) chimney();
  return out;

  /**
   * A home's chimney: on the ridge line, BUILT.chimney.inset in from the gable end farthest from the door (on a tie, as
   * when the door is in the middle of an eaves wall, the east or the south one), standing on the roof there. None when
   * the building already has stone standing out of its roof, or when the roof under it is gone.
   */
  function chimney(): void {
    let ridgeTop = -Infinity;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        let last: number = B.Air, lastK = -1;
        for (let k = f + WALL_CELLS + 1; k <= Math.min(nh - 1, f + WALL_CELLS + ROOF_LAYERS); k++) {
          const v = get(i, j, k);
          if (v !== B.Air) { last = v; lastK = k; }
        }
        if (last === B.StoneBrick) return;                                    // its own chimney through the roof
        if (last === B.Roof) ridgeTop = Math.max(ridgeTop, h0 + (lastK + 1) * CELL);
      }
    }
    if (ridgeTop === -Infinity) return;
    const c = BUILT.chimney;
    const ridgeX = x1 - x0 >= y1 - y0;
    const [lo, hi, d] = ridgeX ? [x0, x1, b.door.x] : [y0, y1, b.door.y];
    const end = d - lo > hi - d ? lo + c.inset : hi - c.inset;
    const [cx, cz] = ridgeX ? [end, (y0 + y1) / 2] : [(x0 + x1) / 2, end];
    // The roof under it: each of its columns topped by a roof cell; it stands on the lowest of them.
    let foot = Infinity;
    for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const x = cx + (dx * c.size) / 4, z = cz + (dz * c.size) / 4;
      const surface = grid.surfaceH(x, z);
      const [i, j] = [Math.floor((x - gx) / CELL), Math.floor((z - gy) / CELL)];
      if (get(i, j, Math.round((surface - h0) / CELL) - 1) !== B.Roof) return;
      foot = Math.min(foot, surface);
    }
    const capAt = ridgeTop + c.over - c.capTall, half = c.size / 2, capHalf = half + c.capOut;
    box('chimney', cx - half, cx + half, foot - c.sink, capAt, cz - half, cz + half, c.colour);
    box('cap', cx - capHalf, cx + capHalf, capAt, ridgeTop + c.over, cz - capHalf, cz + capHalf, c.cap);
  }
}

/** How far round a building an edited block can change its pieces (metres): its walls and roof, and a little more. */
const EDIT_NEAR = 2 * CELL;

/**
 * Which buildings' pieces to work out again as the world changes (Task 5.10). The view's buildings come from the
 * generated island, where no home has an owner, so the owners are taken from the live home objects instead: `note` keeps
 * them and says which buildings changed hands; `near` says which buildings an edited block can change.
 */
export class BuildingLooks {
  private readonly owners = new Map<number, string | null>();

  constructor(private readonly buildings: readonly Building[]) {}

  /** Keeps the owners of the homes among `objects`; returns the ids of the buildings whose home changed hands. */
  note(objects: readonly WorldObject[]): string[] {
    const changed = new Set<number>();
    for (const o of objects) {
      if (o.kind !== 'home' || typeof o.state.slot !== 'number') continue;
      const owner = typeof o.state.owner === 'string' ? o.state.owner : null;
      if ((this.owners.get(o.state.slot) ?? null) !== owner) changed.add(o.state.slot);
      this.owners.set(o.state.slot, owner);
    }
    return this.buildings.filter((b) => b.home !== null && changed.has(b.home)).map((b) => b.id);
  }

  /** The colour of whoever lives in a building now (sRGB), or null for nobody (and for a building that is no home). */
  colour(b: Building): number | null {
    const owner = b.home === null ? null : this.owners.get(b.home) ?? null;
    return owner ? AGENT_COLOURS[colorOfAgent(owner)] : null;
  }

  /** The ids of the buildings whose pieces a block changed in the column at (x, y) (map metres) can change. */
  near(x: number, y: number): string[] {
    return this.buildings.filter((b) => x >= b.area.x0 - EDIT_NEAR && x <= b.area.x1 + EDIT_NEAR && y >= b.area.y0 - EDIT_NEAR && y <= b.area.y1 + EDIT_NEAR)
      .map((b) => b.id);
  }
}
