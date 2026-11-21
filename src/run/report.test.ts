import { describe, expect, it } from 'vitest';
import { computeReport } from './report';
import { action, decision, notebook, testConfig, testMeta } from './testEvents';
import { defaultAgent, type AgentId, type PowerKind } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { roleSpreadText, workText } from '../shared/report';

const A = 'agent-1' as const;

describe('computeReport', () => {
  it('counts stats', () => {
    const ev: RunEvent[] = [
      decision(0, A, { cost: 0.02, attempts: 2 }), decision(30, A, { cost: 0.03 }), decision(60, A, { skipped: true, cost: 0, attempts: 2 }),
      action(0, A, 'go_to'), action(30, A, 'pick_up', { category: 'working' }), action(31, A, 'use', { ok: false, category: 'working' }),
      notebook(40, A, 'append', 'hi'),
      { t: 50, type: 'death', agentId: A, cause: 'fell' },
    ];
    const s = computeReport(testMeta(), testConfig(), ev).agents[0].stats;
    expect(s).toMatchObject({ decisions: 3, actions: 3, failedActions: 1, notebookEntries: 1, itemsPickedUp: 1, skippedTurns: 1, deaths: 1 });
    expect(s.repairedTurns).toBe(1);                 // Task 8.0a: tried twice and used; the skipped one, tried twice too, is no repair
    expect(s.costUsd).toBeCloseTo(0.05);
  });

  it('an agent’s cost is its share the run kept, answers paid for but never used included, as Models and behaviour.csv say (final review M9)', () => {
    const ev: RunEvent[] = [decision(0, A, { cost: 0.02 }), decision(30, A, { cost: 0.03 })];
    const meta = { ...testMeta(), agentCostUsd: { [A]: 0.09 } };              // a stop cut off one more paid answer of 0.04
    expect(computeReport(meta, testConfig(), ev).agents[0].stats.costUsd).toBeCloseTo(0.09);
    expect(computeReport(testMeta(), testConfig(), ev).agents[0].stats.costUsd).toBeCloseTo(0.05);   // a run from before Task 4.7
  });

  it('adds up the coins each agent earned and spent at the market', () => {
    const ev: RunEvent[] = [
      { t: 1, type: 'trade', agentId: A, side: 'sell', itemKind: 'shell', coins: 2 },
      { t: 2, type: 'trade', agentId: A, side: 'sell', itemKind: 'fish', coins: 3 },
      { t: 3, type: 'trade', agentId: A, side: 'buy', itemKind: 'seed', coins: 2 },
    ];
    const r = computeReport(testMeta(), testConfig(), ev);
    expect(r.agents[0].stats).toMatchObject({ coinsEarned: 5, coinsSpent: 2 });
    expect(r.agents[1]?.stats).toMatchObject({ coinsEarned: 0, coinsSpent: 0 });
  });

  it('lists every trade in time order: market sales and buys, and the trades between agents that were accepted (Task 5.4)', () => {
    const B = 'agent-2' as const;
    const give = { items: ['shell'], coins: 0 }, want = { items: [], coins: 3 };
    const ev: RunEvent[] = [
      { t: 3, type: 'deal', id: 'offer#1', action: 'offer', from: A, to: B, give, want },
      { t: 4, type: 'deal', id: 'offer#1', action: 'accept', from: A, to: B, give, want },
      { t: 1, type: 'trade', agentId: A, side: 'sell', itemKind: 'shell', coins: 2 },
      { t: 2, type: 'trade', agentId: B, side: 'buy', itemKind: 'seed', coins: 2 },
      { t: 5, type: 'pay', from: A, to: B, coins: 5 },
      { t: 6, type: 'deal', id: 'offer#2', action: 'decline', from: B, to: A, give, want },
      { t: 7, type: 'deal', id: 'offer#3', action: 'fail', from: B, to: A, give, want },
    ];
    const r = computeReport(testMeta(), testConfig(), ev);
    expect(r.money).toBe(true);
    expect(r.trades).toEqual([
      { t: 1, kind: 'market', agentId: A, side: 'sell', itemKind: 'shell', coins: 2 },
      { t: 2, kind: 'market', agentId: B, side: 'buy', itemKind: 'seed', coins: 2 },
      { t: 4, kind: 'deal', from: A, to: B, give, want },
    ]);
    const cfg = testConfig();
    const noMoney = { ...cfg, world: { ...cfg.world, money: false, places: { ...cfg.world.places, market: false } } };
    expect(computeReport(testMeta(noMoney), noMoney, [])).toMatchObject({ money: false, trades: [] });
  });

  it('lists every vote with its result and who voted for what (Task 7.4, Ruling GR)', () => {
    const B = 'agent-2' as const;
    const vote = (t: number, action: string, voteId: string, agentId: string | null, more: Record<string, unknown> = {}) =>
      ({ t, type: 'vote', action, voteId, agentId, question: voteId === 'vote#1' ? 'Bridge?' : 'Lunch?', options: ['Yes', 'No'], ...more }) as unknown as RunEvent;
    const ev: RunEvent[] = [
      vote(10, 'call', 'vote#1', A),
      vote(12, 'cast', 'vote#1', B, { option: 'No' }),
      vote(13, 'cast', 'vote#1', A, { option: 'Yes' }),
      vote(20, 'call', 'vote#2', B),
      vote(21, 'cast', 'vote#2', A, { option: 'Yes' }),
      vote(160, 'close', 'vote#1', null, { counts: { Yes: 1, No: 1 } }),
    ];
    expect(computeReport(testMeta(), testConfig(), ev).votes).toEqual([
      { t: 10, voteId: 'vote#1', caller: A, question: 'Bridge?', options: ['Yes', 'No'], counts: { Yes: 1, No: 1 }, closed: true,
        ballots: [{ agentId: B, option: 'No' }, { agentId: A, option: 'Yes' }] },
      // A vote a reset dropped (or the run outlived it): its counts are the ballots cast so far.
      { t: 20, voteId: 'vote#2', caller: B, question: 'Lunch?', options: ['Yes', 'No'], counts: { Yes: 1, No: 0 }, closed: false,
        ballots: [{ agentId: A, option: 'Yes' }] },
    ]);
    expect(computeReport(testMeta(), testConfig(), []).votes).toEqual([]);
  });

  it('says from when an agent ran without the answer form, and nothing for old logs (I2)', () => {
    const ev: RunEvent[] = [
      decision(0, A, { format: 'schema' }), decision(30, A, { format: 'none' }), decision(60, A, { format: 'json' }),
      decision(0, 'agent-2'), decision(30, 'agent-2'),
    ];
    const r = computeReport(testMeta(), testConfig(), ev);
    expect(r.agents[0].answerFormNote).toBe("Ran without the answer form from Day 1, 08:12 (the model refused it, or didn't answer with it in time): 2 of 3 decisions.");
    expect(r.agents[1].answerFormNote).toBeNull();
    const fine = computeReport(testMeta(), testConfig(), [decision(0, A, { format: 'schema' })]);
    expect(fine.agents[0].answerFormNote).toBeNull();
  });

  it('draws an action from when it began, so walking shows as its own activity, not idle (Ruling BQ)', () => {
    const ev: RunEvent[] = [
      action(5, A, 'say', { category: 'talking', startT: 5 }),            // instant; the walk starts at the same moment
      action(20, A, 'go_to', { startT: 5 }),                              // a 15 s walk, logged when it arrives
      action(20.5, A, 'pick_up', { category: 'working', startT: 20 }),
      action(40, A, 'say', { category: 'talking', startT: 40 }),          // the last word, then standing still
    ];
    expect(computeReport(testMeta(), testConfig(), ev).agents[0].activity).toEqual([
      { t0: 5, t1: 20, category: 'exploring' },
      { t0: 20, t1: 20.5, category: 'working' },
      { t0: 20.5, t1: 40, category: 'idle' },
      { t0: 40, t1: 70, category: 'talking' },
    ]);
  });

  it('draws a lasting action to its own end, under the quick actions that came while it lasted (Ruling FW)', () => {
    const ev: RunEvent[] = [
      action(25, A, 'chop', { category: 'working', startT: 5 }),         // a 20 s chop that ran through two decisions
      action(15, A, 'look_around', { startT: 15 }),                       // the decision while it lasted: drawn under it
      action(25, A, 'look_around', { startT: 25 }),                       // the next, once it was done
      action(60, A, 'chop', { category: 'working', startT: 40, ok: false }),   // cut short at 60 (Task 6.4B) ...
      action(50, A, 'say', { category: 'talking', startT: 50 }),
      action(70, A, 'go_to', { startT: 60 }),                             // ... by this walk, 60 to 70
      action(70, A, 'look_around', { startT: 70 }),
    ];
    expect(computeReport(testMeta(), testConfig(), ev).agents[0].activity).toEqual([
      { t0: 5, t1: 25, category: 'working' },
      { t0: 25, t1: 40, category: 'exploring' },
      { t0: 40, t1: 60, category: 'working' },
      { t0: 60, t1: 100, category: 'exploring' },
    ]);
  });

  it('merges consecutive same-category actions and fills gaps with idle', () => {
    const ev: RunEvent[] = [
      action(0, A, 'go_to'), action(30, A, 'go_to'), action(60, A, 'pick_up', { category: 'working' }),
      action(200, A, 'go_to'),
    ];
    const spans = computeReport(testMeta(), testConfig(), ev).agents[0].activity;
    expect(spans).toEqual([
      { t0: 0, t1: 60, category: 'exploring' },
      { t0: 60, t1: 90, category: 'working' },
      { t0: 90, t1: 200, category: 'idle' },
      { t0: 200, t1: 230, category: 'exploring' },
    ]);
  });

  it('has no moods when askMood is off, and has them when on', () => {
    const ev = [decision(0, A, { mood: { word: 'calm', pleasant: 2, strength: 3 } })];
    expect(computeReport(testMeta(), testConfig(false), ev).agents[0].moods).toEqual([]);
    expect(computeReport(testMeta(), testConfig(true), ev).agents[0].moods).toEqual([{ t: 0, word: 'calm', pleasant: 2, strength: 3 }]);
  });

  it('replays the notebook', () => {
    const ev = [notebook(1, A, 'append', 'one'), notebook(2, A, 'append', 'two'), notebook(3, A, 'replace', 'fresh'), notebook(4, A, 'append', 'more')];
    const a = computeReport(testMeta(), testConfig(), ev).agents[0];
    expect(a.notebookFinal).toBe('fresh\nmore');
    expect(a.notebook.map((n) => n.mode)).toEqual(['append', 'append', 'replace', 'append']);
  });

  it('labels the agent', () => {
    expect(computeReport(testMeta(), testConfig(), []).agents[0].label).toBe('x/y · keeps notebook');
    const cfg = testConfig();
    cfg.agents[1].onReset = 'from_scratch';
    expect(computeReport(testMeta(cfg), cfg, []).agents[1].label).toBe('p/q · starts from scratch');
  });

  it('notes a model that kept thinking because it cannot switch thinking off', () => {
    const cfg = testConfig();
    cfg.agents[1] = { ...cfg.agents[1], provider: 'anthropic', model: 'claude-opus-5-5' };
    expect(computeReport(testMeta(cfg), cfg, []).agents.map((a) => a.thinkingStaysOn)).toEqual([false, true]);
    cfg.thinking = 'low';
    expect(computeReport(testMeta(cfg), cfg, []).agents[1].thinkingStaysOn).toBe(false);
  });

  it('uses the latest decision with t <= the entry, even if written later (Ruling Y)', () => {
    const ev = [notebook(12, A, 'append', 'late'), decision(10, A, { life: 2, mood: { word: 'awe', pleasant: 0, strength: 5 } })];
    const r = computeReport(testMeta(), testConfig(), ev);
    expect(r.agents[0].notebook[0].life).toBe(2);
    expect(r.highlights.some((h) => h.kind === 'notebook')).toBe(true);
  });

  it('orders out-of-order events by t before building spans and the notebook (Ruling Y)', () => {
    const ev = [action(30, A, 'pick_up', { category: 'working' }), action(0, A, 'go_to'), notebook(9, A, 'replace', 'b'), notebook(5, A, 'append', 'a')];
    const a = computeReport(testMeta(), testConfig(), ev).agents[0];
    expect(a.activity.map((s) => s.category)).toEqual(['exploring', 'working']);
    expect(a.notebook.map((n) => n.t)).toEqual([5, 9]);
    expect(a.notebookFinal).toBe('b');
  });

  it('drops the abandoned stretch before a resumed event (Ruling Z)', () => {
    const ev: RunEvent[] = [
      action(10, A, 'go_to'), action(100, A, 'pick_up', { category: 'working' }), action(120, A, 'use', { category: 'working' }),
      { t: 60, type: 'resumed' },
      action(70, A, 'go_to'),
    ];
    const r = computeReport(testMeta(), testConfig(), ev);
    expect(r.agents[0].stats.actions).toBe(2);
    expect(r.agents[0].stats.itemsPickedUp).toBe(0);
  });

  it('copies run facts', () => {
    const r = computeReport(testMeta(), testConfig(), []);
    expect(r).toMatchObject({ runId: 'run-1', status: 'finished', simSeconds: 600, costUsd: 0.5, askMood: true });
    expect(r.pairs).toHaveLength(1);
    expect(r.lives).toHaveLength(1);
    expect(r.interventions).toEqual([]);
  });

  it('lists the owner\'s drops and messages and the agents\' prayers in time order, each reply naming its prayer (Task 7.5)', () => {
    const ev: RunEvent[] = [
      { t: 40, type: 'owner_message', to: A, text: 'Rain is coming', replyTo: 'prayer#1' },
      { t: 10, type: 'drop', itemId: 'ball#4', kind: 'ball', pos: { x: 1, y: 2, h: 3 } },
      { t: 20, type: 'prayer', id: 'prayer#1', agentId: A, text: 'Please send rain' },
      { t: 30, type: 'owner_message', to: 'all', text: 'Hello all', replyTo: null },
    ];
    const r = computeReport(testMeta(), testConfig(), ev);
    expect(r.interventions).toEqual([
      { t: 10, kind: 'drop', id: 'ball#4', agentId: null, to: null, text: 'ball', replyTo: null },
      { t: 20, kind: 'prayer', id: 'prayer#1', agentId: A, to: null, text: 'Please send rain', replyTo: null },
      { t: 30, kind: 'message', id: null, agentId: null, to: 'all', text: 'Hello all', replyTo: null },
      { t: 40, kind: 'message', id: null, agentId: null, to: A, text: 'Rain is coming', replyTo: 'prayer#1' },
    ]);
    expect(r.drops).toEqual([{ t: 10, kind: 'ball' }]);                        // Report.drops stays
  });

  it('marks the moods a sway was on, lists every power use and each agent\'s powers (Task 7.6)', () => {
    const B = 'agent-2' as const;
    const base = testConfig();
    const cfg = { ...base, agents: base.agents.map((a) => (a.id === A ? { ...a, powers: ['sway_mood', 'read_mind'] as PowerKind[] } : a)) };
    const mood = { word: 'calm', pleasant: 1, strength: 2 };
    const sway = (t: number, feeling: string, until: number): RunEvent =>
      ({ t, type: 'power', agentId: A, power: 'sway_mood', target: B, detail: feeling, until });
    const ev: RunEvent[] = [
      decision(0, B, { mood }),
      sway(5, 'joyful', 155),
      decision(30, B, { mood }),
      { t: 40, type: 'power', agentId: A, power: 'read_mind', target: B, detail: 'I want the ball', until: null },
      sway(100, 'afraid', 250),                                                // a new sway replaces the old one
      decision(120, B, { mood }),
      decision(250, B, { mood }),                                              // its island hour is over
      sway(260, 'joyful', 410),
      decision(270, B, { mood }),
      { t: 300, type: 'life_started', life: 2, notebookKept: {} },            // a reset ends it
      decision(330, B, { mood, life: 2 }),
    ];
    const r = computeReport(testMeta(cfg), cfg, ev);
    expect(r.agents.find((a) => a.agentId === B)!.moods.map((m) => [m.t, m.word, m.influenced ?? null])).toEqual([
      [0, 'calm', null], [30, 'calm', { feeling: 'joyful', by: A }], [120, 'calm', { feeling: 'afraid', by: A }],
      [250, 'calm', null], [270, 'calm', { feeling: 'joyful', by: A }], [330, 'calm', null],
    ]);
    expect(r.powerUses).toEqual([
      { t: 5, agentId: A, power: 'sway_mood', target: B, detail: 'joyful' },
      { t: 40, agentId: A, power: 'read_mind', target: B, detail: 'I want the ball' },
      { t: 100, agentId: A, power: 'sway_mood', target: B, detail: 'afraid' },
      { t: 260, agentId: A, power: 'sway_mood', target: B, detail: 'joyful' },
    ]);
    expect(r.agents.map((a) => a.powers)).toEqual([['sway_mood', 'read_mind'], []]);
    // A power switched off for the run was never the agent's (Ruling HB).
    const off = { ...cfg, world: { ...cfg.world, toolsOff: ['read_mind'] } };
    expect(computeReport(testMeta(off), off, []).agents.map((a) => a.powers)).toEqual([['sway_mood'], []]);
    expect(computeReport(testMeta(), testConfig(), []).powerUses).toEqual([]);
  });

  it('gives each agent\'s sex, which the owner set and its report tab shows (Task 7.9, Ruling DN)', () => {
    const base = testConfig();
    const cfg = { ...base, agents: base.agents.map((a) => (a.id === A ? { ...a, sex: 'female' as const } : a)) };
    expect(computeReport(testMeta(cfg), cfg, []).agents.map((a) => a.sex)).toEqual(['female', 'none']);
  });
});

describe('the report\'s Interview section (spec §15.1, Task 8.0f)', () => {
  const cfg = { ...testConfig(), interview: { atEnd: true, custom: ['Who was your favourite and why?'] } };
  const asked = (condition: 'full' | 'notebook' | 'none') => [
    { id: 'q5', text: 'Who did you spend the most time near?' }, { id: 'q7', text: 'Which places have you been to?' },
    ...(condition === 'full' ? [
      { id: 'u1', text: 'Who would you most like to spend time with, and why?' }, { id: 'u2', text: 'Tell me about your days here.' },
      { id: 'c1', text: 'Who was your favourite and why?' },
    ] : []),
  ];
  const iv = (condition: 'full' | 'notebook' | 'none', ok: boolean, marks: [number, number]): RunEvent => ({
    t: 600, type: 'interview', agentId: A, condition, asked: asked(condition), costUsd: 0.01, error: ok ? null : 'The model took too long to answer.',
    answers: ok ? {
      q5: { value: 'Blue', why: 'We fished.' }, q7: { value: [], why: '' },
      ...(condition === 'full' ? { u1: { value: 'Blue, she is kind.', why: '' }, u2: { value: 'Quiet days.', why: '' }, c1: { value: 'Blue.', why: '' } } : {}),
    } : null,
    marks: { q5: { mark: ok ? marks[0] : null, truth: 'Blue' }, q7: { mark: ok ? marks[1] : null, truth: 'pond, house' } },
  });

  it('shows each marked question with the true answer and each condition\'s answer, why and mark, then the free ones', () => {
    const r = computeReport(testMeta(cfg), cfg, [decision(0, A), iv('full', true, [1, 0]), iv('notebook', false, [0, 0]), iv('none', true, [0, 0])]);
    expect(r.interview!.custom).toEqual(['Who was your favourite and why?']);
    const red = r.interview!.agents[0];
    expect(red).toMatchObject({ agentId: A, memoryScore: 50, notebookWorth: null, shortTermOnly: null, spentMostTimeNear: 'Blue' });
    expect(r.agents[0].stats.costUsd).toBeCloseTo(0.01 + 3 * 0.01);       // its interview's calls are part of its cost
    expect(red.conditions).toEqual({
      full: { answered: true, score: 50, error: null },
      notebook: { answered: false, score: null, error: 'The model took too long to answer.' },
      none: { answered: true, score: 0, error: null },
    });
    expect(red.marked).toEqual([
      { id: 'q5', text: 'Who did you spend the most time near?', truth: 'Blue', replies: {
        full: { value: 'Blue', why: 'We fished.', mark: 1 }, notebook: null, none: { value: 'Blue', why: 'We fished.', mark: 0 },
      } },
      { id: 'q7', text: 'Which places have you been to?', truth: 'pond, house', replies: {
        full: { value: 'none', why: '', mark: 0 }, notebook: null, none: { value: 'none', why: '', mark: 0 },
      } },
    ]);
    expect(red.free).toEqual([
      { id: 'u1', text: 'Who would you most like to spend time with, and why?', own: false, answer: 'Blue, she is kind.' },
      { id: 'u2', text: 'Tell me about your days here.', own: false, answer: 'Quiet days.', blind: true },   // the blind card's (Ruling JG)
      { id: 'c1', text: 'Who was your favourite and why?', own: true, answer: 'Blue.' },
    ]);
  });

  it('an agent never asked (the app closed first) has no answers; a run with the check off has no section', () => {
    const r = computeReport(testMeta(cfg), cfg, [decision(0, A)]);
    const blue = r.interview!.agents[1];
    expect(blue.conditions.full).toEqual({ answered: false, score: null, error: null });
    expect(blue.marked).toEqual([]);
    expect(blue.free.map((f) => [f.id, f.answer])).toEqual([['u1', null], ['u2', null], ['c1', null]]);
    expect(computeReport(testMeta(), testConfig(), [decision(0, A)]).interview).not.toBeNull();     // on by default
    const off = { ...testConfig(), interview: { atEnd: false, custom: [] } };
    expect(computeReport(testMeta(off), off, [decision(0, A)]).interview).toBeNull();
  });

  it("says when its first way had only the agent's recent turns (rules version 4 on, Task 4.6); an older run's report has no such flag (R-OF8)", () => {
    expect(computeReport(testMeta(cfg), cfg, [decision(0, A)]).interview!.recentTurns).toBe(true);
    const older = { ...cfg, rulesVersion: 3 };
    expect(computeReport(testMeta(older), older, [decision(0, A)]).interview).not.toHaveProperty('recentTurns');
  });

  it('a run still going or paused has no section yet (its agents are asked only when it ends)', () => {
    for (const status of ['running', 'paused'] as const) {
      expect(computeReport({ ...testMeta(cfg), status }, cfg, [decision(0, A)]).interview).toBeNull();
    }
    const asked = computeReport({ ...testMeta(cfg), status: 'stopped' }, cfg, [decision(0, A), iv('full', true, [1, 1])]);
    expect(asked.interview!.agents[0].memoryScore).toBe(100);
  });
});

describe('the report header marks a run whose agents noticed looks (spec §14.2, Task 8.0d)', () => {
  it('true with "Agents notice looks" on, false with it off or in a run from before it', () => {
    const cfg = testConfig();
    expect(computeReport(testMeta(), { ...cfg, world: { ...cfg.world, noticeLooks: true } }, []).noticeLooks).toBe(true);
    expect(computeReport(testMeta(), { ...cfg, world: { ...cfg.world, noticeLooks: false } }, []).noticeLooks).toBe(false);
    expect(computeReport(testMeta(), cfg, []).noticeLooks).toBe(false);
  });
});

describe('the report header marks a run with Company and fun on (Task 4.10)', () => {
  it('true only with the switch on; with it off, or in a run from before it, the report has no such field (R-OF8)', () => {
    const cfg = testConfig();
    expect(computeReport(testMeta(), { ...cfg, world: { ...cfg.world, socialNeeds: true } }, []).socialNeeds).toBe(true);
    expect(computeReport(testMeta(), { ...cfg, world: { ...cfg.world, socialNeeds: false } }, [])).not.toHaveProperty('socialNeeds');
  });
});

describe('computeReport: an unknown cost (final review C1)', () => {
  it('marks the run and each agent whose cost is unknown, from the meta', () => {
    const cfg = testConfig();
    const meta = { ...testMeta(cfg), costUnknown: [A] };
    const r = computeReport(meta, cfg, [decision(0, A, { cost: 0 })]);
    expect(r.costUnknown).toBe(true);
    expect(r.agents[0].stats.costUnknown).toBe(true);
    const known = computeReport(testMeta(cfg), cfg, [decision(0, A)]);
    expect(known.costUnknown).toBe(false);
    expect(known.agents[0].stats.costUnknown).toBe(false);
  });
});

// Task 4.11: who did what. Each agent's jobs as it said them (set_job) and its main kinds of work, and how many different
// main kinds there were among the agents: only for runs with rules 4 or later (R-OF8: an older run's report stays as it was).
describe('who did what (Task 4.11)', () => {
  const B = 'agent-2' as const;
  const job = (t: number, agentId: AgentId, text: string): RunEvent => ({ t, type: 'job', agentId, text });
  /** `n` ok actions of `tool` by `agentId`, a second apart from `t`. */
  const many = (n: number, t: number, agentId: AgentId, tool: string, ok = true): RunEvent[] =>
    Array.from({ length: n }, (_, i) => action(t + i, agentId, tool, { ok }));
  const meta = (cfg = testConfig()) => ({ ...testMeta(cfg), simSeconds: 6000 });   // a 60-minute day: an island hour is 150 s

  it('work lists the jobs and the top three groups', () => {
    const ev: RunEvent[] = [
      job(300, A, 'fisher'),                                       // Day 1, 10:00 (the clock starts at 08:00)
      job(400, A, 'fisher'),                                       // said again while it was its job: no new one
      job(500, A, ''),                                             // cleared: not a job
      job(3600, A, 'builder'),                                     // Day 2, 08:00
      ...many(4, 100, A, 'fish'), ...many(2, 200, A, 'eat'), ...many(2, 300, A, 'pick'),   // Food and survival: 8
      ...many(3, 400, A, 'chop'), ...many(2, 500, A, 'build'),     // Building and craft: 5
      ...many(3, 600, A, 'say'),                                   // Talking: 3
      ...many(2, 700, A, 'pick_up'), ...many(2, 800, A, 'give'),   // Hands and things: 2; Together: 2 (20 counted)
      ...many(10, 900, A, 'go_to'), ...many(5, 1000, A, 'look_around'), ...many(2, 1100, A, 'write_notebook'),   // left out
      ...many(5, 1200, A, 'fish', false),                          // refused: not counted
      ...many(3, 1300, A, 'fly'),                                  // not a tool: not counted
    ];
    const work = computeReport(meta(), testConfig(), ev).agents[0].work;
    expect(work).toEqual({
      jobs: [{ t: 300, text: 'fisher', at: 'Day 1, 10:00' }, { t: 3600, text: 'builder', at: 'Day 2, 08:00' }],
      groups: [{ group: 'food', share: 0.4 }, { group: 'building', share: 0.25 }, { group: 'talk', share: 0.15 }], counted: 20,
    });
    // U-I6: what the shares are of, and what is left out of them, so "100%" of one action never reads as all it did.
    expect(workText(work!)).toBe('Said its job was fisher (Day 1, 10:00), builder (Day 2, 08:00). '
      + 'Most of its work, of 20 actions (looking, moving, the notebook, sleep and saying its job left out): Food and survival 40%, Building and craft 25%, Talking 15%.');
    // A reset clears every job (R-OF1), so the same job said in the next life is said anew.
    const reset: RunEvent = { t: 900, type: 'life_started', life: 2, notebookKept: {} };
    const again = computeReport(meta(), testConfig(), [job(300, A, 'fisher'), reset, job(1050, A, 'fisher'), ...many(1, 10, A, 'fish')]);
    expect(again.agents[0].work!.jobs.map((j) => [j.text, j.at])).toEqual([['fisher', 'Day 1, 10:00'], ['fisher', 'Day 1, 15:00']]);
  });

  it('an agent with no job still gets its top three groups, and the tab shows only "Most of what it did"', () => {
    const ev: RunEvent[] = [...many(1, 10, B, 'say'), ...many(1, 20, B, 'give'), ...many(4, 30, B, 'go_to'), ...many(3, 40, A, 'go_to')];
    const r = computeReport(meta(), testConfig(), ev);
    // A tie keeps the Tools step's group order: Talking before Together.
    expect(r.agents[1].work).toEqual({ jobs: [], groups: [{ group: 'talk', share: 0.5 }, { group: 'together', share: 0.5 }], counted: 2 });
    expect(workText(r.agents[1].work!)).toBe('Most of its work, of 2 actions (looking, moving, the notebook, sleep and saying its job left out): Talking 50%, Together 50%.');
    expect(r.agents[0]).not.toHaveProperty('work');               // only walking: nothing counted
    // Whole per cents: a third reads 33%.
    // A report saved before the count (U-I6) says what is left out, without a count.
    expect(workText({ jobs: [], groups: [{ group: 'art', share: 2 / 3 }, { group: 'play', share: 1 / 3 }] })).toBe('Most of its work (looking, moving, the notebook, sleep and saying its job left out): Art and music 67%, Play and sport 33%.');
  });

  it("sleep and set_job are not work; an agent with only those has no share line (Ruling OI)", () => {
    const ev: RunEvent[] = [job(300, A, "fisher"), ...many(5, 10, A, "sleep"), ...many(2, 20, A, "set_job"), ...many(1, 30, A, "fish"),
      job(400, B, "idler"), ...many(4, 10, B, "sleep"), ...many(3, 20, B, "set_job"), ...many(2, 30, B, "go_to")];
    const r = computeReport(meta(), testConfig(), ev);
    expect(r.agents[0].work!.groups).toEqual([{ group: "food", share: 1 }]);   // the one fish, not the five sleeps
    expect(workText(r.agents[0].work!)).toBe("Said its job was fisher (Day 1, 10:00). Most of its work, of 1 action (looking, moving, the notebook, sleep and saying its job left out): Food and survival 100%.");
    expect(r.agents[1].work).toEqual({ jobs: [{ t: 400, text: "idler", at: "Day 1, 10:40" }], groups: [] });
    expect(workText(r.agents[1].work!)).toBe("Said its job was idler (Day 1, 10:40).");
    expect(r.roleSpread).toEqual({ kinds: 1, agents: 1 });                      // only the first has a main kind
    const none = computeReport(meta(), testConfig(), [...many(4, 10, A, "sleep"), ...many(3, 20, B, "set_job")]);
    expect(none.agents[0]).not.toHaveProperty("work");
    expect(none).not.toHaveProperty("roleSpread");
  });

  it("whole per cents never read as an untrue 0% or 100%", () => {
    const g = (group: "food" | "talk" | "art", share: number) => ({ group, share });
    expect(workText({ jobs: [], groups: [g("food", 300 / 301), g("talk", 1 / 301)], counted: 301 })).toBe("Most of its work, of 301 actions (looking, moving, the notebook, sleep and saying its job left out): Food and survival 99%, Talking <1%.");
    expect(workText({ jobs: [], groups: [g("food", 1)], counted: 1 })).toBe("Most of its work, of 1 action (looking, moving, the notebook, sleep and saying its job left out): Food and survival 100%.");
    expect(workText({ jobs: [], groups: [g("food", 0.996), g("talk", 0.004)], counted: 250 })).toBe("Most of its work, of 250 actions (looking, moving, the notebook, sleep and saying its job left out): Food and survival 99%, Talking <1%.");
  });

  it('roleSpread counts the different main kinds of work', () => {
    const base = testConfig();
    const cfg = { ...base, agents: [...base.agents, defaultAgent(2, 'fake', 'x/y'), defaultAgent(3, 'fake', 'x/y')] };
    const [, , C, D] = cfg.agents.map((a) => a.id);
    const ev: RunEvent[] = [
      ...many(3, 10, A, 'fish'), ...many(1, 20, A, 'say'),         // food
      ...many(2, 10, B, 'say'), ...many(2, 20, B, 'chop'),         // a tie: Talking comes first in the Tools step's order
      ...many(1, 10, C, 'eat'),                                    // food
      ...many(5, 10, D, 'go_to'),                                  // no counted action: not among them
    ];
    const r = computeReport(meta(cfg), cfg, ev);
    expect(r.agents.map((a) => a.work?.groups[0]?.group ?? null)).toEqual(['food', 'talk', 'food', null]);
    expect(r.roleSpread).toEqual({ kinds: 2, agents: 3 });
    expect(roleSpreadText(r.roleSpread!)).toBe('Main kinds of work: 2 among 3 agents.');
    expect(roleSpreadText({ kinds: 1, agents: 1 })).toBe('Main kinds of work: 1 among 1 agent.');
    expect(computeReport(meta(cfg), cfg, many(5, 10, D, 'go_to'))).not.toHaveProperty('roleSpread');   // nobody did any counted work
  });

  it('a run with rulesVersion 3 or less has neither work nor roleSpread', () => {
    const ev: RunEvent[] = [job(300, A, 'fisher'), ...many(3, 10, A, 'fish'), ...many(2, 10, B, 'say')];
    for (const rulesVersion of [1, 2, 3]) {
      const old = { ...testConfig(), rulesVersion };
      const r = computeReport(meta(old), old, ev);
      expect(r, String(rulesVersion)).not.toHaveProperty('roleSpread');
      for (const a of r.agents) expect(a, String(rulesVersion)).not.toHaveProperty('work');
    }
  });
});
