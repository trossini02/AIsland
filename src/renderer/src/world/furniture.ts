import { isSolid } from '../../../shared/blocks';
import { slotOf, type AgentId } from '../../../shared/config';
import type { WorldObject } from '../../../shared/entities';
import type { XY } from '../../../shared/geometry';
import { CELL, type VoxelGrid } from '../../../sim/voxels';
import type { BodyPose } from './agentModel';
import { easeInOut, easeOut } from './easing';

// Task 5.9: doors swing, chest lids open, and agents lie in their own beds. Pure: the poses, the curves and the cells; the
// meshes are ObjectLayer's and the bodies the view's.

type Grid = Pick<VoxelGrid, 'dims' | 'get'>;

/**
 * Where a sleeper lies in a bed: its feet at the foot of the mattress (`x`, `y`, in the middle across it), `h` the
 * mattress's top, `heading` the bearing from the pillow end to the foot end (a lying body's head lies behind its facing),
 * and `across` a unit vector across the bed (to the right of the heading).
 */
export interface BedPose { x: number; y: number; h: number; heading: number; across: { x: number; y: number } }

/** A bed's pose and its size: its length and width (metres), and how far the mattress runs flat from its foot to the pillow. */
export interface BedFrame { pose: BedPose; length: number; width: number; flat: number }

/** How far in from the foot of the mattress a sleeper's feet are (metres), so its soles stay on the bed, under the blanket. */
const FEET_IN = 0.05;
/** The pillow stands one block over the mattress (worldgen's beds): a head lying on it rests that high. */
export const PILLOW_M = CELL;
/** A sleeper within this of a bed's spot (metres) is in it: the bed's spot is the middle of its mattress (the sim's `bedTop`). */
const IN_BED_M = 0.5;
/** How far either side of the middle two sleepers in one bed lie (metres, along `across`). */
export const BED_SIDE_M = 0.25;
/**
 * The poses a body is drawn in its bed in, when its frames keep it at the bed's spot: asleep, knocked down and dead. The
 * view follows the frames: a zombie's hit without health leaves a sleeper's frames there (`idle` with the act `knocked`),
 * so it lies knocked in its bed, under its blanket; an agent's hit wakes it first, so its frames move it to where it gets
 * up, beside the bed, and it lies knocked there.
 */
export const LIES_IN_BED: ReadonlySet<BodyPose> = new Set<BodyPose>(['sleep', 'knocked', 'dead']);

interface Cell { i: number; j: number; k: number }

/** An object's cells (`state.cells`) that are still solid, as grid coordinates. */
function solidCells(grid: Grid, o: WorldObject): Cell[] {
  const cells = Array.isArray(o.state.cells) ? o.state.cells : [];
  const { nx, ny } = grid.dims;
  const out: Cell[] = [];
  for (const c of cells) {
    if (typeof c !== 'number' || !Number.isInteger(c) || c < 0) continue;
    const k = Math.floor(c / (nx * ny)), rest = c - k * nx * ny, j = Math.floor(rest / nx), i = rest - j * nx;
    if (isSolid(grid.get(i, j, k))) out.push({ i, j, k });
  }
  return out;
}

/** The box round some cells: its lowest and highest index on each axis. */
function boundsOf(cells: readonly Cell[]) {
  let i0 = Infinity, i1 = -Infinity, j0 = Infinity, j1 = -Infinity, k0 = Infinity, k1 = -Infinity;
  for (const c of cells) {
    i0 = Math.min(i0, c.i); i1 = Math.max(i1, c.i); j0 = Math.min(j0, c.j); j1 = Math.max(j1, c.j); k0 = Math.min(k0, c.k); k1 = Math.max(k1, c.k);
  }
  return { i0, i1, j0, j1, k0, k1 };
}

/** The bearing (degrees, 0 north = −y, 90 east) of a map direction. */
const bearingOf = (d: XY): number => ((((Math.atan2(d.x, -d.y) * 180) / Math.PI) % 360) + 360) % 360;

/**
 * A bed's frame from its cells (`state.cells`), as worldgen lays them. The long axis is the longer side of the cells'
 * footprint (never assumed north-south: version-2 beds turn with their door). The pillow end is the end whose cells reach
 * highest (the headboard and the pillow, a block over the mattress); on a tie, the half that reaches highest, then the
 * low end. The mattress's top is the top of the highest cell at the foot end. Null without solid cells.
 */
export function bedFrame(grid: Grid, bed: WorldObject): BedFrame | null {
  const cells = solidCells(grid, bed);
  if (!cells.length) return null;
  const b = boundsOf(cells);
  const alongX = b.i1 - b.i0 > b.j1 - b.j0;
  const along = (c: Cell): number => (alongX ? c.i : c.j);
  const [a0, a1] = alongX ? [b.i0, b.i1] : [b.j0, b.j1];
  const topOf = (pick: (a: number) => boolean): number => Math.max(-1, ...cells.filter((c) => pick(along(c))).map((c) => c.k));
  const mid = (a0 + a1) / 2;
  const [lowEnd, highEnd] = [topOf((a) => a === a0), topOf((a) => a === a1)];
  const [lowHalf, highHalf] = [topOf((a) => a < mid), topOf((a) => a > mid)];
  const pillowLow = lowEnd !== highEnd ? lowEnd > highEnd : lowHalf >= highHalf;
  const footRow = pillowLow ? a1 : a0;
  const mattress = topOf((a) => a === footRow);
  // From the foot towards the pillow, the rows no higher than the mattress.
  let rows = 0;
  for (let a = footRow; a >= a0 && a <= a1 && topOf((r) => r === a) <= mattress; a += pillowLow ? -1 : 1) rows++;
  const { x0, y0, h0 } = grid.dims;
  const unit: XY = alongX ? { x: 1, y: 0 } : { x: 0, y: 1 };
  const dir: XY = pillowLow ? unit : { x: -unit.x, y: -unit.y };              // from the pillow to the foot
  const origin = alongX ? x0 : y0;
  const footEdge = origin + (pillowLow ? a1 + 1 : a0) * CELL - (pillowLow ? FEET_IN : -FEET_IN);
  const middle = alongX ? y0 + ((b.j0 + b.j1 + 1) / 2) * CELL : x0 + ((b.i0 + b.i1 + 1) / 2) * CELL;
  return {
    pose: {
      x: alongX ? footEdge : middle, y: alongX ? middle : footEdge, h: h0 + (mattress + 1) * CELL,
      heading: bearingOf(dir), across: { x: -dir.y, y: dir.x },
    },
    length: (a1 - a0 + 1) * CELL,
    width: ((alongX ? b.j1 - b.j0 : b.i1 - b.i0) + 1) * CELL,
    flat: rows * CELL,
  };
}

/** Where a sleeper lies in `bed` (Task 5.9): `bedFrame`'s pose, or null for a bed without cells. */
export function bedPose(grid: Grid, bed: WorldObject): BedPose | null {
  return bedFrame(grid, bed)?.pose ?? null;
}

/**
 * Who lies in which bed: a sleeper within 0.5 m of a bed's spot is in it (the nearest, if two are near). One lies in the
 * middle (side 0); two lie side by side, at −1 and +1 along the bed's `across`, in slot order; a third keeps where it is
 * (it is left out).
 */
export function sleepersInBeds(
  sleepers: readonly { id: AgentId; x: number; y: number }[], beds: readonly { id: string; x: number; y: number }[],
): Map<AgentId, { bed: string; side: -1 | 0 | 1 }> {
  const inBed = new Map<string, AgentId[]>();
  for (const s of sleepers) {
    let best: string | null = null, nearest = IN_BED_M;
    for (const b of beds) {
      const d = Math.hypot(s.x - b.x, s.y - b.y);
      if (d <= nearest) { best = b.id; nearest = d; }
    }
    if (best !== null) inBed.set(best, [...(inBed.get(best) ?? []), s.id]);
  }
  const out = new Map<AgentId, { bed: string; side: -1 | 0 | 1 }>();
  for (const [bed, ids] of inBed) {
    const [first, second] = [...ids].sort((a, b) => slotOf(a) - slotOf(b));
    if (second === undefined) out.set(first, { bed, side: 0 });
    else { out.set(first, { bed, side: -1 }); out.set(second, { bed, side: 1 }); }
  }
  return out;
}

/** A body as the view finds it each frame (fix round 1): its id, where its frame (s0) puts it, its pose before motion, and whether it rides in a boat. */
export interface FoundBody { id: AgentId; x: number; y: number; pose: BodyPose; inBoat: boolean }

/** Where the view lays a body in its bed: which bed and side, its feet (x, y) on the mattress's top (h), lying the bed's way. */
export interface BedPlace { bed: string; side: -1 | 0 | 1; x: number; y: number; h: number; heading: number }

/**
 * Where the view lays each body that lies in a bed (fix round 1, from WorldView.updateAgents): a body lying (LIES_IN_BED),
 * not in a boat, whose frame puts it at a bed's spot (`sleepersInBeds`) lies at that bed's pose, moved BED_SIDE_M along
 * `across` to its side, turned to the bed. The others are left out: the view draws them where their frames put them.
 */
export function bedPlaces(bodies: readonly FoundBody[], beds: readonly { id: string; x: number; y: number; pose: BedPose }[]): Map<AgentId, BedPlace> {
  const out = new Map<AgentId, BedPlace>();
  const lying = bodies.filter((b) => !b.inBoat && LIES_IN_BED.has(b.pose));
  if (!lying.length || !beds.length) return out;
  for (const [id, { bed, side }] of sleepersInBeds(lying, beds)) {
    const pose = beds.find((b) => b.id === bed)?.pose;
    if (!pose) continue;
    out.set(id, {
      bed, side, x: pose.x + side * BED_SIDE_M * pose.across.x, y: pose.y + side * BED_SIDE_M * pose.across.y, h: pose.h, heading: pose.heading,
    });
  }
  return out;
}

/** How far a door turns into its room when open (radians): a quarter turn about its hinge jamb, as Task 3.5 drew it. */
export const DOOR_OPEN = Math.PI / 2;
/** A door swings open in 0.3 s on the strong ease-out and shut in 0.45 s on the strong ease-in-out (a full swing). */
export const SWING = { open: 0.3, close: 0.45 };

/**
 * A door's angle (0 shut, DOOR_OPEN open) `t` seconds into a swing from `from` to `to`: opening on the strong ease-out,
 * shutting on the strong ease-in-out, each at a full swing's pace (a part swing takes its share of SWING's time). A change
 * mid-swing starts a new swing from the angle drawn then, so a door never jumps.
 */
export function doorAngle(from: number, to: number, t: number): number {
  if (from === to) return to;
  const opening = to > from;
  const seconds = ((opening ? SWING.open : SWING.close) * Math.abs(to - from)) / DOOR_OPEN;
  if (t >= seconds) return to;
  if (t <= 0) return from;
  return from + (to - from) * (opening ? easeOut : easeInOut)(t / seconds);
}

/** A chest's lid: it opens 1.2 rad in 0.25 s on the strong ease-out, stays open 0.8 s, and shuts in 0.3 s on the strong ease-in-out. */
export const LID = { open: 0.25, hold: 0.8, close: 0.3, angle: 1.2 };
const LID_SHUTS = LID.open + LID.hold;
const LID_DONE = LID_SHUTS + LID.close;

/** The lid's angle (radians, 0 shut) `t` seconds after a chest's contents change: 0 → 1.2, held, → 0 by 1.35 s. */
export function lidAngle(t: number): number {
  if (t <= 0 || t >= LID_DONE - 1e-9) return 0;
  if (t < LID.open) return LID.angle * easeOut(t / LID.open);
  if (t <= LID_SHUTS) return LID.angle;
  return LID.angle * (1 - easeInOut((t - LID_SHUTS) / LID.close));
}

/**
 * Where a lid's clock goes when its chest's contents change again while the lid moves: still opening, it carries on; held
 * open, it holds again; shutting, it opens again from the angle it stands at (the moment of the opening with that angle).
 */
export function lidAgain(t: number): number {
  if (t <= LID.open) return Math.max(0, t);
  if (t <= LID_SHUTS) return LID.open;
  const angle = lidAngle(t);
  let lo = 0, hi = LID.open;
  for (let n = 0; n < 40; n++) {
    const mid = (lo + hi) / 2;
    if (lidAngle(mid) < angle) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Whether a lid's clock has run its course. */
export const lidDone = (t: number): boolean => t >= LID_DONE - 1e-9;

/** Every cell of every `chest` object (`state.cells`): the voxels the view hides, since it draws chests as meshes. */
export function chestHiddenCells(objects: readonly WorldObject[]): Set<number> {
  const out = new Set<number>();
  for (const o of objects) {
    if (o.kind !== 'chest' || !Array.isArray(o.state.cells)) continue;
    for (const c of o.state.cells) if (typeof c === 'number') out.add(c);
  }
  return out;
}

/**
 * The cells the view hides as its chests stand now (fix round 1, from WorldView's re-hide): all their cells, and those that
 * came or went since `before`, whose chunks are meshed again (a chest that went is drawn again as voxels where it stood).
 * Task 5.11: `props`, the cells the place props hide (the market's flat awning), are hidden as well.
 */
export function hiddenChange(chests: ReadonlyMap<string, readonly number[]>, before: ReadonlySet<number>, props: readonly number[] = []): { hidden: Set<number>; changed: number[] } {
  const hidden = new Set<number>(props);
  for (const cells of chests.values()) for (const c of cells) hidden.add(c);
  const changed = [...hidden].filter((c) => !before.has(c));
  for (const c of before) if (!hidden.has(c)) changed.push(c);
  return { hidden, changed };
}

/**
 * Where and how a chest stands (Task 5.9): the middle of its cells' footprint (`x`, `y`) on the ground they stand on (`h`),
 * its length along its longer side, its depth and its height (metres), and the bearing its front faces: away from the long
 * side with more solid blocks just behind it (a home's chest stands with its back to a wall), or, with nothing behind
 * either, south (east for a chest whose long side runs north-south). Without solid cells: a 0.75 × 0.5 m chest facing south
 * on its spot.
 */
export function chestFrame(grid: Grid | null, chest: WorldObject): { x: number; y: number; h: number; length: number; depth: number; height: number; heading: number } {
  const cells = grid ? solidCells(grid, chest) : [];
  if (!grid || !cells.length) return { x: chest.pos.x, y: chest.pos.y, h: chest.pos.h, length: 0.75, depth: 0.5, height: 0.5, heading: 180 };
  const b = boundsOf(cells);
  const { x0, y0, h0 } = grid.dims;
  const alongX = b.i1 - b.i0 >= b.j1 - b.j0;
  /** How many of the cells just outside one long side, at the chest's lowest level, are solid. */
  const behind = (side: -1 | 1): number => {
    let n = 0;
    if (alongX) for (let i = b.i0; i <= b.i1; i++) n += isSolid(grid.get(i, side < 0 ? b.j0 - 1 : b.j1 + 1, b.k0)) ? 1 : 0;
    else for (let j = b.j0; j <= b.j1; j++) n += isSolid(grid.get(side < 0 ? b.i0 - 1 : b.i1 + 1, j, b.k0)) ? 1 : 0;
    return n;
  };
  const [low, high] = [behind(-1), behind(1)];
  const frontHigh = low > high || low === high;                       // its back to the low side (north or west), or by default
  const heading = alongX ? (frontHigh ? 180 : 0) : (frontHigh ? 90 : 270);
  const [w, d] = [b.i1 - b.i0 + 1, b.j1 - b.j0 + 1];
  return {
    x: x0 + ((b.i0 + b.i1 + 1) / 2) * CELL, y: y0 + ((b.j0 + b.j1 + 1) / 2) * CELL, h: h0 + b.k0 * CELL,
    length: (alongX ? w : d) * CELL, depth: (alongX ? d : w) * CELL, height: (b.k1 - b.k0 + 1) * CELL, heading,
  };
}

/**
 * A home bed's blanket (Task 5.9), in its owner's colour: over the foot two-thirds of the bed, never over the pillow, a
 * little wider than the bed and hanging down its sides. Flat on the mattress while nobody lies in it; with someone in it,
 * raised over the body (the head on the pillow stays out); with two, wider, so it covers both.
 */
export const BLANKET = { share: 2 / 3, over: 0.05, overTwo: 0.3, drape: 0.2, flat: 0.05, raised: 0.45 };

/** The blanket's box on a bed with `sleepers` in it: its middle (map metres), its bottom and top, and its size along and across. */
export function blanketBox(f: BedFrame, sleepers: number): { x: number; y: number; bottom: number; top: number; length: number; width: number; heading: number } {
  const length = Math.min(BLANKET.share * f.length, f.flat);
  const r = (f.pose.heading * Math.PI) / 180, dir = { x: Math.sin(r), y: -Math.cos(r) };
  const back = FEET_IN - length / 2;                                       // from the feet back to the blanket's middle
  return {
    x: f.pose.x + dir.x * back, y: f.pose.y + dir.y * back,
    bottom: f.pose.h - BLANKET.drape, top: f.pose.h + (sleepers > 0 ? BLANKET.raised : BLANKET.flat),
    length, width: f.width + 2 * (sleepers >= 2 ? BLANKET.overTwo : BLANKET.over), heading: f.pose.heading,
  };
}
