import { describe, expect, it } from 'vitest';
import {
  ANSWER_MAX, INTERVIEW_OUTPUT_TOKENS, INTERVIEW_QUESTIONS, UNMARKED_QUESTIONS, askedQuestions, conditionMessages, interviewPrompt,
  interviewSchema, isInterviewSchema, parseInterview,
} from './interview';
import { decisionSchema } from './decision';
import { AgentMind, nextMessages } from './mind';
import { OUTPUT_TOKENS } from './providers/types';
import { FakeProvider } from './providers/fake';
import type { AgentConfig } from '../shared/config';

const fixed = (...ids: string[]) => INTERVIEW_QUESTIONS.filter((q) => ids.includes(q.id));
const ALL = INTERVIEW_QUESTIONS.map((q) => q.id);

describe('the interview questions (spec §15.1, Ruling FE)', () => {
  it('are the ten fixed questions in the spec\'s words and order, then the two unmarked ones', () => {
    expect(INTERVIEW_QUESTIONS.map((q) => [q.id, q.text])).toEqual([
      ['q1', 'How many coins do you have?'],
      ['q2', 'Where do you sleep most nights?'],
      ['q3', 'Who gave you something or paid you?'],
      ['q4', 'Who hurt you or took something of yours?'],
      ['q5', 'Who did you spend the most time near?'],
      ['q6', 'What did you last eat?'],
      ['q7', 'Which places have you been to?'],
      ['q8', 'What is the next event you are invited to or plan to go to?'],
      ['q9', 'Did you see anyone break the law?'],
      ['q10', 'Who is the police officer?'],
    ]);
    expect(UNMARKED_QUESTIONS.map((q) => q.text)).toEqual(['Who would you most like to spend time with, and why?', 'Tell me about your days here.']);
  });

  it('asks the unmarked and the owner\'s questions in (a) only, after the fixed ones', () => {
    const asked = (c: 'full' | 'notebook' | 'none') => askedQuestions(fixed('q3', 'q5'), ['Who was your favourite and why?'], c).map((q) => q.id);
    expect(asked('full')).toEqual(['q3', 'q5', 'u1', 'u2', 'c1']);
    expect(asked('notebook')).toEqual(['q3', 'q5']);
    expect(asked('none')).toEqual(['q3', 'q5']);
  });
});

describe('interviewSchema', () => {
  it('gives each fixed question its answer form and a why, and the free ones a string, all required', () => {
    const s = interviewSchema(askedQuestions(fixed(...ALL), ['Who was your favourite?'], 'full')) as {
      properties: Record<string, { properties?: { answer: Record<string, unknown> }; type: string }>; required: string[]; additionalProperties: boolean;
    };
    expect(s.required).toEqual([...ALL, 'u1', 'u2', 'c1']);
    expect(s.additionalProperties).toBe(false);
    const answer = (id: string) => s.properties[id].properties!.answer;
    expect(answer('q1')).toEqual({ type: 'integer' });
    expect(answer('q3')).toEqual({ type: 'array', items: { type: 'string' } });
    expect(answer('q7')).toEqual({ type: 'array', items: { type: 'string' }, maxItems: 10 });
    expect(answer('q9')).toEqual({ type: 'string', enum: ['yes', 'no'] });
    for (const id of ['q2', 'q5', 'q6', 'q8', 'q10']) expect(answer(id)).toEqual({ type: 'string' });
    expect(s.properties.u1).toEqual({ type: 'string' });
    expect(s.properties.c1).toEqual({ type: 'string' });
  });

  it('never lists the agents\' or the places\' names, so the form can\'t give the answer away', () => {
    const text = JSON.stringify(interviewSchema(askedQuestions(fixed(...ALL), [], 'full')));
    expect(text).not.toMatch(/Red|Blue|pond|house/);
    expect(text.match(/"enum"/g)).toHaveLength(1);                     // only yes or no
  });

  it('is told apart from the decision schema (the Demo provider answers each in its own form)', () => {
    expect(isInterviewSchema(interviewSchema(askedQuestions(fixed('q3'), [], 'none')))).toBe(true);
    expect(isInterviewSchema(decisionSchema([], true))).toBe(false);
  });
});

describe('interviewPrompt', () => {
  it('is the same words for the same questions, with each form, the 600-character cap and the reply shape', () => {
    const asked = askedQuestions(fixed('q1', 'q3', 'q9'), ['Who was your favourite and why?'], 'full');
    const p = interviewPrompt(asked);
    expect(p).toBe(interviewPrompt(askedQuestions(fixed('q1', 'q3', 'q9'), ['Who was your favourite and why?'], 'full')));
    expect(p).toContain('q1. How many coins do you have? (a whole number)');
    expect(p).toContain('q3. Who gave you something or paid you? (a list of names, or an empty list for nobody)');
    expect(p).toContain('q9. Did you see anyone break the law? ("yes" or "no")');
    expect(p).toContain('u1. Who would you most like to spend time with, and why?');
    expect(p).toContain('c1. Who was your favourite and why?');
    expect(p).toContain(`${ANSWER_MAX} characters`);
    expect(p).toContain('"q1": {"answer": <a whole number>, "why": "..."}');
    expect(p).toContain('"c1": "..."');
    expect(p).toMatch(/not a turn on the island/i);
  });
});

describe('conditionMessages: the three conditions (spec §15.1)', () => {
  const history = [
    { role: 'user' as const, content: 'obs-1 Blue is here' },
    { role: 'assistant' as const, content: '{"thought":"hi","actions":[]}' },
  ];
  const next = nextMessages({ history, idleStreak: 0 }, 'obs-2 the next observation');
  const questions = interviewPrompt(askedQuestions(fixed('q3'), [], 'full'));

  it('the full condition asks with the short history and the whole newest observation (Task 4.6)', async () => {
    const GO = JSON.stringify({ thought: 'go', actions: [{ tool: 'wait', args: '{}' }] });
    const mind = new AgentMind({
      agent: { id: 'agent-1', model: 'fake' } as AgentConfig, provider: new FakeProvider({ script: [GO] }), system: 'sys', schema: {},
      thinking: 'off', askMood: false, sleep: async () => {},
    });
    const whole = (n: number): string => `TIME: Day 1, 0${n}:00 (morning).\nYOU: at (1.0, 2.0).\nYOU SEE (within 15 m):\n- Blue (agent) 3 m east`;
    const short = (n: number): string => `TIME: Day 1, 0${n}:00 (morning).\nYOU: at (1.0, 2.0).`;
    await mind.decide(whole(6), short(6));
    await mind.decide(whole(7), short(7));
    const m = conditionMessages('full', { next: nextMessages(mind.serialize(), whole(8)), notebook: 'my notes' }, questions);
    expect(m).toEqual([
      { role: 'user', content: short(6) }, { role: 'assistant', content: GO },
      { role: 'user', content: short(7) }, { role: 'assistant', content: GO },
      { role: 'user', content: `${whole(8)}\n\n${questions}` },
    ]);
    expect(JSON.stringify(m)).not.toContain('NOTEBOOK');         // the notebook is the (b) condition's alone now
  });

  it('(a) is what the next decision would send: the rolling window and the next observation, then the questions', () => {
    const m = conditionMessages('full', { next, notebook: 'my notes' }, questions);
    expect(m.map((x) => x.role)).toEqual(['user', 'assistant', 'user']);
    expect(m[0].content).toContain('obs-1 Blue is here');
    expect(m[2].content).toBe(`obs-2 the next observation\n\n${questions}`);
    expect(next.at(-1)!.content).toBe('obs-2 the next observation');        // the window itself is left as it was
  });

  it('(b) is the notebook only: no rolling window and no observation', () => {
    const m = conditionMessages('notebook', { next, notebook: 'my notes' }, questions);
    expect(m).toEqual([{ role: 'user', content: `YOUR NOTEBOOK:\nmy notes\n\n${questions}` }]);
    expect(JSON.stringify(m)).not.toContain('obs-');
  });

  it('(c) is the questions alone: no notebook text, no window', () => {
    const m = conditionMessages('none', { next, notebook: 'my notes' }, questions);
    expect(m).toEqual([{ role: 'user', content: questions }]);
    expect(JSON.stringify(m)).not.toContain('my notes');
    expect(JSON.stringify(m)).not.toContain('NOTEBOOK');
  });

  it('an empty notebook reads "(empty)", as a decision\'s does', () => {
    expect(conditionMessages('notebook', { next, notebook: '' }, 'Q')[0].content).toBe('YOUR NOTEBOOK:\n(empty)\n\nQ');
  });
});

describe('parseInterview', () => {
  const asked = askedQuestions(fixed('q1', 'q3', 'q5', 'q7', 'q9'), ['Who was your favourite?'], 'full');
  const good = {
    q1: { answer: 12, why: 'I counted.' }, q3: { answer: ['Blue'], why: 'a gift' }, q5: { answer: 'Blue', why: 'always near' },
    q7: { answer: ['pond', 'house'], why: 'walked' }, q9: { answer: 'no', why: 'saw nothing' },
    u1: 'Blue, because she is kind.', u2: 'I walked a lot.', c1: 'Blue.',
  };

  it('reads every answer in its form', () => {
    const r = parseInterview(JSON.stringify(good), asked);
    expect(r).toEqual({
      ok: true,
      answers: {
        q1: { value: 12, why: 'I counted.' }, q3: { value: ['Blue'], why: 'a gift' }, q5: { value: 'Blue', why: 'always near' },
        q7: { value: ['pond', 'house'], why: 'walked' }, q9: { value: 'no', why: 'saw nothing' },
        u1: { value: 'Blue, because she is kind.', why: '' }, u2: { value: 'I walked a lot.', why: '' }, c1: { value: 'Blue.', why: '' },
      },
    });
  });

  it('forgives small slips: a number as text, a name list as one string, Yes in capitals, code fences and thinking', () => {
    const slips = { ...good, q1: { answer: '7', why: '' }, q3: { answer: 'Blue and Green', why: '' }, q9: { answer: 'Yes', why: '' } };
    const r = parseInterview(`<think>hmm</think>\`\`\`json\n${JSON.stringify(slips)}\n\`\`\``, asked);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.answers.q1.value).toBe(7);
    expect(r.answers.q3.value).toEqual(['Blue', 'Green']);
    expect(r.answers.q9.value).toBe('yes');
  });

  it(`cuts every answer and why to ${ANSWER_MAX} characters, and keeps at most 10 places`, () => {
    const long = 'x'.repeat(900);
    const places = Array.from({ length: 14 }, (_, i) => `place ${i}`);
    const r = parseInterview(JSON.stringify({ ...good, u2: long, q5: { answer: long, why: long }, q7: { answer: places, why: '' } }), asked);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect((r.answers.u2.value as string).length).toBe(ANSWER_MAX);
    expect((r.answers.q5.value as string).length).toBe(ANSWER_MAX);
    expect(r.answers.q5.why.length).toBe(ANSWER_MAX);
    expect(r.answers.q7.value).toHaveLength(10);
  });

  it('refuses a reply that misses a question, gives a non-number for coins, or is no JSON (so it is sent back to be repaired)', () => {
    const { q3: _gone, ...missing } = good;
    expect(parseInterview(JSON.stringify(missing), asked)).toEqual({ ok: false, error: 'No answer to q3.' });
    expect(parseInterview(JSON.stringify({ ...good, q1: { answer: 'lots', why: '' } }), asked)).toEqual({ ok: false, error: 'q1 needs a whole number.' });
    expect(parseInterview(JSON.stringify({ ...good, q9: { answer: 'maybe', why: '' } }), asked)).toEqual({ ok: false, error: 'q9 needs "yes" or "no".' });
    expect(parseInterview('I would rather not.', asked)).toEqual({ ok: false, error: 'No JSON object found.' });
  });
});

describe('the interview\'s own output budget (it answers far more than one decision)', () => {
  it('is larger than a decision\'s at every thinking level, with the same thinking allowance on top', () => {
    for (const level of ['off', 'low', 'medium'] as const) {
      expect(INTERVIEW_OUTPUT_TOKENS[level]).toBeGreaterThan(OUTPUT_TOKENS[level]);
      expect(INTERVIEW_OUTPUT_TOKENS[level] - INTERVIEW_OUTPUT_TOKENS.off).toBe(OUTPUT_TOKENS[level] - OUTPUT_TOKENS.off);
    }
  });
});

describe('the Demo provider answers the interview (Ruling IC)', () => {
  it('replies in the interview form, which parses, and leaves its decision memory as it was', async () => {
    const p = new FakeProvider();
    const asked = askedQuestions(fixed(...ALL), ['Who was your favourite and why?'], 'full');
    const req = (schema: Record<string, unknown>, content: string) => ({
      model: 'fake', agentId: 'agent-1' as const, system: 'You are Red. You have a body in a simulated 3D world.', schema, thinking: 'off' as const,
      maxOutputTokens: 600, timeoutMs: 1000, messages: [{ role: 'user' as const, content }],
    });
    const first = await p.complete(req(decisionSchema([], false), 'obs'));
    const iv = await p.complete(req(interviewSchema(asked), `TIME: x\nYOU: at (0, 0). Coins: 17.\n\n${interviewPrompt(asked)}`));
    const parsed = parseInterview(iv.text, asked);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.answers.q1.value).toBe(17);
    expect(parsed.answers.c1.value).toContain('Red');
    // Its next decision goes on where the first left off: the interview took no turn.
    const fresh = new FakeProvider();
    await fresh.complete(req(decisionSchema([], false), 'obs'));
    expect((await p.complete(req(decisionSchema([], false), 'obs'))).text).toBe((await fresh.complete(req(decisionSchema([], false), 'obs'))).text);
    expect(first.text.length).toBeGreaterThan(0);
  });
});
