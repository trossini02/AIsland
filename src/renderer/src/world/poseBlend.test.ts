import { describe, expect, it } from 'vitest';
import { basePose } from './agentModel';
import { easeOut } from './easing';
import { BLEND_SECONDS, PoseFader, STILL, crossFade, type JointPose } from './poseBlend';

// Task 5.4: a cross-fade between poses, so sitting down, getting up and a gesture starting no longer pop.

const FIELDS = Object.keys(STILL) as (keyof JointPose)[];
/** A pose with every field set, far from STILL. */
const SIT: JointPose = {
  legL: -Math.PI / 2, legR: -Math.PI / 2, armL: -0.55, armR: -0.55, armLz: -0.05, armRz: 0.05, bodyY: -0.63, bodyZ: 0.2,
  pitch: 0.3, roll: -0.1, yaw: 0.4, headPitch: 0.25, headYaw: -0.35,
};

describe('crossFade', () => {
  it('fades from the old pose to the new over 0.2 s, eased, and never overshoots', () => {
    expect(BLEND_SECONDS).toBe(0.2);
    expect(crossFade(SIT, STILL, 0)).toEqual(SIT);
    expect(crossFade(SIT, STILL, 0.2)).toEqual(STILL);
    const half = crossFade(SIT, STILL, 0.1);
    for (const f of FIELDS) {
      // Eased out: well past half way at half the time, exactly the strong ease-out's share.
      expect(half[f], f).toBeCloseTo(SIT[f] * (1 - easeOut(0.5)), 9);
      expect(Math.abs(half[f]), f).toBeLessThan(Math.abs(SIT[f]) * 0.5);
    }
    for (let t = 0; t <= 0.4; t += 0.01) {
      const p = crossFade(SIT, STILL, t);
      for (const f of FIELDS) {
        expect(p[f], `${f} at ${t}`).toBeGreaterThanOrEqual(Math.min(SIT[f], 0) - 1e-12);
        expect(p[f], `${f} at ${t}`).toBeLessThanOrEqual(Math.max(SIT[f], 0) + 1e-12);
      }
    }
    expect(crossFade(SIT, STILL, 0.1, 0.4)).toEqual(crossFade(SIT, STILL, 0.05));      // its own length, when given
  });
});

describe('PoseFader', () => {
  it('a change mid-fade starts from the pose drawn now', () => {
    const fader = new PoseFader();
    fader.change(SIT);
    let drawn = SIT;
    for (let t = 0; t < 0.1 - 1e-9; t += 1 / 60) drawn = fader.apply(STILL, 1 / 60);
    // A new pose comes at 0.1 s: the fade starts again from what is drawn, so no field jumps.
    const crouch = { ...STILL, legL: -0.96, legR: -0.96, bodyY: -0.27 };
    fader.change(drawn);
    const next = fader.apply(crouch, 1 / 60);
    for (const f of FIELDS) expect(Math.abs(next[f] - drawn[f]), f).toBeLessThan(Math.abs(crouch[f] - drawn[f]) * 0.4 + 1e-9);
    expect(fader.apply(crouch, 0)).toEqual(next);                                  // no time, no change
    for (let i = 0; i < 12; i++) fader.apply(crouch, 1 / 60);
    expect(fader.apply(crouch, 1 / 60)).toBe(crouch);                              // after the fade: the live pose itself
  });

  it('settle ends a fade at once, and a fader never changed draws the live pose', () => {
    const fader = new PoseFader();
    expect(fader.apply(SIT, 1 / 60)).toBe(SIT);
    fader.change(SIT);
    expect(fader.apply(STILL, 1 / 60)).not.toEqual(STILL);
    fader.settle();
    expect(fader.apply(STILL, 1 / 60)).toBe(STILL);
  });

  it("a steady run swings at full amplitude: after 0.3 s, legL peaks at basePose's amplitude within 1%", () => {
    const fader = new PoseFader();
    fader.change(STILL);                                                           // from standing into a run
    const amplitude = Math.max(...Array.from({ length: 629 }, (_, i) => basePose('run', i / 100, 1, false).legL));
    const dt = 1 / 60;
    let phase = 0, peak = -Infinity;
    for (let t = dt; t < 0.3 + (2 * Math.PI) / 12; t += dt) {
      phase += 12 * dt;                                                            // today's run, 12 rad a second
      const live = basePose('run', phase, 1, false);
      const drawn = fader.apply(live, dt);
      if (t >= 0.3) {
        expect(drawn).toBe(live);                                                   // the fade is over: no smoothing
        peak = Math.max(peak, drawn.legL);
      }
    }
    expect(amplitude).toBeCloseTo(0.9, 3);
    expect(Math.abs(peak - amplitude) / amplitude).toBeLessThan(0.01);
  });
});
