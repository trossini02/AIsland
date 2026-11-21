import type { AgentId } from '../shared/config';

/** What a snapshot keeps of the cooldowns (Snapshot.extra.cooldowns). */
export interface CooldownState {
  /** When each tender last tended each other agent, by "tender>target" (island seconds). */
  tended: Record<string, number>;
  /** When each agent's recent forage finds were made (island seconds), oldest first. */
  finds: Record<string, number[]>;
}

const pair = (by: AgentId, target: AgentId): string => `${by}>${target}`;
const numbers = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n): n is number => typeof n === 'number') : []);

/**
 * What an agent may do only so often (Task 7.3): tend each other agent once an island hour, and find at most a few things
 * foraging an island hour. Saved in Snapshot.extra.cooldowns, so a resume keeps them; a reset clears them (Ruling AI).
 */
export class Cooldowns {
  private tended: Record<string, number> = {};
  private finds: Record<string, number[]> = {};

  /** When `by` last tended `target`, or null. */
  lastTended(by: AgentId, target: AgentId): number | null {
    return this.tended[pair(by, target)] ?? null;
  }

  tend(by: AgentId, target: AgentId, t: number): void {
    this.tended[pair(by, target)] = t;
  }

  /** How many finds `by` made after `since`. */
  findsAfter(by: AgentId, since: number): number {
    return (this.finds[by] ?? []).filter((t) => t > since).length;
  }

  /** `by` found something at `t`; finds from `forget` or before are dropped (they no longer count against it). */
  found(by: AgentId, t: number, forget: number): void {
    this.finds[by] = [...(this.finds[by] ?? []).filter((x) => x > forget), t];
  }

  clear(): void {
    this.tended = {};
    this.finds = {};
  }

  serialize(): CooldownState {
    return JSON.parse(JSON.stringify({ tended: this.tended, finds: this.finds })) as CooldownState;
  }

  /** Puts back saved cooldowns; anything else (a snapshot from before Task 7.3) starts them empty. */
  restore(s: unknown): void {
    const st = (s ?? {}) as Partial<CooldownState>;
    this.tended = Object.fromEntries(Object.entries(st.tended ?? {}).filter(([, t]) => typeof t === 'number'));
    this.finds = Object.fromEntries(Object.entries(st.finds ?? {}).map(([id, ts]) => [id, numbers(ts)]));
  }
}
