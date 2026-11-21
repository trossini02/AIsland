import type { AgentBody } from '../../shared/entities';
import type { GestureKind } from '../../shared/events';
import { dist2 } from '../../shared/geometry';
import { agentByName, type Refusal } from '../sight';
import { REACH } from '../world';
import { handReach, stoppedShort, walkUpTo } from './hands';
import type { ToolContext, ToolDef, ToolResult } from './registry';

const KINDS: GestureKind[] = ['wave', 'hug', 'high_five', 'dance', 'bow', 'clap', 'laugh', 'cry'];
const NEEDS_TARGET = new Set<GestureKind>(['hug', 'high_five']);
/** Gestures that may be aimed at someone. */
const AIMED: Record<string, string> = { wave: 'waved at', bow: 'bowed to', hug: 'hugged', high_five: 'high-fived' };
const ALONE: Record<string, string> = { dance: 'danced', clap: 'clapped', laugh: 'laughed', cry: 'cried' };

/** The line everyone who sees it reads; `viewer` is told when it was aimed at them. */
export function gestureLine(kind: GestureKind, who: string, target: string | null, viewerIsTarget: boolean): string {
  const verb = AIMED[kind];
  if (verb && target) return `${who} ${verb} ${viewerIsTarget ? 'you' : target}.`;
  if (kind === 'wave') return `${who} waved.`;
  if (kind === 'bow') return `${who} bowed.`;
  return `${who} ${ALONE[kind] ?? kind}.`;
}

/** A living agent other than the gesturer, by name; a hider more than 4 m off is refused (agentByName, Ruling GH). */
const findTarget = (ctx: ToolContext, name: string): AgentBody | Refusal | null =>
  agentByName(ctx.world, ctx.agent.pos, name, (a) => a.id !== ctx.agent.id && a.alive);

/** Does the gesture: logs the event and tells everyone who can see it. */
function perform(ctx: ToolContext, kind: GestureKind, target: AgentBody | null): ToolResult {
  const { agent } = ctx;
  ctx.emit({ type: 'gesture', agentId: agent.id, kind, target: target?.id ?? null });
  const aimedAt = target && AIMED[kind] ? target.id : undefined;       // what is aimed at it is news to it (Ruling MB)
  ctx.sys.sightings?.post(ctx.world, agent, (v) => gestureLine(kind, agent.name, target?.name ?? null, v.id === target?.id), undefined, aimedAt);
  return { ok: true, message: `You ${gestureLine(kind, 'you', target?.name ?? null, false).replace(/^you /, '').replace(/\.$/, '')}.` };
}

function gesture(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const kind = args.kind as GestureKind;
  const name = typeof args.target === 'string' && args.target.trim() ? args.target : null;
  if (!name) {
    if (NEEDS_TARGET.has(kind)) return { ok: false, message: `A ${kind.replace('_', ' ')} needs a target: say who it is for.` };
    return perform(ctx, kind, null);
  }
  // Only these gestures are aimed at someone; for the rest the name is ignored, so event and lines agree.
  if (!(kind in AIMED)) return perform(ctx, kind, null);
  const target = findTarget(ctx, name);
  if (target && 'message' in target) return target;
  if (!target) return { ok: false, message: `There's nobody called ${name} here.` };
  if (!NEEDS_TARGET.has(kind)) return perform(ctx, kind, target);    // a wave or a bow is only seen
  const reach = handReach(ctx.agent, target);                    // a hug or a high five is hand to hand (Ruling GN)
  if (typeof reach === 'object') return reach;
  if (reach === 'near') return perform(ctx, kind, target);

  // Out of reach: walk to where they stand now, then do it only if they are still close (no chasing).
  return walkUpTo(ctx, target.pos, target.name, REACH, () => {
    const now = findTarget(ctx, name);
    if (now && 'message' in now) return now;
    if (!now) return { ok: false, message: `There's nobody called ${name} here.` };
    const again = handReach(ctx.agent, now);
    if (typeof again === 'object') return again;
    if (again === 'far') return stoppedShort(dist2(ctx.agent.pos, now.pos));
    return perform(ctx, kind, now);
  });
}

export const GESTURE_TOOLS: ToolDef[] = [
  {
    name: 'gesture', stage: 2, kind: 'activity', category: 'talking', available: (run) => run.agents.length > 1,
    params: {
      kind: { type: 'string', required: true, enum: KINDS, description: '' },
      target: { type: 'string', description: "An agent's name: needed for hug and high_five, optional for wave and bow." },
    },
    description: 'Everyone nearby sees it.',
    run: gesture,
  },
];
