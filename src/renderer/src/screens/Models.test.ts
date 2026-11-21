import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MIXED_SMARTER_NOTE } from '../behaviour';
import { POOLED_NOTE } from '../stats';
import { Filters, Shares, SmarterNotes, SmarterParts } from './Models';

// Housekeeping part 2 (H1's re-review, Minor 1): the notes under the Models table about Smarter agents, as drawn. The
// function behind the "mixed" note is tested in behaviour.test; this is its wiring into the list.
describe('the Models notes about Smarter agents (Ruling PB)', () => {
  const row = (runs: number, on: number) => ({ runIds: Array.from({ length: runs }, (_, i) => `r${i}`), smarter: on ? { runs: on } : null });
  const notes = (rows: ReturnType<typeof row>[], smarter?: boolean): string =>
    renderToStaticMarkup(createElement('ul', null, createElement(SmarterNotes, { rows, filters: smarter === undefined ? {} : { smarter } })));

  it('under Any, says the rows mix runs with it on and off, only when they do', () => {
    expect(notes([row(2, 1)])).toContain(`<li data-testid="models-mixed-smarter">${MIXED_SMARTER_NOTE}</li>`);
    expect(notes([row(1, 1), row(1, 0)])).toContain('models-mixed-smarter');
    expect(notes([row(2, 2)])).toBe('<ul></ul>');
    expect(notes([row(2, 0)])).toBe('<ul></ul>');
  });

  it('under On, says the runs had it on, and never that they mix; under Off, says nothing', () => {
    const on = notes([row(2, 1)], true);
    expect(on).toContain('These runs had Smarter agents on: open a model to see its plans.');
    expect(on).not.toContain('models-mixed-smarter');
    expect(notes([row(2, 1)], false)).toBe('<ul></ul>');
  });
});

// Final review (ui M2): thinking back is retired (Task 2.6), so a run from this build never has insights or citations. A
// model's open row shows those two figures only when some of its runs (from older versions of the app) had any.
describe("a model's Smarter agents figures", () => {
  const counts = { runs: 2, plans: 3, blocks: 10, kept: 6, replans: 1, insights: 0, cites: 0, validCites: 0 };
  const parts = (s: typeof counts): string => renderToStaticMarkup(createElement(SmarterParts, { s }));

  it('leaves out the thinking-back rows for runs that never thought back', () => {
    const html = parts(counts);
    expect(html).toContain('Plans made');
    expect(html).not.toContain('Insights from thinking back');
    expect(html).not.toContain('Citations valid');
  });

  it('shows them for runs from older versions that thought back', () => {
    expect(parts({ ...counts, insights: 4, cites: 5, validCites: 4 })).toContain('<dt>Insights from thinking back</dt><dd>4</dd>');
    expect(parts({ ...counts, insights: 4, cites: 5, validCites: 4 })).toContain('Citations valid');
    expect(parts({ ...counts, cites: 2 })).toContain('Insights from thinking back');      // a citation with no insight kept
  });
});

// R-C2: a model's shares pool decisions and invitations over its agents and runs, which are not independent tries. The
// open row says how many agents and runs, each share's spread between runs, and what the interval assumes.
describe("a model's shares in its open row (R-C2)", () => {
  const run = (runId: string, skipped: number, decisions: number) =>
    ({ runId, repaired: 0, skipped, decisions, hostInvited: 0, hostCame: 0, invited: 0, came: 0 });
  const row = (byRun: ReturnType<typeof run>[], agents: number) => ({
    runs: byRun.length, agents, byRun, hostTurnout: null, showsUp: null,
    replies: { repaired: 0, skipped: byRun.reduce((n, r) => n + r.skipped, 0), decisions: byRun.reduce((n, r) => n + r.decisions, 0) },
  }) as unknown as Parameters<typeof Shares>[0]['row'];
  const html = (r: ReturnType<typeof row>): string => renderToStaticMarkup(createElement(Shares, { row: r }));

  it('says what the shares come from and what their interval assumes', () => {
    const h = html(row([run('r1', 2, 100), run('r2', 8, 100)], 4));
    expect(h).toContain('From 4 agents in 2 runs.');
    expect(h).toContain(POOLED_NOTE);
  });

  it('shows the spread between runs beside a share, and none from one run', () => {
    expect(html(row([run('r1', 2, 100), run('r2', 8, 100)], 2))).toContain('10 of 200 (5%; 95% CI 3–9%)<span class="muted" data-testid="model-share-spread"> · per run: 2% (of 100) and 8% (of 100)</span>');
    expect(html(row([run('r1', 2, 100)], 1))).not.toContain('per run');
  });

  it('says beside the Smarter agents shares that plan blocks are not independent tries', () => {
    const s = renderToStaticMarkup(createElement(SmarterParts, { s: { runs: 2, plans: 3, blocks: 10, kept: 6, replans: 1, insights: 0, cites: 0, validCites: 0 } }));
    expect(s).toContain('Each 95% interval treats every plan block as an independent try.');
  });
});

// U-I11: ten filter groups (about 30 options) stood before the table. Island, Goal and Smarter agents stay in view; the
// rest fold under "More filters", which says how many of them are set, and opens by itself when any is.
describe('the Models filters (U-I11)', () => {
  const html = (value: Parameters<typeof Filters>[0]['value']): string =>
    renderToStaticMarkup(createElement(Filters, { value, goals: [], onChange: () => {} }));
  const folded = (h: string): string => h.slice(h.indexOf('<details'));

  it('keeps Island, Goal and Smarter agents in view and folds the rest under More filters', () => {
    const h = html({});
    const open = h.slice(0, h.indexOf('<details'));
    for (const g of ['Island', 'Goal', 'Smarter agents']) expect(open).toContain(`>${g}</legend>`);
    for (const g of ['Enforcement', 'Mood', 'Thinking', 'Laws', 'Looks noticed', 'Setups', 'Superpowers']) expect(folded(h)).toContain(`>${g}</legend>`);
    expect(h).toContain('<summary class="filters__more-summary">More filters</summary>');
    expect(h).not.toMatch(/<details[^>]* open/);
  });

  it('says how many folded filters are set, and is open when any is', () => {
    const h = html({ thinking: 'off', bySetup: true });
    expect(h).toContain('More filters (2 set)');
    expect(h).toMatch(/<details[^>]* open/);
  });
});
