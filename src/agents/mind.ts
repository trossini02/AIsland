import type { AnswerFormat, Decision, Usage } from '../shared/agentTypes';
import type { AgentConfig, RunConfig } from '../shared/config';
import { parseDecision, type ParseResult } from './decision';
import { decisionTokens } from './budget';
import { END_OF_DAY_OUTPUT_TOKENS } from './endOfDay';

export { decisionTokens };
import { REPAIR_MESSAGE, REPAIR_TOO_LONG } from './prompt';
import { OUTPUT_TOKENS, ProviderError, THINKING_RAN_OUT, isAbort, maskSecrets, samplingOf, timeoutSignal } from './providers/types';
import type { ChatMessage, CompletionResult, Provider, ProviderCall } from './providers/types';
import type { CallRecord } from '../shared/calls';
import { effectiveThinking } from '../shared/thinking';
import { PROVIDER_DEFAULTS, samplingPlan, type SamplingPlan, type SamplingSettings } from '../shared/sampling';
import { keptText } from '../sim/observe';

/**
 * How much history a mind keeps (Task 4.6): once a turn joins it, a history of more than `maxTurns` turns or `maxChars`
 * characters is cut to its newest turns, as many as fit in both `keepTurns` and `keepChars`. Ruling OY (Task 4.13's
 * window sweep, Demo agents): 40 turns cut to 20 keep about 9 waking island hours on quiet runs (6 right after a cut;
 * the app the owner ran kept about 1) at 7% less a call than it; the 40,000-character cap keeps the largest context under
 * Ollama's 32,768 tokens (Ruling FU) even at thinking medium. The same rule for every model.
 */
export const WINDOW = { maxTurns: 40, keepTurns: 20, maxChars: 40_000, keepChars: 20_000 };
export const RETRY_DELAYS_MS = [2000, 8000, 20000];
export const CALL_TIMEOUT_MS = 180_000;

export interface DecisionRecord {
  ok: boolean; decision: Decision | null; raw: string; error: string | null; usage: Usage; costUsd: number;
  /** A call came back with no cost and the model's price is unknown (final review C1): `costUsd` is only what is known. */
  costUnknown: boolean;
  latencyMs: number; attempts: number; skipped: boolean; fatal: ProviderError | null; warnings: string[];
  /**
   * How many times the reply was sent back to be repaired (Ruling ID): 0 or 1. Network retries and timeouts count in
   * `attempts` only, never here.
   */
  repairs: number;
  /** How the last reply was held to the schema; null when no reply came. */
  format: AnswerFormat | null;
  /** The new life's opening this turn was sent with, just before its observation (Task 4.7, H1); none on any other turn. */
  opening?: string;
}
/**
 * A mind's saved state: its history (each past turn's short form, then its reply) and its run of idle decisions; and, from
 * a reset until a turn of the new life succeeds, what that turn opens with (Task 4.7: its notebook, once). None when empty.
 */
export interface MindState { history: ChatMessage[]; idleStreak: number; opening?: string }

export interface MindOptions {
  agent: AgentConfig; provider: Provider; system: string; schema: Record<string, unknown>;
  thinking: RunConfig['thinking']; askMood: boolean; sleep?: (ms: number) => Promise<void>;
  /** Hears every call as it settles (Line A1), for the run's call log; and the wall clock its times are read from. */
  onCall?: (c: CallRecord) => void; now?: () => number;
  /** The sampling settings this agent is asked for (R-C1, samplingFor); none: the provider's defaults, and AIsland's reply limit. */
  sampling?: SamplingSettings;
  /** False: the answer schema gets no timing trial (R-I1, Research settings). */
  formatTrial?: boolean;
}


/**
 * What one call to a model is given, besides its messages: whose it is, the system prompt, the answer form, the thinking
 * setting and how much it may write. A decision and the interview (Task 8.0f) each bring their own form and budget.
 */
export interface AskSetup {
  agent: Pick<AgentConfig, 'id' | 'model'>; provider: Provider; system: string; schema: Record<string, unknown>;
  thinking: RunConfig['thinking']; maxOutputTokens: number; sleep: (ms: number) => Promise<void>;
  /** Cancels the call and any retry still to come (the owner skipped the interview, Ruling IZ); decisions have none. */
  signal?: AbortSignal;
  /** The sampling settings asked for (R-C1): each call sends what its provider and model take (samplingPlan). None: nothing. */
  sampling?: SamplingSettings;
  /** False: the answer schema gets no timing trial (R-I1). */
  formatTrial?: boolean;
  /**
   * Hears every call as it settles (Line A1): each network try, the first reply before a repair, and the repair. Only a
   * record: a recorder that throws is logged and changes nothing. `now` is the wall clock (ms) its times are read from.
   */
  onCall?: (c: CallRecord) => void;
  now?: () => number;
}

/** A reply as read: what it says, or why it can't be used (which is sent back to be repaired). */
export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/** One question put to a model: its reply as read (`value`, null without one) and what it took. */
export interface AskRecord<T> {
  value: T | null; raw: string; error: string | null; usage: Usage; costUsd: number;
  /** A call came back with no cost and the model's price is unknown (final review C1): never counted as $0. */
  costUnknown: boolean;
  latencyMs: number; attempts: number;
  skipped: boolean; fatal: ProviderError | null; repairs: number; format: AnswerFormat | null;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** A call that answered, with its record still to be told (its reply is read first), or one that failed for good. */
type CallOutcome = { result: CompletionResult; record: CallRecord | null } | { error: ProviderError };

/** Tells the recorder, if any; a recorder that fails is logged, never the turn's failure (Line A1). */
function tell(o: AskSetup, c: CallRecord | null): void {
  if (!o.onCall || !c) return;
  try {
    o.onCall(c);
  } catch (e) {
    console.error('Recording a model call failed:', e instanceof Error ? e.message : e);
  }
}

/** The record of one try (Line A1), or null when it can't be made: making it never fails the call. */
function recordOf(...args: Parameters<typeof makeRecord>): CallRecord | null {
  try {
    return makeRecord(...args);
  } catch (e) {
    console.error('Recording a model call failed:', e instanceof Error ? e.message : e);
    return null;
  }
}

/** The record of one try (Line A1), from what the app asked and what the adapter kept, if it kept anything. */
function makeRecord(
  o: AskSetup, messages: ChatMessage[], at: { attempt: number; repair: number; retry: number; started: number; ended: number },
  call: ProviderCall | undefined, reply: CompletionResult | null, error: ProviderError | null, plan: SamplingPlan,
): CallRecord {
  const sent = Object.keys(plan.send).length > 0;
  const app = { model: o.agent.model, system: o.system, messages, schema: o.schema, thinking: o.thinking, maxOutputTokens: o.maxOutputTokens, ...(sent ? { sampling: plan.send } : {}) };
  // What was sent (from the wire body, or for a provider that keeps none, what it was given), and each setting asked for
  // that was not sent, or may have been ignored, with why (R-C1): the plan's, then any the provider refused as it ran.
  const sampling = call?.sampling ?? samplingOf({ max_tokens: o.maxOutputTokens, temperature: plan.send.temperature, top_p: plan.send.topP, seed: plan.send.seed });
  const notes = [...plan.notes, ...(call?.notes ?? [])];
  return {
    attempt: at.attempt, repair: at.repair, retry: at.retry,
    startedAt: new Date(at.started).toISOString(), endedAt: new Date(at.ended).toISOString(), latencyMs: at.ended - at.started,
    provider: o.provider.id, model: o.agent.model,
    servedModel: call?.servedModel ?? null, upstreamProvider: call?.upstreamProvider ?? null, responseId: call?.responseId ?? null,
    finishReason: call?.finishReason ?? null, sampling: notes.length ? { ...sampling, notes } : sampling,
    // A reply that was still an error (a refusal, a reply cut short) was billed all the same (review I2).
    usage: reply?.usage ?? error?.usage ?? null, costUsd: reply ? reply.costUsd : error?.usage ? error.costUsd ?? null : null,
    format: reply?.format ?? null,
    text: reply?.text ?? null, parseError: null, reasoning: call?.reasoning ?? null, refusal: call?.refusal ?? null,
    error: error?.message ?? null, errorKind: error?.kind ?? null, retryable: error ? error.retryable : null,
    request: call ? call.request : app, requestForm: call ? 'wire' : 'app', httpRequests: call?.httpRequests ?? null,
    response: call?.response ?? null,
    ...(call?.formatRefused !== undefined ? { formatRefused: call.formatRefused } : {}),
  };
}

/**
 * The notebook as the interview's notebook condition shows it (Task 8.0f). A decision is never sent the notebook: the
 * agent reads it with read_notebook (Task 4.6, spec §6 4.4).
 */
export const notebookBlock = (text: string): string => `YOUR NOTEBOOK:\n${text || '(empty)'}\n\n`;

const charsOf = (messages: readonly ChatMessage[]): number => messages.reduce((n, m) => n + m.content.length, 0);

/**
 * The history once a turn has joined it (Task 4.6): within WINDOW's caps it is left as it is, so the next call sends
 * the same messages again plus one turn and the prompt cache reads them back. Over a cap it is cut to its newest turns
 * that fit in both WINDOW.keepTurns and WINDOW.keepChars, none when the newest alone doesn't. Pure.
 */
function capped(history: ChatMessage[]): ChatMessage[] {
  if (history.length / 2 <= WINDOW.maxTurns && charsOf(history) <= WINDOW.maxChars) return history;
  let keep = 0;
  let chars = 0;
  while (keep < WINDOW.keepTurns && 2 * (keep + 1) <= history.length) {
    const turn = charsOf(history.slice(history.length - 2 * (keep + 1), history.length - 2 * keep));
    if (chars + turn > WINDOW.keepChars) break;
    chars += turn;
    keep++;
  }
  return keep === 0 ? [] : history.slice(-2 * keep);
}

/**
 * The messages the next decision on `observation` would send, from a mind's saved state: its history, then the
 * observation whole, after the new life's opening if it has one (Task 4.7). Pure: what the interview's condition (a) is
 * asked with (Task 8.0f), never changing the mind.
 */
export function nextMessages(s: MindState, observation: string): ChatMessage[] {
  return [...s.history, { role: 'user', content: (s.opening ?? '') + observation }];
}

/**
 * Asks once: transient errors are retried with backoff, and a reply that can't be read is sent back once to be repaired
 * (Review Focus 1). The one path for a decision and for the interview (Task 8.0f). A credits or auth failure is `fatal`;
 * any other failure, or a reply still unreadable after its repair, is skipped.
 */
export async function askWithRepair<T>(o: AskSetup, first: ChatMessage[], parse: (raw: string) => Parsed<T>): Promise<AskRecord<T>> {
  const rec: AskRecord<T> = {
    value: null, raw: '', error: null, usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 },
    costUsd: 0, costUnknown: false, latencyMs: 0, attempts: 0, skipped: false, fatal: null, repairs: 0, format: null,
  };
  let messages = first;
  for (let repair = 0; repair < 2; repair++) {
    if (repair > 0) rec.repairs++;                     // the reply goes back with REPAIR_MESSAGE
    let out = await callWithRetry(o, messages, rec, repair);
    // Thinking used up the whole allowance, so no answer came (92 turns lost in the 2026-11-22 run): once more, twice the room.
    if ('error' in out && out.error.message === THINKING_RAN_OUT) out = await callWithRetry({ ...o, maxOutputTokens: 2 * o.maxOutputTokens }, messages, rec, repair);
    if ('error' in out) {
      if (out.error.kind === 'auth' || out.error.kind === 'credits') rec.fatal = out.error;
      else rec.skipped = true;
      rec.error = out.error.message;
      return rec;
    }
    const raw = out.result.text;
    rec.raw = raw;
    rec.format = out.result.format;
    const parsed = parse(raw);
    tell(o, parsed.ok || !out.record ? out.record : { ...out.record, parseError: parsed.error });
    if (parsed.ok) {
      rec.value = parsed.value;
      rec.error = null;
      return rec;
    }
    rec.error = parsed.error;
    const sendBack = cutShort(out.result, o.maxOutputTokens) ? REPAIR_TOO_LONG : REPAIR_MESSAGE(parsed.error);
    messages = [...first, { role: 'assistant', content: raw }, { role: 'user', content: sendBack }];
  }
  rec.skipped = true;
  return rec;
}

/**
 * Whether a reply was cut short by its allowance (whole-branch review agents I3): the provider says it stopped for length
 * (OpenAI, OpenRouter and Ollama "length", Anthropic "max_tokens"); with no reason given, it wrote all it was allowed. A
 * reason given is believed: an adapter may raise the cap for a model that can't switch thinking off.
 */
function cutShort(r: CompletionResult, allowance: number): boolean {
  const why = r.call?.finishReason;
  return why ? why === 'length' || why === 'max_tokens' : r.usage.outputTokens >= allowance;
}

/** Calls the provider, retrying transient errors. Adds usage, cost, latency and attempts to rec. */
async function callWithRetry<T>(o: AskSetup, messages: ChatMessage[], rec: AskRecord<T>, repair: number): Promise<CallOutcome> {
  const now = o.now ?? Date.now;
  const plan = samplingPlan(o.provider.id, o.agent.model, o.thinking, o.sampling ?? PROVIDER_DEFAULTS);
  for (let retry = 0; ; retry++) {
    if (o.signal?.aborted) return { error: new ProviderError('timeout', 'The question was cancelled.') };
    rec.attempts++;
    const started = now();
    const at = (): { attempt: number; repair: number; retry: number; started: number; ended: number } => ({ attempt: rec.attempts, repair, retry, started, ended: now() });
    const { signal, done } = timeoutSignal(CALL_TIMEOUT_MS, o.signal);
    try {
      const result = await o.provider.complete({
        model: o.agent.model, agentId: o.agent.id, system: o.system, messages, schema: o.schema,
        thinking: o.thinking, maxOutputTokens: o.maxOutputTokens, timeoutMs: CALL_TIMEOUT_MS, signal, sampling: plan.send,
        ...(o.formatTrial === false ? { formatTrial: false } : {}),
      });
      const record = recordOf(o, messages, at(), result.call, result, null, plan);
      rec.usage = addUsage(rec.usage, result.usage);
      if (result.costUsd === null) rec.costUnknown = true;   // a paid reply with no cost and no known price (final review C1)
      else rec.costUsd += result.costUsd;
      rec.latencyMs += result.latencyMs;
      return { result, record };
    } catch (e) {
      const error = toProviderError(e);
      tell(o, recordOf(o, messages, at(), error.call, null, error, plan));
      if (error.usage) {                                    // a reply that was still an error, billed all the same (review I2)
        rec.usage = addUsage(rec.usage, error.usage);
        if (error.costUsd === null || error.costUsd === undefined) rec.costUnknown = true;
        else rec.costUsd += error.costUsd;
      }
      if (!error.retryable || retry >= RETRY_DELAYS_MS.length) return { error };
      await o.sleep(error.retryAfterMs ?? RETRY_DELAYS_MS[retry]);
    } finally {
      done();
    }
  }
}

/**
 * One agent's conversation: a history that only grows, cut rarely and in big steps (WINDOW), so the prompt cache keeps it;
 * retries, one repair, then skip.
 */
export class AgentMind {
  private history: ChatMessage[] = [];
  private streak = 0;
  /** What the next turn opens with, until one succeeds: a new life's opening (Task 4.7), or nothing. */
  private opening = '';
  /** The system prompt it sends: the run's, replaced at a reset (Task 4.7: each life has its own). */
  private system: string;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly o: MindOptions) {
    this.sleep = o.sleep ?? defaultSleep;
    this.system = o.system;
  }

  get idleStreak(): number {
    return this.streak;
  }

  /**
   * A new life (Task 4.7, R-OF1): the history is emptied, the next turn opens with `opening` (the notebook from past lives,
   * or the news that it is empty) and, when given, `system` is the prompt sent from now on.
   */
  resetLife(opening: string, system?: string): void {
    this.history = [];
    this.streak = 0;
    this.opening = opening;
    if (system !== undefined) this.system = system;
  }

  serialize(): MindState {
    return { history: this.history.map((m) => ({ ...m })), idleStreak: this.streak, ...(this.opening ? { opening: this.opening } : {}) };
  }

  restore(s: MindState): void {
    this.history = s.history.map((m) => ({ ...m }));
    this.streak = s.idleStreak;
    this.opening = s.opening ?? '';
  }

  /**
   * One turn: sends the history and then `observation`, whole (Task 4.6), after a new life's opening while it has one
   * (Task 4.7). Only if it succeeds does the turn join the history, as `kept` (its short form, historyForm, after the same
   * opening with each of its lines cut as a past turn's are: keptText, Ruling LI P2) and the reply, and the history is cut
   * when it is over a cap; the opening is then spent. So each call's
   * messages, without its newest, are the call before's without its newest, plus that turn's short form and reply: the
   * providers' cache breakpoint on the second-to-last message reads back all but the last turn. `endOfDay`: the agent's
   * end-of-day turn (Task 2.6), which may write END_OF_DAY_OUTPUT_TOKENS (whole-branch review agents I3); its repair too.
   */
  async decide(observation: string, kept: string = observation, endOfDay = false): Promise<DecisionRecord> {
    const before = this.history;                       // what this turn builds on; changed only if it succeeds
    const opening = this.opening;
    // The allowance of the level the model really thinks at (R-I2): a model that can't switch thinking off gets Low's,
    // whichever provider serves it.
    const level = effectiveThinking(this.o.provider.id, this.o.agent.model, this.o.thinking);
    const setup: AskSetup = {
      agent: this.o.agent, provider: this.o.provider, system: this.system, schema: this.o.schema, thinking: this.o.thinking,
      maxOutputTokens: endOfDay ? END_OF_DAY_OUTPUT_TOKENS[level] : decisionTokens(level, this.o.sampling?.maxReplyTokens ?? null),
      sleep: this.sleep, onCall: this.o.onCall, now: this.o.now, ...(this.o.sampling ? { sampling: this.o.sampling } : {}),
      ...(this.o.formatTrial === false ? { formatTrial: false } : {}),
    };
    const sent = nextMessages({ history: before, idleStreak: this.streak, opening }, observation);
    const rec = await askWithRepair<Extract<ParseResult, { ok: true }>>(setup, sent, (raw) => {
      const parsed = parseDecision(raw, this.o.askMood);
      return parsed.ok ? { ok: true, value: parsed } : parsed;
    });
    const { value, ...rest } = rec;
    if (value) {
      this.history = capped([...before, { role: 'user', content: keptText(opening) + kept }, { role: 'assistant', content: rec.raw }]);
      this.opening = '';
      const idle = value.decision.actions.every((a) => a.tool === 'wait');
      this.streak = idle ? this.streak + 1 : 0;
    }
    return { ...rest, ok: value !== null, decision: value?.decision ?? null, warnings: value?.warnings ?? [], ...(opening ? { opening } : {}) };
  }
}

function toProviderError(e: unknown): ProviderError {
  if (e instanceof ProviderError) return e;
  if (isAbort(e)) return new ProviderError('timeout', 'The model took too long to answer.');
  // Anything shaped like a key is masked: the message goes into the run's files (review M3).
  return new ProviderError('bad_request', maskSecrets(e instanceof Error ? e.message : String(e)));
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
  };
}
