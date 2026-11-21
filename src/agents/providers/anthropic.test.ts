import { describe, expect, it, vi } from 'vitest';
import { thinkingCannotBeOff } from '../../shared/anthropicModels';
import { ALL_TOOLS } from '../../sim/tools/index';
import { decisionSchema } from '../decision';
import { AnthropicProvider, createAnthropicClient, pinnedFetch, type AnthropicLike } from './anthropic';
import { ANTHROPIC_PRICES } from './anthropic-prices';
import { anthropicSchema } from './anthropicSchema';
import { ProviderError } from './types';
import type { CompletionRequest } from './types';

const KEY = 'sk-ant-FAKE-SECRET-123';

const reply = (usage: Record<string, number> = { input_tokens: 10, output_tokens: 5 }, text = '{"thought":"hi","actions":[]}') => ({
  content: [{ type: 'text', text }], usage, stop_reason: 'end_turn',
});

function stub(create: (params: any, opts?: any) => unknown, models: unknown[] = []): { client: AnthropicLike; create: ReturnType<typeof vi.fn> } {
  const fn = vi.fn(async (p: any, o?: any) => create(p, o));
  const client = {
    messages: { create: fn },
    models: { list: () => (async function* () { for (const m of models) yield m; })() },
  } as unknown as AnthropicLike;
  return { client, create: fn };
}
const make = (create: (p: any, o?: any) => unknown, models: unknown[] = []) => {
  const s = stub(create, models);
  return { ...s, p: new AnthropicProvider({ apiKey: KEY, client: s.client }) };
};
const req = (over: Partial<CompletionRequest> = {}): CompletionRequest => ({
  model: 'claude-haiku-4-5', system: 'SYS', messages: [{ role: 'user', content: 'hello' }],
  schema: { type: 'object', properties: { thought: { type: 'string' } } }, thinking: 'off', maxOutputTokens: 600, timeoutMs: 5000, ...over,
});
const apiError = (status: number, type: string, message: string, headers: Record<string, string> = {}) =>
  Object.assign(new Error(`${status} ${message}`), { status, headers: new Headers(headers), error: { type: 'error', error: { type, message } } });

describe('AnthropicProvider request', () => {
  it('sends the system prompt as a cached text block and the schema as structured output', async () => {
    const { p, create } = make(() => reply());
    await p.complete(req());
    const b = create.mock.calls[0][0];
    expect(b.system).toEqual([{ type: 'text', text: 'SYS', cache_control: { type: 'ephemeral' } }]);
    expect(b.model).toBe('claude-haiku-4-5');
    expect(b.max_tokens).toBe(600);
    // Task 1.11: in the form Anthropic accepts (every object closed).
    expect(b.output_config.format).toEqual({ type: 'json_schema', schema: anthropicSchema(req().schema) });
    expect(b.output_config.format.schema.additionalProperties).toBe(false);
    expect(b.stream).toBeUndefined();
  });

  it('caches the last message before the new observation, only when there is history', async () => {
    const { p, create } = make(() => reply());
    await p.complete(req({ messages: [
      { role: 'user', content: 'obs1' }, { role: 'assistant', content: 'reply1' }, { role: 'user', content: 'obs2' },
    ] }));
    const m = create.mock.calls[0][0].messages;
    expect(m[0]).toEqual({ role: 'user', content: 'obs1' });
    expect(m[1]).toEqual({ role: 'assistant', content: [{ type: 'text', text: 'reply1', cache_control: { type: 'ephemeral' } }] });
    expect(m[2]).toEqual({ role: 'user', content: 'obs2' });
    await p.complete(req());
    expect(create.mock.calls[1][0].messages).toEqual([{ role: 'user', content: 'hello' }]);
  });

  it('passes the timeout signal to the client', async () => {
    const { p, create } = make(() => reply());
    await p.complete(req());
    expect(create.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });
});

describe('AnthropicProvider thinking', () => {
  it('budget models: off sends nothing, low and medium send 1024 and 4096', async () => {
    const { p, create } = make(() => reply());
    await p.complete(req({ thinking: 'off' }));
    await p.complete(req({ thinking: 'low', maxOutputTokens: 1624 }));
    await p.complete(req({ thinking: 'medium', maxOutputTokens: 4696 }));
    const [off, low, med] = create.mock.calls.map((c) => c[0]);
    expect(off.thinking).toBeUndefined();
    expect(off.output_config.effort).toBeUndefined();
    expect(low.thinking).toEqual({ type: 'enabled', budget_tokens: 1024 });
    expect(med.thinking).toEqual({ type: 'enabled', budget_tokens: 4096 });
  });

  it('adaptive models use adaptive thinking with effort (budget_tokens would be a 400)', async () => {
    const { p, create } = make(() => reply());
    await p.complete(req({ model: 'claude-sonnet-5-5', thinking: 'low' }));
    await p.complete(req({ model: 'claude-sonnet-5-5', thinking: 'medium' }));
    const [low, med] = create.mock.calls.map((c) => c[0]);
    expect(low.thinking).toEqual({ type: 'adaptive' });
    expect(low.output_config.effort).toBe('low');
    expect(med.output_config.effort).toBe('medium');
    expect(JSON.stringify([low, med])).not.toContain('budget_tokens');
  });

  it('turns thinking off the way each model allows', async () => {
    const { p, create } = make(() => reply());
    for (const model of ['claude-sonnet-5-5', 'claude-sonnet-5', 'claude-opus-5-5', 'claude-sonnet-4-6']) {
      await p.complete(req({ model, thinking: 'off' }));
    }
    const [s55, s5, o55, s46] = create.mock.calls.map((c) => c[0]);
    expect(s55.thinking).toEqual({ type: 'between_tools' });
    expect(s5.thinking).toEqual({ type: 'disabled' });
    expect(o55.thinking).toBeUndefined();          // cannot be switched off: lowest effort instead
    expect(o55.output_config.effort).toBe('low');
    expect(s46.thinking).toBeUndefined();
  });
});

describe('AnthropicProvider cost', () => {
  it('prices input, cache reads, cache writes and output from the table', async () => {
    const { p } = make(() => reply({ input_tokens: 1000, cache_read_input_tokens: 5000, cache_creation_input_tokens: 2000, output_tokens: 400 }));
    const r = await p.complete(req({ model: 'claude-sonnet-5-5' }));
    const t = ANTHROPIC_PRICES['claude-sonnet-5-5'];
    expect(t).toBeDefined();
    const expected = (1000 * t.input + 5000 * (t.cacheRead as number) + 2000 * t.cacheWrite + 400 * t.output) / 1e6;
    expect(r.costUsd).toBeCloseTo(expected, 10);
    expect(r.usage).toEqual({ inputTokens: 8000, cachedInputTokens: 5000, outputTokens: 400, reasoningTokens: 0 });
  });

  it('gives the plain figures for a priced model (spot check)', async () => {
    const { p } = make(() => reply({ input_tokens: 1000, cache_read_input_tokens: 5000, output_tokens: 400 }));
    const r = await p.complete(req({ model: 'claude-sonnet-5-5' }));
    expect(r.costUsd).toBeCloseTo((1000 * 2 + 5000 * 0.1 + 400 * 10) / 1e6, 10);
  });

  it('is null for an unknown model', async () => {
    const { p } = make(() => reply());
    expect((await p.complete(req({ model: 'claude-future-9' }))).costUsd).toBeNull();
  });

  it('returns the reply text and ignores thinking blocks', async () => {
    const { p } = make(() => ({
      content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: '{"a":1}' }], usage: { input_tokens: 1, output_tokens: 1 },
    }));
    expect((await p.complete(req())).text).toBe('{"a":1}');
  });
});

describe('AnthropicProvider schema fallback', () => {
  it('retries once without structured output when the schema is refused, and remembers', async () => {
    let n = 0;
    const { p, create } = make((params) => {
      n += 1;
      if (params.output_config?.format) throw apiError(400, 'invalid_request_error', 'output_config.format: schema is not supported');
      return reply();
    });
    const first = await p.complete(req());
    expect(first.text).toContain('thought');
    expect(first.format).toBe('none');
    expect(create.mock.calls[1][0].output_config?.format).toBeUndefined();
    await p.complete(req());
    expect(n).toBe(3);
    expect((await make(() => reply()).p.complete(req())).format).toBe('schema');
    expect(create.mock.calls[2][0].output_config?.format).toBeUndefined();
  });

  it('goes on without structured output when the grammar takes past the trial window, and remembers', async () => {
    const s = stub((params, opts) => (params.output_config?.format
      ? new Promise((_res, rej) => opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
      : reply()));
    const p = new AnthropicProvider({ apiKey: KEY, client: s.client, formatTrialMs: 20 });
    expect((await p.complete(req())).text).toContain('thought');
    expect(s.create.mock.calls.map((c) => Boolean(c[0].output_config?.format))).toEqual([true, false]);
    await p.complete(req());
    expect(s.create.mock.calls[2][0].output_config?.format).toBeUndefined();
  });

  it('gives structured output the full timeout once it has answered for the model', async () => {
    let n = 0;
    const s = stub((_params, opts) => new Promise((res, rej) => {
      const timer = setTimeout(() => res(reply()), n++ === 0 ? 0 : 60);
      opts.signal.addEventListener('abort', () => { clearTimeout(timer); rej(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    }));
    const p = new AnthropicProvider({ apiKey: KEY, client: s.client, formatTrialMs: 20 });
    await p.complete(req());
    await p.complete(req());
    expect(s.create.mock.calls.map((c) => Boolean(c[0].output_config?.format))).toEqual([true, true]);
  });

  it('goes on without structured output when the compiled grammar is too large (Task 2.11 measurement)', async () => {
    const { p, create } = make((params) => {
      if (params.output_config?.format) throw apiError(400, 'invalid_request_error', 'The compiled grammar is too large, which would cause performance issues.');
      return reply();
    });
    expect((await p.complete(req())).format).toBe('none');
    expect(create.mock.calls[1][0].output_config?.format).toBeUndefined();
  });

  /** A client where a request with the schema answers after `withMs` and one without after `withoutMs` (Infinity hangs). */
  const timedClient = (withMs: number, withoutMs: number) => stub((params, opts) => new Promise((res, rej) => {
    const ms = params.output_config?.format ? withMs : withoutMs;
    const timer = Number.isFinite(ms) ? setTimeout(() => res(reply()), ms) : undefined;
    opts.signal.addEventListener('abort', () => { clearTimeout(timer); rej(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
  }));

  it('goes back to structured output next turn when the reply without it was slow too (fix round 1)', async () => {
    const s = timedClient(Infinity, 60);
    const p = new AnthropicProvider({ apiKey: KEY, client: s.client, formatTrialMs: 20 });
    expect((await p.complete(req())).format).toBe('none');
    await p.complete(req()).catch(() => undefined);
    expect(Boolean(s.create.mock.calls[2][0].output_config?.format)).toBe(true);
  });

  it('skips the trial when thinking is on (fix round 1)', async () => {
    const s = timedClient(60, 0);
    const p = new AnthropicProvider({ apiKey: KEY, client: s.client, formatTrialMs: 20 });
    expect((await p.complete(req({ model: 'claude-sonnet-5-5', thinking: 'low' }))).format).toBe('schema');
    expect(s.create).toHaveBeenCalledTimes(1);
  });

  it('goes on without structured output when the schema is too complex to compile', async () => {
    const { p, create } = make((params) => {
      if (params.output_config?.format) throw apiError(400, 'invalid_request_error', 'Schema is too complex for compilation.');
      return reply();
    });
    await p.complete(req());
    expect(create.mock.calls[1][0].output_config?.format).toBeUndefined();
  });

  it('keeps structured output when only the effort value is rejected', async () => {
    const { p, create } = make((params) => {
      if (params.output_config?.effort) throw apiError(400, 'invalid_request_error', 'output_config.effort: invalid value');
      return reply();
    });
    await expect(p.complete(req({ model: 'claude-sonnet-5-5', thinking: 'low' }))).rejects.toMatchObject({ kind: 'bad_request' });
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('AnthropicProvider strict answer format (Task 1.11)', () => {
  const DROPPED = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems', 'uniqueItems'];
  /** The first thing in a schema that Anthropic's documented limits refuse (an unsupported keyword, an open object), or null. */
  const breaksLimits = (n: any): string | null => {
    if (!n || typeof n !== 'object') return null;
    const own = DROPPED.find((k) => k in n) ?? (n.type === 'object' && n.additionalProperties !== false ? 'additionalProperties' : null);
    if (own) return own;
    const subs = [...Object.values(n.properties ?? {}), ...(Array.isArray(n.items) ? n.items : [n.items]), ...(n.anyOf ?? [])];
    for (const x of subs) {
      const found = breaksLimits(x);
      if (found) return found;
    }
    return null;
  };
  /** A client that refuses, as Anthropic does, a schema that breaks those limits, and answers with a JSON decision otherwise. */
  const enforcing = () => make((params) => {
    const schema = params.output_config?.format?.schema;
    const broken = schema ? breaksLimits(schema) : null;
    if (broken === 'additionalProperties') throw apiError(400, 'invalid_request_error', "output_config.format.schema: For 'object' type, 'additionalProperties' must be explicitly set to false");
    if (broken) throw apiError(400, 'invalid_request_error', `output_config.format.schema: '${broken}' is not supported`);
    return reply();
  });
  const decision = () => req({ model: 'claude-haiku-5-5', schema: decisionSchema(ALL_TOOLS, true) });

  it("the stub refuses the decision schema as it is (what the owner's runs got)", () => {
    expect(breaksLimits(decisionSchema(ALL_TOOLS, true))).not.toBeNull();
  });

  it('gets a strict JSON answer on the first call from a client that enforces those limits', async () => {
    const { p, create } = enforcing();
    const r = await p.complete(decision());
    expect(r.format).toBe('schema');
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][0].output_config.format.schema).toEqual(anthropicSchema(decisionSchema(ALL_TOOLS, true)));
    expect(r.call?.formatRefused).toBeUndefined();
  });

  it('steps down to none, and says why, when even the cleaned schema is refused', async () => {
    const { p, create } = make((params) => {
      if (params.output_config?.format) throw apiError(400, 'invalid_request_error', `Schema is too complex for compilation. ${KEY}`);
      return reply();
    });
    const first = await p.complete(decision());
    expect(first.format).toBe('none');
    expect(create.mock.calls[0][0].output_config.format.schema).toEqual(anthropicSchema(decisionSchema(ALL_TOOLS, true)));
    expect(first.call?.formatRefused).toContain('Schema is too complex for compilation.');
    expect(first.call?.formatRefused).not.toContain(KEY);
    // The model is remembered: the next call goes without the schema, and only the call that stepped down says why.
    const second = await p.complete(decision());
    expect(second.format).toBe('none');
    expect(create).toHaveBeenCalledTimes(3);
    expect(second.call?.formatRefused).toBeUndefined();
  });

  it('says why on the error too, when the call without the schema then fails', async () => {
    const { p } = make((params) => {
      if (params.output_config?.format) throw apiError(400, 'invalid_request_error', 'The compiled grammar is too large, which would cause performance issues.');
      throw apiError(529, 'overloaded_error', 'Overloaded');
    });
    const e = await p.complete(decision()).then(() => null, (x) => x as ProviderError);
    expect(e?.kind).toBe('server');
    expect(e?.call?.formatRefused).toContain('compiled grammar is too large');
  });

  it('says why when the schema got no reply within the trial window', async () => {
    const s = stub((params, opts) => (params.output_config?.format
      ? new Promise((_res, rej) => opts.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))))
      : reply()));
    const p = new AnthropicProvider({ apiKey: KEY, client: s.client, formatTrialMs: 20 });
    const r = await p.complete(req());
    expect(r.format).toBe('none');
    expect(r.call?.formatRefused).toBe('No reply with the schema within 20 ms.');
  });
});

describe('thinkingCannotBeOff', () => {
  it('is true for Opus 5.5, Fable and Mythos only', () => {
    for (const m of ['claude-opus-5-5', 'claude-fable-5-2', 'claude-fable-5', 'claude-mythos-5-1', 'claude-opus-5-5-20261101']) expect(thinkingCannotBeOff(m)).toBe(true);
    for (const m of ['claude-sonnet-5-5', 'claude-haiku-4-5', 'claude-opus-5', 'claude-opus-4-8', 'unknown']) expect(thinkingCannotBeOff(m)).toBe(false);
  });
});

describe('the real client', () => {
  it('uses Anthropic host and the stored key, whatever the environment says', () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', 'https://proxy.example.com');
    vi.stubEnv('ANTHROPIC_API_KEY', 'env-key');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'env-token');
    try {
      const c = createAnthropicClient(KEY) as any;
      expect(c.baseURL).toBe('https://api.anthropic.com');
      expect(c.apiKey).toBe(KEY);
      expect(c.authToken).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses to send anything to another host', async () => {
    await expect(pinnedFetch('https://proxy.example.com/v1/messages')).rejects.toThrow(/not an Anthropic address/);
    await expect(pinnedFetch('https://api.anthropic.com.evil.example/v1/messages')).rejects.toThrow(/not an Anthropic address/);
  });

  it('never follows a redirect (the key must not travel to another host)', async () => {
    const f = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', f);
    try {
      await pinnedFetch('https://api.anthropic.com/v1/models', { headers: { a: 'b' } });
      expect((f.mock.calls[0] as unknown[])[1]).toMatchObject({ redirect: 'error', headers: { a: 'b' } });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('AnthropicProvider limits', () => {
  it('running out of tokens with no text is a non-retryable bad_request', async () => {
    const { p } = make(() => ({ content: [{ type: 'thinking', thinking: '...' }], usage: {}, stop_reason: 'max_tokens' }));
    const e = await p.complete(req()).then(() => { throw new Error('should have failed'); }, (x) => x as ProviderError);
    expect(e.kind).toBe('bad_request');
    expect(e.retryable).toBe(false);
  });
  it('sends the allowance it is given: the mind gives a model that can\'t switch thinking off the Low one (Ruling BO, R-I2)', async () => {
    const { p, create } = make(() => reply());
    await p.complete(req({ model: 'claude-opus-5-5', thinking: 'off', maxOutputTokens: 1624 }));
    await p.complete(req({ model: 'claude-haiku-4-5', thinking: 'off', maxOutputTokens: 600 }));
    expect(create.mock.calls.map((c) => c[0].max_tokens)).toEqual([1624, 600]);
  });
  it('408 and 409 are retryable server errors', async () => {
    for (const s of [408, 409]) {
      const e = await make(() => { throw apiError(s, 'x', 'y'); }).p.complete(req()).then(() => null, (x) => x as ProviderError);
      expect(e!.kind).toBe('server');
    }
  });
});

describe('AnthropicProvider errors', () => {
  const fail = async (e: unknown): Promise<ProviderError> => {
    const { p } = make(() => { throw e; });
    return p.complete(req()).then(() => { throw new Error('should have failed'); }, (x) => x as ProviderError);
  };

  it('401 authentication_error is auth', async () => {
    const e = await fail(apiError(401, 'authentication_error', `invalid x-api-key ${KEY}`));
    expect(e).toBeInstanceOf(ProviderError);
    expect(e.kind).toBe('auth');
    expect(e.retryable).toBe(false);
  });

  it('a credit-balance 400 is credits, with the plain message', async () => {
    const e = await fail(apiError(400, 'invalid_request_error', 'Your credit balance is too low to access the Anthropic API.'));
    expect(e.kind).toBe('credits');
    expect(e.message).toBe('Your Anthropic credit balance is too low.');
  });

  it('402 billing_error is credits too', async () => {
    expect((await fail(apiError(402, 'billing_error', 'billing problem'))).kind).toBe('credits');
  });

  it('429 is rate_limit and keeps retry-after', async () => {
    const e = await fail(apiError(429, 'rate_limit_error', 'slow down', { 'retry-after': '7' }));
    expect(e.kind).toBe('rate_limit');
    expect(e.retryAfterMs).toBe(7000);
    expect(e.retryable).toBe(true);
  });

  it('529 overloaded_error and 500 are server', async () => {
    const e = await fail(apiError(529, 'overloaded_error', 'Overloaded'));
    expect(e.kind).toBe('server');
    expect(e.retryable).toBe(true);
    expect((await fail(apiError(500, 'api_error', 'oops'))).kind).toBe('server');
  });

  it('other 4xx is bad_request', async () => {
    expect((await fail(apiError(400, 'invalid_request_error', 'messages: bad'))).kind).toBe('bad_request');
  });

  it('a connection failure is network, an abort is timeout', async () => {
    expect((await fail(new Error(`connect failed ${KEY}`))).kind).toBe('network');
    expect((await fail(Object.assign(new Error('Request timed out.'), { name: 'APIConnectionTimeoutError' }))).kind).toBe('timeout');
  });

  it('a refusal is a final bad_request, not a retry', async () => {
    const { p } = make(() => ({ content: [], usage: { input_tokens: 1, output_tokens: 0 }, stop_reason: 'refusal' }));
    await expect(p.complete(req())).rejects.toMatchObject({ kind: 'bad_request', retryable: false });
  });

  it('never puts the key in any message', async () => {
    const cases = [
      apiError(401, 'authentication_error', `bad ${KEY}`), apiError(400, 'invalid_request_error', `x ${KEY}`),
      apiError(529, 'overloaded_error', `y ${KEY}`), apiError(500, 'api_error', `z ${KEY}`), new Error(KEY),
    ];
    for (const c of cases) expect((await fail(c)).message).not.toContain(KEY);
  });
});

describe('AnthropicProvider.listModels', () => {
  it('attaches prices to known ids and null to unknown ones', async () => {
    const { p } = make(() => reply(), [
      { id: 'claude-sonnet-5-5', display_name: 'Claude Sonnet 5.5', max_input_tokens: 1000000 },
      { id: 'claude-mystery-1', display_name: 'Mystery' },
    ]);
    const list = await p.listModels();
    const t = ANTHROPIC_PRICES['claude-sonnet-5-5'];
    expect(list[0]).toEqual({
      id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', contextLength: 1000000,
      price: { input: t.input, output: t.output, cacheRead: t.cacheRead, reasoning: null },
    });
    expect(list[1]).toEqual({ id: 'claude-mystery-1', name: 'Mystery', price: null, contextLength: null });
  });

  it('maps a failed list to a ProviderError without the key', async () => {
    const s = stub(() => reply());
    (s.client as any).models.list = () => { throw apiError(401, 'authentication_error', KEY); };
    const p = new AnthropicProvider({ apiKey: KEY, client: s.client });
    await expect(p.listModels()).rejects.toMatchObject({ kind: 'auth' });
  });
});

// R-I1 (research audit): with the answer format's trial off (Research settings), the schema gets the full timeout, so a
// model steps down only when Anthropic refuses the schema, never because a reply was slow.
describe('AnthropicProvider without the format trial (R-I1)', () => {
  it('waits for a slow schema reply instead of stepping down', async () => {
    const s = stub((_params, opts) => new Promise((res, rej) => {
      const timer = setTimeout(() => res(reply()), 60);
      opts.signal.addEventListener('abort', () => { clearTimeout(timer); rej(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    }));
    const p = new AnthropicProvider({ apiKey: KEY, client: s.client, formatTrialMs: 20 });
    expect((await p.complete(req({ formatTrial: false }))).format).toBe('schema');
    expect(s.create).toHaveBeenCalledTimes(1);
  });
});
