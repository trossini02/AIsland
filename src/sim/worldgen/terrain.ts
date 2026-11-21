import { B, isSolid } from '../../shared/blocks';
import type { Pos, XY } from '../../shared/geometry';
import { Rng, fbm2D, makeNoise2D } from '../rng';
import { CELL, GRID_STD, VoxelGrid, type GridDims } from '../voxels';
import { FULL } from './layout';

// Heights, in metres.
const GROUND_H = 1.0;            // grass level, and the exact level of flattened ground
const GRASS_WOBBLE = 0.25;       // ± grass height noise
const SHORE_WOBBLE = 0.7;        // ± shoreline noise
const BEACH_TOP_H = 0.75;        // beach height at the grass edge
const SEA_FLOOR_H = -2.5;        // reached SEA_SLOPE_M out from the shore
const SEA_SLOPE_M = 8;
const MOUNTAIN_WOBBLE = 1.2;     // ± mountain noise at full height, fading to 0 at the base

// Distances, in metres.
const FLAT_TRACK_M = 2.75;       // ground is exactly GROUND_H this close to the track centreline,
const FLAT_POND_M = 1;           // this close to the pond's edge, and inside the layout's flat rectangles
const FLAT_BLEND_M = 1.5;        // the grass noise fades back in over this distance
const TRACK_LINE_HALF = 0.125;
export const PATH_HALF = 0.5;
const TRAIL_HALF = 0.75;
const TRAIL_TURNS = 2;
const LOOKOUT_HALF = 1.5;        // the summit lookout is a flat 3x3 m square
export const STREAM_HALF = 0.5;
const SPRING_R = 0.75;
const BRIDGE_HALF = 0.75;        // the deck spans the 1 m stream plus 0.25 m of bank either side,
const BRIDGE_TRACK_HALF = 1.0;   // and runs 0.25 m past each edge of the track

// Depths, in cells.
const STREAM_CELLS = 2;          // 0.5 m of water
const POND_CELLS = 3;            // 0.75 m of water

const TWO_PI = 2 * Math.PI;
const DEG = Math.PI / 180;

export interface Rect { x0: number; x1: number; y0: number; y1: number }

/**
 * A running track: a closed ring, or, with fromDeg and toDeg, only the clockwise arc between those compass bearings from
 * its centre (0 = north, 90 = east, 180 = south).
 */
export interface TrackLayout { c: XY; r: number; width: number; fromDeg?: number; toDeg?: number }

/** What the terrain generator needs from an island's layout, in map metres (x east, y south). */
export interface TerrainLayout {
  shore: { c: XY; r: number };
  grass: { c: XY; r: number };
  /** The running track; none on an island of world version 3 or later (Task TR, `withoutTrack`). */
  track?: TrackLayout;
  mountain: { c: XY; baseR: number; height: number; trailStart: XY };
  rockH: number;                 // the mountain's top blocks are Rock from this height up,
  snowH: number;                 // and Snow from this one
  cave: { mouth: XY; end: XY; width: number; height: number };
  spring: XY;
  pond: { c: XY; rx: number; ry: number };
  stream: readonly XY[];
  paths: readonly (readonly XY[])[];
  flat: readonly Rect[];         // ground is exactly GROUND_H inside these
}

/** The Full island (spec §4.2). */
export const FULL_TERRAIN: TerrainLayout = {
  shore: FULL.shore, grass: FULL.grass, track: FULL.track,
  mountain: FULL.mountain, rockH: 8, snowH: 13, cave: FULL.cave,
  spring: FULL.spring, pond: FULL.pond, stream: FULL.stream, paths: FULL.paths,
  flat: [FULL.house, FULL.garden, FULL.market],
};

/**
 * The layout without its running track (world version 3, Task TR, Ruling PF): no track or lane line, no levelling along it
 * and no bridge deck where it crossed the stream, so the ground there is the island's ordinary ground.
 */
export function withoutTrack<L extends { track?: TrackLayout }>(layout: L): Omit<L, 'track'> {
  return { ...layout, track: undefined };
}

const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);
const smoothstep = (t: number) => {
  const u = clamp01(t);
  return u * u * (3 - 2 * u);
};
/** fbm output in [0, 1) stretched to [-1, 1] so the full ± amplitude actually shows up. */
const signedNoise = (n: number) => Math.max(-1, Math.min(1, (n - 0.5) * 3));

export function segmentDist(x: number, y: number, a: XY, b: XY): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = clamp01(((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy));
  return Math.hypot(x - a.x - t * dx, y - a.y - t * dy);
}

export function polylineDist(x: number, y: number, pts: readonly XY[]): number {
  let d = Infinity;
  for (let s = 0; s + 1 < pts.length; s++) d = Math.min(d, segmentDist(x, y, pts[s], pts[s + 1]));
  return d;
}

/** Distance outside an axis-aligned rectangle (0 inside). */
function rectDist(x: number, y: number, r: Rect): number {
  return Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.y0 - y, 0, y - r.y1));
}

/** The running track's centreline: a closed ring, or an open arc between two compass bearings (Ruling R). */
export class TrackShape {
  /** An open track's start bearing and span in radians, and its centreline's two end points; null for a ring. */
  private readonly arc: { from: number; span: number; ends: [XY, XY] } | null;

  constructor(private readonly t: TrackLayout) {
    if (t.fromDeg === undefined || t.toDeg === undefined) this.arc = null;
    else {
      const end = (deg: number): XY => ({ x: t.c.x + t.r * Math.sin(deg * DEG), y: t.c.y - t.r * Math.cos(deg * DEG) });
      this.arc = { from: t.fromDeg * DEG, span: (t.toDeg - t.fromDeg) * DEG, ends: [end(t.fromDeg), end(t.toDeg)] };
    }
  }

  /** Distance to the centreline: the ring, or the arc and, past its ends, its end points. */
  dist(x: number, y: number): number {
    const ring = Math.abs(Math.hypot(x - this.t.c.x, y - this.t.c.y) - this.t.r);
    if (this.arc === null || this.inArc(x, y)) return ring;
    const [a, b] = this.arc.ends;
    return Math.min(Math.hypot(x - a.x, y - a.y), Math.hypot(x - b.x, y - b.y));
  }

  /** Half the track's width, in metres. */
  get halfWidth(): number {
    return this.t.width / 2;
  }

  /** True when the compass bearing of (x, y) from the track's centre lies along the track. */
  inArc(x: number, y: number): boolean {
    if (this.arc === null) return true;
    const bearing = Math.atan2(x - this.t.c.x, this.t.c.y - y);   // 0 north, π/2 east
    return ((((bearing - this.arc.from) % TWO_PI) + TWO_PI) % TWO_PI) <= this.arc.span;
  }
}

// The mountain trail is an Archimedean spiral around the summit. Parameter phi runs from 0 at
// trailStart to TRAIL_SPAN where its inner edge meets the lookout. It turns with decreasing
// angle: on both islands the stream runs just west of trailStart, and turning that way never crosses it.
const TRAIL_R1 = LOOKOUT_HALF + TRAIL_HALF;
const TRAIL_SPAN = TRAIL_TURNS * TWO_PI;
const TRAIL_ENDS = [0, TRAIL_SPAN];

/** The trail's distance from the summit at spiral parameter phi, from r0 at its foot. */
const trailRadius = (r0: number, phi: number): number => r0 - ((r0 - TRAIL_R1) * phi) / TRAIL_SPAN;
/** The noise-free mountain's height above the grass at distance r from its summit. */
const mountainProfile = (M: TerrainLayout['mountain'], r: number): number => M.height * smoothstep(1 - r / M.baseR);

/** The most a trail point may lie off the centreline and still be on the 1.5 m gravel (Task PV). */
export const TRAIL_HALF_M = TRAIL_HALF;

/**
 * The mountain trail's centreline from its foot to the lookout as `steps` + 1 points, each with the height the trail is
 * laid at there (Task PV: what agents are told of it; the terrain draws the same spiral).
 */
export function trailCentreline(M: TerrainLayout['mountain'], steps = 240): Pos[] {
  const theta0 = Math.atan2(M.trailStart.y - M.c.y, M.trailStart.x - M.c.x);
  const r0 = Math.hypot(M.trailStart.x - M.c.x, M.trailStart.y - M.c.y);
  return Array.from({ length: steps + 1 }, (_, n) => {
    const phi = (TRAIL_SPAN * n) / steps;
    const r = trailRadius(r0, phi);
    return { x: M.c.x + r * Math.cos(theta0 - phi), y: M.c.y + r * Math.sin(theta0 - phi), h: GROUND_H + mountainProfile(M, r) };
  });
}

/** One island's terrain on one grid: the seeded height field plus every feature drawn over it. */
class IslandTerrain {
  private readonly slab: number;
  private readonly seaLevel: number;             // columns with fewer solid cells are sea
  private readonly caveCells: number;
  private readonly trailTheta0: number;
  private readonly trailR0: number;
  private readonly lookoutCells: number;
  private readonly lookoutH: number;
  /** Null on an island without a running track (world version 3, `withoutTrack`). */
  private readonly track: TrackShape | null;
  private readonly shoreNoise: (x: number, y: number) => number;
  private readonly grassNoise: (x: number, y: number) => number;
  private readonly rockNoise: (x: number, y: number) => number;

  constructor(seed: number, private readonly L: TerrainLayout, private readonly dims: GridDims) {
    this.slab = dims.nx * dims.ny;
    this.seaLevel = this.cellsTo(0);
    this.caveCells = Math.round(L.cave.height / CELL);
    const M = L.mountain;
    this.trailTheta0 = Math.atan2(M.trailStart.y - M.c.y, M.trailStart.x - M.c.x);
    this.trailR0 = Math.hypot(M.trailStart.x - M.c.x, M.trailStart.y - M.c.y);
    this.lookoutCells = this.cellsTo(this.trailHeight(TRAIL_SPAN));
    this.lookoutH = dims.h0 + this.lookoutCells * CELL;
    this.track = L.track ? new TrackShape(L.track) : null;
    const rng = new Rng(seed);
    this.shoreNoise = makeNoise2D(rng.int(0, 0x7fffffff));
    this.grassNoise = makeNoise2D(rng.int(0, 0x7fffffff));
    this.rockNoise = makeNoise2D(rng.int(0, 0x7fffffff));
  }

  generate(): VoxelGrid {
    const { dims } = this;
    const caveFloor = this.cellsTo(this.height(this.L.cave.mouth.x, this.L.cave.mouth.y));
    const grid = new VoxelGrid(dims);
    for (let j = 0; j < dims.ny; j++) {
      const y = dims.y0 + (j + 0.5) * CELL;
      for (let i = 0; i < dims.nx; i++) {
        this.writeColumn(grid.data, i + dims.nx * j, dims.x0 + (i + 0.5) * CELL, y, caveFloor);
      }
    }
    return grid;
  }

  /** Number of solid cells in a column whose top face is nearest to height h. */
  private cellsTo(h: number): number {
    return Math.round((h - this.dims.h0) / CELL);
  }

  // ---------- layout geometry ----------

  /** Elliptical radius of the pond: 1 on its edge. */
  private pondRadius(x: number, y: number): number {
    const p = this.L.pond;
    return Math.hypot((x - p.c.x) / p.rx, (y - p.c.y) / p.ry);
  }

  private onPath(x: number, y: number): boolean {
    for (const path of this.L.paths) if (polylineDist(x, y, path) <= PATH_HALF) return true;
    return false;
  }

  /** Distance to the running track's centreline; Infinity on an island without one. */
  private trackDist(x: number, y: number): number {
    return this.track ? this.track.dist(x, y) : Infinity;
  }

  /** 0 where the ground must be exactly GROUND_H, rising to 1 where the grass noise is in full. */
  private noiseWeight(x: number, y: number): number {
    const track = this.trackDist(x, y) - FLAT_TRACK_M;
    const pond = (this.pondRadius(x, y) - 1) * Math.min(this.L.pond.rx, this.L.pond.ry) - FLAT_POND_M;
    let d = Math.min(track, pond);
    for (const r of this.L.flat) d = Math.min(d, rectDist(x, y, r));
    return clamp01(d / FLAT_BLEND_M);
  }

  private trailR(phi: number): number {
    return trailRadius(this.trailR0, phi);
  }

  /** The trail climbs the noise-free mountain profile, so it rises steadily to the lookout. */
  private trailHeight(phi: number): number {
    return GROUND_H + mountainProfile(this.L.mountain, this.trailR(phi));
  }

  /** Spiral parameter of the trail centreline nearest (x, y), or -1 when (x, y) is off the trail. */
  private trailParam(x: number, y: number): number {
    const M = this.L.mountain;
    const dx = x - M.c.x;
    const dy = y - M.c.y;
    const rho = Math.hypot(dx, dy);
    if (rho > this.trailR0 + TRAIL_HALF) return -1;
    let best = -1;
    let bestD = TRAIL_HALF;
    // The windings are 5+ m apart, so radial distance is a good stand-in for distance to the curve.
    const first = (((this.trailTheta0 - Math.atan2(dy, dx)) % TWO_PI) + TWO_PI) % TWO_PI;
    for (let phi = first; phi <= TRAIL_SPAN; phi += TWO_PI) {
      const d = Math.abs(rho - this.trailR(phi));
      if (d <= bestD) {
        best = phi;
        bestD = d;
      }
    }
    for (const phi of TRAIL_ENDS) {                  // round caps at both ends
      const a = this.trailTheta0 - phi;
      const d = Math.hypot(dx - this.trailR(phi) * Math.cos(a), dy - this.trailR(phi) * Math.sin(a));
      if (d <= bestD) {
        best = phi;
        bestD = d;
      }
    }
    return best;
  }

  // ---------- the seeded, noisy height field, in metres ----------

  /** Ground height at (x, y). Sea columns are at most -CELL; land columns are at least 0. */
  private height(x: number, y: number): number {
    const s = this.L.shore;
    const shoreDist = Math.hypot(x - s.c.x, y - s.c.y) - s.r
      - SHORE_WOBBLE * signedNoise(fbm2D(this.shoreNoise, x * 0.06, y * 0.06, 3));
    if (shoreDist > 0) return Math.min(SEA_FLOOR_H * Math.min(shoreDist / SEA_SLOPE_M, 1), -CELL);
    const g = this.L.grass;
    const grassDist = Math.hypot(x - g.c.x, y - g.c.y) - g.r;
    if (grassDist > 0) return (BEACH_TOP_H * -shoreDist) / (grassDist - shoreDist);
    const wobble = GRASS_WOBBLE * signedNoise(fbm2D(this.grassNoise, x * 0.12, y * 0.12, 3)) * this.noiseWeight(x, y);
    return Math.min(GROUND_H + wobble + this.mountainRise(x, y), this.lookoutH);   // summit cut at the lookout
  }

  private mountainRise(x: number, y: number): number {
    const M = this.L.mountain;
    const s = smoothstep(1 - Math.hypot(x - M.c.x, y - M.c.y) / M.baseR);
    if (s === 0) return 0;
    return M.height * s + MOUNTAIN_WOBBLE * s * signedNoise(fbm2D(this.rockNoise, x * 0.18, y * 0.18, 3));
  }

  // ---------- voxels ----------

  private fill(data: Uint8Array, base: number, k0: number, k1: number, b: number): void {
    for (let k = Math.max(k0, 0); k < k1; k++) data[base + k * this.slab] = b;
  }

  /** A ground column of n solid cells: Stone, then two `sub` cells, then `top`. */
  private layGround(data: Uint8Array, base: number, n: number, top: number, sub: number): void {
    this.fill(data, base, 0, n - 3, B.Stone);
    this.fill(data, base, n - 3, n - 1, sub);
    this.fill(data, base, n - 1, n, top);
  }

  private writeColumn(data: Uint8Array, base: number, x: number, y: number, caveFloor: number): void {
    const L = this.L;
    const h = this.height(x, y);
    if (h < 0) {                                       // sea: a sand floor, no water voxels
      this.layGround(data, base, this.cellsTo(h), B.Sand, B.Sand);
      return;
    }

    // Land surface: beach, grass, rock or snow.
    const beach = Math.hypot(x - L.grass.c.x, y - L.grass.c.y) > L.grass.r;
    let n = this.cellsTo(h);
    let top: number = beach ? B.Sand : h >= L.snowH ? B.Snow : h >= L.rockH ? B.Rock : B.Grass;
    const sub: number = beach ? B.Sand : h >= L.rockH ? B.Rock : B.Dirt;

    // Running track, then dirt paths, which never cover the track (Ruling A).
    const trackOff = this.trackDist(x, y);
    if (this.track && trackOff <= this.track.halfWidth && this.track.inArc(x, y)) top = trackOff <= TRACK_LINE_HALF ? B.TrackLine : B.Track;
    else if (this.onPath(x, y)) top = B.Path;

    // Mountain trail and the snowy summit lookout (Ruling C).
    const M = L.mountain;
    if (Math.abs(x - M.c.x) <= LOOKOUT_HALF && Math.abs(y - M.c.y) <= LOOKOUT_HALF) {
      n = this.lookoutCells;
      top = B.Snow;
    } else {
      const phi = this.trailParam(x, y);
      if (phi >= 0) {
        n = this.cellsTo(this.trailHeight(phi));
        top = B.Gravel;
      }
    }

    // Pond, spring and stream, with the bridge deck where the stream crosses the track.
    let solid = n;
    let water = 0;
    let deck = -1;
    if (this.pondRadius(x, y) <= 1) {
      solid = n - 1 - POND_CELLS;                      // surface 0.25 m below ground
      water = POND_CELLS;
      top = B.Sand;
    } else {
      const streamDist = polylineDist(x, y, L.stream);
      const wet = streamDist <= STREAM_HALF || Math.hypot(x - L.spring.x, y - L.spring.y) <= SPRING_R;
      const bridge = streamDist <= BRIDGE_HALF && trackOff <= BRIDGE_TRACK_HALF;
      if (bridge) deck = n - 1;                        // planks at ground level
      if (wet) {
        const surface = bridge ? n - 2 : Math.max(n - 1, this.seaLevel);   // 0.5 m down under the bridge, else 0.25 m
        solid = surface - STREAM_CELLS;
        water = STREAM_CELLS;
        top = B.Sand;
      }
    }

    this.layGround(data, base, solid, top, sub);
    this.fill(data, base, solid, solid + water, B.Water);
    if (deck >= 0) data[base + deck * this.slab] = B.Planks;

    // Cave: a tunnel with its floor at the mouth's ground level. Where the slope is lower than
    // the tunnel's ceiling, near the mouth, this leaves an open cut (Ruling B).
    const c = L.cave;
    if (segmentDist(x, y, c.mouth, c.end) <= c.width / 2) {
      this.fill(data, base, caveFloor, caveFloor + this.caveCells, B.Air);
      // Everything solid above the tunnel is cave rock (not the trail's gravel): the ground agents stand on (Ruling LA).
      for (let k = caveFloor + this.caveCells; k < this.dims.nh; k++) {
        const at = base + k * this.slab;
        if (data[at] !== B.Air && data[at] !== B.Gravel && isSolid(data[at])) data[at] = B.CaveRock;
      }
    }
  }
}

/**
 * Terrain voxels of an island: ground, track, mountain, trail, cave, water and paths. Without a
 * layout and a grid, it builds the Full island on GRID_STD.
 */
export function generateTerrain(seed: number, layout: TerrainLayout = FULL_TERRAIN, dims: GridDims = GRID_STD): VoxelGrid {
  return new IslandTerrain(seed, layout, dims).generate();
}
