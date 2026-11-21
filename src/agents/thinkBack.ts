import type { AgentConfig, RunConfig } from '../shared/config';
import type { ThoughtInsight } from '../shared/events';
import { cleanText } from '../shared/text';
import { readJsonObject } from './decision';
import type { MemoryRecord } from './memory';
import type { CallRecord } from '../shared/calls';
import { askWithRepair, type AskRecord, type Parsed } from './mind';
import { OUTPUT_TOKENS, type Provider } from './providers/types';

/**
 * Thinking back (spec §15.3, Task 8.0h, Ruling FH): once per island day, as an agent falls asleep (or at island midnight
 * when sleep is off), it is shown its last 100 numbered memories and writes up to 3 questions and up to 5 insights, each
 * citing memory numbers. Its insights go onto the private Thoughts page of its notebook. One stateless call on the
 * decisions' retry and repair path, with the agent's own system prompt; nothing goes into its mind's history.
 *
 * RETIRED (Stage 2 Task 2.6, Ruling LG): no new run asks it (`withoutThinkingBack`; the end-of-day turn took its place),
 * so `thinkBack`, `thinkBackPrompt`, `THINK_BACK_OUTPUT_TOKENS`, `parseThoughts` and `thoughtLines` have no caller outside
 * their tests (whole-branch review agents M1). They stay as the record of what older runs were asked, whose think_back
 * events the report and the Thoughts page still read; `isThinkBackSchema` keeps the Demo agents answering such a call.
 */

export const THINK_BACK = Object.freeze({ memories: 100, questions: 3, insights: 5, insightChars: 200 });

/** What one thinking back may write: 3 questions and 5 insights with their numbers, with room to spare, plus thinking. */
export const THINK_BACK_OUTPUT_TOKENS = {
  off: 1500, low: 1500 + (OUTPUT_TOKENS.low - OUTPUT_TOKENS.off), medium: 1500 + (OUTPUT_TOKENS.medium - OUTPUT_TOKENS.off),
} as const;

/** What a thinking back holds once read: its questions, and its insights with their citations checked. */
export interface Thoughts { questions: string[]; insights: ThoughtInsight[] }

/**
 * The words it is asked in, the same for every agent and every night: no turn on the island, its memories numbered with
 * when each was, then the reply's shape. `label` gives an island time in words ("Day 1, 09:20").
 */
export function thinkBackPrompt(records: readonly MemoryRecord[], label: (t: number) => string): string {
  return [
    'THINKING BACK: This is not a turn on the island. Nothing you write here happens there, and nobody else will read it. Your day is over: look back over what you remember.',
    `YOUR LAST MEMORIES, numbered:\n${records.map((r) => `${r.n}. ${label(r.t)}: ${r.text}`).join('\n')}`,
    `First write up to ${THINK_BACK.questions} questions these memories raise that matter most to you. Then write up to ${THINK_BACK.insights} insights: what you have learned or now think, each in at most ${THINK_BACK.insightChars} characters, with the numbers of the memories it comes from in "cites".`,
    'Reply with only a JSON object and no other text, like this:\n{"questions": ["..."], "insights": [{"text": "...", "cites": [1, 2]}]}',
  ].join('\n\n');
}

/** The answer form: at most 3 questions and 5 insights, each insight its words and the numbers it cites. Plain JSON Schema. */
export function thinkBackSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      questions: { type: 'array', maxItems: THINK_BACK.questions, items: { type: 'string' } },
      insights: {
        type: 'array', maxItems: THINK_BACK.insights,
        items: {
          type: 'object', properties: { text: { type: 'string' }, cites: { type: 'array', items: { type: 'integer' } } },
          required: ['text', 'cites'], additionalProperties: false,
        },
      },
    },
    required: ['questions', 'insights'], additionalProperties: false,
  };
}

/** Whether a request's schema is thinking back's: the Demo provider answers it in its own form. */
export function isThinkBackSchema(schema: Record<string, unknown>): boolean {
  const props = schema.properties;
  return !!props && typeof props === 'object' && 'insights' in props && 'questions' in props;
}

/** The model's words as kept: through the shared cleaner (one line, no control characters, " made '), cut to `n`. */
const cut = (s: string, n: number): string => cleanText(s, n);
/** The most citations one Thoughts line names. */
const LINE_CITES = 10;

/** A citation as given: a whole number (a number in words is none). */
function citation(c: unknown): number | null {
  const n = typeof c === 'number' ? c : typeof c === 'string' && c.trim() !== '' ? Number(c) : NaN;
  return Number.isInteger(n) ? n : null;
}

/**
 * Reads a reply: at most 3 questions and 5 insights (the rest dropped), each cut to 200 characters. A citation of a number
 * it was not shown is kept and marked `invalid` (the report counts it, spec §15.3). A reply not in the form is sent back
 * to be repaired, as a decision's is; the error says what is wrong.
 */
export function parseThoughts(raw: string, shown: readonly number[]): Parsed<Thoughts> {
  const read = readJsonObject(raw);
  if (!read.ok) return read;
  const { questions, insights } = read.value;
  if (!Array.isArray(questions)) return { ok: false, error: 'questions must be a list.' };
  if (!Array.isArray(insights)) return { ok: false, error: 'insights must be a list.' };
  const out: ThoughtInsight[] = [];
  for (const [i, raw] of insights.slice(0, THINK_BACK.insights).entries()) {
    const box = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
    if (!box || typeof box.text !== 'string') return { ok: false, error: `Insight ${i + 1} needs "text".` };
    if (!Array.isArray(box.cites)) return { ok: false, error: `Insight ${i + 1} needs "cites", a list of memory numbers.` };
    // A memory cited twice is cited once, and an insight with no words isn't one (agents-shared M3).
    const cites = [...new Set(box.cites.map(citation).filter((n): n is number => n !== null))];
    const text = cut(box.text, THINK_BACK.insightChars);
    if (text !== '') out.push({ text, cites, invalid: cites.filter((n) => !shown.includes(n)) });
  }
  const asked = questions.filter((q): q is string => typeof q === 'string').map((q) => cut(q, THINK_BACK.insightChars)).filter((q) => q !== '')
    .slice(0, THINK_BACK.questions);
  return { ok: true, value: { questions: asked, insights: out } };
}

/**
 * The insights as lines of the Thoughts page: "Day 2: Blue is kind. (memories 3, 4)". A line names its first
 * LINE_CITES citations only, so one reply citing many memories can't fill the page (agents-shared M3); the event keeps them all.
 */
export function thoughtLines(day: number, insights: readonly ThoughtInsight[]): string[] {
  return insights.map((i) => `Day ${day}: ${i.text}${i.cites.length ? ` (memories ${i.cites.slice(0, LINE_CITES).join(', ')})` : ''}`);
}

/** Whose thinking back it is, and what it is asked with: its provider and its own system prompt, and the run's thinking. */
export interface ThinkBackSetup {
  agent: Pick<AgentConfig, 'id' | 'model'>; provider: Provider; system: string; thinking: RunConfig['thinking']; sleep: (ms: number) => Promise<void>;
  /** Hears each model call as it settles (Line A1), for the run's call log. */
  onCall?: (c: CallRecord) => void;
}

/** One thinking back as it went: the reply as read (null without one), what it took, and the memory numbers it was shown. */
export interface ThinkBackRecord extends AskRecord<Thoughts> { shown: number[] }

/**
 * Asks once, with the agent's last THINK_BACK.memories memories (oldest first). Never throws: any failure, a credits or key
 * one too, comes back as `error` with no value, for the run to log and skip.
 */
export async function thinkBack(o: ThinkBackSetup, records: readonly MemoryRecord[], label: (t: number) => string): Promise<ThinkBackRecord> {
  const shownRecords = records.slice(-THINK_BACK.memories);
  const shown = shownRecords.map((r) => r.n);
  const rec = await askWithRepair<Thoughts>(
    { ...o, schema: thinkBackSchema(), maxOutputTokens: THINK_BACK_OUTPUT_TOKENS[o.thinking] },
    [{ role: 'user', content: thinkBackPrompt(shownRecords, label) }],
    (raw) => parseThoughts(raw, shown),
  );
  return { ...rec, shown };
}
