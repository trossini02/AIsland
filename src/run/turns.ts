import type { AgentId } from '../shared/config';
import { dist2, type XY } from '../shared/geometry';
import { HEARING } from '../sim/hearing';
import { Rng } from '../sim/rng';

/** A decision is applied this many island seconds after it was asked, unless someone in earshot looks first. */
export const REACTION_DELAY = 5;
/** How near an agent must be for its look to apply a pending decision early: the range of an ordinary `say`. */
export const EARSHOT_M = HEARING.say;
/**
 * Island seconds after its last ask that an agent is asked again, though nothing happened to it (Task 2.4, Rulings LG and
 * MA): a safety net per agent, whatever its queue holds (a job that never ends, several waits, a walk then a wait).
 */
export const DORMANT_MAX_S = 120;
/** Health lost since the last ask that counts as a hurt (Ruling MC): a hit, fire or a fall, not a slow drain. */
export const HURT_NEWS = 5;

const EPS = 1e-6;
const SLOT_EPS = 1e-9;

export const inEarshot = (a: XY, b: XY): boolean => dist2(a, b) <= EARSHOT_M;

/** When in each pace the agents think (R-OF7): agent k at k·pace/n, rounded to the 0.1 s tick grid. */
export function phaseOffsets(paceSeconds: number, n: number): number[] {
  return Array.from({ length: n }, (_, k) => Math.round((k * paceSeconds * 10) / n) / 10);
}

/**
 * Who has which phase on the day of the dawn `dawnDay`: a shuffle of `ids` from the run seed (runSeedOf) and that day alone, with
 * its own random numbers. It never touches the run's shared generator, so a resume or a night skip can't shuffle twice.
 */
export function phaseOrder(seed: number, dawnDay: number, ids: readonly AgentId[]): AgentId[] {
  const mix = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(dawnDay, 0x85ebca6b)) >>> 0;
  const rng = new Rng(mix);
  const order = [...ids];
  for (let i = order.length - 1; i > 0; i--) {
    const j = rng.int(0, i);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** The first slot `offset + k·pace` at or after `x` (float drift forgiven), rounded to 1 ms. */
export function slotAtOrAfter(x: number, offset: number, pace: number): number {
  const k = Math.ceil((x - offset) / pace - SLOT_EPS);
  return Math.round((offset + k * pace) * 1000) / 1000 + 0;   // + 0: never -0
}

/**
 * What an agent was like when it was last asked (Task 2.4): the turn's time, its health (null on an island without
 * health) and its vitals' bands (`vitalBands`). Something new since then asks it again (`hasNews`).
 */
export interface AskMark { t: number; health: number | null; bands: number[] }

/**
 * What a run saves of its turns: each agent's next turn, in island seconds; the mark of each agent's last applied ask; the
 * agents told something since their last turn (`Sightings.told`); and those a call of whose failed since then (Ruling
 * LZ). A snapshot from before Task 2.4 has only `next`. `endOfDayNight` (Task 2.6): the night (`SimClock.nightOf`) each
 * agent's last end-of-day turn was applied in, cleared at a reset; none in a snapshot from before.
 */
export interface TurnsState {
  next: Record<string, number>; marks: Record<string, AskMark>; told: string[]; failed: string[];
  endOfDayNight?: Record<string, number>;
}

/** What happened to an agent since its last ask, as its turn's dormancy check reads it (Task 2.4). */
export interface NewsInput {
  /** Lines wait for it: heard speech, the owner's words, its plans' lines, what it was told (not merely saw). */
  heard: boolean; owner: boolean; plans: boolean; told: boolean;
  /** One of its calls failed since its last ask (Ruling LZ): refused, a walk blocked, a rescue lift. */
  failed: boolean;
  /** Fire hurt it since its last turn (told as one line at the turn). */
  burned: boolean;
  /** Its health now (null without health) and its vitals' bands now. */
  health: number | null; bands: number[];
  /** Its last applied ask; none before its first, or since a reset. */
  mark: AskMark | undefined;
  /** A zombie is within its sight. */
  zombieInSight: boolean;
}

/**
 * Something happened to the agent since its last ask: a line waits for it, a call of its failed, it was hurt (health down
 * HURT_NEWS or more, Ruling MC), or a vital crossed a warning line.
 */
export function hasNews(n: NewsInput): boolean {
  if (n.heard || n.owner || n.plans || n.told || n.failed || n.burned || n.zombieInSight) return true;
  const m = n.mark;
  if (!m) return false;
  if (n.health !== null && m.health !== null && m.health - n.health >= HURT_NEWS - EPS) return true;
  return n.bands.some((b, i) => i < m.bands.length && b > m.bands[i]);
}

/**
 * Whether the agent's turn passes with no call (Task 2.4, R-OF5): it sleeps, unless its end-of-day turn is due (Task 2.6:
 * it fell asleep tonight and has not had it yet); or it waits, or is on a walk or a timed job, and nothing happened to it.
 * Awake, it is asked again DORMANT_MAX_S after its last ask all the same (Ruling MA).
 */
export function isDormant(s: { asleep: boolean; endOfDayDue: boolean; underWay: 'job' | 'wait' | null; news: boolean; sinceAsk: number }): boolean {
  if (s.asleep) return !s.endOfDayDue;
  return !s.news && s.underWay !== null && s.sinceAsk < DORMANT_MAX_S;
}

/**
 * Each agent's own turn (R-OF7): agent k of n thinks every `pace` seconds at its phase k·pace/n. The order of phases is
 * shuffled again at each dawn; agents due at the same instant come in step order (Ruling AL), which turns each pace.
 */
export class TurnSchedule {
  private readonly ids: readonly AgentId[];
  private readonly offsets: number[];
  private readonly next: Record<string, number> = {};
  /** Each agent's last applied ask (Task 2.4). */
  private marks: Record<string, AskMark> = {};

  constructor(
    ids: readonly AgentId[], private readonly pace: number, private readonly seed: number,
    private readonly dayAt: (t: number) => number, saved?: Pick<TurnsState, 'next'> & Partial<TurnsState>, now = 0,
  ) {
    this.ids = [...ids];
    this.offsets = phaseOffsets(pace, ids.length);
    for (const id of this.ids) this.next[id] = saved?.next[id] ?? slotAtOrAfter(now, this.offsetOf(id, now), pace);
    this.marks = copyMarks(saved?.marks ?? {});
  }

  /** Who has which phase at `t`: the order of the day whose dawn came last. */
  orderAt(t: number): AgentId[] {
    return phaseOrder(this.seed, this.dayAt(t), this.ids);
  }

  offsetOf(id: AgentId, t: number): number {
    const k = this.orderAt(t).indexOf(id);
    if (k < 0) throw new Error(`${id} has no turn in this run`);
    return this.offsets[k];
  }

  /** The agents whose turn has come by `t`: the earliest first, those due together in step order. */
  due(t: number): AgentId[] {
    const order = this.stepOrder(t);
    const ms = (id: AgentId) => Math.round(this.next[id] * 1000);   // same millisecond: due together
    return this.ids.filter((id) => this.next[id] <= t + EPS)
      .sort((a, b) => ms(a) - ms(b) || order.indexOf(a) - order.indexOf(b));
  }

  /** `id` was asked at `s`: its next turn is its first slot half a pace on, so one pace on within a day. */
  taken(id: AgentId, s: number): void {
    const p = s + this.pace / 2;
    this.next[id] = slotAtOrAfter(p, this.offsetOf(id, p), this.pace);
  }

  /** Makes `id` due again at `t`. */
  rewind(id: AgentId, t: number): void {
    this.next[id] = t;
  }

  earliest(): number {
    return Math.min(...this.ids.map((id) => this.next[id]));
  }

  /** The phase order turned left by one place each pace: who goes first among agents due at the same instant. */
  stepOrder(t: number): AgentId[] {
    const order = this.orderAt(t);
    const k = order.length ? Math.floor(t / this.pace + EPS) % order.length : 0;
    return [...order.slice(k), ...order.slice(0, k)];
  }

  /** The agent's last applied ask, or undefined before its first and since a reset. */
  markOf(id: AgentId): AskMark | undefined {
    return this.marks[id];
  }

  /** Its ask with this mark has been applied (a turn rewound before then keeps the old one). */
  mark(id: AgentId, m: AskMark): void {
    this.marks[id] = { ...m, bands: [...m.bands] };
  }

  /** A reset: a new life drops what waited (Ruling AI), so nobody is compared with its last life. */
  clearMarks(): void {
    this.marks = {};
  }

  /** The next turns and the marks; the run adds who was told something (`told`), whose call failed (`failed`) and the end-of-day nights. */
  serialize(): Omit<TurnsState, 'told' | 'failed' | 'endOfDayNight'> {
    return { next: { ...this.next }, marks: copyMarks(this.marks) };
  }
}

const copyMarks = (m: Record<string, AskMark>): Record<string, AskMark> =>
  Object.fromEntries(Object.entries(m).map(([id, k]) => [id, { ...k, bands: [...k.bands] }]));

/** A decision asked at `t` and not applied yet. */
export interface Pending { agentId: AgentId; t: number }

/**
 * The pending decisions to apply at `now`. One is due 5 s after its ask, or as soon as another agent within earshot of
 * it, or `linked` to it (radio partners, Task 3.10: P11), is about to look (a `looker`). Decisions apply in the order
 * they were asked, so a due one takes every earlier one with it. Same ask time: by `rank` (step order).
 */
export function toApply<P extends Pending>(
  pending: readonly P[], now: number, lookers: readonly { id: AgentId; pos: XY }[], posOf: (id: AgentId) => XY,
  rank: (id: AgentId) => number, linked: (a: AgentId, b: AgentId) => boolean = () => false,
): P[] {
  const forced = pending.filter((p) => now >= p.t + REACTION_DELAY - EPS
    || lookers.some((j) => j.id !== p.agentId && (inEarshot(posOf(p.agentId), j.pos) || linked(p.agentId, j.id))));
  if (!forced.length) return [];
  const upTo = Math.max(...forced.map((p) => p.t));
  return pending.filter((p) => p.t <= upTo + EPS).sort((a, b) => a.t - b.t || rank(a.agentId) - rank(b.agentId));
}
