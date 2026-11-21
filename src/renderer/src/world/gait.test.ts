import { describe, expect, it } from 'vitest';
import { GRAVITY, JUMP_V, SPEED } from '../../../sim/movement';
import { ZOMBIE } from '../../../sim/zombies';
import {
  CROUCH, CYCLE_M, FLIGHT, FULL_SPEED, JUMP, SQUASH, dipAt, gaitCycle, gaitPhase, jumpLift, jumpNear, jumpTimeAt, stepHop,
  transitionsOf, turnLean, type GaitSample,
} from './gait';

// Task 5.4: steps by distance, hops, the jump's arc, leans and the moments a body changes state.

describe('steps by distance', () => {
  it('a body at full walking speed swings as today: 1.4 m in a second is 7.5 rad', () => expect(gaitPhase(0, 1.4, CYCLE_M.walk)).toBeCloseTo(7.5, 1));

  it('at 0.7× speed the legs swing 0.7× as fast; standing still they do not advance', () => {
    const full = gaitPhase(0, SPEED.walk, CYCLE_M.walk);
    expect(gaitPhase(0, 0.7 * SPEED.walk, CYCLE_M.walk)).toBeCloseTo(0.7 * full, 9);
    expect(gaitPhase(2.5, 0, CYCLE_M.walk)).toBe(2.5);
    expect(gaitPhase(1, 0.5, CYCLE_M.run)).toBeCloseTo(1 + (0.5 * 2 * Math.PI) / CYCLE_M.run, 9);
  });

  it("each gait's cycle gives today's swing rate at the sim's speed (walk 7.5, run 12, swim 4, climb 5, zombie 3.4 rad/s)", () => {
    expect(FULL_SPEED).toEqual({ walk: SPEED.walk, run: SPEED.run, swim: SPEED.swim, climb: SPEED.climb, carry: SPEED.carryHeavy, zombie: ZOMBIE.speed });
    const rate = (g: keyof typeof CYCLE_M): number => gaitPhase(0, FULL_SPEED[g], CYCLE_M[g]);
    expect(rate('walk')).toBeCloseTo(7.5, 1);
    expect(rate('run')).toBeCloseTo(12, 1);
    expect(rate('swim')).toBeCloseTo(4, 1);
    expect(rate('climb')).toBeCloseTo(5, 1);
    expect(rate('zombie')).toBeCloseTo(3.4, 1);
  });

  it('only the gaits step: walking, running, swimming and climbing either way', () => {
    expect(gaitCycle('walk')).toBe(CYCLE_M.walk);
    expect(gaitCycle('run')).toBe(CYCLE_M.run);
    expect(gaitCycle('swim')).toBe(CYCLE_M.swim);
    expect(gaitCycle('climb')).toBe(CYCLE_M.climb);
    expect(gaitCycle('climb_down')).toBe(CYCLE_M.climb);
    for (const p of ['idle', 'jump', 'sleep', 'sit', 'soak', 'chop'] as const) expect(gaitCycle(p), p).toBeNull();
  });

  it("a heavy carrier steps too (Task 5.6): shorter, slower steps under its load, about 4.2 rad/s at the sim's 0.6 m/s", () => {
    expect(gaitCycle('carry')).toBe(CYCLE_M.carry);
    expect(CYCLE_M.carry).toBeLessThan(CYCLE_M.walk);
    expect(gaitPhase(0, FULL_SPEED.carry, CYCLE_M.carry)).toBeCloseTo(4.2, 1);
  });
});

describe('hops and the jump', () => {
  it('hops a 0.25 m step, not a 0.1 m bump or a 1 m drop', () => {
    expect(stepHop(0.25, 0.5)).toBeCloseTo(0.1225);
    expect(stepHop(0.1, 0.5)).toBe(0);
    expect(stepHop(1, 0.5)).toBe(0);
    expect(stepHop(-0.25, 0.5)).toBeCloseTo(0.1225);                // down a step too
    expect(stepHop(0.5, 0)).toBeCloseTo(0, 12);                     // on the ground at each end
    expect(stepHop(0.5, 1)).toBeCloseTo(0, 12);
  });

  it("the jump rises 0.82 m and lands after 0.82 s, as the sim's", () => {
    expect(JUMP.v).toBe(JUMP_V); expect(JUMP.g).toBe(GRAVITY);
    expect(jumpLift(JUMP.v / JUMP.g)).toBeCloseTo(0.8155, 3); expect(jumpLift(2 * JUMP.v / JUMP.g)).toBe(0);
    expect(FLIGHT).toBeCloseTo(0.8155, 3);
    expect(jumpLift(-0.1)).toBe(0);
  });

  it('times a jump from its lift on the way up', () => {
    for (const t of [0, 0.05, 0.2, 0.4]) expect(jumpTimeAt(jumpLift(t))).toBeCloseTo(t, 6);
    expect(jumpTimeAt(5)).toBeCloseTo(JUMP.v / JUMP.g, 6);         // higher than it can go: the top
    expect(jumpTimeAt(-1)).toBe(0);
  });

  it('leans into a turn, a little and never more than 0.12', () => {
    expect(turnLean(0)).toBeCloseTo(0, 12);
    expect(turnLean(1)).toBeCloseTo(-0.05, 9);
    expect(turnLean(-1)).toBeCloseTo(0.05, 9);
    expect(turnLean(20)).toBe(-0.12);
    expect(turnLean(-20)).toBe(0.12);
  });

  it('a crouch before take-off and a squash after landing, each 0.12 s, gone at their ends', () => {
    expect(CROUCH).toEqual({ seconds: 0.12, dip: 0.08 });
    expect(SQUASH).toEqual({ seconds: 0.12, dip: 0.06 });
    expect(dipAt(CROUCH, 0.06)).toBeCloseTo(0.08, 9);
    expect(dipAt(SQUASH, 0.06)).toBeCloseTo(0.06, 9);
    for (const u of [-0.01, 0, 0.12, 0.2]) expect(dipAt(CROUCH, u)).toBeCloseTo(0, 9);
  });
});

describe('jumpNear: the jump a body is about to make, is making or has just made', () => {
  /** Samples of a body that jumps from h = 2 at island time `take`, every `every` seconds from 0 to 3 s. */
  const jumping = (take: number, every: number): GaitSample[] => {
    const out: GaitSample[] = [];
    for (let t = 0; t <= 3 + 1e-9; t += every) {
      const air = t - take;
      const up = air > 1e-9 && air < FLIGHT;
      out.push({ t, h: 2 + (up ? jumpLift(air) : 0), anim: up ? 'jump' : 'idle' });
    }
    return out;
  };

  it('times the take-off from the first airborne sample, live (every 0.2 s) and saved (every 0.5 s)', () => {
    const live = jumpNear(jumping(1.05, 0.2), 1.3)!;
    expect(live.base).toBe(2);
    expect(live.at).toBeCloseTo(1.05, 6);                            // exact while the first sample is on the way up
    const saved = jumpNear(jumping(1.05, 0.5), 1.6)!;
    expect(saved.base).toBe(2);
    expect(saved.at).toBeGreaterThanOrEqual(1.0);                    // never before the last sample on the ground
    expect(saved.at).toBeLessThan(1.5);
  });

  it('is there from a crouch before take-off until a little after landing, and not otherwise', () => {
    const s = jumping(1.05, 0.2);
    expect(jumpNear(s, 1.05 - CROUCH.seconds - 0.01)).toBeNull();
    expect(jumpNear(s, 1.0)).not.toBeNull();
    expect(jumpNear(s, 1.05 + FLIGHT + 0.3)).not.toBeNull();
    expect(jumpNear(s, 2.6)).toBeNull();
  });

  it('a ring that starts mid-jump has nothing to time it from; back-to-back jumps give the newer one', () => {
    const mid = jumping(0.1, 0.2).slice(1);                         // starts in the air
    expect(mid[0].anim).toBe('jump');
    expect(jumpNear(mid, 0.4)).toBeNull();
    const twice = [...jumping(0.25, 0.2).filter((s) => s.t < 1.3), ...jumping(1.45, 0.2).filter((s) => s.t >= 1.3)];
    expect(jumpNear(twice, 1.4)!.at).toBeCloseTo(1.45, 6);          // crouching for the second one
    expect(jumpNear(twice, 0.6)!.at).toBeCloseTo(0.25, 6);
  });
});

describe('transitionsOf', () => {
  it('names the moments a body lands, falls, rises and comes back', () => {
    expect(transitionsOf('jump', 'idle')).toEqual(['land']);
    expect(transitionsOf('jump', 'walk')).toEqual(['land']);
    expect(transitionsOf('jump', 'swim')).toEqual(['land', 'splash']);
    expect(transitionsOf('walk', 'swim')).toEqual(['splash']);
    expect(transitionsOf('idle', 'dead')).toEqual(['fall']);
    expect(transitionsOf('run', 'knocked')).toEqual(['fall']);
    expect(transitionsOf('knocked', 'idle')).toEqual(['rise']);
    expect(transitionsOf('knocked', 'dead')).toEqual([]);           // still lying
    expect(transitionsOf('dead', 'idle')).toEqual(['pop']);
    expect(transitionsOf('dead', 'dead')).toEqual([]);
    expect(transitionsOf('swim', 'swim')).toEqual([]);
    expect(transitionsOf('idle', 'walk')).toEqual([]);
    expect(transitionsOf(null, 'dead')).toEqual([]);                // a replay opening on a body lying dead: no fall
    expect(transitionsOf(null, 'swim')).toEqual([]);
  });
});
