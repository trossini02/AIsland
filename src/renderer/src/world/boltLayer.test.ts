import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { BOLT_FLASH, BOLT_TRAVEL, BoltLayer } from './boltLayer';

/** The centre of every visible object with this name. */
function centres(scene: THREE.Scene, name: string): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  scene.updateMatrixWorld(true);
  scene.traverseVisible((o) => { if (o.name === name) out.push(new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3())); });
  return out;
}

describe('BoltLayer (Task 7.9): a shot of fire flies from the shooter to where it hit', () => {
  const from = new THREE.Vector3(0, 1, 0), to = new THREE.Vector3(6, 1, 0);

  it('sends a fireball along the way, then flashes where it lands, then is gone', () => {
    const scene = new THREE.Scene();
    const layer = new BoltLayer(scene, false);
    layer.shoot(from, to);
    layer.update(BOLT_TRAVEL / 2);
    const [mid] = centres(scene, 'fire-bolt');
    expect(mid.x).toBeGreaterThan(1);
    expect(mid.x).toBeLessThan(5);
    expect(centres(scene, 'fire-flash')).toHaveLength(0);
    layer.update(BOLT_TRAVEL / 2 + 0.01);
    expect(centres(scene, 'fire-bolt')).toHaveLength(0);
    const [flash] = centres(scene, 'fire-flash');
    expect(flash.distanceTo(to)).toBeLessThan(0.3);
    layer.update(BOLT_FLASH);
    expect(centres(scene, 'fire-flash')).toHaveLength(0);
    expect(layer.count).toBe(0);
    layer.dispose();
  });

  it('under reduced motion nothing travels: a brief still flash where it landed', () => {
    const scene = new THREE.Scene();
    const layer = new BoltLayer(scene, true);
    layer.shoot(from, to);
    layer.update(0.01);
    expect(centres(scene, 'fire-bolt')).toHaveLength(0);
    const [a] = centres(scene, 'fire-flash');
    expect(a.distanceTo(to)).toBeLessThan(0.3);
    layer.update(0.1);
    const [b] = centres(scene, 'fire-flash');
    expect(b.distanceTo(a)).toBeLessThan(1e-9);
    layer.update(BOLT_FLASH);
    expect(layer.count).toBe(0);
    layer.dispose();
  });

  it('lets its pale core show through the orange shell (review M5)', () => {
    const scene = new THREE.Scene();
    const layer = new BoltLayer(scene, false);
    layer.shoot(from, to);
    layer.update(0.05);
    const ball = scene.getObjectByName('fire-bolt')!;
    const [shell, core] = ball.children as THREE.Mesh[];
    const size = (m: THREE.Mesh) => new THREE.Box3().setFromObject(m).getSize(new THREE.Vector3()).x;
    expect(size(core)).toBeLessThan(size(shell));                    // the core sits inside the shell...
    const shellMat = shell.material as THREE.MeshBasicMaterial;
    expect(shellMat.transparent).toBe(true);                         // ...so the shell lets it show
    expect(shellMat.opacity).toBeLessThan(0.75);
    expect(shellMat.depthWrite).toBe(false);
    layer.dispose();
  });

  it('keeps several shots apart and caps how many fly at once', () => {
    const scene = new THREE.Scene();
    const layer = new BoltLayer(scene, false);
    for (let i = 0; i < 20; i++) layer.shoot(from, to);
    expect(layer.count).toBeLessThanOrEqual(8);
    layer.dispose();
    expect(scene.children).toHaveLength(0);
  });
});
