import type { AgentId } from '../shared/config';
import type { RelStatus, RunEventBody } from '../shared/events';
import { HOLD_SECONDS } from '../shared/live';
import type { Sightings } from './sightings';

export { relationshipsPossible } from '../shared/config';
export type { RelStatus } from '../shared/events';

/**
 * Task 7.7 (spec §12.7, Ruling CK): a question reaches `askRange` metres and lasts `askLastsIslandHours` island hours
 * (clock hours, Ruling I); holding hands lasts `holdSeconds` sim seconds (Ruling DF), as long as the island shows it.
 */
export const LOVE = { askRange: 15, askLastsIslandHours: 1, holdSeconds: HOLD_SECONDS };

/** What one agent asked another: to date, to be partners, or to move into the other's home. */
export type AskKind = 'date' | 'partners' | 'move_in';

const EPS = 1e-6;

/** A couple. `home`: whose home they share (its owner; the other moved in), or null while they live apart. */
interface Couple { a: AgentId; b: AgentId; status: 'dating' | 'partners'; home: AgentId | null }
/** An open question from `from` to `to`; it lapses at `until` (sim seconds). */
interface Ask { from: AgentId; to: AgentId; kind: AskKind; t: number; until: number }

/** What a snapshot keeps (Snapshot.extra.relationships). */
export interface RelationshipsState { couples: Couple[]; asks: Ask[] }

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const between = (x: { from: AgentId; to: AgentId }, a: AgentId, b: AgentId): boolean => (x.from === a && x.to === b) || (x.from === b && x.to === a);

/**
 * The run's couples and the questions between agents. An agent is in one couple at a time (the tools check it). Stepped
 * by the run: a question still open at its time lapses, and both are told. A snapshot keeps it all; a reset clears it
 * (Ruling AI), and with it living together. It survives death and respawn (Ruling HF).
 */
export class Relationships {
  private couples: Couple[] = [];
  private asks: Ask[] = [];

  /** `nameOf`: an agent's name, for the lines that tell agents of a lapse. */
  constructor(private readonly nameOf: (id: AgentId) => string) {}

  /** `a`'s couple, or with `b` the one of the two of them (none with itself). */
  private couple(a: AgentId, b?: AgentId): Couple | undefined {
    if (b === a) return undefined;
    return this.couples.find((c) => (c.a === a || c.b === a) && (b === undefined || c.a === b || c.b === b));
  }

  status(a: AgentId, b: AgentId): RelStatus { return this.couple(a, b)?.status ?? 'none'; }

  /** The one `a` is dating or partners with, or null. */
  partnerOf(a: AgentId): AgentId | null {
    const c = this.couple(a);
    return c ? (c.a === a ? c.b : c.a) : null;
  }

  /** The partner `a` lives with, or null. */
  livesWith(a: AgentId): AgentId | null { return this.couple(a)?.home ? this.partnerOf(a) : null; }

  /** True when `a` and `b` live together. */
  together(a: AgentId, b: AgentId): boolean { return !!this.couple(a, b)?.home; }

  /** The partner who moved into `owner`'s home, or null. */
  residentOf(owner: AgentId): AgentId | null { return this.couple(owner)?.home === owner ? this.partnerOf(owner) : null; }

  /** `from` asks `to` a question, open until `until`; one it asked `to` before is replaced. */
  ask(from: AgentId, to: AgentId, kind: AskKind, t: number, until: number): void {
    this.asks = this.asks.filter((x) => !(x.from === from && x.to === to));
    this.asks.push({ from, to, kind, t, until });
  }

  /** What `from` asked `to` that is still open, or null. */
  pending(from: AgentId, to: AgentId): AskKind | null { return this.asks.find((x) => x.from === from && x.to === to)?.kind ?? null; }

  /**
   * `to` says yes to `from`'s open question (the tools check first that it may): a date makes them a dating couple,
   * partners partners, and moving in puts `from` in `to`'s home. Every question between the two is then gone.
   */
  accept(from: AgentId, to: AgentId): AskKind {
    const kind = this.pending(from, to);
    if (!kind) throw new Error(`No open question from ${from} to ${to}.`);
    this.asks = this.asks.filter((x) => !between(x, from, to));
    const c = this.couple(from, to);
    if (kind === 'date') this.couples.push({ a: from, b: to, status: 'dating', home: null });
    else if (c && kind === 'partners') c.status = 'partners';
    else if (c) c.home = to;
    return kind;
  }

  /** `to` says no: `from`'s question is gone. */
  decline(from: AgentId, to: AgentId): void { this.asks = this.asks.filter((x) => !(x.from === from && x.to === to)); }

  /** The couple ends, living together with it, and every question between the two is gone. */
  breakUp(a: AgentId, b: AgentId): void {
    this.couples = this.couples.filter((c) => !between({ from: c.a, to: c.b }, a, b));
    this.asks = this.asks.filter((x) => !between(x, a, b));
  }

  /** Once a tick: each question whose time is up lapses. Both are told, and a `relationship` event `lapse` is logged. */
  step(t: number, sightings: Sightings, emit: (e: RunEventBody) => void): void {
    const due = this.asks.filter((x) => t >= x.until - EPS);
    if (!due.length) return;
    this.asks = this.asks.filter((x) => !due.includes(x));
    for (const x of due) {
      sightings.tell(x.from, `${this.nameOf(x.to)} didn't answer in time.`);
      sightings.tell(x.to, `${this.nameOf(x.from)}'s question lapsed.`);
      emit({ type: 'relationship', from: x.from, to: x.to, action: 'lapse', status: this.status(x.from, x.to), together: this.together(x.from, x.to) });
    }
  }

  /** A reset: nobody is together and nothing is asked (Ruling AI). */
  clear(): void {
    this.couples = [];
    this.asks = [];
  }

  serialize(): RelationshipsState { return clone({ couples: this.couples, asks: this.asks }); }

  /** Puts back a saved state; anything else (a snapshot from before Task 7.7) is none. */
  restore(s: unknown): void {
    const st = (s && typeof s === 'object' ? s : {}) as Partial<RelationshipsState>;
    this.couples = Array.isArray(st.couples) ? clone(st.couples) : [];
    this.asks = Array.isArray(st.asks) ? clone(st.asks) : [];
  }
}
