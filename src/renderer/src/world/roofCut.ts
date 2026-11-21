import type * as THREE from 'three';
import type { Pos } from '../../../shared/geometry';
import { CELL, type GridDims } from '../../../sim/voxels';
import { WALL_CELLS } from '../../../sim/worldgen/structures';
import type { Building } from './buildings';
import { easeOut } from './easing';

/**
 * Seeing inside (Task 5.8, P5): a generated building's roof fades away while the camera follows someone inside it, or, not
 * following, while the camera looks steeply down at it from close by.
 * - `nearM`, `lookDown`: not following, a roof is cut when the camera is at most 30 m from the point it looks at, and looks
 *   down at it at 45° or more; a low, level look keeps it on.
 * - `max`: at most 8 roofs are cut at once; `zones`: the first 32 buildings have a roof that can be cut.
 * - `grow`: a building's roof zone reaches 2 cells past its walls, for its eaves.
 * - `fadeOut`, `fadeIn`: a roof fades away in 0.2 s and comes back in 0.3 s, on the strong ease-out.
 * - `enterM`, `leaveM`: following, a roof is cut once its agent is 0.25 m inside the walls (so not in the doorway), and stays
 *   cut until it is more than 1 m outside them, so the doorway never flickers.
 */
export const CUT = { nearM: 30, lookDown: Math.PI / 4, max: 8, zones: 32, grow: 2, fadeOut: 0.2, fadeIn: 0.3, enterM: 0.25, leaveM: 1.0 };

/** How far under and over its floor a body still counts as inside a building (metres): from a step down to its eaves. */
const INSIDE_BELOW = 0.5, INSIDE_ABOVE = 2.6;

/** The cell level of a building's floor: its top face is `floorH`. */
const floorCell = (b: Building, h0: number): number => Math.round((b.floorH - h0) / CELL) - 1;

/** How far the map point (x, y) is from a building's area (metres; 0 inside it). */
function distTo(a: Building['area'], x: number, y: number): number {
  return Math.hypot(Math.max(a.x0 - x, 0, x - a.x1), Math.max(a.y0 - y, 0, y - a.y1));
}

/**
 * The roof zone of a grid cell (i, j, k), or −1. `at` gives the zone at a point in three.js metres (x east, y up, z south),
 * as a decoration takes it: by the building whose area is nearest that point itself, so an eave hanging into the 0.25 m gap
 * between two houses fades with its own roof, not with the house across the gap.
 */
export interface ZoneOf { (i: number, j: number, k: number): number; at(x: number, y: number, z: number): number }

/**
 * Which building's roof each cell is part of (P5). A building's zone is every cell above its walls' top (from the floor's
 * cell + WALL_CELLS + 1 up) in its area grown by CUT.grow cells, which takes in its eaves. A column belongs to one building
 * at most: the one whose area is nearest the column's centre, ties to the lower index, so on the Full island, where houses
 * stand 0.25 m apart, cutting one never slices its neighbour's roof. −1 for no building, and for buildings past the first
 * CUT.zones. Each column's zone runs from its building's first layer over the walls up to the top of the grid (the mesher
 * reads it a column at a time). A table of the columns makes a cell's zone a lookup.
 */
export function zoneOf(buildings: readonly Building[], dims: GridDims): ZoneOf {
  const { nx, ny, x0, y0, h0 } = dims;
  const list = buildings.slice(0, CUT.zones);
  const minK = list.map((b) => floorCell(b, h0) + WALL_CELLS + 1);
  const grow = CUT.grow * CELL;
  const reaches = (b: Building, x: number, y: number): boolean =>
    x >= b.area.x0 - grow && x <= b.area.x1 + grow && y >= b.area.y0 - grow && y <= b.area.y1 + grow;
  const column = new Int8Array(list.length ? nx * ny : 0).fill(-1);
  for (const [z, b] of list.entries()) {
    const iA = Math.max(0, Math.floor((b.area.x0 - grow - x0) / CELL)), iB = Math.min(nx - 1, Math.ceil((b.area.x1 + grow - x0) / CELL));
    const jA = Math.max(0, Math.floor((b.area.y0 - grow - y0) / CELL)), jB = Math.min(ny - 1, Math.ceil((b.area.y1 + grow - y0) / CELL));
    for (let j = jA; j <= jB; j++) {
      const y = y0 + (j + 0.5) * CELL;
      for (let i = iA; i <= iB; i++) {
        const x = x0 + (i + 0.5) * CELL;
        if (!reaches(b, x, y)) continue;
        const c = i + nx * j, was = column[c];
        if (was < 0 || distTo(b.area, x, y) < distTo(list[was].area, x, y)) column[c] = z;
      }
    }
  }
  const zone = (i: number, j: number, k: number): number => {
    if (i < 0 || j < 0 || i >= nx || j >= ny || !column.length) return -1;
    const z = column[i + nx * j];
    return z >= 0 && k >= minK[z] ? z : -1;
  };
  const at = (x: number, y: number, z: number): number => {
    let best = -1, bestD = Infinity;
    for (const [n, b] of list.entries()) {
      if (!reaches(b, x, z)) continue;
      const d = distTo(b.area, x, z);
      if (d < bestD) { best = n; bestD = d; }
    }
    return best >= 0 && Math.floor((y - h0) / CELL) >= minK[best] ? best : -1;
  };
  return Object.assign(zone, { at });
}

/**
 * Whether `p` (map metres) is inside `b`: within its area inset by `margin` (a negative margin grows it), and from
 * INSIDE_BELOW under its floor to INSIDE_ABOVE over it.
 */
export function inside(b: Building, p: Pos, margin: number): boolean {
  const a = b.area;
  return p.x >= a.x0 + margin && p.x <= a.x1 - margin && p.y >= a.y0 + margin && p.y <= a.y1 - margin
    && p.h >= b.floorH - INSIDE_BELOW && p.h <= b.floorH + INSIDE_ABOVE;
}

/**
 * What the camera does now: `followed`, where the agent it follows is (map metres), or null; `target`, the point it looks
 * at; `cameraDist`, how far it is from there (metres); `lookDown`, how far below level it looks (radians).
 */
export interface CutView { followed: Pos | null; target: Pos; cameraDist: number; lookDown: number }

/**
 * The buildings whose roofs are cut now, at most CUT.max, in the buildings' order.
 * - Following: the building the followed agent is in, once it is CUT.enterM inside the walls; one already cut (`wasCut`)
 *   stays cut until the agent is more than CUT.leaveM outside them. Walking past a wall cuts nothing.
 * - Not following: the building whose area holds the point the camera looks at, when the camera is at most CUT.nearM from
 *   it and looks down at it at CUT.lookDown or more.
 */
export function chooseCuts(buildings: readonly Building[], view: CutView, wasCut: ReadonlySet<string>): string[] {
  const out: string[] = [];
  const { followed, target } = view;
  const near = view.cameraDist <= CUT.nearM && view.lookDown >= CUT.lookDown;
  for (const b of buildings) {
    if (out.length >= CUT.max) break;
    const cut = followed
      ? inside(b, followed, CUT.enterM) || (wasCut.has(b.id) && inside(b, followed, -CUT.leaveM))
      : near && target.x >= b.area.x0 && target.x <= b.area.x1 && target.y >= b.area.y0 && target.y <= b.area.y1;
    if (cut) out.push(b.id);
  }
  return out;
}

/**
 * Each roof zone's fade, 0 (whole) to 1 (gone), in `fade` (the shaders' uniform array). A zone eases towards 1 while it is
 * cut and back to 0 when not, over CUT.fadeOut and CUT.fadeIn on the strong ease-out; a turn half way starts from where it
 * is, taking that share of the time, so a roof never jumps. Under reduced motion it is there at once.
 */
export class RoofFades {
  readonly fade = new Float32Array(CUT.zones);
  private readonly from = new Float64Array(CUT.zones);
  private readonly to = new Float64Array(CUT.zones);
  private readonly t = new Float64Array(CUT.zones);
  private readonly span = new Float64Array(CUT.zones);

  /** Moves every zone `dt` seconds on. True when a zone crossed half-faded, where a cut roof stops casting its shadow. */
  step(cut: ReadonlySet<number>, dt: number, reducedMotion: boolean): boolean {
    let crossed = false;
    for (let z = 0; z < CUT.zones; z++) {
      const want = cut.has(z) ? 1 : 0, was = this.fade[z];
      if (want !== this.to[z]) {
        this.from[z] = was;
        this.to[z] = want;
        this.t[z] = 0;
        this.span[z] = (want ? CUT.fadeOut : CUT.fadeIn) * Math.abs(want - was);
      }
      if (was === want) continue;
      this.t[z] += dt;
      const u = reducedMotion || this.span[z] <= 0 ? 1 : Math.min(1, this.t[z] / this.span[z]);
      const now = u >= 1 ? want : this.from[z] + (want - this.from[z]) * easeOut(u);
      this.fade[z] = now;
      if (was >= 0.5 !== now >= 0.5) crossed = true;
    }
    return crossed;
  }

  /** Every roof whole again at once (a new island). */
  reset(): void {
    for (const a of [this.fade, this.from, this.to, this.t, this.span]) a.fill(0);
  }
}

/** One uniform for every material that fades with the roofs: each zone's fade, as `RoofFades.fade`. */
export type ZoneFadeUniform = { value: Float32Array };

const ZONE_VERTEX = `attribute float aZone;
uniform float uZoneFade[${CUT.zones}];
varying float vZoneFade;
`;
const ZONE_FADE = `#include <begin_vertex>
  {
    int zone = int(floor(aZone + 0.5));
    vZoneFade = zone >= 0 && zone < ${CUT.zones} ? uZoneFade[zone] : 0.0;
  }`;
/** A 4 × 4 Bayer threshold at a pixel, (n + 0.5) / 16: a fragment whose threshold is below its fade is not drawn. */
const BAYER = `varying float vZoneFade;
float zoneBayer(vec2 p) {
  ivec2 c = ivec2(mod(floor(p), 4.0));
  int m[16] = int[16](0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5);
  return (float(m[c.y * 4 + c.x]) + 0.5) / 16.0;
}
`;

/**
 * Makes `material` fade with the roofs (Task 5.8). Its geometry carries `aZone` (a vertex or an instance attribute, −1 for
 * none). `draw`: a fragment is dropped where the 4 × 4 Bayer threshold is below its zone's fade, a dithered fade with no
 * blending, so neighbouring roofs never clip each other. `shadow` (a depth material for the shadow map): a zone faded half
 * way or more casts no shadow.
 */
export function fadeWithRoofs(material: THREE.Material, fade: ZoneFadeUniform, mode: 'draw' | 'shadow'): void {
  material.onBeforeCompile = (sh) => {
    sh.uniforms.uZoneFade = fade;
    sh.vertexShader = ZONE_VERTEX + sh.vertexShader.replace('#include <begin_vertex>', ZONE_FADE);
    sh.fragmentShader = (mode === 'draw' ? BAYER : 'varying float vZoneFade;\n') + sh.fragmentShader.replace('void main() {', mode === 'draw'
      ? 'void main() {\n  if (vZoneFade > 0.0 && zoneBayer(gl_FragCoord.xy) < vZoneFade) discard;'
      : 'void main() {\n  if (vZoneFade >= 0.5) discard;');
  };
  material.customProgramCacheKey = () => `aisland-roof-${mode}`;
}
