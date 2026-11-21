import * as THREE from 'three';

/** The small things that fly off when something is chopped, mined, dug, struck, splashed, stepped on, shovelled or picked. */
export type ParticleKind = 'chips' | 'stone' | 'dirt' | 'sparks' | 'splash' | 'dust' | 'sand' | 'petals';
/** At most this many particles live at once; when the pool is full the oldest is reused. */
export const PARTICLE_MAX = 600;

interface Burst {
  count: number;
  colours: readonly number[];
  /** Outward speed (m/s), and the upward kick (m/s), each drawn between the two. */
  speed: [number, number];
  up: [number, number];
  /** Seconds a particle lives, and its size (metres): a voxel 0.04 to 0.1 m across. */
  life: [number, number];
  size: [number, number];
  /** Downward pull (m/s²). */
  gravity: number;
  /** Drawn unlit, so it shines at night. */
  glow?: true;
}

/** Starting values, each kind in its own colours: brief lives (0.2 to 1 s) that end by shrinking, never by sinking. */
export const BURSTS: Record<ParticleKind, Burst> = {
  chips: { count: 7, colours: [0x8a5a32, 0xb07a44, 0xd2a868], speed: [0.6, 1.4], up: [1.2, 2.4], life: [0.5, 0.8], size: [0.05, 0.1], gravity: 9 },
  stone: { count: 6, colours: [0x9a9a98, 0x7d7d7b, 0xb4b3ae], speed: [0.6, 1.5], up: [1.0, 2.2], life: [0.4, 0.7], size: [0.04, 0.09], gravity: 10 },
  dirt: { count: 6, colours: [0x6b4a2b, 0x7a5632, 0x573a22], speed: [0.4, 1.1], up: [1.0, 2.0], life: [0.4, 0.6], size: [0.05, 0.1], gravity: 10 },
  sparks: { count: 5, colours: [0xffd36a, 0xfff1b8], speed: [0.8, 2.0], up: [0.8, 1.8], life: [0.2, 0.3], size: [0.04, 0.07], gravity: 6, glow: true },
  splash: { count: 10, colours: [0xd6eef5, 0xffffff], speed: [0.5, 1.4], up: [1.6, 3.0], life: [0.4, 0.6], size: [0.04, 0.08], gravity: 10 },
  dust: { count: 5, colours: [0xd8ccb0], speed: [0.2, 0.6], up: [0.2, 0.7], life: [0.5, 0.8], size: [0.06, 0.1], gravity: 0.8 },
  sand: { count: 24, colours: [0xe3d49a, 0xc9b97c], speed: [0.3, 1.2], up: [0.9, 2.0], life: [0.6, 1.0], size: [0.04, 0.07], gravity: 8 },
  petals: { count: 4, colours: [0xf29bb8, 0xf7d046, 0xffffff, 0xc9a0f0], speed: [0.2, 0.7], up: [0.5, 1.2], life: [0.6, 0.9], size: [0.05, 0.08], gravity: 1.5 },
};

interface Particle {
  x: number; y: number; z: number; vx: number; vy: number; vz: number;
  age: number; g: number; life: number; size: number; floor: number; glow: boolean; colour: THREE.Color;
}

/** A counter hash: the same counter always gives the same number in [0, 1). */
function hash01(n: number): number {
  let h = Math.imul((n + 1) ^ 0x9e3779b9, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * One pool of particles (Task 5.5): small voxel cubes in two instanced meshes (lit, and unlit for the sparks), so the whole
 * thing is two draw calls. Each flies out, falls, comes to rest no lower than the height it was emitted over, and shrinks
 * away over its life. No `Math.random`: a counter hash, so the same emits give the same picture. Under reduced motion
 * nothing is emitted.
 */
export class ParticleLayer {
  private readonly live: Particle[] = [];
  private readonly geo = new THREE.BoxGeometry(1, 1, 1);
  private readonly litMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  private readonly glowMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  private readonly lit: THREE.InstancedMesh;
  private readonly glow: THREE.InstancedMesh;
  private counter = 0;
  /** Whether the last update drew any particle (so an empty pool costs nothing, and is cleared once). */
  private drawn = false;
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();

  constructor(private readonly scene: THREE.Scene, private readonly reducedMotion: boolean) {
    this.lit = this.mesh(this.litMat, 'particles');
    this.glow = this.mesh(this.glowMat, 'particles-glow');
    scene.add(this.lit, this.glow);
  }

  /** The two meshes: lit, then unlit (for tests). */
  get meshes(): [THREE.InstancedMesh, THREE.InstancedMesh] { return [this.lit, this.glow]; }

  /** How many particles are alive. */
  get count(): number { return this.live.length; }

  private mesh(mat: THREE.Material, name: string): THREE.InstancedMesh {
    const m = new THREE.InstancedMesh(this.geo, mat, PARTICLE_MAX);
    m.name = name;
    m.count = 0;
    m.frustumCulled = false;                       // they move every frame and live anywhere on the island
    m.castShadow = false;
    m.receiveShadow = false;
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(PARTICLE_MAX * 3), 3);
    return m;
  }

  private rand(lo: number, hi: number): number { return lo + (hi - lo) * hash01(this.counter++); }

  /**
   * A burst of `kind` at `at` (three.js metres, at the feet or the thing hit), leaning towards `dir` if given; `n`
   * particles instead of the kind's usual count. A particle never sinks below `floor`: `at.y` unless given (Task 5.6: a
   * chop's chips fly from the trunk at waist height and fall to the ground).
   */
  emit(kind: ParticleKind, at: THREE.Vector3, dir?: THREE.Vector3, n?: number, floor = at.y): void {
    if (this.reducedMotion) return;
    const b = BURSTS[kind];
    for (let i = 0; i < (n ?? b.count); i++) {
      const angle = this.rand(0, Math.PI * 2);
      const speed = this.rand(b.speed[0], b.speed[1]);
      const lean = dir ? speed * 1.4 : 0;
      const p: Particle = {
        x: at.x, y: at.y, z: at.z,
        vx: Math.cos(angle) * speed + (dir ? dir.x * lean : 0),
        vy: this.rand(b.up[0], b.up[1]) + (dir ? dir.y * lean : 0),
        vz: Math.sin(angle) * speed + (dir ? dir.z * lean : 0),
        age: 0, g: b.gravity, life: this.rand(b.life[0], b.life[1]), size: this.rand(b.size[0], b.size[1]),
        floor: Math.min(floor, at.y), glow: !!b.glow,
        colour: new THREE.Color(b.colours[Math.floor(hash01(this.counter++) * b.colours.length)]),
      };
      if (this.live.length >= PARTICLE_MAX) this.live.shift();
      this.live.push(p);
    }
  }

  /** Moves every particle on by dt real seconds and redraws the pool. */
  update(dt: number): void {
    if (!this.live.length && !this.drawn) return;
    const step = Math.min(dt, 0.1);
    let w = 0;
    for (const p of this.live) {
      p.age += step;
      if (p.age < p.life) this.live[w++] = p;
    }
    this.live.length = w;
    let nl = 0, ng = 0;
    for (const p of this.live) {
      p.vy -= p.g * step;
      p.x += p.vx * step; p.y += p.vy * step; p.z += p.vz * step;
      if (p.y <= p.floor) { p.y = p.floor; p.vy = 0; p.vx *= 0.8; p.vz *= 0.8; }
      // Full size for the first half of its life, then it shrinks away.
      const u = p.age / p.life;
      const k = u < 0.5 ? 1 : 2 * (1 - u);
      const mesh = p.glow ? this.glow : this.lit;
      const i = p.glow ? ng++ : nl++;
      this.m.compose(this.p.set(p.x, p.y + (p.size * k) / 2, p.z), this.q, this.s.setScalar(p.size * k));
      mesh.setMatrixAt(i, this.m);
      mesh.setColorAt(i, p.colour);
    }
    this.lit.count = nl; this.glow.count = ng;
    this.drawn = nl + ng > 0;
    this.lit.instanceMatrix.needsUpdate = true; this.glow.instanceMatrix.needsUpdate = true;
    if (this.lit.instanceColor) this.lit.instanceColor.needsUpdate = true;
    if (this.glow.instanceColor) this.glow.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.lit, this.glow);
    this.lit.dispose(); this.glow.dispose();
    this.geo.dispose(); this.litMat.dispose(); this.glowMat.dispose();
    this.live.length = 0;
  }
}
