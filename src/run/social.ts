import { ANSWER_MAX, DAYS_HERE } from '../agents/interview';
import type { AgentId, RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { dist2 } from '../shared/geometry';
import {
  LEAD_KINDS, type AgentSocial, type BlindAnswer, type EventTurnout, type Funnel, type Invitation, type LeadKind, type SocialReport, type WebPoint,
} from '../shared/report';
import { SimClock } from '../sim/clock';
import { Rng } from '../sim/rng';
import { cleanEvents, type Conversation } from './highlights';
import { nearPlaceIn, standingAt } from './interview';

/**
 * The social measures (spec §15.2, Task 8.0g): event turnout, talk that leads somewhere, the social web, and the blind
 * card's answers. Everything comes from the logged events, never from the words said (the blind card shows the owner an
 * agent's own answer, but nothing is counted from it), and none of it costs a call. The events must be clean (cleanEvents).
 */

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;

/** Island seconds closer than this are the same moment (float drift in the clock's times). */
const EPS = 1e-6;
/** What every agent's name and model id becomes on the blind card (Ruling IG). */
export const BLIND_HIDDEN = '[someone]';
/** A no-show is busy when it did anything but stand still while the event was on. */
const IDLE_CATEGORY = 'idle';

/** One island hour in run seconds (Ruling I): a 24th of the day length. */
const islandHour = (cfg: Pick<RunConfig, 'dayLengthMinutes'>): number => (cfg.dayLengthMinutes * 60) / 24;

/** Each agent's decisions in time order: where it was is read from their YOU lines, only when an event needs it. */
function decisionsBy(evs: readonly RunEvent[]): Map<AgentId, Of<'decision'>[]> {
  const out = new Map<AgentId, Of<'decision'>[]>();
  for (const e of evs) {
    if (e.type !== 'decision') continue;
    const list = out.get(e.agentId);
    if (list) list.push(e); else out.set(e.agentId, [e]);
  }
  return out;
}

/** Whether an observation finds the agent at the event: the yes or no of one moment. */
type There = (observation: string) => boolean;

/**
 * How an event's attendance is read from an agent's YOU lines (Ruling JD): within the calendar's own distance of its
 * centre, the very rule that made its `attended` list. A log from before the calendar said where (no `center`) falls back to
 * the YOU line naming the place.
 */
function thereFor(e: Of<'calendar'>): There {
  const { center, within } = e;
  if (center && within !== undefined) {
    return (o) => { const p = standingAt(o); return p !== null && dist2(p, center) <= within; };
  }
  return (o) => nearPlaceIn(o)?.name === e.place;
}

/**
 * The share of [t0, t1] the agent was there, each decision's moment holding until its next one, and the one before t0
 * carried in (so an event with no decision inside it still has where the agent last was). 0 when it was never seen.
 */
function shareThere(decisions: readonly Of<'decision'>[] | undefined, there: There, t0: number, t1: number): number {
  if (!decisions || t1 <= t0) return 0;
  let first = 0;                                       // the last decision at or before t0, or the first after it
  for (let i = 0; i < decisions.length && decisions[i].t <= t0; i++) first = i;
  let here = 0;
  let cur = false;
  let from = t0;
  for (let i = first; i < decisions.length && decisions[i].t < t1; i++) {
    const d = decisions[i];
    if (d.t > t0) {
      if (cur) here += d.t - from;
      from = d.t;
    }
    cur = there(d.observation);
  }
  if (cur) here += t1 - from;
  return here / (t1 - t0);
}

/** Whether the agent did anything but stand still in [t0, t1]: an action begun or ended in it, or lasting through it. */
function busyIn(actions: readonly Of<'action'>[], agentId: AgentId, t0: number, t1: number): boolean {
  return actions.some((a) => a.agentId === agentId && a.category !== IDLE_CATEGORY && (a.startT ?? a.t) <= t1 && a.t >= t0);
}

/**
 * Every calendar event whose attendance window closed (its `attended` event), in the order they closed (spec §15.2).
 * Invited: everyone an `invite` named for it, apart from its creator, unless a reset (which empties the invitation lists,
 * Ruling BL) came between the invitation and the event's end. Came: the calendar's own attendance (within its distance of
 * the place while the window was open). Stayed: it came and was within that same distance for more than half of the
 * window, by where its YOU lines put it (Ruling JD). A
 * no-show is busy when it did anything but stand still while the event was on, else idle. An event the run never closed
 * (it ended first, or a reset on a new island dropped it) is left out.
 *
 * With `rulesVersion` 4 or later (Task 4.8; older runs keep the turnout they had, R-OF8), each event also gives who knew of
 * it (the start's `knew`, then anyone who said they were coming after it, Ruling NI), who said they were coming (a join
 * wiped by a reset before the end, as an invitation is, doesn't count), who came, invited or not, and who stayed, each
 * without the host (the log's `knew` keeps it). So `going` is never more than `knew`. A start logged before the calendar
 * recorded who knew leaves out `knew` and `going`.
 */
export function eventTurnout(evs: readonly RunEvent[], rulesVersion = 1): EventTurnout[] {
  const decisions = decisionsBy(evs);
  const actions = evs.filter((e): e is Of<'action'> => e.type === 'action');
  const resets = evs.filter((e) => e.type === 'life_started').map((e) => e.t);
  const calendar = evs.filter((e): e is Of<'calendar'> => e.type === 'calendar');
  const out: EventTurnout[] = [];
  for (const closed of calendar.filter((e) => e.action === 'attended')) {
    const { eventId, at, place } = closed;
    const host = calendar.find((e) => e.eventId === eventId && e.action === 'create')?.agentId ?? closed.agentId;
    const end = closed.t;
    const there = thereFor(closed);
    const stays = (agentId: AgentId): boolean => shareThere(decisions.get(agentId), there, at, end) > 0.5;
    /** Who the event's `action` events named, in order, once each, without the host or anyone a later reset wiped. */
    const named = (action: 'invite' | 'join'): AgentId[] => {
      const list: AgentId[] = [];
      for (const e of calendar) {
        if (e.eventId !== eventId || e.action !== action || e.t > end) continue;
        const who = e.invitees[0];
        if (!who || who === host || list.includes(who) || resets.some((r) => r > e.t && r <= end)) continue;
        list.push(who);
      }
      return list;
    };
    const turnout: EventTurnout = {
      eventId, title: closed.title, place, at, end, host,
      invited: named('invite').map((agentId): Invitation => {
        const came = closed.invitees.includes(agentId);
        const stayed = came && stays(agentId);
        return { agentId, came, stayed, noShow: came ? null : busyIn(actions, agentId, at, end) ? 'busy' : 'idle' };
      }),
    };
    if (rulesVersion >= 4) {
      const knew = calendar.find((e) => e.eventId === eventId && e.action === 'start')?.knew;
      const came = closed.invitees.filter((id) => id !== host);
      if (knew) {
        // Who said they'd come knew of it, also when they said so after the start: Knew is never fewer (Ruling NI).
        const going = named('join');
        const atStart = knew.filter((id) => id !== host);
        Object.assign(turnout, { knew: [...atStart, ...going.filter((id) => !atStart.includes(id))], going });
      }
      Object.assign(turnout, { came, stayed: came.filter(stays) });
    }
    out.push(turnout);
  }
  return out;
}

export interface ConversationOutcome {
  a: AgentId; b: AgentId; t0: number; t1: number; lines: number; startedBy: AgentId; endedBy: AgentId;
  /** What it led to, in LEAD_KINDS order; empty when nothing. */
  ledTo: LeadKind[];
}

/** What one event is between two agents, for "leads somewhere": its kind, the pair, and when it counts. */
function leadOf(e: RunEvent): { kind: LeadKind; pairs: [AgentId, AgentId][]; t: number } | null {
  switch (e.type) {
    case 'deal': return e.action === 'accept' ? { kind: 'deal', pairs: [[e.from, e.to]], t: e.t } : null;
    case 'pay': return { kind: 'pay', pairs: [[e.from, e.to]], t: e.t };
    case 'give': return { kind: 'give', pairs: [[e.from, e.to]], t: e.t };
    case 'calendar': {
      if (e.action === 'invite') return e.invitees[0] ? { kind: 'invite', pairs: [[e.agentId, e.invitees[0]]], t: e.t } : null;
      if (e.action !== 'attended') return null;
      // A shared event counts at its start, every two of those who were there.
      const there = e.invitees;
      const pairs: [AgentId, AgentId][] = [];
      for (let i = 0; i < there.length; i++) for (let j = i + 1; j < there.length; j++) pairs.push([there[i], there[j]]);
      return { kind: 'event', pairs, t: e.at };
    }
    default: return null;
  }
}

/**
 * Each conversation (findConversations) with who started and ended it, its length in lines, and what it led to: a deal
 * (accepted), a payment, a gift, an invitation or a shared event (both at it, counted at its start) between the same two
 * within 1 island hour (Ruling I) of its last line, both ends included.
 */
export function conversationOutcomes(evs: readonly RunEvent[], cfg: Pick<RunConfig, 'dayLengthMinutes'>, convs: readonly Conversation[]): ConversationOutcome[] {
  const hour = islandHour(cfg);
  const leads = evs.map(leadOf).filter((l): l is NonNullable<ReturnType<typeof leadOf>> => l !== null);
  return convs.map((c) => {
    const same = ([x, y]: [AgentId, AgentId]) => (x === c.a && y === c.b) || (x === c.b && y === c.a);
    const found = new Set(leads.filter((l) => l.t >= c.t1 && l.t <= c.t1 + hour && l.pairs.some(same)).map((l) => l.kind));
    return { a: c.a, b: c.b, t0: c.t, t1: c.t1, lines: c.lines, startedBy: c.startedBy, endedBy: c.endedBy, ledTo: LEAD_KINDS.filter((k) => found.has(k)) };
  });
}

/**
 * The island's social web (spec §15.2): its density 2·links ÷ (n·(n−1)) at the end of each island day, n the run's
 * agents. A link is a pair who talked both ways (each heard the other; a song is no talk), or traded (an accepted deal),
 * paid or gave either way. Links add up over the run: a day's point counts every link made so far. An island day ends at
 * the island clock's midnight (the clock starts at Day 1, 08:00, so day 1 is 16 island hours long). A last day the run
 * didn't finish ends at `endT`, the run's end, and is `partial`; a run that ends at midnight exactly ends on a full day.
 * None with fewer than two agents, or a run with no time.
 */
export function socialWeb(evs: readonly RunEvent[], cfg: Pick<RunConfig, 'agents' | 'dayLengthMinutes'>, endT: number): WebPoint[] {
  const n = cfg.agents.length;
  const day = cfg.dayLengthMinutes * 60;
  if (n < 2 || endT <= 0) return [];
  const key = (x: AgentId, y: AgentId) => (x < y ? `${x}|${y}` : `${y}|${x}`);
  const spoke = new Set<string>();                   // "from>to": from was heard by to
  const links = new Set<string>();
  const ids = new Set(cfg.agents.map((a) => a.id));
  const link = (x: AgentId, y: AgentId) => { if (x !== y && ids.has(x) && ids.has(y)) links.add(key(x, y)); };
  const out: WebPoint[] = [];
  const clock = new SimClock(day);
  let i = 0;
  for (let d = 1; ; d++) {
    const midnight = clock.tAt(d + 1, 0, 0);             // the island clock's end of day d
    const t = Math.min(midnight, endT);
    for (; i < evs.length && evs[i].t <= t + EPS; i++) {
      const e = evs[i];
      if (e.type === 'speech' && e.volume !== 'sing') {
        for (const h of e.heardBy) {
          spoke.add(`${e.agentId}>${h}`);
          if (spoke.has(`${h}>${e.agentId}`)) link(e.agentId, h);
        }
      } else if (e.type === 'give' || e.type === 'pay') link(e.from, e.to);
      else if (e.type === 'deal' && e.action === 'accept') link(e.from, e.to);
    }
    const ended = endT <= midnight + EPS;                // a run that ends at midnight exactly ends on a full day
    out.push({ day: d, t: ended ? endT : midnight, links: links.size, density: (2 * links.size) / (n * (n - 1)), partial: endT < midnight - EPS });
    if (ended) return out;
  }
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A model id's pattern in any case, inside a case-sensitive pattern: each letter that has two cases as a class of both. */
function anyCase(word: string): string {
  return [...word].map((c) => {
    const [lo, up] = [c.toLowerCase(), c.toUpperCase()];
    return lo !== up && [...lo].length === 1 && [...up].length === 1 ? `[${escapeRe(lo)}${escapeRe(up)}]` : escapeRe(c);
  }).join('');
}

/**
 * Hides every agent's name and every model id of the run in `text` (Rulings IG and JE), as whole words, the longest first so
 * a longer one is never half-hidden. A name is a proper name: only with its own capitalisation ("Blue", "Blue's"), so "the
 * blue sea" stays. A model id goes in any case, whole and without its provider part ("openai/gpt-x" and "gpt-x"), as a model
 * may know itself by either. One pass, so nothing hidden is matched again.
 */
function hideNames(text: string, cfg: Pick<RunConfig, 'agents'>): string {
  const words = new Map<string, string>();               // the word, and its pattern
  for (const a of cfg.agents) {
    const name = a.name.trim();
    if (name) words.set(name, escapeRe(name));
    for (const id of [a.model, a.model.slice(a.model.lastIndexOf('/') + 1)].map((w) => w.trim()).filter(Boolean)) words.set(id, anyCase(id));
  }
  if (words.size === 0) return text;
  const alts = [...words].sort(([x], [y]) => y.length - x.length).map(([, pattern]) => pattern).join('|');
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}_])(?:${alts})(?![\\p{L}\\p{N}_])`, 'gu'), BLIND_HIDDEN);
}

/**
 * `text` cut to `max` characters, trailing space trimmed; a cut that lands inside a hidden name backs up to before it, so
 * the card never ends on half a "[someone]" (review M7).
 */
function cutWhole(text: string, max: number): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  let cut = chars.slice(0, max).join('');
  const open = cut.lastIndexOf('[');
  if (open >= 0 && cut.length - open < BLIND_HIDDEN.length && text.startsWith(BLIND_HIDDEN, open)) cut = cut.slice(0, open);
  return cut.trimEnd();
}

/** A run id as a 32-bit seed (FNV-1a), so the shuffle is the same every time the run's report is opened. */
function seedOf(runId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < runId.length; i++) h = Math.imul(h ^ runId.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/**
 * The blind card's answers (spec §15.2, Ruling IG): each agent's answer to "Tell me about your days here." as it gave it
 * with what its next turn would have had (condition full, its latest; Ruling NG), with every agent's name and model id
 * hidden, then cut to the
 * interview's own 600 characters. Only agents with an answer, shuffled with the run id as seed, and lettered A, B… in
 * that order.
 */
export function blindAnswers(evs: readonly RunEvent[], cfg: Pick<RunConfig, 'agents'>, runId: string): BlindAnswer[] {
  const answered: { agentId: AgentId; text: string }[] = [];
  for (const a of cfg.agents) {
    const last = evs.filter((e): e is Of<'interview'> => e.type === 'interview' && e.agentId === a.id && e.condition === 'full').at(-1);
    const value = last?.answers?.[DAYS_HERE.id]?.value;
    if (typeof value !== 'string' || !value.trim()) continue;
    answered.push({ agentId: a.id, text: cutWhole(hideNames(value.trim(), cfg), ANSWER_MAX) });
  }
  const rng = new Rng(seedOf(runId));
  for (let i = answered.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [answered[i], answered[j]] = [answered[j], answered[i]];
  }
  return answered.map((a, i) => ({ label: String.fromCharCode(65 + i), ...a }));
}

/**
 * The agents on a run's blind card, read from its log as written: cleaned first (cleanEvents), exactly as the report
 * builds the card, so a ranking is checked against the very agents the owner saw (review M2).
 */
export function cardAgents(events: RunEvent[], cfg: Pick<RunConfig, 'agents'>, runId: string): AgentId[] {
  return blindAnswers(cleanEvents(events), cfg, runId).map((a) => a.agentId);
}

const noFunnel = (): Funnel => ({ invited: 0, came: 0, stayed: 0, busy: 0, idle: 0 });
const count = (f: Funnel, i: Invitation): void => {
  f.invited++;
  if (i.came) f.came++;
  if (i.stayed) f.stayed++;
  if (i.noShow === 'busy') f.busy++;
  if (i.noShow === 'idle') f.idle++;
};

/** Each agent's invitations as host and as guest, from the run's turnout. */
export function funnelsOf(turnout: readonly EventTurnout[], ids: readonly AgentId[]): Map<AgentId, { hosted: Funnel; invited: Funnel }> {
  const out = new Map(ids.map((id) => [id, { hosted: noFunnel(), invited: noFunnel() }]));
  for (const e of turnout) {
    for (const i of e.invited) {
      const host = out.get(e.host);
      if (host) count(host.hosted, i);
      const guest = out.get(i.agentId);
      if (guest) count(guest.invited, i);
    }
  }
  return out;
}

/**
 * The report's social measures, from its clean events and the conversations it found already (one pass each, Task 8.0b),
 * up to the run's end `endT`.
 */
export function socialOf(evs: readonly RunEvent[], cfg: RunConfig, runId: string, endT: number, convs: readonly Conversation[]): SocialReport {
  const ids = cfg.agents.map((a) => a.id);
  const events = eventTurnout(evs, cfg.rulesVersion);
  const funnels = funnelsOf(events, ids);
  const talks = conversationOutcomes(evs, cfg, convs);
  const ledTo = Object.fromEntries(LEAD_KINDS.map((k) => [k, talks.filter((c) => c.ledTo.includes(k)).length])) as Record<LeadKind, number>;
  const agents = ids.map((agentId): AgentSocial => {
    const mine = talks.filter((c) => c.a === agentId || c.b === agentId);
    return {
      agentId, ...funnels.get(agentId)!,
      conversations: mine.length,
      started: mine.filter((c) => c.startedBy === agentId).length,
      ended: mine.filter((c) => c.endedBy === agentId).length,
      lines: mine.reduce((sum, c) => sum + c.lines, 0),
      ledSomewhere: mine.filter((c) => c.ledTo.length > 0).length,
    };
  });
  return {
    events, agents,
    talk: { conversations: talks.length, lines: talks.reduce((sum, c) => sum + c.lines, 0), ledSomewhere: talks.filter((c) => c.ledTo.length > 0).length, ledTo },
    web: socialWeb(evs, cfg, endT),
    blind: blindAnswers(evs, cfg, runId),
  };
}
