import type { AnimState, FrameAct } from '../../../shared/events';
import type { BodyPose, Motion } from './agentModel';
import { lerpBearing } from './bearing';
import { easeOut } from './easing';
import { CROUCH, FLIGHT, MAX_CYCLE_PER_FRAME, SQUASH, dipAt, gaitCycle, jumpLift, jumpNear, stepHop, transitionsOf, type Transition } from './gait';
import { RISE } from './combatMotion';
import { BLEND_SECONDS } from './poseBlend';

// Task 5.4 (fix round 1, review minor 4): how one body moves between its frames, as a pure step the view calls each frame.
// Drawing only: the sim's positions, heights and speeds stay as they are.

/** One of a body's frames: where it is, which way it faces, its anim and act. */
export interface MotionSample { t: number; x: number; y: number; h: number; facing: number; anim: AnimState; act?: FrameAct }

/** Where the frames put a body at island time T: the samples either side, how far between them (0..1), and the place and facing there. */
export interface Between { s0: MotionSample; s1: MotionSample; u: number; x: number; y: number; h: number; facing: number }

/** Where a body is between its frames at island time `T` (the last sample, past the newest). `samples` is never empty. */
export function between(samples: readonly MotionSample[], T: number): Between {
  let k = samples.length - 1;
  while (k > 0 && samples[k].t > T) k--;
  const s0 = samples[k], s1 = samples[Math.min(k + 1, samples.length - 1)];
  const u = s1.t > s0.t ? Math.min(1, Math.max(0, (T - s0.t) / (s1.t - s0.t))) : 0;
  return {
    s0, s1, u, x: s0.x + (s1.x - s0.x) * u, y: s0.y + (s1.y - s0.y) * u, h: s0.h + (s1.h - s0.h) * u,
    facing: lerpBearing(s0.facing, s1.facing, u),
  };
}

/** How long before the frame after a lift its body is still drawn where it was (island seconds): the lift is a snap. */
const LIFT_SNAP_S = 1e-3;

/**
 * A rescue lift at island time `at` (Task 1.3; Task 5.12): the sim moves the body before the clock moves on, so the frame
 * at `at` still has it where it was and the first frame after `at` has it where it landed. A copy of the frame before that
 * one goes in just before it (`samples` is changed), so the body is drawn where it was until then and there at once after,
 * never gliding through the rock between. True once the frame after the lift is in `samples` (nothing more to do), false
 * while it is still to come (call again when it is).
 */
export function snapLift(samples: MotionSample[], at: number): boolean {
  const k = samples.findIndex((s) => s.t > at);
  if (k < 0) return false;
  if (k === 0) return true;
  const before = samples[k - 1], after = samples[k];
  if (after.t - before.t > LIFT_SNAP_S) samples.splice(k, 0, { ...before, t: after.t - LIFT_SNAP_S });
  return true;
}

/**
 * One body's motion state. `drawn`: where it was drawn last frame, its heading and pose (null after a jump in time or while
 * it is not drawn). `climbingDown`: whether its climb goes down. `landedAt`: when it last landed (island time), for the
 * squash. `crouch`: the crouch before the coming jump (when it took off, when the crouch started, and how long it is; 0 for
 * none). `lie`: while it lies (or fishes, Ruling LW), why, the way it lies clear of walls (or faces its water), the heading
 * it turned from and for how long; `unturn`, after it gets up (or stops fishing), the heading it turns back from to its
 * facing, for how long and over how long (the poses' fade; getting up from being knocked down, the rise, Task 5.7). `snap`:
 * its next pose is drawn at once. Task 5.9: `lie.inBed`, whether the way it lies is its bed's; `spot`, where it was drawn
 * last frame (its bed spot included); `bed`, the bed spot it was given last frame; `glide`, while it moves into a bed or out
 * of one, where from, for how long and over how long.
 */
export interface AgentMotion {
  drawn: { x: number; y: number; h: number; heading: number; pose: BodyPose } | null;
  climbingDown: boolean;
  landedAt: number | null;
  crouch: { at: number; start: number; seconds: number } | null;
  lie: { why: 'lie' | 'fish'; heading: number; from: number; t: number; inBed: boolean } | null;
  unturn: { from: number; t: number; seconds: number } | null;
  snap: boolean;
  spot: { x: number; y: number; h: number } | null;
  bed: { x: number; y: number } | null;
  glide: { from: { x: number; y: number; h: number }; t: number; seconds: number } | null;
}

/** A body with nothing drawn yet: its next pose is drawn at once, with no steps or turn before it. */
export const stillMotion = (): AgentMotion => ({
  drawn: null, climbingDown: false, landedAt: null, crouch: null, lie: null, unturn: null, snap: true, spot: null, bed: null, glide: null,
});

export interface MotionInput {
  /** The body's frames, oldest first, and where they put it now (`between`). */
  samples: readonly MotionSample[];
  at: Between;
  /** The picture's island time, the real seconds since the last frame, and whether motion is reduced. */
  T: number; dt: number; reducedMotion: boolean;
  /** The pose the view draws before motion (the act or the anim; sit or duck in a boat, soak in a pool), and whether it is in a boat. */
  pose: BodyPose;
  inBoat: boolean;
  /** Which way a body lying down at (x, y, h), facing `facing`, lies clear of walls (`lieHeading` on the island's grid). */
  lieHeading: (x: number, y: number, h: number, facing: number) => number;
  /**
   * While it fishes (Ruling LW): the bearing of the water it fishes in (the view finds it as the sim does), which it turns to
   * face; null or left out: none found, it keeps its frames' facing.
   */
  waterHeading?: number | null;
  /**
   * Task 5.9: where it lies in its bed, when its frames put it lying there (the view's `bedPose`, moved to its side): its
   * feet, the mattress's top and the bearing from the pillow to the feet. Null or left out: not in a bed.
   */
  bed?: { x: number; y: number; h: number; heading: number } | null;
}

export interface MotionResult {
  /**
   * The pose to draw, where its feet are (map metres; the height with the hop over a step, `hop`; Task 5.9: in its bed, its
   * bed spot), and which way it faces (a bearing).
   */
  pose: BodyPose; x: number; y: number; h: number; hop: number; heading: number;
  /** What the model is given: the distance stepped, the turn and a dip on bent knees. */
  motion: Motion;
  /** The moments this frame (landing, a splash, a fall, getting up, coming back). */
  moments: Transition[];
  /** True once after a jump in time: draw the pose at once (`AgentModel.settle`). */
  settle: boolean;
}

const LIES = (p: BodyPose): boolean => p === 'sleep' || p === 'dead' || p === 'knocked';
/** The gaits that hop a step: walking, running and (Task 5.6) carrying a heavy load. */
const walking = (a: AnimState): boolean => a === 'walk' || a === 'run' || a === 'carry';
/** A climb's height change (metres) under which it counts as level, keeping whether it went up or down. */
const LEVEL = 0.001;
/** A difference of two bearings, the short way (degrees, −180..180). */
const turnOf = (to: number, from: number): number => ((((to - from) % 360) + 540) % 360) - 180;

/**
 * One frame of one body's motion (Task 5.4), drawing only:
 * - a walk, a run or a heavy carry hops a step of 0.2 to 0.55 m;
 * - a jump follows the sim's arc from its take-off while its frames say it jumps (and neither has it lying); it crouches
 *   before it goes, from when the jump is first seen, fitting the time left (none with under half of it), and squashes as it lands;
 * - a climb whose frames go down at all is drawn climbing down (level, it stays as it was);
 * - lying outside a boat, it turns to the way clear of walls over the poses' fade, and turns back to its facing the same way
 *   when it gets up; Task 5.9: lying in a bed, it lies at its bed spot, turned to the bed, and moves there from where it was
 *   drawn over the same fade (out of it again as it gets up, over the rise after being knocked down);
 * - its steps follow the distance it is drawn moving (at most a sixth of a cycle a frame), and its turn leans it.
 * With reduced motion: no hop, crouch, squash or arc (a jump is drawn from its frames), and turns happen at once.
 */
export function stepMotion(m: AgentMotion, i: MotionInput): MotionResult {
  const { at, T, dt, reducedMotion: rm } = i;
  const { s0, s1, u, x, y, h, facing } = at;
  let pose = i.pose, drawnH = h, hop = 0, dip = 0;

  if (!rm && !i.inBoat) {
    if (s1 !== s0 && walking(s0.anim) && walking(s1.anim)) drawnH += (hop = stepHop(s1.h - s0.h, u));
    const jump = jumpNear(i.samples, T);
    if (jump) {
      // The arc is laid over the frames only while they say it jumps (one of the two is a `jump` sample) and neither has it
      // lying: a sparse replay's late arc never floats a body its frames have on the ground, nor one that fell.
      const arc = (s0.anim === 'jump' || s1.anim === 'jump') && !LIES(s0.act ?? s0.anim) && !LIES(s1.act ?? s1.anim);
      const air = T - jump.at;
      if (air < 0) {                                                // about to go: crouching, on the ground
        dip = crouchDip(m, jump.at, T);
        if (arc) { drawnH = jump.base; if (pose === 'jump') pose = 'idle'; }
      } else if (arc && air <= FLIGHT) {                            // in the air, on the sim's arc
        drawnH = jump.base + jumpLift(air);
        pose = 'jump';
      } else if (arc && s0.anim === 'jump') {                       // landed, a little before the frames say so
        const after = s1 !== s0 && s1.anim !== 'jump' ? s1 : null;
        drawnH = after ? after.h : jump.base;
        pose = after ? (after.act ?? after.anim) : 'idle';
      }
    }
  }

  if (pose === 'climb') {
    if (s1.h < s0.h - LEVEL) m.climbingDown = true;
    else if (s1.h > s0.h + LEVEL) m.climbingDown = false;
    if (m.climbingDown) pose = 'climb_down';
  } else m.climbingDown = false;

  const moments = transitionsOf(m.drawn?.pose ?? null, pose);
  if (moments.includes('land')) m.landedAt = T;
  if (m.landedAt !== null) {
    const since = T - m.landedAt;
    if (since >= 0 && since < SQUASH.seconds) dip += rm ? 0 : dipAt(SQUASH, since);
    else m.landedAt = null;
  }

  const heading = headingOf(m, i, pose, facing);
  const spot = bedSpot(m, i, pose, rm, { x, y, h: drawnH });
  if (spot !== null) { drawnH = spot.h; if (m.bed) hop = 0; }

  let metres = 0, turnRate = 0;
  if (m.drawn) {
    metres = Math.hypot(x - m.drawn.x, y - m.drawn.y, h - m.drawn.h);
    const cycle = gaitCycle(pose);
    if (cycle !== null) metres = Math.min(metres, cycle * MAX_CYCLE_PER_FRAME);
    if (dt > 0) turnRate = (-turnOf(heading, m.drawn.heading) * Math.PI) / 180 / dt;   // positive to its left
  }
  m.drawn = { x, y, h, heading, pose };
  const settle = m.snap;
  m.snap = false;
  return { pose, x: spot?.x ?? x, y: spot?.y ?? y, h: drawnH, hop, heading, motion: { metres, turnRate, dip }, moments, settle };
}

/**
 * Where the body is drawn (Task 5.9): at its bed spot while it lies in a bed, else where its frames put it (`at`); a change
 * between the two (lying down in a bed, getting up out of it, a partner joining it) moves it there from where it was drawn
 * last frame, on the strong ease-out, over the poses' fade (out of a bed after being knocked down, over the rise). At once
 * under reduced motion and for a body first drawn. Null when it is drawn where its frames put it, with no move under way.
 */
function bedSpot(m: AgentMotion, i: MotionInput, pose: BodyPose, rm: boolean, at: { x: number; y: number; h: number }): { x: number; y: number; h: number } | null {
  const bed = i.bed && !i.inBoat && LIES(pose) ? i.bed : null;
  const moved = (bed === null) !== (m.bed === null) || (bed !== null && m.bed !== null && (bed.x !== m.bed.x || bed.y !== m.bed.y));
  if (moved && m.spot && !rm) m.glide = { from: { ...m.spot }, t: 0, seconds: !bed && m.drawn?.pose === 'knocked' ? RISE : BLEND_SECONDS };
  else if (m.glide) m.glide.t += i.dt;
  if (rm) m.glide = null;
  m.bed = bed ? { x: bed.x, y: bed.y } : null;
  const to = bed ? { x: bed.x, y: bed.y, h: bed.h } : at;
  let out = to;
  if (m.glide) {
    const g = m.glide;
    if (g.t >= g.seconds) m.glide = null;
    else {
      const k = g.t <= 0 ? 0 : easeOut(g.t / g.seconds);
      out = { x: g.from.x + (to.x - g.from.x) * k, y: g.from.y + (to.y - g.from.y) * k, h: g.from.h + (to.h - g.from.h) * k };
    }
  }
  m.spot = { ...out };
  return bed || out !== to ? out : null;
}

/**
 * The crouch before a jump that takes off at `at`: it starts when the jump is first seen and fits the time left (at most
 * CROUCH.seconds), as a smooth dip down and back up by take-off; with under half of CROUCH.seconds left, there is none.
 */
function crouchDip(m: AgentMotion, at: number, T: number): number {
  if (!m.crouch || Math.abs(m.crouch.at - at) > 1e-6) {
    const left = at - T;
    m.crouch = { at, start: T, seconds: left >= CROUCH.seconds / 2 ? Math.min(CROUCH.seconds, left) : 0 };
  }
  const c = m.crouch;
  return c.seconds > 0 ? dipAt({ seconds: c.seconds, dip: CROUCH.dip }, T - c.start) : 0;
}

/**
 * Which way the body faces now. Lying (not in a boat), it turns once to the way clear of walls; fishing (Ruling LW), to the
 * water it fishes in; getting up or done fishing, it turns back to its frames' facing; each turn eases over BLEND_SECONDS on
 * the strong ease-out, from the heading drawn last frame, as the pose fades (getting up from being knocked down, over RISE,
 * as it gets up: Task 5.7 fix round 1). At once under reduced motion, and for a body first drawn so.
 */
function headingOf(m: AgentMotion, i: MotionInput, pose: BodyPose, facing: number): number {
  const before = m.drawn?.heading ?? null;
  const ease = (from: number, to: number, t: number, seconds = BLEND_SECONDS): number => {
    const k = t <= 0 ? 0 : t >= seconds ? 1 : easeOut(t / seconds);   // exact at both ends (the curve's solver is not)
    return ((lerpBearing(from, to, k) % 360) + 360) % 360;
  };
  const why = !i.inBoat && LIES(pose) ? 'lie' : pose === 'fish' && i.waterHeading != null ? 'fish' : null;
  if (why) {
    m.unturn = null;
    // Task 5.9: in a bed it lies the bed's way, not the way clear of walls; into a bed or out of one while lying, it turns again.
    const bed = why === 'lie' && i.bed ? i.bed : null;
    if (!m.lie || m.lie.why !== why || m.lie.inBed !== (bed !== null) || (bed !== null && bed.heading !== m.lie.heading)) {
      const heading = bed ? bed.heading : why === 'lie' ? i.lieHeading(i.at.x, i.at.y, i.at.h, facing) : i.waterHeading!;
      m.lie = { why, heading, from: before ?? heading, t: 0, inBed: bed !== null };   // first drawn so: there already
    } else m.lie.t += i.dt;
    return i.reducedMotion || before === null ? m.lie.heading : ease(m.lie.from, m.lie.heading, m.lie.t);
  }
  if (m.lie && !i.reducedMotion && before !== null) m.unturn = { from: before, t: 0, seconds: m.drawn?.pose === 'knocked' ? RISE : BLEND_SECONDS };
  else if (m.unturn) m.unturn.t += i.dt;
  m.lie = null;
  if (!m.unturn) return facing;
  const heading = ease(m.unturn.from, facing, m.unturn.t, m.unturn.seconds);
  if (m.unturn.t >= m.unturn.seconds) m.unturn = null;
  return heading;
}

/**
 * A zombie is drawn standing on the ground under it (Task 5.4): the first solid top at or below `reach` over its frame's
 * height (`groundBelow`, from a height), which it follows at `rate` (a share of the gap a second), so a step is a quick
 * ease, not a pop. The sim's zombie heights stay as they are.
 */
export const ZOMBIE_GROUND = { reach: 1.0, rate: 15 };

/** The height a zombie is drawn at now: on the ground under its frame's height, eased from `prev` (null: there at once). */
export function zombieHeight(prev: number | null, frameH: number, groundBelow: (fromH: number) => number | null, dt: number): number {
  const ground = groundBelow(frameH + ZOMBIE_GROUND.reach) ?? frameH;
  return prev === null ? ground : prev + (ground - prev) * Math.min(1, ZOMBIE_GROUND.rate * dt);
}
