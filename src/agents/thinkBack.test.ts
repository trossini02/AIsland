import { describe, expect, it } from 'vitest';
import type { MemoryRecord } from './memory';
import { FakeProvider } from './providers/fake';
import { ProviderError } from './providers/types';
import {
  THINK_BACK, isThinkBackSchema, parseThoughts, thinkBack, thinkBackPrompt, thinkBackSchema, thoughtLines,
} from './thinkBack';

// Task 8.0h (spec §15.3, Ruling FH): once per island day each agent looks back over its last 100 memories, and writes up
// to 3 questions and up to 5 insights, each citing memory numbers.

const rec = (n: number, text: string, t = n * 10): MemoryRecord => ({ n, t, text, importance: 2, lastRecalled: t });
const label = (t: number): string => `Day 1, 09:${String(t / 10).padStart(2, '0')}`;
const SHOWN = [3, 4, 5];

describe('the thinking-back question', () => {
  it('shows the memories numbered, with when each was, and asks in the same words every time', () => {
    const p = thinkBackPrompt([rec(3, 'Blue gave you berries'), rec(4, 'go_to: You arrived at the pond.')], label);
    expect(THINK_BACK).toEqual({ memories: 100, questions: 3, insights: 5, insightChars: 200 });
    expect(p).toContain('3. Day 1, 09:03: Blue gave you berries\n4. Day 1, 09:04: go_to: You arrived at the pond.');
    expect(p.startsWith('THINKING BACK: This is not a turn on the island.')).toBe(true);
    expect(p).toContain('up to 3 questions');
    expect(p).toContain('up to 5 insights');
    expect(p).toContain('{"questions": ["..."], "insights": [{"text": "...", "cites": [1, 2]}]}');
    expect(thinkBackPrompt([rec(3, 'x')], label)).toBe(thinkBackPrompt([rec(3, 'x')], label));
  });

  it('holds the reply to a schema of at most 3 questions and 5 insights, each with its citations', () => {
    const s = thinkBackSchema() as any;
    expect(s.required).toEqual(['questions', 'insights']);
    expect(s.properties.questions).toMatchObject({ type: 'array', maxItems: 3, items: { type: 'string' } });
    expect(s.properties.insights).toMatchObject({
      type: 'array', maxItems: 5,
      items: { type: 'object', required: ['text', 'cites'], additionalProperties: false, properties: { text: { type: 'string' }, cites: { type: 'array', items: { type: 'integer' } } } },
    });
    expect(isThinkBackSchema(s)).toBe(true);
    expect(isThinkBackSchema({ type: 'object', properties: { thought: {}, actions: {} } })).toBe(false);
  });
});

describe('parseThoughts and the citation check', () => {
  it('keeps at most 3 questions and 5 insights, each cut to 200 characters, and marks every citation that was not shown', () => {
    const raw = JSON.stringify({
      questions: ['Why?', 'Who?', 'Where?', 'When?'],
      insights: [
        { text: 'Blue is kind to me.', cites: [3, 4] },
        { text: 'x'.repeat(250), cites: ['5', 7] },
        { text: 'I like the pond.', cites: [] },
        { text: 'Four.', cites: [99, 3.5, 'nine'] },
        { text: 'Five.', cites: [5] },
        { text: 'Six.', cites: [5] },
      ],
    });
    const r = parseThoughts(raw, SHOWN);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.questions).toEqual(['Why?', 'Who?', 'Where?']);
    expect(r.value.insights.map((i) => [i.text.length, i.cites, i.invalid])).toEqual([
      [19, [3, 4], []],
      [200, [5, 7], [7]],                     // a citation that doesn't exist is kept, and marked
      [16, [], []],
      [5, [99], [99]],                        // what is no whole number is no citation
      [5, [5], []],
    ]);
  });

  it('sends back for a repair a reply that is not JSON or not in the form, saying what is wrong', () => {
    expect(parseThoughts('I thought about my day.', SHOWN)).toEqual({ ok: false, error: 'No JSON object found.' });
    expect(parseThoughts('{"questions": [], "insights": "many"}', SHOWN)).toEqual({ ok: false, error: 'insights must be a list.' });
    expect(parseThoughts('{"insights": []}', SHOWN)).toEqual({ ok: false, error: 'questions must be a list.' });
    expect(parseThoughts('{"questions": [], "insights": [{"cites": [3]}]}', SHOWN)).toEqual({ ok: false, error: 'Insight 1 needs "text".' });
    expect(parseThoughts('{"questions": [], "insights": [{"text": "Hi."}]}', SHOWN)).toEqual({ ok: false, error: 'Insight 1 needs "cites", a list of memory numbers.' });
  });

  it('cleans the model\'s words with the shared cleaner: one line, no control characters, double quotes made single', () => {
    const raw = JSON.stringify({ questions: ['Why\u0007\nme?'], insights: [{ text: '  Blue is\nkind,  "really"\u0000 ', cites: [3] }] });
    const r = parseThoughts(raw, SHOWN);
    expect(r.ok && r.value).toEqual({ questions: ['Why me?'], insights: [{ text: "Blue is kind, 'really'", cites: [3], invalid: [] }] });
  });

  it('writes the insights onto the Thoughts page with the day and their citations', () => {
    expect(thoughtLines(2, [{ text: 'Blue is kind.', cites: [3, 4], invalid: [] }, { text: 'Rest more.', cites: [], invalid: [] }]))
      .toEqual(['Day 2: Blue is kind. (memories 3, 4)', 'Day 2: Rest more.']);
  });

  it('drops an insight with no words and a citation given twice; a Thoughts line names at most 10 memories (agents-shared M3)', () => {
    const raw = JSON.stringify({ questions: [], insights: [{ text: '  \u0007 ', cites: [3] }, { text: 'Blue helps.', cites: [3, 3, 4, '4'] }] });
    const r = parseThoughts(raw, SHOWN);
    expect(r.ok && r.value.insights).toEqual([{ text: 'Blue helps.', cites: [3, 4], invalid: [] }]);
    const many = Array.from({ length: 40 }, (_, i) => i + 1);
    expect(thoughtLines(3, [{ text: 'A lot happened.', cites: many, invalid: [] }])).toEqual(['Day 3: A lot happened. (memories 1, 2, 3, 4, 5, 6, 7, 8, 9, 10)']);
  });
});

describe('thinkBack: one call, on the decisions\' path', () => {
  const setup = (provider: FakeProvider) => ({
    agent: { id: 'agent-1' as const, model: 'fake' }, provider, system: 'You are Red. You have a body', thinking: 'off' as const, sleep: async () => {},
  });

  it('asks once with the agent\'s own system prompt and its last memories, and reads the reply', async () => {
    const reply = JSON.stringify({ questions: ['What now?'], insights: [{ text: 'The pond is good.', cites: [4, 8] }] });
    const p = new FakeProvider({ script: [reply], costUsd: 0.01 });
    const r = await thinkBack(setup(p), [rec(3, 'a'), rec(4, 'b'), rec(5, 'c')], label);
    expect(p.calls).toHaveLength(1);
    expect(p.calls[0].system).toBe('You are Red. You have a body');
    expect(p.calls[0].messages).toEqual([{ role: 'user', content: thinkBackPrompt([rec(3, 'a'), rec(4, 'b'), rec(5, 'c')], label) }]);
    expect(isThinkBackSchema(p.calls[0].schema)).toBe(true);
    expect(r.shown).toEqual([3, 4, 5]);
    expect(r.value?.insights).toEqual([{ text: 'The pond is good.', cites: [4, 8], invalid: [8] }]);
    expect(r.costUsd).toBeCloseTo(0.01, 12);
  });

  it('shows only the last 100 memories', async () => {
    const p = new FakeProvider({ script: ['{"questions": [], "insights": []}'] });
    const many = Array.from({ length: 130 }, (_, i) => rec(i + 1, `m${i + 1}`));
    const r = await thinkBack(setup(p), many, label);
    expect(r.shown).toEqual(Array.from({ length: 100 }, (_, i) => i + 31));
    expect(p.calls[0].messages[0].content).not.toContain('\n30. ');
  });

  it('a failure, a credits or key one too, is an error to log and skip: it never throws', async () => {
    for (const kind of ['bad_request', 'credits', 'auth'] as const) {
      const p = new FakeProvider({ failWith: [new ProviderError(kind, `It failed (${kind}).`)] });
      const r = await thinkBack(setup(p), [rec(3, 'a')], label);
      expect(r.value).toBeNull();
      expect(r.error).toBe(`It failed (${kind}).`);
    }
    const unreadable = new FakeProvider({ script: ['no', 'still no'] });
    const r = await thinkBack(setup(unreadable), [rec(3, 'a')], label);
    expect(unreadable.calls).toHaveLength(2);                // sent back once to be repaired, as a decision is
    expect(r.value).toBeNull();
    expect(r.skipped).toBe(true);
  });

  it('the Demo provider answers it in its own form, citing what it was shown', async () => {
    const p = new FakeProvider();
    const r = await thinkBack(setup(p), [rec(3, 'a'), rec(4, 'b')], label);
    expect(r.error).toBeNull();
    expect(r.value!.insights.length).toBeGreaterThan(0);
    expect(r.value!.insights.flatMap((i) => i.invalid)).toEqual([]);
  });
});
