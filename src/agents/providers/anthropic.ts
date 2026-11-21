import Anthropic from '@anthropic-ai/sdk';
import type { ModelInfo, PricePerM, Usage } from '../../shared/agentTypes';
import type { ProviderId } from '../../shared/config';
import { thinkingCannotBeOff } from '../../shared/anthropicModels';
import { anthropicPrice } from './anthropic-prices';
import { anthropicSchema } from './anthropicSchema';
import { FORMAT_TRIAL_MS, ProviderError, SCHEMA_TOO_COMPLEX, billed, isAbort, safeSnippet, samplingOf, scrubbed, textOrNull, timeoutSignal, withCall, recorded } from './types';
import type { CompletionRequest, CompletionResult, Provider, ProviderCall } from './types';

/** The part of the Anthropic SDK this provider uses, so tests can inject a stub. */
export interface AnthropicLike {
  messages: { create(params: any, options?: { signal?: AbortSignal }): Promise<any> };
  models: { list(): AsyncIterable<any> | PromiseLike<AsyncIterable<any>> };
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** An SDK error's own words: the API's message when it sent one, else the error's. */
const errorText = (e: unknown): string => {
  const x = e as { message?: unknown; error?: { error?: { message?: unknown } } } | null;
  return String(x?.error?.error?.message ?? x?.message ?? '');
};
const EPHEMERAL = { type: 'ephemeral' } as const;

/** Models that take adaptive thinking + effort (a thinking budget is a 400 on them). Others take budget_tokens. */
const ADAPTIVE = new Set([
  'claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5', 'claude-mythos-5-2', 'claude-mythos-5-1', 'claude-mythos-5',
  'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6',
  'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-haiku-5-5',
]);
/** How to switch thinking off where the default is not already "off". Models that cannot be switched off use the lowest effort. */
const OFF_BODY: Record<string, Record<string, unknown>> = {
  'claude-sonnet-5-5': { thinking: { type: 'between_tools' } },
  'claude-sonnet-5': { thinking: { type: 'disabled' } },
  'claude-opus-5': { thinking: { type: 'disabled' } },
  'claude-opus-4-8': { thinking: { type: 'disabled' } },
  'claude-opus-4-7': { thinking: { type: 'disabled' } },
  'claude-haiku-5-5': { thinking: { type: 'disabled' } },
};
const BUDGET = { low: 1024, medium: 4096 } as const;
const baseId = (model: string): string => model.replace(/-\d{8}$/, '');

/** Thinking-related request fields: { thinking?, effort? }. Off sends nothing unless the model needs something. */
function thinkingFields(model: string, level: CompletionRequest['thinking']): { thinking?: unknown; effort?: string } {
  const id = baseId(model);
  if (!ADAPTIVE.has(id)) return level === 'off' ? {} : { thinking: { type: 'enabled', budget_tokens: BUDGET[level] } };
  if (level === 'off') return thinkingCannotBeOff(id) ? { effort: 'low' } : ((OFF_BODY[id] ?? {}) as { thinking?: unknown; effort?: string });
  return { thinking: { type: 'adaptive' }, effort: level };
}

export const ANTHROPIC_HOST = 'https://api.anthropic.com';

/** Refuses any request that is not for Anthropic's own host, whatever the environment says. */
export const pinnedFetch: typeof fetch = (input, init) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!url.startsWith(`${ANTHROPIC_HOST}/`)) return Promise.reject(new Error('Blocked: not an Anthropic address.'));
  return fetch(input, { ...init, redirect: 'error' });
};

/**
 * The real client. The key and the host are explicit, so ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN
 * and profile settings in the environment (Claude Code sets some) cannot redirect or replace them.
 */
export function createAnthropicClient(apiKey: string): AnthropicLike {
  return new Anthropic({ apiKey, baseURL: ANTHROPIC_HOST, maxRetries: 0, fetch: pinnedFetch }) as unknown as AnthropicLike;
}

export class AnthropicProvider implements Provider {
  readonly id: ProviderId = 'anthropic';
  private readonly apiKey: string;
  private readonly client: AnthropicLike;
  /** Models that refused the structured-output schema; they get the prompt-only instruction instead. */
  private readonly noFormat = new Set<string>();
  /** Models that have answered with structured output once: they get the full timeout from then on. */
  private readonly answered = new Set<string>();
  private readonly formatTrialMs: number;

  constructor(opts: { apiKey: string; client?: AnthropicLike; formatTrialMs?: number }) {
    this.apiKey = opts.apiKey;
    this.formatTrialMs = opts.formatTrialMs ?? FORMAT_TRIAL_MS;
    // Our own retry policy lives above the provider, so the SDK does not retry on its own.
    this.client = opts.client ?? createAnthropicClient(opts.apiKey);
  }

  private body(req: CompletionRequest, withFormat: boolean): Record<string, unknown> {
    const t = thinkingFields(req.model, req.thinking);
    const output: Record<string, unknown> = {};
    // In the form Anthropic accepts (Task 1.11): the same answer for every model, transport only.
    if (withFormat) output.format = { type: 'json_schema', schema: anthropicSchema(req.schema) };
    if (t.effort) output.effort = t.effort;
    const body: Record<string, unknown> = {
      model: req.model,
      // The allowance the mind gives (R-I2): a model that can't switch thinking off already has its lowest level's.
      max_tokens: req.maxOutputTokens,
      system: [{ type: 'text', text: req.system, cache_control: EPHEMERAL }],
      messages: req.messages.map((m, i) => ({
        role: m.role,
        // The last message before the new observation ends the cached history prefix.
        content: i === req.messages.length - 2 ? [{ type: 'text', text: m.content, cache_control: EPHEMERAL }] : m.content,
      })),
    };
    if (t.thinking) body.thinking = t.thinking;
    if (Object.keys(output).length > 0) body.output_config = output;
    return body;
  }

  async complete(req: CompletionRequest): Promise<CompletionResult> {
    const started = Date.now();
    let withFormat = !this.noFormat.has(req.model);
    let schemaHung = false;
    /** Why this call went on without the schema, once it has (Task 1.11): kept on its record, reply or error. */
    let formatRefused: string | undefined;
    // A long first reply is normal with thinking on, or for a model that can't switch it off: no trial then.
    const thinks = req.thinking !== 'off' || thinkingCannotBeOff(baseId(req.model));
    let requests = 0;
    for (;;) {
      const trial = req.formatTrial !== false && withFormat && !thinks && !this.answered.has(req.model) && req.timeoutMs > this.formatTrialMs;
      const callStarted = Date.now();
      const { signal, done } = timeoutSignal(trial ? this.formatTrialMs : req.timeoutMs, req.signal);
      const body = this.body(req, withFormat);
      requests++;
      let call = recorded(() => this.callOf(body, null, requests, formatRefused));
      try {
        const msg = await this.client.messages.create(body, { signal });
        call = recorded(() => this.callOf(body, msg, requests, formatRefused));
        const out: CompletionResult = { ...this.parse(msg, req.model, Date.now() - started), format: withFormat ? 'schema' : 'none', call };
        if (withFormat) this.answered.add(req.model);
        // After a hung schema the step-down holds only if this reply came quickly; a slow one means a slow model.
        else if (schemaHung && Date.now() - callStarted <= this.formatTrialMs) this.noFormat.add(req.model);
        return out;
      } catch (e) {
        if (e instanceof ProviderError) throw withCall(e, call);
        // Our trial window ran out (not the caller's own deadline): ask once more without the schema.
        if (trial && signal.aborted && !req.signal?.aborted) {
          withFormat = false;
          schemaHung = true;
          formatRefused = `No reply with the schema within ${this.formatTrialMs} ms.`;
          continue;
        }
        if (withFormat && this.schemaRefused(e)) {
          withFormat = false;
          this.noFormat.add(req.model);
          formatRefused = safeSnippet(errorText(e), this.apiKey);
          continue;
        }
        throw withCall(this.mapError(e, signal.aborted), recorded(() => this.callOf(body, (e as { error?: unknown })?.error ?? null, requests, formatRefused)));
      } finally {
        done();
      }
    }
  }

  /** The record of a call (Line A1): the body sent, and the reply (or an error's body) with the key taken out. */
  private callOf(body: Record<string, unknown>, response: unknown, httpRequests: number, formatRefused?: string): ProviderCall {
    const msg = scrubbed(response, this.apiKey) as any;
    const blocks: any[] = Array.isArray(msg?.content) ? msg.content : [];
    const thinking = blocks.map((b) => (b?.type === 'thinking' ? textOrNull(b.thinking) : b?.type === 'redacted_thinking' ? '[redacted thinking]' : null))
      .filter((t): t is string => t !== null);
    const text = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
    return {
      request: body, response: msg ?? null, httpRequests,
      servedModel: textOrNull(msg?.model), upstreamProvider: null, responseId: textOrNull(msg?.id), finishReason: textOrNull(msg?.stop_reason),
      reasoning: thinking.length ? thinking.join('\n') : null, refusal: msg?.stop_reason === 'refusal' ? text : null, sampling: samplingOf(body),
      ...(formatRefused !== undefined ? { formatRefused } : {}),
    };
  }

  async listModels(): Promise<ModelInfo[]> {
    const out: ModelInfo[] = [];
    try {
      for await (const m of await this.client.models.list()) {
        if (typeof m?.id !== 'string') continue;
        const p = anthropicPrice(m.id);
        const price: PricePerM | null = p ? { input: p.input, output: p.output, cacheRead: p.cacheRead, reasoning: null } : null;
        out.push({
          id: m.id, name: typeof m.display_name === 'string' ? m.display_name : m.id, price,
          contextLength: typeof m.max_input_tokens === 'number' ? m.max_input_tokens : null,
        });
      }
    } catch (e) {
      throw this.mapError(e, false);
    }
    return out;
  }

  private schemaRefused(e: unknown): boolean {
    const x = e as { status?: number; message?: string };
    const m = String(x.message ?? '');
    return x?.status === 400 && (/output_config\.format|json_schema/i.test(m) || SCHEMA_TOO_COMPLEX.test(m)) && !/credit balance/i.test(m);
  }

  private mapError(e: unknown, aborted: boolean): ProviderError {
    const x = e as { status?: number; message?: string; name?: string; headers?: unknown; error?: any };
    const status = typeof x?.status === 'number' ? x.status : undefined;
    const type: string = x?.error?.error?.type ?? x?.error?.type ?? '';
    const text = errorText(e);
    if (status === undefined) {
      if (aborted || isAbort(e) || /Timeout|Abort/i.test(String(x?.name))) return new ProviderError('timeout', 'Anthropic took too long to answer.');
      return new ProviderError('network', 'Could not reach Anthropic.');
    }
    if (status === 401 || status === 403 || type === 'authentication_error' || type === 'permission_error') {
      return new ProviderError('auth', 'Anthropic rejected the API key.');
    }
    if (status === 402 || type === 'billing_error' || (status === 400 && /credit balance/i.test(text))) {
      return new ProviderError('credits', 'Your Anthropic credit balance is too low.');
    }
    if (status === 429) {
      const h = x.headers as { get?: (k: string) => string | null } | Record<string, string> | undefined;
      const raw = typeof (h as any)?.get === 'function' ? (h as any).get('retry-after') : (h as any)?.['retry-after'];
      const secs = Number(raw);
      return new ProviderError('rate_limit', 'Anthropic is rate limiting requests.', Number.isFinite(secs) && secs > 0 ? secs * 1000 : undefined);
    }
    if (status === 408 || status === 409) return new ProviderError('server', `Anthropic had a temporary problem (${status}).`);
    if (status === 529 || type === 'overloaded_error') return new ProviderError('server', 'Anthropic is overloaded right now (529).');
    if (status >= 500) return new ProviderError('server', `Anthropic had a server problem (${status}).`);
    return new ProviderError('bad_request', `Anthropic refused the request (${status}). ${safeSnippet(text, this.apiKey)}`.trim());
  }

  private parse(msg: any, model: string, latencyMs: number): Omit<CompletionResult, 'format'> {
    // What the reply cost comes first: a refusal or a reply cut short is billed too (review I2).
    const u = msg?.usage ?? {};
    const fresh = num(u.input_tokens);
    const read = num(u.cache_read_input_tokens);
    const write = num(u.cache_creation_input_tokens);
    const out = num(u.output_tokens);
    const usage: Usage = { inputTokens: fresh + read + write, cachedInputTokens: read, outputTokens: out, reasoningTokens: 0 };
    const p = anthropicPrice(model);
    const costUsd = p ? (fresh * p.input + read * (p.cacheRead ?? p.input) + write * p.cacheWrite + out * p.output) / 1e6 : null;
    // Not retryable: asking again gets the same refusal.
    if (msg?.stop_reason === 'refusal') throw billed(new ProviderError('bad_request', 'Anthropic declined to answer this request.'), usage, costUsd);
    const blocks: any[] = Array.isArray(msg?.content) ? msg.content : [];
    const text = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');
    if (text === '' && msg?.stop_reason === 'max_tokens') {
      throw billed(new ProviderError('bad_request', 'The model used up its output allowance while thinking, so it gave no answer.'), usage, costUsd);
    }
    if (text === '') throw billed(new ProviderError('server', 'Anthropic sent an empty reply.'), usage, costUsd);
    return { text, usage, costUsd, latencyMs };
  }
}
