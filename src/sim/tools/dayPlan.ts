import { smarterOn, type AgentId } from '../../shared/config';
import type { PlanBlock } from '../../shared/events';
import { TOOL_CATALOGUE, TOOL_GROUPS, type ToolGroup } from '../../shared/toolCatalogue';
import { quoted } from '../hearing';
import { ATTEND_MARGIN } from '../plans';
import type { ToolContext, ToolDef, ToolResult } from './registry';

export type { PlanBlock };

/**
 * Day plans (spec §15.3, Task 8.0h): `plan_day(blocks)`, and each agent's plan. A block is a span of the island clock, a
 * named place and an activity, which is a group of the tool catalogue (Task 7.1). The tool is there only with Smarter
 * agents on and day plans ticked (Ruling IL), and the same for every agent; the plan is private.
 */
export const DAY_PLAN = Object.freeze({ maxBlocks: 8 });

const EPS = 1e-6;
const round3 = (n: number): number => Math.round(n * 1000) / 1000;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** Each agent's day plan, its blocks soonest first. A new plan replaces the old one; a reset clears them all (Ruling IM). */
export class DayPlans {
  private plans: Record<string, PlanBlock[]> = {};

  set(agentId: AgentId, blocks: PlanBlock[]): void { this.plans[agentId] = clone(blocks); }

  of(agentId: AgentId): PlanBlock[] { return this.plans[agentId] ?? []; }

  /** The block of the agent's plan that is on at `t` (island seconds), or null: before, between and after its blocks. */
  now(agentId: AgentId, t: number): PlanBlock | null {
    return this.of(agentId).find((b) => b.start <= t + EPS && t < b.end - EPS) ?? null;
  }

  clear(): void { this.plans = {}; }

  serialize(): Record<string, PlanBlock[]> { return clone(this.plans); }

  restore(s: unknown): void { this.plans = s && typeof s === 'object' ? clone(s as Record<string, PlanBlock[]>) : {}; }
}

const labelOf = (g: ToolGroup): string => TOOL_GROUPS.find((x) => x.id === g)?.label ?? g;

/** A block in words, as the agent reads it: "09:00–11:00, Food and survival, at the pier". */
export const blockWords = (b: Pick<PlanBlock, 'from' | 'to' | 'group' | 'place'>): string => `${b.from}–${b.to}, ${labelOf(b.group)}, at the ${b.place}`;

/** The observation's line for the block that is on (spec §15.3), under TO-DO. */
export const planLine = (b: PlanBlock): string => `NOW (your plan): ${blockWords(b)}`;

/** The activities an agent with these tools can plan: the catalogue's groups it has a tool in, in the Tools step's order. */
function activities(has: (tool: string) => boolean): { id: ToolGroup; label: string }[] {
  const names = Object.keys(TOOL_CATALOGUE);
  return TOOL_GROUPS.filter((g) => names.some((n) => TOOL_CATALOGUE[n].group === g.id && has(n)));
}

/**
 * The example's place: one every island has (Classic, Full and Big alike), so the example is never refused for its place
 * (Ruling JK).
 */
const EXAMPLE_PLACE = 'meadow';

/**
 * The manual line for an agent with these activities (Ruling JK): its example plans food when the agent has a tool for it,
 * else moving about (always there: go_to, wait and stop are locked), so the example is never refused for its group.
 */
function planText(groups: { id: ToolGroup; label: string }[]): string {
  const example = (groups.find((g) => g.id === 'food') ?? groups.find((g) => g.id === 'move') ?? groups[0]).label;
  return `A new plan replaces the old one. Each block is like {"from": "09:00", "to": "11:00", "place": "${EXAMPLE_PLACE}", "group": "${example}"}: `
    + `island clock times, a named place and an activity: ${groups.map((g) => g.label).join(', ')}. While a block is on, your observation shows it.`;
}

const BAD_TIME = 'use times like 09:00 and 11:00.';

/** "9:05" → minutes of the day and "09:05"; null for anything else. */
function clockTime(raw: unknown): { min: number; text: string } | null {
  const m = typeof raw === 'string' ? /^(\d{1,2}):(\d{2})$/.exec(raw.trim()) : null;
  if (!m) return null;
  const [hh, mm] = [Number(m[1]), Number(m[2])];
  if (hh > 23 || mm > 59) return null;
  return { min: hh * 60 + mm, text: `${String(hh).padStart(2, '0')}:${m[2]}` };
}

/**
 * A block's start: the first time the clock shows `from` whose block is not over yet. One on now stays today, one already
 * over is tomorrow's, and one past midnight ends the next day.
 */
function anchored(ctx: ToolContext, fromMin: number, toMin: number): { start: number; end: number } {
  const clock = ctx.world.clock;
  const length = (((toMin - fromMin + 1440) % 1440) / 1440) * clock.dayLengthSec;
  const today = clock.dayNumber();
  for (const day of [today - 1, today, today + 1]) {
    const start = clock.tAt(day, Math.floor(fromMin / 60), fromMin % 60);
    if (start + length > ctx.world.t + EPS) return { start: round3(start), end: round3(start + length) };
  }
  const start = clock.tAt(today + 1, Math.floor(fromMin / 60), fromMin % 60);
  return { start: round3(start), end: round3(start + length) };
}

/** One block as given, read; or why it can't be, with its number. */
function readBlock(ctx: ToolContext, raw: unknown, i: number, groups: { id: ToolGroup; label: string }[]): PlanBlock | string {
  const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  if (!b || [b.from, b.to, b.place, b.group].some((v) => typeof v !== 'string')) return `Block ${i} needs from, to, place and group.`;
  const from = clockTime(b.from);
  const to = clockTime(b.to);
  if (!from || !to) return `Block ${i}: ${BAD_TIME}`;
  if (from.min === to.min) return `Block ${i} starts and ends at the same time.`;
  const target = ctx.world.resolveTarget(String(b.place), ctx.agent.pos);
  if (target.kind !== 'place') {
    return `Block ${i}: I don't know "${quoted(String(b.place))}". Known places: ${ctx.world.places.map((p) => p.name).join(', ')}.`;
  }
  const word = String(b.group).trim().toLowerCase();
  const group = groups.find((g) => g.label.toLowerCase() === word || g.id === word);
  if (!group) return `Block ${i}: "${quoted(String(b.group))}" is not an activity. Use one of: ${groups.map((g) => g.label).join(', ')}.`;
  const { place } = target;
  return {
    from: from.text, to: to.text, place: place.name, group: group.id, ...anchored(ctx, from.min, to.min),
    center: { x: place.center.x, y: place.center.y }, within: place.radius + ATTEND_MARGIN,
  };
}

function planDay(ctx: ToolContext, args: Record<string, unknown>, tools?: ToolDef[]): ToolResult {
  const plans = ctx.sys.dayPlans;
  if (!plans) return { ok: false, message: "That didn't work." };
  const given = args.blocks as unknown[];
  if (given.length === 0) return { ok: false, message: 'Plan at least one block.' };
  if (given.length > DAY_PLAN.maxBlocks) return { ok: false, message: `A plan has at most ${DAY_PLAN.maxBlocks} blocks.` };
  const has = tools ? (n: string) => tools.some((t) => t.name === n) : () => true;
  const groups = activities(has);
  const blocks: { block: PlanBlock; i: number }[] = [];
  for (const [k, raw] of given.entries()) {
    const read = readBlock(ctx, raw, k + 1, groups);
    if (typeof read === 'string') return { ok: false, message: read };
    blocks.push({ block: read, i: k + 1 });
  }
  blocks.sort((a, b) => a.block.start - b.block.start);
  for (let k = 1; k < blocks.length; k++) {
    const [a, b] = [blocks[k - 1], blocks[k]];
    if (b.block.start < a.block.end - EPS) return { ok: false, message: `Blocks ${Math.min(a.i, b.i)} and ${Math.max(a.i, b.i)} overlap.` };
  }
  const plan = blocks.map((x) => x.block);
  plans.set(ctx.agent.id, plan);
  ctx.emit({ type: 'day_plan', agentId: ctx.agent.id, blocks: plan.map((b) => ({ ...b, center: { ...b.center } })) });
  return { ok: true, message: `Your day plan: ${plan.map(blockWords).join('; ')}.` };
}

/** A block's field: words, always given; the line's example shows each (Task 4.12), so it has no words of its own. */
const field = { type: 'string' as const, required: true, description: '' };

export const DAY_PLAN_TOOLS: ToolDef[] = [
  {
    name: 'plan_day', stage: 8, kind: 'instant', category: 'writing',
    available: (run) => smarterOn(run.world, 'dayPlans'),
    params: {
      blocks: {
        type: 'array', required: true, maxItems: DAY_PLAN.maxBlocks, description: `Up to ${DAY_PLAN.maxBlocks} blocks.`,
        items: { from: field, to: field, place: field, group: field },
      },
    },
    description: planText(TOOL_GROUPS),
    describe: (has) => planText(activities(has)),
    run: planDay,
  },
];
