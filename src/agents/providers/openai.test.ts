import { afterEach, describe, expect, it, vi } from 'vitest';
import { openaiReasoningEffort, openaiThinkingCannotBeOff } from '../../shared/openaiModels';
import { OPENAI_BASE_URL, OpenAIProvider, createOpenAIClient, pinnedFetch, type OpenAILike } from './openai';
import { ProviderError } from './types';
import type { CompletionRequest } from './types';
import type { PricePerM } from '../../shared/agentTypes';

const KEY = 'sk-openai-FAKE-SECRET-123';
const PRICES: Record<string, PricePerM> = {
  'gpt-4.1-mini': { input: 0.4, output: 1.6, cacheRead: 0.1, reasoning: null },
  'gpt-5-mini': { input: 0.25, output: 2, cacheRead: 0.025, reasoning: null },
};

const reply = (usage: Record<string, unknown> = { prompt_tokens: 10, completion_tokens: 5 }, content: string | null = '{"thought":"hi","actions":[]}') => ({
  choices: [{ message: { content }, finish_reason: 'stop' }], usage,
});

function make(create: (p: any, o?: any) => unknown, models: unknown[] = [], prices = PRICES) {
  const fn = vi.fn(async (p: any, o?: any) => create(p, o));
  const client = {
    chat: { completions: { create: fn } },
    models: { list: () => (async function* () { for (const m of models) yield m; })() },
  } as unknown as OpenAILike;
  return { create: fn, p: new OpenAIProvider({ apiKey: KEY, client, prices: () => prices }) };
}
const req = (over: Partial<CompletionRequest> = {}): CompletionRequest => ({
  model: 'gpt-4.1-mini', system: 'SYS', messages: [{ role: 'user', content: 'hello' }],
  schema: { type: 'object', properties: { thought: { type: 'string' } } }, thinking: 'off', maxOutputTokens: 600, timeoutMs: 5000, ...over,
});
const apiError = (status: number, code: string | null, message: string, headers: Record<string, string> = {}) =>
  Object.assign(new Error(`${status} ${message}`), { status, code, headers: new Headers(headers), error: { message, code, type: code } });

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('OpenAIProvider request', () => {
  it('sends system + history and the schema as non-strict json_schema', async () => {
    const { p, create } = make(() => reply());
    await p.complete(req({ messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }] }));
    const b = create.mock.calls[0][0];
    expect(b.model).toBe('gpt-4.1-mini');
    expect(b.messages).toEqual([
      { role: 'system', content: 'SYS' }, { role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' },
    ]);
    expect(b.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'decision', strict: false, schema: req().schema } });
    expect(b.max_completion_tokens).toBe(600);
    expect(b.stream).toBeUndefined();
    expect(create.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it('sends a reasoning parameter only for reasoning models', async () => {
    const { p, create } = make(() => reply());
    await p.complete(req({ model: 'gpt-4.1-mini', thinking: 'medium' }));
    await p.complete(req({ model: 'gpt-5-mini', thinking: 'off' }));
    await p.complete(req({ model: 'gpt-5-mini', thinking: 'low' }));
    await p.complete(req({ model: 'gpt-5-mini', thinking: 'medium' }));
    await p.complete(req({ model: 'o4-mini', thinking: 'off' }));
    const efforts = create.mock.calls.map((c) => c[0].reasoning_effort);
    expect(efforts).toEqual([undefined, 'minimal', 'low', 'medium', 'low']);
  });

  it('helpers: effort per family and which models cannot switch thinking off', () => {
    expect(openaiReasoningEffort('gpt-5.1', 'off')).toBe('none');
    expect(openaiReasoningEffort('gpt-5-nano-2025-08-07', 'off')).toBe('minimal');
    expect(openaiReasoningEffort('gpt-4o', 'low')).toBeNull();
    expect(openaiThinkingCannotBeOff('o3')).toBe(true);
    expect(openaiThinkingCannotBeOff('gpt-5-mini')).toBe(false);
    expect(openaiThinkingCannotBeOff('gpt-4.1')).toBe(false);
  });

  it('falls back to prompt-only JSON when the schema is refused, and remembers per model', async () => {
    let n = 0;
    const { p, create } = make((b) => {
      n++;
      if (b.response_format) throw apiError(400, null, "Invalid parameter: 'response_format' of type 'json_schema' is not supported with this model.");
      return reply();
    });
    const r = await p.complete(req());
    expect(r.text).toContain('thought');
    expect(r.format).toBe('none');
    expect((await make(() => reply()).p.complete(req())).format).toBe('schema');
    expect(create.mock.calls[1][0].response_format).toBeUndefined();
    await p.complete(req());
    expect(create.mock.calls[2][0].response_format).toBeUndefined();
    expect(n).toBe(3);
    await p.complete(req({ model: 'gpt-5-mini' }));
    expect(create.mock.calls[3][0].response_format).toBeDefined();
  });
});

describe('OpenAIProvider usage and cost', () => {
  it('reads cached and reasoning tokens and prices from the table', async () => {
    const { p } = make(() => reply({
      prompt_tokens: 1000, completion_tokens: 400, prompt_tokens_details: { cached_tokens: 600 }, completion_tokens_details: { reasoning_tokens: 300 },
    }));
    const r = await p.complete(req({ model: 'gpt-5-mini' }));
    expect(r.usage).toEqual({ inputTokens: 1000, cachedInputTokens: 600, outputTokens: 400, reasoningTokens: 300 });
    expect(r.costUsd).toBeCloseTo((400 * 0.25 + 600 * 0.025 + 400 * 2) / 1e6, 10);
  });

  it('uses the current table each time and gives null cost for unlisted models', async () => {
    let table = PRICES;
    const p = new OpenAIProvider({ apiKey: KEY, client: { chat: { completions: { create: async () => reply() } }, models: { list: () => [] } } as never, prices: () => table });
    expect((await p.complete(req())).costUsd).toBeCloseTo((10 * 0.4 + 5 * 1.6) / 1e6, 10);
    table = { 'gpt-4.1-mini': { input: 1, output: 1, cacheRead: null, reasoning: null } };
    expect((await p.complete(req())).costUsd).toBeCloseTo(15 / 1e6, 10);
    expect((await p.complete(req({ model: 'gpt-4.1-mini-2025-04-14' }))).costUsd).toBeCloseTo(15 / 1e6, 10);
    expect((await p.complete(req({ model: 'gpt-unknown' }))).costUsd).toBeNull();
  });

  it('an empty reply is a retryable server error; a refusal is not retryable', async () => {
    const empty = await make(() => reply({}, null)).p.complete(req()).then(() => { throw new Error('should have failed'); }, (e) => e as ProviderError);
    expect(empty.kind).toBe('server');
    const refusal = await make(() => ({ choices: [{ message: { content: null, refusal: 'no' }, finish_reason: 'stop' }], usage: {} })).p.complete(req()).then(() => { throw new Error('should have failed'); }, (e) => e as ProviderError);
    expect(refusal.kind).toBe('bad_request');
    expect(refusal.retryable).toBe(false);
  });
});

describe('OpenAIProvider limits and families', () => {
  it('thinking tokens eating the whole allowance is a non-retryable bad_request, not an empty reply', async () => {
    const e = await make(() => ({ choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: {} })).p.complete(req({ model: 'gpt-5-mini' }))
      .then(() => { throw new Error('should have failed'); }, (x) => x as ProviderError);
    expect(e.kind).toBe('bad_request');
    expect(e.retryable).toBe(false);
    expect(e.message).toMatch(/allowance/);
  });
  it('sends the allowance it is given: the mind gives a model that can\'t switch thinking off the Low one (Ruling BO, R-I2)', async () => {
    const { p, create } = make(() => reply());
    await p.complete(req({ model: 'o3', thinking: 'off', maxOutputTokens: 1624 }));
    await p.complete(req({ model: 'gpt-5-mini', thinking: 'off', maxOutputTokens: 600 }));
    await p.complete(req({ model: 'o3', thinking: 'medium', maxOutputTokens: 4696 }));
    expect(create.mock.calls.map((c) => c[0].max_completion_tokens)).toEqual([1624, 600, 4696]);
  });
  it('chat variants are not reasoning models, -pro cannot be off', () => {
    expect(openaiReasoningEffort('gpt-5-chat-latest', 'medium')).toBeNull();
    expect(openaiReasoningEffort('gpt-5.1-chat-latest', 'off')).toBeNull();
    expect(openaiThinkingCannotBeOff('gpt-5-pro')).toBe(true);
  });
  it('408 and 409 are retryable server errors; inherited names do not resolve to prices', async () => {
    const mk = (status: number) => make(() => { throw apiError(status, null, 'x'); }).p.complete(req()).then(() => null, (x) => x as ProviderError);
    for (const s of [408, 409]) expect((await mk(s))!.kind).toBe('server');
    const r = await make(() => reply()).p.complete(req({ model: 'constructor' }));
    expect(r.costUsd).toBeNull();
  });
});

describe('OpenAIProvider errors', () => {
  const fail = async (e: unknown): Promise<ProviderError> =>
    make(() => { throw e; }).p.complete(req()).then(() => { throw new Error('should have failed'); }, (x) => x as ProviderError);

  it('401 is auth and never repeats the key', async () => {
    const e = await fail(apiError(401, 'invalid_api_key', `Incorrect API key provided: ${KEY}`));
    expect(e.kind).toBe('auth');
    expect(e.message).not.toContain(KEY);
  });
  it('429 insufficient_quota is credits, a plain 429 is rate_limit', async () => {
    const q = await fail(apiError(429, 'insufficient_quota', 'You exceeded your current quota'));
    expect(q.kind).toBe('credits');
    expect(q.message).toBe('Your OpenAI quota has run out.');
    expect(q.retryable).toBe(false);
    const r = await fail(apiError(429, 'rate_limit_exceeded', 'Rate limit reached', { 'retry-after': '3' }));
    expect(r.kind).toBe('rate_limit');
    expect(r.retryAfterMs).toBe(3000);
  });
  it('5xx is server, other 4xx is bad_request without the key', async () => {
    expect((await fail(apiError(503, null, 'down'))).kind).toBe('server');
    const b = await fail(apiError(400, null, `bad thing ${KEY}`));
    expect(b.kind).toBe('bad_request');
    expect(b.message).not.toContain(KEY);
  });
  it('no status: aborts are timeouts, the rest network, with no key leaked', async () => {
    expect((await fail(Object.assign(new Error('x'), { name: 'APIUserAbortError' }))).kind).toBe('timeout');
    const n = await fail(new Error(`connect failed ${KEY}`));
    expect(n.kind).toBe('network');
    expect(n.message).not.toContain(KEY);
  });
});

describe('OpenAIProvider.listModels', () => {
  it('keeps chat-style ids and attaches table prices', async () => {
    const { p } = make(() => reply(), [{ id: 'gpt-5-mini' }, { id: 'text-embedding-3-small' }, { id: 'o3' }, { id: 'whisper-1' }, { id: 'chatgpt-4o-latest' }, { id: 'gpt-4.1-mini' }]);
    const models = await p.listModels();
    expect(models.map((m) => m.id)).toEqual(['gpt-5-mini', 'o3', 'chatgpt-4o-latest', 'gpt-4.1-mini']);
    expect(models[0].price).toEqual(PRICES['gpt-5-mini']);
    expect(models[1].price).toBeNull();
  });
});

describe('the real client', () => {
  it('uses the OpenAI host and the stored key, whatever the environment says', () => {
    vi.stubEnv('OPENAI_BASE_URL', 'https://proxy.example.com/v1');
    vi.stubEnv('OPENAI_API_KEY', 'env-key');
    vi.stubEnv('OPENAI_ORG_ID', 'org-env');
    vi.stubEnv('OPENAI_PROJECT_ID', 'proj-env');
    const c = createOpenAIClient(KEY) as any;
    expect(c.baseURL).toBe(OPENAI_BASE_URL);
    expect(c.apiKey).toBe(KEY);
    expect(c.organization ?? null).toBeNull();
    expect(c.project ?? null).toBeNull();
  });

  it('refuses another host and never follows redirects', async () => {
    await expect(pinnedFetch('https://proxy.example.com/v1/chat/completions')).rejects.toThrow(/not an OpenAI address/);
    await expect(pinnedFetch('https://api.openai.com.evil.example/v1/models')).rejects.toThrow(/not an OpenAI address/);
    const f = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', f);
    await pinnedFetch('https://api.openai.com/v1/models', { headers: { a: 'b' } });
    expect((f.mock.calls[0] as unknown[])[1]).toMatchObject({ redirect: 'error', headers: { a: 'b' } });
  });
});

// R-C1 (research audit): the run's sampling settings go out as the model takes them; one a model refuses is dropped, and
// every later call of that model says so, in the provider's words.
describe('OpenAIProvider sampling settings (R-C1)', () => {
  it('sends temperature, top_p and seed as given, and none of them when none is asked for', async () => {
    const { p, create } = make(() => reply());
    await p.complete(req());
    await p.complete(req({ sampling: { temperature: 0.4, topP: 0.9, seed: 5 } }));
    expect(create.mock.calls[0][0]).not.toHaveProperty('temperature');
    expect(create.mock.calls[0][0]).not.toHaveProperty('seed');
    expect(create.mock.calls[1][0]).toMatchObject({ temperature: 0.4, top_p: 0.9, seed: 5 });
  });

  it('drops a setting the model refuses, asks again without it, and notes it on that call and on the next ones', async () => {
    const { p, create } = make((b) => {
      if ('temperature' in b) throw apiError(400, 'unsupported_value', "Unsupported value: 'temperature' does not support 0.4 with this model. Only the default (1) value is supported.");
      return reply();
    });
    const r = await p.complete(req({ sampling: { temperature: 0.4, seed: 5 } }));
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1][0]).not.toHaveProperty('temperature');
    expect(create.mock.calls[1][0].seed).toBe(5);
    expect(r.call?.sampling.temperature).toBe('provider default');
    expect(r.call?.notes).toEqual([{ setting: 'temperature', asked: 0.4, applied: false, reason: expect.stringContaining("Unsupported value: 'temperature'"), refused: true }]);
    const again = await p.complete(req({ sampling: { temperature: 0.4, seed: 5 } }));
    expect(create).toHaveBeenCalledTimes(3);
    expect(again.call?.notes).toHaveLength(1);
  });

  it('a 400 that names no setting it sent is the error it always was', async () => {
    const { p } = make(() => { throw apiError(400, null, 'Something else is wrong.'); });
    await expect(p.complete(req({ sampling: { temperature: 0.4 } }))).rejects.toMatchObject({ kind: 'bad_request' });
  });
});

describe('OpenAIProvider GPT-6 thinking off (review I2)', () => {
  it('sends reasoning_effort low, the lowest GPT-6 takes, instead of none', async () => {
    const { p, create } = make(() => reply());
    await p.complete(req({ model: 'gpt-6.2-astra', thinking: 'off', maxOutputTokens: 1624 }));
    expect(create.mock.calls[0][0].reasoning_effort).toBe('low');
  });
});
