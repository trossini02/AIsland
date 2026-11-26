import { isSolid } from '../../shared/blocks';
import type { AgentBody, ObjectKind, WorldObject } from '../../shared/entities';
import { bearingDeg, compass8, dist2, type Pos, type XY } from '../../shared/geometry';
import { ITEM_DEFS } from '../../shared/items';
import { keptOut } from '../actionQueue';
import { hostOf } from '../law/homes';
import { type Activity, walkAlong } from '../movement';
import { HIDE, inSight } from '../sight';
import { CELL } from '../voxels';
import { norm, OBJECT_RANGE, REACH, type Target, type World } from '../world';
import { doorstepOf, otherAgent, walkThen, wayTo } from './hands';
import { AGENT_PARAM } from './params';
import { type ToolContext, type ToolDef, type ToolResult } from './registry';

// Task 7.2, batch A (spec §12.3): the body tools sit, follow, hide, look_at and point_at.

/** Hiding's distances live with the one sight test (sight.ts, Ruling GH); they are part of this module's interface too. */
export { HIDE };
/** A follower plans a new walk every `replanSeconds`, to a spot `behindM` behind the one it follows. Seconds are sim seconds (Ruling DF). */
export const FOLLOW = { replanSeconds: 2, behindM: 2, seconds: { min: 10, max: 300, default: 120 } };

const always = () => true;
const EPS = 1e-9;
const TOO_FAR = "That's too far away to see clearly.";
const SEATS = new Set<ObjectKind>(['lounger', 'bed', 'fallen_log', 'campfire']);
const COVER = new Set<ObjectKind>(['tree', 'palm', 'bush']);
/** A wall hides a crouching body when some man-made cell within reach is between these heights above its feet. */
const WALL_BAND = { from: 0.5, to: 1.5 };

/** A target as others hear it named: "the meadow", "the flag", "the ball", "Blue", or "a spot to the north-east" of `from`. */
export function targetWords(from: XY, t: Exclude<Target, { kind: 'error' }>): string {
  switch (t.kind) {
    case 'place': return `the ${t.place.name}`;
    case 'object': return `the ${t.obj.name}`;
    case 'item': return `the ${ITEM_DEFS[t.item.kind].name}`;
    case 'agent': return t.agent.name;
    case 'point': return `a spot to the ${compass8(bearingDeg(from, t.at))}`;
  }
}

/** The agent turns to face `at` (unless it is right where the agent stands). */
function face(a: AgentBody, at: XY): void {
  if (dist2(a.pos, at) > 0.01) a.facing = bearingDeg(a.pos, at);
}

/**
 * An activity with no end of its own (sitting, hiding): it holds `anim` until a new lasting action, stop, a knock-down or
 * an arrest cuts it (the body stands again, `cutLine`), or until `gone` says its seat or cover went (`goneLine`).
 */
function lasting(label: string, anim: 'sit' | 'crouch', cutLine: string, gone?: { when: (w: World) => boolean; line: string }): Activity {
  return {
    kind: 'timed', untilT: Infinity, label, anim,
    ...(gone ? { endWhen: (w: World) => gone.when(w) } : {}),
    finish: (_w, a) => { a.anim = 'idle'; return gone?.line ?? cutLine; },
    cut: (_w, a) => { a.anim = 'idle'; return { ok: true, message: cutLine }; },
  };
}

const lasts = (message: string, activity: Activity): ToolResult => ({ ok: true, message, activity, finish: (outcome) => ({ ok: true, message: outcome ?? '' }) });

// ---------- sit ----------

const GET_UP = 'You get up.';

function sitDown(ctx: ToolContext, seat: WorldObject | null): ToolResult {
  const { world, agent } = ctx;
  if (world.isWater(agent.pos.x, agent.pos.y)) return { ok: false, message: "You can't sit down in the water." };
  if (!seat) return lasts('You sit down on the ground.', lasting('sitting', 'sit', GET_UP));
  face(agent, seat.pos);
  const gone = { when: (w: World) => !w.objects.has(seat.id), line: `You get up: ${seat.id} is gone.` };
  return lasts(`You sit down on ${seat.id}.`, lasting(`sitting on ${seat.id}`, 'sit', GET_UP, gone));
}

/** The nearest seat (within the object range) whose kind or name is the word the agent gave, as in "campfire". */
function seatNamed(world: World, from: Pos, word: string): WorldObject | null {
  const w = norm(word).replace(/^the /, '');
  const same = (s: string) => norm(s) === w;
  return [...world.objects.values()]
    .filter((o) => SEATS.has(o.kind) && (same(o.kind) || same(o.name)) && dist2(from, o.pos) <= OBJECT_RANGE)
    .sort((a, b) => dist2(from, a.pos) - dist2(from, b.pos))[0] ?? null;
}

function sit(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const named = typeof args.target === 'string' ? args.target.trim() : '';
  if (!named) return agent.anim === 'sit' ? { ok: false, message: "You're already sitting." } : sitDown(ctx, null);
  const t = world.resolveTarget(named, agent.pos);
  if (t.kind === 'error') return { ok: false, message: t.message };
  const seat = t.kind === 'object' ? t.obj : t.kind === 'place' ? seatNamed(world, agent.pos, named) : null;
  if (!seat || !SEATS.has(seat.kind)) return { ok: false, message: "You can't sit on that." };
  const d = dist2(agent.pos, seat.pos);
  if (d > world.clock.sightRange()) return { ok: false, message: TOO_FAR };
  if (d > REACH) return walkThen(ctx, seat.pos, `the ${seat.name} (${seat.id})`, REACH, { tool: 'sit', args: { target: seat.id } });
  return sitDown(ctx, seat);
}

// ---------- hide ----------

/** What a hider hides behind: its name in the lines, and whether it is still there. */
interface Cover { words: string; there: (w: World) => boolean }

/**
 * The distance to the nearest man-made cell (the island's structures, or a block an agent built) within HIDE.coverWithin
 * of `at`, at the height of a crouching body (WALL_BAND above its feet); null when there is none.
 */
function wallDistance(world: World, at: Pos): number | null {
  const g = world.grid;
  const r = Math.ceil(HIDE.coverWithin / CELL);
  const [ci, cj] = g.cellOf(at.x, at.y, 0);
  const k0 = Math.max(0, g.cellOf(at.x, at.y, at.h + WALL_BAND.from + EPS)[2]);
  const k1 = Math.min(g.dims.nh - 1, g.cellOf(at.x, at.y, at.h + WALL_BAND.to - EPS)[2]);
  let best: number | null = null;
  for (let j = Math.max(0, cj - r); j <= Math.min(g.dims.ny - 1, cj + r); j++) {
    for (let i = Math.max(0, ci - r); i <= Math.min(g.dims.nx - 1, ci + r); i++) {
      const d = dist2(at, g.centerOf(i, j, 0));
      if (d > HIDE.coverWithin || (best !== null && d >= best)) continue;
      for (let k = k0; k <= k1; k++) {
        const cell = g.index(i, j, k);
        if (isSolid(g.data[cell]) && (world.structures.has(cell) || world.cellOwner.has(cell))) { best = d; break; }
      }
    }
  }
  return best;
}

/** The nearest cover within HIDE.coverWithin: a tree, palm or bush, the big rock lying on the ground, or a wall. */
function coverNear(world: World, agent: AgentBody): Cover | null {
  const found: { d: number; cover: Cover }[] = [];
  for (const o of world.objects.values()) {
    const d = dist2(agent.pos, o.pos);
    if (COVER.has(o.kind) && d <= HIDE.coverWithin) found.push({ d, cover: { words: o.id, there: (w) => w.objects.has(o.id) } });
  }
  for (const it of world.items.values()) {
    const d = dist2(agent.pos, it.pos);
    if (it.kind !== 'big_rock' || it.heldBy !== null || d > HIDE.coverWithin) continue;
    const at = { ...it.pos };
    found.push({ d, cover: { words: it.id, there: (w) => { const r = w.items.get(it.id); return !!r && r.heldBy === null && dist2(r.pos, at) < 0.01; } } });
  }
  const wall = wallDistance(world, agent.pos);
  const spot = { ...agent.pos };
  if (wall !== null) found.push({ d: wall, cover: { words: 'the wall', there: (w) => wallDistance(w, spot) !== null } });
  found.sort((a, b) => a.d - b.d);
  return found[0]?.cover ?? null;
}

function hide(ctx: ToolContext): ToolResult {
  if (ctx.agent.anim === 'crouch') return { ok: false, message: "You're already hiding." };
  if (ctx.world.isWater(ctx.agent.pos.x, ctx.agent.pos.y)) return { ok: false, message: "You can't hide in the water." };
  const cover = coverNear(ctx.world, ctx.agent);
  if (!cover) return { ok: false, message: "There's nothing to hide behind here." };
  const gone = { when: (w: World) => !cover.there(w), line: `You stop hiding: ${cover.words} is gone.` };
  return lasts(`You hide behind ${cover.words}.`, lasting(`hiding behind ${cover.words}`, 'crouch', 'You come out of hiding.', gone));
}

// ---------- look_at and point_at ----------

/** The target of a look or a point, or the refusal (resolveTarget's words, or the agent itself). */
function aimed(ctx: ToolContext, raw: unknown, verb: string): Exclude<Target, { kind: 'error' }> | { ok: false; message: string } {
  const t = ctx.world.resolveTarget(String(raw ?? ''), ctx.agent.pos, ctx.agent.id, hostOf(ctx.world, ctx.sys.homes, ctx.agent.id));
  if (t.kind === 'error') return { ok: false, message: t.message };
  if (t.kind === 'agent' && t.agent.id === ctx.agent.id) return { ok: false, message: `You can't ${verb} yourself.` };
  return t;
}

function lookAt(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const t = aimed(ctx, args.target, 'look at');
  if ('message' in t) return t;
  face(agent, t.at);
  if (t.kind === 'agent') {
    const them = t.agent;
    // Ruling HX: one beyond the looker's sight (the YOU SEE test) is turned toward, and the looker is told it can't see it.
    if (!inSight(world, agent, them)) return { ok: true, message: `You turn toward ${them.name}, but ${them.name} is out of sight.` };
    // Told only when each is in the other's sight (Ruling GH: a hider more than 4 m off is out of sight, whichever one hides).
    const sees = them.alive && !them.sleep && inSight(world, them, agent);
    if (sees) ctx.sys.sightings?.tell(them.id, `${agent.name} is looking at you.`);
  }
  return { ok: true, message: `You look at ${targetWords(agent.pos, t)}.` };
}

function pointAt(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const t = aimed(ctx, args.target, 'point at');
  if ('message' in t) return t;
  face(agent, t.at);
  const words = targetWords(agent.pos, t);
  const at = t.kind === 'agent' ? t.agent.id : null;
  ctx.sys.sightings?.post(world, agent, (v) => `${agent.name} points at ${v.id === at ? 'you' : words}.`, undefined, at ?? undefined);   // Ruling MB
  return { ok: true, message: `You point at ${words}.` };
}

// ---------- follow ----------

/** The spot `FOLLOW.behindM` behind an agent, by the way it faces. */
function behind(a: AgentBody): XY {
  const b = (a.facing * Math.PI) / 180;
  return { x: a.pos.x - FOLLOW.behindM * Math.sin(b), y: a.pos.y + FOLLOW.behindM * Math.cos(b) };   // north is -y
}

/**
 * Follows `target` for `seconds`: every FOLLOW.replanSeconds a new walk to the spot behind it, walked by this activity
 * itself. It ends when the time is up, or as lost when the target dies, is out of sight or has no way to it. Where that
 * spot is in a home the follower would trespass in (Homes.trespassAt, no trespassing by mistake), it goes to that home's
 * doorstep instead, and ends there saying why (`keptOut`).
 */
function following(ctx: ToolContext, target: AgentBody, seconds: number): ToolResult {
  const start = ctx.world.t;
  let leg: Extract<Activity, { kind: 'walk' }> | null = null;
  let nextPlan = start;
  let lost = false;
  let door: { at: XY; whose: string } | null = null;
  let atDoor = false;
  const stopped = `You stopped following ${target.name}.`;
  const activity: Activity = {
    kind: 'timed', untilT: start + seconds, label: `following ${target.name}`, anim: 'idle',
    during: (w, a, dt, airborne) => {
      const them = w.agents.get(target.id);
      if (!them?.alive || !inSight(w, a, them)) { lost = true; return; }
      if (w.t >= nextPlan - EPS) {
        nextPlan = w.t + FOLLOW.replanSeconds;
        const spot = behind(them);
        let way = dist2(a.pos, spot) < 0.5 ? null : wayTo(ctx, spot, 0.5);
        if (way && 'message' in way) { lost = true; return; }
        const end = way ? way.points[way.points.length - 1] : spot;       // where the leg ends, as a walk's doorstep goes by
        door = ctx.sys.homes?.trespassAt(w, a, end) ? doorstepOf(ctx, end) : null;
        if (door) way = dist2(a.pos, door.at) < 0.5 ? null : wayTo(ctx, door.at, 0.5);
        if (way && 'message' in way) { lost = true; return; }
        leg = way ? { kind: 'walk', path: way, idx: 1, run: false, goal: them.name, then: null, plannedAt: w.blockChanges } : null;
      }
      if (leg) {
        const r = walkAlong(w, a, leg, dt, airborne);
        if (r.blocked) nextPlan = w.t + dt;                         // a block in the way: a new walk round it at the next step
        if (r.done || r.blocked) leg = null;
      }
      if (!leg && door && dist2(a.pos, door.at) <= 1) atDoor = true;
      if (!leg) face(a, them.pos);
    },
    endWhen: () => lost || atDoor,
    finish: () => (atDoor && door ? keptOut(door.whose) : lost ? `You lost sight of ${target.name}.` : stopped),
    cut: () => ({ ok: true, message: stopped }),
  };
  return { ok: true, message: `You start following ${target.name}.`, activity, finish: (outcome) => ({ ok: !lost && !atDoor, message: outcome ?? stopped }) };
}

function follow(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const target = otherAgent(ctx, String(args.agent ?? ''), "You can't follow yourself.");
  if ('message' in target) return target;
  if (!inSight(world, agent, target)) return { ok: false, message: `You can't see ${target.name} from here.` };
  if (!target.sleep) ctx.sys.sightings?.tell(target.id, `${agent.name} is following you.`);
  return following(ctx, target, typeof args.seconds === 'number' ? args.seconds : FOLLOW.seconds.default);
}

const TARGET = { type: 'string', required: true, description: "A place, an id, an agent's name or x,y." } as const;

export const BODY_TOOLS: ToolDef[] = [
  {
    name: 'sit', stage: 7, kind: 'activity', category: 'resting', available: always,
    params: { target: { type: 'string', description: 'A lounger, bed, fallen log or campfire in sight: an id or a kind. Default: where you are.' } },
    description: 'Sit down.',
    run: sit,
  },
  {
    name: 'follow', stage: 7, kind: 'activity', category: 'exploring', available: (run) => run.agents.length > 1,
    params: {
      agent: AGENT_PARAM,
      seconds: { type: 'number', min: FOLLOW.seconds.min, max: FOLLOW.seconds.max, description: `Default ${FOLLOW.seconds.default}.` },
    },
    description: 'Keep a couple of steps behind them for a while. They must be in sight.',
    run: follow,
  },
  {
    name: 'hide', stage: 7, kind: 'activity', category: 'playing', available: always, params: {},
    description: `Behind a tree, palm, bush, the big rock or a wall within ${HIDE.coverWithin} m: agents more than ${HIDE.seenWithin} m away don't see you until you do something else that lasts.`,
    run: hide,
  },
  {
    name: 'look_at', stage: 7, kind: 'instant', category: 'talking', available: always,
    params: { target: TARGET },
    description: 'Turn to face it. An agent you look at notices.',
    run: lookAt,
  },
  {
    name: 'point_at', stage: 7, kind: 'instant', category: 'talking', available: always,
    params: { target: TARGET },
    description: 'Everyone in sight sees what you point at.',
    run: pointAt,
  },
];
