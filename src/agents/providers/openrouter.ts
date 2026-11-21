import type { ModelInfo, PricePerM, Usage } from '../../shared/agentTypes';
import type { ProviderId } from '../../shared/config';
import { cannotSwitchThinkingOff } from '../../shared/thinking';
import { anthropicSchema } from './anthropicSchema';
import { FORMAT_TRIAL_MS, ProviderError, SCHEMA_TOO_COMPLEX, SamplingRefusals, billed, isAbort, parsedOrText, safeSnippet, samplingOf, scrubbed, textOrNull, timeoutSignal, withCall, recorded } from './types';
import type { AnswerFormat, CompletionRequest, CompletionResult, FetchFn, Provider, ProviderCall } from './types';

const DEFAULT_BASE = 'https://openrouter.ai/api/v1';
type FormatLevel = 0 | 1 | 2; // 0 json_schema, 1 json_object, 2 none
const FORMAT_OF: Record<FormatLevel, AnswerFormat> = { 0: 'schema', 1: 'json', 2: 'none' };

/**
 * The 400s that refuse the answer format (whole-branch review agents I1): OpenRouter's own words, and Anthropic's as
 * OpenRouter passes them on (the words Task 1.11's Anthropic adapter steps down on), never a credits message.
 */
const FORMAT_REFUSED = /response_format|output_config\.format|output_format|json_schema|too complex/i;
const formatRefusal = (text: string): boolean => (FORMAT_REFUSED.test(text) || SCHEMA_TOO_COMPLEX.test(text)) && !/credit/i.test(text);

/**
 * A refusal's words, readable: OpenRouter's message, then the upstream provider's own (its `metadata.raw`, Anthropic's
 * error message when it is one), so the reason isn't cut off behind the wrapper's JSON. The raw text when it isn't JSON.
 */
function refusalWords(text: string): string {
  try {
    const e = (JSON.parse(text) as { error?: { message?: unknown; metadata?: { raw?: unknown } } }).error;
    const raw = e?.metadata?.raw;
    let upstream = typeof raw === 'string' ? raw : '';
    try { upstream = String((JSON.parse(upstream) as { error?: { message?: unknown } }).error?.message ?? upstream); } catch { /* raw text */ }
    return [typeof e?.message === 'string' ? e.message : '', upstream].filter(Boolean).join(': ') || text;
  } catch {
    return text;
  }
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const perM = (v: unknown): number | null => {
  if (typeof v === 'string' ? v.trim() === '' : typeof v !== 'number') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e12) / 1e6 : null;
};

export class OpenRouterProvider implements Provider {
  readonly id: ProviderId = 'openrouter';
  private readonly apiKey: string;
  private readonly fetchFn: FetchFn;
  private readonly baseUrl: string;
  private readonly levels = new Map<string, FormatLevel>();
  /** `level model` pairs that have answered once: they get the full timeout from then on. */
  private readonly answered = new Set<string>();
  private readonly formatTrialMs: number;
  /** Sampling settings each model refused (R-C1): sent no more to it, and noted on each of its calls. */
  private readonly refusals = new SamplingRefusals();

  constructor(opts: { apiKey: string; fetchFn?: FetchFn; baseUrl?: string; formatTrialMs?: number }) {
    this.apiKey = opts.apiKey;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, '');
    this.formatTrialMs = opts.formatTrialMs ?? FORMAT_TRIAL_MS;
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://github.com/trossini02/AIsland',
      'X-Title': 'AIsland',
    };
  }

  private body(req: CompletionRequest, level: FormatLevel): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: [
        { role: 'system', content: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }] },
        ...req.messages.map((m, i) => ({
          role: m.role,
          // The last message before the new observation ends the cached history prefix.
          content: i === req.messages.length - 2
            ? [{ type: 'text', text: m.content, cache_control: { type: 'ephemeral' } }]
            : m.content,
        })),
      ],
      max_tokens: req.maxOutputTokens,
      // Off is "switch it off", but a model that can't is asked for its lowest effort, as its own API is (R-I2).
      reasoning: req.thinking !== 'off' ? { effort: req.thinking } : cannotSwitchThinkingOff('openrouter', req.model) ? { effort: 'low' } : { enabled: false },
      usage: { include: true },
      ...this.refusals.wire(req.model, req.sampling),
    };
    if (level === 0) {
      // Anthropic's models get the schema in the form Anthropic accepts (Task 1.11): the same answer, transport only.
      const schema = req.model.startsWith('anthropic/') ? anthropicSchema(req.schema) : req.schema;
      body.response_format = { type: 'json_schema', json_schema: { name: 'decision', strict: false, schema } };
    } else if (level === 1) body.response_format = { type: 'json_object' };
    return body;
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const started = Date.now();
    let level = this.levels.get(req.model) ?? 0;
    let schemaHung = false;
    /** Why this call went on without the schema, once it has (as anthropic.ts, Task 1.11): kept on its record, reply or error. */
    let formatRefused: string | undefined;
    let requests = 0;
    for (;;) {
      const key = `${level} ${req.model}`;
      // Only the schema format gets a trial, and only with thinking off, as on the model's own API: with thinking on, or for
      // a model that can't switch it off (R-I2), a long first reply is normal.
      const trial = req.formatTrial !== false && level === 0 && req.thinking === 'off' && !cannotSwitchThinkingOff('openrouter', req.model) && !this.answered.has(key) && req.timeoutMs > this.formatTrialMs;
      const callStarted = Date.now();
      const body = this.body(req, level);
      const wire = this.refusals.wire(req.model, req.sampling);
      const notes = (): ProviderCall['notes'] => this.refusals.notes(req.model, req.sampling);
      requests++;
      let sent: { res: Response; text: string };
      try {
        sent = await this.send('/chat/completions', 'POST', JSON.stringify(body), trial ? { timeoutMs: this.formatTrialMs, signal: req.signal } : req);
      } catch (e) {
        // Our trial window ran out (not the caller's own deadline): ask once more in plain JSON mode.
        if (trial && e instanceof ProviderError && e.kind === 'timeout' && !req.signal?.aborted) {
          level = 1;
          schemaHung = true;
          formatRefused ??= `No reply with the schema within ${this.formatTrialMs} ms.`;
          continue;
        }
        if (e instanceof ProviderError) withCall(e, recorded(() => this.callOf(body, null, requests, formatRefused, notes())));
        throw e;
      }
      const { res, text } = sent;
      // A sampling setting the host refused (R-C1): asked again without it, and said so from now on.
      if (res.status === 400 && this.refusals.learn(req.model, safeSnippet(refusalWords(text), this.apiKey), wire)) continue;
      if (res.status === 400 && level < 2 && formatRefusal(text)) {
        level = this.stepDown(req.model, level);
        formatRefused ??= safeSnippet(refusalWords(text), this.apiKey);   // the first reason: why the schema went
        continue;
      }
      const call = recorded(() => this.callOf(body, parsedOrText(text), requests, formatRefused, notes()));
      if (!res.ok) throw withCall(this.httpError(res, text), call);
      let parsed: Omit<CompletionResult, 'format'>;
      try {
        parsed = this.parse(text, Date.now() - started);
      } catch (e) {
        if (e instanceof ProviderError) withCall(e, call);
        throw e;
      }
      const out: CompletionResult = { ...parsed, format: FORMAT_OF[level], call };
      this.answered.add(key);
      // After a hung schema the step-down holds only if this reply came quickly; a slow one means a slow model.
      if (schemaHung && Date.now() - callStarted <= this.formatTrialMs) this.levels.set(req.model, level);
      return out;
    }
  }

  private stepDown(model: string, level: FormatLevel): FormatLevel {
    const next = (level + 1) as FormatLevel;
    this.levels.set(model, next);
    return next;
  }

  async listModels(): Promise<ModelInfo[]> {
    const { res, text } = await this.send('/models', 'GET', undefined, { timeoutMs: 30000 });
    if (!res.ok) throw this.httpError(res, text);
    let data: unknown;
    try { data = (JSON.parse(text) as { data?: unknown }).data; } catch { data = null; }
    if (!Array.isArray(data)) throw new ProviderError('server', 'OpenRouter sent an unreadable model list.');
    return data.flatMap((m: any): ModelInfo[] => {
      if (typeof m?.id !== 'string') return [];
      const p = m.pricing ?? {};
      const input = perM(p.prompt);
      const output = perM(p.completion);
      const price: PricePerM | null = input === null || output === null
        ? null
        : { input, output, cacheRead: perM(p.input_cache_read), reasoning: perM(p.internal_reasoning) };
      return [{ id: m.id, name: typeof m.name === 'string' ? m.name : m.id, price, contextLength: typeof m.context_length === 'number' ? m.context_length : null }];
    });
  }

  private async send(path: string, method: string, body: string | undefined, req: { timeoutMs: number; signal?: AbortSignal }): Promise<{ res: Response; text: string }> {
    const { signal, done } = timeoutSignal(req.timeoutMs, req.signal);
    try {
      // Never follow a redirect: the key would travel with it (final review M9), as the Anthropic and OpenAI adapters do.
      const res = await this.fetchFn(this.baseUrl + path, { method, headers: this.headers(), body, signal, redirect: 'error' });
      return { res, text: await res.text() };
    } catch (e) {
      if (e instanceof ProviderError) throw e;
      if (isAbort(e) || signal.aborted) throw new ProviderError('timeout', 'OpenRouter took too long to answer.');
      throw new ProviderError('network', 'Could not reach OpenRouter.');
    } finally {
      done();
    }
  }

  private httpError(res: Response, text: string): ProviderError {
    const s = res.status;
    if (s === 401 || s === 403) return new ProviderError('auth', 'OpenRouter rejected the API key.');
    if (s === 402) return new ProviderError('credits', 'OpenRouter credits have run out.');
    if (s === 429) {
      const secs = Number(res.headers.get('retry-after'));
      return new ProviderError('rate_limit', 'OpenRouter is rate limiting requests.', Number.isFinite(secs) && secs > 0 ? secs * 1000 : undefined);
    }
    const detail = safeSnippet(text, this.apiKey);
    if (s === 408 || s === 409 || s >= 500) return new ProviderError('server', `OpenRouter had a server problem (${s}). ${detail}`.trim());
    return new ProviderError('bad_request', `OpenRouter refused the request (${s}). ${detail}`.trim());
  }

  /** The record of a call (Line A1): the body sent, and the reply with the key taken out of anything it echoed. */
  private callOf(body: Record<string, unknown>, response: unknown, httpRequests: number, formatRefused?: string, notes: ProviderCall['notes'] = []): ProviderCall {
    const j = scrubbed(response, this.apiKey) as any;
    const choice = j?.choices?.[0];
    const details = Array.isArray(choice?.message?.reasoning_details)
      ? choice.message.reasoning_details.map((d: any) => textOrNull(d?.text) ?? textOrNull(d?.summary)).filter((t: string | null) => t !== null).join('\n')
      : '';
    return {
      request: body, response: j ?? null, httpRequests,
      servedModel: textOrNull(j?.model), upstreamProvider: textOrNull(j?.provider), responseId: textOrNull(j?.id),
      finishReason: textOrNull(choice?.finish_reason), reasoning: textOrNull(choice?.message?.reasoning) ?? (details || null),
      refusal: textOrNull(choice?.message?.refusal) || null, sampling: samplingOf(body),
      ...(formatRefused !== undefined ? { formatRefused } : {}), ...(notes.length ? { notes } : {}),
    };
  }

  private parse(text: string, latencyMs: number): Omit<CompletionResult, 'format'> {
    let j: any;
    try { j = JSON.parse(text); } catch { throw new ProviderError('server', 'OpenRouter sent an unreadable reply.'); }
    // What the reply cost comes first: a reply cut short is billed too (review I2).
    const u = j?.usage ?? {};
    const usage: Usage = {
      inputTokens: num(u.prompt_tokens),
      cachedInputTokens: num(u.prompt_tokens_details?.cached_tokens),
      outputTokens: num(u.completion_tokens),
      reasoningTokens: num(u.completion_tokens_details?.reasoning_tokens),
    };
    const costUsd = typeof u.cost === 'number' ? u.cost : null;
    const content = j?.choices?.[0]?.message?.content;
    if ((typeof content !== 'string' || content === '') && j?.choices?.[0]?.finish_reason === 'length') {
      throw billed(new ProviderError('bad_request', 'The model used up its output allowance while thinking, so it gave no answer.'), usage, costUsd);
    }
    return { text: typeof content === 'string' ? content : '', usage, costUsd, latencyMs };
  }
}
