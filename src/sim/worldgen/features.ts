import { B, isSolid } from '../../shared/blocks';
import type { Item, ItemKind, WorldObject } from '../../shared/entities';
import { dist2, type Pos, type XY } from '../../shared/geometry';
import type { Rng } from '../rng';
import { CELL, type VoxelGrid } from '../voxels';
import {
  BUSH_REACH, MUSHROOM_REACH, TREE_REACH, TRUNK_REACH, groundK, snapCorner, stampBoulder, stampBush, stampFallenLog,
  stampLounger, stampMushroomPatch, stampPalm, stampTidePool, stampTree, stampUmbrella, trunkAxis,
  type ObjectSpec, type StructureGrid, type TreeKind,
} from './structures';
import { PATH_HALF, STREAM_HALF, TrackShape, polylineDist, segmentDist, type Rect, type TrackLayout } from './terrain';

// Feature placement shared by the Full and Big islands: the same rules, each island's own layout.

const MAX_TRIES = 20000;
const MARGIN = 0.25;              // m kept between neighbouring features
// Ruling D asks for at least 0.5 m between the track's edge and any voxel; its check scans every
// column within 1.5 m of the centreline, which is 0.75 m from the edge, so keep that much.
const TRACK_CLEAR = 0.75;
const TREE_SPACING = 1.5;
const ITEM_REACH = 0.25;          // a loose item's footprint
const TREE_KINDS: TreeKind[] = ['oak', 'oak', 'pine', 'pine', 'birch'];   // drawn 2 : 2 : 1
const LOUNGER_OFFSET: XY = { x: 1, y: 0.25 };   // from its umbrella: in the shade, east of the pole

const round2 = (v: number) => Math.round(v * 100) / 100;

/** Registers objects and items with ids `${kind}#${n}`, numbered per kind from 1 in creation order. */
export class Registry {
  readonly objects: WorldObject[] = [];
  readonly items: Item[] = [];
  /** What the placer left out for lack of room, so a sweep can see it and nothing is lost silently. */
  readonly skipped: string[] = [];
  private readonly counts = new Map<string, number>();

  private nextId(kind: string): string {
    const n = (this.counts.get(kind) ?? 0) + 1;
    this.counts.set(kind, n);
    return `${kind}#${n}`;
  }

  object(spec: ObjectSpec): void {
    this.objects.push({ id: this.nextId(spec.kind), ...spec });
  }

  /** An item resting on the ground at p. */
  item(grid: VoxelGrid, kind: ItemKind, p: XY): void {
    const pos: Pos = { x: p.x, y: p.y, h: grid.surfaceH(p.x, p.y) };
    this.items.push({ id: this.nextId(kind), kind, pos, vel: null, heldBy: null, owner: null, meta: {} });
  }
}

/** How many search rounds a feature gets: round 0 is the strict rule, later rounds relax only spacing and reach. */
const LEVELS = 4;

/**
 * Draws candidates until one passes. Round 0 is the strict search (so every seed that fits today comes out the same);
 * only if it finds nothing do later rounds run, each with a more relaxed `round(level)` (more room between features, a
 * wider area). The hard rules (clear of the track, streams and paths, the right ground) are never relaxed. If even the
 * last round finds nothing, the feature is left out (null) rather than failing the whole island.
 */
function findSpot(round: (level: number) => { draw: () => XY; ok: (p: XY) => boolean }): XY | null {
  for (let level = 0; level < LEVELS; level++) {
    const { draw, ok } = round(level);
    for (let t = 0; t < MAX_TRIES; t++) {
      const p = draw();
      if (ok(p)) return p;
    }
  }
  return null;
}

/** The value for a search round: `steps[0]` is the strict one. */
const step = <T>(steps: readonly T[], level: number): T => steps[Math.min(level, steps.length - 1)];

/** What feature placement needs from an island's layout, in map metres (x east, y south). */
export interface FeatureLayout {
  grass: { c: XY; r: number };
  /** None on an island of world version 3 or later (Task TR): nothing is then kept clear of it. */
  track?: TrackLayout;
  stream: readonly XY[];
  paths: readonly (readonly XY[])[];
  forest: { c: XY; rx: number; ry: number; trees: number };
}

/** Where the loose stones, shells and sticks go. Shells are drawn in the square `box` (centre and half-side). */
export interface ItemLayout {
  box: { c: XY; half: number };
  port: Rect;
  mountain: { c: XY; baseR: number };
  onsen: { c: XY; r: number };
  cave: { mouth: XY; end: XY; width: number };
}

interface Disc { x: number; y: number; r: number }

/** Places features on one island's grid by its layout, registering them as it goes. */
export class Placer {
  private readonly track: TrackShape | null;

  constructor(readonly grid: VoxelGrid, private readonly L: FeatureLayout, readonly reg: Registry) {
    this.track = L.track ? new TrackShape(L.track) : null;
  }

  /** In the forest ellipse, grown by `scale` (1 = the forest itself). */
  inForest(p: XY, scale = 1): boolean {
    const F = this.L.forest;
    return ((p.x - F.c.x) / (F.rx * scale)) ** 2 + ((p.y - F.c.y) / (F.ry * scale)) ** 2 <= 1;
  }

  onBeach(p: XY): boolean {
    return dist2(p, this.L.grass.c) > this.L.grass.r;
  }

  /**
   * Ruling D: something reaching `reach` m out from p stays TRACK_CLEAR m off the track's edge (the arc only, on an open
   * track). Always true on an island without a track.
   */
  clearOfTrack(p: XY, reach: number): boolean {
    return !this.track || this.track.dist(p.x, p.y) > this.track.halfWidth + TRACK_CLEAR + reach;
  }

  /** A footprint of radius r at p keeps off the stream and every path. */
  clearOfStreamAndPaths(p: XY, r: number): boolean {
    return polylineDist(p.x, p.y, this.L.stream) > STREAM_HALF + r + MARGIN
      && this.L.paths.every((path) => polylineDist(p.x, p.y, path) > PATH_HALF + r + MARGIN);
  }

  /** Uniform in the forest ellipse. */
  randomInForest(rng: Rng, scale = 1): XY {
    const F = this.L.forest;
    for (;;) {
      const [u, v] = [rng.next() * 2 - 1, rng.next() * 2 - 1];
      if (u * u + v * v <= 1) return { x: F.c.x + u * F.rx * scale, y: F.c.y + v * F.ry * scale };
    }
  }

  /** The block on the ground at p, whatever stands over it. */
  groundBlock(p: XY): number {
    const [i, j] = this.grid.cellOf(p.x, p.y, 0);
    return this.grid.get(i, j, groundK(this.grid, i, j));
  }

  /** The block on top of the ground at p if nothing at all (not even water) is on it or over it, else Air. */
  bareGround(p: XY): number {
    const [i, j] = this.grid.cellOf(p.x, p.y, 0);
    const k = this.grid.topAny(i, j);
    const b = this.grid.get(i, j, k);
    return isSolid(b) && k === groundK(this.grid, i, j) ? b : B.Air;
  }

  item(kind: ItemKind, p: XY): void {
    this.reg.item(this.grid, kind, p);
  }

  /**
   * The forest's trees, at least 1.5 m apart, then bushes, mushroom patches and fallen logs between
   * them, all on the forest's grass, off the stream and the paths, and with every voxel clear of the track.
   */
  plantForest(rng: Rng, counts: { bushes: number; mushroomPatches: number; fallenLogs: number }): void {
    const { grid, reg } = this;
    const taken: Disc[] = [];
    // Round 0 is the strict rule; later rounds (only when it finds nothing) widen the area and close the gaps up.
    const SCALE = [1, 1.5, 2.2, 3];
    const GAP = [MARGIN, 0.1, 0, 0];
    const SPACING = [TREE_SPACING, 1, 0.6, 0.4];
    const fits = (discs: Disc[], level: number) => discs.every((d) =>
      this.inForest(d, step(SCALE, level)) && this.clearOfTrack(d, d.r) && this.clearOfStreamAndPaths(d, d.r) && this.groundBlock(d) === B.Grass
      && taken.every((t) => dist2(d, t) >= d.r + t.r + step(GAP, level)));

    const trunks: XY[] = [];
    const trees: number[][] = [];                                 // each tree's cells (`state.cells`)
    const laidBy = new Map<number, number>();                     // which tree laid a cell last
    for (let n = 0; n < this.L.forest.trees; n++) {
      const kind = rng.pick(TREE_KINDS);
      const spot = findSpot((level) => ({
        draw: () => trunkAxis(grid, kind, this.randomInForest(rng, step(SCALE, level))),
        ok: (p) => this.clearOfTrack(p, TREE_REACH[kind]) && fits([{ ...p, r: TRUNK_REACH }], level)
          && trunks.every((t) => dist2(p, t) >= step(SPACING, level)),
      }));
      if (!spot) { reg.skipped.push('a forest tree'); continue; }
      trunks.push(spot);
      taken.push({ ...spot, r: TRUNK_REACH });
      const tree = stampTree(grid, spot, kind, rng);
      const cells = tree.state.cells as number[];
      for (const c of cells) laidBy.set(c, trees.length);
      trees.push(cells);
      reg.object(tree);
    }
    // A trunk that grew through a neighbour's leaves took those cells: they are the later tree's alone.
    trees.forEach((cells, t) => {
      const own = cells.filter((c) => laidBy.get(c) === t);
      if (own.length < cells.length) cells.splice(0, cells.length, ...own);
    });

    const scatter = (count: number, what: string, footprint: (p: XY) => Disc[], stamp: (p: XY) => ObjectSpec) => {
      for (let n = 0; n < count; n++) {
        const spot = findSpot((level) => ({
          draw: () => snapCorner(grid, this.randomInForest(rng, step(SCALE, level))),
          ok: (p) => fits(footprint(p), level),
        }));
        if (!spot) { reg.skipped.push(what); continue; }
        taken.push(...footprint(spot));
        reg.object(stamp(spot));
      }
    };
    scatter(counts.bushes, 'a bush', (p) => [{ ...p, r: BUSH_REACH }], (p) => stampBush(grid, p, rng));
    scatter(counts.mushroomPatches, 'a mushroom patch', (p) => [{ ...p, r: MUSHROOM_REACH }], (p) => stampMushroomPatch(grid, p, rng));
    for (let n = 0; n < counts.fallenLogs; n++) {
      const alongX = rng.next() < 0.5;
      const cells = 8 + 2 * rng.int(0, 2);                       // 2–3 m long
      const half = (cells * CELL) / 2;
      const discs = (p: XY) => {
        const out: Disc[] = [];
        for (let s = -half + 0.25; s < half; s += 0.5) out.push({ x: p.x + (alongX ? s : 0), y: p.y + (alongX ? 0 : s), r: 0.375 });
        return out;
      };
      scatter(1, 'a fallen log', discs, (p) => stampFallenLog(grid, p, alongX, cells));
    }
  }

  /**
   * Umbrellas with loungers in their shade, then palms, on a beach. The umbrellas and loungers are stamped through
   * `built`, the grid view that records the island's structures and each one's cells (Ruling AV); the palms are nature.
   */
  furnishBeach(rng: Rng, umbrellas: readonly XY[], palms: readonly XY[], built: StructureGrid): void {
    const { grid, reg } = this;
    for (const u of umbrellas) reg.object(built.own(() => stampUmbrella(built, u)));
    for (const u of umbrellas) reg.object(built.own(() => stampLounger(built, { x: u.x + LOUNGER_OFFSET.x, y: u.y + LOUNGER_OFFSET.y })));
    for (const p of palms) reg.object(stampPalm(grid, p, rng));
  }

  /** Three tide pools in a row along the beach at c, with boulders round them. */
  addTidePools(c: XY, rng: Rng): void {
    const { grid, reg } = this;
    const g = this.L.grass.c;
    const out = dist2(c, g);
    const along = { x: -(c.y - g.y) / out, y: (c.x - g.x) / out };   // the beach's direction here
    /** Bare beach sand at least minH m up, at p and all round it out to r. */
    const sandy = (p: XY, r: number, minH: number) =>
      [[0, 0], ...[0, 1, 2, 3, 4, 5, 6, 7].map((a) => [Math.cos((a * Math.PI) / 4) * r, Math.sin((a * Math.PI) / 4) * r])]
        .every(([dx, dy]) => {
          const q = { x: p.x + dx, y: p.y + dy };
          return this.onBeach(q) && this.bareGround(q) === B.Sand && grid.surfaceH(q.x, q.y) >= minH;
        });
    const taken: Disc[] = [];
    // Later rounds (only when the strict one finds nothing: e.g. the first two pools leave no gap for the third) look
    // wider along the beach, close the gaps up and accept a thinner sand cover.
    const JITTER = [2, 6, 10, 16];
    const POOL_GAP = [0.5, 0.25, 0.1, 0];
    const MIN_SAND_H = [0.25, 0.25, 0.125, 0.125];
    for (const t of [-2.25, 0, 2.25]) {
      const r = 0.625 + 0.125 * rng.int(0, 3);
      const spot = findSpot((level) => ({
        draw: () => snapCorner(grid, {
          x: c.x + t * along.x + (rng.next() - 0.5) * step(JITTER, level), y: c.y + t * along.y + (rng.next() - 0.5) * step(JITTER, level),
        }),
        ok: (p) => sandy(p, r, step(MIN_SAND_H, level)) && taken.every((q) => dist2(p, q) >= q.r + r + step(POOL_GAP, level)),
      }));
      if (!spot) { reg.skipped.push('a tide pool'); continue; }
      taken.push({ ...spot, r });
      reg.object(stampTidePool(grid, spot, r, r - 0.125 * rng.int(0, 1), rng));
    }
    const SPREAD = [14, 24, 40, 40];
    const BOULDER_GAP = [0.25, 0.1, 0, 0];
    for (let n = 0; n < 5; n++) {
      const r = 0.5 + 0.25 * rng.int(0, 2);
      const spot = findSpot((level) => ({
        draw: () => ({ x: c.x + (rng.next() - 0.5) * step(SPREAD, level), y: c.y + (rng.next() - 0.5) * step(SPREAD, level) }),
        ok: (p) => sandy(p, 0, 0) && taken.every((q) => dist2(p, q) >= q.r + r + step(BOULDER_GAP, level)),
      }));
      if (!spot) { reg.skipped.push('a boulder'); continue; }
      taken.push({ ...spot, r });
      stampBoulder(grid, spot, r, rng);
    }
  }

  /** Shells on the beaches (away from the port and every object), stones round the mountain's foot and sticks in the forest. */
  scatterNature(rng: Rng, counts: { shells: number; stones: number; sticks: number }, I: ItemLayout): void {
    const { grid, reg } = this;
    // Later rounds (only when the strict one finds nothing) keep the items closer together; where they stand never changes.
    const SPACING_FACTOR = [1, 0.5, 0.25, 0];
    const scatter = (kind: ItemKind, count: number, spacing: number, draw: () => XY, ok: (p: XY, level: number) => boolean) => {
      const placed: XY[] = [];
      for (let n = 0; n < count; n++) {
        const p = findSpot((level) => ({
          draw: () => {
            const q = draw();
            return { x: round2(q.x), y: round2(q.y) };
          },
          ok: (q) => ok(q, level) && placed.every((o) => dist2(o, q) >= spacing * step(SPACING_FACTOR, level)),
        }));
        if (!p) { reg.skipped.push(`a ${kind}`); continue; }
        placed.push(p);
        this.item(kind, p);
      }
    };
    const { box, port: P, mountain: M } = I;
    scatter('shell', counts.shells, 3, () => ({ x: box.c.x + (rng.next() - 0.5) * 2 * box.half, y: box.c.y + (rng.next() - 0.5) * 2 * box.half }), (p, level) =>
      dist2(p, this.L.grass.c) > this.L.grass.r + 0.75 && this.bareGround(p) === B.Sand && grid.surfaceH(p.x, p.y) >= 0.25
      && !(p.x > P.x0 - 2 && p.x < P.x1 + 2 && p.y > P.y0 - 2 && p.y < P.y1 + 2)
      && reg.objects.every((o) => dist2(o.pos, p) > o.radius + (level === 0 ? 1 : 0.5)));
    scatter('stone', counts.stones, 2, () => {
      const [a, r] = [rng.next() * 2 * Math.PI, M.baseR - 2 + rng.next() * 5];
      return { x: M.c.x + Math.cos(a) * r, y: M.c.y + Math.sin(a) * r };
    }, (p) => {
      const b = this.bareGround(p);
      return (b === B.Grass || b === B.Rock) && this.clearOfTrack(p, ITEM_REACH) && this.clearOfStreamAndPaths(p, ITEM_REACH)
        && dist2(p, I.onsen.c) > I.onsen.r + 1.5
        && segmentDist(p.x, p.y, I.cave.mouth, I.cave.end) > I.cave.width / 2 + 1.5;
    });
    scatter('stick', counts.sticks, 1.5, () => this.randomInForest(rng), (p) =>
      this.bareGround(p) === B.Grass && this.clearOfTrack(p, ITEM_REACH) && this.clearOfStreamAndPaths(p, ITEM_REACH));
  }
}
