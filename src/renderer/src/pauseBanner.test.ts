import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { PauseBanner, suggestedLimit } from './components/PauseBanner';
import type { LiveState } from '../../shared/live';

const paused = (reason: LiveState['pauseReason'], message: string): LiveState => ({
  runId: 'r', name: 'Run', status: 'paused', pauseReason: reason, pauseMessage: message, simSeconds: 60, realSeconds: 60,
  clockLabel: 'Day 1, 08:01', islandDay: 1, phase: 'day', life: 1, resets: 0, events: [], nextReset: null, costUsd: 0.4,
  estimateMidUsd: null, spendingLimitUsd: 5, agents: [], costUnknown: ['agent-1'], nightPassing: false,
});

describe('the cost_unknown pause banner (review N2, Ruling KM)', () => {
  it('says plainly what the owner can do: add the price in Settings and resume, or stop', () => {
    const html = renderToStaticMarkup(createElement(PauseBanner, { live: paused('cost_unknown', 'The cost of the last answer is unknown.'), onSettings: () => {} }));
    expect(html).toContain('Paused: the cost of an answer is unknown');
    expect(html).toContain('To go on, add the model&#x27;s price in Settings, then press Resume. Otherwise, press Stop.');
    expect(html).not.toContain('Raise limit');
  });

  it('offers to go on with no limit, the way out when the price can’t be added (re-review N6); no other pause offers it', () => {
    const html = renderToStaticMarkup(createElement(PauseBanner, { live: paused('cost_unknown', 'The cost of the last answer is unknown.'), onSettings: () => {} }));
    expect(html).toContain('Resume with no limit');
    const limit = renderToStaticMarkup(createElement(PauseBanner, { live: paused('spending_limit', 'The spending limit was reached.'), onSettings: () => {} }));
    expect(limit).not.toContain('Resume with no limit');
  });
});

describe('the raise-limit suggestion (final review M5)', () => {
  it('starts above what is spent, even from a $0 limit', () => {
    expect(suggestedLimit(5, 4.9)).toBe(10);
    expect(suggestedLimit(5.2, 5.2)).toBe(10.4);
    expect(suggestedLimit(0, 0.013)).toBe(0.03);
    expect(suggestedLimit(null, 0.4)).toBe(0.8);
  });
});

describe('the pause banner after AIsland closed (audit P2-24)', () => {
  const html = (reason: LiveState['pauseReason']) =>
    renderToStaticMarkup(createElement(PauseBanner, { live: paused(reason, 'AIsland closed while this run was going. Resume it to continue.'), onSettings: () => {} }));

  it('says it once, with where Resume carries on from, and offers no Settings, which cannot help', () => {
    const h = html('crash_resume');
    expect(h).toContain('AIsland closed during this run');
    expect(h).toContain('Resume to carry on from Day 1, 08:01.');
    expect(h).not.toContain('AIsland closed while this run was going');
    expect(h).not.toContain('Open Settings');
  });

  it('keeps Open Settings where Settings can help: a key, credits, a provider, a price', () => {
    for (const reason of ['auth', 'credits', 'provider_down', 'cost_unknown'] as const) expect(html(reason), reason).toContain('Open Settings');
    expect(html('spending_limit')).not.toContain('Open Settings');
  });
});
