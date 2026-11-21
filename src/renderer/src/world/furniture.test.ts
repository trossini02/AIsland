import { describe, expect, it } from 'vitest';
import { B, isSolid } from '../../../shared/blocks';
import { bigWorld, fullWorld, type AgentId } from '../../../shared/config';
import type { WorldObject } from '../../../shared/entities';
import { CELL, type VoxelGrid } from '../../../sim/voxels';
import { bedTop } from '../../../sim/beds';
import { World } from '../../../sim/world';
import { generateWorld } from '../../../sim/worldgen';
import { easeInOut, easeOut } from './easing';
import {
  BED_SIDE_M, DOOR_OPEN, LID, SWING, bedPlaces, bedPose, chestFrame, chestHiddenCells, doorAngle, hiddenChange, lidAngle, sleepersInBeds,
  type BedPose,
} from './furniture';

// Task 5.9: doors swing, chest lids open, and agents lie in their own beds.

const full = generateWorld(fullWorld(1));
const big = generateWorld(bigWorld(1));
type Area = { x0: number; x1: number; y0: number; y1: number };
const areaOf = (gen: typeof full, slot: number): Area => {
  const home = gen.objects.find((o) => o.kind === 'home' && o.state.slot === slot)!;
  return (home.state.area as Area | undefined) ?? { x0: home.pos.x - home.radius, x1: home.pos.x + home.radius, y0: home.pos.y - home.radius, y1: home.pos.y + home.radius };
};
const inArea = (o: WorldObject, r: Area): boolean => o.pos.x > r.x0 && o.pos.x < r.x1 && o.pos.y > r.y0 && o.pos.y < r.y1;
const objectIn = (gen: typeof full, kind: string, slot: number): WorldObject => gen.objects.find((o) => o.kind === kind && inArea(o, areaOf(gen, slot)))!;

/** The map rectangle a bed's cells cover, and the highest cell top over each map point (metres). */
function footprint(grid: VoxelGrid, o: WorldObject): Area & { topAt(x: number, y: number): number } {
  const { nx, ny, x0, y0, h0 } = grid.dims;
  const cells = o.state.cells as number[];
  const ij = cells.map((c) => [c % nx, Math.floor(c / nx) % ny, Math.floor(c / (nx * ny))]);
  const is = ij.map(([i]) => i), js = ij.map(([, j]) => j);
  return {
    x0: x0 + Math.min(...is) * CELL, x1: x0 + (Math.max(...is) + 1) * CELL, y0: y0 + Math.min(...js) * CELL, y1: y0 + (Math.max(...js) + 1) * CELL,
    topAt: (x, y) => {
      const [i, j] = [Math.floor((x - x0) / CELL), Math.floor((y - y0) / CELL)];
      return Math.max(-Infinity, ...ij.filter(([a, b]) => a === i && b === j).map(([, , k]) => h0 + (k + 1) * CELL));
    },
  };
}

/** What every bed pose must be: the feet inside the bed at its foot, on the mattress, the head over the pillow. */
function expectBed(gen: typeof full, bed: WorldObject, p: BedPose | null): void {
  expect(p).not.toBeNull();
  const pose = p!;
  const box = footprint(gen.grid, bed);
  expect(pose.x > box.x0 && pose.x < box.x1 && pose.y > box.y0 && pose.y < box.y1, 'the feet inside the bed').toBe(true);
  // On the mattress: two blocks over the floor the bed stands on (the sim's `bedTop` agrees since housekeeping part 1: see
  // the test below; `standH` counts the mattress's cloth as overhead, like an awning, so it stops a block under it).
  expect(pose.h).toBeCloseTo(bed.pos.h + 2 * CELL, 6);
  expect(pose.h).toBeCloseTo(gen.grid.standH(bed.pos.x, bed.pos.y) + CELL, 6);
  // The heading points from the pillow to the feet: ahead of the feet is the bed's foot edge, behind them the pillow.
  const r = (pose.heading * Math.PI) / 180, ahead = { x: Math.sin(r), y: -Math.cos(r) };
  expect(box.topAt(pose.x + ahead.x * 0.1, pose.y + ahead.y * 0.1)).toBe(-Infinity);          // just past the foot: off the bed
  expect(box.topAt(pose.x, pose.y)).toBeCloseTo(pose.h, 6);                                     // the feet on the mattress
  expect(box.topAt(pose.x - ahead.x * 1.5, pose.y - ahead.y * 1.5)).toBeCloseTo(pose.h + CELL, 6);   // the head on the pillow
  // `across` is a unit vector square to the heading.
  expect(Math.hypot(pose.across.x, pose.across.y)).toBeCloseTo(1, 9);
  expect(pose.across.x * ahead.x + pose.across.y * ahead.y).toBeCloseTo(0, 9);
}

describe('bedPose', () => {
  it("finds a small home's bed: the head at the headboard, the feet at the foot, on the mattress", () => {
    // Full v2 home 1's door is south, so its bed's headboard is at its north end; home 2's door is north.
    const [bed1, bed2] = [objectIn(full, 'bed', 1), objectIn(full, 'bed', 2)];
    const [p1, p2] = [bedPose(full.grid, bed1), bedPose(full.grid, bed2)];
    expectBed(full, bed1, p1);
    expectBed(full, bed2, p2);
    expect(p1!.heading).toBeCloseTo(180, 6);                       // lying with its feet to the south
    expect(p2!.heading).toBeCloseTo(0, 6);                         // the other way round
  });

  it("finds a Big home's bed", () => {
    const bed = objectIn(big, 'bed', 1);
    const p = bedPose(big.grid, bed);
    expectBed(big, bed, p);
    expect(p!.heading).toBeCloseTo(0, 6);                          // its pillow at the south wall, its feet to the north
  });

  it('never assumes north-south: a bed along x lies along x', () => {
    // Home 3 on the Full island has its door west, so its bed runs east-west.
    const bed = objectIn(full, 'bed', 3);
    const p = bedPose(full.grid, bed);
    expectBed(full, bed, p);
    expect([90, 270].some((h) => Math.abs(p!.heading - h) < 1e-6)).toBe(true);
  });

  // Task 5.12 (from housekeeping part 1): the sim lays a sleeper ON its mattress (`bedTop`), and the view draws a body lying
  // at a bed's spot on the mattress it finds from the bed's cells. They agree on every bed of both islands with ten homes,
  // and a sleeper's frames (at `bedTop`) put it in that very bed in the view.
  it("the sim's bed top and the view's mattress agree on every bed, so a sleeper is drawn in the bed its frames put it in", () => {
    for (const cfg of [{ ...fullWorld(1), homes: 10 }, { ...bigWorld(1), homes: 10 }]) {
      const gen = generateWorld(cfg);
      const world = new World(cfg, gen, 3600);
      const beds = gen.objects.filter((o) => o.kind === 'bed');
      expect(beds.length, cfg.island).toBeGreaterThanOrEqual(10);
      for (const bed of beds) {
        const top = bedTop(world, bed), pose = bedPose(gen.grid, bed)!;
        expect(top.h, `${cfg.island} ${bed.id}`).toBeCloseTo(pose.h, 6);
        const lying = bedPlaces([{ id: 'agent-1', x: top.x, y: top.y, pose: 'sleep', inBoat: false }], [{ id: bed.id, x: bed.pos.x, y: bed.pos.y, pose }]);
        expect(lying.get('agent-1')?.bed, `${cfg.island} ${bed.id}`).toBe(bed.id);
      }
    }
  }, 20_000);

  it('is null for a bed with no cells', () => {
    expect(bedPose(full.grid, { ...objectIn(full, 'bed', 1), state: {} })).toBeNull();
    expect(bedPose(full.grid, { ...objectIn(full, 'bed', 1), state: { cells: [] } })).toBeNull();
  });
});

describe('sleepersInBeds', () => {
  const beds = [{ id: 'bed#2', x: 5, y: 5 }, { id: 'bed#3', x: 9, y: 5 }];
  const at = (id: string, x: number, y = 5) => ({ id: id as AgentId, x, y });

  it('two sleepers in one bed lie side by side; a third sleeps where it is', () => {
    const map = sleepersInBeds([at('agent-3', 5.1), at('agent-10', 5, 5.2), at('agent-2', 4.9), at('agent-4', 9)], beds);
    // In slot order: agent-2 then agent-3; agent-10 comes third and keeps where it is.
    expect(map.get('agent-2')).toEqual({ bed: 'bed#2', side: -1 });
    expect(map.get('agent-3')).toEqual({ bed: 'bed#2', side: 1 });
    expect(map.has('agent-10')).toBe(false);
    expect(map.get('agent-4')).toEqual({ bed: 'bed#3', side: 0 });  // alone, in the middle
  });

  it('a sleeper 1 m from a bed is not in it', () => {
    expect(sleepersInBeds([at('agent-1', 6)], beds).size).toBe(0);
    expect(sleepersInBeds([at('agent-1', 5.45)], beds).get('agent-1')).toEqual({ bed: 'bed#2', side: 0 });
  });
});

describe('bedPlaces: where the view lays each body lying at a bed (fix round 1)', () => {
  // Full v2 home 1's bed, and bodies whose frames put them at its spot (the middle of its mattress), as the view finds them.
  const bed = objectIn(full, 'bed', 1);
  const pose = bedPose(full.grid, bed)!;
  const beds = [{ id: bed.id, x: bed.pos.x, y: bed.pos.y, pose }];
  const body = (id: string, lying: string, opts: { dx?: number; inBoat?: boolean } = {}) =>
    ({ id: id as AgentId, x: bed.pos.x + (opts.dx ?? 0), y: bed.pos.y, pose: lying as never, inBoat: opts.inBoat ?? false });
  const box = footprint(full.grid, bed);
  /** The top of the bed's cells 1.5 m behind a body's feet, where its head lies: the pillow's, a block over the mattress. */
  const underHead = (p: { x: number; y: number; heading: number }): number => {
    const r = (p.heading * Math.PI) / 180;
    return box.topAt(p.x - Math.sin(r) * 1.5, p.y + Math.cos(r) * 1.5);
  };

  it('one sleeper lies in the middle of its bed: its feet at the foot, its head on the pillow, on the mattress', () => {
    const p = bedPlaces([body('agent-1', 'sleep')], beds).get('agent-1')!;
    expect(p.bed).toBe(bed.id);
    expect(p.side).toBe(0);
    expect(p.x).toBeCloseTo(pose.x, 9);
    expect(p.y).toBeCloseTo(pose.y, 9);
    expect(p.h).toBeCloseTo(bed.pos.h + 2 * CELL, 9);                 // the mattress's top, not the sim's bedTop
    expect(p.heading).toBe(pose.heading);
    expect(underHead(p)).toBeCloseTo(p.h + CELL, 6);                  // the pillow
  });

  it('two partners lie side by side, 0.5 m apart across the bed, both on the mattress with their heads on the pillow', () => {
    const map = bedPlaces([body('agent-2', 'sleep'), body('agent-1', 'sleep', { dx: 0.1 })], beds);
    const [a, b] = [map.get('agent-1')!, map.get('agent-2')!];
    expect([a.side, b.side]).toEqual([-1, 1]);                        // in slot order
    expect(Math.hypot(b.x - a.x, b.y - a.y)).toBeCloseTo(2 * BED_SIDE_M, 9);
    expect((b.x - a.x) * pose.across.x + (b.y - a.y) * pose.across.y).toBeCloseTo(2 * BED_SIDE_M, 9);   // across, not along
    expect((a.x + b.x) / 2).toBeCloseTo(pose.x, 9);
    expect((a.y + b.y) / 2).toBeCloseTo(pose.y, 9);
    for (const p of [a, b]) {
      expect(p.h).toBeCloseTo(pose.h, 9);
      expect(p.heading).toBe(pose.heading);
      expect(underHead(p)).toBeCloseTo(p.h + CELL, 6);
    }
  });

  it('a sleeper knocked down or dead in its bed stays in it; a body standing there, in a boat, or 1 m away is not in it', () => {
    for (const lying of ['knocked', 'dead']) {
      const p = bedPlaces([body('agent-1', lying)], beds).get('agent-1');
      expect(p, lying).toMatchObject({ bed: bed.id, side: 0, h: pose.h, heading: pose.heading });
    }
    expect(bedPlaces([body('agent-1', 'idle')], beds).size).toBe(0);
    expect(bedPlaces([body('agent-1', 'sit')], beds).size).toBe(0);
    expect(bedPlaces([body('agent-1', 'sleep', { inBoat: true })], beds).size).toBe(0);
    expect(bedPlaces([body('agent-1', 'sleep', { dx: 1 })], beds).size).toBe(0);
  });
});

describe('doors and lids', () => {
  it('a door opens in 0.3 s and shuts in 0.45 s, and turns back smoothly mid-swing', () => {
    expect(doorAngle(0, DOOR_OPEN, 0)).toBe(0);
    expect(doorAngle(0, DOOR_OPEN, SWING.open)).toBe(DOOR_OPEN);
    expect(doorAngle(0, DOOR_OPEN, SWING.open / 2)).toBeCloseTo(DOOR_OPEN * easeOut(0.5), 6);       // opening: the ease-out
    expect(doorAngle(DOOR_OPEN, 0, SWING.close)).toBe(0);
    expect(doorAngle(DOOR_OPEN, 0, SWING.close / 2)).toBeCloseTo(DOOR_OPEN * (1 - easeInOut(0.5)), 6);   // shutting: the ease-in-out
    // Shut again just after it started to open: from the angle drawn then, never past it, down to shut by 0.45 s at most.
    const mid = doorAngle(0, DOOR_OPEN, 0.05);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(DOOR_OPEN);
    expect(doorAngle(mid, 0, 0)).toBe(mid);
    let last = mid;
    for (let t = 0; t <= SWING.close + 1e-9; t += 1 / 60) {
      const a = doorAngle(mid, 0, t);
      expect(a).toBeLessThanOrEqual(last + 1e-12);
      expect(a).toBeGreaterThanOrEqual(0);
      last = a;
    }
    expect(last).toBe(0);
  });

  it('a lid opens, holds and shuts, over 1.35 s', () => {
    expect(lidAngle(0)).toBe(0);
    expect(lidAngle(LID.open / 2)).toBeCloseTo(LID.angle * easeOut(0.5), 6);
    expect(lidAngle(0.25)).toBe(1.2);
    expect(lidAngle(0.6)).toBe(1.2);
    expect(lidAngle(1.05)).toBe(1.2);
    expect(lidAngle(1.2)).toBeGreaterThan(0);
    expect(lidAngle(1.2)).toBeLessThan(1.2);
    expect(lidAngle(1.35)).toBe(0);
    expect(lidAngle(1.36)).toBe(0);
    expect(LID.open + LID.hold + LID.close).toBeCloseTo(1.35, 9);
  });
});

describe('chests', () => {
  it("the view's hidden cells follow its chests: one that goes is drawn again, one that comes is hidden (fix round 1)", () => {
    const before = new Set([1, 2, 3, 4]);                            // chest#1 on 1 and 2, chest#2 on 3 and 4
    const chests = new Map([['chest#1', [1, 2]], ['chest#3', [5, 6]]]);   // chest#2 went, chest#3 came
    const { hidden, changed } = hiddenChange(chests, before);
    expect(hidden).toEqual(new Set([1, 2, 5, 6]));
    expect([...changed].sort((a, b) => a - b)).toEqual([3, 4, 5, 6]);   // only these cells' chunks are meshed again
    expect(hiddenChange(chests, hidden).changed).toEqual([]);          // nothing came or went: no chunk is meshed again
    expect(hiddenChange(new Map(), hidden)).toEqual({ hidden: new Set(), changed: [1, 2, 5, 6] });
  });

  it("the props' hidden cells (Task 5.11: the market's flat awning) stay hidden as chests come and go, and come back when the props drop them", () => {
    const awning = [10, 11, 12];
    const before = new Set([1, 2, ...awning]);
    const chests = new Map([['chest#1', [1, 2]], ['chest#3', [5, 6]]]);   // chest#3 came
    const { hidden, changed } = hiddenChange(chests, before, awning);
    expect(hidden).toEqual(new Set([1, 2, 5, 6, 10, 11, 12]));
    expect([...changed].sort((a, b) => a - b)).toEqual([5, 6]);          // the awning stays hidden: its chunks aren't meshed
    const built = hiddenChange(chests, hidden, [10, 12]);                 // a block built into cell 11: it is drawn again
    expect(built.hidden).toEqual(new Set([1, 2, 5, 6, 10, 12]));
    expect(built.changed).toEqual([11]);
  });

  it("hides every chest's cells, and nothing else's", () => {
    const chest = (id: string, cells?: number[]): WorldObject => ({ id, kind: 'chest', name: 'chest', pos: { x: 0, y: 0, h: 0 }, radius: 0.5, state: cells ? { cells } : {} });
    const bed: WorldObject = { id: 'bed#1', kind: 'bed', name: 'bed', pos: { x: 0, y: 0, h: 0 }, radius: 1, state: { cells: [7, 8] } };
    expect(chestHiddenCells([chest('chest#1', [1, 2, 3]), bed, chest('chest#2', [3, 4]), chest('chest#3')])).toEqual(new Set([1, 2, 3, 4]));
    // Every chest of a generated island: its planks and its lid, two blocks of each column.
    const all = chestHiddenCells(full.objects);
    for (const o of full.objects.filter((c) => c.kind === 'chest')) for (const c of o.state.cells as number[]) expect(all.has(c)).toBe(true);
    for (const c of all) expect([B.Planks, B.Log]).toContain(full.grid.data[c]);
  });

  it("a home's chest stands with its back to the wall behind it; a common chest faces south", () => {
    // Home 1's door is south: its chest is against the north wall, so it faces south, into the room; home 2's faces north.
    const f1 = chestFrame(full.grid, objectIn(full, 'chest', 1));
    const f2 = chestFrame(full.grid, objectIn(full, 'chest', 2));
    expect(f1.heading).toBe(180);
    expect(f2.heading).toBe(0);
    for (const f of [f1, f2]) {
      expect(f.length).toBeCloseTo(0.75, 6);
      expect(f.depth).toBeCloseTo(0.5, 6);
      expect(f.height).toBeCloseTo(0.5, 6);
    }
    const common = full.objects.find((o) => o.kind === 'chest' && o.state.common === true && Math.hypot(o.pos.x - 8, o.pos.y - 15) < 0.1)!;
    const fc = chestFrame(full.grid, common);
    expect(fc.heading).toBe(180);
    expect(fc.length).toBeCloseTo(1, 6);
    expect(fc.x).toBeCloseTo(common.pos.x, 6);
    expect(fc.y).toBeCloseTo(common.pos.y, 6);
    // Its bottom is the ground it stands on: the cell under it is solid, the one it starts in is the chest's own.
    expect(isSolid(full.grid.get(Math.floor((fc.x - full.grid.dims.x0) / CELL), Math.floor((fc.y - full.grid.dims.y0) / CELL), Math.round((fc.h - full.grid.dims.h0) / CELL) - 1))).toBe(true);
  });
});
