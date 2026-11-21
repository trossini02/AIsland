import { describe, expect, it } from 'vitest';
import type { RunEvent } from '../src/shared/events';
import { decision, testConfig } from '../src/run/testEvents';
import { STEADY_AFTER, endOfDaySummary, tokenSummary } from './smokeTurns';

// Whole-branch review agents I2 and M2: what a smoke run says of its end-of-day turns (Task 2.6), and its tokens per call
// once each agent's history has filled (Ruling OY), split from the end-of-day calls, so a short paid check isn't read low.

type Decision = Extract<RunEvent, { type: 'decision' }>;
const A = 'agent-1' as const;
const B = 'agent-2' as const;
const at = (t: number, id: typeof A | typeof B, input: number, o: { endOfDay?: boolean; skipped?: boolean; repairs?: number } = {}): Decision => {
  const d = decision(t, id, { skipped: o.skipped, repairs: o.repairs }) as Decision;
  return { ...d, usage: { inputTokens: input, cachedInputTokens: input / 2, outputTokens: 100, reasoningTokens: 0 }, ...(o.endOfDay ? { endOfDay: true as const } : {}) };
};

describe('the smoke summary of end-of-day turns', () => {
  it('gives each agent its end-of-day calls: asked, answered, skipped and sent back to be repaired', () => {
    const ds = [at(10, A, 1000), at(20, A, 1000, { endOfDay: true, repairs: 1 }), at(30, A, 1000, { endOfDay: true, skipped: true, repairs: 1 }), at(40, B, 1000, { endOfDay: true })];
    expect(endOfDaySummary(ds, testConfig().agents)).toEqual([
      'end of day: 3 calls',
      '  Red: asked 2, answered 1, skipped 1, sent back to be repaired 2',
      '  Blue: asked 1, answered 1, skipped 0, sent back to be repaired 0',
    ]);
  });

  it('says when there were none (Classic has no sleep, so no end of day)', () => {
    expect(endOfDaySummary([at(10, A, 1000)], testConfig().agents)).toEqual(['end of day: none (an agent is asked once as it lies down to sleep at night)']);
  });
});

describe('the smoke summary of tokens per call', () => {
  it("averages answered decisions, then only each agent's calls after its first STEADY_AFTER, then the end-of-day calls apart", () => {
    expect(STEADY_AFTER).toBe(40);                                   // Ruling OY: the window holds 40 turns
    const warm = Array.from({ length: STEADY_AFTER }, (_, i) => at(i, A, 1000));
    const steady = Array.from({ length: 10 }, (_, i) => at(100 + i, A, 5000));
    const night = at(200, A, 9000, { endOfDay: true });
    const blue = Array.from({ length: 5 }, (_, i) => at(i, B, 2000));          // Blue never fills its window
    expect(tokenSummary([...warm, ...steady, night, ...blue, at(300, B, 7, { skipped: true })])).toEqual([
      'avg tokens per decision: input 1818, cached 909, output 100 (55 answered turns, end of day apart)',
      'steady state (each agent\'s turns after its first 40): input 5000, cached 2500, output 100 (10 turns)',
      'end of day: input 9000, cached 4500, output 100 (1 calls)',
    ]);
  });

  it('says when no agent got past its first STEADY_AFTER turns, and when there was no end of day', () => {
    expect(tokenSummary([at(1, A, 1000)])).toEqual([
      'avg tokens per decision: input 1000, cached 500, output 100 (1 answered turns, end of day apart)',
      "steady state (each agent's turns after its first 40): none yet: run longer (3 island days or more)",
      'end of day: none',
    ]);
  });
});
