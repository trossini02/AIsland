import { describe, expect, it } from 'vitest';
import { B } from '../../../shared/blocks';
import { CELL, VoxelGrid, type GridDims } from '../../../sim/voxels';
import { groundBelow } from './groundShadows';

// Task 8.0e fix round 1: a body's soft shadow lies on the ground under it, not at its own height while it jumps or climbs.

const DIMS: GridDims = { nx: 32, ny: 32, nh: 40, x0: 0, y0: 0, h0: 0 };

function island(): VoxelGrid {
  const g = new VoxelGrid(DIMS);
  for (let j = 0; j < 32; j++) for (let i = 0; i < 32; i++) for (let k = 0; k <= 3; k++) g.set(i, j, k, B.Grass);   // ground top at 1 m
  g.set(10, 10, 4, B.Planks);                                                                                          // a step: 1.25 m
  for (let k = 4; k <= 30; k++) g.set(20, 20, k, B.Log);                                                               // a tall trunk
  return g;
}

describe('groundBelow', () => {
  const g = island();
  const at = (i: number, j: number) => [(i + 0.5) * CELL, (j + 0.5) * CELL] as const;

  it('is the feet when standing, and the ground under a jump', () => {
    const [x, z] = at(5, 5);
    expect(groundBelow(g, x, z, 1)).toBeCloseTo(1, 6);
    expect(groundBelow(g, x, z, 0.99999)).toBeCloseTo(1, 6);
    expect(groundBelow(g, x, z, 1.6)).toBeCloseTo(1, 6);
  });

  it('is the top of what it stands over: a step, a trunk while climbing', () => {
    expect(groundBelow(g, ...at(10, 10), 1.25)).toBeCloseTo(1.25, 6);
    expect(groundBelow(g, ...at(10, 10), 2)).toBeCloseTo(1.25, 6);
    expect(groundBelow(g, ...at(20, 20), 9)).toBeCloseTo(7.75, 6);
  });

  it('is null with nothing below in reach, or off the grid', () => {
    const empty = new VoxelGrid(DIMS);
    expect(groundBelow(empty, ...at(5, 5), 5)).toBeNull();
    expect(groundBelow(g, ...at(5, 5), 20)).toBeNull();                 // 19 m up: farther than a shadow reaches
    expect(groundBelow(g, -3, 4, 1)).toBeNull();
  });
});
