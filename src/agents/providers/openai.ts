import OpenAI from 'openai';
import type { ModelInfo, PricePerM, Usage } from '../../shared/agentTypes';
import type { ProviderId } from '../../shared/config';
import { openaiReasoningEffort } from '../../shared/openaiModels';
import { costOfUsage } from '../pricing';
import { ProviderError, SamplingRefusals, billed, isAbort, safeSnippet, samplingOf, scrubbed, textOrNull, timeoutSignal, withCall, recorded } from './types';
import type { CompletionRequest, CompletionResult, Provider, ProviderCall } from './types';

/** The part of the OpenAI SDK this provider uses, so tests can inject a stub. */
export interface OpenAILike {
  chat: { completions: { create(params: any, options?: { signal?: AbortSignal }): Promise<any> } };
  models: { list(): AsyncIterable<any> | PromiseLike<AsyncIterable<any>> };
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export const OPENAI_HOST = 'https://api.openai.com';
export const OPENAI_BASE_URL = `${OPENAI_HOST}/v1`;

/** Refuses any request that is not for OpenAI's own host, and never follows a redirect (the key would travel with it). */
export const pinnedFetch: typeof fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!url.startsWith(`${OPENAI_HOST}/`)) return Promise.reject(new Error('Blocked: not an OpenAI address.'));
  return fetch(input, { ...init, redirect: 'error' });
};

/**
 * The real client. The key and the host are explicit, so OPENAI_BASE_URL, OPENAI_API_KEY, OPENAI_ORG_ID and
 * OPENAI_PROJECT_ID in the environment cannot redirect or replace them. The organization and project are set to null.
 */
export function createOpenAIClient(apiKey: string): OpenAILike {
  return new OpenAI({
    apiKey, baseURL: OPENAI_BASE_URL, organization: null, project: null, webhookSecret: null, maxRetries: 0, fetch: pinnedFetch,
  }) as unknown as OpenAILike;
}

const baseId = (model: string): string => model.replace(/-\d{4}-\d{2}-\d{2}$/, '');

/** The table entry for a model: the exact id, else the id without its date suffix. */
export function priceOf(table: Record<string, PricePerM>, model: string): PricePerM | null {
  if (Object.hasOwn(table, model)) return table[model];
  const b = baseId(model);
  return Object.hasOwn(table, b) ? table[b] : null;
}

export class OpenAIProvider implements Provider {
  readonly id: ProviderId = 'openai';
  private readonly apiKey: string;
  private readonly client: OpenAILike;
  private readonly prices: () => Record<string, PricePerM>;
  /** Models that refused the json_schema format; they get the prompt-only instruction instead. */
  private readonly noFormat = new Set<string>();
  /** Sampling settings each model refused (R-C1): sent no more to it, and noted on each of its calls. */
  private readonly refusals = new SamplingRefusals();

  constructor(opts: { apiKey: string; client?: OpenAILike; prices: () => Record<string, PricePerM> }) {
    this.apiKey = opts.apiKey;
    // Our own retry policy lives above the provider, so the SDK does not retry on its own.
    this.client = opts.client ?? createOpenAIClient(opts.apiKey);
    this.prices = opts.prices;
  }

  private body(req: CompletionRequest, withFormat: boolean): Record<string, unknown> {
    const body: Record<string, unknown> = {
      model: req.model,
      messages: [{ role: 'system', content: req.system }, ...req.messages.map((m) => ({ role: m.role, content: m.content }))],
      // The allowance the mind gives (R-I2): a model that can't switch thinking off already has its lowest level's.
      max_completion_tokens: req.maxOutputTokens,
      ...this.refusals.wire(req.model, req.sampling),
    };
    const effort = openaiReasoningEffort(req.model, req.thinking);
    if (effort) body.reasoning_effort = effort;
    if (withFormat) body.response_format = { type: 'json_schema', json_schema: { name: 'decision', strict: false, schema: req.schema } };
    return body;
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const started = Date.now();
    let withFormat = !this.noFormat.has(req.model);
    let requests = 0;
    for (;;) {
      const { signal, done } = timeoutSignal(req.timeoutMs, req.signal);
      const body = this.body(req, withFormat);
      const sent = this.refusals.wire(req.model, req.sampling);
      requests++;
      const notes = (): ProviderCall['notes'] => this.refusals.notes(req.model, req.sampling);
      let call = recorded(() => this.callOf(body, null, requests, notes()));
      try {
        const res = await this.client.chat.completions.create(body, { signal });
        call = recorded(() => this.callOf(body, res, requests, notes()));
        return { ...this.parse(res, req.model, Date.now() - started), format: withFormat ? 'schema' : 'none', call };
      } catch (e) {
        if (e instanceof ProviderError) throw withCall(e, call);
        if (withFormat && this.schemaRefused(e)) {
          withFormat = false;
          this.noFormat.add(req.model);
          continue;
        }
        // A sampling setting the model refused (R-C1): asked again without it, and said so from now on.
        if ((e as { status?: number })?.status === 400 && this.refusals.learn(req.model, safeSnippet(this.errorWords(e), this.apiKey), sent)) continue;
        throw withCall(this.mapError(e, signal.aborted), recorded(() => this.callOf(body, (e as { error?: unknown })?.error ?? null, requests, notes())));
      } finally {
        done();
      }
    }
  }

  /** The record of a call (Line A1): the body sent, and the reply (or an error's body) with the key taken out. */
  private callOf(body: Record<string, unknown>, response: unknown, httpRequests: number, notes: ProviderCall['notes'] = []): ProviderCall {
    const res = scrubbed(response, this.apiKey) as any;
    const choice = res?.choices?.[0];
    return {
      request: body, response: res ?? null, httpRequests,
      servedModel: textOrNull(res?.model), upstreamProvider: null, responseId: textOrNull(res?.id), finishReason: textOrNull(choice?.finish_reason),
      reasoning: textOrNull(choice?.message?.reasoning_content) ?? textOrNull(choice?.message?.reasoning), refusal: textOrNull(choice?.message?.refusal) || null,
      sampling: samplingOf(body), ...(notes.length ? { notes } : {}),
    };
  }

  /** An SDK error's own words: the API's message when it sent one, else the error's. */
  private errorWords(e: unknown): string {
    const x = e as { message?: unknown; error?: { message?: unknown } } | null;
    return String(x?.error?.message ?? x?.message ?? '');
  }

  async listModels(): Promise<ModelInfo[]> {
    const out: ModelInfo[] = [];
    const table = this.prices();
    try {
      for await (const m of await this.client.models.list()) {
        if (typeof m?.id !== 'string' || !/^(gpt-|o\d|chatgpt-)/.test(m.id)) continue;
        out.push({ id: m.id, name: m.id, price: priceOf(table, m.id), contextLength: null });
      }
    } catch (e) {
      throw this.mapError(e, false);
    }
    return out;
  }

  private schemaRefused(e: unknown): boolean {
    const x = e as { status?: number; message?: string };
    return x?.status === 400 && /response_format|json_schema/i.test(String(x.message ?? ''));
  }

  private mapError(e: unknown, aborted: boolean): ProviderError {
    const x = e as { status?: number; message?: string; name?: string; code?: string | null; headers?: unknown; error?: any };
    const status = typeof x?.status === 'number' ? x.status : undefined;
    const code: string = String(x?.code ?? x?.error?.code ?? x?.error?.error?.code ?? '');
    const text = String(x?.error?.message ?? x?.message ?? '');
    if (status === undefined) {
      if (aborted || isAbort(e) || /Timeout|Abort/i.test(`${x?.name} ${(e as object)?.constructor?.name}`)) return new ProviderError('timeout', 'OpenAI took too long to answer.');
      return new ProviderError('network', 'Could not reach OpenAI.');
    }
    if (status === 401 || status === 403) return new ProviderError('auth', 'OpenAI rejected the API key.');
    if (status === 429) {
      if (code === 'insufficient_quota') return new ProviderError('credits', 'Your OpenAI quota has run out.');
      const h = x.headers as { get?: (k: string) => string | null } | Record<string, string> | undefined;
      const raw = typeof (h as any)?.get === 'function' ? (h as any).get('retry-after') : (h as any)?.['retry-after'];
      const secs = Number(raw);
      return new ProviderError('rate_limit', 'OpenAI is rate limiting requests.', Number.isFinite(secs) && secs > 0 ? secs * 1000 : undefined);
    }
    if (status === 408 || status === 409 || status >= 500) return new ProviderError('server', `OpenAI had a server problem (${status}).`);
    return new ProviderError('bad_request', `OpenAI refused the request (${status}). ${safeSnippet(text, this.apiKey)}`.trim());
  }

  private parse(res: any, model: string, latencyMs: number): Omit<CompletionResult, 'format'> {
    // What the reply cost comes first: a refusal or a reply cut short is billed too (review I2).
    const u = res?.usage ?? {};
    const usage: Usage = {
      inputTokens: num(u.prompt_tokens),
      cachedInputTokens: num(u.prompt_tokens_details?.cached_tokens),
      outputTokens: num(u.completion_tokens),
      reasoningTokens: num(u.completion_tokens_details?.reasoning_tokens),
    };
    // Reasoning tokens are already inside completion_tokens; a separate reasoning price, if the owner set one, replaces the output price for them.
    const p = priceOf(this.prices(), model);
    const costUsd = p ? costOfUsage(p, usage) : null;
    const msg = res?.choices?.[0]?.message;
    const content = msg?.content;
    // Not retryable: asking again gets the same refusal.
    if (typeof msg?.refusal === 'string' && msg.refusal !== '' && !content) throw billed(new ProviderError('bad_request', 'OpenAI declined to answer this request.'), usage, costUsd);
    if ((typeof content !== 'string' || content === '') && res?.choices?.[0]?.finish_reason === 'length') {
      // Thinking tokens count inside the allowance; asking again would run out the same way.
      throw billed(new ProviderError('bad_request', 'The model used up its output allowance while thinking, so it gave no answer.'), usage, costUsd);
    }
    if (typeof content !== 'string' || content === '') throw billed(new ProviderError('server', 'OpenAI sent an empty reply.'), usage, costUsd);
    return { text: content, usage, costUsd, latencyMs };
  }
}
