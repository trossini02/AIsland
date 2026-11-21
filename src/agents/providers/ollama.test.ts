import { describe, expect, it } from 'vitest';
import { OllamaProvider } from './ollama';
import type { CompletionRequest } from './types';

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const OK = () => json({ message: { content: '{"thought":"x","actions":[]}' }, prompt_eval_count: 900, eval_count: 50 });

const req = (over: Partial<CompletionRequest> = {}): CompletionRequest => ({
  model: 'qwen3:8b', system: 'SYS', messages: [{ role: 'user', content: 'hi' }],
  schema: { type: 'object' }, thinking: 'off', maxOutputTokens: 600, timeoutMs: 5000, ...over,
});

function mock(handler: (url: string, body: any, n: number) => Promise<Response> | Response) {
  const calls: { url: string; body: any }[] = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url: String(url), body });
    return handler(String(url), body, calls.length);
  }) as unknown as typeof fetch;
  return { calls, p: new OllamaProvider({ fetchFn }) };
}

describe('OllamaProvider', () => {
  it('sends the request shape and maps usage', async () => {
    const { p, calls } = mock(() => OK());
    const r = await p.complete(req());
    expect(calls[0].url).toBe('http://127.0.0.1:11434/api/chat');
    const b = calls[0].body;
    expect(b.format).toEqual({ type: 'object' });
    expect(b.think).toBe(false);
    expect(b.stream).toBe(false);
    expect(b.keep_alive).toBe('30m');
    expect(b.options).toEqual({ num_ctx: 32768, num_predict: 600 });
    expect(b.messages[0]).toEqual({ role: 'system', content: 'SYS' });
    expect(r.usage).toEqual({ inputTokens: 900, cachedInputTokens: 0, outputTokens: 50, reasoningTokens: 0 });
    expect(r.costUsd).toBe(0);
    expect(r.format).toBe('schema');
  });

  it('gives every request, for every model, the same 32k context window, so Ollama never reloads a model for it (Ruling FU)', async () => {
    const { p, calls } = mock(() => OK());
    await p.complete(req());
    await p.complete(req({ model: 'gemma3:12b', maxOutputTokens: 100, thinking: 'low' }));
    await p.complete(req());
    expect(calls.map((c) => c.body.options.num_ctx)).toEqual([32768, 32768, 32768]);
  });

  it('maps thinking levels', async () => {
    const { p, calls } = mock(() => OK());
    await p.complete(req({ thinking: 'low' }));
    await p.complete(req({ thinking: 'medium' }));
    expect(calls[0].body.think).toBe('low');
    expect(calls[1].body.think).toBe('medium');
  });

  it('serialises concurrent calls', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const { p, calls } = mock(async (_u, _b, n) => { if (n === 1) await gate; return OK(); });
    const a = p.complete(req());
    const b = p.complete(req());
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toHaveLength(1);
    release();
    await Promise.all([a, b]);
    expect(calls).toHaveLength(2);
  });

  it('keeps going after a failed call', async () => {
    const { p } = mock((_u, _b, n) => (n === 1 ? json({ error: 'x' }, 500) : OK()));
    await expect(p.complete(req())).rejects.toMatchObject({ kind: 'server' });
    await expect(p.complete(req())).resolves.toBeTruthy();
  });

  it('maps ECONNREFUSED to unavailable', async () => {
    const { p } = mock(() => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); });
    const err = await p.complete(req()).catch((e) => e);
    expect(err.kind).toBe('unavailable');
    expect(err.message).toMatch(/Ollama isn't running/);
    expect(err.retryable).toBe(true);
  });

  it('maps 404 to bad_request naming the model', async () => {
    const { p } = mock(() => json({ error: 'model not found' }, 404));
    const err = await p.complete(req()).catch((e) => e);
    expect(err.kind).toBe('bad_request');
    expect(err.message).toBe("Model qwen3:8b isn't installed in Ollama.");
  });

  it('retries a think-related 400 without think, and caches it per model', async () => {
    const { p, calls } = mock((_u, b) => (b.think !== undefined ? json({ error: '"qwen3:8b" does not support thinking' }, 400) : OK()));
    await p.complete(req());
    expect(calls).toHaveLength(2);
    expect('think' in calls[1].body).toBe(false);
    await p.complete(req());
    expect(calls).toHaveLength(3);
    expect('think' in calls[2].body).toBe(false);
  });

  it('listModels reads /api/tags with zero prices', async () => {
    const { p, calls } = mock(() => json({ models: [{ name: 'qwen3:8b' }] }));
    const m = await p.listModels();
    expect(calls[0].url).toBe('http://127.0.0.1:11434/api/tags');
    expect(m).toEqual([{ id: 'qwen3:8b', name: 'qwen3:8b', price: { input: 0, output: 0, cacheRead: 0, reasoning: 0 }, contextLength: null }]);
  });

  it('times out when the request hangs (real abort path)', async () => {
    const fetchFn = ((_u: string, init?: RequestInit) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })) as unknown as typeof fetch;
    const p = new OllamaProvider({ fetchFn });
    const err = await p.complete(req({ timeoutMs: 20 })).catch((e) => e);
    expect(err.kind).toBe('timeout');
  });

  it('rejects when the caller aborts mid-flight', async () => {
    const fetchFn = ((_u: string, init?: RequestInit) => new Promise((_res, rej) => {
      init?.signal?.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })) as unknown as typeof fetch;
    const p = new OllamaProvider({ fetchFn });
    const ctl = new AbortController();
    const pending = p.complete(req({ signal: ctl.signal, timeoutMs: 5000 })).catch((e) => e);
    setTimeout(() => ctl.abort(), 10);
    expect((await pending).kind).toBe('timeout');
  });
});

// R-C1 (research audit): Ollama takes all three in its options, over the model's Modelfile.
describe('OllamaProvider sampling settings (R-C1)', () => {
  it('sends temperature, top_p and seed in options, and the options as before when none is asked for', async () => {
    const { p, calls } = mock(() => OK());
    await p.complete(req());
    const r = await p.complete(req({ sampling: { temperature: 0.4, topP: 0.9, seed: 5 } }));
    expect(calls[0].body.options).toEqual({ num_ctx: 32768, num_predict: 600 });
    expect(calls[1].body.options).toEqual({ num_ctx: 32768, num_predict: 600, temperature: 0.4, top_p: 0.9, seed: 5 });
    expect(r.call?.sampling).toMatchObject({ temperature: 0.4, topP: 0.9, seed: 5, maxTokens: 600 });
  });

  it('a model that refuses think: false runs at its own default, and every call of it says so (R-I2)', async () => {
    const { p } = mock((_u, body) => (body.think === false ? json({ error: 'model does not support thinking' }, 400) : OK()));
    const r = await p.complete(req());
    // With thinking off, such a model takes no think setting at all (review M5); the run logs it as refused (review I3).
    expect(r.call?.notes).toEqual([{ setting: 'thinking', asked: 'off', applied: false, reason: expect.stringContaining('takes no think setting'), refused: true }]);
    expect((await p.complete(req())).call?.notes).toHaveLength(1);
  });
});
