import * as THREE from 'three';
import type { Decor } from './decor';
import { BOTTOM, FACES } from './mesher';
import { fadeWithRoofs, type ZoneFadeUniform, type ZoneOf } from './roofCut';

/** Chunks per region side: decorations are drawn per region (a few draw calls each), so an edit rebuilds only its region. */
const REGION = 4;
/** Tufts farther than this from the camera (metres, plus the region's reach) are too small to see, and aren't drawn. */
const TUFT_RANGE = 75;

/** A grass tuft: three thin blades of different heights in a unit footprint (x, z in −0.5…0.5, y 0…1), no bottom faces. */
function tuftGeometry(): THREE.BufferGeometry {
  const blades: [x: number, z: number, w: number, h: number][] = [[-0.24, -0.16, 0.24, 1], [0.2, 0.08, 0.24, 0.7], [-0.04, 0.3, 0.22, 0.55]];
  const pos: number[] = [], nrm: number[] = [], idx: number[] = [];
  const faces = FACES.filter((_, f) => f !== BOTTOM).map((f) => [f.n, f.corners] as const);   // the voxel faces, unit cube 0..1
  for (const [bx, bz, w, h] of blades) {
    for (const [n, c] of faces) {
      const v = pos.length / 3;
      for (let q = 0; q < 12; q += 3) {
        pos.push(bx - w / 2 + c[q] * w, c[q + 1] * h, bz - w / 2 + c[q + 2] * w);
        nrm.push(...n);
      }
      idx.push(v, v + 1, v + 2, v, v + 2, v + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setIndex(idx);
  return g;
}

/**
 * Window glass (Task 5.10, P8): see-through at `opacity`, drawn after the ponds (1) and the sea (2), and glowing warm at
 * night, `colour` at `strength` × the night (0 by day, 1 at night): every pane alike, with no light of its own.
 */
const GLASS = { opacity: 0.4, renderOrder: 3, colour: 0xffc27a, strength: 0.9 };
/**
 * Task 5.11: the props' glowing parts (a lantern's window, a lamp's glass) glow `colour` at `strength` × the night, with no
 * light of their own (no point lights).
 */
const PROP_GLOW = { colour: 0xffc27a, strength: 1 };

interface Region { tufts: THREE.InstancedMesh | null; boxes: THREE.InstancedMesh | null; glass: THREE.InstancedMesh | null; centre: THREE.Vector3; reach: number }

/**
 * Draws the decorations (Task 8.0e): tufts, hanging leaves, window and door frames, sills and eaves, as instanced boxes,
 * one pair of meshes per region of 4 × 4 chunks. Tufts sway a little in the breeze, in the vertex shader only (nothing
 * per frame on the CPU), and stand still under reduced motion; far ones aren't drawn. Leaves, frames and eaves cast
 * shadows; tufts only receive them. Task 5.8: each box has the roof zone its centre lies in (`ZoneOf.at`, −1 for none), so
 * a roof's eaves fade with it and cast no shadow once it is cut.
 *
 * Task 5.10: the window panes are a third mesh per region, see-through and casting no shadow, glowing warm at night
 * (`setNight`); and each generated building's own pieces (`setBuilding`) are drawn with the boxes of the region its first
 * piece stands in, so they cost no draw call of their own.
 *
 * Task 5.11: the props of the places and the town's buildings (`setProps`) are one box mesh for the island, fading with
 * their roof zones like the boxes (the town hall's cupola), and one mesh of their glowing parts, lit at night (`setNight`).
 */
export class DecorLayer {
  private readonly chunks = new Map<number, Decor[]>();
  private readonly regions = new Map<number, Region>();
  private readonly dirty = new Set<number>();
  private readonly tuftGeo = tuftGeometry();
  private readonly boxGeo = new THREE.BoxGeometry(1, 1, 1);
  private readonly tuftMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  private readonly boxMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  private readonly glassMat = new THREE.MeshLambertMaterial({
    color: 0xffffff, flatShading: true, transparent: true, opacity: GLASS.opacity, depthWrite: false, emissive: GLASS.colour, emissiveIntensity: 0,
  });
  /** Each generated building's own pieces (Task 5.10), by its id, and the region they are drawn with. */
  private readonly buildings = new Map<string, { region: number; decor: Decor[] }>();
  /** The place props (Task 5.11): their boxes and their glowing parts, one mesh each; and the glow's material. */
  private props: { boxes: THREE.InstancedMesh | null; glow: THREE.InstancedMesh | null } = { boxes: null, glow: null };
  /** The props drawn now, as written out (Task 5.12): the very same list set again is left as it is. */
  private propsKey = '[]';
  private readonly glowMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, emissive: PROP_GLOW.colour, emissiveIntensity: 0 });
  /** The boxes' shadow: none from those whose roof is cut (Task 5.8). */
  private readonly boxDepth = new THREE.MeshDepthMaterial();
  /** Which roof each box fades with (Task 5.8), for the island now: none until it is set. */
  private zones: ZoneOf | null = null;
  private readonly sway = { value: 0 };
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly c = new THREE.Color();
  private readonly up = new THREE.Vector3(0, 1, 0);
  private shown = 0;

  /** Where chunk (0, 0) starts (three.js metres), set with each island (see setOrigin). */
  private readonly origin = new THREE.Vector3();
  private readonly pos = new THREE.Vector3();
  private readonly size = new THREE.Vector3();

  constructor(
    private readonly scene: THREE.Scene, private readonly reducedMotion: boolean, private readonly chunkSize: number, roofFade: ZoneFadeUniform,
  ) {
    fadeWithRoofs(this.boxMat, roofFade, 'draw');
    fadeWithRoofs(this.glassMat, roofFade, 'draw');
    fadeWithRoofs(this.glowMat, roofFade, 'draw');
    fadeWithRoofs(this.boxDepth, roofFade, 'shadow');
    this.tuftMat.onBeforeCompile = (sh) => {
      sh.uniforms.uSwayTime = this.sway;
      sh.vertexShader = 'uniform float uSwayTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 root = instanceMatrix[3].xyz;
          float sway = sin(uSwayTime * 1.6 + root.x * 0.9 + root.z * 0.7) + 0.5 * sin(uSwayTime * 2.7 + root.x * 1.7);
          transformed.x += 0.06 * sway * position.y;
        #endif`);
    };
    this.tuftMat.customProgramCacheKey = () => 'aisland-tuft';
  }

  /** How many decorations are drawn (for e2e and dev tools). */
  get count(): number { return this.shown; }

  /** The breeze's clock (0 under reduced motion; for e2e). */
  get swayTime(): number { return this.sway.value; }

  /** The island's north-west corner (three.js x and z of chunk (0, 0)), so each region knows where it is. */
  setOrigin(x: number, z: number): void { this.origin.set(x, 0, z); }

  /** The island's roof zones (Task 5.8), or null for none: set before its chunks, so every region is drawn with them. */
  setZones(zones: ZoneOf | null): void { this.zones = zones; }

  /** A chunk's decorations, worked out again (see decorChunk); its region is redrawn on the next update. */
  setChunk(cx: number, cy: number, decor: Decor[]): void {
    this.chunks.set(cy * 4096 + cx, decor);
    this.dirty.add(Math.floor(cy / REGION) * 4096 + Math.floor(cx / REGION));
  }

  /**
   * A generated building's own pieces (Task 5.10, `buildingDecor`), worked out again: they replace its last ones (none:
   * it has none now), and the regions they leave and go to are redrawn on the next update.
   */
  setBuilding(id: string, decor: Decor[]): void {
    const was = this.buildings.get(id);
    if (was) this.dirty.add(was.region);
    if (!decor.length) { this.buildings.delete(id); return; }
    const region = this.regionAt(decor[0].x, decor[0].z);
    this.buildings.set(id, { region, decor });
    this.dirty.add(region);
  }

  /** A generated building's own pieces as last set (Task 5.10 fix round 1, for e2e and dev tools): none for an unknown id. */
  buildingPieces(id: string): readonly Decor[] { return this.buildings.get(id)?.decor ?? []; }

  /**
   * The place props (Task 5.11, `placeProps`), worked out again: they replace the last ones at once, drawn with the roof
   * zones set now. True when anything that casts a shadow went or came (the shadows want drawing again). Task 5.12: the very
   * same list again changes nothing (false).
   */
  setProps(list: readonly (Decor & { glow?: true })[]): boolean {
    const key = JSON.stringify(list);
    if (key === this.propsKey) return false;
    const had = this.dropProps();
    this.propsKey = key;
    const glow = list.filter((p) => p.glow), plain = list.filter((p) => !p.glow);
    this.props = { boxes: this.instanced(plain, this.boxGeo, this.boxMat, false), glow: this.instanced(glow, this.boxGeo, this.glowMat, false) };
    if (this.props.boxes) this.props.boxes.name = 'props';
    if (this.props.glow) this.props.glow.name = 'props-glow';
    this.shown += list.length;
    return had || list.length > 0;
  }

  /** How bright the windows and the props' lamps glow (Tasks 5.10 and 5.11, P8): 0 by day, 1 at night. */
  setNight(night: number): void {
    this.glassMat.emissiveIntensity = GLASS.strength * night;
    this.glowMat.emissiveIntensity = PROP_GLOW.strength * night;
  }

  clear(): void {
    for (const key of [...this.regions.keys()]) this.dropRegion(key);
    this.dropProps();
    this.chunks.clear();
    this.buildings.clear();
    this.dirty.clear();
    this.shown = 0;
  }

  /** One stand-in of each kind of mesh this layer draws (for compiling their shaders ahead of time; not added to the scene). */
  standIns(): THREE.Object3D[] {
    return ([[this.tuftGeo, this.tuftMat], [this.boxGeo, this.boxMat], [this.boxGeo, this.glassMat], [this.boxGeo, this.glowMat]] as const).map(([geo, mat]) => {
      const m = new THREE.InstancedMesh(geo, mat, 1);
      if (mat === this.boxMat) m.customDepthMaterial = this.boxDepth;
      m.setColorAt(0, this.c.setHex(0xffffff));
      m.castShadow = mat !== this.glassMat;
      m.receiveShadow = true;
      return m;
    });
  }

  /** True while some region waits to be redrawn. */
  get pending(): boolean { return this.dirty.size > 0; }

  /**
   * Redraws up to `budget` of the regions whose chunks changed (the rest wait for the next call, so a whole island's worth
   * after a load is spread over a few frames), shows the tufts near the camera, and moves the breeze to `seconds`. Returns
   * true when anything that casts a shadow was redrawn.
   */
  update(camera: THREE.Camera, seconds: number, budget = Infinity): boolean {
    let casters = false;
    for (const key of this.dirty) {
      if (budget-- <= 0) break;
      casters = this.buildRegion(key) || casters;
      this.dirty.delete(key);
    }
    for (const r of this.regions.values()) {
      if (r.tufts) r.tufts.visible = camera.position.distanceTo(r.centre) < TUFT_RANGE + r.reach;
    }
    if (!this.reducedMotion) this.sway.value = seconds;
    return casters;
  }

  dispose(): void {
    this.clear();
    this.tuftGeo.dispose();
    this.boxGeo.dispose();
    this.tuftMat.dispose();
    this.boxMat.dispose();
    this.glassMat.dispose();
    this.glowMat.dispose();
    this.boxDepth.dispose();
  }

  /** Takes the place props away (Task 5.11); true when there were any. */
  private dropProps(): boolean {
    let had = false;
    for (const m of [this.props.boxes, this.props.glow]) {
      if (!m) continue;
      this.scene.remove(m);
      this.shown -= m.count;
      m.geometry.dispose();                         // its own copy of the box
      m.dispose();
      had = true;
    }
    this.props = { boxes: null, glow: null };
    this.propsKey = '[]';
    return had;
  }

  /** The key of the region holding the point (x, z) (three.js metres). */
  private regionAt(x: number, z: number): number {
    const span = REGION * this.chunkSize;
    const rx = Math.max(0, Math.floor((x - this.origin.x) / span)), rz = Math.max(0, Math.floor((z - this.origin.z) / span));
    return rz * 4096 + rx;
  }

  private buildRegion(key: number): boolean {
    const hadBoxes = !!this.regions.get(key)?.boxes;
    this.dropRegion(key);
    const rx = key % 4096, ry = Math.floor(key / 4096);
    const tufts: Decor[] = [], boxes: Decor[] = [], glass: Decor[] = [];
    const sort = (d: Decor): void => { (d.kind === 'tuft' ? tufts : d.kind === 'glass' ? glass : boxes).push(d); };
    for (let cy = ry * REGION; cy < (ry + 1) * REGION; cy++) {
      for (let cx = rx * REGION; cx < (rx + 1) * REGION; cx++) for (const d of this.chunks.get(cy * 4096 + cx) ?? []) sort(d);
    }
    for (const b of this.buildings.values()) if (b.region === key) for (const d of b.decor) sort(d);
    const all = tufts.length + boxes.length + glass.length;
    if (!all) return hadBoxes;
    const region: Region = {
      tufts: this.instanced(tufts, this.tuftGeo, this.tuftMat, true),
      boxes: this.instanced(boxes, this.boxGeo, this.boxMat, false),
      glass: this.instanced(glass, this.boxGeo, this.glassMat, false),
      centre: new THREE.Vector3(),
      reach: (REGION * this.chunkSize) / Math.SQRT2,
    };
    // The region's middle, at the height of its decorations.
    const some = tufts.length ? tufts : boxes.length ? boxes : glass;
    let h = 0;
    for (const d of some) h += d.y;
    region.centre.set((rx + 0.5) * REGION * this.chunkSize + this.origin.x, h / some.length, (ry + 0.5) * REGION * this.chunkSize + this.origin.z);
    if (region.tufts) region.tufts.castShadow = false;
    if (region.glass) {
      region.glass.castShadow = false;                // the sun shines in through a window
      region.glass.renderOrder = GLASS.renderOrder;
      region.glass.name = 'decor-glass';
    }
    this.regions.set(key, region);
    this.shown += all;
    return hadBoxes || boxes.length > 0;
  }

  /**
   * The region's tufts (sharing one geometry), boxes or panes. The boxes and the panes get a copy of the box of their own,
   * with each one's roof zone as an instance attribute (Task 5.8); it goes with the region.
   */
  private instanced(list: Decor[], geo: THREE.BufferGeometry, mat: THREE.Material, tuft: boolean): THREE.InstancedMesh | null {
    if (!list.length) return null;
    let own = geo;
    if (!tuft) {
      own = geo.clone();
      const zone = new Float32Array(list.length);
      list.forEach((d, n) => { zone[n] = this.zones ? this.zones.at(d.x, d.y, d.z) : -1; });
      own.setAttribute('aZone', new THREE.InstancedBufferAttribute(zone, 1));
    }
    const mesh = new THREE.InstancedMesh(own, mat, list.length);
    if (!tuft) mesh.customDepthMaterial = this.boxDepth;
    list.forEach((d, n) => {
      this.q.setFromAxisAngle(this.up, (d.turn * Math.PI) / 2);
      this.m.compose(this.pos.set(d.x, tuft ? d.y - d.sy / 2 : d.y, d.z), this.q, this.size.set(d.sx, d.sy, d.sz));
      if (d.slope) {
        // A sloped box (Task 5.12 fix round 1): the unit box sheared, its height rising by `rise` across its `along` side.
        const r = d.slope.rise, t = d.sy - Math.abs(r);
        this.m.set(d.sx, 0, 0, d.x, d.slope.along === 'x' ? r : 0, t, d.slope.along === 'z' ? r : 0, d.y, 0, 0, d.sz, d.z, 0, 0, 0, 1);
      }
      mesh.setMatrixAt(n, this.m);
      mesh.setColorAt(n, this.c.setHex(d.colour));
    });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.name = tuft ? 'decor-tufts' : 'decor-boxes';
    this.scene.add(mesh);
    return mesh;
  }

  private dropRegion(key: number): void {
    const r = this.regions.get(key);
    if (!r) return;
    for (const m of [r.tufts, r.boxes, r.glass]) {
      if (!m) continue;
      this.scene.remove(m);
      this.shown -= m.count;
      m.dispose();
    }
    r.boxes?.geometry.dispose();                    // the region's own copies of the box
    r.glass?.geometry.dispose();
    this.regions.delete(key);
  }
}
