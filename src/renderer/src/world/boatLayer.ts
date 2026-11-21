import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { isSolid } from '../../../shared/blocks';
import type { WorldObject } from '../../../shared/entities';
import { bearingDeg, type XY } from '../../../shared/geometry';
import { CELL, type VoxelGrid } from '../../../sim/voxels';
import { lerpBearing } from './bearing';

/** One block of the boat's voxel model: size and centre in metres (the water line is y = 0, the bow points to +Z). */
type Part = { s: [number, number, number]; at: [number, number, number]; c: number };

const HULL = 0x7a4e2c, RAIL = 0xc79a5b, FLOOR = 0xa8794a, SEAT = 0xd2a868, STRIPE = 0xefe6cf;

/**
 * The port's boat (Task 5.4): an open wooden skiff, 2.3 m long and 1 m wide, with a cream stripe under its rail, a seat
 * amidships for its one rider and a little foredeck at the bow. It has no mast: the boats' ring passes under the dock's
 * end and the pier, whose decks are 0.5 m over the sea underneath, and the whole hull stays under that (0.35 m). It fits
 * inside the sim's boat radius (1.25 m), and lying bow to the island its 0.5 m half-width keeps it off the Full dock.
 * Original shapes.
 */
const BOAT_PARTS: Part[] = [
  { s: [0.7, 0.1, 1.9], at: [0, -0.12, -0.05], c: HULL },                 // the bottom, under the water line
  { s: [0.8, 0.08, 1.9], at: [0, -0.04, -0.05], c: FLOOR },               // floor boards
  { s: [0.1, 0.45, 1.8], at: [-0.45, 0.075, -0.1], c: HULL },             // the sides
  { s: [0.1, 0.45, 1.8], at: [0.45, 0.075, -0.1], c: HULL },
  { s: [0.11, 0.08, 1.8], at: [-0.455, 0.2, -0.1], c: STRIPE },
  { s: [0.11, 0.08, 1.8], at: [0.455, 0.2, -0.1], c: STRIPE },
  { s: [0.12, 0.05, 1.8], at: [-0.45, 0.325, -0.1], c: RAIL },            // the rails, the hull's highest line (0.35 m)
  { s: [0.12, 0.05, 1.8], at: [0.45, 0.325, -0.1], c: RAIL },
  { s: [0.9, 0.45, 0.1], at: [0, 0.075, -1.05], c: HULL },                // the stern
  { s: [0.92, 0.05, 0.12], at: [0, 0.325, -1.05], c: RAIL },
  { s: [0.1, 0.45, 0.2], at: [-0.35, 0.075, 0.9], c: HULL },              // the bow narrows in steps to its stem
  { s: [0.1, 0.45, 0.2], at: [0.35, 0.075, 0.9], c: HULL },
  { s: [0.6, 0.06, 0.2], at: [0, 0.29, 0.9], c: RAIL },                   // foredeck
  { s: [0.3, 0.5, 0.2], at: [0, 0.1, 1.1], c: HULL },                     // stem
  { s: [0.32, 0.05, 0.22], at: [0, 0.325, 1.1], c: RAIL },
  { s: [0.8, 0.06, 0.32], at: [0, 0.22, -0.05], c: SEAT },                // the rider's seat (its top 0.25 m: the sim's RIDE_H)
  { s: [0.8, 0.06, 0.24], at: [0, 0.22, -0.82], c: SEAT },                // a stern seat
];

function boatGeometry(): THREE.BufferGeometry {
  const boxes = BOAT_PARTS.map((p) => {
    const g = new THREE.BoxGeometry(...p.s).translate(...p.at).toNonIndexed();
    const col = new THREE.Color(p.c);
    const n = g.getAttribute('position').count;
    g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: n }, () => [col.r, col.g, col.b]).flat(), 3));
    return g;
  });
  const geo = mergeGeometries(boxes, false);
  boxes.forEach((g) => g.dispose());
  return geo;
}

/** How far over a rider's feet a deck counts as overhead: the height of the rider sitting up. */
const HEADROOM = 1.3;

/**
 * True when something solid is over a rider at (x, y), feet at h: its boat is passing under the dock's end or the pier
 * (the boats' ring runs beneath both), so the rider ducks.
 */
export function underDeck(grid: VoxelGrid, x: number, y: number, h: number): boolean {
  const [i, j, k0] = grid.cellOf(x, y, h + CELL);
  if (i < 0 || j < 0 || i >= grid.dims.nx || j >= grid.dims.ny) return false;
  const k1 = Math.min(grid.dims.nh - 1, grid.cellOf(x, y, h + HEADROOM)[2]);
  for (let k = Math.max(0, k0); k <= k1; k++) if (isSolid(grid.get(i, j, k))) return true;
  return false;
}

/** How far a rider may be from where its boat is drawn and still sit in it (the boat sails about 3 m a second). */
const SEAT_REACH = 4;
/** A boat that moves farther than this between two updates jumped (a new island at a reset): it is put straight there. */
const JUMP = 10;
/** How long past its newest update a boat under way carries on along its way (updates come about once a second). */
const CARRY_ON = 1.5;
/** Below this speed (m per island second) a boat keeps its heading. */
const STILL = 0.3;

interface Sample { t: number; x: number; y: number }
interface BoatView {
  obj: WorldObject; root: THREE.Group; samples: Sample[];
  /** Compass bearing of its bow, in degrees (0 north, 90 east), as the agents' facing. */
  heading: number;
  /** Where it was drawn on its own last time, and when, for its heading. */
  at: XY | null; atT: number;
}

/** The bearing from `p` to the middle of the island: a moored boat at the port lies bow to it, clear of the dock. */
const toIsland = (p: XY): number => bearingDeg(p, { x: 0, y: 0 });
const underWay = (o: WorldObject): boolean => o.state.voyage !== undefined && o.state.voyage !== null;

/**
 * The port's boats in the live view (Task 5.4). Their moves arrive as object changes about once an island second; each
 * change is kept with the island time it came at, and a boat is drawn gliding between them at the view's own render time,
 * carrying on along its way past the newest one until the next comes, so it never stalls. A boat with its rider aboard is
 * drawn under the rider (`seat`), so the two never drift apart. The bow turns the way the boat goes. A boat lies bow to
 * the island when it first shows, when it jumps, and once it is moored at the port again, so it never lies across the dock.
 */
export class BoatLayer {
  private readonly boats = new Map<string, BoatView>();
  private readonly geo = boatGeometry();
  private readonly mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });

  constructor(private readonly scene: THREE.Scene) {}

  get count(): number { return this.boats.size; }

  rootOf(id: string): THREE.Object3D | undefined { return this.boats.get(id)?.root; }

  /** Every boat among `objects`, as they are at island time `t` (a new island, or a run opened again). */
  set(objects: WorldObject[], t: number): void {
    for (const id of [...this.boats.keys()]) this.remove(id);
    for (const o of objects) if (o.kind === 'boat') this.upsert(o, t);
  }

  /** A boat as it is at island time `t`. */
  upsert(o: WorldObject, t: number): void {
    let view = this.boats.get(o.id);
    if (!view) {
      const root = new THREE.Group();
      const hull = new THREE.Mesh(this.geo, this.mat);
      hull.name = 'boat';
      root.add(hull);
      this.scene.add(root);
      view = { obj: o, root, samples: [], heading: toIsland(o.pos), at: null, atT: t };
      this.boats.set(o.id, view);
      this.place(view, o.pos, view.heading);
    }
    view.obj = o;
    const s = view.samples;
    const last = s[s.length - 1];
    const jumped = !!last && Math.hypot(o.pos.x - last.x, o.pos.y - last.y) > JUMP;
    if (last && (t < last.t || jumped)) {
      s.length = 0;
      view.at = null;
      if (jumped) view.heading = toIsland(o.pos);
    } else if (last && last.t === t) s.pop();
    s.push({ t, x: o.pos.x, y: o.pos.y });
    if (s.length > 6) s.shift();
  }

  remove(id: string): void {
    const view = this.boats.get(id);
    if (!view) return;
    this.scene.remove(view.root);
    this.boats.delete(id);
  }

  /** Draws every boat where it is at render time `T` (island seconds); `dt` is real seconds since the last call. */
  update(T: number, dt: number): void {
    for (const view of this.boats.values()) {
      const p = this.estimate(view, T);
      if (view.at && T > view.atT) {
        const moving = Math.hypot(p.x - view.at.x, p.y - view.at.y) / (T - view.atT) > STILL;
        const portMoored = !moving && !underWay(view.obj) && view.obj.state.stop === 'port';
        const target = moving ? bearingDeg(view.at, p) : portMoored ? toIsland(p) : null;
        if (target !== null) view.heading = lerpBearing(view.heading, target, Math.min(1, dt * 5));
      }
      view.at = p;
      view.atT = T;
      this.place(view, p, view.heading);
    }
  }

  /**
   * If `agentId` rides a boat that is drawn near `at` (within SEAT_REACH), draws that boat right under it, facing its way,
   * and returns true: the agent sits in it. Otherwise (no boat, or still hopping in from the landing) false.
   */
  seat(agentId: string, at: XY, facing: number): boolean {
    for (const view of this.boats.values()) {
      if (view.obj.state.riderId !== agentId) continue;
      if (!view.at || Math.hypot(at.x - view.at.x, at.y - view.at.y) > SEAT_REACH) return false;
      view.heading = facing;
      this.place(view, at, facing);
      return true;
    }
    return false;
  }

  /** Where the boat is at T: between the updates either side of it, or carried on along its way past the newest one. */
  private estimate(view: BoatView, T: number): XY {
    const s = view.samples;
    if (s.length === 0) return { x: view.obj.pos.x, y: view.obj.pos.y };
    let k = s.length - 1;
    while (k > 0 && s[k].t > T) k--;
    const a = s[k];
    if (k < s.length - 1) {
      const b = s[k + 1];
      const u = b.t > a.t ? Math.min(1, Math.max(0, (T - a.t) / (b.t - a.t))) : 0;
      return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u };
    }
    if (!underWay(view.obj) || k === 0 || T <= a.t) return { x: a.x, y: a.y };
    const prev = s[k - 1];
    const ahead = Math.min(T - a.t, CARRY_ON) / (a.t - prev.t);
    return { x: a.x + (a.x - prev.x) * ahead, y: a.y + (a.y - prev.y) * ahead };
  }

  private place(view: BoatView, p: XY, heading: number): void {
    view.root.position.set(p.x, view.obj.pos.h, p.y);                 // sim (x, y, h) → three.js (x, h, y)
    view.root.rotation.y = Math.PI - (heading * Math.PI) / 180;       // bearing 0 = north = −Z, as the agents
  }

  dispose(): void {
    for (const id of [...this.boats.keys()]) this.remove(id);
    this.geo.dispose();
    this.mat.dispose();
  }
}
