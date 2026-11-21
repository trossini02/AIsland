import { describe, expect, it } from 'vitest';
import { B } from '../../../shared/blocks';
import { fullWorld } from '../../../shared/config';
import { WORK_KINDS } from '../../../shared/events';
import { WATER_REACH, waterNear } from '../../../sim/tools/survival';
import { CELL, VoxelGrid } from '../../../sim/voxels';
import { World } from '../../../sim/world';
import { generateWorld } from '../../../sim/worldgen';
import { STILL, type JointPose } from './poseBlend';
import {
  FISH_CAST, FISH_REACH, HIT_AT, IMPACT_AT, SEA_SURFACE, WORK_BEAT, WORK_PARTICLES, WORK_TOOL, fishedWater, fishingSpot, handItems, impactsBetween,
  workPose,
} from './workPoses';

// Task 5.6: a motion for every job, where its strokes land, and what is in the hands.

const FIELDS = Object.keys(STILL) as (keyof JointPose)[];
/** The largest difference between two poses, joint by joint. */
const gap = (a: JointPose, b: JointPose): number => Math.max(...FIELDS.map((f) => Math.abs(a[f] - b[f])));

describe('the nine work motions', () => {
  it('each job has its own pose', () => {
    const half = WORK_KINDS.map((k) => workPose(k, WORK_BEAT[k] / 2, false));
    for (let i = 0; i < half.length; i++) {
      for (let j = i + 1; j < half.length; j++) {
        expect(gap(half[i], half[j]), `${WORK_KINDS[i]} vs ${WORK_KINDS[j]}`).toBeGreaterThanOrEqual(0.2);
      }
    }
  });

  it('each job moves away from standing, and keeps moving through its beat', () => {
    for (const k of WORK_KINDS) {
      expect(gap(workPose(k, 0.3, false), STILL), k).toBeGreaterThanOrEqual(0.2);
      const from = k === 'fish' ? FISH_CAST.seconds : 0;
      const poses = Array.from({ length: 12 }, (_, n) => workPose(k, from + (n * WORK_BEAT[k]) / 12, false));
      expect(Math.max(...poses.map((p) => gap(p, poses[0]))), `${k} moves`).toBeGreaterThan(0.05);
    }
  });

  it('under reduced motion each job holds still, in a pose of its own', () => {
    for (const k of WORK_KINDS) {
      expect(workPose(k, 0.1, true), k).toEqual(workPose(k, 0.7, true));
      expect(workPose(k, 0, true), k).toEqual(workPose(k, 12.3, true));
      expect(gap(workPose(k, 0, true), STILL), k).toBeGreaterThanOrEqual(0.2);
    }
  });

  it('a stroke runs on into the next with no jump, across every beat and out of the cast', () => {
    const e = 1e-7;
    for (const k of WORK_KINDS) {
      const from = k === 'fish' ? FISH_CAST.seconds : 0;
      for (const t of [from, from + WORK_BEAT[k], from + 2 * WORK_BEAT[k]]) {
        if (t <= 0) continue;
        expect(gap(workPose(k, t - e, false), workPose(k, t + e, false)), `${k} at ${t}`).toBeLessThan(1e-3);
      }
      // Nowhere in a beat does a joint jump: at 240 samples a second no joint moves more than 0.3 rad (or 0.3 m).
      let worst = 0;
      for (let t = 0; t < from + 2 * WORK_BEAT[k]; t += 1 / 240) worst = Math.max(worst, gap(workPose(k, t, false), workPose(k, t + 1 / 240, false)));
      expect(worst, k).toBeLessThan(0.3);
    }
  });

  it('the chop winds up over the right shoulder and swings across to waist height in front', () => {
    const up = workPose('chop', 0.5 * WORK_BEAT.chop, false), hit = workPose('chop', HIT_AT.chop * WORK_BEAT.chop, false);
    expect(up.armR).toBeLessThan(-2.4);
    expect(up.armL).toBeLessThan(-2.0);
    expect(up.yaw).toBeLessThan(-0.3);
    expect(hit.armR).toBeGreaterThan(-1.0);                           // the arms low in front; the axe, square to them, at the trunk
    expect(hit.yaw).toBeGreaterThan(0.2);
  });

  it('each beat runs on into the next with no stop and no jerk: the speed of every joint is the same either side of the seam', () => {
    const d = 1e-4;
    const speed = (k: (typeof WORK_KINDS)[number], a: number, b: number): Record<string, number> => {
      const p = workPose(k, a, false), q = workPose(k, b, false);
      return Object.fromEntries((Object.keys(STILL) as (keyof JointPose)[]).map((f) => [f, (q[f] - p[f]) / (b - a)]));
    };
    for (const k of WORK_KINDS) {
      const from = k === 'fish' ? FISH_CAST.seconds : 0;
      for (const seam of [from + WORK_BEAT[k], from + 2 * WORK_BEAT[k]]) {
        const before = speed(k, seam - 2 * d, seam - d), after = speed(k, seam + d, seam + 2 * d);
        for (const f of Object.keys(before)) expect(Math.abs(before[f] - after[f]), `${k} ${f} at ${seam}`).toBeLessThan(0.05);
      }
    }
  });

  it('each wind-up is one move: from its rest to the top of its swing, a joint never turns back', () => {
    // The chop and the pick raise from their rest (key 0) to the top of the swing; the hammer too. No stall half way.
    for (const [k, top] of [['chop', 0.54], ['mine', 0.56], ['build', 0.32]] as const) {
      let last = workPose(k, 0, false).armR;
      for (let u = 0.01; u <= top + 1e-9; u += 0.01) {
        const now = workPose(k, u * WORK_BEAT[k], false).armR;
        expect(now, `${k} at ${u.toFixed(2)}`).toBeLessThanOrEqual(last + 1e-9);
        last = now;
      }
    }
  });

  it('the ground jobs go down to the ground on both feet: both legs alike, kneeling (dig, gather), squatting (pick) or crouching (cook)', () => {
    for (const k of ['dig', 'gather', 'pick', 'cook'] as const) {
      for (let t = 0; t < WORK_BEAT[k]; t += 0.05) {
        const p = workPose(k, t, false);
        expect(p.legL, `${k} legs alike`).toBeCloseTo(p.legR, 9);
        expect(p.bodyY - 0.75 * (1 - Math.cos(p.pitch)), `${k} hips low`).toBeLessThan(-0.25);
      }
    }
  });

  it('fishing casts once, then holds the rod out', () => {
    const back = workPose('fish', 0.35, false), held = workPose('fish', FISH_CAST.seconds + 1.2, false);
    expect(back.armR).toBeLessThan(-2.4);                             // the rod back over the shoulder
    expect(held.armR).toBeCloseTo(-1.3, 1);
    expect(workPose('fish', 0, true).armR).toBeCloseTo(-1.3, 5);       // under reduced motion: held out, no cast
    expect(FISH_CAST.landsAt).toBeGreaterThan(0);
    expect(FISH_CAST.landsAt).toBeLessThan(FISH_CAST.seconds);
  });
});

describe('where the strokes land', () => {
  it("chop's hit lands once per beat", () => expect(impactsBetween('chop', 0, 3)).toBe(3));

  it('a chop lands at 70% of its beat; a stroke is counted once, in the frame it lands in', () => {
    expect(HIT_AT.chop).toBe(0.7);
    expect(impactsBetween('chop', 0, 0.69)).toBe(0);
    expect(impactsBetween('chop', 0.69, 0.7)).toBe(1);
    expect(impactsBetween('chop', 0.7, 0.71)).toBe(0);
    expect(impactsBetween('chop', 1, 1)).toBe(0);
    expect(impactsBetween('chop', 2, 1)).toBe(0);                     // never backwards
  });

  it('every job lands once a beat, counted the same in small steps as in one', () => {
    for (const k of WORK_KINDS) {
      const from = k === 'fish' ? FISH_CAST.seconds : 0;
      expect(impactsBetween(k, 0, from + 10 * WORK_BEAT[k] - 1e-9), k).toBe(10);
      let small = 0;
      for (let n = 0; n < 420; n++) small += impactsBetween(k, n / 60, (n + 1) / 60);
      expect(small, k).toBe(impactsBetween(k, 0, 420 / 60));
    }
  });

  it('names the particles, the tools and the impacts of the brief', () => {
    expect(WORK_BEAT).toEqual({ chop: 1.0, mine: 1.1, dig: 0.9, gather: 1.4, pick: 1.2, fish: 3.0, cook: 1.4, craft: 0.6, build: 0.7 });
    expect(WORK_PARTICLES).toEqual({ chop: 'chips', mine: 'stone', dig: 'dirt', pick: 'petals', build: 'dust', craft: 'dust' });
    expect(WORK_TOOL).toEqual({ chop: ['axe'], mine: ['pickaxe', 'wooden_pickaxe'], fish: ['fishing_rod'] });
    expect(IMPACT_AT).toEqual({
      chop: [0.6, 0.9], mine: [0.55, 0.3], dig: [0.45, 0.05], gather: [0.4, 0.05], pick: [0.4, 0.15], fish: [2.5, 0], cook: [0.6, 0.3],
      craft: [0.4, 0.9], build: [0.5, 0.9],
    });
  });
});

describe('what is in the hands', () => {
  it('a chopper holds its axe in the right hand, whatever it picked up last', () => expect(handItems('chop', ['axe', 'stick', 'shell'])).toEqual({ right: 'axe', left: 'shell' }));

  it('without a job, the newest is in the right hand as before', () => expect(handItems(null, ['axe', 'stick'])).toEqual({ right: 'stick', left: 'axe' }));

  it("the job's newest tool goes in the right hand; with none, today's rule", () => {
    expect(handItems('mine', ['pickaxe', 'shell', 'wooden_pickaxe', 'stick'])).toEqual({ right: 'wooden_pickaxe', left: 'stick' });
    expect(handItems('fish', ['fishing_rod'])).toEqual({ right: 'fishing_rod', left: null });
    expect(handItems('chop', ['stick', 'shell'])).toEqual({ right: 'shell', left: 'stick' });   // no axe: as before
    expect(handItems('cook', ['axe', 'fish'])).toEqual({ right: 'fish', left: 'axe' });         // a job with no tool: as before
    expect(handItems(null, [])).toEqual({ right: null, left: null });
    expect(handItems(null, ['shell'])).toEqual({ right: 'shell', left: null });
  });

  it('a big rock still fills both arms', () => {
    expect(handItems(null, ['shell', 'big_rock'])).toEqual({ right: 'big_rock', left: null });
    expect(handItems('chop', ['axe', 'big_rock'])).toEqual({ right: 'big_rock', left: null });
  });
});

describe('the water a fisher fished from (Ruling LW)', () => {
  it("reaches as far as the sim's fishing does", () => expect(FISH_REACH).toBe(WATER_REACH));

  it('is the nearest water within 2 m, by the same rule as the sim: water blocks or the open sea, never hot water', () => {
    const g = new VoxelGrid({ nx: 64, ny: 64, nh: 16, x0: -8, y0: -8, h0: -1 });
    for (let i = 0; i < 64; i++) for (let j = 0; j < 64; j++) for (let k = 0; k <= 7; k++) g.set(i, j, k, B.Dirt);
    const pond = (x0: number, x1: number, y0: number, y1: number, b: number): void => {
      for (let i = 0; i < 64; i++) for (let j = 0; j < 64; j++) {
        const x = -8 + (i + 0.5) * CELL, y = -8 + (j + 0.5) * CELL;
        if (x >= x0 && x < x1 && y >= y0 && y < y1) { g.set(i, j, 7, B.Air); g.set(i, j, 6, b); }
      }
    };
    pond(1, 3, -1, 1, B.Water);                                        // 1 m east
    pond(-0.75, -0.5, -1, 1, B.HotWater);                              // hot water 0.5 m west, nearer: never fished
    const w = fishedWater(g, 0, 0)!;
    expect(w.x).toBeGreaterThanOrEqual(1);
    expect(w.x).toBeLessThan(1.3);
    expect(Math.abs(w.y)).toBeLessThan(0.3);
    expect(w.h).toBeCloseTo(0.75, 9);
    expect(fishedWater(g, 0, 5)).toBeNull();                           // nothing within 2 m
  });

  // It builds the Full island: 5.1 s in a busy suite (housekeeping part 2), so 60 s.
  it('agrees with the sim (`waterNear` for fishing) on the Full island: by the pond, the stream, the beach, the well and dry land', () => {
    const cfg = fullWorld(1);
    const gen = generateWorld(cfg);
    const world = new World(cfg, gen, 3600);
    const wells = gen.objects.filter((o) => o.kind === 'well').map((o) => ({ x: o.pos.x, y: o.pos.y, r: o.radius }));
    expect(wells.length).toBeGreaterThan(0);
    const spots: [number, number][] = [];
    for (let x = -10; x <= -1; x += 0.7) for (let y = -2; y <= 5; y += 0.7) spots.push([x, y]);         // the pond and its stream
    for (let x = -9; x <= 9; x += 1.3) for (let y = 47; y <= 53; y += 0.9) spots.push([x, y]);          // the south beach and the sea
    for (let x = 17; x <= 23; x += 0.9) for (let y = 6; y <= 12; y += 0.9) spots.push([x, y]);          // the well
    let wet = 0;
    for (const [x, y] of spots) {
      const sim = waterNear(world, { x, y, h: 0 }, WATER_REACH, true);
      const mine = fishedWater(gen.grid, x, y, wells);
      expect(mine !== null, `${x.toFixed(1)},${y.toFixed(1)}`).toBe(sim.fresh || sim.salt);
      if (mine) { wet++; expect(Math.hypot(mine.x - x, mine.y - y)).toBeLessThanOrEqual(WATER_REACH + 1e-9); }
    }
    expect(wet).toBeGreaterThan(20);
    expect(wet).toBeLessThan(spots.length);
  }, 60_000);
});

describe('the fishing spot', () => {
  /** 16 m × 16 m of ground 1 m high round (0, 0); `water` and `sea` lay a pond or open sea from that many metres south (+y). */
  function ground(opts: { water?: number; sea?: number } = {}): VoxelGrid {
    const g = new VoxelGrid({ nx: 64, ny: 64, nh: 16, x0: -8, y0: -8, h0: -1 });
    for (let i = 0; i < 64; i++) {
      for (let j = 0; j < 64; j++) {
        const y = -8 + (j + 0.5) * CELL;
        const sea = opts.sea !== undefined && y >= opts.sea;
        const pond = opts.water !== undefined && y >= opts.water && y < opts.water + 1.5;
        const top = sea ? 1 : pond ? 5 : 7;                          // the sea floor 0.5 m under the sea; the pond's bed at 0.5 m
        for (let k = 0; k <= top; k++) g.set(i, j, k, k === top && !sea && !pond ? B.Grass : B.Dirt);
        if (pond) g.set(i, j, top + 1, B.Water);                     // the pond's water: its top at 0.75 m
      }
    }
    return g;
  }

  it('fishing draws a line to the bobber, and none without water ahead: the first water 1 to 4 m ahead, at its surface', () => {
    const spot = fishingSpot(ground({ water: 2 }), 0, 0, 1, 180)!;  // facing south, the pond 2 m ahead
    expect(spot).not.toBeNull();
    expect(spot.x).toBeCloseTo(0, 9);
    expect(spot.y).toBeGreaterThanOrEqual(2);
    expect(spot.y).toBeLessThan(2 + CELL);
    expect(spot.h).toBeCloseTo(0.75, 9);
    expect(fishingSpot(ground(), 0, 0, 1, 180)).toBeNull();          // dry ground
    expect(fishingSpot(ground({ water: 2 }), 0, 0, 1, 0)).toBeNull();  // facing away from it
    expect(fishingSpot(ground({ water: 5 }), 0, 0, 1, 180)).toBeNull(); // too far
    expect(fishingSpot(ground({ water: 0.5 }), 0, 0, 1, 180)!.y).toBeGreaterThanOrEqual(1);   // never nearer than 1 m
  });

  it('the sea counts: open water with no water blocks, on the drawn sea', () => {
    const spot = fishingSpot(ground({ sea: 3 }), 0, 0, 1, 180)!;
    expect(spot.y).toBeGreaterThanOrEqual(3);
    expect(spot.h).toBe(SEA_SURFACE);
    // Past the edge of the grid is open sea too.
    expect(fishingSpot(ground(), 0, 6, 1, 180)!.h).toBe(SEA_SURFACE);
  });
});
