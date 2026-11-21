import type { AgentId } from '../shared/config';
import type { RunEventBody } from '../shared/events';
import type { NoticeBoard } from './noticeBoard';
import type { Sightings } from './sightings';
import type { World } from './world';

/** Votes (Task 7.4): how long one stays open, how many options it has, and how long its words may be. */
export const VOTE = { lastsIslandHours: 1, minOptions: 2, maxOptions: 4, questionChars: 120, optionChars: 30 };

/**
 * One vote. `question` and `options` are already safe to quote (one line, no double quotes). `ballots`: each voter's
 * option, kept for the report only; agents only ever see the totals. `closesAt` is in island seconds.
 */
export interface Vote {
  id: string; caller: AgentId; question: string; options: string[]; ballots: Partial<Record<AgentId, string>>;
  openedAt: number; closesAt: number; closed: boolean;
}

interface VotesState { next: number; votes: Vote[] }

const copy = (v: Vote): Vote => ({ ...v, options: [...v.options], ballots: { ...v.ballots } });

/** A saved vote, checked field by field, or null for anything else. */
function voteOf(v: unknown): Vote | null {
  const x = v as Partial<Vote> | null;
  const strings = (a: unknown): a is string[] => Array.isArray(a) && a.every((s) => typeof s === 'string');
  if (!x || typeof x.id !== 'string' || typeof x.caller !== 'string' || typeof x.question !== 'string' || !strings(x.options)) return null;
  if (typeof x.closesAt !== 'number' || typeof x.closed !== 'boolean' || !x.ballots || typeof x.ballots !== 'object') return null;
  const ballots = Object.fromEntries(Object.entries(x.ballots).filter(([, o]) => typeof o === 'string' && x.options!.includes(o)));
  return { id: x.id, caller: x.caller, question: x.question, options: [...x.options], ballots, openedAt: typeof x.openedAt === 'number' ? x.openedAt : 0, closesAt: x.closesAt, closed: x.closed };
}

/** "Yes 3, No 1": each option with its votes, in the order the vote gave them. */
export const tally = (v: Vote, counts: Record<string, number>): string => v.options.map((o) => `${o} ${counts[o] ?? 0}`).join(', ');

/**
 * The island's votes (Task 7.4): called and cast with the notice board's tools, closed by the run once their island hour
 * is up. Saved in Snapshot.extra.votes; a reset drops them all (Ruling AI), and ids keep counting.
 */
export class Votes {
  private next = 1;
  private votes: Vote[] = [];

  call(caller: AgentId, question: string, options: string[], t: number, closesAt: number): Vote {
    const v: Vote = { id: `vote#${this.next++}`, caller, question, options: [...options], ballots: {}, openedAt: t, closesAt, closed: false };
    this.votes.push(v);
    return v;
  }

  find(id: string): Vote | undefined { return this.votes.find((v) => v.id === id); }

  cast(v: Vote, voter: AgentId, option: string): void { v.ballots[voter] = option; }

  /** How many voted for each option. */
  counts(v: Vote): Record<string, number> {
    const out: Record<string, number> = Object.fromEntries(v.options.map((o) => [o, 0]));
    for (const o of Object.values(v.ballots)) if (o !== undefined && o in out) out[o]++;
    return out;
  }

  /**
   * Closes the votes whose time is up: the result is pinned on the board as an automatic notice (no post of anyone's,
   * Ruling AZ), every living agent is told it under EVENTS, and a `vote` event carries the counts.
   */
  step(w: World, board: NoticeBoard | undefined, sightings: Sightings | undefined, emit: (e: RunEventBody) => void): void {
    for (const v of this.votes) {
      if (v.closed || w.t < v.closesAt - 1e-9) continue;
      v.closed = true;
      const counts = this.counts(v);
      const result = tally(v, counts);
      board?.post(v.caller, `Vote ${v.id} closed: "${v.question}" ${result}.`, w.t, true);
      for (const a of w.agents.values()) if (a.alive) sightings?.tell(a.id, `The vote "${v.question}" closed: ${result}.`);
      emit({ type: 'vote', action: 'close', voteId: v.id, agentId: null, question: v.question, options: [...v.options], counts });
    }
  }

  /** A reset: every vote goes. Ids keep counting. */
  clear(): void { this.votes = []; }

  serialize(): VotesState { return { next: this.next, votes: this.votes.map(copy) }; }

  /** Puts back saved votes; anything else (a snapshot from before Task 7.4) starts with none. */
  restore(s: unknown): void {
    const st = (s ?? {}) as Partial<VotesState>;
    this.votes = Array.isArray(st.votes) ? st.votes.map(voteOf).filter((v): v is Vote => v !== null) : [];
    this.next = typeof st.next === 'number' ? st.next : this.votes.length + 1;
  }
}
