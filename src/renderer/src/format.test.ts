import { describe, expect, it } from 'vitest';
import { errorText } from './api';
import { costParts, costText, formatUsd, parseClock, perHourText, runningFor } from './format';
import { costLine } from './components/TopBar';

describe('formatUsd', () => {
  it('shows dollars with cents', () => {
    expect(formatUsd(0.42)).toBe('$0.42');
    expect(formatUsd(12)).toBe('$12.00');
    expect(formatUsd(0)).toBe('$0.00');
  });

  it('never shows a small real cost as zero', () => {
    expect(formatUsd(0.003)).toBe('under $0.01');
  });
});

describe('parseClock', () => {
  it('splits an island clock label into day, time and hour of day', () => {
    expect(parseClock('Day 2, 14:30')).toEqual({ day: 2, time: '14:30', hour: 14.5 });
    expect(parseClock('Day 12, 00:05')).toEqual({ day: 12, time: '00:05', hour: 5 / 60 });
  });

  it('gives null for anything else', () => {
    expect(parseClock('')).toBeNull();
    expect(parseClock(undefined)).toBeNull();
    expect(parseClock('Day 2 14:30')).toBeNull();
  });
});

describe('errorText', () => {
  it('drops the wrapper Electron adds to errors from the main process', () => {
    const e = new Error("Error invoking remote method 'aisland': Error: Stop the current run first.");
    expect(errorText(e)).toBe('Stop the current run first.');
  });

  it('keeps a plain message and falls back for anything without one', () => {
    expect(errorText(new Error('Paste your key first.'))).toBe('Paste your key first.');
    expect(errorText('boom')).toBe('Something went wrong. Try again.');
    expect(errorText(new Error(''))).toBe('Something went wrong. Try again.');
  });
});

describe('an unknown cost (final review C1)', () => {
  it('reads the known part with "price unknown" beside it, or "price unknown" alone, never $0.00; a free run still reads free (Ruling KM)', () => {
    expect(costText(0, true)).toBe('price unknown');
    expect(costText(1.234, true)).toBe('$1.23 + price unknown');
    expect(costText(6, true)).toBe('$6.00 + price unknown');
    expect(costText(1.234, false)).toBe('$1.23');
    expect(costLine({ costUsd: 0, estimateMidUsd: null, costUnknown: ['agent-1'] })).toBe('price unknown');
    expect(costLine({ costUsd: 0.4, estimateMidUsd: 2, costUnknown: ['agent-2'] })).toBe('$0.40 + price unknown');
    expect(costLine({ costUsd: 0, estimateMidUsd: 0, costUnknown: [] })).toBe('$0.00 (free)');
    expect(costLine({ costUsd: 0.4, estimateMidUsd: 2, costUnknown: [] })).toBe('$0.40 of about $2.00');
  });

  it('reads free for a free run until stopped, which has no estimate to be $0 (Bug check 2026-11-14 M8)', () => {
    expect(costLine({ costUsd: 0, estimateMidUsd: null, costUnknown: [] }, true)).toBe('$0.00 (free)');
    expect(costLine({ costUsd: 0, estimateMidUsd: null, costUnknown: [] }, false)).toBe('$0.00');
    expect(costLine({ costUsd: 0.4, estimateMidUsd: null, costUnknown: [] })).toBe('$0.40');
  });
});

// Task 8.3 review: a cost set as a figure keeps its words apart, so "+ price unknown" is set as words, not at figure size.
describe('costParts', () => {
  it('splits a cost into its figure and its words, and together they read as costText', () => {
    expect(costParts(1.234, false)).toEqual({ figure: '$1.23', words: null });
    expect(costParts(1.234, true)).toEqual({ figure: '$1.23', words: '+ price unknown' });
    expect(costParts(0, true)).toEqual({ figure: null, words: 'price unknown' });
    for (const [usd, unknown] of [[0, false], [0.001, true], [6, true], [0, true]] as const) {
      const { figure, words } = costParts(usd, unknown);
      expect([figure, words].filter((x) => x !== null).join(' ')).toBe(costText(usd, unknown));
    }
  });
});

describe('a model’s cost per hour on Models (re-review 2 M4)', () => {
  it('says where it was priced when part of it is unknown, and never $0', () => {
    expect(perHourText(0.1, false)).toBe('$0.10');
    expect(perHourText(0.1, true)).toBe('$0.10 where priced');
    expect(perHourText(null, true)).toBe('price unknown');
    expect(perHourText(null, false)).toBe('unknown');
  });
});

describe('runningFor: how long a run has gone, in words (audit P2-9)', () => {
  it('says "under 1 min" at first, then minutes, then hours and minutes', () => {
    expect(runningFor(0)).toBe('under 1 min');
    expect(runningFor(59)).toBe('under 1 min');
    expect(runningFor(4 * 60 + 30)).toBe('4 min');
    expect(runningFor(3600)).toBe('1 h 00 min');
    expect(runningFor(2 * 3600 + 5 * 60)).toBe('2 h 05 min');
    expect(runningFor(-5)).toBe('under 1 min');
  });
});
