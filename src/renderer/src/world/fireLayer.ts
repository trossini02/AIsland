import * as THREE from 'three';
import type { VoxelGrid } from '../../../sim/voxels';

/** Flame tones (each cell gets one, so a burning wall is not one flat colour), the cores' and the smoke's. Original look. */
const FLAMES = [0xff5a1a, 0xff7a1f, 0xff9426, 0xe8461c];
const CORES = [0xffd65a, 0xffe98a, 0xffc23d];
const SMOKE = 0x5b5652;
/** One flame per burning cell: a body a hair bigger than the block (so it wraps it), a core that pokes out of its top. */
const BODY = 0.27, CORE_W = 0.15, CORE_H = 0.32;
/** Smoke rises from about one cell in three: a puff climbs this high over this long, swelling then thinning away. */
const SMOKE_EVERY = 3, SMOKE_RISE = 1.8, SMOKE_SECONDS = 2.6, SMOKE_SIZE = 0.34;

/** A burning cell's flame. `hidden`: not drawn now (Task 5.12: its cell is in a cut roof), worked out when the cells or the test change. */
interface Flame { cell: number; x: number; y: number; h: number; phase: number; smoke: boolean; tone: number; core: number; hidden: boolean }

function hash(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * The flames on burning cells (Task 4.5): each burning cell gets an orange flame voxel with a bright core that flickers,
 * and about one in three sends up a puff of smoke. Three instanced meshes, so 2,000 burning cells stay cheap. With
 * reduced motion everything holds still (the flames are drawn once, the smoke hangs over its cell). Task 5.12: cells the
 * view hides (`hideWhere`: a roof cut away for the camera) keep burning but are not drawn.
 */
export class FireLayer {
  private readonly cells = new Map<number, Flame>();
  private readonly geo = new THREE.BoxGeometry(1, 1, 1);
  private readonly flameMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  private readonly coreMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  private readonly smokeMat = new THREE.MeshLambertMaterial({ color: SMOKE, transparent: true, opacity: 0.5, depthWrite: false });
  private readonly colour = new THREE.Color();
  private flame: THREE.InstancedMesh;
  private core: THREE.InstancedMesh;
  private smoke: THREE.InstancedMesh;
  private dirty = true;
  private hide: ((cell: number) => boolean) | null = null;
  private time = 0;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();

  constructor(private readonly scene: THREE.Scene, private readonly reducedMotion: boolean) {
    [this.flame, this.core, this.smoke] = this.meshes(64);
  }

  /** How many cells are burning in the picture. */
  get count(): number { return this.cells.size; }

  /** How many burning cells are drawn now (Task 5.12: not those `hideWhere` hides), as of the last update. */
  get drawn(): number { return this.flame.count; }

  /**
   * Which burning cells not to draw (Task 5.12): those `hidden` says, from now and each time the cells change, until it is
   * called again (null: draw them all). The view calls it again whenever a cut roof crosses half-faded.
   */
  hideWhere(hidden: ((cell: number) => boolean) | null): void {
    this.hide = hidden;
    this.dirty = true;
  }

  /** Everything burning on a freshly loaded island. */
  set(grid: VoxelGrid, cells: number[]): void {
    this.cells.clear();
    this.apply(grid, cells, []);
  }

  /** Cells that caught fire, and cells that stopped burning (burned away or put out). */
  apply(grid: VoxelGrid, started: number[], ended: number[]): void {
    for (const cell of started) {
      const c = grid.centerOf(...grid.fromIndex(cell));
      const h = hash(cell);
      this.cells.set(cell, {
        cell, hidden: false, x: c.x, y: c.y, h: c.h, phase: (h % 1000) / 1000 * Math.PI * 2, smoke: h % SMOKE_EVERY === 0,
        tone: FLAMES[(h >>> 10) % FLAMES.length], core: CORES[(h >>> 14) % CORES.length],
      });
    }
    for (const cell of ended) this.cells.delete(cell);
    this.dirty = true;
  }

  /** Call once per rendered frame. */
  update(dt: number): void {
    if (this.reducedMotion && !this.dirty) return;
    this.time += this.reducedMotion ? 0 : dt;
    const recolour = this.dirty;                                   // instances are numbered afresh only when cells change
    if (this.dirty) {
      this.fit();
      for (const f of this.cells.values()) f.hidden = this.hide?.(f.cell) ?? false;
    }
    this.dirty = false;
    const t = this.time;
    let n = 0, k = 0;
    for (const f of this.cells.values()) {
      if (f.hidden) continue;
      if (recolour) {
        this.flame.setColorAt(n, this.colour.setHex(f.tone));
        this.core.setColorAt(n, this.colour.setHex(f.core));
      }
      // sim (x, y, h) → three.js (x, h, y). The body breathes up and down, the core licks higher out of phase.
      const lick = this.reducedMotion ? 0 : Math.sin(t * 9 + f.phase) * Math.sin(t * 5.3 + f.phase * 1.7);
      const body = BODY * (1 + 0.14 * lick);
      this.put(this.flame, n, f.x, f.h + (body - BODY) / 2 + 0.02, f.y, BODY, body, BODY);
      const coreH = CORE_H * (1 + 0.3 * (this.reducedMotion ? 0 : Math.sin(t * 11 + f.phase * 2.3)));
      this.put(this.core, n, f.x, f.h - BODY / 2 + coreH / 2 + 0.12, f.y, CORE_W, coreH, CORE_W);
      n++;
      if (!f.smoke) continue;
      const u = this.reducedMotion ? 0.35 : ((t / SMOKE_SECONDS + f.phase / (Math.PI * 2)) % 1);
      const size = SMOKE_SIZE * Math.sin(Math.PI * Math.min(1, u * 1.15 + 0.08)) * (0.8 + 0.6 * u);
      this.put(this.smoke, k++, f.x + 0.1 * Math.sin(f.phase + u * 3), f.h + BODY / 2 + 0.15 + u * SMOKE_RISE, f.y, size, size, size);
    }
    for (const [mesh, count] of [[this.flame, n], [this.core, n], [this.smoke, k]] as const) {
      mesh.count = count;
      mesh.instanceMatrix.needsUpdate = true;
      if (recolour && mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  dispose(): void {
    for (const mesh of [this.flame, this.core, this.smoke]) { this.scene.remove(mesh); mesh.dispose(); }
    for (const x of [this.geo, this.flameMat, this.coreMat, this.smokeMat]) x.dispose();
  }

  private put(mesh: THREE.InstancedMesh, i: number, x: number, y: number, z: number, sx: number, sy: number, sz: number): void {
    this.m.compose(this.p.set(x, y, z), this.q, this.s.set(Math.max(1e-4, sx), Math.max(1e-4, sy), Math.max(1e-4, sz)));
    mesh.setMatrixAt(i, this.m);
  }

  /** Room for every burning cell: the meshes are made again, twice as big, when they run out. */
  private fit(): void {
    if (this.flame.instanceMatrix.count >= this.cells.size) return;
    for (const mesh of [this.flame, this.core, this.smoke]) { this.scene.remove(mesh); mesh.dispose(); }
    [this.flame, this.core, this.smoke] = this.meshes(this.cells.size * 2);
  }

  private meshes(room: number): [THREE.InstancedMesh, THREE.InstancedMesh, THREE.InstancedMesh] {
    const make = (mat: THREE.Material, name: string): THREE.InstancedMesh => {
      const mesh = new THREE.InstancedMesh(this.geo, mat, room);
      mesh.name = name;
      mesh.count = 0;
      mesh.frustumCulled = false;
      this.scene.add(mesh);
      return mesh;
    };
    const smoke = make(this.smokeMat, 'fire-smoke');
    smoke.renderOrder = 3;
    return [make(this.flameMat, 'fire-flame'), make(this.coreMat, 'fire-core'), smoke];
  }
}
