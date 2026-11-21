import { systemPromptFor } from '../agents/prompt';
import type { AnswerFormat, Decision, ToolCall, Usage } from '../shared/agentTypes';
import { repairedReply } from '../shared/behaviour';
import type { AgentConfig, AgentId, ProviderId, RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { SimClock } from '../sim/clock';
import { toolsFor } from '../sim/tools';
import { keptIndices } from './highlights';

type DecisionEvent = RunEvent & { type: 'decision' };

/**
 * One decision as the owner inspects it (spec §13.1, Task 8.0a): what the agent was shown, what the model answered, and
 * how the app read it.
 */
export interface DecisionView {
  t: number; clock: string; agentId: AgentId; name: string; provider: ProviderId; model: string;
  observation: string; systemPrompt: string; toolNames: string[];
  /**
   * Ruling HV: the log has no `prompt` event for this agent before this decision (a run from before Task 8.0a), so the
   * system prompt and the tool names were rebuilt with this version of the app, which may word them a little differently.
   */
  promptRebuilt: boolean;
  raw: string; actions: ToolCall[]; mood: Decision['mood'] | null;
  /**
   * The agent's own words for this turn (Task 8.5): the `thought` its reply gave, trimmed; null for a skipped turn or a blank
   * one. What the model wrote in its answer, not any hidden reasoning a provider keeps to itself.
   */
  thought: string | null;
  repaired: boolean; skipped: boolean; error: string | null; format: AnswerFormat | null;
  usage: Usage; costUsd: number; latencyMs: number; attempts: number;
  /** Its cost is unknown (final review C1): the model's price is unknown. */
  costUnknown: boolean;
  /** The lines its YOU REMEMBER block reminded it of (Task 8.0h, spec §15.3), as the model got them; none without the block. */
  remembered: string[];
  /** Its agent's end-of-day turn (Stage 2 Task 2.6), asked as it fell asleep at night with only a few tools to use. */
  endOfDay: boolean;
  /**
   * Its run kept the agent's earlier turns in their short form, with no notebook sent (rules version 4 on, Task 4.6); an
   * older run sent its recent turns whole, the first with the notebook.
   */
  shortHistory: boolean;
  /**
   * In a later life (rules version 4 on), how it began (Task 4.7): its first turn opened with the agent's notebook from past
   * lives ('notebook', keep_notebook) or with the news that it was empty ('empty', from_scratch); `first` when no turn of
   * this life was answered before this one, so the opening came just before this observation. Null in life 1, or in an older run.
   */
  newLife: { opening: 'notebook' | 'empty'; first: boolean } | null;
  /** The new life's opening as the model got it, just before the observation (H1); null on any other turn, or in an older log. */
  opening: string | null;
}

/**
 * Where, in `events` as written, that agent's latest decision at or before `t` is, or -1. Only decisions the run kept
 * count (keptIndices, Ruling Z: a resume rewinds to its snapshot). Two at the same time (a turn asked again after a
 * resume) go to the one written last.
 */
function latestIndex(events: RunEvent[], agentId: AgentId, t: number): number {
  let best = -1;
  for (const i of keptIndices(events)) {
    const e = events[i];
    if (e.type === 'decision' && e.agentId === agentId && e.t <= t && (best < 0 || e.t >= events[best].t)) best = i;
  }
  return best;
}

/** How the life of the decision at `index` began, and whether it is that life's first answered turn (DecisionView.newLife). */
function newLifeOf(events: RunEvent[], cfg: RunConfig, agent: AgentConfig, index: number): DecisionView['newLife'] {
  const d = events[index] as DecisionEvent;
  if (cfg.rulesVersion < 4 || d.life < 2) return null;
  const answered = keptIndices(events).some((i) => {
    const e = events[i];
    return i < index && e.type === 'decision' && e.agentId === agent.id && e.life === d.life && !e.skipped;
  });
  return { opening: agent.onReset === 'keep_notebook' ? 'notebook' : 'empty', first: !answered };
}

/** The latest decision of that agent at or before `t` (island seconds) that the run kept, or null before its first. */
export function decisionAt(events: RunEvent[], agentId: AgentId, t: number): DecisionEvent | null {
  const i = latestIndex(events, agentId, t);
  return i < 0 ? null : (events[i] as DecisionEvent);
}

/**
 * The prompt the agent's mind was sending when the decision at `index` was asked: its latest `prompt` event written
 * before it. By the order written, not by time: a turn asked again after a resume is logged at its own, earlier time,
 * after the resume's prompt (Ruling HV); a new life's prompt is logged at its reset, before that life's first turn (Task 4.7).
 */
function sentBefore(events: RunEvent[], agentId: AgentId, index: number): { system: string; toolNames: string[] } | null {
  for (let i = index - 1; i >= 0; i--) {
    const e = events[i];
    if (e.type === 'prompt' && e.agentId === agentId) return e;
  }
  return null;
}

/**
 * The prompt rebuilt with the same function and inputs a run uses (its config, its law and officer, the agent's own tools,
 * the decision's life: Task 4.7).
 */
function rebuilt(cfg: RunConfig, agent: AgentConfig, life: number): { system: string; toolNames: string[] } {
  const tools = toolsFor(cfg, agent.id);
  return { system: systemPromptFor(cfg, agent, tools, life), toolNames: tools.map((tool) => tool.name) };
}

/**
 * That agent's decision at or before `t`, from the run's events as written (never sorted: the order tells which prompt
 * was sent) and its normalized config. Null for an agent not in the run, or before its first decision.
 */
export function inspectDecision(events: RunEvent[], cfg: RunConfig, agentId: AgentId, t: number): DecisionView | null {
  const agent = cfg.agents.find((a) => a.id === agentId);
  if (!agent) return null;
  const i = latestIndex(events, agentId, t);
  if (i < 0) return null;
  const d = events[i] as DecisionEvent;
  const sent = sentBefore(events, agentId, i);
  const prompt = sent ?? rebuilt(cfg, agent, d.life);
  return {
    t: d.t, clock: new SimClock(cfg.dayLengthMinutes * 60).label(d.t), agentId, name: agent.name, provider: agent.provider, model: agent.model,
    observation: d.observation, systemPrompt: prompt.system, toolNames: [...prompt.toolNames], promptRebuilt: sent === null,
    raw: d.raw, actions: (d.decision?.actions ?? []).map(actionView), mood: d.decision?.mood ?? null,
    thought: (typeof d.decision?.thought === 'string' ? d.decision.thought.trim() : '') || null,
    repaired: repairedReply(d), skipped: d.skipped, error: d.error, format: d.format ?? null,
    usage: d.usage, costUsd: d.costUsd, costUnknown: d.costUnknown === true, latencyMs: d.latencyMs, attempts: d.attempts, remembered: rememberedIn(d.observation),
    endOfDay: d.endOfDay === true, shortHistory: cfg.rulesVersion >= 4, newLife: newLifeOf(events, cfg, agent, i),
    opening: typeof d.opening === 'string' && d.opening ? d.opening : null,
  };
}

/** An action as the inspector shows it: its tool and args, and what got it refused, if anything (Rulings LN, LS). */
function actionView(a: ToolCall): ToolCall {
  return {
    tool: a.tool, args: a.args, ...(a.argsText !== undefined ? { argsText: a.argsText } : {}),
    ...(a.outsideArgs?.length ? { outsideArgs: [...a.outsideArgs] } : {}),
  };
}

/** The YOU REMEMBER lines of an observation (Task 8.0h): its bullets after the heading, up to the next line that is none. */
function rememberedIn(observation: string): string[] {
  const lines = observation.split('\n');
  const at = lines.indexOf('YOU REMEMBER:');
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (!l.startsWith('- ')) break;
    out.push(l.slice(2));
  }
  return out;
}
