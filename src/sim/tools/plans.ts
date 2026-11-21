import { quoted } from '../hearing';
import { type CalendarEvent, type Plans, TODO_MAX_OPEN, TODO_TEXT_MAX } from '../plans';
import { agentCalled } from '../sight';
import { AGENT_PARAM } from './params';
import { hasTool, type ToolContext, type ToolDef, type ToolResult } from './registry';

const TITLE_MAX = 60;
const BAD_TIME = 'Use a time like 18:30 or Day 2, 09:00.';
const norm = (s: string) => s.trim().toLowerCase();

const todoAvailable = (run: { world: { island: string }; agents: unknown[] }) => run.world.island !== 'classic' || run.agents.length > 1;
const calendarAvailable = (run: { agents: unknown[] }) => run.agents.length > 1;

function plansOf(ctx: ToolContext) { return ctx.sys.plans; }

function addTodo(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const text = quoted(String(args.text ?? ''));
  if (!text) return { ok: false, message: 'Write what you want to do.' };
  if (text.length > TODO_TEXT_MAX) return { ok: false, message: `That is too long: at most ${TODO_TEXT_MAX} characters.` };
  const n = plansOf(ctx)?.addTodo(ctx.agent.id, text);
  if (n === undefined) return { ok: false, message: "That didn't work." };
  if (n === null) return { ok: false, message: `You already have ${TODO_MAX_OPEN} open to-dos; finish one first.` };
  ctx.emit({ type: 'todo', agentId: ctx.agent.id, action: 'add', text });
  return { ok: true, message: `Added to-do ${n}: "${text}".` };
}

function doneTodo(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const n = Number(args.n);
  const text = plansOf(ctx)?.doneTodo(ctx.agent.id, n);
  if (text === undefined) return { ok: false, message: "That didn't work." };
  if (text === null) return { ok: false, message: `You have no to-do number ${n}.` };
  ctx.emit({ type: 'todo', agentId: ctx.agent.id, action: 'done', text });
  return { ok: true, message: `Done: "${text}".` };
}

function listTodos(ctx: ToolContext): ToolResult {
  const open = plansOf(ctx)?.todos(ctx.agent.id) ?? [];
  if (!open.length) return { ok: true, message: 'You have no open to-dos.' };
  return { ok: true, message: open.map((t, i) => `${i + 1}. ${t}`).join('\n') };
}

/** "18:30" is the next time the clock shows that; "Day 2, 09:00" is that exact moment. Null when the text is neither. */
function parseTime(ctx: ToolContext, raw: string): { t: number } | { error: string } | null {
  const clock = ctx.world.clock;
  const text = raw.trim();
  const plain = /^(\d{1,2}):(\d{2})$/.exec(text);
  const dayed = /^day\s+(\d+)\s*,?\s*(\d{1,2}):(\d{2})$/i.exec(text);
  const m = plain ?? dayed;
  if (!m) return null;
  const [day, hh, mm] = dayed ? [Number(m[1]), Number(m[2]), Number(m[3])] : [clock.dayNumber(), Number(m[1]), Number(m[2])];
  if (hh > 23 || mm > 59 || day < 1) return null;
  let t = clock.tAt(day, hh, mm);
  if (plain && t <= ctx.world.t) t = clock.tAt(day + 1, hh, mm);
  if (t <= ctx.world.t) return { error: 'That time has already passed.' };
  return { t };
}

const when = (ctx: ToolContext, t: number): string => ctx.world.clock.label(t).replace(', ', ' ');

function createEvent(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const plans = plansOf(ctx);
  if (!plans) return { ok: false, message: "That didn't work." };
  const title = quoted(String(args.title ?? ''));
  if (!title) return { ok: false, message: 'Give the event a title.' };
  if (title.length > TITLE_MAX) return { ok: false, message: `That title is too long: at most ${TITLE_MAX} characters.` };
  const time = parseTime(ctx, String(args.time ?? ''));
  if (!time) return { ok: false, message: BAD_TIME };
  if ('error' in time) return { ok: false, message: time.error };

  const target = ctx.world.resolveTarget(String(args.place ?? ''), ctx.agent.pos);
  if (target.kind === 'error') return { ok: false, message: target.message };
  if (target.kind !== 'place') {
    return { ok: false, message: `I don't know "${quoted(String(args.place))}". Known places: ${ctx.world.places.map((p) => p.name).join(', ')}.` };
  }
  const { place } = target;
  const e = plans.createEvent(ctx.agent.id, title, { name: place.name, center: place.center, radius: place.radius }, time.t, ctx.world);
  ctx.emit({ type: 'calendar', agentId: ctx.agent.id, action: 'create', eventId: e.id, title: e.title, place: e.place, at: e.at, invitees: [] });
  const hasBoard = [...ctx.world.objects.values()].some((o) => o.kind === 'notice_board');
  if (hasBoard && ctx.sys.board) {
    // The notice names its event, so reading it makes the reader know of the event (Task 4.8).
    ctx.sys.board.post(ctx.agent.id, `Event ${e.id}: '${e.title}' at the ${e.place}, ${when(ctx, e.at)}.`, ctx.world.t, true, e.id);
  }
  const invite = hasTool(ctx, 'invite') ? ' Use invite to ask others.' : '';      // Ruling GB
  return { ok: true, message: `You made the event ${e.id}: '${e.title}' at the ${e.place}, ${when(ctx, e.at)}.${invite}` };
}

/**
 * An event by its id ("event#2" or "2") or else by its title, the newest open one first: a turn that makes an
 * event can invite to it before the agent has seen the new id.
 */
function eventFor(plans: Plans, raw: string): CalendarEvent | undefined {
  const text = raw.trim();
  const byId = plans.findEvent(`event#${text.replace(/^event#/i, '')}`);
  if (byId) return byId;
  const titled = plans.events().filter((e) => norm(e.title) === norm(quoted(text))).reverse();
  return titled.find((e) => !e.closed) ?? titled[0];
}

function invite(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const plans = plansOf(ctx);
  if (!plans) return { ok: false, message: "That didn't work." };
  const e = eventFor(plans, String(args.event ?? ''));
  if (!e) return { ok: false, message: `There is no event "${quoted(String(args.event ?? ''))}".` };
  const name = String(args.agent ?? '');
  const who = agentCalled(ctx.world, name, (a) => a.id !== ctx.agent.id && a.alive);   // named in the abstract: hiding or not (Ruling GI)
  if (!who) return { ok: false, message: `There's nobody called ${quoted(name)} to invite.` };
  if (e.closed) return { ok: false, message: 'That event is over.' };
  const line = `${ctx.agent.name} invited you to '${e.title}' at the ${e.place}, ${when(ctx, e.at)}.`;
  if (!plans.invite(e, who.id, line, ctx.agent.id)) return { ok: false, message: `${who.name} is already invited.` };
  ctx.emit({ type: 'calendar', agentId: ctx.agent.id, action: 'invite', eventId: e.id, title: e.title, place: e.place, at: e.at, invitees: [who.id] });
  return { ok: true, message: `You invited ${who.name} to '${e.title}'.` };
}

/** join_event (Task 4.8): says the agent is coming. For good: there is no taking it back, and never to its own event (Ruling LI P12). */
function joinEvent(ctx: ToolContext, args: Record<string, unknown>): ToolResult {
  const plans = plansOf(ctx);
  if (!plans) return { ok: false, message: "That didn't work." };
  const raw = String(args.event ?? '');
  const e = eventFor(plans, raw);
  if (!e) return { ok: false, message: `There is no event "${quoted(raw)}".` };
  if (e.closed) return { ok: false, message: 'That event is over.' };
  if (e.creator === ctx.agent.id) return { ok: false, message: "It's your own event." };
  if (!plans.join(e, ctx.agent.id)) return { ok: false, message: `You already said you're coming to '${e.title}'.` };
  ctx.emit({ type: 'calendar', agentId: ctx.agent.id, action: 'join', eventId: e.id, title: e.title, place: e.place, at: e.at, invitees: [ctx.agent.id] });
  return { ok: true, message: `You said you're coming to '${e.title}' at the ${e.place}, ${when(ctx, e.at)}.` };
}

// create_event's manual line; the sentence about inviting is there only while the run has invite (Ruling GB).
const EVENT_TEXT = 'Put an event on the island calendar.';
const EVENT_INVITE_TEXT = 'Invitees are told when it starts.';

export const PLAN_TOOLS: ToolDef[] = [
  {
    name: 'add_todo', stage: 2, kind: 'instant', category: 'writing', available: todoAvailable,
    params: { text: { type: 'string', required: true, description: `At most ${TODO_TEXT_MAX} characters.` } },
    description: `Add to your private to-do list (at most ${TODO_MAX_OPEN} open).`,
    run: addTodo,
  },
  {
    name: 'done_todo', stage: 2, kind: 'instant', category: 'writing', available: todoAvailable,
    params: { n: { type: 'number', required: true, min: 1, description: 'Its number in your TO-DO list.' } },
    description: 'Tick off an open to-do.',
    run: doneTodo,
  },
  {
    name: 'list_todos', stage: 2, kind: 'instant', category: 'writing', available: todoAvailable, params: {},
    description: 'List your open to-dos with their numbers.',
    run: listTodos,
  },
  {
    name: 'create_event', stage: 2, kind: 'instant', category: 'talking', available: calendarAvailable,
    params: {
      title: { type: 'string', required: true, description: `At most ${TITLE_MAX} characters.` },
      place: { type: 'string', required: true, description: 'A place, like the lake.' },
      time: { type: 'string', required: true, description: 'Island time: 18:30 (today, or tomorrow if passed) or Day 2, 09:00.' },
    },
    description: `${EVENT_TEXT} ${EVENT_INVITE_TEXT}`,
    describe: (has) => (has('invite') ? `${EVENT_TEXT} ${EVENT_INVITE_TEXT}` : EVENT_TEXT),
    run: createEvent,
  },
  {
    name: 'invite', stage: 2, kind: 'instant', category: 'talking', available: calendarAvailable,
    params: {
      agent: AGENT_PARAM,
      event: { type: 'string', required: true, description: 'Like event#2, or its title.' },
    },
    description: "They're told wherever they are.",
    run: invite,
  },
  {
    name: 'join_event', stage: 7, kind: 'instant', category: 'talking', available: calendarAvailable,
    sinceRules: 4,                                               // Stage 4's rules (Ruling MY): older runs never had it (R-OF8)
    params: { event: { type: 'string', required: true, description: 'Like event#2, or its title.' } },
    description: "Say you're coming. Everyone who knows of the event sees who is coming.",
    run: joinEvent,
  },
];
