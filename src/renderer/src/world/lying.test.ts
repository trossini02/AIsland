import { describe, expect, it } from 'vitest';
import { B } from '../../../shared/blocks';
import { CELL, VoxelGrid } from '../../../sim/voxels';
import { lieHeading } from './lying';

// Task 5.4: a body lying outside a bed (asleep, dead, knocked down) turns so its 1.85 m behind the feet stays clear of walls.

/** A 10 m square of stone floor, one block thick, its top at h = 0.25. */
function floor(): VoxelGrid {
  const g = new VoxelGrid({ nx: 40, ny: 40, nh: 12, x0: 0, y0: 0, h0: 0 });
  for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) g.set(i, j, 0, B.Stone);
  return g;
}
/** A wall of stone over the map rectangle [x0, x1) × [y0, y1), from the floor up to 2 m. */
function wall(g: VoxelGrid, x0: number, x1: number, y0: number, y1: number, from = 1, to = 8): void {
  for (let i = Math.floor(x0 / CELL); i < Math.ceil(x1 / CELL); i++) {
    for (let j = Math.floor(y0 / CELL); j < Math.ceil(y1 / CELL); j++) for (let k = from; k <= to; k++) g.set(i, j, k, B.Stone);
  }
}
const FEET = { x: 5, y: 5, h: 0.25 };
const lie = (g: VoxelGrid, facing: number): number => lieHeading(g, FEET.x, FEET.y, FEET.h, facing);

describe('lieHeading', () => {
  it('a sleeper with its back to a wall lies the other way', () => {
    // A nook 1 m wide, open to the north: the wall 1 m behind it (to the south) and close walls on both sides.
    const g = floor();
    wall(g, 3.5, 6.5, 6, 6.25);
    wall(g, 4.25, 4.5, 3, 6.25);
    wall(g, 5.5, 5.75, 3, 6.25);
    expect(lie(g, 0)).toBe(180);                                     // facing north into the opening: its head goes there
    // A wall behind it alone: the first clear way, turning a quarter (the order is the facing, ±45°, ±90°, ±135°, 180°).
    const open = floor();
    wall(open, 3.5, 6.5, 6, 6.25);
    expect(lie(open, 0)).toBe(90);
  });

  it('in the open it lies along its facing; boxed in on every side it keeps its facing', () => {
    expect(lie(floor(), 37)).toBe(37);
    expect(lie(floor(), 300)).toBe(300);
    const boxed = floor();
    wall(boxed, 4.5, 5.5, 4.5, 4.75);
    wall(boxed, 4.5, 5.5, 5.25, 5.5);
    wall(boxed, 4.5, 4.75, 4.5, 5.5);
    wall(boxed, 5.25, 5.5, 4.5, 5.5);
    expect(lie(boxed, 37)).toBe(37);
  });

  it('only what is at the height of a lying body counts: a step in the way does, a table top over it does not', () => {
    const step = floor();
    wall(step, 4.5, 5.5, 6, 6.25, 1, 1);                             // one block high, 1 m behind
    expect(lie(step, 0)).not.toBe(0);
    const table = floor();
    wall(table, 4.5, 5.5, 5.5, 6.5, 3, 3);                           // 0.5 to 0.75 m over the floor
    expect(lie(table, 0)).toBe(0);
  });

  it('never lies with its head over a ledge or water: there must be floor under it (Task 5.9)', () => {
    // A drop 1 m behind it (to the south): the floor ends at y = 6.
    const ledge = floor();
    for (let i = 0; i < 40; i++) for (let j = 24; j < 40; j++) ledge.set(i, j, 0, B.Air);
    expect(lie(ledge, 0)).toBe(90);                                  // the first way with floor all along it
    // Water behind it, level with the floor.
    const pond = floor();
    for (let i = 0; i < 40; i++) for (let j = 24; j < 40; j++) pond.set(i, j, 0, B.Water);
    expect(lie(pond, 0)).toBe(90);
    // A step down of one block still counts as floor: a body lies over it.
    const step = floor();
    for (let i = 0; i < 40; i++) for (let j = 0; j < 24; j++) step.set(i, j, 1, B.Stone);
    expect(lieHeading(step, FEET.x, FEET.y, FEET.h + CELL, 0)).toBe(0);
    // Nowhere with floor all round (a pillar in the water): it still lies clear of walls, along its facing.
    const pillar = floor();
    for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) if (Math.hypot(i - 20, j - 20) > 1) pillar.set(i, j, 0, B.Water);
    expect(lie(pillar, 37)).toBe(37);
  });

  it('keeps clear of other bodies: it never lies across one lying beside it (Task 5.9)', () => {
    // Another body lies 0.6 m to its west, its strip running south from its feet: lying south itself keeps 0.6 m apart.
    const strip = [0, 0.45, 0.9, 1.35, 1.8].map((d) => ({ x: FEET.x - 0.6, y: FEET.y + d }));
    expect(lieHeading(floor(), FEET.x, FEET.y, FEET.h, 0, undefined, strip)).toBe(0);
    // Facing east, it would lie west, straight across the other: it turns to the first way clear of it.
    const turned = lieHeading(floor(), FEET.x, FEET.y, FEET.h, 90, undefined, strip);
    expect(turned).not.toBe(90);
    const r = (turned * Math.PI) / 180, back = { x: -Math.sin(r), y: Math.cos(r) };
    for (let d = 0; d <= 1.85; d += 0.05) {
      for (const p of strip) expect(Math.hypot(FEET.x + back.x * d - p.x, FEET.y + back.y * d - p.y)).toBeGreaterThanOrEqual(0.45);
    }
    // A body standing right where its head would go turns it too.
    expect(lieHeading(floor(), FEET.x, FEET.y, FEET.h, 0, undefined, [{ x: FEET.x, y: FEET.y + 1.5 }])).not.toBe(0);
  });
});
