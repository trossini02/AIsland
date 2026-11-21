import { describe, expect, it } from 'vitest';
import type { RunConfig } from '../src/shared/config';
import type { PlanBlock, RunEvent } from '../src/shared/events';
import { decision, testConfig } from '../src/run/testEvents';
import { smarterSummary } from './smokeSmarter';

// Task 8.0hB: what a smoke run with --smarter says of its plans, as the report computes them. Thinking back is retired
// (Ruling LG; whole-branch review agents I2): no new run has it, so the summary has no columns for it.

const A = 'agent-1' as const;
const B = 'agent-2' as const;
const on = (parts: Partial<RunConfig['world']['smarter']> = {}): RunConfig => {
  const c = testConfig();
  return { ...c, world: { ...c.world, smarter: { on: true, dayPlans: true, thinkBack: false, remember: true, ...parts } } };
};
const PIER: PlanBlock = { from: '09:00', to: '11:00', place: 'pier', group: 'food', start: 150, end: 450, center: { x: 0, y: 55 }, within: 10 };
const usage = { inputTokens: 900, cachedInputTokens: 0, outputTokens: 80, reasoningTokens: 0 };
const events = (): RunEvent[] => [
  { t: 0, type: 'day_plan', agentId: A, blocks: [PIER] },
  ...Array.from({ length: 30 }, (_, i) => decision(150 + i * 10, A, { observation: 'YOU: at (1.0, 54.0), standing on wood. Holding: nothing.' })),
  { t: 200, type: 'action', agentId: A, tool: 'fish', args: {}, ok: true, message: 'You caught a fish.', category: 'eating', startT: 180 },
  { t: 470, type: 'think_back', agentId: A, day: 1, shown: [1, 2, 3], questions: ['Why fish?'], usage, costUsd: 0, error: null,
    insights: [{ text: 'Fishing works at the pier.', cites: [1, 2], invalid: [] }, { text: 'Blue avoids me.', cites: [3, 7], invalid: [7] }] },
  { t: 480, type: 'think_back', agentId: B, day: 1, shown: [], questions: [], insights: [], usage, costUsd: 0, error: 'Out of credits.' },
] as RunEvent[];

describe('the smoke summary of Smarter agents', () => {
  it('says only that it was off, when it was', () => {
    expect(smarterSummary(events(), testConfig(), 600)).toEqual(['smarter agents: off']);
  });

  it('gives each agent its plans, kept blocks and re-plans, and nothing of thinking back', () => {
    expect(smarterSummary(events(), on(), 600)).toEqual([
      'smarter agents: on (day plans, remembering)',
      '  Red: plans 1, blocks judged 1, kept 1, re-plans 0',
      '  Blue: plans 0, blocks judged 0, kept 0, re-plans 0',
    ]);
  });

  it('names only the parts that were ticked', () => {
    expect(smarterSummary([], on({ dayPlans: false }), 600)[0]).toBe('smarter agents: on (remembering)');
  });
});
