import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { CallEntry } from './calls';
import { WINDOW } from '../agents/mind';
import { OLLAMA_NUM_CTX } from '../agents/providers/ollama';
import { OUTPUT_TOKENS } from '../agents/providers/types';
import { END_OF_DAY_OUTPUT_TOKENS } from '../agents/endOfDay';
import {
  CACHE_TTL_S, GEMMA, LARGEST_NEWEST_MEASURED, REAL_REPLY_TOKENS, allOnConfig, callSizes, estimateFigures, expireCache, steadyState,
  summarize, tokensAs, toolText, tokensOf,
} from './promptSize';

/** Task 4.1: what each call sends and what the cache would have kept (a proxy), measured from calls.jsonl. */
type Msg = { role: 'user' | 'assistant'; content: string };
const u = (n: number, ch = 'u'): Msg => ({ role: 'user', content: ch.repeat(n) });
const a = (n: number, ch = 'a'): Msg => ({ role: 'assistant', content: ch.repeat(n) });

function call(t: number, messages: Msg[], o: Partial<{ system: string; schema: unknown; purpose: CallEntry['purpose']; attempt: number; repair: number; form: 'app' | 'wire'; agentId: string }> = {}): CallEntry {
  return {
    kind: 'call', t, agentId: o.agentId ?? 'agent-1', purpose: o.purpose ?? 'decision', life: 1,
    attempt: o.attempt ?? 1, repair: o.repair ?? 0, retry: 0, startedAt: '', endedAt: '', latencyMs: 0,
    provider: 'fake', model: 'fake', servedModel: null, upstreamProvider: null, responseId: null, finishReason: null,
    sampling: {} as CallEntry['sampling'], usage: null, costUsd: null, format: null, text: null, parseError: null, reasoning: null,
    refusal: null, error: null, errorKind: null, retryable: null,
    request: { model: 'fake', system: o.system ?? 'S'.repeat(100), messages, schema: o.schema ?? { type: 'object' } },
    requestForm: o.form ?? 'app', httpRequests: null, response: null,
  } as CallEntry;
}

describe('promptSize', () => {
  it('splits a request into system, history and newest', () => {
    const [s] = callSizes([call(1, [u(50), a(20), u(30)])]);
    expect(s).toMatchObject({ systemChars: 100, historyChars: 70, historyTurns: 1, replyChars: 20, newestChars: 30 });
    expect(s.schemaChars).toBe(JSON.stringify({ type: 'object' }).length);
  });

  it('the cache proxy reads what the last call cached and writes the rest', () => {
    const m1 = [u(50, 'x'), a(20, 'y'), u(30, 'z')];
    const m2 = [...m1, a(25, 'p'), u(40, 'q')];
    const [, s2] = callSizes([call(1, m1), call(2, m2)]);
    // Call 1's prefix was its messages up to the second-to-last: [u50, a20]. Call 2 sends them again, then more.
    expect(s2.readChars).toBe(100 + 50 + 20);
    expect(s2.writeChars).toBe(30 + 25);
    expect(s2.freshChars).toBe(40);
  });

  it('the first call is all write', () => {
    const [s] = callSizes([call(1, [u(50), a(20), u(30)])]);
    expect(s).toMatchObject({ readChars: 0, writeChars: 100 + 70, freshChars: 30 });
  });

  it('a cut history is written again', () => {
    const m1 = [u(50, 'x'), a(20, 'y'), u(30, 'z')];
    const m2 = [...m1, a(25, 'p'), u(40, 'q')];
    const m3 = [m2[2], m2[3], m2[4], a(10), u(5)];
    const s3 = callSizes([call(1, m1), call(2, m2), call(3, m3)])[2];
    expect(s3.readChars).toBe(100);
  });

  it('a changed system or schema is a full write', () => {
    const m = [u(50), a(20), u(30)];
    const m2 = [...m, a(5), u(5)];
    expect(callSizes([call(1, m), call(2, m2, { schema: { type: 'array' } })])[1].readChars).toBe(0);
    expect(callSizes([call(1, m), call(2, m2, { system: 'T'.repeat(100) })])[1].readChars).toBe(0);
  });

  it('keeps each agent\'s previous call apart', () => {
    const m = [u(50, 'x'), a(20), u(30)];
    const sizes = callSizes([call(1, m, { agentId: 'agent-1' }), call(2, [u(7, 'k'), a(1), u(3)], { agentId: 'agent-2' }), call(3, [...m, a(5), u(5)], { agentId: 'agent-1' })]);
    expect(sizes.map((s) => s.readChars)).toEqual([0, 0, 170]);
  });

  it('skips repairs, retries and other purposes', () => {
    const m = [u(10), a(10), u(10)];
    const sizes = callSizes([
      call(1, m), call(2, m, { repair: 1 }), call(3, m, { attempt: 2 }), call(4, m, { purpose: 'interview' }),
      call(5, m, { form: 'wire' }), call(6, m, { purpose: 'end_of_day' }),
    ]);
    expect(sizes.map((s) => [s.t, s.purpose])).toEqual([[1, 'decision'], [6, 'end_of_day']]);
  });

  it('counts each section of the newest message', () => {
    const people = 'PEOPLE:\n- Blue (somewhere)\n- Green (elsewhere)';
    const obs = ['TIME: 06:00.', 'YOU SEE (within 12 m):\n- nothing', people, 'NOTEBOOK: 0/2000 characters used.'].join('\n');
    const [s] = callSizes([call(1, [u(5), a(5), { role: 'user', content: obs }])]);
    expect(s.sections['PEOPLE:']).toBe(people.length);
    expect(s.sections['YOU SEE']).toBe('YOU SEE (within 12 m):\n- nothing'.length);
    expect(s.sections['EVENTS:']).toBe(0);
  });

  it('summarizes the average input', () => {
    const sizes = callSizes([call(1, [u(50), a(20), u(30)]), call(2, [u(50), a(20), u(30), a(10), u(10)])]);
    const sum = summarize(sizes);
    expect(sum.calls).toBe(2);
    expect(sum.avg.inputChars).toBe((200 + 220) / 2);
    expect(sum.maxInputChars).toBe(220);
  });

  // Task 4.13: a short run never shows the history a long run sends; the measure takes each agent's calls after its first
  // 48, past the window's first cut for any window up to 48 turns (the window sweep used the same 48 for every setting).
  it("the steady state is each agent's calls after its first 48", () => {
    const calls = [
      ...Array.from({ length: 50 }, (_, i) => call(2 * i + 1, [u(10)], { agentId: 'agent-1' })),
      ...Array.from({ length: 49 }, (_, i) => call(2 * i + 2, [u(10)], { agentId: 'agent-2' })),
    ];
    const steady = steadyState(callSizes(calls));
    expect(steady.map((s) => [s.agentId, s.t])).toEqual([['agent-1', 97], ['agent-2', 98], ['agent-1', 99]]);
    expect(steadyState(callSizes(calls), 49).map((s) => s.t)).toEqual([99]);
  });

  it("works out Ruling LE's figures from a measure, with a real reply's 150 tokens for each fake one", () => {
    // 20 turns of 1,030 characters, 200 of them the fake's replies (10 each); the newest is 2,000 characters, 400 of them
    // YOU REMEMBER (its own estimate line, so not fresh input here); 1,010 characters written, 10 of them the fake's reply.
    const avg = { historyTurns: 20, historyChars: 20_600, replyChars: 200, newestChars: 2_000, writeChars: 1_010, 'YOU REMEMBER:': 400 };
    expect(REAL_REPLY_TOKENS).toBe(150);
    expect(estimateFigures(avg)).toEqual({
      historyIn: 8_100,             // (20,600 - 200) / 4 + 20 x 150
      freshIn: 800,                 // (2,000 - 400) / 4 + (1,010 - 10) / 4 + 150
      rememberFreshIn: 100,         // 400 / 4
      interviewFull: 9_600,         // the history, the newest whole (2,000 / 4) and 1,000 for the questions
    });
    // No history yet: nothing to replace.
    expect(estimateFigures({ historyTurns: 0, historyChars: 0, replyChars: 0, newestChars: 400, writeChars: 0 })).toEqual({
      historyIn: 0, freshIn: 300, rememberFreshIn: 0, interviewFull: 1_100,
    });
  });

  // Task 4.13 fix round (review Minor 1): a provider's prompt cache keeps an entry about 5 minutes. A call that comes
  // more than CACHE_TTL_S after the same agent's last one finds nothing to read: its whole prefix is written again. A night
  // skipped while everyone sleeps passes in about a second, so its island time doesn't count.
  it("a call more than 300 seconds after the agent's last one writes its whole prefix again", () => {
    const m1 = [u(50, 'x'), a(20, 'y'), u(30, 'z')];
    const m2 = [...m1, a(25, 'p'), u(40, 'q')];
    const m3 = [...m2, a(5, 'r'), u(10, 's')];
    const sizes = callSizes([call(0, m1), call(400, m2), call(700, m3)]);
    expect(sizes.map((x) => x.gapSeconds)).toEqual([null, 400, 300]);
    expect(CACHE_TTL_S).toBe(300);
    const cold = expireCache(sizes);
    expect(cold[1]).toMatchObject({ readChars: 0, writeChars: sizes[1].readChars + sizes[1].writeChars, freshChars: 40 });
    expect(cold[2]).toEqual(sizes[2]);                           // 300 seconds exactly: still cached
    expect(cold[0]).toEqual(sizes[0]);
    // A night skipped from 50 to 300 leaves 150 seconds between the first two calls: still cached.
    expect(expireCache(sizes, CACHE_TTL_S, [{ from: 50, to: 300 }])[1]).toEqual(sizes[1]);
  });

  // Ruling OY: the largest context an Ollama model can be sent (the all-on prompt, a history at the character cap and the
  // largest newest message measured: ten chatty agents, Task 4.13) fits num_ctx 32,768 with thinking medium's 4,696
  // tokens to write, as the owner's local Gemma counts (the prompt 3.7 characters a token, the rest 2.6). Margin: about
  // 4,400 tokens (Task PV; 4,412 at merge M4); it still fits while the history and observation hold at least about 2.07 characters a token.
  it("the largest context fits Ollama's num_ctx at thinking medium, as Gemma counts", () => {
    const system = toolText(allOnConfig(), 'agent-1').systemChars;
    const tokens = tokensAs(GEMMA, system, WINDOW.maxChars + LARGEST_NEWEST_MEASURED) + OUTPUT_TOKENS.medium;
    expect(tokens).toBeLessThanOrEqual(OLLAMA_NUM_CTX);
    expect(OLLAMA_NUM_CTX - tokens).toBeGreaterThan(4000);
  });

  // Whole-branch review agents I3: the end-of-day turn may write more (END_OF_DAY_OUTPUT_TOKENS). Its context still fits at
  // thinking medium, with about 1,400 tokens spare (1,412 at merge M4, with Task PV's longer newest message).
  it("the largest context with the end-of-day allowance still fits Ollama's num_ctx at thinking medium", () => {
    const system = toolText(allOnConfig(), 'agent-1').systemChars;
    const tokens = tokensAs(GEMMA, system, WINDOW.maxChars + LARGEST_NEWEST_MEASURED) + END_OF_DAY_OUTPUT_TOKENS.medium;
    expect(tokens).toBeLessThanOrEqual(OLLAMA_NUM_CTX);
    expect(OLLAMA_NUM_CTX - tokens).toBeGreaterThan(1000);
  });

  it('tokens are characters over 4, rounded up', () => {
    expect(tokensOf(0)).toBe(0);
    expect(tokensOf(9)).toBe(3);
  });

  it('the all-on setup offers the love tools, the powers and the police tools to agent-1', () => {
    const t = toolText(allOnConfig(), 'agent-1');
    const names = t.tools.map((x) => x.name);
    expect(names).toEqual(expect.arrayContaining(['read_mind', 'shoot_fire', 'sway_mood']));
    expect(names.some((n) => /ask_out|propose_partnership|kiss/.test(n))).toBe(true);
    expect(names).toEqual(expect.arrayContaining(['pray', 'report_crime']));
    expect(t.systemChars).toBeGreaterThan(0);
    expect(t.manualChars).toBeGreaterThan(0);
    expect(t.schemaChars).toBeGreaterThan(0);
    // The officer has the police tools; agent-1 hears of the officer in its prompt.
    expect(toolText(allOnConfig(), 'agent-2').tools.length).toBeGreaterThan(0);
  });

  it('the recorded baseline holds the setups and the all-on text', () => {
    const b = JSON.parse(fs.readFileSync(new URL('./promptSize.baseline.json', import.meta.url), 'utf8')) as {
      commit: string; setups: Record<string, { calls: number; avg: Record<string, number> }>; allOn: { systemChars: number };
    };
    expect(b.commit).toMatch(/^[0-9a-f]{7,}$/);
    for (const name of ['big5', 'full2']) {
      expect(b.setups[name].calls).toBeGreaterThan(0);
      expect(b.setups[name].avg.systemChars).toBeGreaterThan(0);
    }
    expect(b.allOn.systemChars).toBeGreaterThan(0);
  });
});
