import type { AnswerFormat, ModelInfo, PricePerM, Usage } from '../../shared/agentTypes';
import type { Sampling, SamplingValue } from '../../shared/calls';
import type { SamplingNote, SamplingPlan } from '../../shared/sampling';
import type { AgentId, ProviderId } from '../../shared/config';

export type { AnswerFormat, ModelInfo, PricePerM, Sampling, SamplingValue, Usage };

export interface ChatMessage { role: 'user' | 'assistant'; content: string }

export interface CompletionRequest {
  model: string;
  /** Whose request it is. Only the Demo provider reads it (its memory per agent); adapters never send it anywhere. */
  agentId?: AgentId;
  system: string;
  messages: ChatMessage[];
  schema: Record<string, unknown>;
  thinking: 'off' | 'low' | 'medium';
  maxOutputTokens: number;
  timeoutMs: number;
  signal?: AbortSignal;
  /**
   * The sampling settings to send (R-C1): only those this provider and model take, as samplingPlan has worked out; none
   * (or empty) sends nothing extra. An adapter that finds one refused drops it and says so on its record (`notes`).
   */
  sampling?: SamplingPlan['send'];
  /**
   * The answer schema's timing trial (R-I1, FORMAT_TRIAL_MS): on unless false. Off, the schema gets the full timeout, so a
   * model steps down only when its provider refuses the schema, never because a reply was slow.
   */
  formatTrial?: boolean;
}


/**
 * What really happened on one call, for the record (Line A1): never read by the run, never sent to a model. `request` is
 * the body that was sent (never its headers, so never a key), the one that answered when the adapter had to send more
 * than one (`httpRequests`: format step-downs and retries inside the adapter). `response` is the reply as it came
 * (parsed JSON; its text when it wasn't JSON; null with none). The rest is read from it, null when the provider doesn't say.
 * `formatRefused` (Task 1.11), only on the call that stepped down from the answer schema: why, as the provider said it
 * (scrubbed, `safeSnippet`), or that the schema got no reply within the trial window.
 */
export interface ProviderCall {
  request: Record<string, unknown>; response: unknown; httpRequests: number;
  servedModel: string | null; upstreamProvider: string | null; responseId: string | null; finishReason: string | null;
  reasoning: string | null; refusal: string | null; sampling: Sampling;
  formatRefused?: string;
  /** A setting asked for that the provider refused as the run went (and that was then dropped), or a thinking level it refused (R-C1). */
  notes?: SamplingNote[];
}

/**
 * `format` says how the reply was held to the schema, so a run can show when a model ran without it. `call` is the record
 * of the call (Line A1), absent from providers that keep none (the Demo model).
 */
export interface CompletionResult { text: string; usage: Usage; costUsd: number | null; latencyMs: number; format: AnswerFormat; call?: ProviderCall }

export type ProviderErrorKind =
  | 'auth' | 'credits' | 'rate_limit' | 'network' | 'server' | 'bad_request' | 'timeout' | 'unavailable';

const RETRYABLE: ProviderErrorKind[] = ['rate_limit', 'network', 'server', 'unavailable'];

/** A reply with no answer because thinking used up the whole allowance: asked once more with twice the room (mind.ts). */
export const THINKING_RAN_OUT = 'The model used up its output allowance while thinking, so it gave no answer.';

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryAfterMs?: number;
  /** The record of the call that failed (Line A1), when a request was sent and the adapter kept one. */
  call?: ProviderCall;
  /**
   * What the provider billed for it, when a reply came back and was still an error (review I2): a refusal, or a reply
   * that used up its output allowance. Absent when no reply came; `costUsd` null when its price is unknown.
   */
  usage?: Usage;
  costUsd?: number | null;
  constructor(kind: ProviderErrorKind, message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
  }
  get retryable(): boolean {
    return RETRYABLE.includes(this.kind);
  }
}

/** Attaches the record of the call, if one could be made, to an error (Line A1), and returns the error. */
export function withCall(e: ProviderError, call: ProviderCall | undefined): ProviderError {
  if (call) e.call = call;
  return e;
}

/** Puts what a reply cost on the error it ends in (review I2), and returns the error. */
export function billed(e: ProviderError, usage: Usage, costUsd: number | null): ProviderError {
  e.usage = usage;
  e.costUsd = costUsd;
  return e;
}

/** A call's record, or none when it can't be made (an odd reply): recording never fails, or repeats, a call (Line A1). */
export function recorded(make: () => ProviderCall): ProviderCall | undefined {
  try {
    return make();
  } catch (e) {
    console.error('Recording a model call failed:', e instanceof Error ? e.message : e);
    return undefined;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const numberOr = (...vs: unknown[]): number | null => {
  for (const v of vs) if (typeof v === 'number' && Number.isFinite(v)) return v;
  return null;
};

/** The sampling settings a request body sent (Line A1): at its top, or in Ollama's `options`. */
export function samplingOf(body: Record<string, unknown>): Sampling {
  const o = isRecord(body.options) ? body.options : {};
  const value = (...vs: unknown[]): SamplingValue => numberOr(...vs) ?? 'provider default';
  return {
    temperature: value(body.temperature, o.temperature), topP: value(body.top_p, o.top_p), topK: value(body.top_k, o.top_k),
    seed: value(body.seed, o.seed), maxTokens: numberOr(body.max_tokens, body.max_completion_tokens, o.num_predict),
  };
}

/** A string, or null. */
export const textOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);

/**
 * Anything shaped like an API key (review I3): an "sk-" key of any provider (OpenRouter sk-or-v1-, Anthropic sk-ant-,
 * OpenAI sk-proj- and plain sk-), not part of a longer word ("task-", "risk-"), and a Bearer token of any shape, written
 * "Bearer" as servers write it (a lowercase "bearer" in a model's own words is left alone).
 */
const KEY_SHAPE = /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}/g;
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/g;

/**
 * `text` with the key, and anything shaped like a key, replaced by *** (review I3). Always over the whole text, before
 * it is cut short: a key cut in two is no longer a whole match, and its first part would be kept.
 */
export function maskSecrets(text: string, secret?: string): string {
  const s = secret ? text.split(secret).join('***') : text;
  return s.replace(KEY_SHAPE, '***').replace(BEARER, '$1***');
}

/**
 * `v` with every occurrence of `secret` in its strings, and anything shaped like a key, replaced by *** (Line A1; review
 * I3): what a provider sent back may echo the key.
 */
export function scrubbed<T>(v: T, secret: string | undefined): T {
  const walk = (x: unknown): unknown => {
    if (typeof x === 'string') return maskSecrets(x, secret);
    if (Array.isArray(x)) return x.map(walk);
    if (isRecord(x)) return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)]));
    return x;
  };
  return walk(v) as T;
}

/** A reply body as text: its JSON when it is JSON, else the text itself (Line A1). */
export function parsedOrText(text: string): unknown {
  try { return JSON.parse(text); } catch { return text; }
}

/** The sampling settings as a request body names them (R-C1). */
export interface WireSampling { temperature?: number; top_p?: number; seed?: number }
type WireSetting = keyof WireSampling;
const WIRE_OF: Record<keyof SamplingPlan['send'], WireSetting> = { temperature: 'temperature', topP: 'top_p', seed: 'seed' };

/**
 * The sampling settings each model refused as the run went (R-C1): a 400 that names one the request sent. The adapter
 * then asks again without it, sends it no more to that model, and every call of that model says so (a note with the
 * provider's own words), so a setting is never dropped without a word.
 */
export class SamplingRefusals {
  private readonly byModel = new Map<string, Map<WireSetting, string>>();

  /** What to send to this model: the settings asked for, but any it refused. */
  wire(model: string, send: SamplingPlan['send'] | undefined): WireSampling {
    const refused = this.byModel.get(model);
    const out: WireSampling = {};
    for (const [k, v] of Object.entries(send ?? {}) as [keyof SamplingPlan['send'], number | undefined][]) {
      if (v !== undefined && !refused?.has(WIRE_OF[k])) out[WIRE_OF[k]] = v;
    }
    return out;
  }

  /** A note for each setting asked for that this model refused, with its words. */
  notes(model: string, send: SamplingPlan['send'] | undefined): SamplingNote[] {
    const refused = this.byModel.get(model);
    if (!refused) return [];
    return (Object.entries(send ?? {}) as [keyof SamplingPlan['send'], number | undefined][]).flatMap(([k, v]) => {
      const why = refused.get(WIRE_OF[k]);
      return v !== undefined && why !== undefined ? [{ setting: WIRE_OF[k], asked: v, applied: false as const, reason: `Refused by the provider: ${why}`, refused: true as const }] : [];
    });
  }

  /**
   * Learns from a 400's words (already scrubbed): when they say a setting the request sent isn't supported, that setting
   * is refused for the model from now on, and true says to ask again without it. "Cannot both be specified … use only
   * one" (Claude 4 on temperature and top_p, review I1) refuses the second: temperature is kept. The seed counts only
   * where the words name it as a setting (quoted, or "parameter seed"), never the plain word in a quoted message (M2).
   */
  learn(model: string, words: string, sent: WireSampling): boolean {
    const named = (Object.keys(sent) as WireSetting[]).filter((k) => (k === 'seed'
      ? /['"`]seed['"`]|parameter:?\s+seed(?![a-z_])/i.test(words)
      : new RegExp(`(?<![a-z_])${k}(?![a-z_])`, 'i').test(words)));
    if (named.length === 0) return false;
    const both = /cannot both|can't both|not both|only one|mutually exclusive/i.test(words);
    if (!both && !/unsupported|not supported|does not support|not allowed|invalid|not compatible|incompatible|may only|can only|only be set|cannot be/i.test(words)) return false;
    const drop = both && named.length > 1 ? named.filter((k) => k !== 'temperature') : [named[0]];
    if (!this.byModel.has(model)) this.byModel.set(model, new Map());
    for (const k of drop) this.byModel.get(model)!.set(k, words);
    return true;
  }
}

export interface Provider {
  readonly id: ProviderId;
  complete(req: CompletionRequest): Promise<CompletionResult>;
  listModels(): Promise<ModelInfo[]>;
}

export type FetchFn = typeof fetch;

export const OUTPUT_TOKENS = { off: 600, low: 600 + 1024, medium: 600 + 4096 };

/**
 * How long the schema format gets the first time a model is asked with it, with thinking off. Anthropic
 * compiles a grammar from the schema on first use, and one too big to compile in time can hang (up to its
 * own 180 s limit) instead of failing. If the trial runs out the adapter asks once more without the schema;
 * it keeps that step-down only when the reply then comes quickly (a slow reply means a slow model, so the
 * next turn tries the schema again). Plain JSON mode and thinking-on calls never get a trial. Once the schema
 * has answered for a model it gets the full timeout.
 */
export const FORMAT_TRIAL_MS = 60_000;

/** The 400s Anthropic gives a schema it won't turn into a grammar (also passed on through OpenRouter). */
export const SCHEMA_TOO_COMPLEX = /schema is too complex|compiled grammar is too large/i;

/** An AbortSignal that fires after timeoutMs or when the caller's signal fires. Call done() to clear the timer. */
export function timeoutSignal(timeoutMs: number, outer?: AbortSignal): { signal: AbortSignal; done: () => void } {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  const onOuter = (): void => ctl.abort();
  if (outer?.aborted) ctl.abort();
  else outer?.addEventListener('abort', onOuter, { once: true });
  return { signal: ctl.signal, done: () => { clearTimeout(timer); outer?.removeEventListener('abort', onOuter); } };
}

export const isAbort = (e: unknown): boolean => e instanceof Error && (e.name === 'AbortError' || e.name === 'TimeoutError');

/** A short, single-line snippet of an error body, with the secret and anything shaped like a key masked first (review I3). */
export function safeSnippet(text: string, secret?: string): string {
  return maskSecrets(text, secret).replace(/\s+/g, ' ').trim().slice(0, 200);
}
