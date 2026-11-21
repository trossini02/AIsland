import { describe, expect, it } from 'vitest';
import { B } from '../../../shared/blocks';
import { CELL, VoxelGrid, type GridDims } from '../../../sim/voxels';
import { stampBuilding } from '../../../sim/worldgen/structures';
import { buildingsOf } from './buildings';
import { zoneOf } from './roofCut';
import { TagSight, lineBlocked } from './sightLine';

// A small island: 8 m across, ground at h = 0 (cells k < 12 are stone below h0 = -3).
const DIMS: GridDims = { nx: 32, ny: 32, nh: 40, x0: -4, y0: -4, h0: -3 };
function island(): VoxelGrid {
  const g = new VoxelGrid(DIMS);
  for (let i = 0; i < DIMS.nx; i++) for (let j = 0; j < DIMS.ny; j++) for (let k = 0; k < 12; k++) g.set(i, j, k, B.Stone);
  return g;
}
/** Fills the cells of the box [x0, x1) × [h0, h1) × [z0, z1) (three.js metres) with block `b`. */
function fill(g: VoxelGrid, b: number, x: [number, number], h: [number, number], z: [number, number]): void {
  const c = (v: number, o: number): number => Math.floor((v - o) / CELL);
  for (let i = c(x[0], DIMS.x0); i < c(x[1], DIMS.x0); i++)
    for (let k = c(h[0], DIMS.h0); k < c(h[1], DIMS.h0); k++)
      for (let j = c(z[0], DIMS.y0); j < c(z[1], DIMS.y0); j++) g.set(i, j, k, b);
}
const p = (x: number, y: number, z: number) => ({ x, y, z });

describe('lineBlocked (Task 8.1): whether a name tag is out of sight', () => {
  it('sees over open ground', () => {
    expect(lineBlocked(island(), p(0, 10, 3.9), p(0, 2, -2))).toBe(false);
  });

  it('is blocked by a wall, a roof or a hill between the camera and the head', () => {
    const wall = island();
    fill(wall, B.Planks, [-4, 4], [0, 3], [0, 0.25]);                 // a plank wall 3 m tall across the island
    expect(lineBlocked(wall, p(0, 1.5, 3.5), p(0, 1.9, -2))).toBe(true);
    const roof = island();
    fill(roof, B.Roof, [-2, 2], [2.5, 2.75], [-2, 2]);                // a roof over the head
    expect(lineBlocked(roof, p(0, 9, 3.9), p(0, 1.9, 0))).toBe(true);
    const hill = island();
    fill(hill, B.Grass, [-4, 4], [0, 2], [1, 2]);                     // a bank of earth
    expect(lineBlocked(hill, p(0, 1, 3.5), p(0, 1, -2))).toBe(true);
  });

  it('sees through leaves, water and the air', () => {
    const g = island();
    fill(g, B.Leaves, [-4, 4], [0, 3], [0, 0.5]);
    fill(g, B.Water, [-4, 4], [0, 3], [1, 1.5]);
    expect(lineBlocked(g, p(0, 1.5, 3.5), p(0, 1.9, -2))).toBe(false);
  });

  it("ignores the camera's own cell, and looks only between the two points", () => {
    const g = island();
    fill(g, B.Stone, [-0.25, 0.25], [4, 4.25], [3.5, 3.75]);          // the camera sits in a block (a clipped wall)
    expect(lineBlocked(g, p(0, 4.1, 3.6), p(0, 1.9, -2))).toBe(false);
    fill(g, B.Planks, [-4, 4], [0, 3], [-3, -2.75]);                  // a wall behind the head
    expect(lineBlocked(g, p(0, 4.1, 3.6), p(0, 1.9, -2))).toBe(false);
  });
});

describe('lineBlocked over a cut roof (Task 5.8)', () => {
  it('a tag inside a cut house shows; under its roof it hides', () => {
    const g = island();
    const area = { x0: -2, x1: 2, y0: -2, y1: 2 };                     // a 4 m house on the ground (h = 0), its door south
    const b = stampBuilding(g, { rect: area, door: { side: 'south', at: 0 }, windows: [] });
    const zone = zoneOf(buildingsOf([{
      id: 'door#1', kind: 'door', name: 'door', pos: { x: 0, y: 1.875, h: b.floorH }, radius: 0.5, state: { side: 'south', area },
    }]), DIMS);
    const camera = p(0.6, 6.5, 0.9), head = p(0, 1.9, 0);              // from above, looking down at a head inside
    expect(lineBlocked(g, camera, head)).toBe(true);                    // the roof hides it
    const cut = (i: number, j: number, k: number): boolean => zone(i, j, k) >= 0;
    expect(lineBlocked(g, camera, head, cut)).toBe(false);              // with the roof cut it shows
    // The walls still hide it from outside, cut or not.
    expect(lineBlocked(g, p(-3.5, 1.5, 0), p(0, 1.6, 0), cut)).toBe(true);           // through the west wall
  });
});

describe('TagSight (Task 8.1): a tag changes between seen and hidden only after two looks agree', () => {
  it('hides after two blocked looks in a row and shows again after two clear ones', () => {
    const s = new TagSight();
    expect(s.look(true)).toBe(false);
    expect(s.look(true)).toBe(true);
    expect(s.look(false)).toBe(true);
    expect(s.look(true)).toBe(true);
    expect(s.look(false)).toBe(true);
    expect(s.look(false)).toBe(false);
  });
});
