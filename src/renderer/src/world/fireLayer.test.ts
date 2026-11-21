import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { VoxelGrid } from '../../../sim/voxels';
import { FireLayer } from './fireLayer';

const grid = new VoxelGrid();
const cell = (x: number, y: number, h: number) => grid.index(...grid.cellOf(x, y, h));

/** The meshes the layer drew, by name, and the world matrix of instance n of one of them. */
function meshes(scene: THREE.Scene): Map<string, THREE.InstancedMesh> {
  const out = new Map<string, THREE.InstancedMesh>();
  scene.traverse((o) => { if (o instanceof THREE.InstancedMesh) out.set(o.name, o); });
  return out;
}
const matrixOf = (m: THREE.InstancedMesh, n: number): number[] => { const x = new THREE.Matrix4(); m.getMatrixAt(n, x); return x.toArray(); };

describe('FireLayer (Task 4.5)', () => {
  it('draws flames on each burning cell, at its centre, and smoke over some of them; ends take them away', () => {
    const scene = new THREE.Scene();
    const layer = new FireLayer(scene, true);
    const cells = [cell(0, 0, 1.1), cell(0.25, 0, 1.1), cell(0.5, 0, 1.1), cell(5, 5, 3)];
    layer.set(grid, cells);
    layer.update(0.016);
    const m = meshes(scene);
    expect(m.get('fire-flame')!.count).toBe(4);
    expect(m.get('fire-core')!.count).toBe(4);
    expect(m.get('fire-smoke')!.count).toBeGreaterThan(0);
    const p = new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(matrixOf(m.get('fire-flame')!, 3)));
    const c = grid.centerOf(...grid.fromIndex(cells[3]));
    expect(p.x).toBeCloseTo(c.x, 1);
    expect(p.z).toBeCloseTo(c.y, 1);
    expect(p.y).toBeGreaterThan(c.h - 0.2);
    layer.apply(grid, [cell(9, 9, 2)], [cells[0], cells[1]]);
    layer.update(0.016);
    expect(layer.count).toBe(3);
    expect(m.get('fire-flame')!.count).toBe(3);
    layer.set(grid, []);
    layer.update(0.016);
    expect(m.get('fire-flame')!.count).toBe(0);
    layer.dispose();
  });

  it('flickers with motion, and holds still under reduced motion', () => {
    for (const reduced of [true, false]) {
      const scene = new THREE.Scene();
      const layer = new FireLayer(scene, reduced);
      layer.set(grid, [cell(0, 0, 1.1)]);
      layer.update(0.016);
      const flame = meshes(scene).get('fire-flame')!;
      const before = matrixOf(flame, 0);
      layer.update(0.3);
      expect(matrixOf(flame, 0)).toEqual(reduced ? before : expect.not.arrayContaining([NaN]));
      if (!reduced) expect(matrixOf(flame, 0)).not.toEqual(before);
      layer.dispose();
    }
  });

  it('grows past its first room for 2,000 burning cells', () => {
    const scene = new THREE.Scene();
    const layer = new FireLayer(scene, true);
    const many: number[] = [];
    for (let n = 0; n < 2000; n++) many.push(cell(-20 + (n % 100) * 0.25, -20 + Math.floor(n / 100) * 0.25, 1.1));
    layer.apply(grid, many.slice(0, 10), []);
    layer.update(0.016);
    layer.apply(grid, many, []);
    layer.update(0.016);
    expect(meshes(scene).get('fire-flame')!.count).toBe(2000);
    layer.dispose();
  });

  // Task 5.12 (from Task 5.8's review): a burning roof that is cut away for the camera takes its flames with it, so they no
  // longer float over the open house; when the roof comes back, so do they. Cells the test does not hide keep burning.
  it('draws no flame or smoke on a cell it is told to hide (a cut roof), and draws it again once it is not', () => {
    const scene = new THREE.Scene();
    const layer = new FireLayer(scene, true);
    const roof = [cell(0, 0, 3), cell(0.25, 0, 3), cell(0.5, 0, 3)], wall = cell(0, 0, 1.1);
    layer.set(grid, [...roof, wall]);
    layer.update(0.016);
    const m = meshes(scene);
    const smokeAll = m.get('fire-smoke')!.count;
    const cut = new Set(roof);
    layer.hideWhere((c) => cut.has(c));
    layer.update(0.016);
    expect([m.get('fire-flame')!.count, m.get('fire-core')!.count]).toEqual([1, 1]);
    expect(m.get('fire-smoke')!.count).toBeLessThanOrEqual(1);
    const p = new THREE.Vector3().setFromMatrixPosition(new THREE.Matrix4().fromArray(matrixOf(m.get('fire-flame')!, 0)));
    expect(p.y).toBeLessThan(2);                                       // the wall's flame, not a roof's
    expect(layer.count).toBe(4);                                       // still burning: only not drawn
    cut.add(cell(0.75, 0, 3));
    layer.apply(grid, [cell(0.75, 0, 3)], []);                         // a roof cell catching fire while cut is hidden too
    layer.update(0.016);
    expect(m.get('fire-flame')!.count).toBe(1);
    cut.clear();                                                       // the roof comes back
    layer.hideWhere((c) => cut.has(c));
    layer.update(0.016);
    expect(m.get('fire-flame')!.count).toBe(5);
    expect(m.get('fire-smoke')!.count).toBeGreaterThanOrEqual(smokeAll);
    layer.hideWhere(null);
    layer.update(0.016);
    expect(m.get('fire-flame')!.count).toBe(5);
    layer.dispose();
  });
});
