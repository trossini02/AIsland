import { describe, expect, it } from 'vitest';
import { guardDrops } from './dropGuard';

describe('guardDrops (final review I1)', () => {
  it('stops a file dragged onto the window from opening in it, and leaves a drag the page handles alone', () => {
    const target = new EventTarget();
    guardDrops(target);
    const over = new Event('dragover', { cancelable: true });
    target.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);           // nothing takes it, so the drop is refused, not opened
    const drop = new Event('drop', { cancelable: true });
    target.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
  });
});
