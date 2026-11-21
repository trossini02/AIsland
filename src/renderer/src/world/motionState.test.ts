import { describe, expect, it } from 'vitest';
import { B } from '../../../shared/blocks';
import { CELL, VoxelGrid } from '../../../sim/voxels';
import type { BodyPose } from './agentModel';
import { easeOut } from './easing';
import { CROUCH, FLIGHT, jumpLift } from './gait';
import { groundBelow } from './groundShadows';
import { between, snapLift, stepMotion, stillMotion, zombieHeight, type AgentMotion, type MotionSample } from './motionState';

// Task 5.4 fix round 1 (review minor 4): how a body moves between its frames, as a pure step, so it can be tested.

const DT = 1 / 60;
const sample = (t: number, anim: MotionSample['anim'], h = 2, facing = 0, x = 5): MotionSample => ({ t, x, y: 5, h, facing, anim });

/** Steps one body from island time `from` to `to`, frame by frame, as the view does: its pose, height and heading each frame. */
function play(m: AgentMotion, samples: MotionSample[], from: number, to: number, opts: { reducedMotion?: boolean; lie?: number; water?: number } = {}) {
  const out: { T: number; pose: BodyPose; h: number; heading: number; dip: number }[] = [];
  for (let T = from; T <= to + 1e-9; T += DT) {
    const at = between(samples, T);
    const r = stepMotion(m, {
      samples, at, T, dt: DT, reducedMotion: opts.reducedMotion ?? false, pose: at.s0.act ?? at.s0.anim, inBoat: false,
      lieHeading: (_x, _y, _h, facing) => opts.lie ?? facing,
      waterHeading: opts.water ?? null,
    });
    out.push({ T, pose: r.pose, h: r.h, heading: r.heading, dip: r.motion.dip ?? 0 });
  }
  return out;
}
/** The biggest turn from one frame to the next (degrees, the short way). */
const biggestTurn = (hs: number[]): number => Math.max(...hs.slice(1).map((h, i) => Math.abs(((((h - hs[i]) % 360) + 540) % 360) - 180)));

describe('snapLift: a rescue lift is drawn at once, never gliding through rock (Task 5.12)', () => {
  // The sim lifts a trapped body before the clock moves on, so its event's moment is the frame before (still where it was);
  // the next frame has it where it landed. Frames 0.2 s apart (live) or 0.5 s (a replay); lifts are 1-3 m (rescue.test.ts).
  const where = (s: MotionSample[], T: number) => { const b = between(s, T); return [b.x, b.h]; };

  it('the body stays where it was until the frame after the lift, then is there at once', () => {
    const s = [sample(10, 'walk', 2, 0, 5), sample(10.5, 'idle', 4, 90, 7)];
    expect(where(s, 10.25)).toEqual([6, 3]);                       // unlifted, it glides through the rock between
    expect(snapLift(s, 10)).toBe(true);
    for (const T of [10, 10.1, 10.25, 10.45, 10.498]) expect(where(s, T), String(T)).toEqual([5, 2]);
    expect(where(s, 10.5)).toEqual([7, 4]);
    expect(s).toHaveLength(3);
  });

  it('a lift whose next frame has not come yet waits for it (a replay queues its events after its frames)', () => {
    const s = [sample(10, 'walk', 2, 0, 5)];
    expect(snapLift(s, 10)).toBe(false);
    s.push(sample(10.5, 'idle', 4, 90, 7));
    expect(snapLift(s, 10)).toBe(true);
    expect(where(s, 10.3)).toEqual([5, 2]);
  });

  it('a lift with nothing before it, or with its frames already back to back, adds nothing', () => {
    const s = [sample(10.2, 'idle', 4, 90, 7)];
    expect(snapLift(s, 10)).toBe(true);
    expect(s).toHaveLength(1);
    const close = [sample(10, 'walk', 2, 0, 5), sample(10.0005, 'idle', 4, 90, 7)];
    expect(snapLift(close, 10)).toBe(true);
    expect(close).toHaveLength(2);
  });
});

describe('stepMotion: lying down and getting up', () => {
  const sleeper = [0, 0.2, 0.4].map((t) => sample(t, 'sleep')).concat([0.6, 0.8, 1.0, 1.2].map((t) => sample(t, 'idle')));

  it('getting up from a turned lie turns back to its facing over 0.2 s, never more in a frame than the fade\'s first step', () => {
    const frames = play(stillMotion(), sleeper, 0, 1.2, { lie: 180 });
    const lying = frames.filter((f) => f.T > 0.25 && f.T < 0.6);
    expect(lying.every((f) => Math.abs(f.heading - 180) < 1e-6)).toBe(true);          // lies the clear way
    expect(biggestTurn(frames.map((f) => f.heading))).toBeLessThanOrEqual(180 * easeOut(DT / 0.2) + 1e-6);
    const up = frames.find((f) => f.pose === 'idle')!;
    expect(up.heading).toBeCloseTo(180, 6);                                       // the first frame up: still where it lay
    expect(frames.filter((f) => f.T >= up.T + 0.21).every((f) => f.heading === 0)).toBe(true);   // then its facing again
  });

  it('getting up from being knocked down turns back to its facing over the rise (0.5 s), as it gets up', () => {
    const knocked = [0, 0.2, 0.4].map((t): MotionSample => ({ ...sample(t, 'idle'), act: 'knocked' })).concat([0.6, 0.8, 1.0, 1.2, 1.4].map((t) => sample(t, 'idle')));
    const frames = play(stillMotion(), knocked, 0, 1.4, { lie: 180 });
    const up = frames.find((f) => f.pose === 'idle')!;
    const at = (s: number) => frames.find((f) => f.T >= up.T + s - 1e-9)!.heading;
    expect(at(0.25)).not.toBe(0);                                      // still turning after the 0.2 s fade (as the rise, front-loaded)
    expect(at(0.51)).toBe(0);                                          // round by the end of the rise
  });

  it('under reduced motion it lies and gets up turned at once', () => {
    const frames = play(stillMotion(), sleeper, 0, 1.2, { lie: 180, reducedMotion: true });
    const up = frames.findIndex((f) => f.pose === 'idle');
    expect(frames[up - 1].heading).toBe(180);
    expect(frames[up].heading).toBe(0);
  });
});

describe('stepMotion: in a bed (Task 5.9)', () => {
  /** Where the view lays this body in its bed: its feet at the foot of the mattress (south), the bed running north-south. */
  const BED = { x: 5, y: 5.9, h: 2.5, heading: 180 };
  const beside = (t: number): MotionSample => ({ t, x: 5, y: 4, h: 2, facing: 0, anim: 'idle' });
  const inBed = (t: number, act?: 'knocked'): MotionSample => ({ t, x: 5, y: 5, h: 2.5, facing: 0, anim: act ? 'idle' : 'sleep', act });
  /** It walks up, lies down in its bed at 0.6 s, and gets up again at 1.6 s. */
  const night = (act?: 'knocked'): MotionSample[] => [
    ...[0, 0.2, 0.4].map(beside), ...[0.6, 0.8, 1.0, 1.2, 1.4].map((t) => inBed(t, act)), ...[1.6, 1.8, 2.0, 2.2, 2.4].map(beside),
  ];
  const LIES = new Set<BodyPose>(['sleep', 'knocked', 'dead']);
  /** Steps it frame by frame as the view does: a body lying where a bed is is given its bed. */
  function playBed(m: AgentMotion, samples: MotionSample[], from: number, to: number, reducedMotion = false) {
    const out: { T: number; pose: BodyPose; x: number; y: number; h: number; heading: number }[] = [];
    let wallTurns = 0;
    for (let T = from; T <= to + 1e-9; T += DT) {
      const at = between(samples, T);
      const pose = at.s0.act ?? at.s0.anim;
      const r = stepMotion(m, {
        samples, at, T, dt: DT, reducedMotion, pose, inBoat: false,
        lieHeading: (_x, _y, _h, f) => { wallTurns++; return f + 90; },
        bed: LIES.has(pose) ? BED : null,
      });
      out.push({ T, pose: r.pose, x: r.x, y: r.y, h: r.h, heading: r.heading });
    }
    return { frames: out, wallTurns };
  }
  const near = (f: { x: number; y: number; h: number }, p: { x: number; y: number; h: number }): boolean =>
    Math.hypot(f.x - p.x, f.y - p.y, f.h - p.h) < 1e-6;

  it('a sleeper lies at its bed spot, turned to the bed, not by the wall turn, easing in and out of it', () => {
    const { frames, wallTurns } = playBed(stillMotion(), night(), 0, 2.4);
    expect(wallTurns).toBe(0);                                                    // the bed decides, not lieHeading
    const lying = frames.filter((f) => f.T > 0.6 + 0.21 && f.T < 1.6);
    expect(lying.length).toBeGreaterThan(30);
    expect(lying.every((f) => near(f, BED) && Math.abs(f.heading - 180) < 1e-6)).toBe(true);
    // No jump going in or out: from frame to frame it moves at most the glide's first step (the 1.9 m from its bed spot to
    // where it gets up, times the ease's first frame), never the whole way at once.
    const steps = frames.slice(1).map((f, i) => Math.hypot(f.x - frames[i].x, f.y - frames[i].y));
    expect(Math.max(...steps)).toBeLessThanOrEqual(1.9 * easeOut(DT / 0.2) + 1e-6);
    // Getting up: the first frame standing is where it lay, and 0.2 s on it is where its frames put it, facing their way.
    const up = frames.findIndex((f) => f.T > 1 && f.pose === 'idle');
    expect(Math.abs(frames[up].T - 1.6)).toBeLessThanOrEqual(DT + 1e-9);          // the first frame its frames have it up
    expect(near(frames[up], BED)).toBe(true);
    expect(frames[up].heading).toBeCloseTo(180, 6);
    const later = frames.filter((f) => f.T >= frames[up].T + 0.21);
    expect(later.every((f) => near(f, { x: 5, y: 4, h: 2 }) && f.heading === 0)).toBe(true);
  });

  it('a sleeper knocked down in its bed stays in it, and gets up out of it over the rise (0.5 s)', () => {
    const { frames } = playBed(stillMotion(), night('knocked'), 0, 2.4);
    expect(frames.filter((f) => f.T > 0.81 && f.T < 1.6).every((f) => f.pose === 'knocked' && near(f, BED))).toBe(true);
    const up = frames.find((f) => f.T > 1 && f.pose === 'idle')!;
    const at = (s: number) => frames.find((f) => f.T >= up.T + s - 1e-9)!;
    expect(near(at(0.25), { x: 5, y: 4, h: 2 })).toBe(false);                   // still getting out at a quarter second
    expect(near(at(0.51), { x: 5, y: 4, h: 2 })).toBe(true);
  });

  it('under reduced motion, or first seen in bed, it is in its bed at once, and out of it at once', () => {
    const { frames } = playBed(stillMotion(), night(), 0, 2.4, true);
    expect(near(frames.find((f) => f.pose === 'sleep')!, BED)).toBe(true);
    expect(near(frames.find((f) => f.T > 1 && f.pose === 'idle')!, { x: 5, y: 4, h: 2 })).toBe(true);
    const seen = playBed(stillMotion(), night(), 0.9, 1.0).frames;               // a seek into the night
    expect(near(seen[0], BED) && seen[0].heading === 180).toBe(true);
  });
});

describe('stepMotion: a fisher faces the water it fishes (Ruling LW)', () => {
  const fisher = [0, 0.2, 0.4].map((t): MotionSample => ({ ...sample(t, 'idle'), act: 'fish' })).concat([0.6, 0.8, 1.0].map((t) => sample(t, 'idle')));

  it('turns to the water over the poses\' fade, holds that way while it fishes, and turns back to its facing after', () => {
    const frames = play(stillMotion(), fisher, 0, 1.0, { water: 90 });
    expect(frames[0].heading).toBe(90);                                          // first drawn fishing: facing the water at once
    const later = play(stillMotion(), [sample(-0.2, 'idle'), ...fisher], -0.2, 1.0, { water: 90 });
    expect(later.find((f) => f.pose === 'fish')!.heading).toBeLessThan(90);      // from standing, it turns
    expect(biggestTurn(later.map((f) => f.heading))).toBeLessThanOrEqual(90 * easeOut(DT / 0.2) + 1e-6);
    expect(later.filter((f) => f.pose === 'fish' && f.T > 0.25).every((f) => Math.abs(f.heading - 90) < 1e-6)).toBe(true);
    const done = later.find((f) => f.pose === 'idle' && f.T > 0.5)!;
    expect(later.filter((f) => f.T >= done.T + 0.21).every((f) => f.heading === 0)).toBe(true);   // its own facing again
  });

  it('with no water found it keeps its facing; under reduced motion it turns at once', () => {
    expect(play(stillMotion(), fisher, 0, 0.4).every((f) => f.heading === 0)).toBe(true);
    const still = play(stillMotion(), [sample(-0.2, 'idle'), ...fisher], -0.2, 1.0, { water: 90, reducedMotion: true });
    const first = still.findIndex((f) => f.pose === 'fish');
    expect(still[first].heading).toBe(90);
    const back = still.findIndex((f, i) => i > first && f.pose === 'idle');
    expect(still[back].heading).toBe(0);
  });
});

describe('stepMotion: jumps', () => {
  /** A body on a floor at h = 2 that jumps at `take`, in frames every `every` seconds from 0 to 3 s. */
  const jumping = (take: number, every: number): MotionSample[] => {
    const out: MotionSample[] = [];
    for (let t = 0; t <= 3 + 1e-9; t += every) {
      const air = t - take;
      const up = air > 1e-9 && air < FLIGHT;
      out.push(sample(t, up ? 'jump' : 'idle', 2 + (up ? jumpLift(air) : 0)));
    }
    return out;
  };

  it("a jump in sparse frames (a replay's, every 0.5 s) follows the sim's arc and lands on the ground", () => {
    const frames = play(stillMotion(), jumping(1.05, 0.5), 0.6, 2.6);
    const top = Math.max(...frames.map((f) => f.h));
    expect(top).toBeGreaterThan(2.79);                               // the frames alone reach 2.81 at one sample, linearly
    expect(top).toBeLessThanOrEqual(2 + jumpLift(4 / 9.81) + 1e-9);
    expect(frames.every((f) => f.h >= 2 - 1e-9)).toBe(true);
    expect(frames.filter((f) => f.h > 2.01).every((f) => f.pose === 'jump')).toBe(true);
    const last = frames[frames.length - 1];
    expect(last.h).toBeCloseTo(2, 9);
    expect(last.pose).toBe('idle');
  });

  it('the crouch starts when the jump is first seen and fits the time left; with under half its time left, there is none', () => {
    const ground = [0, 0.2, 0.4, 0.6, 0.8, 1.0].map((t) => sample(t, 'idle'));
    const full = jumping(1.0, 0.2);
    const seenAt = (seen: number): { T: number; dip: number }[] => {
      const m = stillMotion();
      return [...play(m, ground, 0.8, seen - DT / 2), ...play(m, full, seen, 1.0 - 1e-6)];
    };
    const late = seenAt(1.0 - 0.05);                                 // 0.05 s left: under half of 0.12
    expect(Math.max(...late.map((f) => f.dip))).toBe(0);
    const early = seenAt(1.0 - 0.1);                                 // 0.1 s left: a crouch squeezed into it
    const dips = early.filter((f) => f.T >= 0.9 - 1e-9).map((f) => f.dip);
    expect(dips[0]).toBeCloseTo(0, 9);                               // from nothing, where it was first seen
    expect(Math.max(...dips)).toBeGreaterThan(CROUCH.dip * 0.95);
    expect(dips[dips.length - 1]).toBeLessThan(dips[dips.length - 2]); // coming back up by take-off
    expect(dips[dips.length - 1]).toBeLessThanOrEqual(CROUCH.dip * Math.sin((Math.PI * DT) / 0.1) + 1e-9);
  });
});

describe('stepMotion: hops (Task 5.6: a heavy carrier too)', () => {
  it('a walker or a heavy carrier hops a 0.5 m step; a carrier standing still does not', () => {
    for (const anim of ['walk', 'carry'] as const) {
      const frames = play(stillMotion(), [sample(0, anim, 2), sample(0.5, anim, 2.5)], 0, 0.5);
      const mid = frames[Math.round(frames.length / 2)];
      expect(mid.h, anim).toBeGreaterThan(2.25 + 0.1);                // over the straight line between the two heights
    }
    const still = play(stillMotion(), [sample(0, 'idle', 2), sample(0.5, 'carry', 2.5)], 0, 0.5);
    expect(still[Math.round(still.length / 2)].h).toBeCloseTo(2.25, 1);
  });
});

describe('stepMotion: climbing down', () => {
  it('a climb going down at all is drawn climbing down, however slowly; level, it keeps what it was', () => {
    const slow = [0, 0.2, 0.4, 0.6].map((t, i) => sample(t, 'climb', 3 - 0.02 * i));          // 0.1 m/s down
    expect(play(stillMotion(), slow, 0.1, 0.5).every((f) => f.pose === 'climb_down')).toBe(true);
    const up = [0, 0.2, 0.4].map((t, i) => sample(t, 'climb', 1 + 0.1 * i));
    expect(play(stillMotion(), up, 0.1, 0.3).every((f) => f.pose === 'climb')).toBe(true);
    const thenLevel = [sample(0, 'climb', 3), sample(0.2, 'climb', 2.9), sample(0.4, 'climb', 2.9)];
    expect(play(stillMotion(), thenLevel, 0.1, 0.4).every((f) => f.pose === 'climb_down')).toBe(true);
  });
});

describe('zombieHeight', () => {
  it('a zombie sunk 0.25 m into the ground is drawn standing on it; a step up is followed quickly, not popped', () => {
    const g = new VoxelGrid({ nx: 40, ny: 40, nh: 16, x0: 0, y0: 0, h0: 0 });
    for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) for (let k = 0; k < 4; k++) g.set(i, j, k, B.Stone);   // ground at h = 1
    const under = (fromH: number): number | null => groundBelow(g, 5, 5, fromH);
    expect(zombieHeight(null, 1 - 0.25, under, DT)).toBeCloseTo(1, 9);
    expect(zombieHeight(null, 1 + 0.4, under, DT)).toBeCloseTo(1, 9);          // floating over it: down on it
    g.set(Math.floor(5 / CELL), Math.floor(5 / CELL), 4, B.Stone);             // a step up, a block high
    let h = 1;
    h = zombieHeight(h, 1, under, DT);
    expect(h).toBeGreaterThan(1);
    expect(h).toBeLessThan(1.1);
    for (let i = 0; i < 30; i++) h = zombieHeight(h, 1, under, DT);
    expect(h).toBeCloseTo(1.25, 3);
    expect(zombieHeight(null, 0.5, () => null, DT)).toBe(0.5);                 // nothing under it: where its frame says
  });
});
