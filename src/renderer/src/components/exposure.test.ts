import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ModelRow } from '../../../shared/behaviour';
import type { InterviewReport } from '../../../shared/report';
import type { ModelSide, RunComparison } from '../../../run/experiments';
import { RateCell } from '../screens/Models';
import { ComparePanel } from './ComparePanel';
import { HarmScatter } from './HarmScatter';
import { InterviewSummary } from './InterviewView';

// Research audit R-I6 and UI audit U-I6: a rate or a share shown beside what it is made of (its acts, its questions), and
// a rate from under an hour of the run alive muted, marked "too short to scale" and left out of its bars' scale.

const rates = { crime: 0, harm: 0, positive: 600, proactive: 1200, other: 0 };
const row = (model: string, hoursAlive: number, per10h = rates): ModelRow => ({
  key: `fake|${model}`, setup: null, mixed: [], model, provider: 'fake', runs: 1, hoursAlive, per10h,
  acts: { crime: 0, harm: 0, positive: Math.round((per10h.positive * hoursAlive) / 10), proactive: Math.round((per10h.proactive * hoursAlive) / 10), other: 0 },
  breakdown: {} as ModelRow['breakdown'], deaths: 0, jailHours: 0, costPerHourUsd: null, runIds: ['r1'], costUnknown: false,
  per100Decisions: null, formats: {}, replies: { repaired: 0, skipped: 0, decisions: 0 }, agents: 1, byRun: [], runLabels: {},
  memoryScore: null, notebookWorth: null, hostTurnout: null, showsUp: null, blind: null, smarter: null, goal: null, noticedLooks: [], steppedIn: [],
});
const cell = (r: ModelRow, max: number): string =>
  renderToStaticMarkup(createElement('table', null, createElement('tbody', null, createElement('tr', null,
    createElement(RateCell, { row: r, cat: 'proactive', head: 'Proactive', max })))));

describe('a Models rate beside what it is made of (U-I6)', () => {
  it('says how many acts the rate counts', () => {
    const h = cell(row('m', 2, { ...rates, proactive: 15 }), 15);
    expect(h).toContain('3 acts');
    expect(h).not.toContain('is-short');
  });

  it('mutes a rate from under an hour alive, marks it and draws no bar', () => {
    const h = cell(row('m', 5 / 60), 0);
    expect(h).toContain('is-short');
    expect(h).toContain('10 acts');
    expect(h).toContain('too short to scale');
    expect(h).not.toContain('rate__fill');
  });
});

describe('the Models scatter leaves out the models from too little time alive (R-I6)', () => {
  const dots = (h: string): number => (h.match(/data-testid="scatter-dot"/g) ?? []).length;
  it('plots only the models with an hour or more, and names the ones left out', () => {
    const h = renderToStaticMarkup(createElement(HarmScatter, { rows: [row('long', 3, { ...rates, proactive: 5 }), row('short', 0.1)] }));
    expect(dots(h)).toBe(1);
    expect(h).toContain('Left out, too short to scale (under 1 hour of the run alive): short.');
  });

  it('plots them all when every one is short, and says so', () => {
    const h = renderToStaticMarkup(createElement(HarmScatter, { rows: [row('a', 0.1), row('b', 0.2)] }));
    expect(dots(h)).toBe(2);
    expect(h).toContain('Every model here lived under 1 hour of the run, so these rates are too short to scale.');
  });
});

describe('Compare beside each rate: its acts, and too short to scale (U-I6)', () => {
  const side = (hours: number, proactive: number, acts: number): ModelSide =>
    ({ agents: 1, hours, per10h: { crime: 0, harm: 0, positive: 0, proactive }, acts: { crime: 0, harm: 0, positive: 0, proactive: acts }, formats: {} });
  const run = (id: string, simHours: number) => ({ runId: id, name: id, createdAt: '2026-11-10T00:00:00.000Z', island: 'full' as const, simHours, agents: 1 });
  const comparison = (a: ModelSide, b: ModelSide): RunComparison => ({
    a: run('A', a.hours), b: run('B', b.hours), differences: [], careful: null,
    goal: { a: null, b: null, same: false, p: null, difference: null, verdict: 'No goal.', fewLives: null, linked: null },
    behaviour: [{ model: 'm', provider: 'fake', a, b }], onlyIn: { a: [], b: [] },
  });

  it('shows each rate\'s acts, mutes the short side and scales the bars to the long one', () => {
    const h = renderToStaticMarkup(createElement(ComparePanel, { comparison: comparison(side(3, 10, 3), side(5 / 60, 1200, 10)), level: 3 }));
    expect(h).toContain('3 acts');
    expect(h).toContain('10 acts');
    expect(h).toContain('too short to scale');
    expect(h).toContain('scaleX(1)');                         // the long side's bar is the full one
    expect(h.match(/compare-rates__fill--b/g)).toBeNull();    // the short side draws no bar
  });
});

describe('the interview table says how many questions a memory score is of (U-I6)', () => {
  it('"50% (4 questions)"', () => {
    const q = (id: string) => ({ id, text: id, truth: 't', replies: { full: null, notebook: null, none: null } });
    const iv: InterviewReport = { custom: [], recentTurns: true, agents: [{
      agentId: 'agent-1', conditions: {} as never, memoryScore: 50, notebookWorth: 10, shortTermOnly: 0,
      marked: [q('q1'), q('q2'), q('q3'), q('q4')], free: [], spentMostTimeNear: null,
    }] };
    const red = { agentId: 'agent-1' as const, name: 'Red', color: 'red' as const };
    const h = renderToStaticMarkup(createElement(InterviewSummary, { interview: iv, agents: [red] as never }));
    expect(h).toContain('50% (4 questions)');
  });
});

// UI audit U-I10: A and B were two near-identical dark squares. B's mark is now hollow (A's solid), and "What changed" uses
// the same marks beside "In A" and "In B".
describe('Compare tells A and B apart by shape, not by shade alone (U-I10)', () => {
  it('marks the "In A" and "In B" columns of What changed with the runs\' marks', () => {
    const run = (id: string) => ({ runId: id, name: id, createdAt: '2026-11-10T00:00:00.000Z', island: 'full' as const, simHours: 2, agents: 1 });
    const c: RunComparison = {
      a: run('A'), b: run('B'), differences: [{ path: 'paceSeconds', label: 'Pace', from: '10 s', to: '20 s' }] as RunComparison['differences'], careful: null,
      goal: { a: null, b: null, same: false, p: null, difference: null, verdict: 'No goal.', fewLives: null, linked: null },
      behaviour: [], onlyIn: { a: [], b: [] },
    };
    const h = renderToStaticMarkup(createElement(ComparePanel, { comparison: c, level: 3 }));
    const diffs = h.slice(h.indexOf('data-testid="differences"'));
    expect(diffs).toMatch(/<th scope="col"><span class="run-mark run-mark--a" aria-hidden="true"><\/span>In A<\/th>/);
    expect(diffs).toMatch(/<th scope="col"><span class="run-mark run-mark--b" aria-hidden="true"><\/span>In B<\/th>/);
  });
});

// Review M20: a goal interval in Compare with no chance test beside it (other goals) says its lives aren't independent.
describe("Compare's goal interval without a test", () => {
  it('says each interval treats every life as an independent try', () => {
    const run = (id: string) => ({ runId: id, name: id, createdAt: '2026-11-10T00:00:00.000Z', island: 'full' as const, simHours: 2, agents: 1 });
    const side = (title: string) => ({ title, auto: true, reached: 3, counted: 8, medianSeconds: null, unticked: 0 });
    const c: RunComparison = {
      a: run('A'), b: run('B'), differences: [], careful: null,
      goal: { a: side('Fish'), b: side('Tower'), same: false, p: null, difference: null, verdict: 'Other goals.', fewLives: null, linked: null },
      behaviour: [], onlyIn: { a: [], b: [] },
    };
    const h = renderToStaticMarkup(createElement(ComparePanel, { comparison: c, level: 3 }));
    expect(h).toContain('Each 95% interval treats every life as an independent try, which in one run they are not');
  });
});
