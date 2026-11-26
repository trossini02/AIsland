import type { AgentBody } from '../../shared/entities';
import { dist2, type XY } from '../../shared/geometry';
import { ITEM_DEFS } from '../../shared/items';
import { atSeaRefusal } from '../boats';
import { namesFlowers, nearestFlower } from '../flowers';
import { hostOf } from '../law/homes';
import type { PathResult } from '../nav';
import { agentCalled, inSight, sightOf } from '../sight';
import { placeWords } from '../text';
import { REACH, TRAILING_MARK, type Target } from '../world';
import { doorstepFor, doorstepOf, stopWithin, wayTo } from './hands';
import type { ToolContext, ToolDef, ToolResult } from './registry';

const always = () => true;

/** How the walk's goal reads in "You arrived at …". */
function goalName(t: Exclude<Target, { kind: 'error' }>): string {
  switch (t.kind) {
    case 'place': return placeWords(t.place.name);
    case 'item': return `the ${ITEM_DEFS[t.item.kind].name} (${t.item.id})`;
    case 'object': return `the ${t.obj.name} (${t.obj.id})`;
    case 'agent': return t.agent.name;
    case 'point': return 'the spot';
  }
}

/** Metres of horizontal travel in one mode along a path. */
function metresBy(path: PathResult, mode: 'swim' | 'climb'): number {
  let m = 0;
  path.modes.forEach((x, i) => { if (x === mode) m += dist2(path.points[i], path.points[i + 1]); });
  return m;
}

/**
 * Ending within reach of an object, item or agent counts as arriving; a place counts from anywhere
 * inside it. Every walk except one to an x,y spot stops within reach of the target's spot, beside it:
 * a tree stands in a blocked nav cell, and a table's top or the well's rim could be climbed.
 */
function arrivalSlack(t: Exclude<Target, { kind: 'error' }>): number {
  if (t.kind === 'point') return 0;
  return t.kind === 'place' ? Math.max(REACH, t.place.radius) : REACH;
}

/**
 * Where go_to goes: the spot, how the goal reads, how near counts as there, and whether it stops beside it (all but x,y).
 * `lookingFor`: the agent whose last-seen spot it is (Task 4.3), named again on arrival, `where` (when it isn't "where you
 * last saw …") saying where that is.
 */
interface Destination { at: XY; goal: string; slack: number; beside: boolean; lookingFor?: AgentBody; where?: string }

/**
 * The destination `text` names. The flowers as YOU SEE lists them ("flowers (growing)", "flowers"; Task 1.6) are the
 * nearest growing in sight, ended beside like a thing; with none in sight the words are read as any other name.
 */
function destination(ctx: ToolContext, text: string): Destination | { message: string } {
  const { world, agent } = ctx;
  const flower = namesFlowers(text) ? nearestFlower(world, agent.pos, sightOf(world, agent)) : null;
  if (flower) return { at: { x: flower.at.x, y: flower.at.y }, goal: 'the flowers', slack: REACH, beside: true };
  const t = world.resolveTarget(text, agent.pos, agent.id, hostOf(world, ctx.sys.homes, agent.id));
  const lost = lastSeenSpot(ctx, text, t);
  if (lost) return lost;
  if (t.kind === 'error') return { message: t.message };
  return { at: t.at, goal: goalName(t), slack: arrivalSlack(t), beside: t.kind !== 'point' };
}

/**
 * With the run's people book (Task 4.3, Ruling LI P7): another agent `text` names that is out of sight is looked for
 * where this agent last saw it, ended beside like a thing; never seen, it is refused. A hider far off is out of sight like
 * anyone else (Ruling GH), so going to it tells nobody it hides. Null for a name that is no other agent's, an agent in
 * sight, or a run without the book: the usual lookup then.
 */
function lastSeenSpot(ctx: ToolContext, text: string, t: Target): Destination | { message: string } | null {
  const { world, agent, sys } = ctx;
  if (!sys.people) return null;
  const raw = text.trim();
  const other = t.kind === 'agent' ? t.agent : t.kind === 'error' ? agentCalled(world, raw.replace(TRAILING_MARK, '') || raw) : null;
  if (!other || other.id === agent.id || inSight(world, agent, other)) return null;
  const seen = sys.people.lastSeen(agent.id, other.id);
  if (!seen) return { message: `You haven't seen ${other.name} yet, so you don't know where to look.` };
  const step = doorstepOf(ctx, seen);
  if (step) {
    const where = `${step.whose} home, where you last saw ${other.name}`;
    return { at: step.at, goal: where, slack: 0.5, beside: false, lookingFor: other, where: `at ${where}` };
  }
  return { at: { x: seen.x, y: seen.y }, goal: `where you last saw ${other.name}`, slack: REACH, beside: true, lookingFor: other };
}

/**
 * The end of a walk to where an agent was last seen: whether it is in sight there now. Not finding it fails the call
 * (Ruling MS), so it is news (Ruling LZ) and a repeat feeds the failing notice; the walk itself got there (`arrived`).
 */
function found(ctx: ToolContext, other: AgentBody, where = `where you last saw ${other.name}`): { ok: boolean; message: string; arrived: true } {
  const here = inSight(ctx.world, ctx.agent, other);
  return { ok: here, message: `You arrived ${where}. ${other.name} ${here ? 'is here' : "isn't here now"}.`, arrived: true };
}

function goTo(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const { world, agent } = ctx;
  const t = destination(ctx, String(args.target));
  if ('message' in t) return { ok: false, message: t.message };
  const slack = t.slack;
  const full = wayTo(ctx, t.at, slack);                 // in jail, nothing beyond the cell: "You're in jail until …"
  if ('message' in full) return { ok: false, message: full.message };
  const path = t.beside ? stopWithin(full, t.at, REACH) : full;
  const goal = t.goal;
  const swum = Math.round(metresBy(path, 'swim'));
  const climbed = Math.round(metresBy(path, 'climb'));
  const notes = [swum >= 1 ? `you swam ${swum} m` : '', climbed >= 1 ? `you climbed ${climbed} m` : ''].filter(Boolean);
  return {
    ok: true,
    message: `You set off for ${goal} (about ${Math.round(path.lengthM)} m).`,
    activity: { kind: 'walk', path, idx: 1, run: args.run === true, goal, then: null, plannedAt: world.blockChanges, ...(args.enter === true ? {} : doorstepFor(ctx, path)) },
    finish: () => {
      const left = dist2(agent.pos, t.at);
      if (path.reached || left <= slack) {
        if (t.lookingFor) return found(ctx, t.lookingFor, t.where);
        return { ok: true, message: `You arrived at ${goal}.${notes.length ? ` (${notes.join(', ')})` : ''}` };
      }
      return { ok: false, message: `You can't get all the way there; you stopped ${Math.max(1, Math.round(left))} m away.` };
    },
  };
}

export const MOVE_TOOLS: ToolDef[] = [
  {
    name: 'go_to', stage: 1, kind: 'activity', category: 'exploring', available: always,
    params: {
      target: { type: 'string', required: true, description: "A place, an id, an agent's name (to where you last saw them) or x,y." },
      run: { type: 'boolean', description: 'Faster.' },
      // The owner, 2026-11-26: without it a walk stops at the door of a home where going in would be trespassing (the queue).
      enter: { type: 'boolean', description: 'Go in though nobody who lives there is in: trespassing.' },
    },
    description: 'You swim and climb steep ground on your own.',
    run: goTo,
  },
  {
    name: 'jump', stage: 1, kind: 'activity', category: 'playing', available: always, params: {},
    description: 'Jump straight up and land again.',
    run: (ctx) => ({ ok: true, message: 'You jump.', activity: { kind: 'jump', startedT: ctx.world.t } }),
  },
  {
    name: 'wait', stage: 1, kind: 'activity', category: 'idle', available: always,
    params: { seconds: { type: 'number', required: true, min: 1, max: 120, description: '' } },
    description: 'Stand still that many seconds; while you are busy with something, wait lets it carry on.',
    run: (ctx, args) => ({
      ok: true, message: `You wait ${args.seconds} s.`,
      activity: { kind: 'wait', untilT: ctx.world.t + Number(args.seconds) },
    }),
  },
  {
    // Ruling FX. The action queue ends what is under way (and says "You're already standing still." when nothing is).
    // At sea it is refused as anything lasting is (Task 5.3): the trip goes on.
    name: 'stop', stage: 1, kind: 'instant', category: 'idle', available: always, params: {},
    description: "Stop what you're doing and stand still.",
    run: (ctx) => {
      const atSea = atSeaRefusal(ctx.world, ctx.agent);
      return atSea ? { ok: false, message: atSea } : { ok: true, message: 'You stand still.', stops: true };
    },
  },
];
