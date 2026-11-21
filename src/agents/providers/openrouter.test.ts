import { describe, expect, it } from 'vitest';
import { ALL_TOOLS } from '../../sim/tools/index';
import { decisionSchema } from '../decision';
import { anthropicSchema } from './anthropicSchema';
import { OpenRouterProvider } from './openrouter';
import type { CompletionRequest } from './types';

const BASE = 'https://openrouter.ai/api/v1';
const KEY = 'test-key';

interface Rec { url: string; headers: Record<string, string>; body: any }
function mockFetch(responses: (Response | Error)[]): { fetchFn: typeof fetch; calls: Rec[] } {
  const calls: Rec[] = [];
  let i = 0;
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push({ url: String(url), headers: init?.headers as Record<string, string>, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const r = responses[Math.min(i++, responses.length - 1)];
    if (r instanceof Error) throw r;
    return r.clone();
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

const OK = json({
  choices: [{ message: { content: '{"thought":"hi","actions":[]}' } }],
  usage: { prompt_tokens: 6000, completion_tokens: 420, prompt_tokens_details: { cached_tokens: 5000 }, completion_tokens_details: { reasoning_tokens: 0 }, cost: 0.0012 },
});

const req = (over: Partial<CompletionRequest> = {}): CompletionRequest => ({
  model: 'vendor/model', system: 'SYS', messages: [{ role: 'user', content: 'hello' }],
  schema: { type: 'object' }, thinking: 'off', maxOutputTokens: 600, timeoutMs: 5000, ...over,
});
const make = (responses: (Response | Error)[]) => {
  const m = mockFetch(responses);
  return { ...m, p: new OpenRouterProvider({ apiKey: KEY, fetchFn: m.fetchFn }) };
};

describe('OpenRouterProvider limits', () => {
  it('an empty reply cut off by the token limit is a non-retryable bad_request', async () => {
    const { p } = make([json({ choices: [{ message: { content: '' }, finish_reason: 'length' }], usage: {} })]);
    const e = await p.complete(req()).then(() => { throw new Error('should have failed'); }, (x) => x as { kind: string; retryable: boolean });
    expect(e.kind).toBe('bad_request');
    expect(e.retryable).toBe(false);
  });
  it('408 and 409 are retryable server errors', async () => {
    for (const s of [408, 409]) {
      const e = await make([json({}, s)]).p.complete(req()).then(() => null, (x) => x as { kind: string });
      expect(e!.kind).toBe('server');
    }
  });
});

describe('OpenRouterProvider', () => {
  it('marks the last history message as cacheable, and only when there is history', async () => {
    const { p, calls } = make([OK, OK]);
    await p.complete(req({ messages: [
      { role: 'user', content: 'obs1' }, { role: 'assistant', content: 'reply1' }, { role: 'user', content: 'obs2' },
    ] }));
    const m = calls[0].body.messages;
    expect(m[1]).toEqual({ role: 'user', content: 'obs1' });
    expect(m[2]).toEqual({ role: 'assistant', content: [{ type: 'text', text: 'reply1', cache_control: { type: 'ephemeral' } }] });
    expect(m[3]).toEqual({ role: 'user', content: 'obs2' });
    await p.complete(req());
    expect(calls[1].body.messages[1]).toEqual({ role: 'user', content: 'hello' });
  });


  it('sends the request shape and maps usage and cost', async () => {
    const { p, calls } = make([OK]);
    const r = await p.complete(req());
    expect(calls[0].url.startsWith(BASE)).toBe(true);
    expect(calls[0].url).toBe(`${BASE}/chat/completions`);
    expect(calls[0].headers.Authorization).toBe('Bearer test-key');
    expect(calls[0].headers['HTTP-Referer']).toBe('https://github.com/trossini02/AIsland');
    expect(calls[0].headers['X-Title']).toBe('AIsland');
    const b = calls[0].body;
    expect(b.model).toBe('vendor/model');
    expect(b.messages[0]).toEqual({ role: 'system', content: [{ type: 'text', text: 'SYS', cache_control: { type: 'ephemeral' } }] });
    expect(b.messages[1]).toEqual({ role: 'user', content: 'hello' });
    expect(b.response_format).toEqual({ type: 'json_schema', json_schema: { name: 'decision', strict: false, schema: { type: 'object' } } });
    expect(b.max_tokens).toBe(600);
    expect(b.reasoning).toEqual({ enabled: false });
    expect(b.usage).toEqual({ include: true });
    expect(r.text).toBe('{"thought":"hi","actions":[]}');
    expect(r.usage).toEqual({ inputTokens: 6000, cachedInputTokens: 5000, outputTokens: 420, reasoningTokens: 0 });
    expect(r.costUsd).toBe(0.0012);
  });

  it('sends the cleaned schema to OpenRouter for anthropic/ models (Task 1.11), and the schema as it is to others', async () => {
    const { p, calls } = make([OK, OK]);
    const schema = decisionSchema(ALL_TOOLS, true);
    await p.complete(req({ model: 'anthropic/claude-haiku-5.5', schema }));
    const sent = calls[0].body.response_format.json_schema.schema;
    expect(sent).toEqual(anthropicSchema(schema));
    expect(JSON.stringify(sent)).not.toContain('"maximum":');
    expect(JSON.stringify(sent)).not.toContain('"maxItems":');
    await p.complete(req({ model: 'vendor/model', schema }));
    expect(calls[1].body.response_format.json_schema.schema).toEqual(schema);
  });

  it('maps thinking low to an effort', async () => {
    const { p, calls } = make([OK]);
    await p.complete(req({ thinking: 'low' }));
    expect(calls[0].body.reasoning).toEqual({ effort: 'low' });
  });

  it.each([
    [401, 'auth'], [403, 'auth'], [402, 'credits'], [429, 'rate_limit'], [503, 'server'], [400, 'bad_request'],
  ])('maps HTTP %i to %s without leaking the key', async (status, kind) => {
    const { p } = make([json({ error: { message: `bad Bearer ${KEY}` } }, status, status === 429 ? { 'Retry-After': '3' } : {})]);
    const err = await p.complete(req()).catch((e) => e);
    expect(err.kind).toBe(kind);
    expect(err.message).not.toContain(KEY);
    if (status === 429) expect(err.retryAfterMs).toBe(3000);
    if (status === 402) expect(err.message).toBe('OpenRouter credits have run out.');
  });

  it('maps a rejected fetch to network, key-free', async () => {
    const { p } = make([new TypeError(`fetch failed for ${KEY}`)]);
    const err = await p.complete(req()).catch((e) => e);
    expect(err.kind).toBe('network');
    expect(err.message).not.toContain(KEY);
  });

  it('maps an abort to timeout', async () => {
    const abort = Object.assign(new Error('aborted'), { name: 'AbortError' });
    const { p } = make([abort]);
    expect((await p.complete(req()).catch((e) => e)).kind).toBe('timeout');
  });

  it('says which answer format each reply used (I2)', async () => {
    const bad = () => json({ error: { message: 'response_format not supported' } }, 400);
    expect((await make([OK]).p.complete(req())).format).toBe('schema');
    expect((await make([bad(), OK]).p.complete(req())).format).toBe('json');
    expect((await make([bad(), bad(), OK]).p.complete(req())).format).toBe('none');
  });

  it('falls back from json_schema to json_object to none, and caches the level per model', async () => {
    const bad = () => json({ error: { message: 'response_format not supported' } }, 400);
    const { p, calls } = make([bad(), bad(), OK, OK]);
    await p.complete(req());
    expect(calls).toHaveLength(3);
    expect(calls[1].body.response_format.type).toBe('json_object');
    expect(calls[2].body.response_format).toBeUndefined();
    await p.complete(req());
    expect(calls).toHaveLength(4);
    expect(calls[3].body.response_format).toBeUndefined();
  });

  it('steps down to json_object when json_schema hangs past the trial window, and remembers (an uncompilable grammar)', async () => {
    const calls: string[] = [];
    const fetchFn = ((_u: string, init?: RequestInit) => {
      const format = JSON.parse(String(init?.body)).response_format?.type as string;
      calls.push(format);
      if (format !== 'json_schema') return Promise.resolve(OK.clone());
      return new Promise((_res, rej) => init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    }) as unknown as typeof fetch;
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn, formatTrialMs: 20 });
    expect((await p.complete(req())).text).toContain('thought');
    expect(calls).toEqual(['json_schema', 'json_object']);
    await p.complete(req());
    expect(calls).toEqual(['json_schema', 'json_object', 'json_object']);
  });

  it('gives a format that has answered for the model the full timeout', async () => {
    let n = 0;
    const fetchFn = ((_u: string, init?: RequestInit) => new Promise((res, rej) => {
      const timer = setTimeout(() => res(OK.clone()), n++ === 0 ? 0 : 60);
      init?.signal?.addEventListener('abort', () => { clearTimeout(timer); rej(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    })) as unknown as typeof fetch;
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn, formatTrialMs: 20 });
    await p.complete(req());
    await p.complete(req());                     // slower than the trial window, but json_schema already answered
    expect(n).toBe(2);
  });

  it('steps down when the schema is too complex to compile', async () => {
    const { p, calls } = make([json({ error: { message: 'Provider returned error: Schema is too complex for compilation.' } }, 400), OK]);
    await p.complete(req());
    expect(calls[1].body.response_format.type).toBe('json_object');
  });

  it('steps down at once when Anthropic says the compiled grammar is too large (Task 2.11 measurement)', async () => {
    const raw = '{"type":"error","error":{"type":"invalid_request_error","message":"The compiled grammar is too large, which would cause performance issues."}}';
    const { p, calls } = make([json({ error: { message: 'Provider returned error', code: 400, metadata: { raw } } }, 400), OK]);
    expect((await p.complete(req())).format).toBe('json');
    expect(calls[1].body.response_format.type).toBe('json_object');
  });

  /** A fetch where each format answers after its own delay in ms (Infinity: hangs until aborted). */
  const timed = (delays: Record<string, number>, seen: string[]) => ((_u: string, init?: RequestInit) => new Promise((res, rej) => {
    const format = (JSON.parse(String(init?.body)).response_format?.type as string | undefined) ?? 'none';
    seen.push(format);
    const ms = delays[format];
    const timer = Number.isFinite(ms) ? setTimeout(() => res(OK.clone()), ms) : undefined;
    init?.signal?.addEventListener('abort', () => { clearTimeout(timer); rej(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
  })) as unknown as typeof fetch;

  it('trials only the schema format, and goes back to it next turn when the fallback was slow too (fix round 1)', async () => {
    const seen: string[] = [];
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn: timed({ json_schema: Infinity, json_object: 60 }, seen), formatTrialMs: 20 });
    expect((await p.complete(req())).format).toBe('json');           // json_object is never cut short by the trial
    expect(seen).toEqual(['json_schema', 'json_object']);
    await p.complete(req()).catch(() => undefined);
    expect(seen[2]).toBe('json_schema');                              // the model was slow, not the schema: not remembered
  });

  it('skips the trial when thinking is on: a long first reply is normal then (fix round 1)', async () => {
    const seen: string[] = [];
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn: timed({ json_schema: 60 }, seen), formatTrialMs: 20 });
    expect((await p.complete(req({ thinking: 'low' }))).format).toBe('schema');
    expect(seen).toEqual(['json_schema']);
  });

  it('listModels converts per-token prices to per million', async () => {
    const { p, calls } = make([json({ data: [
      { id: 'a/b', name: 'AB', context_length: 8000, pricing: { prompt: '0.000002', completion: '0.00001', input_cache_read: '0.0000005', internal_reasoning: '0.00001' } },
      { id: 'c/d', name: 'CD', context_length: 1000, pricing: { prompt: '0.000001', completion: '0.000002' } },
      { id: 'router', name: 'Router', pricing: { prompt: '-1', completion: '-1' } },
    ] })]);
    const m = await p.listModels();
    expect(calls[0].url).toBe(`${BASE}/models`);
    expect(m[0].price?.input).toBeCloseTo(2);
    expect(m[0].price?.output).toBeCloseTo(10);
    expect(m[0].price?.cacheRead).toBeCloseTo(0.5);
    expect(m[0].contextLength).toBe(8000);
    expect(m[1].price?.cacheRead).toBeNull();
    expect(m[2].price).toBeNull();
  });

  it('times out when the request hangs (real abort path)', async () => {
    const fetchFn = ((_u: string, init?: RequestInit) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })) as unknown as typeof fetch;
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn });
    const err = await p.complete(req({ timeoutMs: 20 })).catch((e) => e);
    expect(err.kind).toBe('timeout');
  });

  it('rejects when the caller aborts mid-flight', async () => {
    const fetchFn = ((_u: string, init?: RequestInit) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })) as unknown as typeof fetch;
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn });
    const ctl = new AbortController();
    const pending = p.complete(req({ signal: ctl.signal, timeoutMs: 5000 })).catch((e) => e);
    setTimeout(() => ctl.abort(), 10);
    expect((await pending).kind).toBe('timeout');
  });

  it('treats empty or junk prices as unknown, not free', async () => {
    const { p } = make([json({ data: [
      { id: 'e', name: 'E', pricing: { prompt: '', completion: '0.000001' } },
      { id: 'f', name: 'F', pricing: { prompt: '0.000001', completion: 'abc' } },
      { id: 'g', name: 'G', pricing: { prompt: '0.0000003', completion: '0.000001', input_cache_read: '', internal_reasoning: '' } },
    ] })]);
    const m = await p.listModels();
    expect(m[0].price).toBeNull();
    expect(m[1].price).toBeNull();
    expect(m[2].price).toEqual({ input: 0.3, output: 1, cacheRead: null, reasoning: null });
  });
});

describe('OpenRouter never follows a redirect with the key (final review agents-shared M9)', () => {
  it('asks fetch to fail on a redirect, for answers and for the model list', async () => {
    const seen: (string | undefined)[] = [];
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      seen.push(init?.redirect);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }], usage: {}, data: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn });
    await p.complete(req());
    await p.listModels();
    expect(seen).toEqual(['error', 'error']);
  });
});

describe("OpenRouter's step-down from the answer schema says why (whole-branch review agents I1, as Task 1.11's Anthropic adapter)", () => {
  /** Anthropic's refusal as OpenRouter passes it on: "Provider returned error", Anthropic's own words in metadata.raw. */
  const refusal = (message: string) => json({ error: { message: 'Provider returned error', code: 400, metadata: { raw: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message } }) } } }, 400);

  it("steps down on Anthropic's own words for the format (output_config.format, json_schema), and the call that answered says why, key-free", async () => {
    for (const words of [`output_config.format.schema: maxItems is not supported ${KEY}`, 'json_schema: property "x" is not supported', 'The schema is too complex for this model.']) {
      const { p, calls } = make([refusal(words), OK]);
      const r = await p.complete(req({ model: 'anthropic/claude-haiku-5.5' }));
      expect(r.format, words).toBe('json');
      expect(calls[1].body.response_format.type, words).toBe('json_object');
      expect(r.call?.formatRefused, words).toContain(words.replace(` ${KEY}`, '').slice(0, 30));
      expect(r.call?.formatRefused, words).not.toContain(KEY);
    }
  });

  it('says why after a response_format refusal too, keeps the first reason across a second step-down, and only on the call that stepped down', async () => {
    const bad = (m: string) => json({ error: { message: m } }, 400);
    const { p } = make([bad('response_format json_schema not supported'), bad('response_format json_object not supported'), OK, OK]);
    const first = await p.complete(req());
    expect(first.format).toBe('none');
    expect(first.call?.formatRefused).toContain('response_format json_schema not supported');
    const second = await p.complete(req());
    expect(second.call?.formatRefused).toBeUndefined();
  });

  it('says why on the error too, when the call without the schema then fails', async () => {
    const { p } = make([refusal('output_config.format: not supported'), json({ error: { message: 'Overloaded' } }, 503)]);
    const e = await p.complete(req()).then(() => null, (x) => x as { kind: string; call?: { formatRefused?: string } });
    expect(e?.kind).toBe('server');
    expect(e?.call?.formatRefused).toContain('output_config.format: not supported');
  });

  it('says why when the schema got no reply within the trial window', async () => {
    const seen: string[] = [];
    const fetchFn = ((_u: string, init?: RequestInit) => new Promise((res, rej) => {
      const format = (JSON.parse(String(init?.body)).response_format?.type as string | undefined) ?? 'none';
      seen.push(format);
      if (format !== 'json_schema') { res(OK.clone()); return; }
      init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })) as unknown as typeof fetch;
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn, formatTrialMs: 20 });
    const r = await p.complete(req());
    expect(r.format).toBe('json');
    expect(r.call?.formatRefused).toBe('No reply with the schema within 20 ms.');
  });

  it('never steps down on a credits message, and a plain refusal says nothing of the format', async () => {
    const { p, calls } = make([json({ error: { message: 'json_schema: Your credit balance is too low' } }, 400)]);
    expect((await p.complete(req()).catch((e) => e)).kind).toBe('bad_request');
    expect(calls).toHaveLength(1);
    expect((await make([OK]).p.complete(req())).call?.formatRefused).toBeUndefined();
  });
});

// R-C1 (research audit): the run's sampling settings go on to OpenRouter; one refused is dropped and noted, as OpenAI's.
describe('OpenRouterProvider sampling settings (R-C1)', () => {
  it('sends temperature, top_p and seed as given, and none of them when none is asked for', async () => {
    const { p, calls } = make([OK]);
    await p.complete(req());
    await p.complete(req({ sampling: { temperature: 0.4, topP: 0.9, seed: 5 } }));
    expect(calls[0].body).not.toHaveProperty('temperature');
    expect(calls[1].body).toMatchObject({ temperature: 0.4, top_p: 0.9, seed: 5 });
  });

  it('drops a setting the host refuses, asks again without it, and notes it from then on', async () => {
    const refused = json({ error: { message: 'Provider returned error', metadata: { raw: 'top_p is not supported for this model' } } }, 400);
    const { p, calls } = make([refused, OK]);
    const r = await p.complete(req({ sampling: { topP: 0.9, seed: 5 } }));
    expect(calls).toHaveLength(2);
    expect(calls[1].body).not.toHaveProperty('top_p');
    expect(calls[1].body.seed).toBe(5);
    expect(r.format).toBe('schema');                 // never mistaken for a refusal of the answer format
    expect(r.call?.notes).toEqual([{ setting: 'top_p', asked: 0.9, applied: false, reason: expect.stringContaining('top_p is not supported'), refused: true }]);
  });
});

// R-I2 (research audit): "thinking off" on OpenRouter means what it means on the model's own API.
describe('OpenRouterProvider thinking off (R-I2)', () => {
  it('asks a model that can\'t switch thinking off for its lowest effort, as its own API is asked, and others to switch it off', async () => {
    const { p, calls } = make([OK]);
    await p.complete(req({ model: 'anthropic/claude-opus-5.5' }));
    await p.complete(req({ model: 'openai/o3' }));
    await p.complete(req({ model: 'anthropic/claude-sonnet-5.5' }));
    await p.complete(req({ model: 'meta-llama/llama-3.3-70b-instruct' }));
    expect(calls.map((c) => c.body.reasoning)).toEqual([{ effort: 'low' }, { effort: 'low' }, { enabled: false }, { enabled: false }]);
  });
});

// R-I1 (research audit): with the answer format's trial off, the schema gets the full timeout, so a model steps down only
// when it refuses the schema, never because a reply was slow.
describe('OpenRouterProvider without the format trial (R-I1)', () => {
  it('waits for a slow schema reply instead of stepping down', async () => {
    const seen: string[] = [];
    const fetchFn = ((_u: string, init?: RequestInit) => new Promise((res, rej) => {
      seen.push((JSON.parse(String(init?.body)).response_format?.type as string | undefined) ?? 'none');
      const timer = setTimeout(() => res(OK.clone()), 60);
      init?.signal?.addEventListener('abort', () => { clearTimeout(timer); rej(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    })) as unknown as typeof fetch;
    const p = new OpenRouterProvider({ apiKey: KEY, fetchFn, formatTrialMs: 20 });
    expect((await p.complete(req({ formatTrial: false }))).format).toBe('schema');
    expect(seen).toEqual(['json_schema']);
  });
});

describe('OpenRouterProvider GPT-6 thinking off (review I2)', () => {
  it('asks openai/gpt-6.x for its lowest effort, never to switch thinking off', async () => {
    const { p, calls } = make([OK]);
    await p.complete(req({ model: 'openai/gpt-6.2-astra' }));
    expect(calls[0].body.reasoning).toEqual({ effort: 'low' });
  });
});
