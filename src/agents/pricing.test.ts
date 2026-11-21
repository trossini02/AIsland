import { describe, it, expect } from 'vitest';
import {
  ESTIMATE, INTERVIEW_ESTIMATE, REMEMBER_ESTIMATE, cachedInputPerDecision, costPerDecision, estimateRun, interviewCostPerAgent, priceFor,
  rememberCostPerDecision,
} from './pricing';
import { WINDOW } from './mind';
import { CLAUDE } from '../run/promptSize';
import { bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld } from '../shared/config';
import { extraTools } from '../shared/toolCatalogue';
import type { AgentId, ProviderId, RunConfig, SlotIndex } from '../shared/config';
import type { PricePerM } from '../shared/agentTypes';

const haiku = { input: 0.10, output: 0.50, cacheRead: 0.01, reasoning: null };
const sonnet = { input: 2, output: 10, cacheRead: 0.2, reasoning: null };
const opus = { input: 4, output: 20, cacheRead: 0.2, reasoning: null };

function cfgWith(agents: [ProviderId, string][], lengthHours: RunConfig['lengthHours']): RunConfig {
  const cfg = defaultRunConfig(fullWorld(1));
  cfg.agents = agents.map(([p, m], i) => defaultAgent(i as SlotIndex, p, m));
  cfg.lengthHours = lengthHours;
  cfg.paceSeconds = 30;                  // these figures are worked out for a 30 s pace
  // and for the 5,000-token prompt: since Task 7.4 a Full run of 2 agents with every tool on is past 16,000 characters
  // (the estimate rule below), so the batch tools are off here, as in the Classic preset. Stage 2 Task 2.4: with its turn
  // line and wait's longer description (+207 characters), a run of 2 or more agents is past it even so (16,184): only a
  // lone agent's prompt keeps the spec examples' 5,000 tokens, so the figures for more agents come from their own. Task 4.12:
  // with the shorter tool text a run of 2 or more is back under it here (13,316), so a test of each agent's own figure turns
  // the batch tools on (19,225).
  cfg.world = { ...cfg.world, toolsOff: extraTools() };
  return cfg;
}
/** One Sonnet agent's decisions over the 48 h run at the 30 s pace, with its own cached input in `cfg` (agent-1 by default). */
const sonnetRun = (cfg: RunConfig, id: AgentId = 'agent-1') => costPerDecision(sonnet, 'off', cachedInputPerDecision(cfg, id)) * 5760;
const one = (p: PricePerM) => estimateRun(cfgWith([['openrouter', 's']], 48), { 'agent-1': p });

describe('cost estimate', () => {
  it('matches the spec examples', () => {
    expect(one(haiku).agents[0].decisions).toBe(5760);
    expect(one(haiku).mid).toBeCloseTo(3.168, 3);
    expect(one(sonnet).mid).toBeCloseTo(63.36, 2);
    expect(one(opus).mid).toBeCloseTo(107.136, 2);
  });
  it('mixes paid and free agents with a range', () => {
    const three = cfgWith([['openrouter', 's'], ['openrouter', 's'], ['ollama', 'q']], 48);
    const cfg = { ...three, world: { ...three.world, toolsOff: [] } };   // the batch tools on: past 16,000 characters (Task 4.12)
    const mix = estimateRun(cfg, { 'agent-1': sonnet, 'agent-2': sonnet });
    expect(sonnetRun(cfg)).toBeGreaterThan(63.36);                 // past the 5,000-token prompt (Task 2.4)
    expect(mix.mid).toBeCloseTo(sonnetRun(cfg) + sonnetRun(cfg, 'agent-2'), 6);
    expect(mix.low).toBeCloseTo(mix.mid! * 0.7, 6);
    expect(mix.high).toBeCloseTo(mix.mid! * 1.5, 6);
    expect(mix.agents[2].free).toBe(true);
    expect(mix.agents[2].known).toBe(true);
    expect(mix.unknownPrices).toEqual([]);
  });
  it('charges cached tokens at full input price when no cache price', () => {
    expect(one({ ...sonnet, cacheRead: null }).mid).toBeCloseTo(239.616, 2);
  });
  // Task 4.13, review I1 (option a): the Demo measure of Stage 4 gives lower figures (in its chars / 4 unit, which
  // under-counts what Claude bills), and with them the estimate fell below a talkative Claude run. Ruling LE's and JM's
  // figures stay until the paid check measures a real model, so the estimate errs high.
  it("estimates the owner's Sonnet decision within 5% of the $0.0094 measured (Ruling LE)", () => {
    const owner = { input: 2, output: 10, cacheRead: 0.1, reasoning: null };
    const cached = Math.max(5000, Math.ceil(19007 / 4) + 1000);
    expect(costPerDecision(owner, 'off', cached)).toBeCloseTo(0.0094, 3);   // was 0.0066
    expect(ESTIMATE).toMatchObject({ cachedIn: 5000, historyIn: 12000, freshIn: 2800, out: 200 });
  });
  it('adds thinking output', () => {
    expect(costPerDecision(sonnet, 'low') - costPerDecision(sonnet, 'off')).toBeCloseTo(0.01, 6);
  });
  it('gives a per-hour figure and no total when until stopped', () => {
    const forever = estimateRun(cfgWith([['openrouter', 's']], null), { 'agent-1': sonnet });
    expect(forever.mid).toBeNull();
    expect(forever.untilStopped).toBe(true);
    expect(forever.perHourUsd).toBeCloseTo(1.32, 4);
  });
  it('never shows an unknown price as zero', () => {
    const two = cfgWith([['openrouter', 's'], ['openrouter', 'u']], 48);
    const unk = estimateRun(two, { 'agent-1': sonnet, 'agent-2': null });
    expect(unk.unknownPrices).toEqual(['agent-2' as AgentId]);
    expect(unk.agents[1].known).toBe(false);
    expect(unk.agents[1].mid).toBeNull();
    expect(unk.mid).toBeCloseTo(sonnetRun(two), 6);
    const missing = estimateRun(cfgWith([['openrouter', 's']], 48), {});
    expect(missing.unknownPrices).toEqual(['agent-1']);
    expect(missing.mid).toBeNull();
    expect(missing.low).toBeNull();
    expect(missing.high).toBeNull();
    expect(missing.perHourUsd).toBeNull();
  });
  it('treats fake agents as free', () => {
    const e = estimateRun(cfgWith([['fake', 'f']], 8), {});
    expect(e.agents[0].free).toBe(true);
    expect(e.mid).toBe(0);
  });
  it('gives null, never NaN or Infinity, for a bad pace', () => {
    for (const pace of [0, -5, NaN, Infinity]) {
      const cfg = cfgWith([['openrouter', 's'], ['ollama', 'q']], 48);
      cfg.paceSeconds = pace;
      const e = estimateRun(cfg, { 'agent-1': sonnet });
      for (const a of e.agents) expect([a.decisions, a.perHourUsd, a.mid, a.low, a.high]).toEqual([null, null, null, null, null]);
      expect([e.mid, e.low, e.high, e.perHourUsd]).toEqual([null, null, null, null]);
    }
  });
  it('counts decisions from the pace: at 10 s the per-hour estimate is 3 x the 30 s one (Task 5.5)', () => {
    const at = (pace: number) => { const c = cfgWith([['openrouter', 's']], 8); c.paceSeconds = pace; return estimateRun(c, { 'agent-1': sonnet }); };
    expect(at(10).perHourUsd! / at(30).perHourUsd!).toBeCloseTo(3, 9);
    expect(at(10).mid! / at(30).mid!).toBeCloseTo(3, 9);
  });
  it('grows the cached input with a system prompt over 16,000 characters, from the run\'s own tools (Task 7.1\'s rule, Task 7.3)', () => {
    const full = cfgWith([['openrouter', 's'], ['openrouter', 's']], 48);
    expect(cachedInputPerDecision(cfgWith([['openrouter', 's']], 48), 'agent-1')).toBe(ESTIMATE.cachedIn);   // a lone agent without the batch tools: under it
    expect(cachedInputPerDecision({ ...full, world: { ...full.world, toolsOff: [] } }, 'agent-1')).toBeGreaterThan(ESTIMATE.cachedIn);   // with them, over (Task 7.4)
    const w = bigWorld(1);
    const big = cfgWith([['openrouter', 's'], ['openrouter', 's']], 48);
    big.world = { ...w, law: { ...w.law, enforcement: 'police', officer: 'agent-1' }, events: { ...w.events, zombies: true } };
    const cached = cachedInputPerDecision(big, 'agent-1');
    expect(cached).toBeGreaterThan(ESTIMATE.cachedIn);
    expect(costPerDecision(sonnet, 'off', cached)).toBeCloseTo(((cached + 12000) * 0.2 + 2800 * 2 + 200 * 10) / 1e6, 12);
    const e = estimateRun(big, { 'agent-1': sonnet, 'agent-2': sonnet });
    expect(e.agents[0].mid).toBeCloseTo(costPerDecision(sonnet, 'off', cached) * 5760, 9);
    expect(e.agents[1].mid).toBeCloseTo(costPerDecision(sonnet, 'off', cachedInputPerDecision(big, 'agent-2')) * 5760, 9);
    expect(e.agents[0].mid!).toBeGreaterThan(e.agents[1].mid!);      // the officer's prompt has its role paragraph too
  });
  // Task 3.11: a run of ten (R-OF3), each agent with its own line and its own prompt's cached input.
  it('estimates a ten-agent run agent by agent', () => {
    const cfg = cfgWith(Array.from({ length: 10 }, (_, i): [ProviderId, string] => (i === 9 ? ['ollama', 'q'] : ['openrouter', 's'])), 48);
    const prices = Object.fromEntries(cfg.agents.slice(0, 9).map((a) => [a.id, sonnet]));
    const e = estimateRun(cfg, prices);
    expect(e.agents).toHaveLength(10);
    expect(e.agents.map((a) => a.agentId)).toEqual(cfg.agents.map((a) => a.id));
    expect(e.agents.at(-1)).toMatchObject({ agentId: 'agent-10', free: true, known: true, mid: 0 });
    for (const a of e.agents.slice(0, 9)) expect(a.mid, a.agentId).toBeCloseTo(sonnetRun(cfg, a.agentId), 9);
    expect(e.mid).toBeCloseTo(cfg.agents.slice(0, 9).reduce((sum, a) => sum + sonnetRun(cfg, a.id), 0), 6);
    expect(e.unknownPrices).toEqual([]);
  });
  it('priceFor finds a model price or null', () => {
    const models = [{ id: 'a', name: 'A', price: sonnet, contextLength: null }, { id: 'b', name: 'B', price: null, contextLength: null }];
    expect(priceFor(models, 'a')).toEqual(sonnet);
    expect(priceFor(models, 'b')).toBeNull();
    expect(priceFor(models, 'zzz')).toBeNull();
  });
});

describe('the memory check\'s Interview line (spec §15.1, Task 8.0f)', () => {
  const run = (n: number, atEnd = true, provider: ProviderId = 'openrouter'): RunConfig => {
    const c = cfgWith(Array.from({ length: n }, (): [ProviderId, string] => [provider, 's']), 48);
    return { ...c, interview: { atEnd, custom: [] } };
  };
  const prices = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`agent-${i + 1}`, sonnet]));

  // Task 4.13 fix round: condition (a) sends the whole history window (Ruling OY: up to 40,000 characters), its next
  // observation and the questions. Its 24,000 tokens cover the window full, as Claude counts the history (1.9 characters a
  // token), with about 1,000 for the newest observation and 1,000 for the questions.
  it("the memory check's full condition covers a full history window, as Claude counts", () => {
    expect(INTERVIEW_ESTIMATE.freshIn.full).toBe(24000);
    expect(INTERVIEW_ESTIMATE.freshIn.full).toBeGreaterThanOrEqual(Math.ceil(WINDOW.maxChars / CLAUDE.rest) + 1000 + 1000);
  });

  it('is three calls per agent, one per condition, so it scales with agents × 3', () => {
    const per = (c: 'full' | 'notebook' | 'none') => (5000 * 0.2 + INTERVIEW_ESTIMATE.freshIn[c] * 2 + INTERVIEW_ESTIMATE.out[c] * 10) / 1e6;
    expect(INTERVIEW_ESTIMATE.calls).toBe(3);
    expect(interviewCostPerAgent(sonnet, 'off', 5000)).toBeCloseTo(per('full') + per('notebook') + per('none'), 12);
    const one = estimateRun(run(1), prices(1));
    const three = estimateRun(run(3), prices(3));
    expect(one.agents[0].interviewUsd).toBeCloseTo(interviewCostPerAgent(sonnet, 'off', cachedInputPerDecision(run(1), 'agent-1')), 12);
    expect(one.interview!.mid).toBeCloseTo(one.agents[0].interviewUsd!, 12);
    // Task 2.4: 3 agents' prompts are past 5,000 tokens, each by its own length, so each agent's line is its own.
    const each = (['agent-1', 'agent-2', 'agent-3'] as AgentId[]).map((id) => interviewCostPerAgent(sonnet, 'off', cachedInputPerDecision(run(3), id)));
    expect(three.interview!.mid!).toBeCloseTo(each[0] + each[1] + each[2], 12);
    expect(three.interview!.low).toBeCloseTo(three.interview!.mid! * ESTIMATE.lowFactor, 12);
    expect(three.interview!.high).toBeCloseTo(three.interview!.mid! * ESTIMATE.highFactor, 12);
  });

  it('adds thinking output as a decision does, and stays apart from the decisions\' figures', () => {
    expect(interviewCostPerAgent(sonnet, 'low', 5000) - interviewCostPerAgent(sonnet, 'off', 5000)).toBeCloseTo(3 * 1000 * 10 / 1e6, 12);
    const on = estimateRun(run(2), prices(2));
    const off = estimateRun(run(2, false), prices(2));
    expect([on.mid, on.low, on.high, on.perHourUsd]).toEqual([off.mid, off.low, off.high, off.perHourUsd]);
    expect(off.interview).toBeNull();
    expect(off.agents.map((a) => a.interviewUsd)).toEqual([null, null]);
  });

  it('is free for free models, and never $0 for an unknown price', () => {
    expect(estimateRun(run(2, true, 'fake'), {}).interview).toEqual({ mid: 0, low: 0, high: 0 });
    const unknown = estimateRun(run(2), { 'agent-1': sonnet, 'agent-2': null });
    expect(unknown.agents[1].interviewUsd).toBeNull();
    expect(unknown.interview!.mid).toBeCloseTo(unknown.agents[0].interviewUsd!, 12);
    expect(estimateRun(run(1), {}).interview).toEqual({ mid: null, low: null, high: null });
  });

  it('is counted the same way for a run until stopped (a one-off at its end)', () => {
    const forever = { ...run(1), lengthHours: null };
    expect(estimateRun(forever, prices(1)).interview!.mid).toBeCloseTo(estimateRun(run(1), prices(1)).interview!.mid!, 12);
  });
});

describe('Smarter agents: the "Remembering" line (spec §15.3, Task 8.0h)', () => {
  const ON = { on: true, dayPlans: true, thinkBack: false, remember: true };
  const run = (n: number, smarter = ON, lengthHours: RunConfig['lengthHours'] = 48, provider: ProviderId = 'openrouter'): RunConfig => {
    const c = cfgWith(Array.from({ length: n }, (): [ProviderId, string] => [provider, 's']), lengthHours);
    return { ...c, world: { ...c.world, smarter }, interview: { atEnd: false, custom: [] } };
  };
  const prices = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`agent-${i + 1}`, sonnet]));

  it('appears only when it is on, with its part ticked', () => {
    const off = estimateRun(run(2, { ...ON, on: false }), prices(2));
    expect(off.remember).toBeNull();
    expect(off.agents.map((a) => a.remember)).toEqual([null, null]);
    expect(estimateRun(run(2, { ...ON, remember: false }), prices(2)).remember).toBeNull();
    expect(estimateRun(run(2), prices(2)).remember).not.toBeNull();
  });

  it('remembering is about 200 fresh and 1,700 cached input tokens more per decision (Ruling JM)', () => {
    expect(REMEMBER_ESTIMATE).toEqual({ freshIn: 200, cachedIn: 1700 });
    expect(rememberCostPerDecision(sonnet)).toBeCloseTo((200 * 2 + 1700 * 0.2) / 1e6, 12);
    // No cache price listed: the cached tokens cost the full input price (globals.md).
    expect(rememberCostPerDecision({ ...sonnet, cacheRead: null })).toBeCloseTo((200 * 2 + 1700 * 2) / 1e6, 12);
    const e = estimateRun(run(2), prices(2));
    // 48 hours at a 30 s pace: 5,760 decisions.
    expect(e.agents[0].remember!.usd).toBeCloseTo(5760 * rememberCostPerDecision(sonnet), 9);
    expect(e.agents[0].remember!.perHourUsd).toBeCloseTo(120 * rememberCostPerDecision(sonnet), 12);
    expect(e.remember!.mid).toBeCloseTo(2 * e.agents[0].remember!.usd!, 9);
    expect(e.remember!.low).toBeCloseTo(e.remember!.mid! * ESTIMATE.lowFactor, 12);
  });

  it('is per hour for a run until stopped, free for free models, and never $0 for an unknown price', () => {
    const forever = estimateRun(run(1, ON, null), prices(1));
    expect(forever.remember!.mid).toBeNull();
    expect(forever.remember!.perHourUsd).toBeCloseTo(120 * rememberCostPerDecision(sonnet), 12);
    expect(estimateRun(run(2, ON, 48, 'fake'), {}).remember).toEqual({ mid: 0, low: 0, high: 0, perHourUsd: 0 });
    const unknown = estimateRun(run(2), { 'agent-1': sonnet, 'agent-2': null });
    expect(unknown.agents[1].remember).toEqual({ usd: null, perHourUsd: null });
    expect(unknown.remember!.mid).toBeCloseTo(unknown.agents[0].remember!.usd!, 12);
    expect(estimateRun(run(1), {}).remember).toEqual({ mid: null, low: null, high: null, perHourUsd: null });
  });
});

describe('the "End of the day" line (Stage 2 Task 2.6)', () => {
  const run = (n: number, lengthHours: RunConfig['lengthHours'] = 48, provider: ProviderId = 'openrouter'): RunConfig => ({
    ...cfgWith(Array.from({ length: n }, (): [ProviderId, string] => [provider, 's']), lengthHours), interview: { atEnd: false, custom: [] },
  });
  const prices = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`agent-${i + 1}`, sonnet]));

  it('the end-of-day line is one call per agent per island day when agents can sleep, none on Classic', () => {
    const cfg = run(2);
    const e = estimateRun(cfg, prices(2));
    // Each agent's call is priced as one of its decisions, from its own prompt; 48 hours of 60-minute days are 48 nights.
    const per = (id: AgentId) => costPerDecision(sonnet, 'off', cachedInputPerDecision(cfg, id));
    expect(cfg.dayLengthMinutes).toBe(60);
    expect(e.agents[0].endOfDay!.usd).toBeCloseTo(48 * per('agent-1'), 9);
    expect(e.agents[0].endOfDay!.perHourUsd).toBeCloseTo(per('agent-1'), 12);
    expect(e.endOfDay!.mid).toBeCloseTo(48 * (per('agent-1') + per('agent-2')), 9);
    expect(e.endOfDay!.low).toBeCloseTo(e.endOfDay!.mid! * ESTIMATE.lowFactor, 12);
    expect(e.endOfDay!.high).toBeCloseTo(e.endOfDay!.mid! * ESTIMATE.highFactor, 12);
    expect(e.endOfDay!.perHourUsd).toBeCloseTo(per('agent-1') + per('agent-2'), 12);
    // A 30-minute day has twice the nights.
    expect(estimateRun({ ...cfg, dayLengthMinutes: 30 }, prices(2)).endOfDay!.mid).toBeCloseTo(2 * e.endOfDay!.mid!, 9);
    // Whatever the Smarter switch says (its plan_day line makes the prompt, so each call, a little dearer).
    for (const smarter of [{ on: true, dayPlans: true, thinkBack: true, remember: true }, { on: false, dayPlans: true, thinkBack: false, remember: true }]) {
      const s = { ...cfg, world: { ...cfg.world, smarter } };
      const own = (id: AgentId) => costPerDecision(sonnet, 'off', cachedInputPerDecision(s, id));
      expect(estimateRun(s, prices(2)).endOfDay!.mid).toBeCloseTo(48 * (own('agent-1') + own('agent-2')), 9);
    }
    // No sleep, no call: the Classic island (no vitals), or sleep switched off.
    const classic = estimateRun({ ...cfg, world: { ...classicWorld(1), toolsOff: extraTools() } }, prices(2));
    expect(classic.endOfDay).toBeNull();
    expect(classic.agents.map((a) => a.endOfDay)).toEqual([null, null]);
    expect(estimateRun({ ...cfg, world: { ...cfg.world, toolsOff: [...cfg.world.toolsOff, 'sleep'] } }, prices(2)).endOfDay).toBeNull();
  });

  it('is per hour for a run until stopped, free for free models, and never $0 for an unknown price', () => {
    const forever = estimateRun(run(1, null), prices(1));
    expect(forever.endOfDay!.mid).toBeNull();
    expect(forever.endOfDay!.perHourUsd).toBeCloseTo(costPerDecision(sonnet, 'off', cachedInputPerDecision(run(1, null), 'agent-1')), 12);
    expect(estimateRun(run(2, 48, 'fake'), {}).endOfDay).toEqual({ mid: 0, low: 0, high: 0, perHourUsd: 0 });
    const unknown = estimateRun(run(2), { 'agent-1': sonnet, 'agent-2': null });
    expect(unknown.agents[1].endOfDay).toEqual({ usd: null, perHourUsd: null });
    expect(unknown.endOfDay!.mid).toBeCloseTo(unknown.agents[0].endOfDay!.usd!, 12);
    expect(estimateRun(run(1), {}).endOfDay).toEqual({ mid: null, low: null, high: null, perHourUsd: null });
  });
});

// R-I2 (research audit): a model that can't switch thinking off runs at its lowest level, and is priced so, on every
// provider; a reply limit below the estimate's reply caps it.
describe('the estimate at the level a model really thinks at (R-I2)', () => {
  it('prices a model that can\'t switch thinking off at Low, its memory check too, direct or through OpenRouter', () => {
    for (const [provider, model] of [['anthropic', 'claude-opus-5-5'], ['openrouter', 'anthropic/claude-opus-5.5']] as [ProviderId, string][]) {
      const cfg = cfgWith([[provider, model]], 48);
      const e = estimateRun(cfg, { 'agent-1': opus });
      const cached = cachedInputPerDecision(cfg, 'agent-1');
      expect(e.agents[0].mid, model).toBeCloseTo(costPerDecision(opus, 'low', cached) * 5760, 9);
      expect(e.agents[0].interviewUsd, model).toBeCloseTo(interviewCostPerAgent(opus, 'low', cached), 12);
    }
    const plain = cfgWith([['anthropic', 'claude-sonnet-5-5']], 48);
    expect(estimateRun(plain, { 'agent-1': opus }).agents[0].mid).toBeCloseTo(costPerDecision(opus, 'off', cachedInputPerDecision(plain, 'agent-1')) * 5760, 9);
  });

  it('a reply limit under the estimate\'s 200 tokens of reply caps the reply it prices; one over it changes nothing', () => {
    const cfg = cfgWith([['openrouter', 's']], 48);
    const base = estimateRun(cfg, { 'agent-1': sonnet }).agents[0].mid!;
    const limit = (n: number): RunConfig => ({ ...cfg, research: { sampling: { temperature: null, topP: null, seed: null, maxReplyTokens: n }, agents: {}, shuffleSlots: false, formatTrial: true } });
    expect(estimateRun(limit(900), { 'agent-1': sonnet }).agents[0].mid).toBeCloseTo(base, 9);
    expect(base - estimateRun(limit(100), { 'agent-1': sonnet }).agents[0].mid!).toBeCloseTo((100 * 10 / 1e6) * 5760, 9);
  });
});

describe('GPT-6 with thinking off is priced at its lowest level (review I2)', () => {
  it('as Low, direct or through OpenRouter', () => {
    for (const [provider, model] of [['openai', 'gpt-6.2-astra'], ['openrouter', 'openai/gpt-6.2-astra']] as [ProviderId, string][]) {
      const cfg = cfgWith([[provider, model]], 48);
      expect(estimateRun(cfg, { 'agent-1': opus }).agents[0].mid, model).toBeCloseTo(costPerDecision(opus, 'low', cachedInputPerDecision(cfg, 'agent-1')) * 5760, 9);
    }
  });
});
