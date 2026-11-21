import { describe, expect, it } from 'vitest';
import { B, isOverhead } from '../shared/blocks';
import { GRID_BIG, GRID_STD, VoxelGrid } from './voxels';

describe('VoxelGrid', () => {
  it('cellOf / centerOf', () => {
    expect(new VoxelGrid().cellOf(-64, -64, -3)).toEqual([0, 0, 0]);
    expect(new VoxelGrid(GRID_STD).cellOf(0, 0, 0)).toEqual([256, 256, 12]);
    expect(new VoxelGrid(GRID_BIG).cellOf(0, 0, 0)).toEqual([512, 512, 12]);
    expect(new VoxelGrid(GRID_BIG).centerOf(512, 512, 12)).toEqual({ x: 0.125, y: 0.125, h: 0.125 });
    expect(new VoxelGrid(GRID_BIG).data.length).toBe(1024 * 1024 * 128);
    expect(new VoxelGrid(GRID_BIG).clone().dims).toBe(GRID_BIG);
    expect(new VoxelGrid().centerOf(256, 256, 12)).toEqual({ x: 0.125, y: 0.125, h: 0.125 });
  });
  it('set/get round trip, bounds safe, index round trip', () => {
    const g = new VoxelGrid();
    g.set(3, 4, 5, B.Stone);
    expect(g.get(3, 4, 5)).toBe(B.Stone);
    expect(g.get(-1, 0, 0)).toBe(B.Air);
    expect(() => g.set(600, 0, 0, 1)).not.toThrow();
    expect(g.get(600, 0, 0)).toBe(B.Air);
    expect(g.fromIndex(g.index(3, 4, 5))).toEqual([3, 4, 5]);
  });
  it('column queries', () => {
    const g = new VoxelGrid();
    expect(g.topSolid(10, 10)).toBe(-1);
    expect(g.topAny(10, 10)).toBe(-1);
    expect(g.surfaceH(-61.4, -61.4)).toBe(GRID_STD.h0);
    g.set(10, 10, 10, B.Stone);
    g.set(10, 10, 20, B.Water);
    expect(g.topSolid(10, 10)).toBe(10);
    expect(g.topAny(10, 10)).toBe(20);
    const [x, y] = [GRID_STD.x0 + 10.1 * 0.25, GRID_STD.y0 + 10.1 * 0.25];
    expect(g.surfaceH(x, y)).toBeCloseTo(-3 + 11 * 0.25);
  });
  it('clone is independent', () => {
    const g = new VoxelGrid();
    const c = g.clone();
    c.set(1, 1, 1, B.Sand);
    expect(g.get(1, 1, 1)).toBe(B.Air);
    expect(c.get(1, 1, 1)).toBe(B.Sand);
  });
});

describe('standing height', () => {
  it('standH ignores overhead blocks; floorBelow finds the floor under a height', () => {
    const g = new VoxelGrid();
    for (let k = 0; k <= 10; k++) g.set(10, 10, k, B.Stone);
    g.set(10, 10, 20, B.Roof);
    const [x, y] = [GRID_STD.x0 + 10.1 * 0.25, GRID_STD.y0 + 10.1 * 0.25];
    expect(g.standH(x, y)).toBeCloseTo(-3 + 11 * 0.25);
    expect(g.surfaceH(x, y)).toBeCloseTo(-3 + 21 * 0.25);
    expect(g.floorBelow(x, y, -3 + 15 * 0.25)).toBeCloseTo(-3 + 11 * 0.25);
    expect(g.floorBelow(x, y, -3 + 30 * 0.25)).toBeCloseTo(-3 + 21 * 0.25);
    expect(g.floorBelow(x, y, -3 - 1)).toBe(GRID_STD.h0);
    expect(g.standH(0, 0)).toBe(GRID_STD.h0);
  });
  it('isOverhead', () => {
    expect(isOverhead(B.Roof) && isOverhead(B.Leaves)).toBe(true);
    expect(isOverhead(B.Planks) || isOverhead(B.Gravel) || isOverhead(B.CaveRock)).toBe(false);   // cave rock is ground (Ruling LA)
  });
});
