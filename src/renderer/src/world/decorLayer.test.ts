import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Decor } from './decor';
import { DecorLayer } from './decorLayer';

// Task 5.10: window glass is drawn in a see-through mesh of its own that glows warm at night (P8), and a building's own
// pieces (footings, posts, shutters, a chimney) are drawn with the region's boxes, set and replaced per building.

const box = (kind: Decor['kind'], x: number, colour: number): Decor => ({ kind, x, y: 1, z: 1, sx: 0.2, sy: 0.2, sz: 0.2, turn: 0, colour });
const meshes = (scene: THREE.Scene, name: string): THREE.InstancedMesh[] =>
  scene.children.filter((o): o is THREE.InstancedMesh => o instanceof THREE.InstancedMesh && o.name === name);
const count = (scene: THREE.Scene, name: string): number => meshes(scene, name).reduce((n, m) => n + m.count, 0);

describe('DecorLayer (Task 5.10)', () => {
  it('glass is drawn in its own see-through mesh, after the water, casting no shadow, and glows warm at night, not by day', () => {
    const scene = new THREE.Scene();
    const layer = new DecorLayer(scene, false, 8, { value: new Float32Array(32) });
    layer.setChunk(0, 0, [box('glass', 1, 0xbcd9e6), box('trim', 2, 0x5b3a22)]);
    layer.update(new THREE.PerspectiveCamera(), 0);
    const [glass] = meshes(scene, 'decor-glass');
    expect(glass.count).toBe(1);
    expect(count(scene, 'decor-boxes')).toBe(1);
    const mat = glass.material as THREE.MeshLambertMaterial;
    expect(mat.transparent).toBe(true);
    expect(mat.opacity).toBeCloseTo(0.4, 6);
    expect(mat.depthWrite).toBe(false);
    expect(glass.renderOrder).toBeGreaterThan(2);                                     // after the sea (2) and the ponds (1)
    expect(glass.castShadow).toBe(false);
    layer.setNight(0);
    expect(mat.emissiveIntensity).toBe(0);
    layer.setNight(1);
    expect(mat.emissive.getHex()).toBe(0xffc27a);
    expect(mat.emissiveIntensity).toBeCloseTo(0.9, 6);
    layer.setNight(0.5);
    expect(mat.emissiveIntensity).toBeCloseTo(0.45, 6);
    layer.setNight(0);
    expect(mat.emissiveIntensity).toBe(0);
    expect(layer.standIns().some((m) => m instanceof THREE.InstancedMesh && m.material === mat)).toBe(true);
  });

  it("the place props (Task 5.11) are drawn in one box mesh and one that glows warm at night, fading with their roof's zone", () => {
    const scene = new THREE.Scene();
    const fade = { value: new Float32Array(32) };
    const layer = new DecorLayer(scene, false, 8, fade);
    layer.setZones(Object.assign(() => -1, { at: (x: number) => (x > 5 ? 3 : -1) }));
    expect(layer.setProps([box('cupola', 6, 0xefe6d2), box('lantern', 1, 0x9a9a95), { ...box('lantern', 1.1, 0xf3e3c0), glow: true }])).toBe(true);
    const [props] = meshes(scene, 'props'), [glow] = meshes(scene, 'props-glow');
    expect(props.count).toBe(2);
    expect(glow.count).toBe(1);
    expect(layer.count).toBe(3);
    expect([...(props.geometry.getAttribute('aZone').array as Float32Array)]).toEqual([3, -1]);   // the cupola fades with zone 3
    expect(props.castShadow).toBe(true);
    const mat = glow.material as THREE.MeshLambertMaterial;
    layer.setNight(0);
    expect(mat.emissiveIntensity).toBe(0);
    layer.setNight(1);
    expect(mat.emissive.getHex()).toBe(0xffc27a);
    expect(mat.emissiveIntensity).toBeCloseTo(1, 6);
    expect(layer.standIns().some((m) => m instanceof THREE.InstancedMesh && m.material === mat)).toBe(true);
    // Set again: replaced, not added to; none: nothing drawn; clear() takes them too.
    layer.setProps([box('bollard', 2, 0x45474d)]);
    expect(count(scene, 'props')).toBe(1);
    expect(count(scene, 'props-glow')).toBe(0);
    // Task 5.12 (Task 5.11's review, minor 6): the very same props again change nothing: the mesh stays, no shadow to redraw.
    const [kept] = meshes(scene, 'props');
    expect(layer.setProps([box('bollard', 2, 0x45474d)])).toBe(false);
    expect(meshes(scene, 'props')).toEqual([kept]);
    expect(layer.count).toBe(1);
    expect(layer.setProps([box('bollard', 2.5, 0x45474d)])).toBe(true);                // moved: drawn again
    expect(layer.setProps([])).toBe(true);                                             // the last one cast a shadow
    expect(count(scene, 'props')).toBe(0);
    expect(layer.setProps([])).toBe(false);
    layer.setProps([box('bollard', 2, 0x45474d)]);
    layer.clear();
    expect(count(scene, 'props')).toBe(0);
    expect(layer.count).toBe(0);
    expect(layer.setProps([box('bollard', 2, 0x45474d)])).toBe(true);                 // after clear(), drawn again
    expect(count(scene, 'props')).toBe(1);
  });

  // Task 5.12 fix round 1: the market's awning is one sloped slab a stripe, so each stripe runs down the slope unbroken.
  it('draws a sloped box sheared: its sides upright, its top and bottom rising by the slope across its length', () => {
    const scene = new THREE.Scene();
    const layer = new DecorLayer(scene, false, 8, { value: new Float32Array(32) });
    const slab: Decor & { glow?: true } = { kind: 'awning', x: 1, y: 3.235, z: 2, sx: 0.25, sy: 0.47, sz: 3, turn: 0, colour: 0xc0573e, slope: { along: 'z', rise: 0.4 } };
    layer.setProps([slab, { ...slab, x: 1.25, slope: { along: 'x', rise: -0.4 } }]);
    const [props] = meshes(scene, 'props');
    const corner = (n: number, x: number, y: number, z: number): number[] => {
      const m = new THREE.Matrix4();
      props.getMatrixAt(n, m);
      return new THREE.Vector3(x, y, z).applyMatrix4(m).toArray().map((v) => Math.round(v * 1000) / 1000);
    };
    // Along z: low at its north end (z 0.5), 0.4 m higher at its south end (z 3.5), 0.07 m thick, its sides upright.
    expect(corner(0, -0.5, -0.5, -0.5)).toEqual([0.875, 3, 0.5]);
    expect(corner(0, -0.5, 0.5, -0.5)).toEqual([0.875, 3.07, 0.5]);
    expect(corner(0, 0.5, -0.5, 0.5)).toEqual([1.125, 3.4, 3.5]);
    expect(corner(0, 0.5, 0.5, 0.5)).toEqual([1.125, 3.47, 3.5]);
    // Along x, falling: 0.4 m higher at its west end than at its east.
    expect(corner(1, -0.5, -0.5, 0)[1] - corner(1, 0.5, -0.5, 0)[1]).toBeCloseTo(0.4, 6);
  });

  it("a building's pieces are drawn with its region's boxes, replaced when they are set again, and gone with clear()", () => {
    const scene = new THREE.Scene();
    const layer = new DecorLayer(scene, false, 8, { value: new Float32Array(32) });
    const camera = new THREE.PerspectiveCamera();
    layer.setChunk(0, 0, [box('trim', 2, 0x5b3a22)]);
    layer.setBuilding('door#1', [box('post', 1, 0x4a3020), box('shutter', 1.5, 0xe0473c), box('glass', 1.2, 0xbcd9e6)]);
    layer.update(camera, 0);
    expect(count(scene, 'decor-boxes')).toBe(3);
    expect(count(scene, 'decor-glass')).toBe(1);
    expect(layer.count).toBe(4);
    layer.setBuilding('door#1', [box('post', 1, 0x4a3020)]);
    layer.update(camera, 0);
    expect(count(scene, 'decor-boxes')).toBe(2);
    expect(count(scene, 'decor-glass')).toBe(0);
    layer.clear();
    layer.update(camera, 0);
    expect(count(scene, 'decor-boxes')).toBe(0);
    expect(layer.count).toBe(0);
  });
});
