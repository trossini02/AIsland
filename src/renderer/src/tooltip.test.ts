import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOOLTIP_CLOSE_MS, tooltipController } from './tooltip';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('a tooltip (WCAG 1.4.13: hoverable, dismissible, persistent)', () => {
  it('stays open while the pointer crosses from its mark onto it, and closes a moment after the pointer leaves both', () => {
    let shown = false;
    const t = tooltipController((on) => { shown = on; });
    t.open();
    expect(shown).toBe(true);
    t.leave();                                   // off the mark, on its way to the tooltip
    vi.advanceTimersByTime(TOOLTIP_CLOSE_MS - 1);
    expect(shown).toBe(true);
    t.open();                                    // on the tooltip now
    vi.advanceTimersByTime(TOOLTIP_CLOSE_MS * 5);
    expect(shown).toBe(true);
    t.leave();
    vi.advanceTimersByTime(TOOLTIP_CLOSE_MS);
    expect(shown).toBe(false);
  });

  it('closes at once on Escape or blur, and a closed one never reopens on its own', () => {
    let shown = false;
    const t = tooltipController((on) => { shown = on; });
    t.open();
    t.leave();
    t.close();
    expect(shown).toBe(false);
    vi.advanceTimersByTime(TOOLTIP_CLOSE_MS * 2);
    expect(shown).toBe(false);
    t.open();
    t.dispose();
    vi.advanceTimersByTime(TOOLTIP_CLOSE_MS * 2);
    expect(shown).toBe(true);                    // dispose only drops a pending close
  });
});
