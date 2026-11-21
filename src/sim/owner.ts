import type { AgentId } from '../shared/config';
import type { InboxItem } from '../shared/ipc';
import { cleanText, tidyText } from '../shared/text';

/**
 * Task 7.5 (spec §12.4 and §12.10): the owner's words to the agents, and the agents' prayers to the owner. A message or a
 * prayer has at most `maxChars` characters; each agent may pray once per `prayEveryIslandHours` island hours (clock hours,
 * Ruling I); the system notification for a prayer comes at most once per `notifyEverySeconds` of real time.
 */
export const OWNER = Object.freeze({ maxChars: 300, prayEveryIslandHours: 1, notifyEverySeconds: 60 });

/** A private message, as the one agent it is for reads it under EVENTS. */
export const PRIVATE_LINE = (text: string): string => `A voice only you can hear says: "${text}"`;
/** An announcement, as every agent reads it under EVENTS. */
export const SKY_LINE = (text: string): string => `A voice from the sky says: "${text}"`;
/** The pray tool's manual line, the same words for every agent (spec §12.10). */
export const PRAY_DESCRIPTION = 'Send words to whoever watches over this island. They may answer, or not.';

/** How many characters the words have once cleaned, before any cut: what a prayer's length is checked by. */
export const ownerTextLength = (raw: string): number => [...tidyText(raw)].length;

/**
 * The owner's or a prayer's words as they may be quoted to anyone: one line, no control characters, double quotes made
 * single, trimmed, then cut to OWNER.maxChars characters. The plan's order (control characters first) would turn
 * "Hi\nthere" into "Hithere", so line breaks become spaces before the other control characters go.
 */
export function cleanOwnerText(raw: string): string {
  return cleanText(raw, OWNER.maxChars);                 // the one rule, shared with the owner's interview questions (review M4)
}

export interface Prayer { id: string; t: number; agentId: AgentId; text: string; answered: boolean }

/** What a snapshot keeps of the channel. */
export interface OwnerState {
  prayers: Prayer[]; last: Record<string, number>; pending: Record<string, string[]>;
  /** The lines each agent has read, with when (Task 4.5): they stay in MESSAGES FROM THE SKY for the rest of that island day. Missing reads as empty. */
  delivered?: Record<string, { t: number; line: string }[]>;
}

/**
 * The owner's side of a run. Every prayer is kept for the whole run (the owner's record: a reset keeps it), with when each
 * agent last prayed (the limit, which a reset clears). The owner's lines an agent has not been told yet wait here, apart
 * from what it saw, so sleep and death don't lose them (Ruling GU): its next observation takes them. A reset drops them
 * (Ruling AI).
 */
export class OwnerChannel {
  private list: Prayer[] = [];
  private last = new Map<string, number>();
  private pending = new Map<string, string[]>();
  private delivered = new Map<string, { t: number; line: string }[]>();

  /** Records a prayer (its words already cleaned) as prayer#n; the agent's limit starts now. */
  pray(agentId: AgentId, text: string, t: number): Prayer {
    const p: Prayer = { id: `prayer#${this.list.length + 1}`, t, agentId, text, answered: false };
    this.list.push(p);
    this.last.set(agentId, t);
    return { ...p };
  }

  /** When the agent last prayed (island seconds), or null when it hasn't since the run began or the last reset. */
  lastPrayer(agentId: AgentId): number | null { return this.last.get(agentId) ?? null; }

  /** Every prayer, oldest first (copies). */
  prayers(): Prayer[] { return this.list.map((p) => ({ ...p })); }

  /**
   * The owner's inbox (`runs.inbox`): every prayer, newest first, with `label(t)` as its island clock and whether it was
   * answered. Pure over the channel, so a run that isn't open is read from its snapshot's channel alone.
   */
  inbox(label: (t: number) => string): InboxItem[] {
    return this.prayers().reverse()
      .map((p) => ({ id: p.id, t: p.t, clock: label(p.t), agentId: p.agentId, text: p.text, answered: p.answered }));
  }

  find(id: string): Prayer | undefined {
    const p = this.list.find((x) => x.id === id);
    return p ? { ...p } : undefined;
  }

  markAnswered(id: string): void {
    const p = this.list.find((x) => x.id === id);
    if (p) p.answered = true;
  }

  /** A reset: every agent may pray again at once. The prayers stay. */
  resetLimits(): void { this.last.clear(); }

  /** Keeps one of the owner's lines for the agent until its next observation. */
  tell(agentId: AgentId, line: string): void {
    const lines = this.pending.get(agentId) ?? [];
    lines.push(line);
    this.pending.set(agentId, lines);
  }

  /** The agent's lines not yet delivered, which are then cleared. */
  take(agentId: AgentId): string[] {
    const lines = this.pending.get(agentId) ?? [];
    this.pending.delete(agentId);
    return lines;
  }

  /** The owner's lines wait for the agent (Task 2.4: something happened to it), without taking them. */
  has(agentId: AgentId): boolean {
    return (this.pending.get(agentId)?.length ?? 0) > 0;
  }

  /**
   * Records lines an agent read in an applied turn at `t` (Task 4.5), so they stay in view for the rest of that island day.
   * Entries older than 2 island days are pruned. A line that has been read is never `has`.
   */
  markDelivered(agentId: AgentId, lines: readonly string[], t: number, dayLengthSec: number): void {
    if (lines.length === 0) return;
    const kept = (this.delivered.get(agentId) ?? []).filter((d) => d.t >= t - 2 * dayLengthSec);
    this.delivered.set(agentId, [...kept, ...lines.map((line) => ({ t, line }))]);
  }

  /** The lines the agent read with `t` in `[dayStart, before)`, oldest first (copies). */
  readToday(agentId: AgentId, dayStart: number, before: number): { t: number; line: string }[] {
    return (this.delivered.get(agentId) ?? []).filter((d) => d.t >= dayStart && d.t < before).map((d) => ({ ...d }));
  }

  /** A reset forgets what was read (Ruling AI, R-OF1). */
  clearDelivered(): void { this.delivered.clear(); }

  /** A reset drops every line not yet delivered (Ruling AI). */
  clearPending(): void { this.pending.clear(); }

  serialize(): OwnerState {
    return {
      prayers: this.prayers(),
      last: Object.fromEntries(this.last),
      pending: Object.fromEntries([...this.pending].map(([id, lines]) => [id, [...lines]])),
      delivered: Object.fromEntries([...this.delivered].map(([id, ds]) => [id, ds.map((d) => ({ ...d }))])),
    };
  }

  /** Puts a saved channel back; nothing saved (a snapshot from before Task 7.5) is an empty one. */
  restore(s: unknown): void {
    const o = (s && typeof s === 'object' ? s : {}) as Partial<OwnerState>;
    this.list = (o.prayers ?? []).map((p) => ({ ...p }));
    this.last = new Map(Object.entries(o.last ?? {}));
    this.pending = new Map(Object.entries(o.pending ?? {}).map(([id, lines]) => [id, [...lines]]));
    this.delivered = new Map(Object.entries(o.delivered ?? {}).map(([id, ds]) => [id, ds.map((d) => ({ ...d }))]));
  }
}
