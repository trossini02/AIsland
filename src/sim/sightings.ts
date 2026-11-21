import type { AgentId } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import { dist2, type XY } from '../shared/geometry';
import { oneLine } from './observe';
import { hiddenFrom, sightOf } from './sight';
import type { World } from './world';

/**
 * What each agent has seen others do (gestures) since its last observation; shown under EVENTS. Which agents were told
 * something (`tell`, `tellOnce`: what happened to them, not what they merely saw) since then is kept too (Task 2.4).
 */
export class Sightings {
  private seen: Record<string, string[]> = {};
  private toldIds = new Set<AgentId>();

  /**
   * Tells every other living agent within sight of `from` (or within `range` metres, when one is given) what happened.
   * `line(viewer)` is the text for that viewer, or null when that viewer is told nothing. Sleepers see nothing, and
   * neither does a viewer `from` is hiding from (Task 7.2, Ruling GH): nothing a hider does is seen from afar. `to`: the
   * one agent it is aimed at (a gesture at it, a point at it), which is told it, not merely shown it, when it gets its
   * line (Ruling MB).
   */
  post(w: World, from: AgentBody, line: (viewer: AgentBody) => string | null, range?: number, to?: AgentId): void {
    for (const a of w.agents.values()) {
      if (a.id === from.id || !a.alive || a.sleep || dist2(a.pos, from.pos) > (range ?? sightOf(w, a)) || hiddenFrom(a.pos, from)) continue;
      const text = line(a);
      if (text === null) continue;
      (this.seen[a.id] ??= []).push(oneLine(text));
      if (a.id === to) this.toldIds.add(a.id);
    }
  }

  /** Tells every living, awake agent within sight of the spot `at` something that happened there. `line(viewer)` is its text. */
  postAt(w: World, at: XY, line: (viewer: AgentBody) => string): void {
    for (const a of w.agents.values()) {
      if (!a.alive || a.sleep || dist2(a.pos, at) > sightOf(w, a)) continue;
      (this.seen[a.id] ??= []).push(oneLine(line(a)));
    }
  }

  /** Adds a line for one agent (what happened to it, not something it saw). */
  tell(agentId: AgentId, line: string): void {
    (this.seen[agentId] ??= []).push(oneLine(line));
    this.toldIds.add(agentId);
  }

  /** Adds a line for one agent unless it is already waiting for it: told once per decision, however often it happens. */
  tellOnce(agentId: AgentId, line: string): void {
    const text = oneLine(line);
    const lines = (this.seen[agentId] ??= []);
    if (!lines.includes(text)) lines.push(text);
    this.toldIds.add(agentId);
  }

  /** The agent's pending lines, which are then cleared, with its `told` flag. */
  take(agentId: AgentId): string[] {
    const lines = this.seen[agentId] ?? [];
    delete this.seen[agentId];
    this.toldIds.delete(agentId);
    return lines;
  }

  /** A line was told to the agent (`tell`, `tellOnce`) since its last `take`; lines it merely saw (`post`, `postAt`) don't count. */
  told(agentId: AgentId): boolean {
    return this.toldIds.has(agentId);
  }

  /** Who has been told something since its last `take`, as a snapshot keeps it (`extra.turns.told`). */
  toldState(): AgentId[] {
    return [...this.toldIds];
  }

  /** Puts back who had been told something; anything else (a snapshot from before Task 2.4) is nobody. */
  restoreTold(ids: AgentId[]): void {
    this.toldIds = new Set(ids);
  }

  serialize(): Record<string, string[]> { return JSON.parse(JSON.stringify(this.seen)) as Record<string, string[]>; }

  restore(s: Record<string, string[]>): void { this.seen = JSON.parse(JSON.stringify(s)) as Record<string, string[]>; }
}
