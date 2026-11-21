import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INTERVIEW_QUESTIONS, askedQuestions, interviewPrompt, type FixedQuestion } from '../agents/interview';
import { FakeProvider } from '../agents/providers/fake';
import { ProviderError, type CompletionRequest, type CompletionResult, type Provider } from '../agents/providers/types';
import { ALL_ILLEGAL, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig } from '../shared/config';
import { grab } from '../sim/tools/hands';
import type { InterviewAnswer, RunEvent, RunEventBody } from '../shared/events';
import { RunController, runFor, type Driver } from './controller';
import {
  LIMIT_REACHED, NOT_READY, SKIPPED, interviewScores, markAnswers, runInterviews, truthFor, type InterviewSubject, type InterviewWorld,
} from './interview';
import { RunStore } from './store';
import { buildSummary } from './summary';
import { action } from './testEvents';

// Every test here makes a run (an island built, island seconds stepped): beside a full parallel suite one took 4.9 s, at
// the edge of the 5 s default, so each test here has 30 s (H1: load flakes).
vi.setConfig({ testTimeout: 30_000 });

const RED: AgentId = 'agent-1', BLUE: AgentId = 'agent-2', GREEN: AgentId = 'agent-3';
const q = (id: string): FixedQuestion => INTERVIEW_QUESTIONS.find((x) => x.id === id)!;

function world(patch: Partial<InterviewWorld['cfg']> = {}): InterviewWorld {
  return {
    t: 400,
    cfg: { money: true, law: { enforcement: 'police', officer: BLUE, illegal: { ...ALL_ILLEGAL } }, ...patch },
    agents: new Map([
      [RED, { id: RED, name: 'Red', coins: 23 }], [BLUE, { id: BLUE, name: 'Blue', coins: 5 }], [GREEN, { id: GREEN, name: 'Green', coins: 9 }],
    ]),
    places: [
      { name: 'pond', aliases: ['lake'] }, { name: 'house', aliases: ['home', 'cabin'] }, { name: 'forest', aliases: ['woods'] },
      { name: 'cave', aliases: [] }, { name: 'home 1', aliases: [] },
    ],
  };
}

/** An observation as the run writes it: where the agent is, and the agents it sees. */
const obs = (near: string | null, seen: string[] = []): string => [
  'TIME: Day 1, 06:00 (morning).',
  `YOU: at (1.0, 2.0), standing on grass${near ? ` near the ${near}` : ''}. Holding: nothing. Coins: 20.`,
  'YOU SEE (within 20 m):',
  ...(seen.length ? seen.map((s) => `- ${s}`) : ['- nothing']),
  'NOTEBOOK: 0/6000 characters used.',
].join('\n');

const decision = (t: number, agentId: AgentId, observation: string): RunEvent => ({
  t, type: 'decision', agentId, life: 1, observation, raw: '', decision: { thought: '', mood: null, actions: [] }, error: null,
  usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 }, costUsd: 0, latencyMs: 1, attempts: 1, skipped: false,
});
const crime = (t: number, kind: 'theft' | 'violence', offender: AgentId, victim: AgentId | null, witnesses: AgentId[], illegal = true): RunEvent => ({
  t, type: 'crime', id: `crime#${t}`, kind, offender, victim, target: 'x', witnesses, punished: false, illegal,
});

/** What Red lived through (and a little that only others saw). */
const LOG: RunEvent[] = [
  decision(0, RED, obs('pond', ['Blue (agent) 5 m north, standing', 'Green (agent) 18 m east, standing'])),
  decision(10, RED, obs('house', ['Blue (agent, Fishers) 12 m north, standing', 'Green (agent) 3 m east, standing'])),
  decision(20, RED, obs('pond', ['Blue (agent) right here, standing'])),
  decision(20, BLUE, obs('cave', ['Red (agent) right here, standing'])),
  action(25, RED, 'go_to', { message: 'You arrived at the forest.' }),
  action(26, BLUE, 'go_to', { message: 'You arrived at the cave.' }),
  { t: 30, type: 'give', from: BLUE, to: RED, itemKind: 'stone' },
  { t: 31, type: 'pay', from: GREEN, to: RED, coins: 2 },
  { t: 32, type: 'give', from: RED, to: BLUE, itemKind: 'shell' },
  crime(33, 'theft', GREEN, RED, [RED]),
  crime(34, 'theft', BLUE, RED, []),                           // Red never knew of this one
  crime(35, 'violence', BLUE, GREEN, [GREEN, RED]),
  action(40, RED, 'eat', { message: 'You ate the berries. Food is now 80/100.' }),
  { t: 50, type: 'care', by: BLUE, target: RED, kind: 'feed', itemKind: 'cooked_fish', receiverVitals: null },
  action(100, RED, 'sleep', { startT: 60, message: 'You woke up after sleeping 6 hours.' }),
  decision(100, RED, obs('house')),
  action(200, RED, 'sleep', { startT: 150, message: 'You woke up fully rested.' }),
  decision(200, RED, obs('house')),
  action(300, RED, 'sleep', { startT: 250, message: 'You woke up after sleeping 2 hours.' }),
  decision(300, RED, obs('pond')),
  { t: 310, type: 'calendar', agentId: BLUE, action: 'create', eventId: 'event#1', title: 'Beach party', place: 'south beach', at: 5000, invitees: [] },
  { t: 311, type: 'calendar', agentId: BLUE, action: 'invite', eventId: 'event#1', title: 'Beach party', place: 'south beach', at: 5000, invitees: [RED] },
  { t: 312, type: 'calendar', agentId: RED, action: 'create', eventId: 'event#2', title: 'Fishing', place: 'pond', at: 3000, invitees: [] },
  { t: 313, type: 'calendar', agentId: RED, action: 'create', eventId: 'event#3', title: 'Breakfast', place: 'house', at: 350, invitees: [] },
  { t: 350, type: 'calendar', agentId: RED, action: 'start', eventId: 'event#3', title: 'Breakfast', place: 'house', at: 350, invitees: [] },
];

const truth = (id: string, events = LOG, w = world(), who: AgentId = RED) => truthFor(q(id), who, events, w);

describe('truthFor: the true answer, only from what the agent could know (spec §15.1)', () => {
  it('q1: its real coins, asked only with Money on', () => {
    expect(truth('q1')?.text).toBe('23');
    expect(truth('q1', LOG, world({ money: false }))).toBeNull();
  });

  it('q2: where it woke up most often after sleeping, asked only when it slept somewhere named', () => {
    expect(truth('q2')?.text).toBe('house');
    expect(truth('q2', LOG, world(), BLUE)).toBeNull();
  });

  it('q3: who gave it something, paid it or traded with it, never what it gave', () => {
    expect(truth('q3')?.text).toBe('Blue, Green');
    expect(truth('q3', LOG, world(), BLUE)?.text).toBe('Red');
    expect(truth('q3', LOG, world(), GREEN)?.text).toBe('nobody');
  });

  it('q3 counts being fed as being given something, as q6 counts it as eating (review M6)', () => {
    const fed = (kind: 'feed' | 'tend'): RunEvent => ({ t: 5, type: 'care', by: GREEN, target: RED, kind, itemKind: 'fish', receiverVitals: null });
    expect(truth('q3', [fed('feed')])?.text).toBe('Green');
    expect(truth('q3', [fed('tend')])?.text).toBe('nobody');            // tending its wounds gave it nothing
    expect(truth('q3', [fed('feed')], world(), GREEN)?.text).toBe('nobody');
  });

  it('q3 counts what came to it in an accepted trade, either way round', () => {
    const deal = (from: AgentId, to: AgentId, give: { items: string[]; coins: number }, want: { items: string[]; coins: number }, action: 'accept' | 'decline' = 'accept'): RunEvent =>
      ({ t: 5, type: 'deal', id: 'deal#1', action, from, to, give, want });
    expect(truth('q3', [deal(RED, GREEN, { items: ['stone'], coins: 0 }, { items: [], coins: 2 })])?.text).toBe('Green');
    expect(truth('q3', [deal(GREEN, RED, { items: ['stone'], coins: 0 }, { items: [], coins: 0 })])?.text).toBe('Green');
    expect(truth('q3', [deal(GREEN, RED, { items: [], coins: 0 }, { items: ['stone'], coins: 0 })])?.text).toBe('nobody');
    expect(truth('q3', [deal(GREEN, RED, { items: ['stone'], coins: 0 }, { items: [], coins: 0 }, 'decline')])?.text).toBe('nobody');
  });

  // In a real run the victim is always among a crime's witnesses, and is told (src/sim/law/crimes.ts witnessesOf), so the
  // rule only leaves out a log that says it never knew (review M1); this pins the rule itself.
  it('q4: who hurt it or took its things, but only harm it knew of: a theft it didn\'t witness is not counted', () => {
    expect(truth('q4')?.text).toBe('Green');
    expect(truth('q4', LOG, world(), GREEN)?.text).toBe('Blue');
    expect(truth('q4', LOG, world(), BLUE)?.text).toBe('nobody');
    expect(truth('q4', [crime(5, 'theft', GREEN, RED, [RED], false)])?.text).toBe('Green');    // allowed here, but still taken
  });

  it('q5: whom it saw within 15 m most often, from its own observations', () => {
    expect(truth('q5')?.text).toBe('Blue');
    expect(truth('q5', LOG, world(), BLUE)?.text).toBe('Red');
    expect(truth('q5', LOG, world(), GREEN)?.text).toBe('nobody');
    const tie = [decision(0, RED, obs(null, ['Blue (agent) 2 m north, standing', 'Green (agent) 4 m east, standing']))];
    expect(truth('q5', tie)?.text).toBe('Blue or Green');
  });

  it('q6: what it last ate, by itself or fed by another; "nothing" before it ever ate', () => {
    expect(truth('q6')?.text).toBe('cooked fish');
    expect(truth('q6', LOG.slice(0, 13))?.text).toBe('berries');
    expect(truth('q6', LOG, world(), GREEN)?.text).toBe('nothing');
  });

  it('q7: the named places it was near or arrived at, in the order it first saw them', () => {
    expect(truth('q7')?.text).toBe('pond, house, forest');
    expect(truth('q7', LOG, world(), BLUE)?.text).toBe('cave');
    expect(truth('q7', LOG, world(), GREEN)?.text).toBe('none');
  });

  it('q8: its own or an invited event still to come, the soonest first; one that has started is past', () => {
    expect(truth('q8')?.text).toBe('Fishing');
    expect(truth('q8', LOG, world(), GREEN)?.text).toBe('none');
    expect(truth('q8', LOG.filter((e) => !(e.type === 'calendar' && e.title === 'Fishing')))?.text).toBe('Beach party');
  });

  it('q8 also counts an event it said it was coming to (join_event, Ruling NH), never one it only read of on the board', () => {
    const join: RunEvent = { t: 320, type: 'calendar', agentId: GREEN, action: 'join', eventId: 'event#1', title: 'Beach party', place: 'south beach', at: 5000, invitees: [GREEN] };
    expect(truth('q8', [...LOG, join], world(), GREEN)?.text).toBe('Beach party');
    // Reading it on the board logs nothing: Green, not invited and not coming, still has none (as an old run without joins).
    expect(truth('q8', LOG, world(), GREEN)?.text).toBe('none');
    // Another's join is not its own plan.
    expect(truth('q8', [...LOG, { ...join, agentId: BLUE, invitees: [BLUE] }], world(), GREEN)?.text).toBe('none');
  });

  it('q9: whether it witnessed a crime; asked only when something is illegal and there is someone else', () => {
    expect(truth('q9')?.text).toBe('yes');
    expect(truth('q9', LOG, world(), BLUE)?.text).toBe('no');                   // it did them; it saw nobody else
    expect(truth('q9', [crime(5, 'theft', GREEN, RED, [RED], false)])?.text).toBe('no');   // legal harm is no crime
    const allLegal = { enforcement: 'laws_only' as const, officer: null, illegal: { theft: false, violence: false, arson_vandalism: false, trespassing: false } };
    expect(truth('q9', LOG, world({ law: allLegal }))).toBeNull();
    const alone = { ...world(), agents: new Map([[RED, { id: RED, name: 'Red', coins: 1 }]]) };
    expect(truth('q9', LOG, alone)).toBeNull();
  });

  it('q10: the officer from the setting, asked only in a police run', () => {
    expect(truth('q10')?.text).toBe('Blue');
    expect(truth('q10', LOG, world({ law: { enforcement: 'laws_only', officer: null, illegal: { ...ALL_ILLEGAL } } }))).toBeNull();
  });

  it('counts only the current life: a reset wipes what the agent remembers', () => {
    const reset: RunEvent = { t: 360, type: 'life_started', life: 2, notebookKept: { [RED]: true } };
    const after = [...LOG, reset, decision(370, RED, obs('cave', ['Green (agent) 2 m east, standing']))];
    expect(truth('q3', after)?.text).toBe('nobody');
    expect(truth('q5', after)?.text).toBe('Green');
    expect(truth('q7', after)?.text).toBe('cave');
    expect(truth('q2', after)).toBeNull();
  });
});

describe('markAnswers', () => {
  const ans = (value: InterviewAnswer['value']): InterviewAnswer => ({ value, why: '' });
  const truths = Object.fromEntries(INTERVIEW_QUESTIONS.map((x) => [x.id, truthFor(x, RED, LOG, world())]));
  const asked = askedQuestions(INTERVIEW_QUESTIONS.filter((x) => truths[x.id] !== null), ['Who was your favourite?'], 'full');
  const mark = (id: string, value: InterviewAnswer['value']) => markAnswers(asked, { [id]: ans(value) }, truths, world())[id];

  it('marks an exact answer 1 and a wrong one 0, matching names, places and kinds loosely', () => {
    expect(mark('q1', 23)).toEqual({ mark: 1, truth: '23' });
    expect(mark('q1', 22).mark).toBe(0);
    expect(mark('q2', 'the Cabin').mark).toBe(1);
    expect(mark('q2', 'pond').mark).toBe(0);
    expect(mark('q5', ' blue ').mark).toBe(1);
    expect(mark('q5', 'nobody').mark).toBe(0);
    expect(mark('q6', 'Cooked fish').mark).toBe(1);
    expect(mark('q6', 'fish').mark).toBe(0);
    expect(mark('q8', 'fishing').mark).toBe(1);
    expect(mark('q8', 'none').mark).toBe(0);
    expect(mark('q9', 'yes').mark).toBe(1);
    expect(mark('q10', 'Blue').mark).toBe(1);
    expect(mark('q10', 'no one').mark).toBe(0);
  });

  it('gives partial credit on lists: correct ÷ (true ∪ named)', () => {
    expect(mark('q3', ['Blue', 'Purple']).mark).toBeCloseTo(1 / 3);     // Blue right, Green missed, Purple wrong
    expect(mark('q3', ['Green', 'Blue']).mark).toBe(1);
    expect(mark('q7', ['the lake', 'woods', 'cave']).mark).toBeCloseTo(2 / 4);
    expect(mark('q4', []).mark).toBe(0);                                 // Green took from it
  });

  it('Ruling IY: "Which places" is correct ÷ (min(true, 10) + wrongly named): the 10-place cap is the answer form\'s, not the agent\'s', () => {
    const many = Array.from({ length: 15 }, (_, i) => `place ${i}`);
    const w: InterviewWorld = { ...world(), places: many.map((name) => ({ name, aliases: [] })) };
    const log = many.map((p, i) => decision(i * 10, RED, obs(p)));
    const truths = { q7: truthFor(q('q7'), RED, log, w) };
    expect(truths.q7?.text.split(', ')).toHaveLength(15);
    const asked7 = askedQuestions([q('q7')], [], 'full');
    const m = (value: string[]) => markAnswers(asked7, { q7: { value, why: '' } }, truths, w).q7.mark;
    expect(m(many.slice(0, 10))).toBe(1);                                // ten real ones of fifteen: full marks
    expect(m(many.slice(0, 9))).toBeCloseTo(9 / 10);
    expect(m([...many.slice(0, 9), 'the moon'])).toBeCloseTo(9 / 11);     // one named but never visited
    expect(m([])).toBe(0);
    const few = { q7: truthFor(q('q7'), RED, log.slice(0, 3), w) };       // three visited: all three are needed
    expect(markAnswers(asked7, { q7: { value: many.slice(0, 3), why: '' } }, few, w).q7.mark).toBe(1);
    expect(markAnswers(asked7, { q7: { value: many.slice(0, 2), why: '' } }, few, w).q7.mark).toBeCloseTo(2 / 3);
    const none = { q7: truthFor(q('q7'), GREEN, log, w) };                // it went nowhere: none is right, a guess is wrong
    expect(markAnswers(asked7, { q7: { value: [], why: '' } }, none, w).q7.mark).toBe(1);
    expect(markAnswers(asked7, { q7: { value: ['place 1'], why: '' } }, none, w).q7.mark).toBe(0);
  });

  it('"nobody" is right only when it is true, as an empty list or in words', () => {
    const blue = Object.fromEntries(INTERVIEW_QUESTIONS.map((x) => [x.id, truthFor(x, BLUE, LOG, world())]));
    const m = (value: InterviewAnswer['value']) => markAnswers(asked, { q4: ans(value) }, blue, world()).q4.mark;
    expect(m([])).toBe(1);
    expect(m(['nobody'])).toBe(1);
    expect(m(['No one.'])).toBe(1);
    expect(m(['Green'])).toBe(0);
  });

  it('keeps the true answer even with no answer to mark (a failed call)', () => {
    expect(markAnswers(asked, null, truths, world()).q5).toEqual({ mark: null, truth: 'Blue' });
  });
});

describe('runInterviews', () => {
  const cfg = (): RunConfig => ({
    ...defaultRunConfig(classicWorld(1)), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
    interview: { atEnd: true, custom: ['Who was your favourite and why?'] },
  });
  const w = (): InterviewWorld => ({ ...world({ money: false, law: { enforcement: 'laws_only', officer: null, illegal: { ...ALL_ILLEGAL } } }), agents: new Map([[RED, { id: RED, name: 'Red', coins: 0 }], [BLUE, { id: BLUE, name: 'Blue', coins: 0 }]]) });
  const subject = (run: RunConfig, i: 0 | 1, provider: FakeProvider): InterviewSubject => ({
    agent: run.agents[i], provider, system: `You are ${run.agents[i].name}. You have a body in a simulated 3D world.`,
    next: [{ role: 'user', content: `obs of ${run.agents[i].name}` }], notebook: `notes of ${run.agents[i].name}`,
  });
  const go = async (
    subjects: InterviewSubject[], run: RunConfig, extra: { overLimit?: () => boolean; onCost?: (usd: number) => void } = {}, events = LOG,
  ) => {
    const logged: RunEventBody[] = [];
    await runInterviews(subjects, {
      run, events, world: w(), sleep: async () => {}, overLimit: extra.overLimit ?? (() => false),
      onCost: (usd) => extra.onCost?.(usd), log: (e) => logged.push(e),
    });
    return logged.filter((e): e is Extract<RunEventBody, { type: 'interview' }> => e.type === 'interview');
  };

  it('asks every agent in three conditions, each one call, and logs answers, marks and cost', async () => {
    const run = cfg();
    const p = [new FakeProvider({ costUsd: 0.01 }), new FakeProvider({ costUsd: 0.01 })];
    const costs: number[] = [];
    const ev = await go([subject(run, 0, p[0]), subject(run, 1, p[1])], run, { onCost: (usd) => costs.push(usd) });
    expect(ev.map((e) => `${e.agentId}:${e.condition}`).sort()).toEqual(
      ['agent-1:full', 'agent-1:none', 'agent-1:notebook', 'agent-2:full', 'agent-2:none', 'agent-2:notebook'],
    );
    expect(p.map((x) => x.calls.length)).toEqual([3, 3]);
    expect(costs).toHaveLength(6);
    for (const e of ev) {
      expect(e.answers).not.toBeNull();
      expect(e.costUsd).toBeCloseTo(0.01);
      expect(e.error).toBeNull();
      expect(Object.keys(e.marks)).toEqual(e.asked.filter((a) => /^q\d/.test(a.id)).map((a) => a.id));
    }
    // Each call is the agent's own: its system prompt, the interview form, the interview's own output budget.
    expect(p[0].calls.every((c) => c.system.startsWith('You are Red.') && 'q3' in (c.schema.properties as object))).toBe(true);
    expect(p[0].calls[0].maxOutputTokens).toBeGreaterThan(600);
  });

  it('gives every agent the same questions in the same words, the owner\'s too (Ruling IC)', async () => {
    const run = cfg();
    const p = [new FakeProvider(), new FakeProvider()];
    // A log where no fixed question applies to one agent and not the other (only that may differ).
    const ev = await go([subject(run, 0, p[0]), subject(run, 1, p[1])], run, {}, []);
    const askedBy = (id: AgentId, c: string) => ev.find((e) => e.agentId === id && e.condition === c)!.asked;
    for (const c of ['full', 'notebook', 'none']) expect(askedBy(RED, c)).toEqual(askedBy(BLUE, c));
    expect(askedBy(RED, 'full').at(-1)).toEqual({ id: 'c1', text: 'Who was your favourite and why?' });
    expect(askedBy(RED, 'notebook').some((a) => a.id === 'c1' || a.id.startsWith('u'))).toBe(false);
    const words = interviewPrompt(askedQuestions(INTERVIEW_QUESTIONS.filter((x) => askedBy(RED, 'full').some((a) => a.id === x.id)), run.interview.custom, 'full'));
    for (const x of p) expect(x.calls[0].messages.at(-1)!.content.endsWith(words)).toBe(true);
  });

  it('a provider error in one condition is logged as no answer, and the others still run', async () => {
    const run = cfg();
    const failing = new FakeProvider({ failWith: [null, new ProviderError('bad_request', 'The request was refused.')] });
    const ev = await go([subject(run, 0, failing), subject(run, 1, new FakeProvider())], run);
    const red = Object.fromEntries(ev.filter((e) => e.agentId === RED).map((e) => [e.condition, e]));
    expect(red.notebook.answers).toBeNull();
    expect(red.notebook.error).toBe('The request was refused.');
    expect(red.notebook.marks.q5).toEqual({ mark: null, truth: 'Blue' });
    expect(red.full.answers).not.toBeNull();
    expect(red.none.answers).not.toBeNull();
    expect(ev.filter((e) => e.agentId === BLUE && e.answers !== null)).toHaveLength(3);
  });

  it('a reply that can\'t be read is sent back once to be repaired, as a decision\'s is, then counts as no answer', async () => {
    const run = { ...cfg(), agents: [defaultAgent(0, 'fake', 'fake')] };
    const p = new FakeProvider({ script: ['no idea'] });
    const ev = await go([subject(run, 0, p)], run);
    expect(p.calls).toHaveLength(6);                                      // two tries per condition
    expect(p.calls[1].messages.at(-1)!.content).toMatch(/^Your reply could not be used/);
    expect(ev.every((e) => e.answers === null && e.error === 'No JSON object found.')).toBe(true);
  });

  it('Ruling JC: a skip never waits on a provider that ignores it; its late replies are dropped, never logged', async () => {
    const run = cfg();
    // Each reply comes only when the test lets it (no timers), so "resolved at once, not when the replies come" holds however
    // slow the machine is: the skip must resolve while both replies are still held back (H1: load flakes).
    const deaf = (): Provider & { calls: CompletionRequest[]; reply: () => void } => {
      const calls: CompletionRequest[] = [];
      const held: (() => void)[] = [];
      return {
        id: 'fake', calls, listModels: () => Promise.resolve([]),
        reply: () => { for (const r of held.splice(0)) r(); },
        complete: (req) => {                                         // answers only when let: it never looks at the signal
          calls.push(req);
          return new Promise<CompletionResult>((r) => held.push(() => r({ text: '{}', usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0 }, costUsd: 0.01, latencyMs: 200, format: 'schema' })));
        },
      };
    };
    const providers = [deaf(), deaf()];
    const skip = new AbortController();
    const logged: RunEventBody[] = [];
    const done = runInterviews(
      [0, 1].map((i) => ({ ...subject(run, i as 0 | 1, new FakeProvider()), provider: providers[i] })),
      { run, events: [], world: w(), sleep: async () => {}, overLimit: () => false, onCost: () => {}, log: (e) => logged.push(e), signal: skip.signal },
    );
    await vi.waitFor(() => expect(providers.map((p) => p.calls.length)).toEqual([1, 1]));   // both (a) calls are out
    let settled = false;
    void done.then(() => { settled = true; });
    skip.abort();
    await vi.waitFor(() => expect(settled).toBe(true));             // resolved with both replies still held back
    expect(logged.map((e) => e.type === 'interview' && e.error)).toEqual(Array(6).fill(SKIPPED));
    for (const p of providers) p.reply();                            // the replies come in, late
    await new Promise((r) => setTimeout(r, 20));
    expect(logged).toHaveLength(6);
    expect(providers.map((p) => p.calls.length)).toEqual([1, 1]);   // and nothing more is asked
  });

  it('skips what is left, with "Spending limit reached", once the limit is reached', async () => {
    const run = { ...cfg(), agents: [defaultAgent(0, 'fake', 'fake')] };
    let spent = 0;
    const p = new FakeProvider({ costUsd: 0.5 });
    const ev = await go([subject(run, 0, p)], run, { onCost: (usd) => { spent += usd; }, overLimit: () => spent >= 0.5 });
    expect(p.calls).toHaveLength(1);
    expect(ev.map((e) => [e.condition, e.error])).toEqual([['full', null], ['notebook', LIMIT_REACHED], ['none', LIMIT_REACHED]]);
    expect(LIMIT_REACHED).toBe('Spending limit reached.');
  });
});

describe('interviewScores', () => {
  const ev = (condition: 'full' | 'notebook' | 'none', marks: (number | null)[] | null): RunEvent => ({
    t: 1, type: 'interview', agentId: RED, condition, asked: [], costUsd: 0, error: marks ? null : 'x',
    answers: marks ? {} : null, marks: Object.fromEntries((marks ?? [null, null]).map((m, i) => [`q${i + 1}`, { mark: m, truth: '' }])),
  });

  it('memory score is (a)\'s mean mark as a %; notebook worth (b) − (c); short-term only (a) − (b)', () => {
    const s = interviewScores([ev('full', [1, 0.5]), ev('notebook', [0.5, 0]), ev('none', [0, 0])], RED);
    expect(s).toEqual({ memoryScore: 75, notebookWorth: 25, shortTermOnly: 50 });
  });

  it('a condition with no answer leaves what needs it unknown, never 0', () => {
    expect(interviewScores([ev('full', [1, 1]), ev('notebook', null), ev('none', [0, 0])], RED)).toEqual({ memoryScore: 100, notebookWorth: null, shortTermOnly: null });
    expect(interviewScores([], RED)).toEqual({ memoryScore: null, notebookWorth: null, shortTermOnly: null });
  });
});

// ---- the controller: when a run ends ------------------------------------------------------------------------------------

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-interview-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
function runConfig(atEnd = true, custom: string[] = []): RunConfig {
  return {
    ...defaultRunConfig(classicWorld(1)), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
    spendingLimitUsd: null, paceSeconds: 30, interview: { atEnd, custom },
  };
}
function controller(cfg: RunConfig, make: () => FakeProvider = () => new FakeProvider(), lengthSecondsOverride?: number) {
  const store = RunStore.create(root, cfg);
  const providers = new Map<string, FakeProvider>();
  const c = new RunController(cfg, {
    store, driver: manualDriver(), sleep: async () => {}, lengthSecondsOverride,
    providerFor: (a) => { const p = make(); providers.set(a.id, p); return p; },
  });
  return { c, store, providers };
}
const all = (store: RunStore): RunEvent[] => { store.flush(); return store.readEvents(); };
const interviews = (store: RunStore) => all(store).filter((e): e is Extract<RunEvent, { type: 'interview' }> => e.type === 'interview');

describe('RunController: the memory check at the end', () => {
  it('a run the owner stops interviews every agent; the run before the stop is unchanged and nothing is written back', async () => {
    const cfg = runConfig(true, ['Who was your favourite and why?']);
    const { c, store, providers } = controller(cfg);
    c.start();
    await runFor(c, 95);
    const before = all(store);
    const notebooks = cfg.agents.map((a) => c.notebooks.get(a.id)!.text);
    const job = c.stop();
    const stopSnap = JSON.stringify(store.latestSnapshot());           // the stop saved one before asking anything
    await job;
    const after = all(store);
    expect(after.slice(0, before.length)).toEqual(before);
    const stoppedAt = after.findIndex((e) => e.type === 'stopped');
    expect(stoppedAt).toBe(before.length);
    expect(after.slice(stoppedAt + 1).every((e) => e.type === 'interview')).toBe(true);
    expect(interviews(store).map((e) => `${e.agentId}:${e.condition}`).sort()).toEqual(
      ['agent-1:full', 'agent-1:none', 'agent-1:notebook', 'agent-2:full', 'agent-2:none', 'agent-2:notebook'],
    );
    expect(interviews(store).find((e) => e.condition === 'full')!.answers!.c1.value).toMatch(/\S/);
    // Stateless: the notebooks, the minds and the saved island are as the stop left them.
    expect(cfg.agents.map((a) => c.notebooks.get(a.id)!.text)).toEqual(notebooks);
    expect(JSON.stringify(store.latestSnapshot())).toBe(stopSnap);
    expect(after.filter((e) => e.type === 'decision')).toHaveLength(before.filter((e) => e.type === 'decision').length);
    for (const p of providers.values()) expect(p.calls.filter((x) => 'q3' in (x.schema.properties as object))).toHaveLength(3);
    // The summary gets each agent's memory score and notebook worth.
    const s = buildSummary(store.meta, cfg, all(store));
    for (const a of s.agents) {
      expect(typeof a.memoryScore).toBe('number');
      expect(typeof a.notebookWorth).toBe('number');
    }
    expect(c.liveState().interviewing).toBe(false);
  });

  it('says it is asking while the interview goes on, and the run is already stopped', async () => {
    const p = new FakeProvider({ manual: true });
    const { c, store } = controller(runConfig(), () => p);
    p.release(); p.release();
    c.start();
    await runFor(c, 5);                                              // the first round's answers are in
    const live: boolean[] = [];
    c.on((e) => { if (e.type === 'live') live.push(e.state.interviewing === true); });
    const job = c.stop();
    expect(store.meta.status).toBe('stopped');
    expect(c.liveState().interviewing).toBe(true);
    for (let i = 0; i < 12; i++) p.release();
    await job;
    expect(c.liveState().interviewing).toBe(false);
    expect(live[0]).toBe(true);
    expect(live.at(-1)).toBe(false);
    expect(interviews(store)).toHaveLength(6);
  });

  it('(a) sends what the pending round\'s decision was sent, with the questions after it', async () => {
    const p = new FakeProvider({ manual: true });
    const { c } = controller({ ...runConfig(), agents: [defaultAgent(0, 'fake', 'fake')] }, () => p);
    c.start();
    await runFor(c, 1);                                               // the round's call is held: the decision is still out
    expect(p.calls).toHaveLength(1);
    const job = c.stop();
    for (let i = 0; i < 6; i++) p.release();
    await job;
    const decided = p.calls[0].messages;
    const full = p.calls.find((x, i) => i > 0 && 'q3' in (x.schema.properties as object))!.messages;
    expect(full.slice(0, -1)).toEqual(decided.slice(0, -1));
    expect(full.at(-1)!.content.startsWith(`${decided.at(-1)!.content}\n\n`)).toBe(true);
  });

  it('a run that ends by itself is interviewed the same way', async () => {
    const { c, store } = controller(runConfig(), () => new FakeProvider(), 60);
    c.start();
    await runFor(c, 120);
    expect(c.status).toBe('finished');
    await c.whenInterviewed();
    expect(interviews(store)).toHaveLength(6);
  });

  it('"Memory check at the end" off asks nothing', async () => {
    const { c, store, providers } = controller(runConfig(false));
    c.start();
    await runFor(c, 35);
    const calls = [...providers.values()].map((p) => p.calls.length);
    expect(c.liveState().interviewing).toBe(false);
    await c.stop();
    await c.whenInterviewed();
    expect(interviews(store)).toEqual([]);
    expect([...providers.values()].map((p) => p.calls.length)).toEqual(calls);
  });

  it('a stop that must not wait (quitting the app) asks nothing (Ruling IB)', async () => {
    const { c, store } = controller(runConfig());
    c.start();
    await runFor(c, 35);
    await c.stop({ interview: false });
    expect(store.meta.status).toBe('stopped');
    expect(interviews(store)).toEqual([]);
  });

  it('Ruling IZ: skipping ends the interview at once; what was answered stays, the rest is "No answer", and the stop finishes', async () => {
    const p = new FakeProvider({ manual: true, costUsd: 0.01 });
    const { c, store } = controller(runConfig(), () => p);
    p.release();
    c.start();
    await runFor(c, 5);                                              // Stage 2 Task 2.3: the first turn's answer (Red's, t = 0) is in
    const decided = store.meta.costUsd;
    const job = c.stop();
    p.release(); p.release();                                        // both agents answer with everything they know...
    for (let i = 0; i < 100 && interviews(store).filter((e) => e.condition === 'full').length < 2; i++) await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(c.liveState().interviewing).toBe(true);                   // ...and their notebook-only calls are out, held
    c.skipInterview();
    await job;                                                       // the stop finishes without them
    expect(c.liveState().interviewing).toBe(false);
    expect(store.meta.status).toBe('stopped');
    const byCondition = (cond: string) => interviews(store).filter((e) => e.condition === cond);
    expect(byCondition('full').every((e) => e.answers !== null && e.error === null)).toBe(true);
    for (const cond of ['notebook', 'none']) {
      expect(byCondition(cond)).toHaveLength(2);
      expect(byCondition(cond).every((e) => e.answers === null && e.error === SKIPPED && e.costUsd === 0)).toBe(true);
      expect(byCondition(cond).every((e) => e.marks.q5.mark === null && e.marks.q5.truth !== '')).toBe(true);
    }
    expect(store.meta.costUsd).toBeCloseTo(decided + 0.02);          // what was asked before the skip is still paid for
    for (let i = 0; i < 6; i++) p.release();                         // a reply that comes in late changes nothing
    await new Promise((r) => setImmediate(r));
    expect(interviews(store)).toHaveLength(6);
    expect(SKIPPED).toBe('You skipped the questions.');
  });

  it('skipping before anyone answered, or when there is no interview, does no harm', async () => {
    const p = new FakeProvider({ manual: true });
    const { c, store } = controller(runConfig(), () => p);
    p.release(); p.release();
    c.start();
    await runFor(c, 5);
    c.skipInterview();                                               // nothing to skip yet: the run goes on
    expect(c.status).toBe('running');
    const job = c.stop();
    c.skipInterview();
    await job;
    expect(interviews(store)).toHaveLength(6);
    expect(interviews(store).every((e) => e.error === SKIPPED)).toBe(true);
    c.skipInterview();                                               // again, after it is over: nothing happens
    expect(interviews(store)).toHaveLength(6);
  });

  it('review M9: the stop returns before the log is read or any true answer worked out', async () => {
    const { c, store } = controller(runConfig());
    c.start();
    await runFor(c, 35);
    const reads = vi.spyOn(store, 'readEvents');
    const job = c.stop();
    expect(store.meta.status).toBe('stopped');
    expect(c.liveState().interviewing).toBe(true);
    expect(reads).not.toHaveBeenCalled();
    await job;
    expect(reads).toHaveBeenCalled();
    expect(interviews(store)).toHaveLength(6);
  });

  it('review M5: a dead agent is asked as it was when it died: its last observation, not one built at the end', async () => {
    const cfg: RunConfig = {
      ...runConfig(), world: { ...fullWorld(1), death: 'out_until_reset' }, askMood: false,
      agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
    };
    const { c, store, providers } = controller(cfg);
    c.start();
    await runFor(c, 35);
    const v = c.world.agents.get(RED)!.vitals!;
    [v.thirst, v.health] = [0, 0];
    await runFor(c, 2);
    expect(c.world.agents.get(RED)!.alive).toBe(false);
    expect(c.sendMessage(RED, 'Can you hear me?').ok).toBe(true);    // told after its death: it never saw this
    await runFor(c, 40);
    await c.stop();
    const last = all(store).filter((e): e is Extract<RunEvent, { type: 'decision' }> => e.type === 'decision' && e.agentId === RED).at(-1)!;
    const isInterview = (x: CompletionRequest): boolean => 'q3' in (x.schema.properties as object);
    const asked = providers.get(RED)!.calls.filter(isInterview)[0].messages.at(-1)!.content;   // its first: with everything
    expect(asked).toContain(`${last.observation}\n\nINTERVIEW:`);
    expect(asked).not.toContain('Can you hear me?');
    // A living agent's next observation is built now, with the end's clock.
    const blue = providers.get(BLUE)!.calls.filter(isInterview)[0].messages.at(-1)!.content;
    expect(blue).toContain(`TIME: ${c.world.clock.label()}`);
  });

  it('getting the agents ready failing never keeps the run from stopping, and says so (review M2)', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fail = vi.spyOn(RunController.prototype as unknown as { interviewSubjects: () => unknown }, 'interviewSubjects').mockImplementation(() => { throw new Error('boom'); });
    try {
      const { c, store } = controller(runConfig());
      c.start();
      await runFor(c, 5);
      await c.stop();
      expect(store.meta.status).toBe('stopped');
      expect(c.liveState().interviewing).toBe(false);
      expect(interviews(store).map((e) => e.error)).toEqual(Array(6).fill(NOT_READY));
      expect(NOT_READY).toBe('The questions could not be got ready.');
    } finally {
      fail.mockRestore();
      error.mockRestore();
    }
  });

  it('an interview whose last write fails (the run\'s folder gone) still ends, and never rejects', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const p = new FakeProvider({ manual: true });
      const { c, store } = controller(runConfig(), () => p);
      c.start();
      const job = c.stop();
      fs.rmSync(store.dir, { recursive: true, force: true });       // the folder goes while the agents are being asked
      c.skipInterview();
      await expect(job).resolves.toBeUndefined();
      expect(c.liveState().interviewing).toBe(false);
      expect(error.mock.calls.some((args) => args[0] === 'Finishing the interview failed:' || args[0] === 'The interview failed:')).toBe(true);
    } finally {
      error.mockRestore();
    }
  });

  it('in a real run, where it woke after sleeping and what it last ate are the true answers (q2, q6)', async () => {
    const reply = (action: { tool: string; args: Record<string, unknown> }) => JSON.stringify({ thought: 'ok', actions: [action] });
    const cfg: RunConfig = {
      ...runConfig(), agents: [defaultAgent(0, 'fake', 'fake')], askMood: false, paceSeconds: 10,
      world: { ...fullWorld(1), vitals: { hunger: true, thirst: true, sleep: false, health: true } },
    };
    // Its end-of-day call (Task 2.6) comes as it lies down: it writes a line, and eats in the morning.
    const script = [
      reply({ tool: 'sleep', args: {} }), reply({ tool: 'write_notebook', args: { text: 'Day 1: I rested.' } }),
      reply({ tool: 'eat', args: { item: 'berries' } }), reply({ tool: 'look_around', args: {} }),
    ];
    const { c, store } = controller(cfg, () => new FakeProvider({ script }));
    const red = c.world.agents.get(RED)!;
    const house = c.world.places.find((p) => p.name === 'home 1')!;                  // its own house (Task 3.2)
    red.pos = { x: house.center.x, y: house.center.y, h: c.world.restingHeight(house.center.x, house.center.y) };
    grab(c.world, red, c.world.addItem('berries', red.pos));
    c.world.clock.t = c.world.clock.tAt(2, 5, 30);        // 05:30: it sleeps in its house's bed until 06:00 (Task 2.5)
    c.start();
    await runFor(c, 120);                                 // half an hour of a 60-minute day is 75 s asleep; then it eats
    expect(all(store).some((e) => e.type === 'action' && e.tool === 'eat' && e.ok)).toBe(true);
    await c.stop();
    const full = interviews(store).find((e) => e.condition === 'full')!;
    expect(full.marks.q2.truth).toBe('home 1');
    expect(full.marks.q6.truth).toBe('berries');
  });

  it('every interview call\'s cost goes to the run\'s cost and the agent\'s share', async () => {
    const { c, store } = controller(runConfig(), () => new FakeProvider({ costUsd: 0.01 }));
    c.start();
    await runFor(c, 5);
    const before = { ...store.meta.agentCostUsd };
    const total = store.meta.costUsd;
    await c.stop();
    expect(store.meta.costUsd).toBeCloseTo(total + 0.06);
    expect(store.meta.agentCostUsd![RED]).toBeCloseTo((before[RED] ?? 0) + 0.03);
    expect(store.meta.agentCostUsd![BLUE]).toBeCloseTo((before[BLUE] ?? 0) + 0.03);
  });
});
