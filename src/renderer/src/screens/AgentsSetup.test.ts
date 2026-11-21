import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { RunConfig } from '../../../shared/config';
import { AgentsSetup, type AgentsHandlers } from './AgentsSetup';
import { initialSetup } from './setupModel';

const noop = (): void => {};
const handlers: AgentsHandlers = {
  onAdd: noop, onField: noop, onSetup: noop, onProvider: noop, onModel: noop, onName: noop, onPrompt: noop, onMemory: noop, onSex: noop,
  onPowers: noop, onAppearance: noop, onRemove: noop, onSettings: noop,
};
/** The spending limit box's tag, as the setup first draws it. */
const limitBox = (c: RunConfig): string =>
  renderToStaticMarkup(createElement(AgentsSetup, { config: c, keys: null, ...handlers })).match(/<input[^>]*type="number"[^>]*step="0.5"[^>]*>/)?.[0] ?? '';

describe('the spending limit box (Bug check 2026-11-14 I1)', () => {
  it('says "No limit" when empty for no limit', () => {
    expect(limitBox({ ...initialSetup(), spendingLimitUsd: null })).toContain('placeholder="No limit"');
  });
  it("never says \"No limit\" for a limit it couldn't read, as when the setup comes back after another screen with the text gone", () => {
    const box = limitBox({ ...initialSetup(), spendingLimitUsd: NaN });
    expect(box).not.toBe('');
    expect(box).not.toContain('No limit');
    expect(box).toContain('placeholder="Type the limit again"');
  });
});

// Housekeeping part 2 (Task RL's review): with "Until stopped" ticked the run has no end, so the greyed bar shows no
// length beside it, and a screen reader hears "until stopped", not the length it keeps for when the box is unticked.
describe('the run length bar (Task RL)', () => {
  const bar = (lengthHours: RunConfig['lengthHours']): { input: string; words: string } => {
    const html = renderToStaticMarkup(createElement(AgentsSetup, { config: { ...initialSetup(), lengthHours }, keys: null, ...handlers }));
    return {
      input: html.match(/<input[^>]*data-field="run-length"[^>]*>/)?.[0] ?? '',
      words: html.match(/<span[^>]*data-testid="run-length-words"[^>]*>(.*?)<\/span>/)?.[1] ?? 'missing',
    };
  };
  it('says its length in words and to a screen reader', () => {
    const { input, words } = bar(24);
    expect(words).toBe('1 day');
    expect(input).toContain('aria-valuetext="1 day"');
    expect(input).not.toContain('disabled');
  });
  it('with Until stopped ticked, shows no length, and a screen reader hears "until stopped"', () => {
    const { input, words } = bar(null);
    expect(input).toContain('disabled');
    expect(words).toBe('');
    expect(input).toContain('aria-valuetext="until stopped"');
  });
});
