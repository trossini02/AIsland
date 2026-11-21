import { B } from '../../../shared/blocks';
import type { WorkKind } from '../../../shared/events';
import type { Pos } from '../../../shared/geometry';
import { CELL, type VoxelGrid } from '../../../sim/voxels';
import { easeInOut, easeOut } from './easing';
import type { ParticleKind } from './particles';
import { CROUCHED, LEG_LENGTH, STILL, type JointPose } from './poseBlend';

// Task 5.6: a motion for each of the nine jobs, where its strokes land, which tool is in the hand, and where a fisher's
// bobber floats. Pure: the model draws the poses (agentModel.ts) and the view emits the particles (WorldView.ts).

/** Seconds per stroke of each job. */
export const WORK_BEAT: Record<WorkKind, number> = { chop: 1.0, mine: 1.1, dig: 0.9, gather: 1.4, pick: 1.2, fish: 3.0, cook: 1.4, craft: 0.6, build: 0.7 };

/**
 * When in its beat each job's stroke lands (a share of the beat): a chop at 70%, the others at their stroke's low point (the
 * pick at the bottom of its swing, the hands deepest in the dig, the reach to the ground, the pluck, a fisher's tug, the
 * bottom of the stir, a tap, the hammer's blow). The poses below put that low point exactly here.
 */
export const HIT_AT: Record<WorkKind, number> = { chop: 0.7, mine: 0.7, dig: 0.55, gather: 0.4, pick: 0.35, fish: 0, cook: 0.25, craft: 0.15, build: 0.42 };

/** What flies off where a stroke lands. */
export const WORK_PARTICLES: Partial<Record<WorkKind, ParticleKind>> = { chop: 'chips', mine: 'stone', dig: 'dirt', pick: 'petals', build: 'dust', craft: 'dust' };

/**
 * Where a stroke nominally lands, in metres from the feet: ahead along the facing, and up (the brief's). Ruling LY: the view
 * throws a stroke's particles from the striking hand or tool as drawn at the hit (`AgentModel.workBurst`), not from here.
 */
export const IMPACT_AT: Record<WorkKind, [ahead: number, up: number]> = {
  chop: [0.6, 0.9], mine: [0.55, 0.3], dig: [0.45, 0.05], gather: [0.4, 0.05], pick: [0.4, 0.15], fish: [2.5, 0], cook: [0.6, 0.3],
  craft: [0.4, 0.9], build: [0.5, 0.9],
};

/** The tool each job is done with, when the body holds one (the newest held goes in the right hand). */
export const WORK_TOOL: Partial<Record<WorkKind, readonly string[]>> = { chop: ['axe'], mine: ['pickaxe', 'wooden_pickaxe'], fish: ['fishing_rod'] };

/**
 * A fisher casts once as it starts: the rod back over the shoulder, then forward at `throwAt` s, the bobber flying out to
 * land on the water at `landsAt` (a splash), the rod settling into its hold by `seconds`. Then it holds the rod out, with a
 * small tug each beat.
 */
export const FISH_CAST = { throwAt: 0.55, landsAt: 0.8, seconds: 1.0 } as const;

/** Where the island draws the open sea (WorldView's sea plane, just under the sim's sea level of 0). */
export const SEA_SURFACE = -0.05;

// ---------- the motions ----------

/**
 * A pose as a job shapes it: the joints, plus `waist`, a bend forward at the hips (radians). A waist bend turns the upper
 * body about the hips and leaves the legs as they were, so the feet stay where they stand (a body's pitch alone would tip it
 * from the ankles like a plank).
 */
type Shape = JointPose & { waist: number };
type Key = { at: number; pose: Partial<Shape>; ease?: (k: number) => number };
/** A job's motion: its stance (what every key shares), its keys over one beat (the first at 0; the last runs on into the first), and the key held under reduced motion. */
interface Track { stance: Partial<Shape>; keys: Key[]; still: number }

const NONE: Shape = { ...STILL, waist: 0 };
/** How far the hips sink when the legs part by `a` radians from straight down (metres, a medium body): the feet stay on the ground. */
const spread = (a: number): number => -LEG_LENGTH * (1 - Math.cos(a));
/**
 * Down to the ground (a medium body; the legs are one piece from hip to sole). A squat: the hips sink 0.35 m, the legs
 * reach 1.1 rad forward to the feet. A kneel, sitting back on its heels: the hips come down to 0.17 m and both legs lie
 * folded back along the ground, the toes tucked under. Either way the body rests on the ground, and from a moderate bend a
 * straight arm reaches down near it.
 */
const SQUAT: Partial<Shape> = { bodyY: -0.35, legL: -1.1, legR: -1.1 };
const KNEEL: Partial<Shape> = { bodyY: -0.58, legL: Math.PI / 2, legR: Math.PI / 2 };

/**
 * The jobs. Each beat starts from its rest (where the last stroke settled), so a wind-up is one move. Blows run on the
 * strong ease-in-out (cubic-bezier(0.77, 0, 0.175, 1)) and land at HIT_AT, the striking hand (or its tool) at its lowest;
 * recoils settle on the strong ease-out. Poses stay readable as a person at work (Ruling LY): a bend of at most 0.75 rad, the
 * ground jobs down on their knees or in a squat. Radians: a negative arm swings forward and up from the shoulder; an
 * arm's z spreads it out (the left's negative, the right's positive), the other way draws it in.
 */
const TRACKS: Record<Exclude<WorkKind, 'fish' | 'cook'>, Track> = {
  // Feet apart, both hands on the axe: wound up over the right shoulder in one move (the left hand drawn across to it, the
  // axe cocked behind the head), swung across to waist height in front, square to the arms.
  chop: {
    stance: { legL: -0.2, legR: 0.2, bodyY: spread(0.2), armLz: 0.55, armRz: -0.4, headPitch: 0.15 },
    keys: [
      { at: 0, pose: { armR: -0.65, armL: -0.7, yaw: 0.22, waist: 0.15 } },
      { at: 0.54, pose: { armR: -2.7, armL: -2.3, armLz: 0.7, armRz: -0.05, yaw: -0.4, waist: -0.07, headPitch: 0 } },
      { at: 0.7, pose: { armR: -0.55, armL: -0.6, yaw: 0.25, waist: 0.18 } },
      { at: 0.8, pose: { armR: -0.65, armL: -0.7, yaw: 0.22, waist: 0.15 }, ease: easeOut },
    ],
    still: 0.54,
  },
  // Both hands together on the pick: raised overhead in one move, struck down to the ground in front, bending into it.
  mine: {
    stance: { legL: -0.25, legR: 0.2, bodyY: spread(0.25), armLz: 0.5, armRz: -0.5 },
    keys: [
      { at: 0, pose: { armR: -0.9, armL: -0.95, waist: 0.33, headPitch: 0.2 } },
      { at: 0.56, pose: { armR: -3.0, armL: -2.95, armLz: 0.4, armRz: -0.4, waist: -0.12, headPitch: -0.05 } },
      { at: 0.7, pose: { armR: -0.75, armL: -0.8, waist: 0.4, headPitch: 0.25 } },
      { at: 0.8, pose: { armR: -0.9, armL: -0.95, waist: 0.33, headPitch: 0.2 }, ease: easeOut },
    ],
    still: 0.56,
  },
  // Kneeling back on its heels, leaning in: both hands scoop down into the ground ahead and lift out to the chest.
  dig: {
    stance: { ...KNEEL, armLz: 0.15, armRz: -0.15, headPitch: 0.3 },
    keys: [
      { at: 0, pose: { armR: -1.5, armL: -1.5, waist: 0.25 }, ease: easeOut },
      { at: 0.55, pose: { armR: -0.8, armL: -0.8, waist: 0.5 } },
      { at: 0.65, pose: { armR: -0.8, armL: -0.8, waist: 0.5 }, ease: easeOut },
    ],
    still: 0.55,
  },
  // Kneeling back on its heels, the left hand down on the ground by it: the right hand reaches down to the ground ahead and
  // back to the chest.
  gather: {
    stance: { ...KNEEL, armL: -0.25, armLz: -0.15, headPitch: 0.25 },
    keys: [
      { at: 0, pose: { armR: -2.0, armRz: -0.45, waist: 0.2 } },
      { at: 0.4, pose: { armR: -0.85, armRz: 0.05, waist: 0.5 } },
      { at: 0.5, pose: { armR: -0.95, armRz: 0, waist: 0.5 }, ease: easeOut },
      { at: 0.9, pose: { armR: -2.0, armRz: -0.45, waist: 0.2 } },
    ],
    still: 0.4,
  },
  // Squatting, leaning over its knees, the left hand by them: the right hand reaches down outside its knee and plucks with a
  // small lift and a twist.
  pick: {
    stance: { ...SQUAT, waist: 0.75, armL: -0.9, armLz: 0.05, headPitch: 0.2 },
    keys: [
      { at: 0, pose: { armR: -1.3, armRz: 0.25 } },
      { at: 0.35, pose: { armR: -0.75, armRz: 0 } },
      { at: 0.5, pose: { armR: -1.3, armRz: 0.25 }, ease: easeOut },
    ],
    still: 0.35,
  },
  // Standing, both hands at chest height, short taps right and left in turn, its head bent to its work.
  craft: {
    stance: { waist: 0.12, armLz: 0.22, armRz: -0.22, headPitch: 0.5 },
    keys: [
      { at: 0, pose: { armR: -1.4, armL: -1.4 } },
      { at: 0.15, pose: { armR: -1.15, armL: -1.45 } },
      { at: 0.5, pose: { armR: -1.4, armL: -1.4 }, ease: easeOut },
      { at: 0.65, pose: { armR: -1.45, armL: -1.15 } },
    ],
    still: 0,
  },
  // Hammer blows: the right arm raised in one move and brought down on the strong ease-in-out, the left hand steadying the work.
  build: {
    stance: { legL: -0.15, legR: 0.15, bodyY: spread(0.15), waist: 0.1, armL: -1.2, armLz: 0.15, headPitch: 0.15 },
    keys: [
      { at: 0, pose: { armR: -1.25, armRz: -0.08 } },
      { at: 0.32, pose: { armR: -2.1, armRz: 0.05 } },
      { at: 0.42, pose: { armR: -1.1, armRz: -0.1 } },
      { at: 0.55, pose: { armR: -1.25, armRz: -0.08 }, ease: easeOut },
    ],
    still: 0.32,
  },
};

/** A fisher's stance, its cast (keys in seconds, from 0 to FISH_CAST.seconds), and its hold (one beat: a tug, then still). */
const FISH_STANCE: Partial<Shape> = { legL: -0.15, legR: 0.1, bodyY: spread(0.15), armL: -0.5, armLz: 0.1, headPitch: 0.12 };
const FISH_HOLD: Partial<Shape> = { armR: -1.3, armRz: 0, waist: 0.03, yaw: 0 };
const FISH_CAST_KEYS: Key[] = [
  { at: 0, pose: FISH_HOLD },
  { at: 0.4, pose: { armR: -2.7, armRz: 0.1, waist: -0.08, yaw: -0.15 } },
  { at: FISH_CAST.throwAt, pose: { armR: -1.0, armRz: 0, waist: 0.12, yaw: 0.1 } },
  { at: FISH_CAST.seconds, pose: FISH_HOLD, ease: easeOut },
];
const FISH_HOLD_KEYS: Key[] = [
  { at: 0, pose: FISH_HOLD },
  { at: 0.08, pose: { ...FISH_HOLD, armR: -1.55, waist: 0 } },
  { at: 0.25, pose: FISH_HOLD },
];

/**
 * A cook crouches by its pot (the hide crouch, CROUCHED), nearly upright, its face to the pot, the left hand on its rim,
 * and stirs small circles in it with the right at an even pace, the spoon's lowest at a quarter of the beat.
 */
const COOK_STANCE: Partial<Shape> = {
  bodyY: -CROUCHED.drop, legL: -CROUCHED.legs, legR: -CROUCHED.legs, waist: 0.2, armL: -0.85, armLz: 0.2, headPitch: 0.15,
};
const STIR = { arm: -0.85, side: -0.12, by: 0.15 };

const FIELDS = Object.keys(NONE) as (keyof Shape)[];

/** The pose `u` (0..1) through keys that run on into each other (`wrap`: the last key runs on into the first at 1). */
function along(stance: Partial<Shape>, keys: readonly Key[], u: number, wrap: boolean): Shape {
  let i = keys.length - 1;
  while (i > 0 && keys[i].at > u) i--;
  const a = keys[i], last = i === keys.length - 1;
  const b = last ? (wrap ? keys[0] : a) : keys[i + 1];
  const end = last ? (wrap ? 1 : a.at) : b.at;
  const k = end > a.at ? (b.ease ?? easeInOut)(Math.min(1, Math.max(0, (u - a.at) / (end - a.at)))) : 0;
  const from = { ...NONE, ...stance, ...a.pose }, to = { ...NONE, ...stance, ...b.pose };
  const out = {} as Shape;
  for (const f of FIELDS) out[f] = from[f] + (to[f] - from[f]) * k;
  return out;
}

/** The joints of a shape: its waist bend turns the upper body about the hips (a medium body's), the legs staying as they were. */
function joints(s: Shape): JointPose {
  const { waist, ...p } = s;
  return {
    ...p, pitch: p.pitch + waist, legL: p.legL - waist, legR: p.legR - waist,
    bodyY: p.bodyY + LEG_LENGTH * (1 - Math.cos(waist)), bodyZ: p.bodyZ - LEG_LENGTH * Math.sin(waist),
  };
}

/** Where `t` seconds fall in a beat of `beat` seconds, from `from` (0..1). */
const inBeat = (t: number, beat: number, from = 0): number => {
  const u = ((t - from) / beat) % 1;
  return u < 0 ? u + 1 : u;
};

/**
 * The pose `t` seconds into a job, for a medium body (the model scales its drop and lean with its height). Under reduced
 * motion it holds the job's key pose still: the axe and the pick raised, the hands in the ground, the reach, the pluck, the
 * rod held out, the spoon by the pot, the hands at work, the hammer up.
 */
export function workPose(kind: WorkKind, t: number, reducedMotion: boolean): JointPose {
  const beat = WORK_BEAT[kind];
  switch (kind) {
    case 'fish': {
      if (reducedMotion) return joints({ ...NONE, ...FISH_STANCE, ...FISH_HOLD });
      if (t < FISH_CAST.seconds) return joints(along(FISH_STANCE, FISH_CAST_KEYS, Math.max(0, t), false));
      return joints(along(FISH_STANCE, FISH_HOLD_KEYS, inBeat(t, beat, FISH_CAST.seconds), true));
    }
    case 'cook': {
      const a = reducedMotion ? 0 : 2 * Math.PI * inBeat(t, beat);   // an even circle a beat, its lowest at a quarter
      return joints({ ...NONE, ...COOK_STANCE, armR: STIR.arm + STIR.by * Math.sin(a), armRz: STIR.side + STIR.by * Math.cos(a) });
    }
    default: {
      const track = TRACKS[kind];
      return joints(along(track.stance, track.keys, reducedMotion ? track.still : inBeat(t, beat), true));
    }
  }
}

/** When the strokes of a job start: a fisher's tugs after its cast, every other job's at once. */
const strokesFrom = (kind: WorkKind): number => (kind === 'fish' ? FISH_CAST.seconds : 0);

/** How many strokes have landed by `t` seconds into a job. */
function landed(kind: WorkKind, t: number): number {
  return Math.max(0, Math.floor((t - strokesFrom(kind)) / WORK_BEAT[kind] - HIT_AT[kind]) + 1);
}

/** The strokes of a job whose hit lands in (t0, t1], seconds into the job: never negative, and the same in small steps as in one. */
export function impactsBetween(kind: WorkKind, t0: number, t1: number): number {
  return t1 > t0 ? landed(kind, t1) - landed(kind, t0) : 0;
}

// ---------- the hands ----------

/**
 * What a body draws in its hands, from what it holds (oldest first): at work, the job's tool (the newest one it holds) in the
 * right hand and the newest other thing in the left; with no such tool, as before, the newest in the right and the one before
 * in the left. A big rock fills both arms.
 */
export function handItems(work: WorkKind | null, kinds: readonly string[]): { right: string | null; left: string | null } {
  if (kinds.includes('big_rock')) return { right: 'big_rock', left: null };
  const tools = work ? WORK_TOOL[work] : undefined;
  let tool = -1;
  if (tools) for (let i = kinds.length - 1; i >= 0 && tool < 0; i--) if (tools.includes(kinds[i])) tool = i;
  const rest = tool < 0 ? kinds : kinds.filter((_, i) => i !== tool);
  const newest = rest.length ? rest[rest.length - 1] : null;
  if (tool >= 0) return { right: kinds[tool], left: newest };
  return { right: newest, left: rest.length > 1 ? rest[rest.length - 2] : null };
}

// ---------- the fishing spot ----------

/** How far ahead a fisher's bobber can land (metres), looked for every half block. */
const CAST_REACH = { near: 1, far: 4, step: CELL / 2 };

/** Water higher than this over the fisher's feet (metres) is not cast into: a line never runs up a bank. */
const CAST_UP = 0.5;

/** How near water must be to fish in it (metres): the sim's `WATER_REACH` (survival.ts), mirrored; a test checks they match. */
export const FISH_REACH = 2;

/**
 * The water a fisher at (x, y) fishes in, found as the sim finds it (`waterNear` for fishing, survival.ts; Ruling LW): of the
 * points every quarter metre within FISH_REACH of it, the nearest whose top block is water (not hot water) or that is open
 * sea (ground under sea level with no water on top), with its surface height. Points on a well (within its radius and a
 * quarter metre) don't count: its water is the well's, not for fishing. Null with none, where the sim would not have let it
 * fish.
 */
export function fishedWater(
  grid: Pick<VoxelGrid, 'dims' | 'get' | 'standH'>, x: number, y: number, wells: readonly { x: number; y: number; r: number }[] = [],
): Pos | null {
  let best: Pos | null = null, nearest = Infinity;
  for (let dx = -FISH_REACH; dx <= FISH_REACH + 1e-9; dx += 0.25) {
    for (let dy = -FISH_REACH; dy <= FISH_REACH + 1e-9; dy += 0.25) {
      const d = Math.hypot(dx, dy);
      if (d > FISH_REACH || d >= nearest) continue;
      const px = x + dx, py = y + dy;
      if (wells.some((w) => Math.hypot(px - w.x, py - w.y) <= w.r + 0.25)) continue;
      const h = fishable(grid, px, py);
      if (h !== null) { best = { x: px, y: py, h }; nearest = d; }
    }
  }
  return best;
}

/** The surface of fishable water at (x, y) (metres): a water block on top, or the open sea; null for land or hot water. */
function fishable(grid: Pick<VoxelGrid, 'dims' | 'get' | 'standH'>, x: number, y: number): number | null {
  const { x0, y0, h0, nh } = grid.dims;
  const i = Math.floor((x - x0) / CELL), j = Math.floor((y - y0) / CELL);
  let k = nh - 1;
  while (k >= 0 && grid.get(i, j, k) === B.Air) k--;
  const top = k < 0 ? B.Air : grid.get(i, j, k);
  if (top === B.Water) return h0 + (k + 1) * CELL;
  return top !== B.HotWater && grid.standH(x, y) < 0 ? SEA_SURFACE : null;
}

/**
 * Where a fisher at (x, y) on ground at h, facing `facing`, drops its bobber: the surface of the first water 1 to 4 m ahead
 * along its facing (and not over its own head), a pond's or a stream's (water blocks, not hot water) or the open sea's
 * (ground under sea level with no water block on it, or past the edge of the grid). Null with no water there.
 */
export function fishingSpot(grid: Pick<VoxelGrid, 'dims' | 'get'>, x: number, y: number, h: number, facing: number): Pos | null {
  const r = (facing * Math.PI) / 180, fx = Math.sin(r), fy = -Math.cos(r);
  for (let d = CAST_REACH.near; d <= CAST_REACH.far + 1e-9; d += CAST_REACH.step) {
    const px = x + fx * d, py = y + fy * d;
    const surface = waterSurface(grid, px, py);
    if (surface !== null && surface <= h + CAST_UP) return { x: px, y: py, h: surface };
  }
  return null;
}

/** The water's surface at (x, y) (metres), or null where its column is dry land or hot water. */
function waterSurface(grid: Pick<VoxelGrid, 'dims' | 'get'>, x: number, y: number): number | null {
  const { x0, y0, h0, nh } = grid.dims;
  const i = Math.floor((x - x0) / CELL), j = Math.floor((y - y0) / CELL);
  for (let k = nh - 1; k >= 0; k--) {
    const b = grid.get(i, j, k);
    if (b === B.Air) continue;
    const top = h0 + (k + 1) * CELL;
    if (b === B.Water) return top;
    return top < 0 && b !== B.HotWater ? SEA_SURFACE : null;
  }
  return SEA_SURFACE;
}
