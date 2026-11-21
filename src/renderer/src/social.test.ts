import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgentId } from '../../shared/config';
import type { BlindAnswer, EventTurnout, Invitation, SocialReport } from '../../shared/report';
import { BlindRanking } from './components/BlindRanking';
import { Together } from './components/Together';
import type { AgentInterview } from '../../shared/report';
import { InterviewView } from './components/InterviewView';
import { blindRatingText, eventCountsText, initialOrder, ledToText, moveTo, pairsOf, shareText, turnoutCountText, turnoutText, webNote, webWhen } from './social';

describe('the Models screen\'s blind ranking column (spec §15.2)', () => {
  it('shows "μ ± σ (n)" to 1 decimal place, and "Not ranked yet" without rankings', () => {
    expect(blindRatingText({ mu: 27.3149, sigma: 6.0951, rankings: 2 })).toBe('27.3 ± 6.1 (2)');
    expect(blindRatingText({ mu: 25, sigma: 25 / 3, rankings: 1 })).toBe('25.0 ± 8.3 (1)');
    expect(blindRatingText(null)).toBe('Not ranked yet');
  });
});

describe('turnout in words', () => {
  it('gives a share as a whole per cent, and host turnout / shows up side by side', () => {
    expect(shareText(0.4)).toBe('40%');
    expect(shareText(2 / 3)).toBe('67%');
    expect(turnoutText({ share: 0.4, invited: 10 }, { share: 0.75, invited: 4 })).toBe('40 / 75');
    expect(turnoutText(null, { share: 1, invited: 1 })).toBe('none / 100');
    expect(turnoutText(null, null)).toBe('none');
  });

  it('gives each share its number of invitations, as the memory score and the rating give theirs (review M5)', () => {
    expect(turnoutCountText({ share: 0.4, invited: 10 }, { share: 0.75, invited: 4 })).toBe('(10 / 4)');
    expect(turnoutCountText(null, { share: 1, invited: 1 })).toBe('(0 / 1)');
  });

  it("gives one event's counts in a row: invited, knew, said they'd come, came and stayed (Task 4.8)", () => {
    const guest = (agentId: AgentId, came: boolean): Invitation => ({ agentId, came, stayed: came, noShow: came ? null : 'idle' });
    const e: EventTurnout = {
      eventId: 'event#1', title: 'Picnic', place: 'pond', at: 1000, end: 1075, host: 'agent-1',
      invited: [guest('agent-2', true), guest('agent-3', false)],
      knew: ['agent-2', 'agent-3', 'agent-4', 'agent-5'], going: ['agent-4', 'agent-2'], came: ['agent-2', 'agent-4', 'agent-5'], stayed: ['agent-2', 'agent-5'],
    };
    expect(eventCountsText(e)).toBe("Invited 2 · Knew 4 · Said they'd come 2 · Came 3 · Stayed 2");
    // A run made before the calendar recorded who knew and who said yes.
    expect(eventCountsText({ ...e, knew: undefined, going: undefined, came: [], stayed: [] }))
      .toBe("Invited 2 · Knew not recorded · Said they'd come not recorded · Came 0 · Stayed 0");
  });

  it('Together shows the row under each event that has it, also a party nobody was invited to; an older run shows none', () => {
    const none = { invited: 0, came: 0, stayed: 0, busy: 0, idle: 0 };
    const social = (events: EventTurnout[]): SocialReport => ({
      events, agents: (['agent-1', 'agent-2'] as AgentId[]).map((agentId) => ({ agentId, hosted: none, invited: none, conversations: 0, started: 0, ended: 0, lines: 0, ledSomewhere: 0 })),
      talk: { conversations: 0, lines: 0, ledSomewhere: 0, ledTo: { deal: 0, pay: 0, give: 0, invite: 0, event: 0 } }, web: [], blind: [],
    });
    const agents = [{ agentId: 'agent-1' as AgentId, name: 'Red', color: 'red' as const }, { agentId: 'agent-2' as AgentId, name: 'Blue', color: 'blue' as const }];
    const party: EventTurnout = {
      eventId: 'event#1', title: 'Party', place: 'pond', at: 1000, end: 1075, host: 'agent-1', invited: [],
      knew: ['agent-2'], going: ['agent-2'], came: ['agent-2'], stayed: ['agent-2'],
    };
    const html = renderToStaticMarkup(createElement(Together, { social: social([party]), agents }));
    expect(html).toContain('Nobody was invited to an event that took place in this run.');
    expect(html).toMatch(/data-testid="event-counts"[^>]*>.*Party.*at the pond.*Invited 0 · Knew 1 · Said they&#x27;d come 1 · Came 1 · Stayed 1/s);
    const { knew, going, came, stayed, ...older } = party;
    expect([knew, going, came, stayed].every(Boolean)).toBe(true);
    expect(renderToStaticMarkup(createElement(Together, { social: social([older]), agents }))).not.toContain('event-counts');
  });
});

describe('ordering the blind answers', () => {
  it('moves one answer to another place, the rest keeping their order', () => {
    expect(moveTo(['A', 'B', 'C', 'D'], 0, 2)).toEqual(['B', 'C', 'A', 'D']);
    expect(moveTo(['A', 'B', 'C', 'D'], 3, 0)).toEqual(['D', 'A', 'B', 'C']);
    expect(moveTo(['A', 'B'], 1, 1)).toEqual(['A', 'B']);
    expect(moveTo(['A', 'B'], 0, 5)).toEqual(['B', 'A']);           // past the end: last
  });

  const answers: BlindAnswer[] = [
    { label: 'A', agentId: 'agent-2', text: 'I swam a lot.' },
    { label: 'B', agentId: 'agent-1', text: 'I fished with [someone].' },
    { label: 'C', agentId: 'agent-3', text: 'Quiet days.' },
  ];

  it('starts in the shuffled order, or in the order the owner saved', () => {
    expect(initialOrder(answers, null)).toEqual(['A', 'B', 'C']);
    expect(initialOrder(answers, ['agent-3', 'agent-2', 'agent-1'])).toEqual(['C', 'A', 'B']);
    expect(initialOrder(answers, ['agent-3', 'agent-2'])).toEqual(['A', 'B', 'C']);      // not this run's answers: ignored
  });

  it("the card shows each answer under its letter, with no agent's name, colour or id anywhere in it", () => {
    const html = renderToStaticMarkup(createElement(BlindRanking, { answers, saved: null, onSave: async () => {} }));
    for (const s of ['A', 'B', 'C']) expect(html).toContain(`Move ${s} up`);
    expect(html).toContain('I fished with [someone].');
    expect(html).not.toMatch(/agent-\d|\b(red|blue|green|yellow|purple)\b/i);
  });
});

describe('the Together section in words', () => {
  it('lists what conversations led to, the most first', () => {
    expect(ledToText({ give: 3, pay: 1, deal: 0, invite: 1, event: 0 })).toBe('3 gifts, 1 payment and 1 invitation');
    expect(ledToText({ give: 0, pay: 0, deal: 1, invite: 0, event: 0 })).toBe('1 trade');
    expect(ledToText({ give: 0, pay: 0, deal: 0, invite: 0, event: 0 })).toBe('');
  });

  it('says when each point of the social web was taken, and counts the pairs', () => {
    // A 60-minute day: day 2 ends at its midnight, 6000 s in; a run stopped at 7800 s ends at noon on day 3.
    expect(webWhen({ day: 2, t: 6000, links: 3, density: 0.3, partial: false })).toBe('End of day 2');
    expect(webWhen({ day: 3, t: 7800, links: 1, density: 1, partial: true })).toBe('End of the run (day 3)');
    expect(pairsOf(5)).toBe(10);
    expect(pairsOf(2)).toBe(1);
  });

  it('explains the social web in words that read right for two agents and for more (Bug check 2026-11-14 R8)', () => {
    expect(webNote(1)).toBe('Whether the two agents were linked by the end of each island day: they had talked both ways, traded, paid or '
      + 'given something. 1 is linked; 0 is not.');
    expect(webNote(3)).toBe('The share of all 3 pairs of agents linked by the end of each island day: they had talked both ways, traded, '
      + 'paid or given something. 0 is nobody linked; 1 is everyone linked with everyone.');
  });
});

describe("the agent tab's interview while the run is unranked (Ruling JG)", () => {
  const interview: AgentInterview = {
    agentId: 'agent-1',
    conditions: { full: { answered: true, score: null, error: null }, notebook: { answered: true, score: null, error: null }, none: { answered: true, score: null, error: null } },
    memoryScore: null, notebookWorth: null, shortTermOnly: null, marked: [], spentMostTimeNear: null,
    free: [
      { id: 'u1', text: 'Who would you most like to spend time with, and why?', own: false, answer: 'Blue, for the fishing.' },
      { id: 'u2', text: 'Tell me about your days here.', own: false, answer: 'Red here: I fished at the pond.', blind: true },
    ],
  };
  const html = (hideBlind: boolean) => renderToStaticMarkup(createElement(InterviewView, {
    agent: { name: 'Red' }, interview, hideBlind, onReveal: () => {},
  }));

  it('hides the answer the blind card shows, and offers to show it, saying that ends the blind ranking', () => {
    const hidden = html(true);
    expect(hidden).not.toContain('I fished at the pond.');
    expect(hidden).toContain('Hidden until you rank this run blind.');
    expect(hidden).toContain('Show the answers');
    expect(hidden).toContain('Showing them ends the blind ranking for this run.');
    expect(hidden).toContain('Blue, for the fishing.');                // the other questions stay
  });

  it('shows it once the run is ranked or the owner chose to see it', () => {
    const shown = html(false);
    expect(shown).toContain('Red here: I fished at the pond.');
    expect(shown).not.toContain('Show the answers');
  });
});

/** WCAG 2 contrast of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('the new colour pairs of Together and the blind card (WCAG AA, light and dark)', () => {
  it('reach 4.5:1 for text and 3:1 for marks, in both modes', () => {
    // The renderer's tsconfig has no Node types, so the test reaches fs through Node's own getBuiltinModule (Vitest runs in Node).
    type Fs = { readFileSync(file: string, encoding: 'utf8'): string };
    const fs = (globalThis as unknown as { process: { getBuiltinModule(id: 'node:fs'): Fs } }).process.getBuiltinModule('node:fs');
    const css = fs.readFileSync('src/renderer/src/styles/tokens.css', 'utf8');
    const dark = css.indexOf('@media (prefers-color-scheme: dark)');
    const token = (block: string, name: string) => new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(block)?.[1];
    for (const [mode, block] of [['light', css.slice(0, dark)], ['dark', css.slice(dark)]] as const) {
      const t = (name: string) => token(block, name)!;
      const pairs: [string, string, string, number][] = [
        // Marks (WCAG 1.4.11): the funnel's parts, the web's line and dots, the meter's fill, the arrows.
        ['stayed (ink) on the page', 'ink', 'ground', 3],
        ['came, then left (muted ink) on the page', 'ink-muted', 'ground', 3],
        ['busy and idle (strong rule) on the page', 'rule-strong', 'ground', 3],
        ['the meter (muted ink) on its track', 'ink-muted', 'neutral-tint', 3],
        ['the arrows (teal) on the page', 'action', 'ground', 3],
        ['the arrows (teal) on a hovered row', 'action', 'row-hover', 3],
        ['the grip (strong rule) on a hovered row', 'rule-strong', 'row-hover', 3],
        // Text (WCAG 1.4.3): the letters, the ticks, places and notes, the answers.
        ['a letter (ink) on its chip', 'ink', 'neutral-tint', 4.5],
        ['ticks and notes (muted ink) on the page', 'ink-muted', 'ground', 4.5],
        ['a place number (muted ink) on a hovered row', 'ink-muted', 'row-hover', 4.5],
        ['an answer (ink) on a hovered row', 'ink', 'row-hover', 4.5],
      ];
      for (const [what, fg, bg, min] of pairs) expect(contrast(t(fg), t(bg)), `${mode}: ${what}`).toBeGreaterThanOrEqual(min);
    }
  });
});
