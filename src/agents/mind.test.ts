import { describe, expect, it } from 'vitest';
import { AgentMind, CALL_TIMEOUT_MS, RETRY_DELAYS_MS, WINDOW, nextMessages } from './mind';
import { FakeProvider } from './providers/fake';
import { OUTPUT_TOKENS, ProviderError, THINKING_RAN_OUT, type ChatMessage, type CompletionRequest, type CompletionResult, type Provider } from './providers/types';
import { END_OF_DAY_OUTPUT_TOKENS } from './endOfDay';
import { REPAIR_MESSAGE, REPAIR_TOO_LONG } from './prompt';
import { defaultAppearance } from '../shared/appearance';
import { LINE_KEPT_MAX } from '../sim/observe';
import type { AgentConfig } from '../shared/config';

const agent: AgentConfig = { id: 'agent-1', name: 'Ann', color: 'red', provider: 'fake', model: 'fake', prompt: '', onReset: 'keep_notebook', powers: [], sex: 'none', appearance: defaultAppearance(0) };
const EMPTY = JSON.stringify({ thought: 'zzz', actions: [] });
const WAIT = JSON.stringify({ thought: 'rest', actions: [{ tool: 'wait', args: {} }] });
const GO = JSON.stringify({ thought: 'go', actions: [{ tool: 'go_to', args: { target: '0,0' } }] });

function make(provider: FakeProvider) {
  const delays: number[] = [];
  const mind = new AgentMind({
    agent, provider, system: 'sys', schema: {}, thinking: 'off', askMood: false, sleep: async (ms) => { delays.push(ms); },
  });
  return { mind, delays };
}

const user = (content: string): ChatMessage => ({ role: 'user', content });
const reply = (content: string): ChatMessage => ({ role: 'assistant', content });
const charsOf = (ms: readonly ChatMessage[]): number => ms.reduce((n, m) => n + m.content.length, 0);

describe('AgentMind', () => {
  it('sends the observation as the only message of a first turn', async () => {
    const p = new FakeProvider({ script: [EMPTY] });
    const { mind } = make(p);
    await mind.decide('obs1');
    expect(p.calls[0].messages).toEqual([user('obs1')]);
    expect(p.calls[0].timeoutMs).toBe(CALL_TIMEOUT_MS);
    expect(p.calls[0].agentId).toBe('agent-1');               // for the Demo provider's per-agent memory; adapters never send it
  });

  it('marks a reply whose cost is unknown, never counting it as $0 (final review C1)', async () => {
    const known = await make(new FakeProvider({ script: [GO], costUsd: 0.01 })).mind.decide('obs');
    expect(known.costUnknown).toBe(false);
    const unknown = await make(new FakeProvider({ script: ['not json', GO], costUsd: null })).mind.decide('obs');
    expect(unknown.ok).toBe(true);
    expect(unknown.costUnknown).toBe(true);
    expect(unknown.costUsd).toBe(0);              // what is known of it; the flag says the rest isn't
  });

  it('repairs once and sums the cost of both attempts', async () => {
    const p = new FakeProvider({ script: ['not json', GO], costUsd: 0.01 });
    const { mind } = make(p);
    const r = await mind.decide('obs');
    expect(r.ok).toBe(true);
    expect(r.attempts).toBe(2);
    expect(r.repairs).toBe(1);                     // Ruling ID: the reply was sent back once for a repair
    expect(r.costUsd).toBeCloseTo(0.02);
    expect(r.usage.inputTokens).toBe(2000);
    const repairMsgs = p.calls[1].messages;
    expect(repairMsgs.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(repairMsgs[1].content).toBe('not json');
    const hist = mind.serialize().history;
    expect(hist).toHaveLength(2);
    expect(hist[1]).toEqual({ role: 'assistant', content: GO });
  });

  it('records the answer format of the reply it used, and none for a turn with no reply (I2)', async () => {
    expect((await make(new FakeProvider({ script: [GO] })).mind.decide('obs')).format).toBe('schema');
    expect((await make(new FakeProvider({ script: [GO], format: 'json' })).mind.decide('obs')).format).toBe('json');
    const down = new FakeProvider({ script: [GO], failWith: [new ProviderError('timeout', 'slow')] });
    expect((await make(down).mind.decide('obs')).format).toBeNull();
  });

  it('skips after two bad replies and leaves the history alone', async () => {
    const p = new FakeProvider({ script: ['nope', 'still nope'] });
    const { mind } = make(p);
    const r = await mind.decide('obs');
    expect(r.skipped).toBe(true);
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
    expect(r.attempts).toBe(2);
    expect(r.repairs).toBe(1);
    expect(mind.serialize().history).toEqual([]);
  });

  it('retries a rate limit after the listed delay', async () => {
    const p = new FakeProvider({ script: [GO], failWith: [new ProviderError('rate_limit', 'slow down')] });
    const { mind, delays } = make(p);
    const r = await mind.decide('obs');
    expect(r.ok).toBe(true);
    expect(delays).toEqual([RETRY_DELAYS_MS[0]]);
    expect([r.attempts, r.repairs]).toEqual([2, 0]);   // Ruling ID: a network retry is no repair
  });

  it('counts reply repairs apart from network retries and timeouts (Ruling ID)', async () => {
    const p = new FakeProvider({
      script: ['unused', 'not json', 'unused', GO],
      failWith: [new ProviderError('rate_limit', 'slow down'), null, new ProviderError('server', 'boom')],
    });
    const r = await make(p).mind.decide('obs');
    expect(r.ok).toBe(true);
    expect([r.attempts, r.repairs]).toEqual([4, 1]);   // a 429, a bad reply, a 5xx on the repair, then a good reply
    expect((await make(new FakeProvider({ script: [GO] })).mind.decide('obs')).repairs).toBe(0);
    const down = new FakeProvider({ failWith: [new ProviderError('timeout', 'slow')] });
    expect((await make(down).mind.decide('obs')).repairs).toBe(0);
  });

  it('prefers retryAfterMs and gives up after 3 retries', async () => {
    const e = (ms?: number) => new ProviderError('server', 'boom', ms);
    const p = new FakeProvider({ failWith: [e(500), e(), e(), e()] });
    const { mind, delays } = make(p);
    const r = await mind.decide('obs');
    expect(delays).toEqual([500, 8000, 20000]);
    expect(p.calls).toHaveLength(4);
    expect(r.skipped).toBe(true);
    expect(r.error).toContain('boom');
  });

  it('returns credits errors as fatal after one call', async () => {
    const p = new FakeProvider({ failWith: [new ProviderError('credits', 'no money')] });
    const { mind } = make(p);
    const r = await mind.decide('obs');
    expect(r.fatal?.kind).toBe('credits');
    expect(p.calls).toHaveLength(1);
  });

  it('skips on timeout and bad_request without retrying', async () => {
    for (const kind of ['timeout', 'bad_request'] as const) {
      const p = new FakeProvider({ failWith: [new ProviderError(kind, 'x')] });
      const { mind, delays } = make(p);
      const r = await mind.decide('obs');
      expect(r.skipped).toBe(true);
      expect(r.fatal).toBeNull();
      expect(p.calls).toHaveLength(1);
      expect(delays).toEqual([]);
    }
  });

  it('asks once more with twice the room when thinking used up the whole allowance (2026-11-22 run)', async () => {
    const ranOut = () => new ProviderError('bad_request', THINKING_RAN_OUT);
    const p = new FakeProvider({ failWith: [ranOut()], script: [WAIT] });
    const { mind, delays } = make(p);
    const r = await mind.decide('obs');
    expect(r.skipped).toBe(false);
    expect(p.calls.map((c) => c.maxOutputTokens)).toEqual([OUTPUT_TOKENS.off, 2 * OUTPUT_TOKENS.off]);
    expect(delays).toEqual([]);
    const q = new FakeProvider({ failWith: [ranOut(), ranOut()] });
    const again = await make(q).mind.decide('obs');
    expect(again.skipped).toBe(true);
    expect(q.calls).toHaveLength(2);
  });

  it('counts idle decisions and resets on a real action', async () => {
    const p = new FakeProvider({ script: [EMPTY, WAIT, EMPTY, GO] });
    const { mind } = make(p);
    for (let i = 0; i < 3; i++) await mind.decide('o');
    expect(mind.idleStreak).toBe(3);
    await mind.decide('o');
    expect(mind.idleStreak).toBe(0);
  });

  it('round-trips serialize and restore, and resetLife clears', async () => {
    const p = new FakeProvider({ script: [GO] });
    const a = make(p).mind;
    await a.decide('o1');
    await a.decide('o2');
    const s = a.serialize();
    const b = make(new FakeProvider({ script: [GO] })).mind;
    b.restore(s);
    expect(b.serialize()).toEqual(s);
    b.resetLife('');
    expect(b.serialize()).toEqual({ history: [], idleStreak: 0 });
  });
});

/**
 * Task 4.7 (R-OF1): a new life empties the history and opens with its opening (the notebook, once), and may bring a new
 * system prompt. The opening stays until a turn succeeds, so a skipped, paused or rewound first turn opens with it again.
 */
describe('a new life (Task 4.7)', () => {
  const OPEN = 'A NEW LIFE BEGINS: test.\nYOUR NOTEBOOK FROM PAST LIVES:\nnotes\n\n';

  it('opens the next turn with the opening, sent and kept, once; and sends the new system prompt', async () => {
    const p = new FakeProvider({ script: [GO] });
    const { mind } = make(p);
    await mind.decide('o1');
    mind.resetLife(OPEN, 'sys life 2');
    expect(mind.serialize()).toEqual({ history: [], idleStreak: 0, opening: OPEN });
    await mind.decide('whole 2', 'short 2');
    await mind.decide('whole 3', 'short 3');
    expect(p.calls[0].system).toBe('sys');
    expect(p.calls[1]).toMatchObject({ system: 'sys life 2', messages: [user(`${OPEN}whole 2`)] });
    expect(p.calls[2]).toMatchObject({ system: 'sys life 2', messages: [user(`${OPEN}short 2`), reply(GO), user('whole 3')] });
    expect(mind.serialize()).toEqual({ history: [user(`${OPEN}short 2`), reply(GO), user('short 3'), reply(GO)], idleStreak: 0 });
  });

  it("sends the opening whole, and its short form keeps each of its lines cut to LINE_KEPT_MAX (Ruling LI P2)", async () => {
    const long = `A NEW LIFE BEGINS: test.\nYOUR NOTEBOOK FROM PAST LIVES:\nShort line.\n${'n'.repeat(1000)}\n\n`;
    const p = new FakeProvider({ script: [GO] });
    const { mind } = make(p);
    mind.resetLife(long);
    await mind.decide('whole 1', 'short 1');
    await mind.decide('whole 2', 'short 2');
    expect(p.calls[0].messages).toEqual([user(`${long}whole 1`)]);
    const kept = `A NEW LIFE BEGINS: test.\nYOUR NOTEBOOK FROM PAST LIVES:\nShort line.\n${'n'.repeat(LINE_KEPT_MAX - 1)}…\n\nshort 1`;
    expect(p.calls[1].messages).toEqual([user(kept), reply(GO), user('whole 2')]);
  });

  it('a skipped first turn keeps the opening for the next one', async () => {
    const p = new FakeProvider({ script: ['nope', 'still nope', GO] });
    const { mind } = make(p);
    mind.resetLife(OPEN);
    expect((await mind.decide('first')).skipped).toBe(true);
    expect(mind.serialize().opening).toBe(OPEN);
    await mind.decide('second');
    expect(p.calls[2].messages).toEqual([user(`${OPEN}second`)]);
    expect(p.calls.every((c) => c.system === 'sys')).toBe(true);     // no system prompt given: it stays
    expect(mind.serialize().opening).toBeUndefined();
  });

  it('a saved opening comes back on restore, and the next messages a decision would send start with it', async () => {
    const a = make(new FakeProvider({ script: [GO] })).mind;
    a.resetLife(OPEN);
    const b = make(new FakeProvider({ script: [GO] })).mind;
    b.restore(a.serialize());
    expect(b.serialize()).toEqual({ history: [], idleStreak: 0, opening: OPEN });
    expect(nextMessages(b.serialize(), 'obs')).toEqual([user(`${OPEN}obs`)]);
    b.restore({ history: [], idleStreak: 0 });                     // a snapshot from before Task 4.7 has none
    expect(b.serialize()).toEqual({ history: [], idleStreak: 0 });
  });
});

/**
 * Task 4.6 (Ruling LI P2): a past turn stays in history in its short form, the newest observation goes whole, and the
 * history is cut rarely and in big steps, so the prompt cache keeps what it wrote.
 */
describe('a longer history that keeps the cache (Task 4.6)', () => {
  /** A turn's whole observation and its short form: different texts, so the tests can tell which one was sent. */
  const whole = (i: number): string => `TIME: turn ${i}.\nYOU SEE (within 15 m):\n- a ball`;
  const kept = (i: number): string => `TIME: turn ${i}.`;

  it('the newest message is sent whole and joins the history in its short form', async () => {
    const p = new FakeProvider({ script: [GO] });
    const { mind } = make(p);
    await mind.decide(whole(1), kept(1));
    await mind.decide(whole(2), kept(2));
    expect(p.calls[0].messages).toEqual([user(whole(1))]);
    expect(p.calls[1].messages).toEqual([user(kept(1)), reply(GO), user(whole(2))]);
    expect(mind.serialize().history).toEqual([user(kept(1)), reply(GO), user(kept(2)), reply(GO)]);
    await mind.decide('obs');                                   // with no short form given, the observation is kept as it is
    expect(mind.serialize().history.slice(-2)).toEqual([user('obs'), reply(GO)]);
  });

  it('the notebook is never pasted at a window start', async () => {
    const p = new FakeProvider({ script: [GO] });
    const { mind } = make(p);
    for (let i = 1; i <= 60; i++) await mind.decide(whole(i), kept(i));
    expect(p.calls.flatMap((c) => c.messages).some((m) => /NOTEBOOK/.test(m.content))).toBe(false);
    expect(p.calls[49].messages[0]).toEqual(user(kept(22)));   // after the cut, the oldest turn kept starts as it was
    expect(p.calls[0].messages).toEqual([user(whole(1))]);
  });

  // Ruling OY (Task 4.13 fix round): 40 turns cut to 20, history capped at 40,000 characters, for every model. In the
  // window sweep it costs 7% less a call than the app the owner ran, keeps about 9 waking hours on quiet runs (6 right
  // after a cut), and its largest context fits Ollama's 32,768 tokens at thinking medium.
  it('cuts in big steps: the 41st turn leaves the newest 20', async () => {
    expect(WINDOW).toEqual({ maxTurns: 40, keepTurns: 20, maxChars: 40_000, keepChars: 20_000 });
    const p = new FakeProvider({ script: [GO] });
    const { mind } = make(p);
    for (let i = 1; i <= 40; i++) await mind.decide(whole(i), kept(i));
    expect(mind.serialize().history).toHaveLength(80);         // 40 turns: not cut yet
    await mind.decide(whole(41), kept(41));
    const history = mind.serialize().history;
    expect(history).toHaveLength(40);
    expect(history[0]).toEqual(user(kept(22)));
    expect(history.at(-2)).toEqual(user(kept(41)));
    expect(p.calls[40].messages).toHaveLength(81);              // the 41st call still sent all 40 turns
    await mind.decide(whole(42), kept(42));
    expect(p.calls[41].messages).toEqual([...history, user(whole(42))]);
  });

  it('a history of 2,000-character turns is cut at its 40,000th character, before its 40th turn', async () => {
    const p = new FakeProvider({ script: [GO] });
    const { mind } = make(p);
    const big = (i: number): string => `${i}:`.padEnd(2000 - GO.length, 'b');    // a turn of 2,000 characters with its reply
    for (let i = 1; i <= 20; i++) await mind.decide(whole(i), big(i));
    expect(mind.serialize().history).toHaveLength(40);         // 20 turns, exactly 40,000 characters: not cut yet
    await mind.decide(whole(21), big(21));
    const history = mind.serialize().history;
    expect(history).toHaveLength(20);                          // cut to the newest 10: 20,000 characters
    expect(history[0]).toEqual(user(big(12)));
  });

  it('history never passes 40,000 characters, whatever the turns hold', async () => {
    // Review Focus 2: 60 turns whose short forms are 3,000 characters each (ten chatty agents with long results).
    const p = new FakeProvider({ script: [GO] });
    const { mind } = make(p);
    let before = mind.serialize().history;
    let cuts = 0;
    for (let i = 1; i <= 60; i++) {
      const short = `${i}:`.padEnd(3000, 'k');
      await mind.decide(`${short}\nYOU SEE (within 15 m):\n- a ball`, short);
      expect(p.calls[i - 1].messages).toEqual([...before, user(`${short}\nYOU SEE (within 15 m):\n- a ball`)]);
      const after = mind.serialize().history;
      expect(after.length / 2).toBeLessThanOrEqual(WINDOW.maxTurns);
      expect(charsOf(after)).toBeLessThanOrEqual(WINDOW.maxChars);
      if (after.length < before.length + 2) {
        cuts++;
        expect(after.length / 2).toBeLessThanOrEqual(WINDOW.keepTurns);
        expect(charsOf(after)).toBeLessThanOrEqual(WINDOW.keepChars);
        expect(after.at(-2)).toEqual(user(short));              // the newest turn is always kept when it fits
      }
      before = after;
    }
    expect(cuts).toBeGreaterThan(1);
  });

  it('keeps none when the newest turn alone is over the kept characters', async () => {
    const p = new FakeProvider({ script: [GO] });
    const { mind } = make(p);
    await mind.decide(whole(1), kept(1));
    await mind.decide('huge', 'h'.repeat(WINDOW.maxChars));      // with its reply, over 40,000 by itself
    expect(mind.serialize().history).toEqual([]);
    await mind.decide(whole(3), kept(3));
    expect(p.calls[2].messages).toEqual([user(whole(3))]);
  });

  it('a failed or skipped turn leaves the history as it was', async () => {
    const p = new FakeProvider({ script: [GO, 'nope', 'still nope', 'not json', GO], failWith: [null, null, null, null, null, new ProviderError('timeout', 'slow')] });
    const { mind } = make(p);
    await mind.decide(whole(1), kept(1));
    const was = mind.serialize().history;
    expect((await mind.decide(whole(2), kept(2))).skipped).toBe(true);      // two bad replies
    expect(mind.serialize().history).toEqual(was);
    const repaired = await mind.decide(whole(3), kept(3));                  // a reply repaired once: only its short form and the good reply join
    expect(repaired.repairs).toBe(1);
    expect(p.calls[4].messages.slice(0, -1)).toEqual([...was, user(whole(3)), reply('not json')]);   // then the repair message
    expect(mind.serialize().history).toEqual([...was, user(kept(3)), reply(GO)]);
    const after = mind.serialize().history;
    expect((await mind.decide(whole(4), kept(4))).skipped).toBe(true);      // the provider timed out
    expect(mind.serialize().history).toEqual(after);
  });

  it("each call's messages extend the previous call's, except at a cut", async () => {
    // 100 scripted decisions whose short forms vary from 40 to 4,000 characters, so both caps cut. Cache-stable: without
    // its newest message, a call sends the call before's messages without its newest, then that turn's short form and reply.
    const size = (i: number): number => (i % 7 === 0 ? 4000 : i % 3 === 0 ? 1500 : 40);
    const shortOf = (i: number): string => `${i}:`.padEnd(size(i), 's');
    const p = new FakeProvider({ script: [GO] });
    const { mind } = make(p);
    for (let i = 0; i < 100; i++) await mind.decide(`${shortOf(i)}\nYOU SEE (within 15 m):\n- turn ${i}`, shortOf(i));
    let seen = 0;
    for (let i = 1; i < 100; i++) {
      const extended = [...p.calls[i - 1].messages.slice(0, -1), user(shortOf(i - 1)), reply(GO)];
      if (JSON.stringify(p.calls[i].messages.slice(0, -1)) !== JSON.stringify(extended)) seen++;
    }
    // The cuts the rule predicts, worked out here from the turns' sizes alone.
    let turns: number[] = [];
    let predicted = 0;
    const charsIn = (ts: number[]): number => ts.reduce((n, t) => n + size(t) + GO.length, 0);
    for (let i = 0; i < 99; i++) {
      turns.push(i);
      if (turns.length <= 40 && charsIn(turns) <= 40_000) continue;
      predicted++;
      let keep = 0;
      while (keep < Math.min(20, turns.length) && charsIn(turns.slice(turns.length - keep - 1)) <= 20_000) keep++;
      turns = turns.slice(turns.length - keep);
    }
    expect(predicted).toBeGreaterThan(2);
    expect(seen).toBe(predicted);
  });
});

describe('the allowance a reply may write, and a reply cut short by it (whole-branch review agents I3)', () => {
  /** A provider that answers these replies in turn: text, and how the reply ended (finish reason, output tokens). */
  function replies(list: { text: string; finishReason?: string; outputTokens?: number }[]) {
    const calls: CompletionRequest[] = [];
    const provider: Provider = {
      id: 'fake',
      listModels: async () => [],
      complete: async (req): Promise<CompletionResult> => {
        const r = list[Math.min(calls.length, list.length - 1)];
        calls.push(req);
        return {
          text: r.text, usage: { inputTokens: 1000, cachedInputTokens: 0, outputTokens: r.outputTokens ?? 100, reasoningTokens: 0 }, costUsd: 0, latencyMs: 1, format: 'schema',
          ...(r.finishReason ? { call: { request: {}, response: null, httpRequests: 1, servedModel: null, upstreamProvider: null, responseId: null, finishReason: r.finishReason, reasoning: null, refusal: null, sampling: { temperature: 'provider default', topP: 'provider default', topK: 'provider default', seed: 'provider default', maxTokens: null } } } : {}),
        };
      },
    };
    return { provider, calls };
  }
  const mindOf = (provider: Provider, thinking: 'off' | 'low' = 'off') =>
    new AgentMind({ agent, provider, system: 'sys', schema: {}, thinking, askMood: false, sleep: async () => {} });

  it('an ordinary turn may write OUTPUT_TOKENS; the end-of-day turn END_OF_DAY_OUTPUT_TOKENS, at every thinking setting', async () => {
    for (const thinking of ['off', 'low'] as const) {
      const { provider, calls } = replies([{ text: GO }]);
      const mind = mindOf(provider, thinking);
      await mind.decide('obs');
      await mind.decide('night obs', 'night obs', true);
      expect(calls.map((c) => c.maxOutputTokens), thinking).toEqual([OUTPUT_TOKENS[thinking], END_OF_DAY_OUTPUT_TOKENS[thinking]]);
    }
  });

  it('a reply cut short goes back saying it was too long; its repair keeps the same allowance', async () => {
    for (const cut of [{ finishReason: 'length' }, { finishReason: 'max_tokens' }, { outputTokens: OUTPUT_TOKENS.off }]) {
      const { provider, calls } = replies([{ text: '{"thought": "a long', ...cut }, { text: GO }]);
      const r = await mindOf(provider).decide('obs');
      expect(r.ok, JSON.stringify(cut)).toBe(true);
      expect(r.repairs).toBe(1);
      expect(calls[1].messages.at(-1)?.content, JSON.stringify(cut)).toBe(REPAIR_TOO_LONG);
      expect(calls[1].maxOutputTokens).toBe(OUTPUT_TOKENS.off);
    }
    expect(REPAIR_TOO_LONG).toBe('Your reply was too long, so it was cut off and could not be used. Reply again with only the JSON object, shorter.');
  });

  it('an unreadable reply that was not cut short goes back with the usual words, as before', async () => {
    const { provider, calls } = replies([{ text: 'not json', finishReason: 'stop' }, { text: GO }]);
    await mindOf(provider).decide('obs');
    expect(calls[1].messages.at(-1)?.content).toBe(REPAIR_MESSAGE('No JSON object found.'));
  });

  it('a reply the provider says ended by itself is not "too long", even past the allowance (an adapter may raise the cap)', async () => {
    const { provider, calls } = replies([{ text: 'not json', finishReason: 'stop', outputTokens: 700 }, { text: GO }]);
    await mindOf(provider).decide('obs');
    expect(calls[1].messages.at(-1)?.content).toBe(REPAIR_MESSAGE('No JSON object found.'));
  });
});
