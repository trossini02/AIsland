import { AgentMemory, type MemoryState } from '../agents/memory';
import type { Notebook } from '../agents/notebook';
import { smarterOn, type AgentId, type RunConfig } from '../shared/config';
import { DayPlans } from '../sim/tools/dayPlan';
import type { RoundEntry } from './rounds';

/**
 * Smarter agents in a run (spec §15.3, Task 8.0h, Rulings FG, IL, IM): each agent's memories and the day plans. The same for
 * every agent; a part that isn't ticked is absent everywhere. Thinking back is retired (Stage 2 Task 2.6): every agent now
 * gets one end-of-day call as it falls asleep at night, whatever this switch says, and a run never thinks back.
 */

/**
 * What a snapshot's `extra.smarter` holds: each agent's memories, its Thoughts page (written by thinking back in older
 * runs), the plans, and the result lines of its refused or failed actions still waiting for its next observation (Ruling
 * JN; none in older runs). `thinkDay`, the day each agent last thought back, is in snapshots from before Task 2.6: read
 * and ignored.
 */
export interface SmarterState {
  memories: Record<string, MemoryState>; thoughts: Record<string, string[]>; plans: unknown;
  thinkDay?: Record<string, number>;
  failed?: Record<string, string[]>;
}

/** At most this many refused results wait per agent: more than any observation shows, so none that matters is dropped. */
const FAILED_KEEP = 50;

/** What the run lends: each agent's notebook, whose Thoughts page a snapshot keeps. */
export interface SmarterDeps {
  notebookOf: (id: AgentId) => Notebook;
}

/** Whether a run has anything of Smarter agents: the switch on with day plans or remembering ticked (thinking back is retired). */
export const smarterRun = (cfg: RunConfig): boolean => smarterOn(cfg.world, 'dayPlans') || smarterOn(cfg.world, 'remember');

export class SmarterRun {
  /** The day plans, with day plans ticked; null otherwise (no plan_day, no plan line). */
  readonly dayPlans: DayPlans | null;
  private readonly memories = new Map<AgentId, AgentMemory>();
  /** Each agent's result lines of refused or failed actions that no applied turn has shown it yet (Ruling JN). */
  private readonly failed = new Map<AgentId, string[]>();

  constructor(private readonly cfg: RunConfig, private readonly deps: SmarterDeps, saved?: Partial<SmarterState>) {
    this.dayPlans = smarterOn(cfg.world, 'dayPlans') ? new DayPlans() : null;
    const remembers = smarterOn(cfg.world, 'remember');
    const names = cfg.agents.map((a) => a.name);                   // what the app's sentences name (Ruling JJ)
    for (const a of cfg.agents) {
      if (!remembers) continue;
      this.memories.set(a.id, saved?.memories?.[a.id] ? AgentMemory.from(saved.memories[a.id], names) : new AgentMemory(names));
      if (saved?.failed?.[a.id]?.length) this.failed.set(a.id, [...saved.failed[a.id]]);
    }
    this.dayPlans?.restore(saved?.plans);
  }

  /** The agent's memories, with remembering on; null otherwise. */
  memoryOf(id: AgentId): AgentMemory | null { return this.memories.get(id) ?? null; }

  /**
   * A turn applied, asked at `t`: the agent's observation becomes its memories, and the ones it was reminded of are
   * refreshed. Only here, so a turn never applied (a pause rewinds it) leaves no trace.
   */
  afterTurn(entry: RoundEntry, t: number): void {
    const id = entry.agent.cfg.id;
    const m = this.memories.get(id);
    if (!m) return;
    m.refresh(entry.recalled, t);
    m.add(entry.observation, t, this.takeFailed(id, entry.consumed));
  }

  /**
   * An action was logged: one that was refused or failed is noted by its result line ("tool: message", as the queue
   * writes it), so the memory it becomes weighs as routine (Ruling JN). From the run's own result data, never the words.
   */
  noteAction(e: { agentId: AgentId; tool: string; message: string; ok: boolean }): void {
    if (e.ok || !this.memories.has(e.agentId)) return;
    const lines = this.failed.get(e.agentId) ?? [];
    lines.push(`${e.tool}: ${e.message}`);
    this.failed.set(e.agentId, lines.slice(-FAILED_KEEP));
  }

  /** The agent's waiting results were dropped (it died): so are its notes of the refused ones among them. */
  resultsDropped(id: AgentId): void { this.failed.delete(id); }

  /** The refused results among the lines an observation took, each taken once; the rest wait for a later one. */
  private takeFailed(id: AgentId, consumed: readonly string[]): string[] {
    const waiting = this.failed.get(id);
    if (!waiting?.length) return [];
    const out: string[] = [];
    for (const line of consumed) {
      const i = waiting.indexOf(line);
      if (i < 0) continue;
      out.push(line);
      waiting.splice(i, 1);
    }
    return out;
  }

  /**
   * A reset (R-OF1, Task 4.7, reversing Ruling IM's "memories follow the notebook"): every agent's memories are wiped,
   * keep_notebook agents too, since only the notebook crosses a reset (its Thoughts page goes with it), and every plan
   * starts again.
   */
  reset(): void {
    for (const m of this.memories.values()) m.clear();
    this.dayPlans?.clear();
    this.failed.clear();                                            // a reset drops every waiting result
  }

  serialize(): SmarterState {
    const ids = this.cfg.agents.map((a) => a.id);
    return {
      memories: Object.fromEntries([...this.memories].map(([id, m]) => [id, m.serialize()])),
      thoughts: Object.fromEntries(ids.map((id) => [id, [...this.deps.notebookOf(id).thoughts]])),
      plans: this.dayPlans?.serialize() ?? {},
      failed: Object.fromEntries([...this.failed].filter(([, lines]) => lines.length > 0).map(([id, lines]) => [id, [...lines]])),
    };
  }
}
