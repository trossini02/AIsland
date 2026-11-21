import { describe, expect, it } from 'vitest';
import { prayerNotifier, shouldNotify } from './notify';

// Task 7.5 (spec §12.10): a prayer that comes while the window is hidden in the tray shows a gentle system notification,
// at most one per minute of real time.

describe('shouldNotify', () => {
  it('is true the first time, then once 60 s of real time have passed', () => {
    expect(shouldNotify(null, 0)).toBe(true);
    expect(shouldNotify(0, 59_999)).toBe(false);
    expect(shouldNotify(0, 60_000)).toBe(true);
  });
});

describe('prayerNotifier', () => {
  function rig(o: { visible?: boolean; supported?: boolean; window?: 'none' | 'destroyed' } = {}) {
    const shown: { title: string; body: string }[] = [];
    let now = 1_000_000;
    let visible = o.visible ?? false;
    const win = { isDestroyed: () => o.window === 'destroyed', isVisible: () => visible };
    class FakeNotification {
      static isSupported(): boolean { return o.supported ?? true; }
      constructor(private readonly opts: { title: string; body: string }) {}
      show(): void { shown.push(this.opts); }
    }
    const notify = prayerNotifier(() => (o.window === 'none' ? null : win), FakeNotification, () => now);
    return {
      notify, shown,
      later(ms: number) { now += ms; },
      show(v: boolean) { visible = v; },
    };
  }

  it('says who prayed while the window is hidden in the tray, at most once a minute', () => {
    const r = rig();
    r.notify('Red');
    expect(r.shown).toEqual([{ title: 'AIsland', body: 'Red prayed to you.' }]);
    r.later(59_999);
    r.notify('Blue');
    expect(r.shown).toHaveLength(1);
    r.later(1);
    r.notify('Blue');
    expect(r.shown.map((s) => s.body)).toEqual(['Red prayed to you.', 'Blue prayed to you.']);
  });

  it('stays quiet while the window shows (the Live screen tells the owner), and the quiet time does not count', () => {
    const r = rig({ visible: true });
    r.notify('Red');
    expect(r.shown).toEqual([]);
    r.show(false);
    r.notify('Red');
    expect(r.shown.map((s) => s.body)).toEqual(['Red prayed to you.']);
  });

  it('shows nothing where notifications are not supported, and notifies when there is no window to see', () => {
    const quiet = rig({ supported: false });
    quiet.notify('Red');
    expect(quiet.shown).toEqual([]);
    for (const window of ['none', 'destroyed'] as const) {
      const r = rig({ visible: true, window });
      r.notify('Green');
      expect(r.shown.map((s) => s.body), window).toEqual(['Green prayed to you.']);
    }
  });
});
