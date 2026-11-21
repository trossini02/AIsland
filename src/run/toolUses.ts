import type { AgentId } from '../shared/config';
import type { RunEvent } from '../shared/events';
import type { ToolCount } from '../shared/report';

type DecisionEvent = Extract<RunEvent, { type: 'decision' }>;
type ActionEvent = Extract<RunEvent, { type: 'action' }>;

/**
 * Each name's uses per agent (Task 8.0k, Ruling KE), by the name the agent called: every call in the decisions the run
 * kept and used, and how many of them were refused or failed.
 */
export type ToolTally = Map<string, Map<AgentId, ToolCount>>;

const keyOf = (agentId: string, t: number): string => `${agentId}@${t}`;

/**
 * Counts the tool uses (Ruling KE) as the report's one pass hears the kept events (keptIndices), in time order. A use is a
 * call in a decision's reply (`decision.actions`), under the name called: a walk replaced before it arrived, a wait cut
 * short or a walk-first `use` that planted a seed are each one use of what was called, though the log has no action of
 * that name for it. A use is refused when the action that answered it says ok false (Ruling JN). An action answers the
 * decision whose time it carries (`decisionT`, Ruling IE), and within a decision the n-th call of a name is answered by its
 * n-th action of that name: the calls run in the order made, and a call with no action (a replaced walk, a wait that let
 * something go on) only ever leaves the ones after it unanswered too, or is a wait. An agent's actions from before its
 * first one with a decision time (a log, or the part of a run, from before those were logged) answer its latest used
 * decision at or before the moment they began; after that, an action without one came from no decision (a sleep put back
 * after a resume) and answers nothing.
 */
export class ToolUseCounter {
  private readonly ids: ReadonlySet<string>;
  /** The decisions by agent and time: a turn asked again at the same moment (after a resume) keeps the one written last. */
  private readonly decisions = new Map<string, DecisionEvent>();
  /** The actions that answered each decision so far, by its agent-and-time key, in the order heard. */
  private readonly answers = new Map<string, ActionEvent[]>();
  /** Each agent's used decision times so far, in time order: what an action without a decision time is matched by. */
  private readonly times = new Map<string, number[]>();
  /** The agents that have logged an action with a decision time. */
  private readonly dated = new Set<string>();

  constructor(agentIds: readonly AgentId[]) {
    this.ids = new Set(agentIds);
  }

  decision(e: DecisionEvent): void {
    if (!this.ids.has(e.agentId)) return;
    const k = keyOf(e.agentId, e.t);
    this.decisions.set(k, e);
    this.answers.delete(k);              // asked again after a resume: the abandoned answer's actions at this moment went with it
    if (!used(e)) return;
    const list = this.times.get(e.agentId) ?? [];
    this.times.set(e.agentId, list);
    list.push(e.t);
  }

  action(e: ActionEvent): void {
    if (!this.ids.has(e.agentId)) return;
    if (e.decisionT !== undefined) this.dated.add(e.agentId);
    const t = e.decisionT ?? (this.dated.has(e.agentId) ? undefined : latestAtOrBefore(this.times.get(e.agentId) ?? [], e.startT ?? e.t));
    if (t === undefined) return;
    const k = keyOf(e.agentId, t);
    const list = this.answers.get(k) ?? [];
    this.answers.set(k, list);
    list.push(e);
  }

  tally(): ToolTally {
    const tally: ToolTally = new Map();
    for (const d of this.decisions.values()) {
      if (!used(d)) continue;
      const outcomes = this.answers.get(keyOf(d.agentId, d.t)) ?? [];
      const seen = new Map<string, number>();
      for (const { tool } of d.decision?.actions ?? []) {
        const n = seen.get(tool) ?? 0;
        seen.set(tool, n + 1);
        const answer = outcomes.filter((o) => o.tool === tool)[n];
        const per = tally.get(tool) ?? new Map<AgentId, ToolCount>();
        tally.set(tool, per);
        const c = per.get(d.agentId) ?? { uses: 0, refused: 0 };
        per.set(d.agentId, c);
        c.uses++;
        if (answer?.ok === false) c.refused++;
      }
    }
    return tally;
  }
}

/**
 * A decision whose calls ran: skipped and failed ones have no reply, and one logged with an error had its reply dropped
 * (the agent died while the model was thinking).
 */
const used = (d: DecisionEvent): boolean => d.decision !== null && (d.error ?? null) === null;

/** The last of `sorted` (ascending) that is <= t, or undefined when none is. */
function latestAtOrBefore(sorted: readonly number[], t: number): number | undefined {
  let lo = 0, hi = sorted.length;                              // the first index whose time is past t
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? sorted[lo - 1] : undefined;
}
