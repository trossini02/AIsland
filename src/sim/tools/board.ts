import type { AgentId } from '../../shared/config';
import type { WorldObject } from '../../shared/entities';
import { dist2 } from '../../shared/geometry';
import { quoted } from '../hearing';
import type { Notice } from '../noticeBoard';
import { oneLine } from '../observe';
import { walkUpTo } from './hands';
import { objectLabel } from './look';
import type { ToolContext, ToolDef, ToolResult } from './registry';

export const BOARD_READ_RANGE = 8;
/** How close to the board an agent must be to pin a notice, or tear one down. */
export const POST_REACH = 2;
const TEXT_MAX = 280;
const WORD_MAX = 20;
const LIST_MAX = 20;

const available = (run: { world: { island: string }; agents: unknown[] }) => run.world.island !== 'classic' && run.agents.length > 1;

/** The nearest board object, with its distance. */
export function nearestBoard(ctx: ToolContext): { board: WorldObject; d: number } | null {
  let best: { board: WorldObject; d: number } | null = null;
  for (const o of ctx.world.objects.values()) {
    if (o.kind !== 'notice_board') continue;
    const d = dist2(ctx.agent.pos, o.pos);
    if (!best || d < best.d) best = { board: o, d };
  }
  return best;
}

const nameOf = (ctx: ToolContext, id: AgentId): string => oneLine(ctx.world.agents.get(id)?.name ?? id);

function describe(ctx: ToolContext, n: Notice): string {
  const reacts = n.reactions.length ? ` [reactions: ${n.reactions.map((r) => `${nameOf(ctx, r.agentId)}: ${quoted(r.word)}`).join(', ')}]` : '';
  return `${n.id} by ${nameOf(ctx, n.author)} (${ctx.world.clock.label(n.t)}): "${quoted(n.text)}"${reacts}`;
}

function pin(ctx: ToolContext, text: string): ToolResult {
  const board = ctx.sys.board;
  if (!board) return { ok: false, message: "That didn't work." };
  const n = board.post(ctx.agent.id, text, ctx.world.t);
  ctx.emit({ type: 'notice', agentId: ctx.agent.id, action: 'post', noticeId: n.id, text: n.text });
  return { ok: true, message: `You pinned your notice on the board (${n.id}).` };
}

function postNotice(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const text = String(args.text ?? '').trim();
  if (!text) return { ok: false, message: 'Write something to post.' };
  if (text.length > TEXT_MAX) return { ok: false, message: `That is too long: at most ${TEXT_MAX} characters.` };
  const near = nearestBoard(ctx);
  if (!near) return { ok: false, message: 'There is no notice board on this island.' };
  if (near.d <= POST_REACH) return pin(ctx, text);

  return walkUpTo(ctx, near.board.pos, 'the notice board', POST_REACH, () => pin(ctx, text), "You can't find a way to the notice board from here.");
}

/** Names the board by its id, so a sign beside the agent isn't taken for it (7.10B). */
function tooFar(near: { board: WorldObject; d: number }): ToolResult {
  return { ok: false, message: `The ${objectLabel(near.board)} is too far away (${Math.round(near.d)} m); get within ${BOARD_READ_RANGE} m of it first.` };
}

function readBoard(ctx: ToolContext): ToolResult {
  const near = nearestBoard(ctx);
  if (!near) return { ok: false, message: 'There is no notice board on this island.' };
  if (near.d > BOARD_READ_RANGE) return tooFar(near);
  const board = ctx.sys.board;
  if (!board) return { ok: false, message: "That didn't work." };
  const notices = board.list();
  board.markRead(ctx.agent.id);
  if (!notices.length) return { ok: true, message: 'The board has no notices.' };
  const shown = notices.slice(0, LIST_MAX);
  for (const n of shown) if (n.eventId) ctx.sys.plans?.know(n.eventId, ctx.agent.id);   // its UPCOMING line from now on (Task 4.8)
  return { ok: true, message: shown.map((n) => describe(ctx, n)).join('\n') };
}

function react(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const word = oneLine(String(args.word ?? ''));
  if (!word) return { ok: false, message: 'Say what your reaction is.' };
  if (word.length > WORD_MAX) return { ok: false, message: `That is too long: at most ${WORD_MAX} characters.` };
  const near = nearestBoard(ctx);
  if (!near) return { ok: false, message: 'There is no notice board on this island.' };
  if (near.d > BOARD_READ_RANGE) return tooFar(near);
  const id = `notice#${oneLine(String(args.post ?? '')).replace(/^notice#/i, '')}`;
  const n = ctx.sys.board?.react(id, ctx.agent.id, word);
  if (!n) return { ok: false, message: `There is no notice "${quoted(String(args.post ?? ''))}" on the board.` };
  ctx.emit({ type: 'notice', agentId: ctx.agent.id, action: 'react', noticeId: n.id, text: word });
  return { ok: true, message: `You reacted to ${n.id} with "${quoted(word)}".` };
}

export const BOARD_TOOLS: ToolDef[] = [
  {
    name: 'post_notice', stage: 2, kind: 'activity', category: 'writing', available,
    params: { text: { type: 'string', required: true, description: `At most ${TEXT_MAX} characters.` } },
    description: 'Pin it on the notice board for all to read; walks there first.',
    run: postNotice,
  },
  {
    name: 'read_board', stage: 2, kind: 'instant', category: 'writing', available, params: {},
    description: `Read the notices on the board, newest first; you must be within ${BOARD_READ_RANGE} m.`,
    run: readBoard,
  },
  {
    name: 'react', stage: 2, kind: 'instant', category: 'writing', available,
    params: {
      post: { type: 'string', required: true, description: 'Like notice#3.' },
      word: { type: 'string', required: true, description: `A word or two, at most ${WORD_MAX} characters.` },
    },
    description: `You must be within ${BOARD_READ_RANGE} m of the board.`,
    run: react,
  },
];
