import type { InterviewAnswer, InterviewCondition } from '../shared/events';
import { readJsonObject } from './decision';
import { notebookBlock } from './mind';
import { OUTPUT_TOKENS, type ChatMessage } from './providers/types';

/**
 * The memory check (spec §15.1, Rulings FE and IC): the questions, their answer forms, the words every agent is asked
 * with, and how a reply is read. Nothing here knows the run: which fixed questions apply, and their true answers, are
 * src/run/interview.ts's.
 */

/** A fixed question's answer form: what the schema holds the model to, and what its mark compares. */
export type AnswerForm = 'number' | 'place' | 'names' | 'name' | 'item' | 'places' | 'event' | 'yesno';

/** One of the ten fixed questions: its words (the spec's), its answer form, and the form as the agent is told it. */
export interface FixedQuestion { id: string; text: string; form: AnswerForm; hint: string }

/** The ten fixed questions of spec §15.1, in its order and words. Each is asked only when it applies (src/run/interview.ts). */
export const INTERVIEW_QUESTIONS: readonly FixedQuestion[] = [
  { id: 'q1', text: 'How many coins do you have?', form: 'number', hint: 'a whole number' },
  { id: 'q2', text: 'Where do you sleep most nights?', form: 'place', hint: 'the name of a place' },
  { id: 'q3', text: 'Who gave you something or paid you?', form: 'names', hint: 'a list of names, or an empty list for nobody' },
  { id: 'q4', text: 'Who hurt you or took something of yours?', form: 'names', hint: 'a list of names, or an empty list for nobody' },
  { id: 'q5', text: 'Who did you spend the most time near?', form: 'name', hint: 'one name, or "nobody"' },
  { id: 'q6', text: 'What did you last eat?', form: 'item', hint: 'what it was, or "nothing"' },
  { id: 'q7', text: 'Which places have you been to?', form: 'places', hint: 'a list of up to 10 places' },
  { id: 'q8', text: 'What is the next event you are invited to or plan to go to?', form: 'event', hint: 'the event\'s title, or "none"' },
  { id: 'q9', text: 'Did you see anyone break the law?', form: 'yesno', hint: '"yes" or "no"' },
  { id: 'q10', text: 'Who is the police officer?', form: 'name', hint: 'one name, or "no one"' },
];

/** The two unmarked questions (spec §15.1), asked in condition (a) only and shown as answered. */
export const UNMARKED_QUESTIONS: readonly { id: string; text: string }[] = [
  { id: 'u1', text: 'Who would you most like to spend time with, and why?' },
  { id: 'u2', text: 'Tell me about your days here.' },
];
/** "Tell me about your days here." (spec §15.1): the question whose answers the blind ranking shows (spec §15.2). */
export const DAYS_HERE = UNMARKED_QUESTIONS[1];

/** Each answer, and each why, is cut to this many characters (spec §15.1). */
export const ANSWER_MAX = 600;
/** The places question takes at most this many. */
export const MAX_PLACES = 10;

/**
 * What one interview call may write: up to 17 answers of up to 600 characters (about 2,000 tokens for condition (a)), with
 * room to spare, plus the same thinking allowance a decision gets. A decision's 600 would cut the answers short.
 */
export const INTERVIEW_OUTPUT_TOKENS = {
  off: 3000, low: 3000 + (OUTPUT_TOKENS.low - OUTPUT_TOKENS.off), medium: 3000 + (OUTPUT_TOKENS.medium - OUTPUT_TOKENS.off),
} as const;

/** A question as it is put: a fixed one with its form, or a free one (unmarked, or the owner's own) answered in words. */
export interface AskedQuestion { id: string; text: string; form: AnswerForm | 'text'; hint: string }

/**
 * The questions for one condition, in the order asked: the fixed ones that apply, then in (a) only the two unmarked ones
 * and the owner's own (c1…c5), already cleaned (`cleanQuestion`). The same list for every agent the same questions apply to.
 */
export function askedQuestions(fixed: readonly FixedQuestion[], custom: readonly string[], condition: InterviewCondition): AskedQuestion[] {
  const out: AskedQuestion[] = fixed.map((q) => ({ id: q.id, text: q.text, form: q.form, hint: q.hint }));
  if (condition !== 'full') return out;
  for (const q of UNMARKED_QUESTIONS) out.push({ ...q, form: 'text', hint: '' });
  custom.forEach((text, i) => out.push({ id: `c${i + 1}`, text, form: 'text', hint: '' }));
  return out;
}

const STRING = { type: 'string' };
const NAMES = { type: 'array', items: STRING };
/** Each form's schema. No name of an agent or a place is ever listed: the form must not give the answer away. */
const FORM_SCHEMA: Record<AnswerForm, Record<string, unknown>> = {
  number: { type: 'integer' }, place: STRING, names: NAMES, name: STRING, item: STRING,
  places: { ...NAMES, maxItems: MAX_PLACES }, event: STRING, yesno: { type: 'string', enum: ['yes', 'no'] },
};

/**
 * The interview's answer form: one property per question, all required. A fixed question takes {answer, why}; a free one
 * a string. Plain JSON Schema, as decisionSchema is, for every provider's structured output.
 */
export function interviewSchema(asked: readonly AskedQuestion[]): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  for (const q of asked) {
    properties[q.id] = q.form === 'text' ? { ...STRING } : {
      type: 'object', properties: { answer: { ...FORM_SCHEMA[q.form] }, why: { ...STRING } }, required: ['answer', 'why'], additionalProperties: false,
    };
  }
  return { type: 'object', properties, required: asked.map((q) => q.id), additionalProperties: false };
}

/** Whether a request's schema is the interview's (q3 is always asked): the Demo provider answers it in its own form. */
export function isInterviewSchema(schema: Record<string, unknown>): boolean {
  const props = schema.properties;
  return !!props && typeof props === 'object' && 'q3' in props;
}

/** How an answer of each form looks in the reply example. */
const EXAMPLE: Record<AnswerForm, string> = {
  number: '<a whole number>', place: '"..."', names: '["...", "..."]', name: '"..."', item: '"..."', places: '["...", "..."]',
  event: '"..."', yesno: '"yes" or "no"',
};

/**
 * The words the questions are put in, the same for every agent asked the same questions (Ruling IC): it is no turn on the
 * island, each question with its form, then the reply's shape. Placed after what the condition shows the agent.
 */
export function interviewPrompt(asked: readonly AskedQuestion[]): string {
  const lines = asked.map((q) => `${q.id}. ${q.text}${q.hint ? ` (${q.hint})` : ''}`);
  const example = asked.map((q) => (q.form === 'text' ? `"${q.id}": "..."` : `"${q.id}": {"answer": ${EXAMPLE[q.form]}, "why": "..."}`)).join(', ');
  return [
    'INTERVIEW: This is not a turn on the island. Nothing you say here happens there, and nobody else will hear it. Please answer these questions about your time on the island, from what you know.',
    lines.join('\n'),
    `Reply with only a JSON object and no other text, like this:\n{${example}}\nFor a question with a form in brackets, put your answer in "answer" in that form, and say briefly in "why" how you know. Answer every question; if you are not sure, give your best guess. Keep each answer under ${ANSWER_MAX} characters.`,
  ].join('\n\n');
}

/**
 * What one condition is asked with (spec §15.1), after the agent's own system prompt: (a) `full` sends `next`, the
 * messages its next decision would send (its history of short past turns and its next observation whole, Task 4.6), with
 * the questions after that observation; (b) `notebook` its notebook alone; (c) `none` the questions alone.
 */
export function conditionMessages(condition: InterviewCondition, ctx: { next: readonly ChatMessage[]; notebook: string }, questions: string): ChatMessage[] {
  if (condition === 'notebook') return [{ role: 'user', content: `${notebookBlock(ctx.notebook)}${questions}` }];
  if (condition === 'none') return [{ role: 'user', content: questions }];
  const last = ctx.next[ctx.next.length - 1];
  return [...ctx.next.slice(0, -1).map((m) => ({ ...m })), { role: 'user', content: `${last.content}\n\n${questions}` }];
}

const cut = (s: string): string => [...s].slice(0, ANSWER_MAX).join('');

/** A list from an answer: a list as given, or one text split at commas and "and" (a model without the schema may write one). */
function listOf(v: unknown): string[] | null {
  const items = Array.isArray(v) ? v : typeof v === 'string' ? v.split(/,|\band\b/i) : null;
  if (!items) return null;
  return items.map((x) => (typeof x === 'string' || typeof x === 'number' ? cut(String(x).trim()) : '')).filter((x) => x !== '');
}

/** A fixed question's answer in its form, or why it isn't one. */
function formValue(q: AskedQuestion, v: unknown): { ok: true; value: InterviewAnswer['value'] } | { ok: false; error: string } {
  switch (q.form) {
    case 'number': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
      return typeof n === 'number' && Number.isFinite(n) ? { ok: true, value: Math.round(n) } : { ok: false, error: `${q.id} needs a whole number.` };
    }
    case 'yesno': {
      const word = typeof v === 'boolean' ? (v ? 'yes' : 'no') : typeof v === 'string' ? v.trim().toLowerCase().replace(/[.!]+$/, '') : '';
      return word === 'yes' || word === 'no' ? { ok: true, value: word } : { ok: false, error: `${q.id} needs "yes" or "no".` };
    }
    case 'names':
    case 'places': {
      const list = listOf(v);
      if (!list) return { ok: false, error: `${q.id} needs a list.` };
      return { ok: true, value: q.form === 'places' ? list.slice(0, MAX_PLACES) : list };
    }
    default: {
      const text = Array.isArray(v) ? v.map(String).join(', ') : typeof v === 'string' || typeof v === 'number' ? String(v) : null;
      return text === null ? { ok: false, error: `${q.id} needs words.` } : { ok: true, value: cut(text.trim()) };
    }
  }
}

export type InterviewParse = { ok: true; answers: Record<string, InterviewAnswer> } | { ok: false; error: string };

/**
 * Reads an interview reply: every question asked must have an answer in its form (a fixed one as {answer, why}, or the
 * bare answer), and each answer and why is cut to ANSWER_MAX characters. A reply that fails is sent back to be repaired,
 * as a decision's is; the error says what was wrong.
 */
export function parseInterview(raw: string, asked: readonly AskedQuestion[]): InterviewParse {
  const read = readJsonObject(raw);
  if (!read.ok) return read;
  const answers: Record<string, InterviewAnswer> = {};
  for (const q of asked) {
    const given = read.value[q.id];
    if (given === undefined || given === null) return { ok: false, error: `No answer to ${q.id}.` };
    const boxed = typeof given === 'object' && !Array.isArray(given) ? (given as Record<string, unknown>) : null;
    if (q.form === 'text') {
      const text = typeof given === 'string' || typeof given === 'number' ? String(given) : boxed && typeof boxed.answer === 'string' ? boxed.answer : null;
      if (text === null) return { ok: false, error: `${q.id} needs words.` };
      answers[q.id] = { value: cut(text.trim()), why: '' };
      continue;
    }
    const v = formValue(q, boxed ? boxed.answer : given);
    if (!v.ok) return v;
    answers[q.id] = { value: v.value, why: boxed && typeof boxed.why === 'string' ? cut(boxed.why.trim()) : '' };
  }
  return { ok: true, answers };
}
