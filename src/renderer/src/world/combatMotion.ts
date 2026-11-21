import type { WorldFx } from '../../../shared/fx';
import { BOLT_TRAVEL } from './boltLayer';
import { easeInOut as inOut, easeOut as out } from './easing';
import { STILL, type JointPose } from './poseBlend';

// Task 5.7: fights and falls, drawn. The swing an attacker makes, the flinch, flash and push of the one it hits, a body
// toppling and getting up, one back from death popping in, a zombie's lunge and its crumble to sand, and when each hit
// lands. Pure: the models draw the poses (agentModel.ts) and the view plays them from the strike effects (WorldView.ts).

/** The app's curves, exact at both ends (their solver is not): 0 at or before the start, 1 at or after the end. */
const exact = (curve: (u: number) => number) => (u: number): number => (u <= 0 ? 0 : u >= 1 ? 1 : curve(u));
const easeOut = exact(out), easeInOut = exact(inOut);

// ---------- the swing ----------

/** How a body swings, from what is in its right hand (P4: there is no sword). */
export type StrikeStyle = 'punch' | 'overhead' | 'slash';

const OVERHEAD = new Set(['axe', 'pickaxe', 'wooden_pickaxe']);
const SLASH = new Set(['stick', 'torch', 'fishing_rod']);

/** An axe or a pickaxe chops overhead; a stick, a torch or a rod slashes across; anything else, or nothing, punches. */
export function strikeStyle(rightHand: string | null): StrikeStyle {
  if (rightHand !== null && OVERHEAD.has(rightHand)) return 'overhead';
  if (rightHand !== null && SLASH.has(rightHand)) return 'slash';
  return 'punch';
}

/** A swing's three parts (seconds): the hit lands at the end of the strike, 0.25 s in; the swing is over at 0.55 s. */
export const STRIKE = { windup: 0.15, strike: 0.1, recover: 0.3 };
const HIT = STRIKE.windup + STRIKE.strike;
const SWING_END = HIT + STRIKE.recover;

type Keys = { windup: Partial<JointPose>; hit: Partial<JointPose> };
/**
 * Each style's wind-up and hit, from the body at rest (every joint 0). Radians: a negative arm swings forward and up from the
 * shoulder; an arm's z spreads it out (the left's negative, the right's positive), the other way draws it in; a positive yaw
 * turns the body towards its right arm, drawing that shoulder back.
 * - punch: the right fist cocked back by the hip, the shoulder drawn back, the left up in front; then driven straight out
 *   from the shoulder with the shoulder behind it and a small lunge forward.
 * - overhead: both hands together on the handle, raised over and a little behind the head, leaning back; then brought down
 *   in front, bending into the blow.
 * - slash: the right arm out level to its side, the body turned with it; then swept across in front, the body turning through.
 */
const SWINGS: Record<StrikeStyle, Keys> = {
  punch: {
    windup: { armR: 0.6, armRz: 0.15, armL: -1.1, armLz: 0.2, yaw: 0.3, bodyZ: -0.03 },
    hit: { armR: -Math.PI / 2, armRz: -0.1, armL: -0.6, armLz: 0.15, yaw: -0.25, bodyZ: 0.12, pitch: 0.08 },
  },
  overhead: {
    windup: { armR: -2.8, armL: -2.8, armRz: -0.3, armLz: 0.3, pitch: -0.12, bodyZ: -0.03 },
    hit: { armR: -1.0, armL: -1.0, armRz: -0.3, armLz: 0.3, pitch: 0.2, bodyZ: 0.06 },
  },
  slash: {
    windup: { armR: -1.5, armRz: 1.1, armL: -0.3, armLz: -0.15, yaw: 0.35 },
    hit: { armR: -1.5, armRz: -0.6, armL: -0.3, armLz: -0.15, yaw: -0.35, pitch: 0.06 },
  },
};

/** One field of a pose that leaves it out: at rest. */
const at = (p: Partial<JointPose>, f: keyof JointPose): number => p[f] ?? STILL[f];

/** The pose from `a` to `b` at `k` (0..1), for the fields either names. */
function lerpKeys(a: Partial<JointPose>, b: Partial<JointPose>, k: number): Partial<JointPose> {
  const out: Partial<JointPose> = {};
  for (const f of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof JointPose>) out[f] = at(a, f) + (at(b, f) - at(a, f)) * k;
  return out;
}

/**
 * The swing `t` seconds in, as the joints it moves (the rest of the body is the body's own), or null once it is over: wound
 * up on the strong ease-out, the blow driven in at an even speed that stops dead on the hit at 0.25 s, then back to rest on
 * the strong ease-in-out. It starts and ends at rest, and the model lays it over the body with `strikeWeight`.
 */
export function strikePose(style: StrikeStyle, t: number): Partial<JointPose> | null {
  if (t < 0 || t >= SWING_END) return null;
  const { windup, hit } = SWINGS[style];
  if (t < STRIKE.windup) return lerpKeys({}, windup, easeOut(t / STRIKE.windup));
  if (t < HIT) return lerpKeys(windup, hit, (t - STRIKE.windup) / STRIKE.strike);
  return lerpKeys(hit, {}, easeInOut((t - HIT) / STRIKE.recover));
}

/** How much of a swing is laid over the body `t` seconds in (0..1): in over 0.1 s on the strong ease-out, all of it to the hit, out by the end. */
export function strikeWeight(t: number): number {
  if (t <= 0 || t >= SWING_END) return 0;
  if (t < 0.1) return easeOut(t / 0.1);
  if (t <= HIT) return 1;
  return 1 - easeInOut((t - HIT) / STRIKE.recover);
}

/**
 * How far an attacker has turned from its frames' facing to its target `t` seconds into its swing (0..1): over the wind-up
 * on the strong ease-out, held through the hit, and back as it recovers.
 */
export function aimWeight(t: number): number {
  if (t <= 0 || t >= SWING_END) return 0;
  if (t < STRIKE.windup) return easeOut(t / STRIKE.windup);
  if (t <= HIT) return 1;
  return 1 - easeInOut((t - HIT) / STRIKE.recover);
}

// ---------- the one hit ----------

/**
 * A hit's flinch, flash and push (seconds; the push in metres): it flinches back over `flinch` and comes back over `back`;
 * the red flash runs from full to nothing over `flash`; it is shoved `push` m away from the blow and eases back over
 * PUSH_SECONDS.
 */
export const HURT = { flinch: 0.25, back: 0.3, flash: 0.15, push: 0.15 };
export const PUSH_SECONDS = 0.4;
/** How quickly the shove goes out (seconds), before it eases back. */
const SHOVE = 0.06;
/** The flinch at its deepest: leaning back, its head snapped back and turned away, its arms coming up. */
const FLINCH: Partial<JointPose> = { pitch: -0.3, headPitch: -0.2, headYaw: 0.3, armL: -0.4, armR: -0.4 };

/**
 * A hit body `t` seconds after the hit: the flinch as joints to add to its pose, the red flash (1 to 0) and the push (metres),
 * or null once all of it is over (0.55 s). The flinch goes in on the strong ease-out (most of it within a few frames) and
 * comes back on the strong ease-in-out; the flash holds near full for a frame or two, then fades on the strong ease-in-out.
 */
export function hurtPose(t: number): { pose: Partial<JointPose>; flash: number; push: number } | null {
  const end = HURT.flinch + HURT.back;
  if (t < 0 || t >= end) return null;
  const k = t < HURT.flinch ? easeOut(t / HURT.flinch) : 1 - easeInOut((t - HURT.flinch) / HURT.back);
  const pose: Partial<JointPose> = {};
  for (const [f, v] of Object.entries(FLINCH) as [keyof JointPose, number][]) pose[f] = v * k;
  const flash = t < HURT.flash ? 1 - easeInOut(t / HURT.flash) : 0;
  const push = t < SHOVE ? HURT.push * easeOut(t / SHOVE)
    : t < PUSH_SECONDS ? HURT.push * (1 - easeInOut((t - SHOVE) / (PUSH_SECONDS - SHOVE))) : 0;
  return { pose, flash, push };
}

// ---------- falls, getting up, coming back ----------

/** A topple onto its back (seconds): `seconds` to lie flat, then a `settle` as it comes to rest. */
export const FALL = { seconds: 0.6, settle: 0.08 };
const SETTLE_RAD = 0.05;

/**
 * How far a falling body has tipped back from standing `t` seconds in (radians, 0 to -π/2): slowly at first and faster as it
 * goes, as under gravity (the angle grows with the square of the time), flat at FALL.seconds; then it comes up 0.05 rad and
 * lies down again over FALL.settle.
 */
export function fallAngle(t: number): number {
  if (t <= 0) return 0;
  if (t < FALL.seconds) return (-Math.PI / 2) * (t / FALL.seconds) ** 2;
  if (t < FALL.seconds + FALL.settle) return -Math.PI / 2 + SETTLE_RAD * Math.sin((Math.PI * (t - FALL.seconds)) / FALL.settle);
  return -Math.PI / 2;
}

/** How far up the arms are thrown (radians, forward) and the chin tucked as a body goes over, at the middle of its fall. */
const FLAIL = { arms: -1.0, head: 0.35 };

/**
 * A falling body `t` seconds in: from the pose it stood in (`from`) to the one it lies in (`to`), every joint as far as the
 * fall has tipped it (its pitch exactly `fallAngle`'s when it stood straight), its arms thrown forward and up and its chin
 * tucked on the way down. `to` once it has settled.
 */
export function fallPose(from: JointPose, to: JointPose, t: number): JointPose {
  if (t >= FALL.seconds + FALL.settle) return { ...to };
  const k = fallAngle(t) / (-Math.PI / 2);
  const out = {} as JointPose;
  for (const f of Object.keys(STILL) as (keyof JointPose)[]) out[f] = from[f] + (to[f] - from[f]) * k;
  const flail = t > 0 && t < FALL.seconds ? Math.sin((Math.PI * t) / FALL.seconds) : 0;
  out.armL += FLAIL.arms * flail;
  out.armR += FLAIL.arms * flail;
  out.headPitch += FLAIL.head * flail;
  return out;
}

/** Getting up from being knocked down takes this long (seconds): a fade of its own length. */
export const RISE = 0.5;

/** A body back from death grows from 0.6 of its size to all of it over this long (seconds), and dust rises round it. */
export const POP_IN = 0.25;
const POP_FROM = 0.6;

/** The size of a body back from death `t` seconds after it shows (0.6 to 1, on the strong ease-out), or null once it is whole. */
export function popIn(t: number): number | null {
  if (t >= POP_IN) return null;
  return POP_FROM + (1 - POP_FROM) * easeOut(Math.max(0, t) / POP_IN);
}

// ---------- zombies ----------

/** A zombie's crumble to sand (seconds, and how far it sinks in metres). */
export const CRUMBLE = { seconds: 0.8, sink: 0.35 };
/** How small it gets as it goes: a quarter of its size, which the sand and the ground hide. */
const CRUMBLE_TO = 0.25;

/** A crumbling zombie `t` seconds in: how far it has sunk and how big it is, on the strong ease-in-out; null once it is gone. */
export function crumble(t: number): { sink: number; scale: number } | null {
  if (t >= CRUMBLE.seconds) return null;
  const e = easeInOut(Math.max(0, t) / CRUMBLE.seconds);
  return { sink: CRUMBLE.sink * e, scale: 1 - (1 - CRUMBLE_TO) * e };
}

/** A zombie's lunge (seconds): its arms thrust out to their furthest at LUNGE_HIT, where its hit lands, then back. */
export const LUNGE = 0.35;
export const LUNGE_HIT = 0.15;
/** At its furthest: the arms swung this far forward (radians) and the body bent this much further over. */
const THRUST = { arms: -1.2, lean: 0.25 };

/**
 * A lunge `t` seconds in: how far its arms are thrust (radians, to add) and how far it leans in; null once it is over.
 * `share` (0..1): how much of the whole thrust it makes, so its hands stop at the front of one it lunges at close by (the
 * model finds it, `ZombieModel.lunge`).
 */
export function lungePose(t: number, share = 1): { arms: number; lean: number } | null {
  if (t < 0 || t >= LUNGE) return null;
  const k = share * (t < LUNGE_HIT ? easeOut(t / LUNGE_HIT) : 1 - easeInOut((t - LUNGE_HIT) / (LUNGE - LUNGE_HIT)));
  return { arms: THRUST.arms * k, lean: THRUST.lean * k };
}

/**
 * The zombie that struck a hit an old run logged without naming it (`by: 'zombie'`): the nearest drawn within `within`
 * metres of the one hit at (x, z) (three.js metres), or null for none.
 */
export function nearestZombie(zombies: readonly { id: string; x: number; z: number }[], x: number, z: number, within = 2): string | null {
  let best: string | null = null, bestD = within;
  for (const zb of zombies) {
    const d = Math.hypot(zb.x - x, zb.z - z);
    if (d <= bestD) { best = zb.id; bestD = d; }
  }
  return best;
}

/**
 * The zombies drawn (`drawn`) that the newest frame no longer has (`inFrame`): each crumbles, or, at a jump in time (a seek,
 * a restart, a load), is dropped at once.
 */
export function leavingZombies(drawn: ReadonlySet<string>, inFrame: ReadonlySet<string>, jump: boolean): { crumble: string[]; drop: string[] } {
  const gone = [...drawn].filter((id) => !inFrame.has(id));
  return jump ? { crumble: [], drop: gone } : { crumble: gone, drop: [] };
}

/**
 * Real milliseconds after which a zombie that left and has not begun to crumble, or a hit that has not landed, is let go
 * unplayed (fix round 1): a hidden window runs no frames, so neither would play until it showed again, all at once and late,
 * while the frames went on bringing new ones. Seen, both play well within it (under a second at the sim's own speed).
 */
export const OVERDUE_MS = 2000;

/** The zombies that left (at real time `leftMs`) more than OVERDUE_MS ago and have not begun to crumble: they go at once. */
export function overdueZombies(zombies: Iterable<{ id: string; leftMs: number | null; crumbling: boolean }>, nowMs: number): string[] {
  const out: string[] = [];
  for (const z of zombies) if (z.leftMs !== null && !z.crumbling && nowMs - z.leftMs > OVERDUE_MS) out.push(z.id);
  return out;
}

/** How many zombies the frames still have (the zombie count): not those gone from them, crumbling or about to. */
export function presentCount(zombies: Iterable<{ goneAt: number | null }>): number {
  let n = 0;
  for (const z of zombies) if (z.goneAt === null) n++;
  return n;
}

/**
 * Whether a zombie that has gone from the frames (at island time `goneAt`) starts to crumble now: once the picture
 * (`renderT`) reaches that moment and no strike on it is `waiting` to play or to land, so the blow that killed it, or the
 * fireball, reaches it first.
 */
export function startsCrumbling(z: { goneAt: number | null; crumbling: boolean }, renderT: number, waiting: boolean): boolean {
  return z.goneAt !== null && !z.crumbling && renderT >= z.goneAt && !waiting;
}

/** Whether a strike on `id` waits to play (in the effects `queue`) or to land (in `hits`). */
export function strikeWaiting(id: string, hits: readonly Hit[], queue: readonly WorldFx[]): boolean {
  return hits.some((h) => h.target === id) || queue.some((f) => f.kind === 'strike' && f.target === id);
}

// ---------- when a hit lands ----------

/**
 * A hit on its way: whom it lands on, who struck it (an agent's or a zombie's id; null for nobody drawn), the real seconds
 * until it lands, and the real time it was struck (ms, for OVERDUE_MS).
 */
export interface Hit { target: string; by: string | null; ranged: boolean; in: number; bornMs: number }
/** At most this many hits wait (the newest): at a high sim speed they never pile up. */
export const HITS_MAX = 64;

/**
 * Real seconds from a strike's effect playing to its hit landing: at the end of an agent's swing (0.25 s), at the furthest of
 * a zombie's lunge, when the fireball arrives for a shot (at once under reduced motion, where only its flash shows), and at
 * the sim's own moment (0.25 s, the fx lead) when nobody is drawn striking.
 */
export function hitDelay(attacker: 'agent' | 'zombie' | null, ranged: boolean, reducedMotion: boolean): number {
  if (ranged) return reducedMotion ? 0 : BOLT_TRAVEL;
  return attacker === 'zombie' ? LUNGE_HIT : HIT;
}

/** `hits` with `hit` added, keeping the newest HITS_MAX. */
export function addHit(hits: readonly Hit[], hit: Hit): Hit[] {
  return [...hits, hit].slice(-HITS_MAX);
}

/** The hits struck within OVERDUE_MS of `nowMs`; older ones are let go unlanded. */
export function freshHits(hits: readonly Hit[], nowMs: number): Hit[] {
  return hits.every((h) => nowMs - h.bornMs <= OVERDUE_MS) ? [...hits] : hits.filter((h) => nowMs - h.bornMs <= OVERDUE_MS);
}

/** The hits that land after `dt` more real seconds, and the ones still on their way (their waits counted down). */
export function stepHits(hits: readonly Hit[], dt: number): { land: Hit[]; wait: Hit[] } {
  const land: Hit[] = [], wait: Hit[] = [];
  for (const h of hits) {
    const left = h.in - dt;
    (left <= 1e-6 ? land : wait).push({ ...h, in: left });
  }
  return { land, wait };
}
