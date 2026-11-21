import type { AnswerFormat, Usage } from './agentTypes';
import type { SamplingNote } from './sampling';

/** A sampling setting as sent: its value, or "provider default" when the request didn't send it (Line A1). */
export type SamplingValue = number | 'provider default';
/**
 * The sampling settings a request sent (Line A1): each one's value, or "provider default" when it sent none (as with no
 * setting asked for; AIsland never sends top_k). `notes` (R-C1): each setting the run asked for that this request didn't
 * send, or sent with no way to know it was used, and why; absent when there are none.
 */
export interface Sampling { temperature: SamplingValue; topP: SamplingValue; topK: SamplingValue; seed: SamplingValue; maxTokens: number | null; notes?: SamplingNote[] }

/**
 * One call to a model, as the mind made it (Line A1): one network try of one question. A question is tried until it
 * answers or fails for good (`retry` counts the network retries of one ask), and a reply that can't be read is sent back
 * once to be repaired (`repair` 1). `attempt` counts every try of the question, from 1. Written to the run's calls.jsonl
 * with what it was for (see CallLine); never read by the run, never shown to a model.
 */
export interface CallRecord {
  attempt: number; repair: number; retry: number;
  /** Wall-clock times the call was sent and came back or failed (ISO 8601, UTC), and the time between (ms). */
  startedAt: string; endedAt: string; latencyMs: number;
  /** The provider and the model id asked for; the model id the provider says it served, and OpenRouter's upstream host. */
  provider: string; model: string; servedModel: string | null; upstreamProvider: string | null; responseId: string | null;
  finishReason: string | null; sampling: Sampling;
  /** Tokens and cost of this call alone (null when it failed); costUsd null when it came back with no cost and no known price. */
  usage: Usage | null; costUsd: number | null; format: AnswerFormat | null;
  /** The reply's text as it came, before any repair; why it couldn't be read (it was then sent back); its thinking; a refusal. */
  text: string | null; parseError: string | null; reasoning: string | null; refusal: string | null;
  /** Why the call failed: its message as the run shows it, its kind, and whether it was tried again. */
  error: string | null; errorKind: string | null; retryable: boolean | null;
  /**
   * What was sent: the provider's own request body (`wire`: never its headers, so never a key), or, for a provider that
   * keeps none (the Demo model), what the app asked it (`app`). `httpRequests`: how many the adapter sent for it (format
   * step-downs), null when unknown. `response`: the reply as it came (or an error's body), null with none.
   */
  request: unknown; requestForm: 'wire' | 'app'; httpRequests: number | null; response: unknown;
  /** Why this try went on without the answer schema, only on the try that stepped down from it (Task 1.11). */
  formatRefused?: string;
}

/**
 * What a call was for: a decision, a memory-check question (with its condition), a thinking back (runs from before Stage 2
 * Task 2.6) or an end-of-day turn (Task 2.6: a decision too, asked as the agent fell asleep at night).
 */
export type CallPurpose = 'decision' | 'interview' | 'think_back' | 'end_of_day';

/**
 * One line of calls.jsonl (Line A1). `call`: one model call, with whose it was (`agentId`), what for, the run time it
 * belongs to (`t`: a decision's turn time, which its `decision` event has too; the run time when asked otherwise) and the
 * life. `blob`: a long text (or large object), once, by its sha256; a call line holds `{"$blob": sha256}` in its place (see
 * run/calls.ts).
 */
export type CallLine =
  | ({ kind: 'call'; t: number; agentId: string; purpose: CallPurpose; life: number; condition?: string } & CallRecord)
  | { kind: 'blob'; sha256: string; text: string }
  /** A large object or list (the answer schema), once, by the sha256 of its JSON, named {"$blobJson": sha256}; it may name text blobs in turn. */
  | { kind: 'blob'; sha256: string; json: unknown };
