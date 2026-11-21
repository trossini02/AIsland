import type { AgentId } from '../shared/config';

/**
 * A game of tag (Task 7.2, spec §12.3): being "it" lasts until the next tag, or an island hour (a clock hour, Ruling I)
 * after it; nobody may tag back the one who just tagged them for 10 s.
 */
export const TAG = { lastsIslandHours: 1, noTagBackSeconds: 10 };
const EPS = 1e-9;

/** The game as a snapshot keeps it: who is "it", who tagged them, and when (island seconds). */
export interface TagState { it: AgentId; by: AgentId; since: number }

/** Who is "it". Saved in Snapshot.extra.tag; a reset clears it (Ruling AI). */
export class Tag {
  private state: TagState | null = null;

  /** Who is "it" at island time `t`, or null. `hourSec` is an island hour in run seconds (the day length / 24). */
  it(t: number, hourSec: number): AgentId | null {
    const s = this.state;
    return s && t < s.since + TAG.lastsIslandHours * hourSec - EPS ? s.it : null;
  }

  /** True while `by` may not tag `target`: `target` tagged `by` less than TAG.noTagBackSeconds ago. */
  noTagBack(by: AgentId, target: AgentId, t: number): boolean {
    const s = this.state;
    return !!s && s.it === by && s.by === target && t - s.since < TAG.noTagBackSeconds - EPS;
  }

  /** `by` tagged `target` at `t`: the target is "it" now, and the tagger is not. */
  tag(by: AgentId, target: AgentId, t: number): void {
    this.state = { it: target, by, since: t };
  }

  clear(): void { this.state = null; }

  serialize(): TagState | null { return this.state ? { ...this.state } : null; }

  restore(s: TagState | null): void { this.state = s ? { ...s } : null; }
}
