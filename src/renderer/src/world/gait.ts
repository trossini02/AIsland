import type { BodyPose } from './agentModel';

// Task 5.4: how bodies step, hop, jump and lean, drawn from where the frames put them. Drawing only: the sim's speeds, its
// jump and its heights stay as they are.

/**
 * Metres a body covers in one full step cycle (two steps), for each gait. These are today's swing rates at the sim's speeds
 * (walk 7.5 rad/s at 1.4 m/s, run 12 at 3.5, swim 4 at 0.8, climb 5 at 0.5, a zombie's shamble 3.4 at 1.0), so a body at
 * full speed swings exactly as before, and a slowed one (tired, or a zombie wandering) takes slower steps instead of sliding.
 * A heavy carrier (Task 5.6, from Task 5.4's review) takes shorter, slower steps under its load: 0.9 m a cycle, 4.2 rad/s
 * at the sim's 0.6 m/s.
 */
export const CYCLE_M = { walk: 1.17, run: 1.83, swim: 1.26, climb: 0.63, carry: 0.9, zombie: 1.85 } as const;

/**
 * The sim's full speeds for each gait (metres a second), mirrored here because the renderer does not import the sim: a body
 * drawn with no distance given steps at these (a test checks they match `movement.ts` and `zombies.ts`).
 */
export const FULL_SPEED = { walk: 1.4, run: 3.5, swim: 0.8, climb: 0.5, carry: 0.6, zombie: 1.0 } as const;

/** The step phase after covering `metres` more: one cycle of `cycle` metres is 2π. */
export function gaitPhase(phase: number, metres: number, cycle: number): number {
  return phase + (metres * 2 * Math.PI) / cycle;
}

/** Which gait a pose steps in: walking, running, swimming, climbing (up or down) and carrying a heavy load do; every other pose stands. */
export function gaitOf(pose: BodyPose): 'walk' | 'run' | 'swim' | 'climb' | 'carry' | null {
  switch (pose) {
    case 'walk': case 'run': case 'swim': case 'climb': case 'carry': return pose;
    case 'climb_down': return 'climb';
    default: return null;
  }
}

/** The metres of one step cycle of a pose, or null for a pose that doesn't step. */
export function gaitCycle(pose: BodyPose): number | null {
  const g = gaitOf(pose);
  return g ? CYCLE_M[g] : null;
}

/**
 * At most this much of a step cycle in one drawn frame (a sixth, 60°): at a high sim speed the legs then scurry at their
 * fastest instead of strobing, and a body set down somewhere else doesn't spin its legs. The caller caps; `gaitPhase` is exact.
 */
export const MAX_CYCLE_PER_FRAME = 1 / 6;

/**
 * The lift of a hop up or down a step (metres) at `u` (0..1) of the way between two samples whose heights differ by `dh`:
 * only for a step of 0.2 to 0.55 m (a bump is walked over, a ledge climbed), on the ground at each end.
 */
export function stepHop(dh: number, u: number): number {
  const d = Math.abs(dh);
  if (d < 0.2 || d > 0.55) return 0;
  return (0.06 + 0.25 * d) * Math.sin(Math.PI * u);
}

/** The sim's jump (`movement.ts`'s JUMP_V and GRAVITY, mirrored; a test checks they match): take-off speed and gravity. */
export const JUMP = { v: 4, g: 9.81 };
/** How long a jump is in the air: 0.82 s. */
export const FLIGHT = (2 * JUMP.v) / JUMP.g;

/** How high a jump has lifted the body `t` seconds after take-off (metres; 0 before it and once it has landed). */
export function jumpLift(t: number): number {
  return Math.max(0, JUMP.v * t - (JUMP.g * t * t) / 2);
}

/** The time after take-off at which a jump is `lift` metres up on its way up (the top for a lift above it, 0 for none). */
export function jumpTimeAt(lift: number): number {
  const top = (JUMP.v * JUMP.v) / (2 * JUMP.g);
  const l = Math.min(top, Math.max(0, lift));
  return (JUMP.v - Math.sqrt(Math.max(0, JUMP.v * JUMP.v - 2 * JUMP.g * l))) / JUMP.g;
}

/**
 * How far a body leans into a turn (radians of roll, to its left for a left turn) for `turnRate`, how fast it turns in
 * radians a second, positive to its left (anticlockwise seen from above, as the root's rotation about y grows).
 */
export function turnLean(turnRate: number): number {
  return Math.min(0.12, Math.max(-0.12, -turnRate * 0.05));
}

/** A short dip on bent knees: the crouch before a jump's take-off, and the squash after it lands. */
export interface Dip { seconds: number; dip: number }
export const CROUCH: Dip = { seconds: 0.12, dip: 0.08 };
export const SQUASH: Dip = { seconds: 0.12, dip: 0.06 };

/** How far down a dip has the body `u` seconds into it (metres): a smooth bump, nothing at its ends or outside it. */
export function dipAt(d: Dip, u: number): number {
  if (!(u > 0 && u < d.seconds)) return 0;
  return d.dip * Math.sin((Math.PI * u) / d.seconds);
}

/** What the jump finder reads from a body's frames: when, how high, and in what anim. */
export interface GaitSample { t: number; h: number; anim: string }

/** How long after landing a jump is still looked at, so the picture lands with the arc even when a frame comes late. */
const AFTER_LANDING = 0.5;

/**
 * The jump a body is about to make, is making or has just made at island time `T`: the ground it left (`base`, the height of
 * the sample before its first `jump` sample) and when it left it (`at`, timed back from that first sample's lift on the way
 * up, so sparse replay frames still give the arc; never before the sample before it). From a crouch before take-off to a
 * little after landing; with two jumps near, the newer. Null when none is near, or when the samples start in mid-air.
 */
export function jumpNear(samples: readonly GaitSample[], T: number): { base: number; at: number } | null {
  let found: { base: number; at: number } | null = null;
  for (let i = 1; i < samples.length; i++) {
    const s = samples[i], prev = samples[i - 1];
    if (s.anim !== 'jump' || prev.anim === 'jump') continue;
    const base = prev.h;
    const at = Math.max(prev.t, s.t - jumpTimeAt(s.h - base));
    if (T >= at - CROUCH.seconds && T <= at + FLIGHT + AFTER_LANDING) found = { base, at };
  }
  return found;
}

/** The moments a body changes state, for what plays when they happen (a dust puff, a splash, a fall, getting up). */
export type Transition = 'land' | 'splash' | 'fall' | 'rise' | 'pop';

const LYING = new Set<BodyPose>(['sleep', 'dead', 'knocked']);

/**
 * What happens between the pose drawn before (`prev`; null for a body just drawn, which changes nothing) and the one now:
 * leaving a jump lands, going into the water splashes, a standing body going dead or knocked down falls, a knocked-down one
 * getting up rises, and a dead one drawn as anything else comes back (pops).
 */
export function transitionsOf(prev: BodyPose | null, next: BodyPose): Transition[] {
  if (prev === null || prev === next) return [];
  const out: Transition[] = [];
  if (prev === 'jump') out.push('land');
  if (next === 'swim') out.push('splash');
  if (!LYING.has(prev) && (next === 'dead' || next === 'knocked')) out.push('fall');
  if (prev === 'knocked' && !LYING.has(next)) out.push('rise');
  if (prev === 'dead') out.push('pop');
  return out;
}
