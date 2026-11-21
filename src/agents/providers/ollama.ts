import type { ModelInfo } from '../../shared/agentTypes';
import type { ProviderId } from '../../shared/config';
import { ProviderError, isAbort, parsedOrText, safeSnippet, samplingOf, textOrNull, timeoutSignal, withCall, recorded } from './types';
import type { CompletionRequest, CompletionResult, FetchFn, Provider, ProviderCall } from './types';

/**
 * The context window every Ollama request asks for, for every model (Ruling FU): set once per provider, never per request,
 * since a request with another num_ctx makes Ollama load the model again. The largest Stage 6 prompt already filled 16,384.
 */
export const OLLAMA_NUM_CTX = 32768;

/** What a call of a model that refused Ollama's think setting says (R-I2): it ran as it does by default. */
export const THINK_REFUSED = "The model refused Ollama's think setting, so it ran at its own default.";
/**
 * The same with thinking off (review M5): such a model takes no think setting at all, and most of them don't think, so
 * "off" was likely what it did anyway; its reply's thinking text (calls.csv reasoning, or a <think> block in calls.csv
 * text) says if it did.
 */
export const THINK_NONE = 'The model takes no think setting, so it ran as it always does (most such models do not think; calls.csv reasoning, or a <think> block in its text, shows any thinking).';

/** The record of a call (Line A1): the body sent, and the reply as it came. Ollama runs here, with no key. */
function callOf(body: Record<string, unknown>, response: unknown, httpRequests: number, notes: ProviderCall['notes'] = []): ProviderCall {
  const j = response as any;
  return {
    request: body, response: j ?? null, httpRequests,
    servedModel: textOrNull(j?.model), upstreamProvider: null, responseId: null, finishReason: textOrNull(j?.done_reason),
    reasoning: textOrNull(j?.message?.thinking), refusal: null, sampling: samplingOf(body), ...(notes.length ? { notes } : {}),
  };
}

/** The sampling settings as Ollama's options name them (R-C1). */
function wireOf(send: CompletionRequest['sampling']): Record<string, number> {
  const out: Record<string, number> = {};
  if (send?.temperature !== undefined) out.temperature = send.temperature;
  if (send?.topP !== undefined) out.top_p = send.topP;
  if (send?.seed !== undefined) out.seed = send.seed;
  return out;
}

export class OllamaProvider implements Provider {
  readonly id: ProviderId = 'ollama';
  private readonly baseUrl: string;
  private readonly fetchFn: FetchFn;
  private readonly numCtx: number;
  private readonly noThink = new Set<string>();
  private tail: Promise<unknown> = Promise.resolve();

  constructor(opts: { baseUrl?: string; fetchFn?: FetchFn; numCtx?: number } = {}) {
    this.baseUrl = (opts.baseUrl ?? 'http://127.0.0.1:11434').replace(/\/+$/, '');
    this.fetchFn = opts.fetchFn ?? fetch;
    this.numCtx = opts.numCtx ?? OLLAMA_NUM_CTX;
  }

  /** One GPU: calls run one at a time, in order. A failed call never blocks the next. */
  complete(req: CompletionRequest): Promise<CompletionResult> {
    const run = this.tail.then(() => this.run(req));
    this.tail = run.catch(() => undefined);
    return run;
  }

  async listModels(): Promise<ModelInfo[]> {
    const { res, text } = await this.send('/api/tags', 'GET', undefined, 30000);
    if (!res.ok) throw new ProviderError('server', `Ollama could not list models (${res.status}).`);
    let models: unknown;
    try { models = (JSON.parse(text) as { models?: unknown }).models; } catch { models = null; }
    if (!Array.isArray(models)) return [];
    return models.flatMap((m: any): ModelInfo[] => (typeof m?.name === 'string'
      ? [{ id: m.name, name: m.name, price: { input: 0, output: 0, cacheRead: 0, reasoning: 0 }, contextLength: null }]
      : []));
  }

  private async run(req: CompletionRequest): Promise<CompletionResult> {
    const started = Date.now();
    let withThink = !this.noThink.has(req.model);
    let requests = 0;
    for (;;) {
      const body: Record<string, unknown> = {
        model: req.model,
        messages: [{ role: 'system', content: req.system }, ...req.messages.map((m) => ({ role: m.role, content: m.content }))],
        format: req.schema,
        stream: false,
        // The sampling settings asked for (R-C1), which hold over the model's Modelfile; none: the Modelfile's own.
        options: { num_ctx: this.numCtx, num_predict: req.maxOutputTokens, ...wireOf(req.sampling) },
        keep_alive: '30m',
      };
      if (withThink) body.think = req.thinking === 'off' ? false : req.thinking;
      const notes: ProviderCall['notes'] = withThink ? [] : [{ setting: 'thinking', asked: req.thinking, applied: false, reason: req.thinking === 'off' ? THINK_NONE : THINK_REFUSED, refused: true }];
      requests++;
      let sent: { res: Response; text: string };
      try {
        sent = await this.send('/api/chat', 'POST', JSON.stringify(body), req.timeoutMs, req.signal);
      } catch (e) {
        if (e instanceof ProviderError) withCall(e, recorded(() => callOf(body, null, requests, notes)));
        throw e;
      }
      const { res, text } = sent;
      if (res.status === 400 && withThink && /think/i.test(text)) {
        withThink = false;
        this.noThink.add(req.model);
        continue;
      }
      const call = recorded(() => callOf(body, parsedOrText(text), requests, notes));
      if (res.status === 404) throw withCall(new ProviderError('bad_request', `Model ${req.model} isn't installed in Ollama.`), call);
      if (!res.ok) {
        const detail = safeSnippet(text);
        throw withCall(res.status >= 500
          ? new ProviderError('server', `Ollama had a problem (${res.status}). ${detail}`.trim())
          : new ProviderError('bad_request', `Ollama refused the request (${res.status}). ${detail}`.trim()), call);
      }
      let j: any;
      try { j = JSON.parse(text); } catch { throw withCall(new ProviderError('server', 'Ollama sent an unreadable reply.'), call); }
      const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
      return {
        text: typeof j?.message?.content === 'string' ? j.message.content : '',
        usage: { inputTokens: n(j?.prompt_eval_count), cachedInputTokens: 0, outputTokens: n(j?.eval_count), reasoningTokens: 0 },
        costUsd: 0,
        latencyMs: Date.now() - started,
        format: 'schema',
        call,
      };
    }
  }

  private async send(path: string, method: string, body: string | undefined, timeoutMs: number, outer?: AbortSignal): Promise<{ res: Response; text: string }> {
    const { signal, done } = timeoutSignal(timeoutMs, outer);
    try {
      const res = await this.fetchFn(this.baseUrl + path, { method, headers: { 'Content-Type': 'application/json' }, body, signal });
      return { res, text: await res.text() };
    } catch (e) {
      if (isAbort(e) || signal.aborted) throw new ProviderError('timeout', 'Ollama took too long to answer.');
      throw new ProviderError('unavailable', `Ollama isn't running at ${this.baseUrl}.`);
    } finally {
      done();
    }
  }
}
