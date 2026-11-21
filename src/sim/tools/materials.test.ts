import { describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import { BUILD_BLOCKS, buildsWith } from './materials';

describe('building materials (Task 6.3)', () => {
  it('build makes a block of a plank, a stone block, a log, dirt, sand or a block, and of nothing else', () => {
    expect(BUILD_BLOCKS).toEqual({ plank: B.Planks, stone_block: B.StoneBrick, log: B.Log, dirt: B.Dirt, sand: B.Sand, block: B.StoneBrick });
    for (const kind of ['plank', 'stone_block', 'log', 'dirt', 'sand', 'block'] as const) expect(buildsWith(kind)).toBe(true);
    for (const kind of ['stick', 'stone', 'ball', 'axe'] as const) expect(buildsWith(kind)).toBe(false);
  });
});
