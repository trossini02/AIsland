import { describe, expect, it } from 'vitest';
import { BOLT_TRAVEL } from './boltLayer';
import type { WorldFx } from '../../../shared/fx';
import {
  CRUMBLE, FALL, HITS_MAX, HURT, LUNGE, LUNGE_HIT, OVERDUE_MS, POP_IN, PUSH_SECONDS, RISE, STRIKE, addHit, aimWeight, crumble,
  fallAngle, fallPose, freshHits, hitDelay, hurtPose, leavingZombies, lungePose, nearestZombie, overdueZombies, popIn,
  presentCount, startsCrumbling, stepHits, strikePose, strikeStyle, strikeWaiting, strikeWeight, type Hit, type StrikeStyle,
} from './combatMotion';
import { STILL, type JointPose } from './poseBlend';

// Task 5.7: strikes, hurts, falls, crumbles: the pure timings and poses the models and the view draw.

const STYLES: StrikeStyle[] = ['punch', 'overhead', 'slash'];
/** The joint each style swings, and which way the blow drives it (-1: the value falls as the blow goes in). */
const SWING: Record<StrikeStyle, { joint: keyof JointPose; sign: 1 | -1 }> = {
  punch: { joint: 'armR', sign: -1 }, overhead: { joint: 'armR', sign: 1 }, slash: { joint: 'armRz', sign: -1 },
};

describe('strikes (Task 5.7)', () => {
  it('swings by what is in the right hand', () => {
    expect(['axe', 'wooden_pickaxe', 'pickaxe', 'stick', 'torch', 'fishing_rod', 'shell', null].map(strikeStyle))
      .toEqual(['overhead', 'overhead', 'overhead', 'slash', 'slash', 'slash', 'punch', 'punch']);
  });

  it('the hit lands at 0.25 s and the swing is over by 0.55 s', () => {
    expect(STRIKE).toEqual({ windup: 0.15, strike: 0.1, recover: 0.3 });
    for (const style of STYLES) {
      const { joint, sign } = SWING[style];
      const at = (t: number): number => strikePose(style, t)![joint]!;
      // The wind-up goes the other way first; then the blow drives in at full speed and stops dead at the hit.
      expect(Math.sign(at(0.15) - at(0)), `${style} winds up`).toBe(-sign);
      for (const t of [0.17, 0.2, 0.23]) expect(sign * (at(0.25) - at(t)), `${style} at ${t}`).toBeGreaterThan(0);
      const into = sign * (at(0.25) - at(0.24)) / 0.01, after = Math.abs(at(0.26) - at(0.25)) / 0.01;
      expect(into, style).toBeGreaterThan(5);                          // radians a second
      expect(after, style).toBeLessThan(into / 4);
      expect(strikePose(style, 0.55 - 1e-9), style).not.toBeNull();
      expect(strikePose(style, 0.56), style).toBeNull();
      // From rest and back to rest: the swing starts and ends with the arm at the body's side.
      expect(at(0)).toBeCloseTo(0, 6);
      expect(at(0.55 - 1e-9)).toBeCloseTo(0, 3);
    }
    // The brief's own keys: a punch drives the right arm straight out with a small lunge; an overhead brings both arms from
    // -2.8 down to -1.0; a slash swings the right arm across and turns the body with it.
    expect(strikePose('punch', 0.25)).toMatchObject({ armR: -Math.PI / 2, bodyZ: 0.12 });
    expect(strikePose('overhead', 0.15)).toMatchObject({ armR: -2.8, armL: -2.8 });
    expect(strikePose('overhead', 0.25)).toMatchObject({ armR: -1.0, armL: -1.0 });
    const across = strikePose('slash', 0.25)!, back = strikePose('slash', 0.15)!;
    expect(across.armRz!).toBeLessThan(0);
    expect(back.armRz!).toBeGreaterThan(0.5);
    expect(Math.sign(across.yaw!)).toBe(-Math.sign(back.yaw!));
  });

  it('a strike is laid over the body in full from the wind-up to the hit, and lets go by the end', () => {
    expect(strikeWeight(0)).toBe(0);
    expect(strikeWeight(0.1)).toBeCloseTo(1, 6);
    expect(strikeWeight(0.25)).toBe(1);
    expect(strikeWeight(0.4)).toBeGreaterThan(0);
    expect(strikeWeight(0.4)).toBeLessThan(1);
    expect(strikeWeight(0.55)).toBe(0);
    for (let t = 0.25; t < 0.55; t += 0.01) expect(strikeWeight(t + 0.01)).toBeLessThanOrEqual(strikeWeight(t));
  });

  it('the attacker turns to its target over the wind-up, holds through the hit, and turns back as it recovers', () => {
    expect(aimWeight(0)).toBe(0);
    expect(aimWeight(0.05)).toBeGreaterThan(0.5);                    // the strong ease-out: most of the turn early
    expect(aimWeight(STRIKE.windup)).toBe(1);
    expect(aimWeight(0.25)).toBe(1);
    expect(aimWeight(0.4)).toBeLessThan(1);
    expect(aimWeight(0.55)).toBe(0);
    expect(aimWeight(2)).toBe(0);
  });
});

describe('hurts (Task 5.7)', () => {
  it('the red flash fades over 0.15 s; the push eases back to nothing', () => {
    expect(HURT).toEqual({ flinch: 0.25, back: 0.3, flash: 0.15, push: 0.15 });
    expect(PUSH_SECONDS).toBe(0.4);
    expect(hurtPose(0)!.flash).toBe(1);
    expect(hurtPose(0.05)!.flash).toBeGreaterThan(0.6);              // still plainly red a few frames on
    expect(hurtPose(0.16)!.flash).toBe(0);
    for (let t = 0; t < 0.15; t += 0.01) expect(hurtPose(t + 0.01)!.flash).toBeLessThanOrEqual(hurtPose(t)!.flash);
    // Shoved back fast, then eased back to where it stands.
    const pushes = Array.from({ length: 41 }, (_, i) => hurtPose(i / 100)?.push ?? 0);
    expect(Math.max(...pushes)).toBeCloseTo(HURT.push, 2);
    expect(pushes.indexOf(Math.max(...pushes))).toBeLessThanOrEqual(8);
    expect(hurtPose(0.4)!.push).toBe(0);
    for (const p of pushes) expect(p).toBeGreaterThanOrEqual(0);
  });

  it('flinches back and turns its head away, then stands as it was by 0.55 s', () => {
    const deepest = hurtPose(HURT.flinch)!.pose;
    expect(deepest.pitch!).toBeLessThan(-0.15);                      // a lean back
    expect(Math.abs(deepest.headYaw!)).toBeGreaterThan(0.15);        // and a head turn
    expect(Math.abs(hurtPose(0.05)!.pose.pitch!)).toBeGreaterThan(0.5 * Math.abs(deepest.pitch!));   // the flinch is quick
    expect(hurtPose(0.55 - 1e-9)!.pose.pitch!).toBeCloseTo(0, 3);
    expect(hurtPose(0.56)).toBeNull();
  });
});

describe('falls, getting up, coming back (Task 5.7)', () => {
  it('a fall eases in to lying flat by 0.6 s', () => {
    expect(FALL).toEqual({ seconds: 0.6, settle: 0.08 });
    expect(fallAngle(0)).toBe(0);
    expect(fallAngle(0.3)).toBeGreaterThan(-Math.PI / 4);            // slower first, as under gravity
    expect(fallAngle(0.6)).toBeCloseTo(-Math.PI / 2, 9);
    for (let t = 0; t < 0.6; t += 0.01) expect(fallAngle(t + 0.01)).toBeLessThanOrEqual(fallAngle(t));
    // Then a small settle: it comes up 0.05 rad and lies down again.
    const settle = Array.from({ length: 9 }, (_, i) => fallAngle(0.6 + i * 0.01));
    expect(Math.max(...settle)).toBeCloseTo(-Math.PI / 2 + 0.05, 2);
    expect(fallAngle(0.6 + FALL.settle)).toBeCloseTo(-Math.PI / 2, 9);
    expect(fallAngle(5)).toBe(-Math.PI / 2);
  });

  it('a falling body goes from how it stood to how it lies with the fall, its arms thrown up on the way', () => {
    const from: JointPose = { ...STILL, armL: -0.4, armR: 0.4 };
    const to: JointPose = { ...STILL, pitch: -Math.PI / 2, bodyY: 0.17, armLz: -0.5, armRz: 0.5 };
    expect(fallPose(from, to, 0)).toEqual(from);
    expect(fallPose(from, to, 5)).toEqual(to);
    const mid = fallPose(from, to, 0.45);
    expect(mid.pitch).toBeCloseTo(fallAngle(0.45), 9);
    expect(mid.bodyY).toBeGreaterThan(0);
    expect(mid.bodyY).toBeLessThan(0.17);
    expect(mid.armL).toBeLessThan(-0.4);                               // flung forward and up as it goes over
    expect(mid.armR).toBeLessThan(0);
  });

  it('a body getting up takes 0.5 s; one back from death grows from 0.6 to 1 in 0.25 s', () => {
    expect(RISE).toBe(0.5);
    expect(POP_IN).toBe(0.25);
    expect(popIn(0)).toBeCloseTo(0.6, 9);
    expect(popIn(0.05)!).toBeGreaterThan(0.8);                        // the strong ease-out
    expect(popIn(0.25)).toBeNull();
    for (let t = 0; t < 0.24; t += 0.01) expect(popIn(t + 0.01)!).toBeGreaterThanOrEqual(popIn(t)!);
  });
});

describe('zombies (Task 5.7)', () => {
  it('a lunge thrusts the arms out with a lean, then draws them back by 0.35 s', () => {
    expect(LUNGE).toBe(0.35);
    expect(lungePose(0)!.arms).toBeCloseTo(0, 9);
    expect(lungePose(0)!.lean).toBeCloseTo(0, 9);
    const out = lungePose(LUNGE_HIT)!;
    expect(out.arms).toBeLessThan(-0.8);                               // forward and up
    expect(out.lean).toBeGreaterThan(0.1);
    for (const t of [0.05, 0.1, 0.2, 0.3]) expect(lungePose(t)!.arms).toBeGreaterThan(out.arms);
    expect(lungePose(0.35)).toBeNull();
    // A share of the thrust (the gap to the one it lunges at is short): the arms and the lean go only that far.
    expect(lungePose(LUNGE_HIT, 0.5)!.arms).toBeCloseTo(out.arms / 2, 9);
    expect(lungePose(LUNGE_HIT, 0.5)!.lean).toBeCloseTo(out.lean / 2, 9);
  });

  it('a crumble sinks and shrinks, and is over at 0.8 s', () => {
    expect(CRUMBLE).toEqual({ seconds: 0.8, sink: 0.35 });
    expect(crumble(0)).toEqual({ sink: 0, scale: 1 });
    const late = crumble(0.79)!;
    expect(late.sink).toBeCloseTo(CRUMBLE.sink, 2);
    expect(late.scale).toBeGreaterThan(0.1);                           // never to nothing: the sand hides the rest
    expect(late.scale).toBeLessThan(0.4);
    for (let t = 0; t < 0.78; t += 0.02) {
      expect(crumble(t + 0.02)!.sink).toBeGreaterThanOrEqual(crumble(t)!.sink);
      expect(crumble(t + 0.02)!.scale).toBeLessThanOrEqual(crumble(t)!.scale);
    }
    expect(crumble(0.81)).toBeNull();
  });

  it("an old run's zombie hit finds the nearest zombie within 2 m, or none", () => {
    const zs = [{ id: 'zombie#1', x: 3, z: 0 }, { id: 'zombie#2', x: 1.5, z: 0.5 }, { id: 'zombie#3', x: -1.9, z: 0 }];
    expect(nearestZombie(zs, 0, 0)).toBe('zombie#2');
    expect(nearestZombie(zs, 5, 0)).toBe('zombie#1');
    expect(nearestZombie(zs, 0, 10)).toBeNull();
    expect(nearestZombie([], 0, 0)).toBeNull();
    expect(nearestZombie(zs, 4.6, 0, 1)).toBeNull();
  });

  it('a zombie gone at a jump is removed at once; gone otherwise, it crumbles', () => {
    const drawn = new Set(['zombie#1', 'zombie#2', 'zombie#3']);
    expect(leavingZombies(drawn, new Set(['zombie#2']), false)).toEqual({ crumble: ['zombie#1', 'zombie#3'], drop: [] });
    expect(leavingZombies(drawn, new Set(['zombie#2']), true)).toEqual({ crumble: [], drop: ['zombie#1', 'zombie#3'] });
    expect(leavingZombies(drawn, drawn, false)).toEqual({ crumble: [], drop: [] });
  });
});

describe('when a hit lands (Task 5.7)', () => {
  const hit = (target: string, wait: number, bornMs = 0): Hit => ({ target, by: 'agent-1', ranged: false, in: wait, bornMs });

  it('lands on the swing, on the lunge, or as the fireball arrives', () => {
    expect(hitDelay('agent', false, false)).toBeCloseTo(STRIKE.windup + STRIKE.strike, 9);
    expect(hitDelay('zombie', false, false)).toBe(LUNGE_HIT);
    expect(LUNGE_HIT).toBeLessThanOrEqual(0.15);
    expect(hitDelay(null, false, false)).toBeCloseTo(0.25, 9);       // nobody drawn swinging: at the sim's moment
    expect(hitDelay('agent', true, false)).toBe(BOLT_TRAVEL);
    expect(hitDelay('agent', true, true)).toBe(0);                    // reduced motion: the fireball's flash is there at once
  });

  it('a hit lands once, after its wait in real seconds, however the frames are cut', () => {
    let list: Hit[] = [hit('z1', 0.25), hit('z2', 0.15)];
    const landed: string[] = [];
    for (let i = 0; i < 30; i++) {
      const { land, wait } = stepHits(list, 1 / 60);
      landed.push(...land.map((h) => `${h.target}@${i + 1}`));
      list = wait;
    }
    expect(landed).toEqual(['z2@9', 'z1@15']);
    expect(list).toEqual([]);
    expect(stepHits([hit('z1', 0)], 0).land).toHaveLength(1);
  });

  it('a hit that has waited 2 real seconds (a hidden window plays no frames) is let go, not landed late', () => {
    expect(OVERDUE_MS).toBe(2000);
    const list = [hit('z1', 0.25, 1000), hit('z2', 0.25, 2500), hit('z3', 0.25, 2999)];
    expect(freshHits(list, 3001).map((h) => h.target)).toEqual(['z2', 'z3']);
    expect(freshHits(list, 1100)).toEqual(list);
  });

  it('keeps at most 64 waiting, the newest', () => {
    let list: Hit[] = [];
    for (let i = 0; i < 100; i++) list = addHit(list, hit(`z${i}`, 1));
    expect(HITS_MAX).toBe(64);
    expect(list.map((h) => h.target)).toEqual(Array.from({ length: 64 }, (_, i) => `z${i + 36}`));
  });
});

describe("the view's rules for zombies that go (Task 5.7 fix round 1)", () => {
  const strike = (target: string, ranged = false): WorldFx => ({ t: 10, kind: 'strike', by: 'agent-1', target, ...(ranged ? { ranged: true as const } : {}) });

  it('a zombie that left while the window was hidden is let go after 2 real seconds, not crumbled late; one crumbling stays', () => {
    const zs = [
      { id: 'z1', leftMs: 1000, crumbling: false }, { id: 'z2', leftMs: 2500, crumbling: false },
      { id: 'z3', leftMs: 0, crumbling: true }, { id: 'z4', leftMs: null, crumbling: false },
    ];
    expect(overdueZombies(zs, 3500)).toEqual(['z1']);
    expect(overdueZombies(zs, 2900)).toEqual([]);
  });

  it('the zombie count leaves out the zombies that have gone from the frames', () => {
    expect(presentCount([{ goneAt: null }, { goneAt: 5 }, { goneAt: null }])).toBe(2);
    expect(presentCount([])).toBe(0);
  });

  /**
   * Plays the view's rules frame by frame (60 a second) for a zombie the frames dropped at island time 10 with a strike on
   * it in the same frame, the picture already there (caught up, as when paused): when its crumble starts (seconds), or null.
   */
  function killed(ranged: boolean, renderT = 10): number | null {
    let queue: WorldFx[] = [strike('z1', ranged)];
    let hits: Hit[] = [];
    for (let i = 0; i < 120; i++) {
      // A frame: the zombies first (where the crumble starts), then the hits due, then the effects due (WorldView.tick).
      if (startsCrumbling({ goneAt: 10, crumbling: false }, renderT, strikeWaiting('z1', hits, queue))) return i / 60;
      hits = stepHits(hits, 1 / 60).wait;
      for (const fx of queue) if (fx.kind === 'strike') hits = addHit(hits, { target: fx.target, by: fx.by, ranged: !!fx.ranged, in: hitDelay('agent', !!fx.ranged, false), bornMs: 0 });
      queue = [];
    }
    return null;
  }

  it('a zombie struck down crumbles only once the blow that killed it has landed', () => {
    expect(killed(false)).toBeCloseTo(16 / 60, 9);                     // the swing's 0.25 s, then the next frame
    expect(startsCrumbling({ goneAt: 10, crumbling: false }, 9.9, false)).toBe(false);   // the picture is not there yet
    expect(startsCrumbling({ goneAt: 10, crumbling: true }, 10, false)).toBe(false);     // it is already crumbling
    expect(startsCrumbling({ goneAt: null, crumbling: false }, 10, false)).toBe(false);  // it is still in the frames
    expect(startsCrumbling({ goneAt: 10, crumbling: false }, 10, false)).toBe(true);
  });

  it('a fire shot that kills: the zombie stands until the fireball reaches it, then crumbles', () => {
    expect(killed(true)).toBeCloseTo(Math.round(BOLT_TRAVEL * 60 + 1) / 60, 9);
    expect(strikeWaiting('z1', [], [strike('z2')])).toBe(false);       // a strike on another zombie holds nothing
  });
});
