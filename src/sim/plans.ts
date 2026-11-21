import type { AgentId } from '../shared/config';
import type { RunEventBody } from '../shared/events';
import { dist2 } from '../shared/geometry';
import { AT_PLACE_MARGIN } from '../shared/rules';
import type { XY } from '../shared/geometry';
import { quoted } from './hearing';
import { oneLine } from './observe';
import { agoWords } from './people';
import type { World } from './world';

export const TODO_MAX_OPEN = 10;
export const TODO_TEXT_MAX = 120;
/** Agents this close to an event's place are told when it starts. */
export const EVENT_NOTICE_RANGE = 15;
/** Being this far outside the place's radius still counts as being there. */
export const ATTEND_MARGIN = AT_PLACE_MARGIN;
/** Island seconds after the start during which being there counts (30 island minutes). */
export const ATTEND_WINDOW_MIN = 30;
/** Island hours before an event starts that its creator, invitees and those coming are reminded (Task 4.8). */
export const REMIND_BEFORE_H = 1;
/** The most events UPCOMING shows, the soonest first, of those starting within UPCOMING_DAYS island days (Task 4.8). */
export const UPCOMING_MAX = 3;
const UPCOMING_DAYS = 2;

interface Todo { text: string; done: boolean }

export interface CalendarEvent {
  id: string;                 // event#n
  title: string;              // one line, no double quotes
  creator: AgentId;
  place: string;              // the place's name
  center: XY;
  radius: number;
  at: number;                 // island seconds when it starts
  invitees: AgentId[];
  started: boolean;
  closed: boolean;            // the attendance window is over and `attended` was emitted
  attendees: AgentId[];
  /** Kept through a reset: its creator lived another life, so it is not told personally when it starts (Ruling BL). */
  pastLife?: boolean;
  /**
   * Who knows of it (Task 4.8, Ruling LI P12): its creator, those invited, those coming and those who read it on the board,
   * in the order they learned of it. Its UPCOMING line shows to them; the start event logs who knew.
   */
  knows: AgentId[];
  /** Who said they're coming (join_event), in that order. */
  going: AgentId[];
  /** Its reminder an hour before was sent, or wasn't needed (made less than an hour ahead). */
  reminded: boolean;
  /** Who invited each invitee, when not its creator (anyone may invite to any event): missing is its creator. */
  invitedBy?: Partial<Record<AgentId, AgentId>>;
}

interface PlansState { todos: Record<string, Todo[]>; events: CalendarEvent[]; nextEvent: number; pending: Record<string, string[]> }

/** Every agent's private to-dos, and the island's calendar. */
export class Plans {
  private todoLists: Record<string, Todo[]> = {};
  private list: CalendarEvent[] = [];
  private nextEvent = 1;
  private pending: Record<string, string[]> = {};

  /** The agent's open to-dos, oldest first. */
  todos(agentId: AgentId): string[] {
    return (this.todoLists[agentId] ?? []).filter((t) => !t.done).map((t) => t.text);
  }

  /** Adds an open to-do; null when the agent already has the maximum open. */
  addTodo(agentId: AgentId, text: string): number | null {
    const mine = (this.todoLists[agentId] ??= []);
    if (this.todos(agentId).length >= TODO_MAX_OPEN) return null;
    mine.push({ text, done: false });
    return this.todos(agentId).length;
  }

  /** Ticks off the n-th open to-do (1-based); returns its text, or null when there is no such number. */
  doneTodo(agentId: AgentId, n: number): string | null {
    const open = (this.todoLists[agentId] ?? []).filter((t) => !t.done);
    const todo = Number.isInteger(n) ? open[n - 1] : undefined;
    if (!todo) return null;
    todo.done = true;
    return todo.text;
  }

  events(): CalendarEvent[] { return this.list; }

  findEvent(id: string): CalendarEvent | undefined { return this.list.find((e) => e.id === id); }

  /**
   * A new event its creator knows of. One made less than REMIND_BEFORE_H island hours ahead of `w`'s time needs no
   * reminder: it is marked reminded already.
   */
  createEvent(creator: AgentId, title: string, place: { name: string; center: XY; radius: number }, at: number, w: World): CalendarEvent {
    const e: CalendarEvent = {
      id: `event#${this.nextEvent++}`, title, creator, place: place.name, center: { x: place.center.x, y: place.center.y },
      radius: place.radius, at, invitees: [], started: false, closed: false, attendees: [],
      knows: [creator], going: [], reminded: at - remindLead(w) <= w.t,
    };
    this.list.push(e);
    return e;
  }

  /** Adds the invitee, who now knows of it, and queues their invitation line. `by`: who invites, its creator when left out. False when they are already invited. */
  invite(event: CalendarEvent, invitee: AgentId, line: string, by: AgentId = event.creator): boolean {
    if (event.invitees.includes(invitee)) return false;
    event.invitees.push(invitee);
    if (by !== event.creator) (event.invitedBy ??= {})[invitee] = by;
    this.know(event.id, invitee);
    this.tell(invitee, line);
    return true;
  }

  /** The agent knows of the event (Task 4.8): it was invited, said it's coming or read it on the board. */
  know(eventId: string, id: AgentId): void {
    const e = this.findEvent(eventId);
    if (e && !e.knows.includes(id)) e.knows.push(id);
  }

  /** The agent says it's coming (join_event), and so knows of it. False when it already said so. */
  join(e: CalendarEvent, id: AgentId): boolean {
    if (e.going.includes(id)) return false;
    e.going.push(id);
    this.know(e.id, id);
    return true;
  }

  /**
   * The agent's UPCOMING lines (Task 4.8), the soonest first, at most UPCOMING_MAX: the events it knows of (or made, in
   * this life) that are not over, starting within UPCOMING_DAYS island days or started already. Each says when, whose it
   * is to the viewer, and who is coming, in the order they said so ("you" for the viewer). Read only: nothing is news.
   */
  upcomingLines(w: World, viewer: AgentId, nameOf: (id: AgentId) => string): string[] {
    const clock = w.clock;
    const until = w.t + UPCOMING_DAYS * clock.dayLengthSec;
    const midnight = (n: number): number => clock.tAt(clock.dayNumber() + n, 0, 0);
    const mine = (e: CalendarEvent): boolean => e.creator === viewer && !e.pastLife;
    const when = (e: CalendarEvent): string => {
      if (e.started) return `started ${agoWords(w.t - e.at, clock.dayLengthSec / 24)}`;
      const hhmm = clock.label(e.at).slice(-5);
      return e.at < midnight(1) ? `today ${hhmm}` : e.at < midnight(2) ? `tomorrow ${hhmm}` : clock.label(e.at);
    };
    const how = (e: CalendarEvent): string => {
      if (mine(e)) return 'you made it';
      const creator = quoted(nameOf(e.creator));
      return e.invitees.includes(viewer) ? `${quoted(nameOf(e.invitedBy?.[viewer] ?? e.creator))} invited you` : `${creator}'s event`;
    };
    const coming = (e: CalendarEvent): string =>
      (e.going.length ? `; coming: ${e.going.map((id) => (id === viewer ? 'you' : quoted(nameOf(id)))).join(', ')}` : '');
    return this.list
      .filter((e) => (e.knows.includes(viewer) || mine(e)) && !e.closed && (e.started || e.at <= until))
      .sort((a, b) => a.at - b.at)
      .slice(0, UPCOMING_MAX)
      .map((e) => `${e.id} '${quoted(e.title)}' at the ${quoted(e.place)}, ${when(e)} (${how(e)}${coming(e)})`);
  }

  /**
   * Runs once per tick: reminds of events an hour ahead, starts events whose time has come, tracks who is there, and
   * closes the attendance window. Returns the reminder and start lines it handed out, per agent (they also wait in `take`).
   */
  step(w: World, emit: (e: RunEventBody) => void): Map<AgentId, string[]> {
    const out = new Map<AgentId, string[]>();
    for (const e of this.list) {
      if (e.closed) continue;
      if (!e.reminded && w.t >= e.at - remindLead(w)) {
        e.reminded = true;
        if (w.t < e.at) this.remind(w, e, out);              // one already starting has its start line instead
      }
      if (w.t < e.at) continue;
      // How near counts as there: the one rule for who came, said on the start and the end so the report stays by it too.
      const within = e.radius + ATTEND_MARGIN;
      const facts = { eventId: e.id, title: e.title, place: e.place, at: e.at, center: { x: e.center.x, y: e.center.y }, within };
      if (!e.started) {
        e.started = true;
        const line = `The '${quoted(e.title)}' event at the ${quoted(e.place)} starts now.`;
        for (const a of w.agents.values()) {
          const involved = (e.creator === a.id && !e.pastLife) || e.invitees.includes(a.id) || dist2(a.pos, e.center) <= EVENT_NOTICE_RANGE;
          if (a.alive && involved) this.tell(a.id, line, out);
        }
        emit({ type: 'calendar', agentId: e.creator, action: 'start', ...facts, invitees: [...e.invitees], knew: [...e.knows] });
      }
      for (const a of w.agents.values()) {
        if (a.alive && !e.attendees.includes(a.id) && dist2(a.pos, e.center) <= within) e.attendees.push(a.id);
      }
      if (w.t - e.at >= (ATTEND_WINDOW_MIN / 1440) * w.clock.dayLengthSec - 1e-9) {
        e.closed = true;
        emit({ type: 'calendar', agentId: e.creator, action: 'attended', ...facts, invitees: [...e.attendees] });
      }
    }
    return out;
  }

  /**
   * An event is under way where `at` is (Task 4.10, fun): one that has started and not closed, `at` within its place by
   * the attendance rule (its radius plus ATTEND_MARGIN).
   */
  underWayAt(at: XY): boolean {
    return this.list.some((e) => e.started && !e.closed && dist2(at, e.center) <= e.radius + ATTEND_MARGIN);
  }

  /** The agent's pending lines (invitations, reminders, start notices), which are then cleared. */
  take(agentId: AgentId): string[] {
    const lines = this.pending[agentId] ?? [];
    delete this.pending[agentId];
    return lines;
  }

  /** Lines wait for the agent (Task 2.4: something happened to it), without taking them. */
  has(agentId: AgentId): boolean {
    return (this.pending[agentId]?.length ?? 0) > 0;
  }

  /** Forgets one agent's to-dos and pending lines (a reset). Events stay: they belong to the island. */
  clearAgent(agentId: AgentId): void {
    delete this.todoLists[agentId];
    delete this.pending[agentId];
  }

  /**
   * A reset, for the calendar: on a new island it is empty. On a kept island events stay public (they are
   * on the board), but their invitee lists go, with who knew and who was coming (Task 4.8), and their creator is not
   * told personally (Ruling BL); agents nearby still hear them start. Ids keep counting.
   */
  newLife(islandKept: boolean): void {
    if (!islandKept) this.list = [];
    for (const e of this.list) {
      e.invitees = [];
      delete e.invitedBy;
      e.knows = [];
      e.going = [];
      e.pastLife = true;
    }
  }

  serialize(): PlansState {
    return JSON.parse(JSON.stringify({ todos: this.todoLists, events: this.list, nextEvent: this.nextEvent, pending: this.pending })) as PlansState;
  }

  /** A save from before Task 4.8 has events without who knows, who is coming and the reminder: none, and not reminded. */
  restore(s: unknown): void {
    const p = JSON.parse(JSON.stringify(s)) as PlansState;
    this.todoLists = p.todos;
    this.list = p.events.map((e) => ({ ...e, knows: e.knows ?? [], going: e.going ?? [], reminded: e.reminded ?? false }));
    this.nextEvent = p.nextEvent;
    this.pending = p.pending;
  }

  /**
   * The reminder an hour before (Task 4.8): to its creator (not from a past life, Ruling BL), its invitees and those coming.
   * It names the start time rather than "in an hour", so it is still true when read late, as by a sleeper (review m2).
   */
  private remind(w: World, e: CalendarEvent, out: Map<AgentId, string[]>): void {
    const line = `The '${quoted(e.title)}' event at the ${quoted(e.place)} starts at ${w.clock.label(e.at).slice(-5)}.`;
    for (const a of w.agents.values()) {
      const told = (e.creator === a.id && !e.pastLife) || e.invitees.includes(a.id) || e.going.includes(a.id);
      if (a.alive && told) this.tell(a.id, line, out);
    }
  }

  /** Queues a line for the agent; `out`, a step's map of the lines it handed out, gets it too. */
  private tell(agentId: AgentId, line: string, out?: Map<AgentId, string[]>): void {
    const one = oneLine(line);
    (this.pending[agentId] ??= []).push(one);
    out?.set(agentId, [...(out.get(agentId) ?? []), one]);
  }
}

/** Island seconds before an event that its reminder comes (REMIND_BEFORE_H island hours). */
const remindLead = (w: World): number => (REMIND_BEFORE_H * w.clock.dayLengthSec) / 24;
