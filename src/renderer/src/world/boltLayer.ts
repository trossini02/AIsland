import * as THREE from 'three';

/** How long a fireball flies from the shooter to where it lands, and how long the flash there lasts (real seconds). */
export const BOLT_TRAVEL = 0.35;
export const BOLT_FLASH = 0.3;
/** At most this many shots show at once; an older one gives way. */
const MAX_SHOTS = 8;
/** The same warm tones as the island's flames (fireLayer), unlit so they read at night. */
const OUTER = 0xff7a1a, CORE = 0xffe08a;

interface Shot { from: THREE.Vector3; to: THREE.Vector3; t: number; ball: THREE.Group; flash: THREE.Group }

/**
 * Shots of fire (Task 7.9, shoot_fire): a small voxel fireball, a see-through orange block round a pale yellow core (so the
 * core glows through it), flies from the shooter's hands to where the shot went, then a short flash there swells and is gone. Under reduced motion nothing
 * travels (Ruling HL): there is only the flash, held still for its moment.
 */
export class BoltLayer {
  private readonly root = new THREE.Group();
  private readonly shots: Shot[] = [];
  private readonly outerGeo = new THREE.BoxGeometry(0.22, 0.22, 0.22);
  private readonly coreGeo = new THREE.BoxGeometry(0.13, 0.13, 0.13);
  private readonly flashGeo = new THREE.BoxGeometry(0.5, 0.5, 0.5);
  private readonly outerMat = new THREE.MeshBasicMaterial({ color: OUTER, transparent: true, opacity: 0.6, depthWrite: false });
  private readonly coreMat = new THREE.MeshBasicMaterial({ color: CORE });
  private readonly flashMat = new THREE.MeshBasicMaterial({ color: OUTER, transparent: true, opacity: 0.8, depthWrite: false });

  constructor(private readonly scene: THREE.Scene, private readonly reducedMotion: boolean) {
    this.root.name = 'fire-bolts';
    scene.add(this.root);
  }

  /** How many shots are showing. */
  get count(): number { return this.shots.length; }

  /** A shot from `from` (the shooter's hands) to `to`, in three.js coordinates. */
  shoot(from: THREE.Vector3, to: THREE.Vector3): void {
    if (this.shots.length >= MAX_SHOTS) this.drop(this.shots[0]);
    const ball = new THREE.Group();
    ball.name = 'fire-bolt';
    ball.add(new THREE.Mesh(this.outerGeo, this.outerMat), new THREE.Mesh(this.coreGeo, this.coreMat));
    const flash = new THREE.Group();
    flash.name = 'fire-flash';
    flash.add(new THREE.Mesh(this.flashGeo, this.flashMat), new THREE.Mesh(this.coreGeo, this.coreMat));
    flash.position.copy(to);
    ball.position.copy(from);
    ball.visible = !this.reducedMotion;
    flash.visible = this.reducedMotion;
    this.root.add(ball, flash);
    this.shots.push({ from: from.clone(), to: to.clone(), t: this.reducedMotion ? BOLT_TRAVEL : 0, ball, flash });
  }

  /** Moves every shot on by dt real seconds. */
  update(dt: number): void {
    for (const s of [...this.shots]) {
      s.t += dt;
      if (s.t >= BOLT_TRAVEL + BOLT_FLASH) { this.drop(s); continue; }
      const flying = s.t < BOLT_TRAVEL;
      s.ball.visible = flying && !this.reducedMotion;
      s.flash.visible = !flying;
      if (flying) {
        s.ball.position.lerpVectors(s.from, s.to, s.t / BOLT_TRAVEL);
        s.ball.rotation.set(s.t * 9, s.t * 7, 0);                    // a tumbling block, so it reads as fire, not a box
      } else if (!this.reducedMotion) {
        const u = (s.t - BOLT_TRAVEL) / BOLT_FLASH;
        s.flash.scale.setScalar(0.6 + u * 0.9);
      }
    }
  }

  private drop(s: Shot): void {
    this.root.remove(s.ball, s.flash);
    this.shots.splice(this.shots.indexOf(s), 1);
  }

  dispose(): void {
    this.scene.remove(this.root);
    this.shots.length = 0;
    for (const x of [this.outerGeo, this.coreGeo, this.flashGeo, this.outerMat, this.coreMat, this.flashMat]) x.dispose();
  }
}
