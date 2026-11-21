import { describe, expect, it } from 'vitest';
import { actionArgs, alsoShown, formatWords, per100Text, usageLine } from './decisionView';

describe('alsoShown', () => {
  it('says what else the model had, by the rules its run was made with (Task 4.6): short earlier turns now, the notebook before', () => {
    expect(alsoShown({ shortHistory: true, newLife: null })).toBe('The model also had its own earlier turns, each kept short: where it was, what it heard, its results and events.');
    expect(alsoShown({ shortHistory: false, newLife: null })).toBe('The model also had its own recent turns, and its notebook as it was when they began.');
  });

  it("after a reset (Task 4.7) it says how the life began: the notebook from past lives, or the news that it was empty", () => {
    expect(alsoShown({ shortHistory: true, newLife: { opening: 'notebook', first: true } }))
      .toBe('This turn began a new life: the model had no earlier turns, and its notebook from past lives came just before this observation.');
    expect(alsoShown({ shortHistory: true, newLife: { opening: 'empty', first: true } }))
      .toBe('This turn began a new life: the model had no earlier turns, and the news that its notebook was empty came just before this observation.');
    expect(alsoShown({ shortHistory: true, newLife: { opening: 'notebook', first: false } })).toBe(
      'The model also had its own earlier turns of this life, each kept short: where it was, what it heard, its results and events. '
      + 'The first of them began with its notebook from past lives, unless the oldest turns had been dropped by then.',
    );
    expect(alsoShown({ shortHistory: true, newLife: { opening: 'empty', first: false } })).toBe(
      'The model also had its own earlier turns of this life, each kept short: where it was, what it heard, its results and events. '
      + 'The first of them began with the news that its notebook was empty, unless the oldest turns had been dropped by then.',
    );
  });
});

const usage = (inputTokens: number, cachedInputTokens: number, outputTokens: number, reasoningTokens: number) =>
  ({ inputTokens, cachedInputTokens, outputTokens, reasoningTokens });

describe('usageLine', () => {
  it('says the tokens read, with the part reused, and the tokens written apart from thinking, in plain words (audit P2-18)', () => {
    expect(usageLine({ usage: usage(1000, 800, 120, 20), costUsd: 0.0012, latencyMs: 3400, attempts: 2 }))
      .toBe('1,000 tokens read (800 reused) · 100 written · 20 thinking · $0.0012 · 3.4 s · 2 tries');
  });

  it('groups thousands, says one try, and a cost of nothing is $0.00', () => {
    expect(usageLine({ usage: usage(6000, 5000, 400, 0), costUsd: 0, latencyMs: 12000, attempts: 1 }))
      .toBe('6,000 tokens read (5,000 reused) · 400 written · 0 thinking · $0.00 · 12.0 s · 1 try');
  });

  it('says "price unknown" for a decision whose cost is unknown, beside any part that is known (final review C1, Ruling KM)', () => {
    expect(usageLine({ usage: usage(1000, 800, 100, 0), costUsd: 0, costUnknown: true, latencyMs: 1000, attempts: 1 }))
      .toBe('1,000 tokens read (800 reused) · 100 written · 0 thinking · price unknown · 1.0 s · 1 try');
    expect(usageLine({ usage: usage(1000, 800, 100, 0), costUsd: 0.0012, costUnknown: true, latencyMs: 1000, attempts: 1 }))
      .toBe('1,000 tokens read (800 reused) · 100 written · 0 thinking · $0.0012 + price unknown · 1.0 s · 1 try');
  });

  it('never shows a real cost as nothing, nor a negative count from an odd provider', () => {
    expect(usageLine({ usage: usage(10, 50, 5, 9), costUsd: 0.00003, latencyMs: 40, attempts: 0 }))
      .toBe('50 tokens read (50 reused) · 0 written · 9 thinking · under $0.0001 · 0.0 s · 0 tries');
    expect(usageLine({ usage: usage(0, 0, 0, 0), costUsd: 1.5, latencyMs: 0, attempts: 1 })).toContain('$1.50');
  });
});

describe('actionArgs (the inspector\'s "Read as")', () => {
  it('shows the args given, the text as written when it held no object, and the names written outside args', () => {
    expect(actionArgs({ tool: 'go_to', args: { target: 'lake' } })).toEqual({ code: '{"target":"lake"}', note: null });
    expect(actionArgs({ tool: 'look_around', args: {} })).toEqual({ code: null, note: 'no arguments' });
    expect(actionArgs({ tool: 'go_to', args: {}, argsText: 'big rock' })).toEqual({ code: 'big rock', note: 'not a JSON object, so it was refused' });
    expect(actionArgs({ tool: 'sleep', args: {}, outsideArgs: ['hours'] })).toEqual({ code: null, note: 'hours written outside its args, so it was refused' });
    expect(actionArgs({ tool: 'go_to', args: { target: 'lake' }, outsideArgs: ['run', 'speed'] }))
      .toEqual({ code: '{"target":"lake"}', note: 'run, speed written outside its args, so it was refused' });
  });
});

describe('per100Text', () => {
  it('reads repaired / skipped with one decimal, and "none" without decisions', () => {
    expect(per100Text({ repaired: 2, skipped: 5 })).toBe('2.0 / 5.0');
    expect(per100Text({ repaired: 0, skipped: 12.345 })).toBe('0.0 / 12.3');
    expect(per100Text(null)).toBe('none');
  });
});

describe('formatWords', () => {
  it('names how the reply was held to the answer form, in plain words', () => {
    expect(formatWords('schema')).toBe('Held to the answer form');
    expect(formatWords('json')).toMatch(/JSON/);
    expect(formatWords('none')).toMatch(/without the answer form/);
    expect(formatWords(null)).toBe('No reply came');
  });
});
