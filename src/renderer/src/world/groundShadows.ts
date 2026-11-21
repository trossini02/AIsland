import * as THREE from 'three';
import { isSolid } from '../../../shared/blocks';
import { CELL, type VoxelGrid } from '../../../sim/voxels';

/** How far down (metres) a body's shadow looks for ground; above that it casts none. */
const SHADOW_REACH = 12;

/**
 * The height of the ground under a body at (x, z) (three.js metres) whose feet are at height `h`: the top of the first
 * solid block at or below its feet (the ground under a jump, the trunk it climbs, the step it stands on). Null when
 * nothing is within SHADOW_REACH below, or the point is off the grid.
 */
export function groundBelow(grid: VoxelGrid, x: number, z: number, h: number): number | null {
  const { nx, ny, x0, y0, h0 } = grid.dims;
  const i = Math.floor((x - x0) / CELL), j = Math.floor((z - y0) / CELL);
  if (i < 0 || j < 0 || i >= nx || j >= ny) return null;
  const feet = Math.floor((h - h0) / CELL + 1e-6);
  const top = Math.min(grid.dims.nh - 1, feet), bottom = Math.max(0, feet - Math.round(SHADOW_REACH / CELL));
  for (let k = top; k >= bottom; k--) if (isSolid(grid.get(i, j, k))) return h0 + (k + 1) * CELL;
  return null;
}

/** The soft round shadow's alpha map: full in the middle, falling off to nothing at the edge. */
function blobTexture(size = 64): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot((x + 0.5) / size - 0.5, (y + 0.5) / size - 0.5) * 2;
      const t = Math.min(1, Math.max(0, (r - 0.3) / 0.7));
      data.fill(Math.round(255 * (1 - t * t * (3 - 2 * t))), (y * size + x) * 4, (y * size + x) * 4 + 4);   // alphaMap reads green
    }
  }
  const tex = new THREE.DataTexture(data, size, size);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Soft shadows on the ground under the agents and the zombies (Task 8.0e). The island's shadows are drawn only when the
 * light moves, so bodies that walk about don't cast into them; each gets this soft patch instead, stretched away from the
 * sun or the moon as it gets low, and as dark as the island's own shadows. One draw call for all of them.
 */
export class GroundShadows {
  private readonly geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  private readonly tex = blobTexture();
  private readonly mat = new THREE.MeshBasicMaterial({
    color: 0x000000, alphaMap: this.tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  private readonly mesh: THREE.InstancedMesh;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();
  private readonly up = new THREE.Vector3(0, 1, 0);
  /** Which way a shadow falls along the ground (x, z), and how far it stretches for each metre across. */
  private dx = 0;
  private dz = 1;
  private stretch = 0;
  private n = 0;

  constructor(private readonly scene: THREE.Scene, capacity = 64) {
    this.mesh = new THREE.InstancedMesh(this.geo, this.mat, capacity);
    this.mesh.name = 'ground-shadows';
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    scene.add(this.mesh);
  }

  /** How many are drawn now (for e2e and dev tools). */
  get count(): number { return this.mesh.count; }

  /** The light's direction (towards it, three.js axes) and how dark the island's shadows are now (0–1). */
  setLight(dir: readonly [number, number, number], strength: number): void {
    const flat = Math.hypot(dir[0], dir[2]);
    this.dx = flat > 1e-6 ? -dir[0] / flat : 0;
    this.dz = flat > 1e-6 ? -dir[2] / flat : 1;
    this.stretch = Math.min(1.2, (0.45 * flat) / Math.max(0.2, dir[1]));
    this.mat.opacity = Math.min(0.55, 0.85 * strength);
  }

  /** Starts a frame's shadows. */
  begin(): void { this.n = 0; }

  /** One shadow on the ground at (x, y, z) for a body `width` metres across. */
  add(x: number, y: number, z: number, width: number): void {
    if (this.n >= this.mesh.instanceMatrix.count) return;
    const length = width * (1 + this.stretch);
    const shift = (length - width) / 2;
    this.p.set(x + this.dx * shift, y + 0.02, z + this.dz * shift);
    this.q.setFromAxisAngle(this.up, Math.atan2(this.dx, this.dz));
    this.s.set(width, 1, length);
    this.mesh.setMatrixAt(this.n++, this.m.compose(this.p, this.q, this.s));
  }

  /** Ends a frame's shadows. */
  end(): void {
    this.mesh.count = this.n;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.mesh.dispose();
    this.geo.dispose();
    this.tex.dispose();
    this.mat.dispose();
  }
}
