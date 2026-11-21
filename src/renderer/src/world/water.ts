import * as THREE from 'three';

const SEA_COLOUR = 0x2c7cb8;

/**
 * The ripple both waters share (Task 8.0e): two slow crossing swells and a finer chop, which brighten and darken the
 * colour a little and catch a glint on their crests. It only changes the colour, never a vertex, so a boat, a swimmer
 * and a soaker stay exactly where the sim puts them. `uWaterTime` stands still under reduced motion.
 */
const RIPPLE = `#include <color_fragment>
  {
    vec2 p = vWaterXZ;
    float swell = sin(p.x * 0.55 + uWaterTime * 0.9) * sin(p.y * 0.47 - uWaterTime * 0.7);
    float chop = sin((p.x + p.y) * 1.3 + uWaterTime * 1.6) * sin((p.x - p.y) * 0.9 - uWaterTime * 1.1);
    float w = swell + 0.5 * chop;
    diffuseColor.rgb *= 1.0 + 0.05 * w;
    diffuseColor.rgb += vec3(0.035, 0.045, 0.05) * smoothstep(1.1, 1.45, w);
  }`;

/** Adds the ripple to a Lambert material, reading `time` (shared by every water) as `uWaterTime`. */
function ripple(m: THREE.MeshLambertMaterial, time: { value: number }): THREE.MeshLambertMaterial {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uWaterTime = time;
    sh.vertexShader = 'varying vec2 vWaterXZ;\n' + sh.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\nvWaterXZ = (modelMatrix * vec4(transformed, 1.0)).xz;');
    sh.fragmentShader = 'uniform float uWaterTime;\nvarying vec2 vWaterXZ;\n' + sh.fragmentShader.replace('#include <color_fragment>', RIPPLE);
  };
  m.customProgramCacheKey = () => 'aisland-water';
  return m;
}

/**
 * The island's water surfaces (Task 8.0e): the open sea (a plane over a sandy floor) and the voxel water (streams, ponds,
 * the onsen), see-through, with one gentle ripple between them. With reduced motion the ripple is a still picture.
 */
export class WaterSurface {
  readonly sea: THREE.MeshLambertMaterial;
  readonly voxel: THREE.MeshLambertMaterial;
  private readonly t = { value: 0 };

  constructor(private readonly reducedMotion: boolean) {
    this.sea = ripple(new THREE.MeshLambertMaterial({ color: SEA_COLOUR, transparent: true, opacity: 0.8, depthWrite: false }), this.t);
    this.voxel = ripple(new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.74, depthWrite: false }), this.t);
  }

  /** Island-independent seconds the ripple has run (0 under reduced motion). */
  get time(): number { return this.t.value; }

  /** Moves the ripple to `seconds` (wall-clock time); nothing moves under reduced motion. */
  update(seconds: number): void {
    if (!this.reducedMotion) this.t.value = seconds;
  }

  dispose(): void {
    this.sea.dispose();
    this.voxel.dispose();
  }
}
