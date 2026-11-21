import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { WaterSurface } from './water';

// Task 8.0e (spec §14.4): the sea and the voxel water share one gently moving surface, still under reduced motion. The
// motion lives in the fragment shader only: no vertex moves, so boats, swimmers and soakers stay where the sim puts them.

/** Runs a material's shader hook on a stand-in for three.js's Lambert shader, and returns what it made. */
function compiled(m: THREE.Material): { uniforms: Record<string, { value: unknown }>; vertexShader: string; fragmentShader: string } {
  const shader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: 'void main() {\n#include <begin_vertex>\n#include <project_vertex>\n}',
    fragmentShader: 'void main() {\n#include <color_fragment>\n}',
  };
  (m.onBeforeCompile as (s: typeof shader, r: unknown) => void)(shader, null);
  return shader;
}

describe('WaterSurface', () => {
  it('gives the sea and the voxel water one shared time, and moves only the colour', () => {
    const w = new WaterSurface(false);
    const sea = compiled(w.sea), voxel = compiled(w.voxel);
    expect(sea.uniforms.uWaterTime).toBeDefined();
    expect(sea.uniforms.uWaterTime).toBe(voxel.uniforms.uWaterTime);
    for (const s of [sea, voxel]) {
      expect(s.fragmentShader).toContain('uWaterTime');
      expect(s.vertexShader).not.toMatch(/transformed\s*(\.\w+)?\s*[+\-*]?=/);   // no vertex is displaced
    }
    w.dispose();
  });

  it('moves with time, and stays still under reduced motion', () => {
    const moving = new WaterSurface(false), still = new WaterSurface(true);
    for (const t of [0.5, 3, 12.25]) { moving.update(t); still.update(t); }
    expect(moving.time).toBe(12.25);
    expect(still.time).toBe(0);
    const u = compiled(still.voxel).uniforms.uWaterTime as { value: number };
    expect(u.value).toBe(0);
    moving.dispose();
    still.dispose();
  });

  it('keeps the voxel water see-through and the sea over its sandy floor', () => {
    const w = new WaterSurface(false);
    for (const m of [w.sea, w.voxel]) {
      expect(m.transparent).toBe(true);
      expect(m.opacity).toBeGreaterThan(0.6);
      expect(m.opacity).toBeLessThan(0.9);
      expect(m.depthWrite).toBe(false);
    }
    expect(w.voxel.vertexColors).toBe(true);
    w.dispose();
  });
});
