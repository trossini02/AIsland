import { describe, expect, it } from 'vitest';
import { defaultAppearance } from '../shared/appearance';
import type { CallRecord } from '../shared/calls';
import type { AgentConfig, ProviderId } from '../shared/config';
import { PROVIDER_DEFAULTS, type SamplingSettings } from '../shared/sampling';
import { AgentMind, decisionTokens } from './mind';
import { FakeProvider } from './providers/fake';
import type { CompletionRequest, CompletionResult, Provider } from './providers/types';

/**
 * R-C1 (research audit): the run's sampling settings go to every model that takes them, and every call's record says what
 * was sent, and what was not and why. With none set, nothing is sent and nothing is noted: a run as before.
 */
const GO = JSON.stringify({ thought: 'go', actions: [{ tool: 'wait', args: {} }] });
const agent = (provider: ProviderId, model: string): AgentConfig => ({
  id: 'agent-1', name: 'Ann', color: 'red', provider, model, prompt: '', onReset: 'keep_notebook', powers: [], sex: 'none', appearance: defaultAppearance(0),
});

/** A provider that keeps what it was asked and answers at once, with no record of its own (as the Demo model). */
function bare(id: ProviderId): Provider & { calls: CompletionRequest[] } {
  const calls: CompletionRequest[] = [];
  return {
    id, calls, listModels: async () => [],
    async complete(req): Promise<CompletionResult> {
      calls.push(req);
      return { text: GO, usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0 }, costUsd: 0, latencyMs: 0, format: 'schema' };
    },
  };
}

async function once(provider: Provider, model: string, sampling?: SamplingSettings): Promise<{ req: CompletionRequest; rec: CallRecord }> {
  const seen: CallRecord[] = [];
  const p = provider as Provider & { calls: CompletionRequest[] };
  const m = new AgentMind({
    agent: agent(provider.id, model), provider, system: 'You are Ann. You have a body.', schema: { type: 'object' }, thinking: 'off', askMood: false,
    sleep: async () => {}, onCall: (c) => seen.push(c), ...(sampling ? { sampling } : {}),
  });
  await m.decide('look');
  return { req: p.calls[0], rec: seen[0] };
}

describe('sampling settings on a decision (R-C1)', () => {
  it('none set: nothing is sent, the record says provider default, and the reply limit is the old 600', async () => {
    const { req, rec } = await once(bare('openai'), 'gpt-4.1');
    expect(req.sampling).toEqual({});
    expect(req.maxOutputTokens).toBe(600);
    expect(rec.sampling).toEqual({ temperature: 'provider default', topP: 'provider default', topK: 'provider default', seed: 'provider default', maxTokens: 600 });
    expect(rec.request).not.toHaveProperty('sampling');
  });

  it('sends what the model takes and records it, with a note for each one it did not send', async () => {
    const asked = { ...PROVIDER_DEFAULTS, temperature: 0.3, topP: 0.8, seed: 7, maxReplyTokens: 900 };
    const { req, rec } = await once(bare('openai'), 'o3', asked);
    expect(req.sampling).toEqual({ seed: 7 });
    expect(req.maxOutputTokens).toBe(900 + 1024);   // o3 can't switch thinking off: Low's allowance on top (R-I2)
    expect(rec.sampling.seed).toBe(7);
    expect(rec.sampling.temperature).toBe('provider default');
    expect(rec.sampling.notes?.map((n) => `${n.setting}:${String(n.applied)}`)).toEqual(['temperature:false', 'top_p:false', 'seed:unconfirmed', 'thinking:false']);
    expect(rec.request).toMatchObject({ sampling: { seed: 7 } });   // the app's form of the request says it too
  });

  it('the reply limit adds the thinking allowance on top, as the default does', () => {
    expect(decisionTokens('off', null)).toBe(600);
    expect(decisionTokens('low', null)).toBe(1624);
    expect(decisionTokens('off', 900)).toBe(900);
    expect(decisionTokens('medium', 900)).toBe(900 + 4096);
  });
});

describe('the Demo model honours a model seed (R-C1)', () => {
  /** The explorer's first moves on an open island with places to go, as one text. */
  async function moves(seed?: number): Promise<string> {
    const p = new FakeProvider();
    const m = new AgentMind({
      agent: agent('fake', 'fake'), provider: p, system: 'You are Ann. You have a body in a simulated 3D world.', askMood: false, thinking: 'off',
      schema: { type: 'object', properties: { actions: { items: { properties: { tool: { enum: ['go_to', 'look_around', 'pick_up', 'throw', 'write_notebook', 'wait'] } } } } } },
      sleep: async () => {}, ...(seed === undefined ? {} : { sampling: { ...PROVIDER_DEFAULTS, seed } }),
    });
    const out: string[] = [];
    for (let i = 0; i < 12; i++) {
      const r = await m.decide('YOU SEE:\n- pond (place)\n- meadow (place)\n- beach (place)\n- forest (place)\n- stone#1 (stone)\n- stick#2 (stick)');
      out.push(JSON.stringify(r.decision?.actions));
    }
    return out.join('\n');
  }

  it('the same seed gives the same moves, another seed other moves, and no seed the moves it always made', async () => {
    const plain = await moves();
    expect(await moves()).toBe(plain);
    expect(await moves(11)).toBe(await moves(11));
    expect(await moves(11)).not.toBe(await moves(12));
    expect(await moves(11)).not.toBe(plain);
  });
});

// R-I2 (research audit): one reply limit, and one meaning of "thinking off", for the same model on every provider.
describe('the same allowance for the same model on every provider (R-I2)', () => {
  const asked = async (provider: ProviderId, model: string, endOfDay = false): Promise<number> => {
    const p = bare(provider);
    const m = new AgentMind({ agent: agent(provider, model), provider: p, system: 'S', schema: { type: 'object' }, thinking: 'off', askMood: false, sleep: async () => {} });
    await m.decide('look', 'look', endOfDay);
    return p.calls[0].maxOutputTokens;
  };

  it('a model that can\'t switch thinking off gets the Low allowance, direct or through OpenRouter, its end of day too', async () => {
    expect(await asked('anthropic', 'claude-opus-5-5')).toBe(1624);
    expect(await asked('openrouter', 'anthropic/claude-opus-5.5')).toBe(1624);
    expect(await asked('openai', 'o3')).toBe(1624);
    expect(await asked('openrouter', 'openai/o3')).toBe(1624);
    expect(await asked('anthropic', 'claude-opus-5-5', true)).toBe(3600 + 1024);
    expect(await asked('openrouter', 'anthropic/claude-opus-5.5', true)).toBe(3600 + 1024);
  });

  it('every other model keeps 600 with thinking off', async () => {
    expect(await asked('anthropic', 'claude-sonnet-5-5')).toBe(600);
    expect(await asked('openrouter', 'meta-llama/llama-3.3-70b-instruct')).toBe(600);
    expect(await asked('fake', 'fake')).toBe(600);
  });
});

// Review: a refusal in Anthropic's words ("may only be set to 1 when thinking is enabled") is learned too.
describe('a sampling refusal in other words', () => {
  it('is learned when it names a setting that was sent and says it can only take another value', async () => {
    const { SamplingRefusals } = await import('./providers/types');
    const r = new SamplingRefusals();
    expect(r.learn('m', '`temperature` may only be set to 1 when thinking is enabled.', { temperature: 0.5 })).toBe(true);
    expect(r.learn('m', 'top_p is not compatible with this model', { top_p: 0.5 })).toBe(true);
    expect(r.learn('m', 'Something else went wrong.', { seed: 1 })).toBe(false);
    expect(r.wire('m', { temperature: 0.5, topP: 0.5, seed: 1 })).toEqual({ seed: 1 });
  });

  it("Anthropic's own words for both at once: top_p is dropped and temperature kept (review I1)", async () => {
    const { SamplingRefusals } = await import('./providers/types');
    const r = new SamplingRefusals();
    expect(r.learn('c', '`temperature` and `top_p` cannot both be specified for this model. Please use only one.', { temperature: 0.5, top_p: 0.9 })).toBe(true);
    expect(r.wire('c', { temperature: 0.5, topP: 0.9 })).toEqual({ temperature: 0.5 });
    expect(r.notes('c', { temperature: 0.5, topP: 0.9 })).toEqual([expect.objectContaining({ setting: 'top_p', applied: false, refused: true })]);
  });

  it('the seed only when the provider names it as a setting, never the word in a quoted message (review M2)', async () => {
    const { SamplingRefusals } = await import('./providers/types');
    const r = new SamplingRefusals();
    expect(r.learn('m', 'Invalid message: "I planted a seed in the garden" is too long.', { seed: 1 })).toBe(false);
    expect(r.learn('m', "Unsupported parameter: 'seed' is not supported with this model.", { seed: 1 })).toBe(true);
  });
});

describe('GPT-6 with thinking off (review I2)', () => {
  it('gets the Low allowance, direct or through OpenRouter', async () => {
    for (const [provider, model] of [['openai', 'gpt-6.2-astra'], ['openrouter', 'openai/gpt-6.2-astra']] as [ProviderId, string][]) {
      const p = bare(provider);
      const m = new AgentMind({ agent: agent(provider, model), provider: p, system: 'S', schema: { type: 'object' }, thinking: 'off', askMood: false, sleep: async () => {} });
      await m.decide('look');
      expect(p.calls[0].maxOutputTokens, model).toBe(1624);
    }
  });
});
