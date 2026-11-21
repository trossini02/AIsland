import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BURSTS, PARTICLE_MAX, ParticleLayer } from './particles';

const at = (y = 2) => new THREE.Vector3(1, y, 1);
/** Every live instance's matrix, flattened (lit mesh then glow mesh), for comparing two layers. */
function matrices(layer: ParticleLayer): number[] {
  return layer.meshes.flatMap((m) => Array.from(m.instanceMatrix.array.slice(0, m.count * 16)));
}
/** The y of every live instance. */
function ys(layer: ParticleLayer): number[] {
  return layer.meshes.flatMap((m) => Array.from({ length: m.count }, (_, i) => m.instanceMatrix.array[i * 16 + 13]));
}

describe('ParticleLayer (Task 5.5): one pool of small voxel particles', () => {
  it('a burst adds its count', () => {
    const layer = new ParticleLayer(new THREE.Scene(), false);
    layer.emit('chips', at());
    expect(layer.count).toBe(BURSTS.chips.count);
    expect(BURSTS.chips.count).toBe(7);
  });

  it('particles fall, fade and are gone after their life', () => {
    const layer = new ParticleLayer(new THREE.Scene(), false);
    layer.emit('chips', at(5));
    const mean = (xs: number[]): number => xs.reduce((u, v) => u + v, 0) / xs.length;
    const scales = (): number[] => { const m = layer.meshes[0]; return Array.from({ length: m.count }, (_, i) => m.instanceMatrix.array[i * 16]); };
    const run = (to: number, from: number): void => { for (let t = from; t < to - 1e-9; t += 0.05) layer.update(0.05); };
    run(0.2, 0);
    const fullSize = mean(scales());
    run(0.25, 0.2);
    const high = mean(ys(layer));
    run(0.45, 0.25);
    expect(layer.count).toBe(7);
    expect(mean(ys(layer))).toBeLessThan(high - 0.1);                // past the top of the arc: falling
    expect(mean(scales())).toBeLessThan(fullSize);                    // into the last half of life: shrinking
    expect(Math.max(...scales())).toBeLessThanOrEqual(BURSTS.chips.size[1] + 1e-6);
    run(BURSTS.chips.life[1] + 0.1, 0.45);
    expect(layer.count).toBe(0);
    expect(layer.meshes[0].count).toBe(0);
  });

  it('never more than 600 at once; the oldest go first', () => {
    const layer = new ParticleLayer(new THREE.Scene(), false);
    layer.emit('chips', at());                                       // the oldest: lit, in wood browns
    for (let i = 0; i < 130; i++) layer.emit('sparks', at());        // 650 more: all unlit
    expect(layer.count).toBe(PARTICLE_MAX);
    layer.update(0.01);
    expect(layer.meshes[0].count).toBe(0);                            // every chip was pushed out
    expect(layer.meshes[1].count).toBe(PARTICLE_MAX);
    layer.emit('dust', at(), undefined, 1);                          // a newcomer takes the oldest spark's place
    layer.update(0.01);
    expect(layer.count).toBe(PARTICLE_MAX);
    expect(layer.meshes[0].count).toBe(1);                            // the newest is there
    expect(layer.meshes[1].count).toBe(PARTICLE_MAX - 1);
  });

  it('an empty pool is cleared once, then left alone', () => {
    const layer = new ParticleLayer(new THREE.Scene(), false);
    layer.emit('sparks', at());
    layer.update(0.01);
    for (let i = 0; i < 5; i++) layer.update(0.1);
    const [lit] = layer.meshes;
    const version = lit.instanceMatrix.version;
    layer.update(0.01);
    expect(lit.instanceMatrix.version).toBe(version);
  });

  it('the same emits give the same particles', () => {
    const run = (): number[] => {
      const layer = new ParticleLayer(new THREE.Scene(), false);
      layer.emit('stone', at()); layer.emit('sparks', at(3), new THREE.Vector3(1, 0, 0)); layer.update(0.2); layer.emit('petals', at());
      layer.update(0.1);
      return matrices(layer);
    };
    const a = run(), b = run();
    expect(a.length).toBeGreaterThan(0);
    expect(a).toEqual(b);
  });

  it('none sinks below the ground it was emitted over', () => {
    const layer = new ParticleLayer(new THREE.Scene(), false);
    for (const k of Object.keys(BURSTS) as (keyof typeof BURSTS)[]) layer.emit(k, at(2));
    for (let i = 0; i < 120; i++) {
      layer.update(1 / 60);
      for (const y of ys(layer)) expect(y).toBeGreaterThanOrEqual(2 - 1e-6);
    }
  });

  it('a burst flown from above the ground (Task 5.6: chips off a trunk) falls to the floor it is given, and no lower', () => {
    const layer = new ParticleLayer(new THREE.Scene(), false);
    layer.emit('chips', at(2.9), undefined, undefined, 2);
    let lowest = Infinity;
    for (let i = 0; i < 40; i++) {
      layer.update(1 / 60);
      for (const y of ys(layer)) { expect(y).toBeGreaterThanOrEqual(2 - 1e-6); lowest = Math.min(lowest, y); }
    }
    expect(lowest).toBeLessThan(2.5);                                   // they fell well below where they flew from
  });

  it('under reduced motion it emits nothing', () => {
    const layer = new ParticleLayer(new THREE.Scene(), true);
    layer.emit('splash', at());
    expect(layer.count).toBe(0);
  });

  it('dispose removes its meshes from the scene', () => {
    const scene = new THREE.Scene();
    const layer = new ParticleLayer(scene, false);
    expect(scene.children.length).toBeGreaterThan(0);
    layer.dispose();
    expect(scene.children).toHaveLength(0);
  });
});
