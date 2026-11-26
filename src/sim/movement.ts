import { isLiquid, isSolid } from '../shared/blocks';
import type { ToolCall } from '../shared/agentTypes';
import type { AgentId } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { AnimState, WorkKind } from '../shared/events';
import { bearingDeg, type Pos, type XY } from '../shared/geometry';
import { navCellAt, type MoveMode, type PathResult } from './nav';
import { CELL } from './voxels';
import { anyEnabledVitalZero, hurt } from './vitals';
import type { World } from './world';

/** Metres per second. */
const SHOES_RUN_FACTOR = 1.5;
export const SPEED = { walk: 1.4, run: 3.5, swim: 0.8, climb: 0.5, carryHeavy: 0.6 };
export const JUMP_V = 4.0, GRAVITY = 9.81, JUMP_FOLLOW_UP = 0.1;   // the next queued action starts 0.1 s into a jump

/**
 * What an agent is busy with. A walk follows `path` towards `path.points[idx]` (idx counts up as
 * points are reached); its `then` call is only carried here, the action queue runs it on arrival.
 * `plannedAt`: the island's block-change count (World.blockChanges) when the way was planned; a walk without one counts
 * from its first step (Ruling FP). `guard`, after a re-plan: the walk-map cell it was planned again from and the count
 * from before, still heeded until the walk leaves that cell (the walk map can't see inside it). `thenAnyway`: its `then`
 * call runs however the walk ends, stopped short or blocked too (a walk to bed at night, Ruling MI).
 */
export type Activity =
  | {
      kind: 'walk'; path: PathResult; idx: number; run: boolean; goal: string; then: ToolCall | null; plannedAt?: number;
      guard?: { cell: number; since: number }; thenAnyway?: boolean;
      /**
       * The doorstep of another agent's home the walk ends in (hands.ts `doorstepFor`): the action queue sends the walk
       * there instead while going in would be trespassing (no trespassing by mistake), `kept` from then on.
       */
      doorstep?: { at: XY; whose: string; kept?: boolean };
    }
  | { kind: 'jump'; startedT: number }
  | { kind: 'wait'; untilT: number }
  | { kind: 'timed'; untilT: number; label: string; anim: AnimState; finish: (w: World, a: AgentBody) => string;
      /** Ends the activity early when it returns true (a sleeper woken up). */
      endWhen?: (w: World, a: AgentBody) => boolean;
      /**
       * What the activity does to the agent over each step it lasts, [w.t, w.t + dt] (a bath's vitals, a juggle's catches).
       * It may move the agent along a walk of its own (`walkAlong`, a follow); `airborne`: the agent is in a jump's fall.
       */
      during?: (w: World, a: AgentBody, dt: number, airborne: boolean) => void;
      /** Island seconds still to go, for one that ends on something other than a time (a boat trip, `untilT` Infinity). */
      secondsLeft?: (w: World, a: AgentBody) => number;
      /**
       * What happens when it is cut short (a new activity, `stop`, a knock-down, an arrest), and what it then reports in
       * place of Fix A's "You stopped …": a sleep gets the sleeper up (Ruling FY).
       */
      cut?: (w: World, a: AgentBody) => { ok: boolean; message: string };
      /**
       * Holding hands (Task 7.7): whose hand. Data for the island only, which draws both bodies holding hands for exactly as
       * long as this lasts (Task 8.0c); nothing in the sim reads it.
       */
      holds?: AgentId;
      /** The kind of work this is, for the island's pose (frames' act). Data for the island only; nothing in the sim reads it. */
      work?: WorkKind };

/**
 * `note` is something the agent is told whether or not the activity ended (a fall that hurt). `blocked`: a walk's next
 * step would have put the body inside a block put after its way was planned, so it stopped short (Ruling FP); the action
 * queue plans again or ends the walk.
 */
export interface StepResult { done: boolean; outcome: string | null; note?: string; blocked?: boolean }

/** A walking body follows the floor up to this far above its feet: higher than any step, lower than a door's lintel. */
const STEP_UP = 1.0;
/** The room a body takes above its feet (the walk map's headroom). */
export const BODY_H = 1.75;
/** What a walk ends with when a block in its way leaves no way round (Ruling FP). */
export const WAY_BLOCKED = 'Your way is blocked.';
const EPS = 1e-9;
const NOT_DONE: StepResult = { done: false, outcome: null };
const BLOCKED: StepResult = { done: false, outcome: null, blocked: true };

/** How long an agent up a tree (Task 7.3) takes to climb down before a walk can start, in sim seconds. */
export const CLIMB_DOWN_SECONDS = 2;
/**
 * A climber on its way down: when it reaches the ground, the height it set off from, and when it last went down a step.
 * Not saved: no walk outlives a resume.
 */
const descents = new WeakMap<AgentBody, { untilT: number; fromH: number; lastT: number }>();

/** A drop up to this many metres never hurts; each metre more costs FALL_DAMAGE_PER_M health. */
export const SAFE_FALL_M = 3;
export const FALL_DAMAGE_PER_M = 10;
export const FALL_CAUSE = 'a fall';

/**
 * The one place a fall hurts (Note D7: landings here, and settling when the ground under a body is taken away, Stage 6). A body that
 * came down `dropM` metres below where it left the ground loses (dropM − 3) × 10 health, only with hurtSelf
 * and health on. If that empties health, the fall is named as the cause of death. Returns the health lost.
 */
export function applyFall(w: World, a: AgentBody, dropM: number): number {
  const v = a.vitals;
  if (!w.cfg.rules.hurtSelf || !w.cfg.vitals.health || !v || !(dropM > SAFE_FALL_M)) return 0;
  const damage = (dropM - SAFE_FALL_M) * FALL_DAMAGE_PER_M;
  hurt(a, damage, FALL_CAUSE);                                   // the next vitals step names a fall that killed
  return damage;
}

/** What an agent is told about a fall that hurt it. */
export const fallLine = (dropM: number, damage: number): string => `You fell ${Math.round(dropM)} m and got hurt (-${Math.round(damage)} health).`;

/** True while the agent has running shoes on. */
export function wearsRunningShoes(w: World, a: AgentBody): boolean {
  return a.wearing.some((id) => w.items.get(id)?.kind === 'running_shoes');
}

/** 0.7 while any enabled vital is 0, and 1.5 more when running in worn running shoes (Task 3.7). */
export function speedMultiplier(w: World, a: AgentBody, running = false): number {
  const tired = a.vitals && anyEnabledVitalZero(a.vitals, w.cfg.vitals) ? 0.7 : 1;
  return running && wearsRunningShoes(w, a) ? tired * SHOES_RUN_FACTOR : tired;
}

/**
 * Metres: the top of the water lying on `floor` at (x, y), or null if there is none. The sea has no
 * water voxels, so over it the top is sea level, 0.
 */
export function waterTop(w: World, x: number, y: number, floor: number): number | null {
  const g = w.grid;
  const [i, j] = g.cellOf(x, y, 0);
  let k = Math.round((floor - g.dims.h0) / CELL);                 // the first cell above the floor
  if (!isLiquid(g.get(i, j, k))) return floor < 0 && w.isSea(x, y) ? 0 : null;
  while (isLiquid(g.get(i, j, k))) k++;
  return g.dims.h0 + k * CELL;
}

/** Metres: what a body at height h at (x, y) stands on: the floor below it (Ruling O), or the water over that floor. */
export function surfaceBelow(w: World, x: number, y: number, h: number): number {
  const floor = w.grid.floorBelow(x, y, h);
  return Math.max(floor, waterTop(w, x, y, floor) ?? floor);
}

function holdsBigRock(w: World, a: AgentBody): boolean {
  return a.inventory.some((id) => w.items.get(id)?.kind === 'big_rock');
}

/**
 * Moves the agent through the island-time interval [w.t, w.t + dt]; the caller advances the clock
 * afterwards. A jump is ballistic and keeps `a.vel.h` current, so a throw made mid-jump inherits it;
 * an activity that takes over mid-air lets the agent finish its fall. `a.anim === 'jump'` means
 * airborne.
 */
export function stepAgent(w: World, a: AgentBody, act: Activity | null, dt: number): StepResult {
  if (act?.kind === 'jump' && a.anim !== 'jump') {
    a.anim = 'jump';
    a.vel = { x: 0, y: 0, h: JUMP_V };
  }
  const airborne = a.anim === 'jump';

  let result: StepResult = { done: true, outcome: null };
  if (!act || act.kind === 'jump') {
    a.vel.x = 0;
    a.vel.y = 0;
  } else if (act.kind === 'walk') {
    result = walkAlong(w, a, act, dt, airborne);
  } else {
    a.vel = { x: 0, y: 0, h: airborne ? a.vel.h : 0 };
    a.anim = act.kind === 'timed' ? act.anim : 'idle';
    if (act.kind === 'timed') act.during?.(w, a, dt, airborne);
    const over = w.t + dt >= act.untilT - EPS || (act.kind === 'timed' && !!act.endWhen?.(w, a));
    if (!over) result = NOT_DONE;
    else result = { done: true, outcome: act.kind === 'timed' ? act.finish(w, a) : 'You finished waiting.' };
  }

  if (airborne) {
    const drop = fall(w, a, dt);
    if (drop === null) a.anim = 'jump';
    else if (!act || act.kind === 'jump') a.anim = 'idle';
    if (act?.kind === 'jump') result = drop !== null ? { done: true, outcome: 'You jumped.' } : NOT_DONE;
    const hurt = drop === null ? 0 : applyFall(w, a, drop);
    if (drop !== null && hurt > 0) result = { ...result, note: fallLine(drop, hurt) };
  }
  return result;
}

/**
 * Advances a jump's vertical flight by dt. The time since take-off and the take-off height follow
 * from `a.vel.h` alone, so the motion is exact at any dt. Returns null while in the air, and on landing
 * how far below the take-off height the agent came down (0 or less on level ground).
 */
function fall(w: World, a: AgentBody, dt: number): number | null {
  const lift = (t: number) => JUMP_V * t - (GRAVITY * t * t) / 2;
  const t0 = (JUMP_V - a.vel.h) / GRAVITY;
  const base = a.pos.h - lift(t0);
  const t1 = t0 + dt;
  if (t1 >= (2 * JUMP_V) / GRAVITY - EPS) {
    a.pos.h = surfaceBelow(w, a.pos.x, a.pos.y, base + STEP_UP);
    a.vel.h = 0;
    return base - a.pos.h;
  }
  a.pos.h = base + lift(t1);
  a.vel.h = JUMP_V - GRAVITY * t1;
  return null;
}

function legSpeed(mode: MoveMode, run: boolean, heavy: boolean): number {
  const base = mode === 'walk' ? (run && !heavy ? SPEED.run : SPEED.walk) : SPEED[mode];
  return heavy ? Math.min(base, SPEED.carryHeavy) : base;
}

function walkAnim(mode: MoveMode, run: boolean, heavy: boolean): AnimState {
  if (mode !== 'walk') return mode;
  return heavy ? 'carry' : run ? 'run' : 'walk';
}

/**
 * One step of an agent up a tree getting down (Task 7.3): it goes down the trunk at an even pace, and after
 * CLIMB_DOWN_SECONDS it stands on the ground, out of the tree. The walk it is part of goes on from there next step. A walk
 * replaced on the way down leaves the climber where it got to, still in the tree: the next one starts down from there.
 */
function climbDown(w: World, a: AgentBody, dt: number): StepResult {
  let d = descents.get(a);
  if (!d || w.t - d.lastT > 0.5) descents.set(a, (d = { untilT: w.t + CLIMB_DOWN_SECONDS, fromH: a.pos.h, lastT: w.t }));
  d.lastT = w.t;
  const ground = w.grid.standH(a.pos.x, a.pos.y);
  a.vel = { x: 0, y: 0, h: 0 };
  if (w.t + dt >= d.untilT - EPS) {
    descents.delete(a);
    a.upIn = null;
    a.pos.h = ground;
    a.anim = 'idle';
  } else {
    a.pos.h = d.fromH + (ground - d.fromH) * ((w.t + dt - (d.untilT - CLIMB_DOWN_SECONDS)) / CLIMB_DOWN_SECONDS);
    a.anim = 'climb';
  }
  return NOT_DONE;
}

/** How many metres of a walk are left, from where the agent is along the rest of its way (Ruling FW's busy line). */
export function walkMetresLeft(a: AgentBody, act: Extract<Activity, { kind: 'walk' }>): number {
  let from: Pos = a.pos;
  let m = 0;
  for (let i = act.idx; i < act.path.points.length; i++) {
    const to = act.path.points[i];
    m += Math.hypot(to.x - from.x, to.y - from.y, to.h - from.h);
    from = to;
  }
  return m;
}

/** True when a block changed after `since` (World.changedAt) is solid and in the body standing at (x, y, h), feet to head. */
function newBlockIn(w: World, x: number, y: number, h: number, since: number): boolean {
  const g = w.grid;
  const [i, j, k0] = g.cellOf(x, y, h + EPS);
  const k1 = g.cellOf(x, y, h + BODY_H - EPS)[2];
  if (i < 0 || i >= g.dims.nx || j < 0 || j >= g.dims.ny) return false;
  for (let k = Math.max(0, k0); k <= Math.min(g.dims.nh - 1, k1); k++) {
    const cell = g.index(i, j, k);
    if ((w.changedAt.get(cell) ?? 0) > since && isSolid(g.data[cell])) return true;
  }
  return false;
}

/**
 * Ruling FP: true when moving the body from where it is to (x, y) along the leg from→to would take it through a block put
 * after its way was planned. Checked every half voxel along the move, at the height the body would have there (the floor
 * under it within a step up, or the climb's height along the leg). Blocks the way already knew of are the walk map's.
 */
function throughNewBlock(
  w: World, a: AgentBody, x: number, y: number, mode: MoveMode, from: Pos, to: Pos, since: number,
): boolean {
  const legH = Math.hypot(to.x - from.x, to.y - from.y);
  const dist = Math.hypot(x - a.pos.x, y - a.pos.y);
  const n = Math.ceil(dist / (CELL / 2));
  for (let s = 1; s <= n; s++) {
    const px = a.pos.x + ((x - a.pos.x) * s) / n;
    const py = a.pos.y + ((y - a.pos.y) * s) / n;
    const h = mode === 'climb' && legH > EPS
      ? from.h + (to.h - from.h) * (1 - Math.hypot(to.x - px, to.y - py) / legH)
      : surfaceBelow(w, px, py, a.pos.h + STEP_UP);
    if (newBlockIn(w, px, py, h, since)) return true;
  }
  return false;
}

/**
 * Follows the path for dt seconds, leg by leg, at each leg's speed over its 3D length. Climbing
 * interpolates the leg's heights; otherwise the body stays on the floor or water under its feet.
 * A step that would go through a block put after the way was planned is not taken: the walk stops short, `blocked`.
 * Exported for an activity that walks legs of its own (follow, Task 7.2); every other walk goes through stepAgent.
 * An agent up a tree (Task 7.3) climbs down first: CLIMB_DOWN_SECONDS to the ground under where it stands, the walk's
 * start (its way was planned from there), and only then walks.
 */
export function walkAlong(w: World, a: AgentBody, act: Extract<Activity, { kind: 'walk' }>, dt: number, airborne: boolean): StepResult {
  if (a.upIn && !airborne) return climbDown(w, a, dt);
  const { points, modes } = act.path;
  const heavy = holdsBigRock(w, a);
  const start = { x: a.pos.x, y: a.pos.y };
  const planned = act.plannedAt ?? (act.plannedAt = w.blockChanges);
  if (act.guard && navCellAt(w, a.pos.x, a.pos.y) !== act.guard.cell) act.guard = undefined;
  const since = act.guard?.since ?? planned;
  const changed = w.blockChanges > since;                                         // only then can a step be blocked
  let time = dt;
  let mode: MoveMode = modes[Math.min(act.idx, modes.length) - 1] ?? 'walk';
  while (act.idx < points.length && time > EPS) {
    const from = points[act.idx - 1];
    const to = points[act.idx];
    mode = modes[act.idx - 1];
    const speed = legSpeed(mode, act.run, heavy) * speedMultiplier(w, a, act.run && mode === 'walk' && !heavy);
    const legH = Math.hypot(to.x - from.x, to.y - from.y);
    const left = Math.hypot(to.x - a.pos.x, to.y - a.pos.y);
    const perMetre = legH > EPS ? Math.hypot(legH, to.h - from.h) / legH : 1;   // 3D metres per horizontal metre
    // A leg with no length across: only a climb goes up or down it. Walking or swimming, the body's height follows what is
    // underfoot, so there is nothing to go (a split start's walk beside a stool ends at a spot above the floor, Task 3.2).
    const need = legH > EPS ? left * perMetre : mode === 'climb' ? Math.abs(to.h - a.pos.h) : 0;
    const arrives = speed * time >= need;
    const s = arrives ? 1 : (speed * time) / need;
    const x = arrives ? to.x : a.pos.x + (to.x - a.pos.x) * s;
    const y = arrives ? to.y : a.pos.y + (to.y - a.pos.y) * s;
    if (changed && !airborne && throughNewBlock(w, a, x, y, mode, from, to, since)) {
      a.vel = { x: (a.pos.x - start.x) / dt, y: (a.pos.y - start.y) / dt, h: 0 };
      a.anim = 'idle';
      return BLOCKED;
    }
    a.pos.x = x;
    a.pos.y = y;
    // The fraction of the leg done, from where the body is now: across, or for a climb straight up or down, in height.
    const legV = Math.abs(to.h - from.h);
    const along = arrives ? 1 : legH > EPS ? 1 - Math.hypot(to.x - a.pos.x, to.y - a.pos.y) / legH : legV > EPS ? 1 - (need - speed * time) / legV : s;
    if (arrives) {
      time -= need / speed;
      act.idx++;
    } else time = 0;
    if (left > EPS) a.facing = bearingDeg(from, to);
    if (!airborne) a.pos.h = mode === 'climb' ? from.h + (to.h - from.h) * along : surfaceBelow(w, a.pos.x, a.pos.y, a.pos.h + STEP_UP);
  }
  a.vel = { x: (a.pos.x - start.x) / dt, y: (a.pos.y - start.y) / dt, h: airborne ? a.vel.h : 0 };
  if (act.idx < points.length) {
    a.anim = walkAnim(mode, act.run, heavy);
    return NOT_DONE;
  }
  a.anim = 'idle';
  return { done: true, outcome: act.path.reached ? `You arrived at ${act.goal}.` : `You can't get all the way to ${act.goal}.` };
}
