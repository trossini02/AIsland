import type { AgentId } from '../shared/config';

/** One pinned note. Later tasks add fields (automatic event notices, vandalism) beside these. */
export interface Notice {
  id: string;                 // notice#n
  author: AgentId;
  t: number;                  // island seconds when it was posted
  text: string;
  reactions: { agentId: AgentId; word: string }[];
  removed: boolean;
  /** Set on notices the game wrote itself (event listings); the trackers do not count them as posts. */
  auto?: boolean;
  /** An event's listing names its event (Task 4.8): reading it makes the reader know of the event. */
  eventId?: string;
}

interface BoardState { next: number; notices: Notice[]; read: Record<string, string[]>; lifeStartT?: number }

/** The island's one public board: every board object shows the same notices. */
export class NoticeBoard {
  private next = 1;
  private notices: Notice[] = [];
  private read: Record<string, Set<string>> = {};
  /** When the current life began: an agent's own notes from before then are news to it. */
  private lifeStartT = 0;

  post(author: AgentId, text: string, t: number, auto = false, eventId?: string): Notice {
    const n: Notice = {
      id: `notice#${this.next++}`, author, t, text, reactions: [], removed: false, ...(auto ? { auto: true } : {}), ...(eventId ? { eventId } : {}),
    };
    this.notices.push(n);
    return n;
  }

  /** One reaction per agent per notice: a new word replaces the old one. Null when there is no such notice. */
  react(id: string, agentId: AgentId, word: string): Notice | null {
    const n = this.notices.find((x) => x.id === id && !x.removed);
    if (!n) return null;
    const mine = n.reactions.find((r) => r.agentId === agentId);
    if (mine) mine.word = word; else n.reactions.push({ agentId, word });
    return n;
  }

  /** Takes a notice down (it stays on record, marked `removed`). Null when there is no such notice still up. */
  remove(id: string): Notice | null {
    const n = this.notices.find((x) => x.id === id && !x.removed);
    if (!n) return null;
    n.removed = true;
    return n;
  }

  /** Every notice still up, newest first. */
  list(): Notice[] {
    return this.notices.filter((n) => !n.removed).reverse();
  }

  /** Notices the agent has not read yet: by others, or its own from a past life (notes to its future self). */
  unreadFor(agentId: AgentId): number {
    const seen = this.read[agentId];
    const news = (n: Notice) => n.author !== agentId || n.t < this.lifeStartT;
    return this.notices.filter((n) => !n.removed && news(n) && !seen?.has(n.id)).length;
  }

  markRead(agentId: AgentId): void {
    this.read[agentId] = new Set(this.notices.map((n) => n.id));
  }

  /** A reset at island time t: every agent forgets what it read, and the notices stay only if the island does. Ids keep counting. */
  newLife(keepNotices: boolean, t: number): void {
    this.read = {};
    this.lifeStartT = t;
    if (!keepNotices) this.notices = [];
  }

  serialize(): BoardState {
    return JSON.parse(JSON.stringify({
      next: this.next, notices: this.notices, lifeStartT: this.lifeStartT,
      read: Object.fromEntries(Object.entries(this.read).map(([k, v]) => [k, [...v]])),
    })) as BoardState;
  }

  restore(s: unknown): void {
    const b = s as BoardState;
    this.next = b.next;
    this.notices = JSON.parse(JSON.stringify(b.notices)) as Notice[];
    this.read = Object.fromEntries(Object.entries(b.read).map(([k, v]) => [k, new Set(v)]));
    this.lifeStartT = b.lifeStartT ?? 0;
  }
}
