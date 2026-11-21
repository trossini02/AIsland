import { describe, expect, it, vi } from 'vitest';
import { AnthropicProvider, type AnthropicLike } from './anthropic';
import { OllamaProvider } from './ollama';
import { OpenAIProvider, type OpenAILike } from './openai';
import { OpenRouterProvider } from './openrouter';
import { ProviderError, samplingOf, type CompletionRequest } from './types';

/**
 * Line A1: each adapter says what really happened on a call (`call`): the body it sent (never its headers), the reply as
 * it came, the model the provider says it served, OpenRouter's upstream host, the finish reason, the thinking text, any
 * refusal, and the sampling settings sent ("provider default" for the ones it doesn't send). Recording only: what is sent
 * and what the call returns are as before.
 */
const KEY = 'sk-SENTINEL-KEY-0123456789';
const req = (over: Partial<CompletionRequest> = {}): CompletionRequest => ({
  model: 'm', system: 'SYS', messages: [{ role: 'user', content: 'hello' }],
  schema: { type: 'object' }, thinking: 'off', maxOutputTokens: 600, timeoutMs: 5000, ...over,
});
const DEFAULTS = { temperature: 'provider default', topP: 'provider default', topK: 'provider default', seed: 'provider default' };
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fetchOf = (responses: Response[]): typeof fetch => {
  let i = 0;
  return (async () => responses[Math.min(i++, responses.length - 1)].clone()) as unknown as typeof fetch;
};
const failure = async (p: Promise<unknown>): Promise<ProviderError> => p.then(() => { throw new Error('should have failed'); }, (e) => e as ProviderError);

describe('samplingOf', () => {
  it('says "provider default" for every setting a body does not send', () => {
    expect(samplingOf({ model: 'x', max_tokens: 600 })).toEqual({ ...DEFAULTS, maxTokens: 600 });
  });
  it('reads the settings a body sends, at the top or in Ollama\'s options', () => {
    expect(samplingOf({ temperature: 0.2, top_p: 0.9, max_completion_tokens: 50 })).toEqual({ ...DEFAULTS, temperature: 0.2, topP: 0.9, maxTokens: 50 });
    expect(samplingOf({ options: { temperature: 0, seed: 7, top_k: 40, num_predict: 300 } })).toEqual({ temperature: 0, topP: 'provider default', topK: 40, seed: 7, maxTokens: 300 });
  });
});

describe('OpenRouter', () => {
  const reply = {
    id: 'gen-1', model: 'vendor/model-2026-01', provider: 'SomeHost',
    choices: [{ message: { content: '{"thought":"hi","actions":[]}', reasoning: 'Let me think.' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.001 },
  };
  it('records the served model, upstream host, finish reason, thinking and the body sent', async () => {
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn: fetchOf([json(reply)]) });
    const r = await p.complete(req({ model: 'vendor/model' }));
    expect(r.text).toBe('{"thought":"hi","actions":[]}');
    expect(r.call).toMatchObject({
      servedModel: 'vendor/model-2026-01', upstreamProvider: 'SomeHost', responseId: 'gen-1', finishReason: 'stop',
      reasoning: 'Let me think.', refusal: null, httpRequests: 1, sampling: { ...DEFAULTS, maxTokens: 600 },
    });
    expect((r.call!.request as { model: string }).model).toBe('vendor/model');
    expect(r.call!.response).toEqual(reply);
    expect(JSON.stringify(r.call)).not.toContain(KEY);
  });
  it('records the body that answered after a format step-down, and how many were sent', async () => {
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn: fetchOf([json({ error: 'response_format not supported' }, 400), json(reply)]) });
    const r = await p.complete(req());
    expect(r.call!.httpRequests).toBe(2);
    expect((r.call!.request as { response_format: { type: string } }).response_format.type).toBe('json_object');
  });
  it('keeps a refused request\'s reply on its error, with the key taken out', async () => {
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn: fetchOf([json({ error: { message: `bad key ${KEY}` } }, 422)]) });
    const e = await failure(p.complete(req()));
    expect(e.message).toMatch(/^OpenRouter refused the request \(422\)/);
    expect(e.call?.response).toEqual({ error: { message: 'bad key ***' } });
    expect(JSON.stringify(e.call)).not.toContain(KEY);
  });
});

describe('Anthropic', () => {
  const make = (create: (p: any) => unknown) => {
    const client = { messages: { create: vi.fn(async (p: any) => create(p)) }, models: { list: async () => (async function* () {})() } } as unknown as AnthropicLike;
    return new AnthropicProvider({ apiKey: KEY, client });
  };
  it('records the served model, stop reason and thinking blocks', async () => {
    const p = make(() => ({
      id: 'msg_1', model: 'claude-haiku-4-5-20251001', stop_reason: 'end_turn',
      content: [{ type: 'thinking', thinking: 'Hmm.' }, { type: 'text', text: '{"thought":"hi","actions":[]}' }],
      usage: { input_tokens: 10, output_tokens: 5 },
    }));
    const r = await p.complete(req({ model: 'claude-haiku-4-5' }));
    expect(r.call).toMatchObject({
      servedModel: 'claude-haiku-4-5-20251001', upstreamProvider: null, responseId: 'msg_1', finishReason: 'end_turn',
      reasoning: 'Hmm.', refusal: null, sampling: { ...DEFAULTS, maxTokens: 600 },
    });
  });
  it('keeps the refusal text on the error, whose message is as before', async () => {
    const p = make(() => ({ model: 'claude-haiku-4-5', stop_reason: 'refusal', content: [{ type: 'text', text: 'I can\'t help with that.' }], usage: {} }));
    const e = await failure(p.complete(req({ model: 'claude-haiku-4-5' })));
    expect(e.message).toBe('Anthropic declined to answer this request.');
    expect(e.call).toMatchObject({ refusal: 'I can\'t help with that.', finishReason: 'refusal' });
  });
});

describe('a key a provider echoes back is never kept', () => {
  const sdkError = (status: number, body: unknown) => Object.assign(new Error(`${status} error`), { status, headers: new Headers(), error: body });
  it('Anthropic: in the body of an error, or in a reply', async () => {
    const failing = new AnthropicProvider({ apiKey: KEY, client: { messages: { create: async () => { throw sdkError(400, { type: 'error', error: { type: 'invalid_request_error', message: `key ${KEY}` } }); } }, models: { list: async () => (async function* () {})() } } as unknown as AnthropicLike });
    const e = await failure(failing.complete(req()));
    expect(e.call?.response).toBeTruthy();
    expect(JSON.stringify(e.call)).not.toContain(KEY);
    const echoing = new AnthropicProvider({ apiKey: KEY, client: { messages: { create: async () => ({ id: KEY, model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }], usage: {} }) }, models: { list: async () => (async function* () {})() } } as unknown as AnthropicLike });
    expect(JSON.stringify((await echoing.complete(req())).call)).not.toContain(KEY);
  });
  it('OpenAI: in the body of an error, or in a reply', async () => {
    const make = (create: () => unknown) => new OpenAIProvider({ apiKey: KEY, prices: () => ({}), client: { chat: { completions: { create: async () => create() } }, models: { list: async () => (async function* () {})() } } as unknown as OpenAILike });
    const e = await failure(make(() => { throw sdkError(400, { message: `Incorrect key ${KEY}`, code: null }); }).complete(req()));
    expect(e.call?.response).toBeTruthy();
    expect(JSON.stringify(e.call)).not.toContain(KEY);
    const r = await make(() => ({ id: KEY, model: 'm', choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: {} })).complete(req());
    expect(JSON.stringify(r.call)).not.toContain(KEY);
  });
});

describe('a record that can’t be made', () => {
  const odd = (base: Record<string, unknown>) => Object.defineProperty({ ...base }, 'model', { enumerable: true, get() { throw new Error('odd reply'); } });
  it('Anthropic: the answer stands, with no record, and nothing is asked again', async () => {
    const create = vi.fn(async () => odd({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{}' }], usage: {} }));
    const p = new AnthropicProvider({ apiKey: KEY, client: { messages: { create }, models: { list: async () => (async function* () {})() } } as unknown as AnthropicLike });
    const r = await p.complete(req());
    expect([r.text, r.call, create.mock.calls.length]).toEqual(['{}', undefined, 1]);
  });
  it('OpenAI: the answer stands, with no record, and nothing is asked again', async () => {
    const create = vi.fn(async () => odd({ choices: [{ message: { content: '{}' }, finish_reason: 'stop' }], usage: {} }));
    const p = new OpenAIProvider({ apiKey: KEY, prices: () => ({}), client: { chat: { completions: { create } }, models: { list: async () => (async function* () {})() } } as unknown as OpenAILike });
    const r = await p.complete(req());
    expect([r.text, r.call, create.mock.calls.length]).toEqual(['{}', undefined, 1]);
  });
});

describe('OpenAI', () => {
  const make = (create: (p: any) => unknown) => {
    const client = { chat: { completions: { create: vi.fn(async (p: any) => create(p)) } }, models: { list: async () => (async function* () {})() } } as unknown as OpenAILike;
    return new OpenAIProvider({ apiKey: KEY, client, prices: () => ({}) });
  };
  it('records the served model, its fingerprint and the finish reason', async () => {
    const p = make(() => ({
      id: 'chatcmpl-1', model: 'gpt-4.1-mini-2025-04-14', system_fingerprint: 'fp_1',
      choices: [{ message: { content: '{"thought":"hi","actions":[]}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 },
    }));
    const r = await p.complete(req({ model: 'gpt-4.1-mini' }));
    expect(r.call).toMatchObject({ servedModel: 'gpt-4.1-mini-2025-04-14', responseId: 'chatcmpl-1', finishReason: 'stop', refusal: null, sampling: { ...DEFAULTS, maxTokens: 600 } });
    expect((r.call!.response as { system_fingerprint: string }).system_fingerprint).toBe('fp_1');
  });
  it('keeps the refusal text on the error, whose message is as before', async () => {
    const p = make(() => ({ model: 'gpt-4.1-mini', choices: [{ message: { content: null, refusal: 'No.' }, finish_reason: 'stop' }], usage: {} }));
    const e = await failure(p.complete(req({ model: 'gpt-4.1-mini' })));
    expect(e.message).toBe('OpenAI declined to answer this request.');
    expect(e.call?.refusal).toBe('No.');
  });
});

describe('Ollama', () => {
  it('records the served model, done reason, thinking and the options sent', async () => {
    const p = new OllamaProvider({
      fetchFn: fetchOf([json({ model: 'qwen3:8b', message: { content: '{"thought":"x","actions":[]}', thinking: 'ok' }, done_reason: 'stop', prompt_eval_count: 9, eval_count: 5 })]),
    });
    const r = await p.complete(req({ model: 'qwen3:8b' }));
    expect(r.call).toMatchObject({ servedModel: 'qwen3:8b', finishReason: 'stop', reasoning: 'ok', sampling: { ...DEFAULTS, maxTokens: 600 } });
    expect((r.call!.request as { options: { num_ctx: number } }).options.num_ctx).toBe(32768);
  });
});

describe('a key in an error message (review I3): masked in the whole text before it is cut short', () => {
  const sdkError = (status: number, body: unknown) => Object.assign(new Error(`${status} error`), { status, headers: new Headers(), error: body });
  /** Any 8 characters in a row of `key` found in `text`. */
  const pieceOf = (text: string, key: string): string | null => {
    for (let i = 0; i + 8 <= key.length; i++) if (text.includes(key.slice(i, i + 8))) return key.slice(i, i + 8);
    return null;
  };
  // The key starts at about character 180 of what is cut short, so a cut at 200 goes through it. OpenRouter cuts the whole
  // body, {"error":{"message":" included (21 characters); the SDK adapters cut the message.
  const nearCut = (key: string, lead = 176): string => `${'The upstream said no. '.repeat(9).slice(0, lead)} key ${key} was refused, please check it and try again later.`;
  const OWN = 'sk-or-v1-a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0';
  const OTHERS = [
    'sk-ant-api03-Zx9Yw8Vu7Ts6Rq5Po4Nm3Lk2Ji1Hg0Fe9Dc8Ba7',
    'sk-proj-Qw3Er4Ty5Ui6Op7As8Df9Gh0Jk1Lz2Xc3Vb4Nm5',
    'sk-Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Ii9Jj0Kk1Ll2',
  ];

  it('OpenRouter: neither its own key nor any other known key shape', async () => {
    for (const key of [OWN, ...OTHERS]) {
      const p = new OpenRouterProvider({ apiKey: OWN, fetchFn: fetchOf([json({ error: { message: nearCut(key, 155) } }, 500)]) });
      const e = await failure(p.complete(req()));
      expect(e.message).toMatch(/^OpenRouter had a server problem \(500\)/);
      expect(pieceOf(e.message, key), `${key} in "${e.message}"`).toBeNull();
      const bad = new OpenRouterProvider({ apiKey: OWN, fetchFn: fetchOf([json({ error: { message: nearCut(key, 155) } }, 422)]) });
      expect(pieceOf((await failure(bad.complete(req()))).message, key)).toBeNull();
    }
  });
  it('OpenRouter: a Bearer token, whatever it looks like', async () => {
    const token = 'eyJhbGciOiJIUzI1NiJ9.abcdefghijklmnop';
    const p = new OpenRouterProvider({ apiKey: OWN, fetchFn: fetchOf([json({ error: { message: `${'x '.repeat(70)}Authorization: Bearer ${token}` } }, 400)]) });
    const e = await failure(p.complete(req()));
    expect(e.message).toContain('Bearer ***');           // the token starts at about character 183 of the cut body
    expect(pieceOf(e.message, token)).toBeNull();
    expect(pieceOf(JSON.stringify(e.call), token)).toBeNull();
  });
  it('Anthropic: neither its own key nor any other known key shape', async () => {
    const ownKey = 'sk-ant-api03-OWNKEYabcdefghijklmnopqrstuvwxyz012345';
    for (const key of [ownKey, OWN, ...OTHERS]) {
      const client = { messages: { create: async () => { throw sdkError(400, { type: 'error', error: { type: 'invalid_request_error', message: nearCut(key) } }); } }, models: { list: async () => (async function* () {})() } } as unknown as AnthropicLike;
      const e = await failure(new AnthropicProvider({ apiKey: ownKey, client }).complete(req()));
      expect(e.message).toMatch(/^Anthropic refused the request \(400\)/);
      expect(pieceOf(e.message, key), `${key} in "${e.message}"`).toBeNull();
      expect(pieceOf(JSON.stringify(e.call), key)).toBeNull();
    }
  });
  it('OpenAI: neither its own key nor any other known key shape', async () => {
    const ownKey = 'sk-proj-OWNKEYabcdefghijklmnopqrstuvwxyz012345';
    for (const key of [ownKey, OWN, ...OTHERS]) {
      const client = { chat: { completions: { create: async () => { throw sdkError(400, { message: nearCut(key), code: null }); } } }, models: { list: async () => (async function* () {})() } } as unknown as OpenAILike;
      const e = await failure(new OpenAIProvider({ apiKey: ownKey, prices: () => ({}), client }).complete(req()));
      expect(e.message).toMatch(/^OpenAI refused the request \(400\)/);
      expect(pieceOf(e.message, key), `${key} in "${e.message}"`).toBeNull();
      expect(pieceOf(JSON.stringify(e.call), key)).toBeNull();
    }
  });
  it('leaves words that only end in "sk-" alone', async () => {
    const p = new OpenRouterProvider({ apiKey: OWN, fetchFn: fetchOf([json({ error: { message: 'the task-scheduler and risk-assessment-service are down' } }, 422)]) });
    expect((await failure(p.complete(req()))).message).toContain('task-scheduler and risk-assessment-service');
  });
});

describe('a paid call that ends in an error keeps what it cost (review I2)', () => {
  const anthropic = (msg: unknown) => new AnthropicProvider({ apiKey: KEY, client: { messages: { create: async () => msg }, models: { list: async () => (async function* () {})() } } as unknown as AnthropicLike });
  const openai = (res: unknown) => new OpenAIProvider({ apiKey: KEY, prices: () => ({ 'gpt-4.1-mini': { input: 1, output: 2, cacheRead: null, reasoning: null } }), client: { chat: { completions: { create: async () => res } }, models: { list: async () => (async function* () {})() } } as unknown as OpenAILike });
  it('Anthropic: a refusal, and a reply that ran out of its allowance while thinking', async () => {
    const u = { input_tokens: 1000, output_tokens: 600 };
    const refused = await failure(anthropic({ model: 'claude-haiku-4-5', stop_reason: 'refusal', content: [{ type: 'text', text: 'No.' }], usage: u }).complete(req({ model: 'claude-haiku-4-5' })));
    expect(refused.message).toBe('Anthropic declined to answer this request.');
    expect(refused.usage).toEqual({ inputTokens: 1000, cachedInputTokens: 0, outputTokens: 600, reasoningTokens: 0 });
    expect(refused.costUsd).toBeGreaterThan(0);
    const ranOut = await failure(anthropic({ model: 'claude-haiku-4-5', stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: 'Hmm' }], usage: u }).complete(req({ model: 'claude-haiku-4-5' })));
    expect(ranOut.message).toMatch(/used up its output allowance/);
    expect([ranOut.usage?.outputTokens, ranOut.costUsd]).toEqual([600, refused.costUsd]);
  });
  it('OpenAI: a refusal, and a reply that ran out of its allowance', async () => {
    const usage = { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 };
    const refused = await failure(openai({ model: 'gpt-4.1-mini', choices: [{ message: { content: null, refusal: 'No.' }, finish_reason: 'stop' }], usage }).complete(req({ model: 'gpt-4.1-mini' })));
    expect([refused.message, refused.usage?.inputTokens, refused.costUsd]).toEqual(['OpenAI declined to answer this request.', 1_000_000, 3]);
    const ranOut = await failure(openai({ model: 'gpt-4.1-mini', choices: [{ message: { content: '' }, finish_reason: 'length' }], usage }).complete(req({ model: 'gpt-4.1-mini' })));
    expect([ranOut.usage?.outputTokens, ranOut.costUsd]).toEqual([1_000_000, 3]);
  });
  it('OpenRouter: a reply that ran out of its allowance', async () => {
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn: fetchOf([json({ choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: { prompt_tokens: 50, completion_tokens: 600, cost: 0.004 } })]) });
    const e = await failure(p.complete(req()));
    expect([e.usage?.outputTokens, e.costUsd]).toEqual([600, 0.004]);
  });
  it('an error with no reply has none', async () => {
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn: fetchOf([json({ error: 'down' }, 503)]) });
    const e = await failure(p.complete(req()));
    expect([e.usage, e.costUsd]).toEqual([undefined, undefined]);
  });
});
