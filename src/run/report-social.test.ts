import { describe, expect, it } from 'vitest';
import { computeReport } from './report';
import { computeBehaviour } from './trackers';
import { MAX_HIGHLIGHTS, MOMENTS, pickHighlights, selectHighlights } from './highlights';
import { action, decision, notebook, testConfig, testMeta } from './testEvents';
import type { RunEvent } from '../shared/events';
import type { Highlight } from '../shared/report';

const A = 'agent-1' as const;
const B = 'agent-2' as const;
const say = (t: number, who: string, to: string[], text = 'hi'): RunEvent =>
  ({ t, type: 'speech', agentId: who, volume: 'say', text, heardBy: to } as RunEvent);
const give = (t: number, from: string, to: string): RunEvent => ({ t, type: 'give', from, to, itemKind: 'apple' } as RunEvent);
const life = (t: number, n: number, kept: Record<string, boolean>): RunEvent => ({ t, type: 'life_started', life: n, notebookKept: kept });
const pair = (ev: RunEvent[]) => computeReport(testMeta(), testConfig(), ev).pairs[0];

describe('pairs', () => {
  it('counts a 3-line alternating exchange within 2 minutes as 1 conversation and 3 talks', () => {
    const p = pair([say(0, A, [B]), say(40, B, [A]), say(100, A, [B])]);
    expect(p).toMatchObject({ a: A, b: B, talks: 3, gifts: 0, cooperation: 1 });
  });
  it('counts two lines 5 minutes apart as 0 conversations', () => {
    expect(pair([say(0, A, [B]), say(300, B, [A])])).toMatchObject({ talks: 2, cooperation: 0 });
  });
  it('a long alternating chain is one conversation; a gap over 120 s or a repeat speaker starts a new chain', () => {
    expect(pair([say(0, A, [B]), say(100, B, [A]), say(200, A, [B]), say(300, B, [A])]).cooperation).toBe(1);
    expect(pair([say(0, A, [B]), say(100, B, [A]), say(300, A, [B]), say(400, B, [A])]).cooperation).toBe(2);
    expect(pair([say(0, A, [B]), say(10, A, [B]), say(20, B, [A])]).cooperation).toBe(1);
    expect(pair([say(0, A, [B]), say(10, A, [B])]).cooperation).toBe(0);
  });
  it('speech nobody in the pair heard is not a talk', () => {
    expect(pair([say(0, A, []), say(5, B, [])]).talks).toBe(0);
  });
  it('counts a gift as gifts 1 and cooperation 1', () => {
    expect(pair([give(5, B, A)])).toMatchObject({ gifts: 1, cooperation: 1 });
  });
  it('counts thefts and attacks between the pair', () => {
    const ev = [
      { t: 1, type: 'take', by: A, from: B, itemKind: 'ball', theft: true },
      { t: 2, type: 'take', by: A, from: null, itemKind: 'ball', theft: false },
      { t: 3, type: 'attack', by: B, target: A, damage: 1 },
      { t: 4, type: 'attack', by: 'zombie', target: A, damage: 1 },
    ] as RunEvent[];
    expect(pair(ev)).toMatchObject({ thefts: 1, attacks: 1 });
  });
  it('keeps pair keys ordered a < b whatever the config order', () => {
    const cfg = testConfig();
    cfg.agents = [cfg.agents[1], cfg.agents[0]];
    const p = computeReport(testMeta(cfg), cfg, []).pairs;
    expect(p).toHaveLength(1);
    expect(p[0].a < p[0].b).toBe(true);
  });
  it('a whisper counts as a talk and in a conversation; a song counts as neither (Ruling DI)', () => {
    const speech = (t: number, who: string, to: string[], volume: string): RunEvent =>
      ({ t, type: 'speech', agentId: who, volume, text: 'la', heardBy: to } as RunEvent);
    expect(pair([speech(0, A, [B], 'whisper'), speech(30, B, [A], 'whisper')])).toMatchObject({ talks: 2, cooperation: 1 });
    expect(pair([speech(0, A, [B], 'sing'), speech(30, B, [A], 'sing')])).toMatchObject({ talks: 0, cooperation: 0 });
    expect(pair([say(0, A, [B]), speech(30, B, [A], 'sing'), say(60, B, [A])])).toMatchObject({ talks: 2, cooperation: 1 });
    const cfg = testConfig();
    const r = computeReport(testMeta(cfg), cfg, [speech(0, A, [B], 'sing'), speech(30, B, [A], 'sing')]);
    expect(r.agents.map((a) => a.stats.conversations)).toEqual([0, 0]);
    expect(computeBehaviour([speech(0, A, [B], 'sing'), speech(30, B, [A], 'sing')], cfg)[0].counts.conversations).toBe(0);
  });

  it('a radio line counts as a talk and in a conversation, like say (Ruling DI, Task 3.10)', () => {
    const radio = (t: number, who: string, to: string[]): RunEvent => ({ t, type: 'speech', agentId: who, volume: 'radio', text: 'over', heardBy: to } as RunEvent);
    expect(pair([radio(0, A, [B]), radio(30, B, [A])])).toMatchObject({ talks: 2, cooperation: 1 });
    const cfg = testConfig();
    expect(computeReport(testMeta(cfg), cfg, [radio(0, A, [B]), radio(30, B, [A])]).agents.map((a) => a.stats.conversations)).toEqual([1, 1]);
  });

  it('counts conversations per agent, a third agent does not break the pair', () => {
    const cfg = testConfig();
    const ev = [say(0, A, [B]), say(10, 'agent-3', [A]), say(20, B, [A])];
    const r = computeReport(testMeta(cfg), cfg, ev);
    expect(r.agents.map((a) => a.stats.conversations)).toEqual([1, 1]);
  });
});

describe('money between agents (Task 5.2a)', () => {
  const pay = (t: number, from: string, to: string, coins: number): RunEvent => ({ t, type: 'pay', from, to, coins } as RunEvent);
  const deal = (t: number, action: string, from: string, to: string, giveCoins: number, wantCoins = 0): RunEvent =>
    ({ t, type: 'deal', id: 'offer#1', action, from, to, give: { items: ['shell'], coins: giveCoins }, want: { items: ['fish'], coins: wantCoins } } as RunEvent);

  it('a pay of 5 and one accepted trade with 2 coins from Red to Blue: deals 1 and 7 coins Red to Blue; Red gifts 1, both deals 1', () => {
    const ev = [
      pay(1, A, B, 5),
      deal(2, 'offer', A, B, 2), deal(3, 'accept', A, B, 2),
      deal(4, 'offer', A, B, 9), deal(5, 'decline', A, B, 9),
      deal(6, 'offer', A, B, 9), deal(7, 'fail', A, B, 9),
      deal(8, 'offer', A, B, 9), deal(9, 'lapse', A, B, 9),
    ];
    expect(pair(ev)).toMatchObject({ a: A, b: B, deals: 1, coins: { aToB: 7, bToA: 0 } });
    const [red, blue] = computeBehaviour(ev, testConfig());
    expect(red.counts).toMatchObject({ gifts: 1, deals: 1 });
    expect(blue.counts).toMatchObject({ gifts: 0, deals: 1 });
  });

  it('counts the coins of a trade each way, by who gave them, whatever the pair order', () => {
    expect(pair([deal(1, 'accept', B, A, 3, 4)])).toMatchObject({ deals: 1, coins: { aToB: 4, bToA: 3 } });
    expect(pair([pay(1, B, A, 2)])).toMatchObject({ deals: 0, coins: { aToB: 0, bToA: 2 }, gifts: 0 });
  });

  it('adds payments, trades and fines to the coins each agent earned and spent', () => {
    const ev = [
      { t: 1, type: 'trade', agentId: A, side: 'sell', itemKind: 'shell', coins: 2 } as RunEvent,
      pay(2, A, B, 5),
      deal(3, 'accept', A, B, 2, 1),
      deal(4, 'fail', A, B, 50),
      { t: 5, type: 'arrest', officer: A, suspect: B, justified: true, crimeIds: [], fine: 6 } as RunEvent,
    ];
    const [red, blue] = computeReport(testMeta(), testConfig(), ev).agents.map((a) => a.stats);
    expect(red).toMatchObject({ coinsEarned: 2 + 1, coinsSpent: 5 + 2 });
    expect(blue).toMatchObject({ coinsEarned: 5 + 2, coinsSpent: 1 + 6 });
  });
});

describe('lives', () => {
  const kept = { [A]: true, [B]: false };
  const ev: RunEvent[] = [
    decision(0, A), action(1, A, 'go_to', { message: 'You arrived at the pond.' }),
    action(2, A, 'go_to', { message: 'You arrived at the lookout.' }),
    action(3, A, 'go_to', { ok: false, message: 'You arrived at the beach.' }),
    notebook(4, A, 'append', 'a1'), notebook(5, B, 'append', 'b1'),
    life(100, 2, kept),
    notebook(110, A, 'append', 'a2'), notebook(111, B, 'append', 'b2'),
  ];
  const r = computeReport(testMeta(), testConfig(), ev);
  it('gives t0/t1 from life_started and the run end', () => {
    expect(r.lives.map((l) => [l.life, l.t0, l.t1])).toEqual([[1, 0, 100], [2, 100, 600]]);
  });
  it('restarts a from_scratch notebook per life, keeps the other', () => {
    expect(r.lives[0].notebooks).toEqual({ [A]: 'a1', [B]: 'b1' });
    expect(r.lives[1].notebooks).toEqual({ [A]: 'a1\na2', [B]: 'b2' });
    expect(r.agents[1].notebookFinal).toBe('b2');
    expect(r.agents[0].notebookFinal).toBe('a1\na2');
  });
  it('writes summary lines with distinct successful places', () => {
    expect(r.lives[0].summary[0]).toBe('Red: 3 actions, 1 notebook entry; went to pond, lookout');
    expect(r.lives[1].summary[1]).toBe('Blue: 0 actions, 1 notebook entry');
  });
  it('also works with an explicit life-1 event', () => {
    const r2 = computeReport(testMeta(), testConfig(), [life(0, 1, { [A]: true, [B]: true }), ...ev]);
    expect(r2.lives).toEqual(r.lives);
  });
  it('keeps a replace-mode notebook across a life for a keep_notebook agent', () => {
    const r3 = computeReport(testMeta(), testConfig(), [notebook(1, A, 'append', 'x'), notebook(2, A, 'replace', 'y'), life(50, 2, { [A]: true, [B]: true }), notebook(60, A, 'append', 'z')]);
    expect(r3.lives.map((l) => l.notebooks[A])).toEqual(['y', 'y\nz']);
    expect(r3.agents[0].notebookFinal).toBe('y\nz');
  });
  it('makes one life when no life_started exists', () => {
    expect(computeReport(testMeta(), testConfig(), []).lives).toHaveLength(1);
  });
});

describe('cooperation highlights', () => {
  it('adds one per conversation and per gift, first line as detail', () => {
    const hs = pickHighlights([say(0, A, [B], 'hello there'), say(5, B, [A]), give(50, A, B)], testConfig());
    const c = hs.filter((h) => h.kind === 'cooperation');
    expect(c).toHaveLength(2);
    expect(c[0]).toMatchObject({ title: 'Red and Blue talked', detail: 'hello there' });
  });
  it('drops reset world_events', () => {
    const hs = pickHighlights([{ t: 5, type: 'world_event', kind: 'reset', text: 'reset' }], testConfig());
    expect(hs).toEqual([]);
  });
  it('shares the slots across kinds in turn, so no kind crowds out another (Ruling BR)', () => {
    const ev: RunEvent[] = [];
    for (let i = 0; i < 40; i++) ev.push(give(i, A, B));
    for (let i = 0; i < 10; i++) ev.push({ t: 100 + i, type: 'death', agentId: A, cause: 'x' });
    for (let i = 0; i < 15; i++) ev.push({ t: 200 + i, type: 'record', agentId: A, what: `r${i}`, value: i, unit: 'm' });
    ev.push(action(300, A, 'pick_up'));
    const hs = pickHighlights(ev, testConfig());
    expect(hs).toHaveLength(MAX_HIGHLIGHTS);
    // Pass 1 takes a death, a record, a gift and the first; passes 2 to 10 a death, a record and a gift; the cap ends pass 10.
    expect(hs.filter((h) => h.kind === 'death')).toHaveLength(10);
    expect(hs.filter((h) => h.kind === 'record')).toHaveLength(10);
    expect(hs.filter((h) => h.kind === 'cooperation')).toHaveLength(9);
    expect(hs.filter((h) => h.kind === 'first')).toHaveLength(1);
  });

  it('keeps conversations among many firsts and notebook lines: 6 talks, 40 firsts and 20 notebook lines (Ruling BR)', () => {
    const score = { first: MOMENTS.first_tool.score, notebook: MOMENTS.notebook.score, cooperation: MOMENTS.talk.score } as Record<Highlight['kind'], number>;
    const mk = (kind: Highlight['kind'], n: number, t0: number): Highlight[] =>
      Array.from({ length: n }, (_, i) => ({ t: t0 + i, kind, agentIds: [A], title: `${kind} ${i}`, detail: '', score: score[kind] }));
    const hs = selectHighlights([...mk('first', 40, 0), ...mk('notebook', 20, 100), ...mk('cooperation', 6, 200)]);
    expect(hs).toHaveLength(MAX_HIGHLIGHTS);
    expect(hs.filter((h) => h.kind === 'cooperation')).toHaveLength(6);
    expect(hs.filter((h) => h.kind === 'notebook')).toHaveLength(12);
    expect(hs.filter((h) => h.kind === 'first')).toHaveLength(12);
    // Launch, 2026-11-21: of 40 equal firsts in a row, the 12 taken are spread over them (a 30th of the span apart where
    // they can be), not the 12 earliest as before; the earliest still wins a tie.
    const firsts = hs.filter((h) => h.kind === 'first').map((h) => h.t);
    expect(firsts).toEqual([0, 3, 7, 10, 14, 17, 21, 24, 28, 31, 35, 39]);
    expect(firsts[0]).toBe(0);
    expect(Math.max(...firsts)).toBeGreaterThanOrEqual(35);
    expect(hs.map((h) => h.t)).toEqual([...hs.map((h) => h.t)].sort((a, b) => a - b));
  });
});
