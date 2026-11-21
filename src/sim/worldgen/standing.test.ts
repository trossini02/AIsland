import { beforeAll, describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import type { GeneratedWorld } from '../../shared/entities';
import { dist2 } from '../../shared/geometry';
import { CELL, GRID, VoxelGrid } from '../voxels';
import { generateFull } from './full';

describe('standing height on the full island', () => {
  let w: GeneratedWorld;
  beforeAll(() => {
    w = generateFull(1, { market: false, onsen: false, port: false });
  });

  it('inside the house the agent stands on the floor, not the roof', () => {
    expect(w.grid.standH(14, 3)).toBeLessThanOrEqual(1.6);
    expect(w.grid.surfaceH(14, 3)).toBeGreaterThan(3);
  });

  it('under tree canopies the agent stands on the ground', () => {
    const trees = w.objects.filter((o) => o.kind === 'tree');
    let checked = 0;
    for (let j = 0; j < GRID.ny; j++) {
      const y = GRID.y0 + (j + 0.5) * CELL;
      for (let i = 0; i < GRID.nx; i++) {
        const x = GRID.x0 + (i + 0.5) * CELL;
        if (!trees.some((t) => dist2(t.pos, { x, y }) <= 1.5)) continue;
        const top = w.grid.topSolid(i, j);
        if (top < 0 || w.grid.get(i, j, top) !== B.Leaves) continue;
        let trunk = false;
        for (let k = 0; k <= top; k++) if (w.grid.get(i, j, k) === B.Log) trunk = true;
        if (trunk) continue;
        checked++;
        expect(w.grid.standH(x, y)).toBeLessThanOrEqual(1.6);
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('keeps the pier deck and the track bridge as standing surfaces', () => {
    expect(w.grid.standH(0, 55)).toBeCloseTo(0.75, 1);
    expect(w.grid.standH(-33.5, 10.5)).toBeCloseTo(w.grid.surfaceH(-33.5, 10.5), 5);
  });

  it('over the cave tunnel the agent stands on the mountain (cave rock is ground)', () => {
    expect(w.grid.standH(-5, -19)).toBe(w.grid.surfaceH(-5, -19));
    expect(w.grid.surfaceH(-5, -19)).toBeGreaterThan(4);
  });

  it('the trail gravel stays standable', () => {
    let n = 0;
    for (let j = 0; j < GRID.ny; j++) {
      for (let i = 0; i < GRID.nx; i++) {
        const k = w.grid.topSolid(i, j);
        if (k < 0 || w.grid.get(i, j, k) !== B.Gravel) continue;
        const [x, y] = [GRID.x0 + (i + 0.5) * CELL, GRID.y0 + (j + 0.5) * CELL];
        expect(w.grid.standH(x, y)).toBe(w.grid.surfaceH(x, y));
        n++;
      }
    }
    expect(n).toBeGreaterThan(100);
  });
});
