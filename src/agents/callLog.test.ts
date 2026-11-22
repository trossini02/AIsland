import { describe, expect, it } from 'vitest';
import { defaultAppearance } from '../shared/appearance';
import type { CallRecord } from '../shared/calls';
import type { AgentConfig } from '../shared/config';
import { AgentMind } from './mind';
import { ProviderError, type CompletionRequest, type CompletionResult, type Provider, type ProviderCall } from './providers/types';

/**
 * Line A1: every call to a model is recorded as it settles (`onCall`), apart from the decision it serves: each network
 * retry with its error, the first reply before a repair with why it couldn't be read, and the repair. Recording only: the
 * decision is the same with or without it.
 */
const agent: AgentConfig = { id: 'agent-1', name: 'Ann', color: 'red', provider: 'openrouter', model: 'vendor/model', prompt: '', onReset: 'keep_notebook', powers: [], sex: 'none', appearance: defaultAppearance(0) };
const GO = JSON.stringify({ thought: 'go', actions: [{ tool: 'wait', args: {} }] });
const usage = { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, reasoningTokens: 0 };
const wire = (text: string): ProviderCall => ({
  request: { model: 'vendor/model', messages: [] }, response: { model: 'vendor/model-v2', choices: [{ message: { content: text } }] }, httpRequests: 1,
  servedModel: 'vendor/model-v2', upstreamProvider: 'Host', responseId: 'gen-1', finishReason: 'stop', reasoning: 'thinking', refusal: null,
  sampling: { temperature: 'provider default', topP: 'provider default', topK: 'provider default', seed: 'provider default', maxTokens: 600 },
});

/** Answers in turn: an error is thrown, a string comes back as a reply (with the adapter's record when `withCall`). */
function scripted(steps: (string | ProviderError)[], withCall = true): Provider & { calls: CompletionRequest[] } {
  const calls: CompletionRequest[] = [];
  return {
    id: 'openrouter', calls, listModels: async () => [],
    async complete(req): Promise<CompletionResult> {
      const step = steps[Math.min(calls.length, steps.length - 1)];
      calls.push(req);
      if (step instanceof ProviderError) throw step;
      return { text: step, usage, costUsd: 0.002, latencyMs: 7, format: 'schema', ...(withCall ? { call: wire(step) } : {}) };
    },
  };
}

function mind(provider: Provider, onCall?: (c: CallRecord) => void) {
  let clock = Date.UTC(2026, 10, 14, 9, 0, 0);
  return new AgentMind({
    agent, provider, system: 'SYS', schema: { type: 'object' }, thinking: 'off', askMood: false,
    sleep: async () => {}, now: () => (clock += 100), onCall,
  });
}

describe('the call log', () => {
  it('records a retry\'s error, the first reply before its repair, and the repair', async () => {
    const calls: CallRecord[] = [];
    const rec = await mind(scripted([new ProviderError('rate_limit', 'OpenRouter is rate limiting requests.'), 'not json', GO]), (c) => calls.push(c)).decide('obs');
    expect(rec.ok).toBe(true);
    expect(calls.map((c) => [c.attempt, c.repair, c.retry])).toEqual([[1, 0, 0], [2, 0, 1], [3, 1, 0]]);
    expect(calls[0]).toMatchObject({ error: 'OpenRouter is rate limiting requests.', errorKind: 'rate_limit', retryable: true, text: null });
    expect(calls[1]).toMatchObject({ text: 'not json', error: null });
    expect(calls[1].parseError).toBeTruthy();
    expect(calls[2]).toMatchObject({ text: GO, parseError: null, provider: 'openrouter', model: 'vendor/model', servedModel: 'vendor/model-v2', upstreamProvider: 'Host' });
    expect(calls[2]).toMatchObject({ finishReason: 'stop', reasoning: 'thinking', refusal: null, costUsd: 0.002, usage, format: 'schema', requestForm: 'wire' });
  });

  it('stamps each call with its wall-clock start and end', async () => {
    const calls: CallRecord[] = [];
    await mind(scripted([GO]), (c) => calls.push(c)).decide('obs');
    expect(calls[0]).toMatchObject({ startedAt: '2026-11-14T09:00:00.100Z', endedAt: '2026-11-14T09:00:00.200Z', latencyMs: 100 });
  });

  it('records what the app asked when the provider keeps no record of its own (the Demo model)', async () => {
    const calls: CallRecord[] = [];
    await mind(scripted([GO], false), (c) => calls.push(c)).decide('obs');
    expect(calls[0].requestForm).toBe('app');
    expect(calls[0].request).toEqual({ model: 'vendor/model', system: 'SYS', messages: [{ role: 'user', content: 'obs' }], schema: { type: 'object' }, thinking: 'off', maxOutputTokens: 600 });
    expect(calls[0].sampling).toEqual({ temperature: 'provider default', topP: 'provider default', topK: 'provider default', seed: 'provider default', maxTokens: 600 });
  });

  it('keeps a refusal\'s text from the error', async () => {
    const refused = Object.assign(new ProviderError('bad_request', 'Anthropic declined to answer this request.'), { call: { ...wire(''), refusal: 'No.', finishReason: 'refusal' } });
    const calls: CallRecord[] = [];
    const rec = await mind(scripted([refused]), (c) => calls.push(c)).decide('obs');
    expect(rec.error).toBe('Anthropic declined to answer this request.');
    expect(calls[0]).toMatchObject({ refusal: 'No.', finishReason: 'refusal', errorKind: 'bad_request', retryable: false });
  });

  it('keeps why the answer format was refused, on the call that stepped down only (Task 1.11)', async () => {
    const why = 'Schema is too complex for compilation.';
    let n = 0;
    const provider: Provider = {
      id: 'anthropic', listModels: async () => [],
      async complete(): Promise<CompletionResult> {
        const call = n++ === 0 ? { ...wire(GO), httpRequests: 2, formatRefused: why } : wire(GO);
        return { text: GO, usage, costUsd: 0.002, latencyMs: 7, format: 'none', call };
      },
    };
    const calls: CallRecord[] = [];
    const m = mind(provider, (c) => calls.push(c));
    await m.decide('obs');
    await m.decide('obs 2');
    expect(calls[0]).toMatchObject({ formatRefused: why, httpRequests: 2, format: 'none' });
    expect(calls[1]).not.toHaveProperty('formatRefused');
  });

  it('never changes the decision, and a recorder that fails is not the turn\'s failure', async () => {
    const plain = await mind(scripted(['not json', GO])).decide('obs');
    const recorded = await mind(scripted(['not json', GO]), () => { throw new Error('disk full'); }).decide('obs');
    expect(recorded).toEqual(plain);
  });
});

describe('a paid call that ends in an error (review I2)', () => {
  const billed = () => Object.assign(new ProviderError('bad_request', 'The model used up its output allowance while thinking, so it gave no answer.'), { usage: { ...usage, outputTokens: 600 }, costUsd: 0.01 });
  it('is recorded with its tokens and cost', async () => {
    const calls: CallRecord[] = [];
    await mind(scripted([billed()]), (c) => calls.push(c)).decide('obs');
    expect(calls[0]).toMatchObject({ errorKind: 'bad_request', usage: { ...usage, outputTokens: 600 }, costUsd: 0.01, text: null });
  });
  it('one with no reply is recorded with none', async () => {
    const calls: CallRecord[] = [];
    await mind(scripted([new ProviderError('bad_request', 'Refused.')]), (c) => calls.push(c)).decide('obs');
    expect(calls[0]).toMatchObject({ usage: null, costUsd: null });
  });
});

describe('what a paid call that ends in an error costs the run (review I2)', () => {
  const ranOut = (costUsd: number | null) => Object.assign(new ProviderError('bad_request', 'The model used up its output allowance while thinking, so it gave no answer.'), { usage: { ...usage, outputTokens: 600 }, costUsd });
  it('counts in the decision\'s cost and tokens, so the spending limit sees it', async () => {
    const rec = await mind(scripted([ranOut(0.01), ranOut(0.01)])).decide('obs');      // asked once more with twice the room
    expect(rec).toMatchObject({ ok: false, skipped: true, costUsd: 0.02, costUnknown: false, usage: { outputTokens: 1200 } });
  });
  it('with no known price, makes the cost unknown, never $0', async () => {
    const rec = await mind(scripted([ranOut(null), ranOut(null)])).decide('obs');
    expect(rec).toMatchObject({ costUsd: 0, costUnknown: true, usage: { outputTokens: 1200 } });
  });
  it('an error with no reply costs nothing', async () => {
    const rec = await mind(scripted([new ProviderError('bad_request', 'Refused.')])).decide('obs');
    expect(rec).toMatchObject({ costUsd: 0, costUnknown: false, usage: { inputTokens: 0, outputTokens: 0 } });
  });
});
