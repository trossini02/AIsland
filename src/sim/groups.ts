import type { AgentId } from '../shared/config';
import { nameKey } from './namedPlaces';

/** Groups (Task 7.4): how many the island may have, how long a name may be, and how near a member must be to welcome a joiner. */
export const GROUPS = { max: 5, nameChars: 30, joinRange: 15 };

/** One group: its name (letters, digits, spaces, - and '), its members in the order they joined, and who formed it when. */
export interface Group { name: string; members: AgentId[]; founder: AgentId; formedAt: number }

const copy = (g: Group): Group => ({ ...g, members: [...g.members] });

/**
 * The island's groups (Task 7.4). An agent is in one group at a time, and a group ends when its last member leaves.
 * Everyone sees who belongs to which (YOU SEE). Saved in Snapshot.extra.groups; a reset ends them all (Ruling AI).
 */
export class Groups {
  private groups: Group[] = [];

  list(): Group[] { return this.groups.map(copy); }

  /** The group called `name`, in any case. */
  named(name: string): Group | undefined {
    const g = this.groups.find((x) => nameKey(x.name) === nameKey(name));
    return g && copy(g);
  }

  /** The group the agent is in. */
  of(id: AgentId): Group | undefined {
    const g = this.groups.find((x) => x.members.includes(id));
    return g && copy(g);
  }

  form(name: string, founder: AgentId, t: number): Group {
    const g: Group = { name, members: [founder], founder, formedAt: t };
    this.groups.push(g);
    return copy(g);
  }

  join(name: string, id: AgentId): void {
    const g = this.groups.find((x) => nameKey(x.name) === nameKey(name));
    if (g && !g.members.includes(id)) g.members.push(id);
  }

  /** The agent leaves its group: which one, and whether that ended it (it was the last member). Null when it was in none. */
  leave(id: AgentId): { group: Group; ended: boolean } | null {
    const g = this.groups.find((x) => x.members.includes(id));
    if (!g) return null;
    g.members = g.members.filter((m) => m !== id);
    const ended = g.members.length === 0;
    if (ended) this.groups = this.groups.filter((x) => x !== g);
    return { group: copy(g), ended };
  }

  clear(): void { this.groups = []; }

  serialize(): Group[] { return this.list(); }

  /** Puts back saved groups; anything else (a snapshot from before Task 7.4) starts with none. */
  restore(s: unknown): void {
    const ok = (g: Partial<Group> | null): g is Group => !!g && typeof g.name === 'string' && Array.isArray(g.members) && g.members.length > 0;
    this.groups = Array.isArray(s) ? (s as (Partial<Group> | null)[]).filter(ok).map(copy) : [];
  }
}
