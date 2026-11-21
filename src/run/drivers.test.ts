import { afterEach, describe, expect, it, vi } from 'vitest';
import { RealtimeDriver } from './drivers';

afterEach(() => { vi.unstubAllGlobals(); });

/**
 * A stand-in for setInterval that fires only when the test says so, the way Windows fires a short
 * interval: about every 15.6 ms, whatever was asked for.
 */
function coarseTimer() {
  let fn: (() => void) | null = null;
  vi.stubGlobal('setInterval', (f: () => void) => { fn = f; return 1; });
  vi.stubGlobal('clearInterval', () => { fn = null; });
  const clock = { now: 0 };
  const settle = () => new Promise((r) => setImmediate(r));
  return {
    clock,
    /** Wakes the driver without waiting for anything it starts. */
    trigger(ms: number) {
      clock.now += ms;
      fn?.();
    },
    async fire(ms: number) {
      clock.now += ms;
      fn?.();
      await settle();
    },
  };
}

describe('RealtimeDriver', () => {
  it('keeps to its speed when the timer fires late', async () => {
    const t = coarseTimer();
    let ticks = 0;
    const d = new RealtimeDriver(50, () => t.clock.now);
    d.start(async () => { ticks++; });
    for (let i = 0; i < 64; i++) await t.fire(15.625);
    d.stop();
    // One real second at speed 50 is 50 island seconds: 500 ticks of 0.1 s.
    expect(ticks).toBeGreaterThanOrEqual(495);
    expect(ticks).toBeLessThanOrEqual(500);
  });

  it('at speed 1 ticks once per 100 ms', async () => {
    const t = coarseTimer();
    let ticks = 0;
    const d = new RealtimeDriver(1, () => t.clock.now);
    d.start(async () => { ticks++; });
    for (let i = 0; i < 10; i++) await t.fire(100);
    d.stop();
    expect(ticks).toBe(10);
  });

  it('after a slow tick it catches up at most a quarter of a second', async () => {
    const t = coarseTimer();
    let ticks = 0;
    let release: () => void = () => {};
    const d = new RealtimeDriver(10, () => t.clock.now);
    d.start(() => { ticks++; return ticks === 1 ? new Promise<void>((r) => { release = r; }) : Promise.resolve(); });
    await t.fire(10);
    for (let i = 0; i < 100; i++) await t.fire(100);   // 10 s stuck on one tick
    release();
    await t.fire(10);
    await t.fire(10);
    d.stop();
    // 0.25 s at speed 10 is 2.5 island seconds: about 25 ticks, never the 1,000 the stuck time would add up to.
    expect(ticks).toBeGreaterThan(1);
    expect(ticks).toBeLessThanOrEqual(1 + 26);
  });

  it('a pause and a quick resume never let the old batch carry on', async () => {
    const t = coarseTimer();
    let old = 0, fresh = 0;
    let release: () => void = () => {};
    const d = new RealtimeDriver(10, () => t.clock.now);
    d.start(() => { old++; return old === 1 ? new Promise<void>((r) => { release = r; }) : Promise.resolve(); });
    await t.fire(1000);                    // a batch of 25 ticks starts, and waits on its first
    d.stop();                              // pause…
    d.start(async () => { fresh++; });     // …and resume straight away
    release();
    await t.fire(100);
    await t.fire(100);
    d.stop();
    expect(old).toBe(1);
    expect(fresh).toBeGreaterThan(0);
  });

  it('a long catch-up batch lets other work in every so often', async () => {
    const t = coarseTimer();
    let ticks = 0;
    const d = new RealtimeDriver(1000, () => t.clock.now);
    d.start(async () => { ticks++; });
    t.trigger(1000);                       // 0.25 s of catching up at speed 1000: 2,500 ticks
    const seenAt = await new Promise<number>((r) => setImmediate(() => r(ticks)));
    d.stop();
    expect(seenAt).toBeGreaterThan(0);
    expect(seenAt).toBeLessThanOrEqual(64);
  });
});
