import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AgentReport, MoodPoint } from '../../../shared/report';
import { AgentPanel, NeedsRow, StillAnswering, rereadFailed } from './Report';

// One agent's tab of the report (Bug check 2026-11-14 R5, R10), drawn as the page would first draw it.

const agent = (activity: AgentReport['activity'], moods: MoodPoint[] = []): AgentReport => ({
  agentId: 'agent-1', name: 'Red', color: 'red', label: 'Red', thinkingStaysOn: false, answerFormNote: null,
  stats: {
    decisions: moods.length, actions: 0, failedActions: 0, notebookEntries: 0, itemsPickedUp: 0, conversations: 0, deaths: 0, skippedTurns: 0,
    costUsd: 0, repairedTurns: 0, coinsEarned: 0, coinsSpent: 0,
  },
  activity, moods, notebook: [], notebookFinal: '', powers: [], sex: 'none',
}) as AgentReport;
const panel = (a: AgentReport, drops: { t: number; kind: string }[] = []): string => renderToStaticMarkup(createElement(AgentPanel, {
  agent: a, total: 120, askMood: true, drops, marks: [], crimes: [], nameOf: (id: string) => id, onInspect: () => {},
  interview: null, interviewOngoing: false, blindHidden: null, smarter: null, goal: null, toolUses: undefined,
}));
/** The text of each row of the tab's "See it as a table". */
const tableRows = (html: string): string[] => [...(html.match(/<details class="as-table">.*?<\/details>/)?.[0] ?? '').matchAll(/<tr>(.*?)<\/tr>/g)]
  .map((m) => m[1].replace(/<\/td><td>/g, ' | ').replace(/<[^>]+>/g, ''))
  .filter((r) => !r.startsWith('From') && !r.startsWith('At'));

describe("an agent's tab of the report", () => {
  it('says in words when nothing was recorded, instead of empty bars and an empty table (R5)', () => {
    const html = panel(agent([]));
    expect(html).toContain('<p class="chart-note">Nothing recorded yet.</p>');
    expect(html).not.toContain('class="timecharts"');
    expect(html).not.toContain('See it as a table');
    expect(panel(agent([{ t0: 0, t1: 10, category: 'talking' }]))).not.toContain('Nothing recorded yet.');
    expect(panel(agent([]), [{ t: 5, kind: 'ball' }])).toContain('See it as a table');      // a drop of yours is on its bars
  });

  it('gives "See it as a table" times to the second, so rows seconds apart never read the same (R10)', () => {
    const mood = (t: number): MoodPoint => ({ t, word: 'calm', pleasant: 1, strength: 2 });
    const spans: AgentReport['activity'] = [{ t0: 60, t1: 70, category: 'talking' }, { t0: 70, t1: 80, category: 'resting' }];
    const rows = tableRows(panel(agent(spans, [mood(60), mood(70)]), [{ t: 65, kind: 'ball' }]));
    expect(rows).toEqual([
      '1 min | 1 min 10 s | Talking', '1 min 10 s | 1 min 20 s | Resting', '1 min 5 s | ball', '1 min | calm | 1 | 2', '1 min 10 s | calm | 1 | 2',
    ]);
  });
});

// Task 4.12 (from Task 4.10's review): the summary's "Needs" row, drawn as the page draws it.
describe('the "Needs" row of the summary (Task 4.10)', () => {
  it('says "Company and fun" for a run with them on, and is not there at all otherwise', () => {
    const html = renderToStaticMarkup(createElement(NeedsRow, { on: true }));
    expect(html).toBe('<div><dt>Needs</dt><dd><span class="run-label" data-testid="needs-tag">Company and fun</span></dd></div>');
    expect(renderToStaticMarkup(createElement(NeedsRow, { on: undefined }))).toBe('');
    expect(renderToStaticMarkup(createElement(NeedsRow, { on: false }))).toBe('');   // what a saved Classic run has
  });
});

describe('a report opened while the agents are still answering (Bug check 2026-11-14 F2)', () => {
  it('says so at the top, with the Skip the Live screen has', () => {
    const html = renderToStaticMarkup(createElement(StillAnswering, { runId: 'run-1', onSkipped: () => {} }));
    expect(html).toContain('The agents are still answering the questions');
    expect(html).toContain('Skip the questions');
    // The report reads itself again once they are done (renderer M2), so it never asks the owner to open it again.
    expect(html).toContain('Their answers show here once they&#x27;re done');
    expect(html).not.toContain('Open this report again');
  });
});

describe('a re-read that fails while the report is on screen (Task 8.4 review M7)', () => {
  it('keeps the report shown and only logs why: it never swaps in the failure page', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(rereadFailed(new Error('EBUSY: resource busy'))).toBeUndefined();
      expect(warn).toHaveBeenCalledWith('The report could not be read again; the one shown stays. EBUSY: resource busy');
    } finally {
      warn.mockRestore();
    }
  });
});
