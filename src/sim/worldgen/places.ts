import { B, isLiquid } from '../../shared/blocks';
import type { GeneratedWorld, ObjectKind, Place, WorldObject } from '../../shared/entities';
import { dist2, type XY } from '../../shared/geometry';
import { CELL, type VoxelGrid } from '../voxels';
import {
  ONSEN_RIM, TREE_REACH, groundH, stampCounter, stampDock, stampOnsen, type ObjectSpec, type StructureGrid, type TreeKind,
} from './structures';
import { polylineDist, type Rect } from './terrain';

// The optional places (Task 5.1), added to a generated Full or Big island after everything else, without drawing on
// the seed's random numbers, so an island without them is exactly as before (Ruling EJ).

/** Nature (Ruling AV) that a place clears from where it stands. */
const NATURE: ObjectKind[] = ['tree', 'bush', 'mushroom_patch', 'fallen_log', 'palm', 'tide_pool'];
/** How far round a place's footprint nature and loose items are cleared (Ruling EJ). */
const CLEAR_MARGIN = 1;
/** Blocks of the ground itself, from the bottom of a column up: what clearing a nature object leaves. */
const GROUND: number[] = [B.Stone, B.Dirt, B.Sand, B.Grass, B.Rock, B.Snow, B.Gravel, B.Path, B.Track, B.TrackLine, B.CaveRock];
const BOAT_RADIUS = 1.25;
const SEA_LEVEL = 0;

/** How far p lies outside a place's footprint, in metres (0 inside). */
export type Footprint = (p: XY) => number;

export const rectFootprint = (r: Rect): Footprint => (p) =>
  Math.hypot(Math.max(r.x0 - p.x, 0, p.x - r.x1), Math.max(r.y0 - p.y, 0, p.y - r.y1));
export const discFootprint = (c: XY, r: number): Footprint => (p) => Math.max(0, dist2(p, c) - r);
export const lineFootprint = (pts: readonly XY[], half: number): Footprint => (p) => Math.max(0, polylineDist(p.x, p.y, pts) - half);
export const unionFootprint = (...fs: Footprint[]): Footprint => (p) => Math.min(...fs.map((f) => f(p)));

export const centre = (r: Rect): XY => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });

export function place(name: string, aliases: string[], center: XY, radius: number, description: string): Place {
  return { name, aliases, center: { x: center.x, y: center.y }, radius, description };
}

/** Adds an object, numbered after any of its kind. */
export function addObject(gen: GeneratedWorld, spec: ObjectSpec): void {
  gen.objects.push({ id: `${spec.kind}#${gen.objects.filter((o) => o.kind === spec.kind).length + 1}`, ...spec });
}

/** How far a nature object's voxels reach from its position. */
const reachOf = (o: WorldObject): number => (o.kind === 'tree' ? TREE_REACH[o.state.kind as TreeKind] : o.radius);

/** Empties every cell above the ground within r of p that is neither a structure nor water: a nature object's voxels. */
function clearVoxels(grid: VoxelGrid, structures: ReadonlySet<number>, p: XY, r: number): void {
  const [i0, j0] = grid.cellOf(p.x - r, p.y - r, 0);
  const [i1, j1] = grid.cellOf(p.x + r, p.y + r, 0);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      if (dist2(grid.centerOf(i, j, 0), p) > r) continue;
      let k = 0;
      while (k < grid.dims.nh && GROUND.includes(grid.get(i, j, k))) k++;
      for (; k < grid.dims.nh; k++) {
        const b = grid.get(i, j, k);
        if (b !== B.Air && !isLiquid(b) && !structures.has(grid.index(i, j, k))) grid.set(i, j, k, B.Air);
      }
    }
  }
}

/**
 * Ruling EJ: the place's fixed spot wins over nature. Every loose item within CLEAR_MARGIN of the footprint goes, and
 * every nature object reaching that close, with its voxels. Structures (the house, the village), the track and the
 * paths are never touched. No island swept so far has had anything there to clear.
 */
export function clearNature(gen: GeneratedWorld, footprint: Footprint): void {
  gen.items = gen.items.filter((it) => footprint(it.pos) > CLEAR_MARGIN);
  const structures = gen.structures ?? new Set<number>();
  gen.objects = gen.objects.filter((o) => {
    if (!NATURE.includes(o.kind) || footprint(o.pos) - reachOf(o) > CLEAR_MARGIN) return true;
    clearVoxels(gen.grid, structures, o.pos, reachOf(o) + CELL);
    return false;
  });
}

/** A market counter filling `r`, with its cells (Ruling AV: public property). */
export function addCounter(gen: GeneratedWorld, built: StructureGrid, r: Rect): void {
  clearNature(gen, rectFootprint(r));
  addObject(gen, built.own(() => stampCounter(built, r)));
}

/** A sign standing on the ground at `at`, as an agent's sign would (write_sign), but with no author: the island's. */
export function addSign(gen: GeneratedWorld, at: XY, text: string): void {
  addObject(gen, { kind: 'sign', name: 'sign', pos: { x: at.x, y: at.y, h: groundH(gen.grid, at.x, at.y) }, radius: 0.3, state: { text } });
}

/** The onsen: a pool r m round at `c` (stampOnsen), its object and its place. */
export function addOnsen(gen: GeneratedWorld, built: StructureGrid, c: XY, r: number, description: string): void {
  clearNature(gen, discFootprint(c, r + ONSEN_RIM));
  addObject(gen, built.own(() => stampOnsen(gen.grid, built, c, r)));
  gen.places.push(place('onsen', ['hot spring', 'bath'], c, r + 1, description));
}

/** The port: a dock over `dock` (stampDock), a boat moored at each of `boats` on the sea, and its place. */
export function addPort(gen: GeneratedWorld, built: StructureGrid, dock: Rect, boats: readonly XY[], description: string): void {
  clearNature(gen, unionFootprint(rectFootprint(dock), ...boats.map((b) => discFootprint(b, BOAT_RADIUS))));
  stampDock(built, dock);
  for (const b of boats) {
    addObject(gen, { kind: 'boat', name: 'boat', pos: { x: b.x, y: b.y, h: SEA_LEVEL }, radius: BOAT_RADIUS, state: { stop: 'port', riderId: null } });
  }
  gen.places.push(place('port', ['harbour', 'harbor', 'dock'], centre(dock), (dock.x1 - dock.x0) / 2, description));
}
