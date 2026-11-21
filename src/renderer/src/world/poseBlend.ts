import { easeOut } from './easing';

/**
 * A body's pose as joint values (Task 5.4), in the body's own frame: the legs' and arms' swing from the hip or the shoulder
 * (rotation about x; an arm's spread is its rotation about z), where the body sits over its feet (metres up and forward),
 * its tilt (pitch forward, roll to its left, yaw), and the head's nod and turn. Radians and metres.
 */
export interface JointPose {
  legL: number; legR: number; armL: number; armR: number; armLz: number; armRz: number;
  bodyY: number; bodyZ: number; pitch: number; roll: number; yaw: number; headPitch: number; headYaw: number;
}

/** Standing straight, arms at its sides: every joint at zero. */
export const STILL: Readonly<JointPose> = Object.freeze({
  legL: 0, legR: 0, armL: 0, armR: 0, armLz: 0, armRz: 0, bodyY: 0, bodyZ: 0, pitch: 0, roll: 0, yaw: 0, headPitch: 0, headYaw: 0,
});

/**
 * A medium body's legs, hip to sole (metres). A pose that bends at the waist or kneels moves the body by it, so the feet
 * stay on the ground (Task 5.6); the model scales it with the body's height.
 */
export const LEG_LENGTH = 0.75;
/**
 * Crouching (hiding, Task 7.2; cooking, Task 5.6): the body sinks `drop` m and the legs swing `legs` radians forward from the
 * hips, so the feet (their shoes' toes tipped a few centimetres down) stay on the ground and the head comes down to about 1.55 m.
 */
export const CROUCHED = { drop: 0.27, legs: 0.96 } as const;

/** How long a change of pose takes to fade in (sitting down, getting up, a gesture starting or ending). */
export const BLEND_SECONDS = 0.2;

const FIELDS = Object.keys(STILL) as (keyof JointPose)[];

/** The pose `t` seconds into a fade of `seconds` from `from` to `to`, on the strong ease-out: field by field, never past `to`. */
export function crossFade(from: JointPose, to: JointPose, t: number, seconds = BLEND_SECONDS): JointPose {
  if (t >= seconds) return { ...to };
  const k = t <= 0 ? 0 : easeOut(t / seconds);                       // exact at both ends (the curve's solver is not)
  const out = {} as JointPose;
  for (const f of FIELDS) out[f] = from[f] + (to[f] - from[f]) * k;
  return out;
}

/**
 * The cross-fade between pose kinds. `change` is called when the kind of pose changes (the anim, the act, a gesture starting
 * or ending): it freezes the pose drawn now, and `apply` then fades from it to the live pose until the fade is over, after
 * which it returns the live pose itself. It is a fade, not a filter: within one kind of pose a walk or a run is drawn at its
 * full swing and phase. A change mid-fade freezes the pose drawn at that moment, so nothing jumps.
 */
export class PoseFader {
  private frozen: JointPose | null = null;
  private t = 0;
  private seconds = BLEND_SECONDS;

  change(drawnNow: JointPose, seconds = BLEND_SECONDS): void {
    this.frozen = { ...drawnNow };
    this.t = 0;
    this.seconds = seconds;
  }

  apply(live: JointPose, dt: number): JointPose {
    if (!this.frozen) return live;
    this.t += dt;
    if (this.t >= this.seconds) {
      this.frozen = null;
      return live;
    }
    return crossFade(this.frozen, live, this.t, this.seconds);
  }

  /** Ends a fade at once: the live pose is drawn from the next `apply`. */
  settle(): void { this.frozen = null; }
}
