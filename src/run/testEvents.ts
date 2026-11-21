import type { AnswerFormat, ToolCall } from '../shared/agentTypes';
import { SMARTER_OFF, defaultAgent, defaultRunConfig, fullWorld } from '../shared/config';
import type { AgentId, RunConfig } from '../shared/config';
import type { ActivityCategory, RunEvent, RunMeta } from '../shared/events';

/**
 * Builders for synthetic event logs used by the report, highlight and export tests. Their run has Smarter agents off (on in
 * every preset since Task 4.7), as those tests were written for; the Smarter tests switch it on themselves.
 */
export const testConfig = (askMood = true): RunConfig => ({
  ...defaultRunConfig({ ...fullWorld(1), smarter: { ...SMARTER_OFF } }),
  askMood,
  paceSeconds: 30,
  agents: [defaultAgent(0, 'fake', 'x/y'), defaultAgent(1, 'fake', 'p/q')],
});

export const testMeta = (cfg: RunConfig = testConfig()): RunMeta => ({
  id: 'run-1', name: cfg.name, createdAt: '2026-11-09T00:00:00.000Z', status: 'finished', pauseReason: null, pauseMessage: null,
  simSeconds: 600, realSeconds: 10, costUsd: 0.5, life: 1, spendingLimitUsd: null, clockLabel: 'Day 1, 12:00',
  agents: cfg.agents.map((a) => ({ id: a.id, name: a.name, color: a.color, provider: a.provider, model: a.model })),
});

const usage = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 };

export const decision = (t: number, agentId: AgentId, o: {
  mood?: { word: string; pleasant: number; strength: number }; cost?: number; skipped?: boolean; life?: number; thought?: string;
  format?: AnswerFormat; attempts?: number;
  /** How many reply repairs it took (Ruling ID); left out, the event is as older logs wrote it, with none. */
  repairs?: number;
  /** What the agent was shown (its YOU line says where it was); empty when left out. */
  observation?: string;
  /** The calls its reply made (Ruling KE counts them as tool uses); none when left out. */
  actions?: ToolCall[];
  /** Why its answer wasn't used though it had one (the agent died while the model was thinking). */
  error?: string;
} = {}): RunEvent => ({
  t, type: 'decision', agentId, life: o.life ?? 1, observation: o.observation ?? '', raw: '',
  decision: o.skipped ? null : { thought: o.thought ?? 'hm', mood: o.mood ?? null, actions: o.actions ?? [] },
  error: o.skipped ? 'timeout' : o.error ?? null, usage, costUsd: o.cost ?? 0.01, latencyMs: 5, attempts: o.attempts ?? 1, skipped: o.skipped ?? false,
  ...(o.format ? { format: o.format } : {}),
  ...(o.repairs !== undefined ? { repairs: o.repairs } : {}),
});

export const action = (t: number, agentId: AgentId, tool: string, o: {
  ok?: boolean; message?: string; category?: ActivityCategory; args?: Record<string, unknown>; startT?: number;
  /** The time of the decision whose call it was (Ruling IE); left out, as a call no decision made, or an older log's. */
  decisionT?: number;
} = {}): RunEvent => ({
  t, type: 'action', agentId, tool, args: o.args ?? {}, ok: o.ok ?? true, message: o.message ?? 'done', category: o.category ?? 'exploring',
  ...(o.startT !== undefined ? { startT: o.startT } : {}),
  ...(o.decisionT !== undefined ? { decisionT: o.decisionT } : {}),
});

export const notebook = (t: number, agentId: AgentId, mode: 'append' | 'replace', text: string): RunEvent => ({
  t, type: 'notebook', agentId, mode, text, length: text.length,
});

/** The bullets under `head` (as "EVENTS:") in an observation or a kept turn, without their "- ": up to the next line that is none. */
export function section(text: string, head: string): string[] {
  const lines = text.split('\n');
  const at = lines.indexOf(head);
  if (at < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    if (!l.startsWith('- ')) break;
    out.push(l.slice(2));
  }
  return out;
}
