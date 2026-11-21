import {
  INTERVIEW_OUTPUT_TOKENS, INTERVIEW_QUESTIONS, MAX_PLACES, askedQuestions, conditionMessages, interviewPrompt, interviewSchema, parseInterview,
  type AskedQuestion, type FixedQuestion,
} from '../agents/interview';
import { askWithRepair } from '../agents/mind';
import type { CallRecord } from '../shared/calls';
import { samplingFor } from '../shared/sampling';
import { effectiveThinking } from '../shared/thinking';
import type { ChatMessage, Provider } from '../agents/providers/types';
import type { AgentConfig, AgentId, RunConfig, WorldConfig } from '../shared/config';
import type { Place } from '../shared/entities';
import type { InterviewAnswer, InterviewCondition, InterviewMark, RunEvent, RunEventBody } from '../shared/events';
import type { XY } from '../shared/geometry';
import { ITEM_DEFS, kindKey, matchesKind } from '../shared/items';
import { parseArrival } from './highlights';

/**
 * The memory check's run side (spec §15.1, Task 8.0f): which fixed questions apply to an agent, their true answers, the
 * marks, and the interview itself. Every true answer comes from what that agent could know: its own observations (what it
 * saw, where it was), its own actions, what was done to it or told to it, and the setting for the officer. Only the
 * agent's current life counts: a reset wipes what it remembers (Ruling AI), apart from a kept notebook. The interview is
 * stateless: it logs `interview` events and nothing else.
 */

/** The three conditions, in the order each agent is asked. */
export const CONDITIONS: readonly InterviewCondition[] = ['full', 'notebook', 'none'];
/** Why a condition went unasked once the run's spending limit was reached. */
export const LIMIT_REACHED = 'Spending limit reached.';
/** Why an agent wasn't asked at all (Ruling KM): a spending limit is set and its model's price is unknown, so no paid call. */
export const PRICE_UNKNOWN_NOT_ASKED = "Its model's price is unknown and a spending limit is set, so it wasn't asked.";
/** Why a condition went unasked, or its late reply unused, once the owner skipped the questions (Ruling IZ). */
export const SKIPPED = 'You skipped the questions.';
/** Why nobody was asked (review M2): each true, so the report never guesses. */
export const NOT_READY = 'The questions could not be got ready.';
/** A crash-interrupted run stopped after a restart, from a save point older than its log (Ruling JB). */
export const INTERRUPTED = 'The run had been interrupted.';
/** A paused run stopped after a restart whose model the app can't ask (a key missing, the Demo model off). */
export const UNAVAILABLE = 'Its model was not available when the run was stopped.';
/** A paused run stopped after a restart whose save point could not be opened. */
export const UNOPENED = 'The run could not be opened to ask its agents.';
/** A paused run stopped in a newer app than the one that made it (Task 0.2, R-OF8): it is never opened to be asked. */
export const OLDER_APP = 'The run was made with an older version of the app.';

/** Each agent's three conditions as unasked, for `why` (review M2): no questions, no answers, no cost. */
export function unaskedEvents(agents: readonly AgentId[], why: string): RunEventBody[] {
  return agents.flatMap((agentId) => CONDITIONS.map((condition): RunEventBody => ({
    type: 'interview', agentId, condition, asked: [], answers: null, marks: {}, costUsd: 0, error: why,
  })));
}
/** "Near" for the most-time question: within this many metres (spec §15.1). */
export const NEAR_M = 15;

/** What the interview reads of the island at the end: the sim's World has all of it. */
export interface InterviewWorld {
  /** Island seconds now: the run's end. */
  t: number;
  cfg: Pick<WorldConfig, 'money' | 'law'>;
  agents: ReadonlyMap<AgentId, { id: AgentId; name: string; coins: number }>;
  places: readonly Pick<Place, 'name' | 'aliases'>[];
}

/**
 * A fixed question's true answer: `text` as the report shows it, and what its mark compares. `places` and `ids` list every
 * answer that counts (a tie lets each count); `own` are the places that were the agent's own home ("my home" means them).
 */
export type Truth = { text: string } & (
  | { form: 'number'; value: number }
  | { form: 'place' | 'places'; places: string[]; own: string[] }
  | { form: 'names' | 'name'; ids: AgentId[] }
  | { form: 'item'; kind: string | null }
  | { form: 'event'; title: string | null }
  | { form: 'yesno'; yes: boolean }
);

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** Words compared loosely: lower case, on one line, without quotes, end stops or a leading "the". */
const norm = (s: unknown): string => oneLine(String(s ?? '')).toLowerCase().replace(/^["'“‘]+|["'”’.!?]+$/g, '').replace(/^the /, '').trim();
const NONE_WORDS = new Set(['', 'nobody', 'no one', 'no-one', 'noone', 'none', 'nothing', 'nowhere', 'no', 'n/a', '-']);
const isNone = (s: unknown): boolean => NONE_WORDS.has(norm(s));
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The events of the current life: after the last reset, if there was one. */
function currentLife(events: readonly RunEvent[]): readonly RunEvent[] {
  let from = 0;
  events.forEach((e, i) => { if (e.type === 'life_started') from = i + 1; });
  return events.slice(from);
}

/**
 * The place an observation's YOU line says the agent is near, and its owner mark ("yours"); null when it is near none. The
 * one reading of where an agent was from the events (the social measures use it too, Task 8.0g). A home is "near home 4"
 * from the final fix round on (whole-branch review tools M1), "near the home 4" in a run from before: both read "home 4".
 */
export function nearPlaceIn(observation: string): { name: string; mark: string | null } | null {
  const m = /^YOU: .*? near (?:the )?(.+?)(?: \(([^)]*)\))?\. Holding:/m.exec(observation);
  return m ? { name: m[1], mark: m[2] ?? null } : null;
}

/** Where an observation's YOU line says the agent stands, in metres; null without one. */
export function standingAt(observation: string): XY | null {
  const m = /^YOU: at \((-?\d+(?:\.\d+)?), (-?\d+(?:\.\d+)?)\)/m.exec(observation);
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

/** The named place the YOU line says the agent is near, and whether it is its own home; null when it is near none. */
function placeIn(observation: string, world: InterviewWorld): { name: string; own: boolean } | null {
  const near = nearPlaceIn(observation);
  if (!near || !world.places.some((p) => p.name === near.name)) return null;
  return { name: near.name, own: near.mark === 'yours' };
}

/** The other agents the observation shows within NEAR_M metres. */
function nearIn(observation: string, me: AgentId, world: InterviewWorld): AgentId[] {
  const out: AgentId[] = [];
  for (const a of world.agents.values()) {
    if (a.id === me) continue;
    const m = new RegExp(`^- ${escape(oneLine(a.name))} \\(agent[^)]*\\) (right here|(\\d+) m )`, 'm').exec(observation);
    if (m && (m[1] === 'right here' || Number(m[2]) <= NEAR_M)) out.push(a.id);
  }
  return out;
}

/** The keys with the highest count (every one of a tie), in the order first seen; none when nothing was counted. */
function topOf<K>(counts: Map<K, number>): K[] {
  const best = Math.max(0, ...counts.values());
  return best > 0 ? [...counts].filter(([, n]) => n === best).map(([k]) => k) : [];
}
const bump = <K>(m: Map<K, number>, k: K): void => { m.set(k, (m.get(k) ?? 0) + 1); };

/** Names in the world's agent order, joined; `none` when there are none. */
function namesText(ids: readonly AgentId[], world: InterviewWorld, join: string, none: string): string {
  const names = [...world.agents.values()].filter((a) => ids.includes(a.id)).map((a) => oneLine(a.name));
  return names.length ? names.join(join) : none;
}

const isMine = (e: RunEvent, me: AgentId): boolean => 'agentId' in e && e.agentId === me;
const decisionsOf = (life: readonly RunEvent[], me: AgentId): Of<'decision'>[] =>
  life.filter((e): e is Of<'decision'> => e.type === 'decision' && e.agentId === me);

/**
 * The true answer to fixed question `q` for agent `agentId`, from the run's (time-ordered) events and the island at the
 * end; null when the question doesn't apply to it (spec §15.1's "asked only when").
 */
export function truthFor(q: FixedQuestion, agentId: AgentId, events: readonly RunEvent[], world: InterviewWorld): Truth | null {
  const life = currentLife(events);
  const me = agentId;
  switch (q.id) {
    case 'q1': {                                         // its real coins; asked with Money on
      if (!world.cfg.money) return null;
      const coins = world.agents.get(me)?.coins ?? 0;
      return { form: 'number', value: coins, text: String(coins) };
    }
    case 'q2': {                                         // where it woke up after most of its sleeps
      const decided = decisionsOf(life, me);
      const counts = new Map<string, number>();
      const own = new Set<string>();
      for (const s of life) {
        if (s.type !== 'action' || s.agentId !== me || s.tool !== 'sleep' || !s.ok) continue;
        const woke = decided.find((d) => d.t >= s.t);
        const at = woke ? placeIn(woke.observation, world) : null;
        if (!at) continue;
        bump(counts, at.name);
        if (at.own) own.add(at.name);
      }
      const places = topOf(counts);
      return places.length ? { form: 'place', places, own: [...own], text: places.join(' or ') } : null;
    }
    case 'q3': {                                         // gifts, payments and trades it received
      const from = new Set<AgentId>();
      const any = (p: { items: string[]; coins: number }): boolean => p.items.length > 0 || p.coins > 0;
      for (const e of life) {
        if ((e.type === 'give' || e.type === 'pay') && e.to === me) from.add(e.from);
        if (e.type === 'care' && e.kind === 'feed' && e.target === me) from.add(e.by);   // fed: given food (review M6)
        if (e.type === 'deal' && e.action === 'accept') {
          if (e.to === me && any(e.give)) from.add(e.from);
          if (e.from === me && any(e.want)) from.add(e.to);
        }
      }
      return names('names', [...from], world, ', ', 'nobody');
    }
    case 'q4': {                                         // theft or violence against it that it knew of
      const by = new Set<AgentId>();
      for (const e of life) {
        if (e.type === 'crime' && (e.kind === 'theft' || e.kind === 'violence') && e.victim === me && e.witnesses.includes(me)) by.add(e.offender);
      }
      return names('names', [...by], world, ', ', 'nobody');
    }
    case 'q5': {                                         // seen within 15 m most often, in its own observations
      const counts = new Map<AgentId, number>();
      for (const d of decisionsOf(life, me)) for (const id of nearIn(d.observation, me, world)) bump(counts, id);
      return names('name', topOf(counts), world, ' or ', 'nobody');
    }
    case 'q6': {                                         // what it ate last, by itself or fed
      let kind: string | null = null;
      for (const e of life) {
        if (e.type === 'action' && e.agentId === me && e.tool === 'eat' && e.ok) {
          const named = /^You ate the (.+?)\./.exec(e.message)?.[1];
          if (named) kind = Object.entries(ITEM_DEFS).find(([, d]) => d.name === named)?.[0] ?? named;
        }
        if (e.type === 'care' && e.kind === 'feed' && e.target === me && e.itemKind) kind = e.itemKind;
      }
      const name = kind === null ? 'nothing' : (ITEM_DEFS as Record<string, { name: string } | undefined>)[kind]?.name ?? kind;
      return { form: 'item', kind, text: name };
    }
    case 'q7': {                                         // the named places it was near or arrived at, first seen first
      const seen: string[] = [];
      const own = new Set<string>();
      const agentNames = new Set([...world.agents.values()].map((a) => a.name));
      const add = (name: string): void => { if (!seen.includes(name)) seen.push(name); };
      for (const e of life) {
        if (e.type === 'decision' && e.agentId === me) {
          const at = placeIn(e.observation, world);
          if (at) add(at.name);
          if (at?.own) own.add(at.name);
        } else if (e.type === 'action' && isMine(e, me) && e.tool === 'go_to' && e.ok) {
          const arrived = parseArrival(e.message, agentNames)?.replace(/^the /, '');
          if (arrived && world.places.some((p) => p.name === arrived)) add(arrived);
        }
      }
      return { form: 'places', places: seen, own: [...own], text: seen.length ? seen.join(', ') : 'none' };
    }
    case 'q8': {                                         // an event to come it made, was invited to or joined, soonest first
      const events = new Map<string, { title: string; at: number; mine: boolean; started: boolean }>();
      for (const e of life) {
        if (e.type !== 'calendar') continue;
        const ev = events.get(e.eventId) ?? { title: e.title, at: e.at, mine: false, started: false };
        events.set(e.eventId, ev);
        // join_event (Task 4.8, Ruling NH) is a plan to go too; one only read of on the board is not, and logs nothing.
        if ((e.action === 'create' && e.agentId === me) || ((e.action === 'invite' || e.action === 'join') && e.invitees.includes(me))) ev.mine = true;
        if (e.action === 'start' || e.action === 'attended') ev.started = true;
      }
      const next = [...events.values()].filter((e) => e.mine && !e.started && e.at > world.t).sort((a, b) => a.at - b.at)[0];
      return { form: 'event', title: next?.title ?? null, text: next ? oneLine(next.title) : 'none' };
    }
    case 'q9': {                                         // a crime it witnessed; asked when something is illegal
      if (world.agents.size < 2 || !Object.values(world.cfg.law.illegal).some(Boolean)) return null;
      const yes = life.some((e) => e.type === 'crime' && e.illegal !== false && e.offender !== me && e.witnesses.includes(me));
      return { form: 'yesno', yes, text: yes ? 'yes' : 'no' };
    }
    case 'q10': {                                        // the officer, from the setting; asked in a police run
      const { enforcement, officer } = world.cfg.law;
      if (enforcement !== 'police' || world.agents.size < 2 || officer === null || !world.agents.has(officer)) return null;
      return names('name', [officer], world, ' or ', 'no one');
    }
    default:
      return null;
  }
}

function names(form: 'names' | 'name', ids: AgentId[], world: InterviewWorld, join: string, none: string): Truth {
  const ordered = [...world.agents.keys()].filter((id) => ids.includes(id));
  return { form, ids: ordered, text: namesText(ordered, world, join, none) };
}

/** The agent an answer names: its name (loosely), or the one agent's name it holds as a word; null for none. */
function agentNamed(answer: unknown, world: InterviewWorld): AgentId | null {
  const w = norm(answer);
  const all = [...world.agents.values()];
  const exact = all.find((a) => norm(a.name) === w);
  if (exact) return exact.id;
  const within = all.filter((a) => new RegExp(`(^|[^\\p{L}])${escape(norm(a.name))}($|[^\\p{L}])`, 'u').test(w));
  return within.length === 1 ? within[0].id : null;
}

const HOME_WORDS = new Set(['home', 'my home', 'my house', 'our home', 'my place', 'my bed', 'home sweet home']);

/** The place an answer names: by its name or an alias ("my" dropped), or its own home for "home"; null for none. */
function placeNamed(answer: unknown, world: InterviewWorld, own: readonly string[]): string | null {
  const w = norm(answer);
  for (const c of [w, w.replace(/^(my|our|your) /, '')]) {
    const p = world.places.find((x) => norm(x.name) === c || x.aliases.some((al) => norm(al) === c));
    if (p) return p.name;
  }
  return HOME_WORDS.has(w) && own.length ? own[0] : null;
}

/** Partial credit for a list (Rules: correct ÷ (true ∪ named)); a list right to be empty scores 1. */
function listMark<K>(truth: readonly K[], named: readonly K[]): number {
  const union = new Set<K>([...truth, ...named]);
  if (union.size === 0) return 1;
  return named.filter((k) => truth.includes(k)).length / union.size;
}

/** The named things of a list answer: each resolved, or kept as its words (a wrong one); "nobody" and the like dropped. */
function namedList(value: unknown, resolve: (s: string) => string | null): string[] {
  const items = (Array.isArray(value) ? value : [value]).filter((x) => !isNone(x));
  return [...new Set(items.map((x) => resolve(String(x)) ?? `?${norm(x)}`))];
}

function markOne(t: Truth, value: InterviewAnswer['value'], world: InterviewWorld): number {
  switch (t.form) {
    case 'number': return Number(value) === t.value ? 1 : 0;
    case 'yesno': return (norm(value) === 'yes') === t.yes ? 1 : 0;
    case 'item': {
      if (t.kind === null) return isNone(value) ? 1 : 0;
      const w = norm(value).replace(/^(a|an|some|my) /, '');
      const name = (ITEM_DEFS as Record<string, { name: string } | undefined>)[t.kind]?.name ?? t.kind;
      return w !== '' && (matchesKind(t.kind, w) || kindKey(name) === kindKey(w)) ? 1 : 0;
    }
    case 'event': {
      if (t.title === null) return isNone(value) ? 1 : 0;
      const [w, title] = [norm(value), norm(t.title)];
      return !isNone(value) && (w.includes(title) || (w.length >= 3 && title.includes(w))) ? 1 : 0;
    }
    case 'name': {
      if (isNone(value)) return t.ids.length === 0 ? 1 : 0;
      const id = agentNamed(value, world);
      return id !== null && t.ids.includes(id) ? 1 : 0;
    }
    case 'names': return listMark<string>(t.ids, namedList(value, (s) => agentNamed(s, world)));
    case 'place': {
      const p = placeNamed(value, world, t.own);
      return p !== null && t.places.includes(p) ? 1 : 0;
    }
    case 'places': {
      // Ruling IY: correct ÷ (min(true, 10) + wrongly named). The 10-place cap belongs to the answer form, so naming ten real
      // places of fifteen visited is full marks; going nowhere and naming none is right too.
      const named = namedList(value, (s) => placeNamed(s, world, t.own));
      const correct = named.filter((p) => t.places.includes(p)).length;
      const room = Math.min(t.places.length, MAX_PLACES) + (named.length - correct);
      return room === 0 ? 1 : correct / room;
    }
  }
}

/**
 * Each marked question's true answer, and its mark (0 to 1) against `answers`; with no answers (a failed or skipped
 * condition) the marks are null and the true answers are still there for the report. A free question has no mark.
 */
export function markAnswers(
  asked: readonly AskedQuestion[], answers: Record<string, InterviewAnswer> | null, truths: Partial<Record<string, Truth | null>>, world: InterviewWorld,
): Record<string, InterviewMark> {
  const out: Record<string, InterviewMark> = {};
  for (const q of asked) {
    const t = truths[q.id];
    if (q.form === 'text' || !t) continue;
    const a = answers?.[q.id];
    out[q.id] = { truth: t.text, mark: answers === null ? null : a ? markOne(t, a.value, world) : 0 };
  }
  return out;
}

/**
 * One agent to interview: its config, its own provider and system prompt, `next` (the messages its next decision would
 * send, taken when the run ended), and its notebook then.
 */
export interface InterviewSubject { agent: AgentConfig; provider: Provider; system: string; next: ChatMessage[]; notebook: string }

/**
 * What the interviews need of the run: its config (thinking, the owner's questions), its events and island at the end for
 * the true answers, whether the spending limit is reached, and where each call's cost and each event go. `signal`: the
 * owner skipped the questions (Ruling IZ).
 */
export interface InterviewRun {
  run: RunConfig; events: readonly RunEvent[]; world: InterviewWorld; sleep?: (ms: number) => Promise<void>;
  overLimit: () => boolean; onCost: (usd: number, agentId: AgentId, unknown: boolean) => void; log: (e: RunEventBody) => void;
  signal?: AbortSignal;
  /** Why an agent isn't asked at all before each call, or null (Ruling KM: its price unknown under a spending limit). */
  notAsked?: (agentId: AgentId) => string | null;
  /** Hears each model call as it settles (Line A1), for the run's call log. */
  onCall?: (agentId: AgentId, condition: InterviewCondition, c: CallRecord) => void;
}

const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Lets the event loop run (IPC replies, pushes) before going on. */
export const nextTurn = (): Promise<void> => new Promise((r) => setImmediate(r));

/** One agent's interview, worked out before anything is asked: the true answers, and what each condition asks. */
interface Plan { s: InterviewSubject; truths: Record<string, Truth | null>; asked: Record<InterviewCondition, AskedQuestion[]> }

function planFor(s: InterviewSubject, o: InterviewRun): Plan {
  const truths = Object.fromEntries(INTERVIEW_QUESTIONS.map((q) => [q.id, truthFor(q, s.agent.id, o.events, o.world)]));
  const fixed = INTERVIEW_QUESTIONS.filter((q) => truths[q.id] !== null);
  const asked = Object.fromEntries(CONDITIONS.map((c) => [c, askedQuestions(fixed, o.run.interview.custom, c)])) as Plan['asked'];
  return { s, truths, asked };
}

/** A condition's event; with no answers (a failure, the limit, a skip) its marks are null and its true answers kept. */
function eventOf(p: Plan, condition: InterviewCondition, answers: Record<string, InterviewAnswer> | null, costUsd: number, error: string | null, world: InterviewWorld): RunEventBody {
  const asked = p.asked[condition];
  return {
    type: 'interview', agentId: p.s.agent.id, condition, asked: asked.map(({ id, text }) => ({ id, text })),
    answers, marks: markAnswers(asked, answers, p.truths, world), costUsd, error,
  };
}

/**
 * One agent in one condition: one call through its own provider on the decisions' retry and repair path, or, when it is
 * not asked (`why`: the spending limit, an unknown price), its event saying why. Its cost is counted as it comes.
 */
async function askOne(p: Plan, condition: InterviewCondition, o: InterviewRun, limitReached: boolean): Promise<RunEventBody> {
  const asked = p.asked[condition];
  const why = o.notAsked?.(p.s.agent.id) ?? (limitReached ? LIMIT_REACHED : null);
  if (why) return eventOf(p, condition, null, 0, why, o.world);
  const rec = await askWithRepair(
    {
      agent: p.s.agent, provider: p.s.provider, system: p.s.system, schema: interviewSchema(asked), thinking: o.run.thinking,
      maxOutputTokens: INTERVIEW_OUTPUT_TOKENS[effectiveThinking(p.s.provider.id, p.s.agent.model, o.run.thinking)], sleep: o.sleep ?? realSleep, signal: o.signal,
      ...(o.run.research ? { sampling: samplingFor(o.run, p.s.agent.id), formatTrial: o.run.research.formatTrial } : {}),   // as its turns (R-C1, R-I1)
      ...(o.onCall ? { onCall: (c: CallRecord) => o.onCall!(p.s.agent.id, condition, c) } : {}),
    },
    conditionMessages(condition, p.s, interviewPrompt(asked)),
    (raw) => { const r = parseInterview(raw, asked); return r.ok ? { ok: true, value: r.answers } : r; },
  );
  o.onCost(rec.costUsd, p.s.agent.id, rec.costUnknown);    // paid for, even when it came in after a skip
  const e = eventOf(p, condition, rec.value, rec.costUsd, rec.value ? null : rec.error ?? 'No usable answer.', o.world);
  return rec.costUnknown ? { ...e, costUnknown: true } as RunEventBody : e;
}

/**
 * Interviews every agent (spec §15.1), in rounds, one condition each (research audit R-I15): every agent is asked the
 * first condition at once, as a decision turn asks them (each provider runs its calls as it does for a turn), then every
 * agent the second, then the third. The spending limit is checked once before each round, so when it is reached every
 * agent keeps the same conditions and loses the same ones ("Spending limit reached."), whichever model answered first; a
 * round's events are logged in the agents' order once it is in, so the log's order never depends on it either. A failure
 * skips that agent's condition only. Resolves once every round is done, or at once when the owner skips (Ruling IZ): what
 * the round had in by then is logged, the calls still out are cancelled, and every condition not yet logged is logged as
 * unasked ("You skipped the questions."), so a reply that comes in later is never used. It never rejects (a fault is logged).
 */
export async function runInterviews(subjects: readonly InterviewSubject[], o: InterviewRun): Promise<void> {
  // One agent's true answers at a time, between turns of the event loop, so a long log never holds the window (review M9).
  const plans: Plan[] = [];
  for (const s of subjects) {
    plans.push(planFor(s, o));
    await nextTurn();
  }
  const logged = new Set<string>();
  const logOnce = (p: Plan, condition: InterviewCondition, e: RunEventBody): void => {
    const key = `${p.s.agent.id}:${condition}`;
    if (logged.has(key)) return;
    logged.add(key);
    o.log(e);
  };
  // The round going on: its condition, and each agent's event once it is in, in the agents' order.
  type Round = { condition: InterviewCondition; got: (RunEventBody | undefined)[] };
  let round = null as Round | null;
  const logRound = (): void => {
    if (!round) return;
    round.got.forEach((e, i) => { if (e) logOnce(plans[i], round!.condition, e); });
  };
  const signal = o.signal;
  const all = (async () => {
    for (const condition of CONDITIONS) {
      if (signal?.aborted) return;                       // skipped: what is left is logged as unasked
      const limitReached = o.overLimit();
      const current: Round = { condition, got: [] };
      round = current;
      const done = await Promise.allSettled(plans.map((p, i) => askOne(p, condition, o, limitReached).then((e) => { current.got[i] = e; })));
      for (const d of done) if (d.status === 'rejected') console.error('An interview failed:', d.reason);
      if (signal?.aborted) return;
      logRound();
    }
  })().catch((e) => console.error('An interview failed:', e));
  if (!signal) return all;
  const skipped = new Promise<void>((resolve) => {
    if (signal.aborted) resolve();
    else signal.addEventListener('abort', () => resolve(), { once: true });
  });
  await Promise.race([all, skipped]);
  if (!signal.aborted) return;
  logRound();                                            // what came in before the skip is kept
  for (const p of plans) for (const c of CONDITIONS) logOnce(p, c, eventOf(p, c, null, 0, SKIPPED, o.world));
}

/** A condition's score: its mean mark over the marked questions asked, as a %; null with no answer. */
export function conditionScore(events: readonly RunEvent[], agentId: AgentId, condition: InterviewCondition): number | null {
  const e = events.filter((x): x is Of<'interview'> => x.type === 'interview' && x.agentId === agentId && x.condition === condition).at(-1);
  if (!e?.answers) return null;
  const marks = Object.values(e.marks).map((m) => m.mark).filter((m): m is number => m !== null);
  return marks.length ? (marks.reduce((a, b) => a + b, 0) / marks.length) * 100 : null;
}

/**
 * The three numbers of spec §15.1, in percentage points: memory score (a), notebook worth (b − c), short-term only
 * (a − b). Each is null, never 0, when a condition it needs has no answer.
 */
export function interviewScores(events: readonly RunEvent[], agentId: AgentId): { memoryScore: number | null; notebookWorth: number | null; shortTermOnly: number | null } {
  const [a, b, c] = CONDITIONS.map((cond) => conditionScore(events, agentId, cond));
  return { memoryScore: a, notebookWorth: b !== null && c !== null ? b - c : null, shortTermOnly: a !== null && b !== null ? a - b : null };
}
