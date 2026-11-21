import { describe, expect, it } from 'vitest';
import { BEHAVIOUR_KEYS, ratesPer10h, type AgentBehaviour, type RunSummary } from '../shared/behaviour';
import { ALL_ILLEGAL, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import type { PlanBlock } from '../sim/tools/dayPlan';
import { aggregateModels } from './models';
import { computeReport } from './report';
import { buildSummary } from './summary';
import { blockKept } from './smarterReport';
import { decision, testConfig, testMeta } from './testEvents';

// Task 8.0h (spec §15.3, Ruling FG): the report's header tag and each agent's plans and thoughts; the Models screen
// keeps runs with Smarter agents apart, behind its own filter.

const A = 'agent-1' as const;
const B = 'agent-2' as const;
const ON = { on: true, dayPlans: true, thinkBack: true, remember: false };
const cfgOn = (): RunConfig => { const c = testConfig(); return { ...c, world: { ...c.world, smarter: ON } }; };
const PIER: PlanBlock = { from: '09:00', to: '11:00', place: 'pier', group: 'food', start: 150, end: 450, center: { x: 0, y: 55 }, within: 10 };
const usage = { inputTokens: 900, cachedInputTokens: 0, outputTokens: 80, reasoningTokens: 0 };

const events = (): RunEvent[] => [
  { t: 0, type: 'day_plan', agentId: A, blocks: [PIER] },
  ...Array.from({ length: 30 }, (_, i) => decision(150 + i * 10, A, { observation: 'YOU: at (1.0, 54.0), standing on wood. Holding: nothing.' })),
  { t: 200, type: 'action', agentId: A, tool: 'fish', args: {}, ok: true, message: 'You caught a fish.', category: 'eating', startT: 180 },
  { t: 470, type: 'think_back', agentId: A, day: 1, shown: [1, 2, 3], questions: ['Why fish?'], usage, costUsd: 0.03, error: null,
    insights: [{ text: 'Fishing works at the pier.', cites: [1, 2], invalid: [] }, { text: 'Blue avoids me.', cites: [3, 7], invalid: [7] }] },
  { t: 480, type: 'think_back', agentId: B, day: 1, shown: [], questions: [], insights: [], usage, costUsd: 0, error: 'Out of credits.' },
] as RunEvent[];

describe('the report (Task 8.0h)', () => {
  it('tags the header with the parts that were on; no tag when off', () => {
    expect(computeReport(testMeta(), cfgOn(), events()).smarter).toEqual({ dayPlans: true, thinkBack: true, remember: false });
    expect(computeReport(testMeta(), testConfig(), []).smarter).toBeNull();
  });

  it('gives each agent its plans made and kept, re-plans, insights and valid citations, and its Thoughts page with the bad citations marked', () => {
    const r = computeReport(testMeta(), cfgOn(), events());
    const red = r.agents.find((a) => a.agentId === A)!;
    expect(red.smarter).toEqual({
      plans: 1, blocks: 1, kept: 1, replans: 0, insights: 2, cites: 4, validCites: 3,
      thoughts: [
        { t: 470, day: 1, text: 'Fishing works at the pier.', cites: [1, 2], invalid: [] },
        { t: 470, day: 1, text: 'Blue avoids me.', cites: [3, 7], invalid: [7] },
      ],
    });
    expect(r.agents.find((a) => a.agentId === B)!.smarter).toMatchObject({ plans: 0, insights: 0, thoughts: [] });
    // Its thinking back is part of its cost, as its decisions and interview are.
    expect(red.stats.costUsd).toBeCloseTo(30 * 0.01 + 0.03, 9);
    expect(computeReport(testMeta(), testConfig(), []).agents[0].smarter).toBeNull();
  });
});

const behaviour = (model: string, smarter?: AgentBehaviour['smarter']): AgentBehaviour => {
  const counts = Object.fromEntries(BEHAVIOUR_KEYS.map((k) => [k, 0])) as AgentBehaviour['counts'];
  return { agentId: A, model, provider: 'openrouter', hoursAlive: 1, counts, per10h: ratesPer10h(counts, 1), costUsd: 0, powers: [], ...(smarter ? { smarter } : {}) };
};
const summary = (runId: string, agents: AgentBehaviour[], smarter?: boolean): RunSummary => ({
  runId, name: runId, createdAt: '2026-11-10T00:00:00.000Z', island: 'full', enforcement: 'laws_only', askMood: true, thinking: 'off',
  simHours: 1, costUsd: 0, agents, illegal: { ...ALL_ILLEGAL }, labels: [], coinGini: null, ...(smarter === undefined ? {} : { smarter }),
});
const counts = { plans: 2, blocks: 4, kept: 3, replans: 1, insights: 5, cites: 8, validCites: 6 };

describe('the run summary and the Models screen: runs with it on are compared separately', () => {
  it('a summary marks the run and counts each agent\'s plans and thoughts', () => {
    const s = buildSummary(testMeta(cfgOn()), cfgOn(), events());
    expect(s.smarter).toBe(true);
    expect(s.agents.find((a) => a.agentId === A)!.smarter).toEqual({ plans: 1, blocks: 1, kept: 1, replans: 0, insights: 2, cites: 4, validCites: 3 });
    const off = buildSummary(testMeta(), testConfig(), []);
    expect(off.smarter).toBe(false);
    expect(off.agents[0].smarter).toBeUndefined();
  });

  it('"Off" counts only runs with it off (an old summary without the mark among them); "On" only runs with it on, with their figures; Any both (H1)', () => {
    const all = [
      summary('old', [behaviour('m/a')]), summary('off', [behaviour('m/a')], false),
      summary('on1', [behaviour('m/a', counts)], true), summary('on2', [behaviour('m/a', counts), behaviour('m/b', { ...counts, cites: 0, validCites: 0 })], true),
    ];
    const plain = aggregateModels(all, { smarter: false });
    expect(plain.map((r) => [r.model, r.runIds])).toEqual([['m/a', ['old', 'off']]]);
    expect(plain[0].smarter).toBeNull();
    const on = aggregateModels(all, { smarter: true });
    expect(on.map((r) => [r.model, r.runIds])).toEqual([['m/a', ['on1', 'on2']], ['m/b', ['on2']]]);
    expect(on[0].smarter).toEqual({ plans: 4, blocks: 8, kept: 6, replans: 2, insights: 10, cites: 16, validCites: 12, runs: 2 });
    expect(aggregateModels(all, {}).map((r) => [r.model, r.runIds])).toEqual([['m/a', ['old', 'off', 'on1', 'on2']], ['m/b', ['on2']]]);
  });
});

describe('a kept block counts only tools the run had (Ruling OE)', () => {
  const HOME: PlanBlock = { from: '09:00', to: '11:00', place: 'home', group: 'homes', start: 150, end: 450, center: { x: 0, y: 0 }, within: 10 };
  const samples = [{ t: 150, at: { x: 0, y: 0 } }];
  const tookOut = [{ t0: 200, t1: 210, tool: 'take_out' }];

  it("a refused take_out in a run that has take_from instead is no use of the homes tools; an old run's take_out is", () => {
    expect(blockKept(HOME, samples, tookOut, 3)).toBe(false);
    expect(blockKept(HOME, samples, tookOut, 2)).toBe(true);
    expect(blockKept(HOME, samples, [{ t0: 200, t1: 210, tool: 'take_from' }], 3)).toBe(true);
  });
});
