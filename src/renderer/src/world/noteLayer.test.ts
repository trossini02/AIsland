import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { NoteLayer } from './noteLayer';

/** Every note the layer draws (it and all it hangs from visible), as world-space boxes. */
function notes(scene: THREE.Scene): THREE.Box3[] {
  const out: THREE.Box3[] = [];
  scene.updateMatrixWorld(true);
  scene.traverseVisible((o) => { if (o.name === 'music-note') out.push(new THREE.Box3().setFromObject(o)); });
  return out;
}

describe('NoteLayer (Task 7.4): small notes over an agent playing music', () => {
  const head = new THREE.Vector3(3, 2, 4);
  const at = (id: string) => (id === 'agent-1' ? head : null);

  it('floats a few notes just above the player\'s head, and none once it stops', () => {
    const scene = new THREE.Scene();
    const layer = new NoteLayer(scene, false);
    layer.set('agent-1', 'flute');
    layer.update(0.3, at);
    const boxes = notes(scene);
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    for (const b of boxes) {
      const c = b.getCenter(new THREE.Vector3());
      expect(Math.hypot(c.x - head.x, c.z - head.z)).toBeLessThan(1);
      expect(c.y).toBeGreaterThan(head.y);
      expect(c.y).toBeLessThan(head.y + 1.5);
    }
    layer.set('agent-1', null);
    layer.update(0.1, at);
    expect(notes(scene)).toEqual([]);
  });

  it('drifts with motion, and stays still under reduced motion', () => {
    for (const reduced of [true, false]) {
      const scene = new THREE.Scene();
      const layer = new NoteLayer(scene, reduced);
      layer.set('agent-1', 'drum');
      layer.update(0.016, at);
      const before = notes(scene).map((b) => b.min.toArray());
      layer.update(0.4, at);
      const after = notes(scene).map((b) => b.min.toArray());
      expect(after.length).toBe(before.length);
      if (reduced) expect(after).toEqual(before);
      else expect(after).not.toEqual(before);
    }
  });

  it('hides the notes of a player that is not drawn, and cleans up', () => {
    const scene = new THREE.Scene();
    const layer = new NoteLayer(scene, true);
    layer.set('agent-2', 'flute');
    layer.update(0.1, at);
    expect(notes(scene)).toEqual([]);
    layer.dispose();
    expect(scene.children).toEqual([]);
  });
});
