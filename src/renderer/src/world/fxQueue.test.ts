import { describe, expect, it } from 'vitest';
import type { WorldFx } from '../../../shared/fx';
import { dueFx, enqueueFx, frameJumps, FX_LEAD, FX_MAX, FX_STALE } from './fxQueue';

// Task 5.3: when a queued effect plays, and which are dropped (the rule WorldView.queueFx runs each tick, without WebGL).

const strike = (t: number): WorldFx => ({ t, kind: 'strike', by: 'agent-1', target: 'zombie#1' });

describe('dueFx (Task 5.3)', () => {
  it('queueFx drops effects over 1 s old and keeps at most 64', () => {
    expect([FX_LEAD, FX_STALE, FX_MAX]).toEqual([0.25, 1, 64]);
    // At picture time 10: 8.9 is stale, 9.5 and 10.25 are due (the lead lands an impact on the sim's hit), 10.3 waits.
    const { play, keep } = dueFx([strike(8.9), strike(9.5), strike(10.25), strike(10.3)], 10);
    expect(play.map((f) => f.t)).toEqual([9.5, 10.25]);
    expect(keep.map((f) => f.t)).toEqual([10.3]);
    // A burst at high speed: of 100 waiting, the newest 64 are kept, in order.
    const many = Array.from({ length: 100 }, (_, i) => strike(20 + i));
    const later = dueFx(many, 10);
    expect(later.play).toEqual([]);
    expect(later.keep.map((f) => f.t)).toEqual(many.slice(36).map((f) => f.t));
    // And a burst all due at once (100 in one island second) plays no more than 64 either: the newest.
    const burst = Array.from({ length: 100 }, (_, i) => strike(100 + i / 100));
    const now = dueFx(burst, 101);
    expect(now.play.map((f) => f.t)).toEqual(burst.slice(36).map((f) => f.t));
    expect(now.keep).toEqual([]);
  });

  it('a queue that is not played (a hidden window) keeps only the newest 64 as frames keep coming (Task 5.7)', () => {
    let queue: WorldFx[] = [];
    for (let i = 0; i < 50; i++) queue = enqueueFx(queue, [strike(i), strike(i + 0.5)]);
    expect(queue).toHaveLength(FX_MAX);
    expect(queue.map((f) => f.t)).toEqual(Array.from({ length: 100 }, (_, i) => Math.floor(i / 2) + (i % 2) / 2).slice(36));
    expect(enqueueFx([], [])).toEqual([]);
  });

  it('plays nothing and keeps nothing from an empty queue', () => {
    expect(dueFx([], 5)).toEqual({ play: [], keep: [] });
  });
});

describe('the frame that ends a skipped night (Task 5.12, from the lane merge review)', () => {
  it("carries every strike of a long burst, but only those of the burst's last second are drawn", () => {
    // A burst of 300 island seconds after a frame at 1000 (the night passes with no live frames between): one strike every
    // 10 s through it, and the hit that woke a sleeper and ended it at 1300.
    const fx = [...Array.from({ length: 30 }, (_, i) => strike(1000 + i * 10)), strike(1299.6), strike(1300)];
    expect(frameJumps(1000, 1300)).toBe(true);                     // the view starts its picture again there (queue emptied)
    // Its picture time is the frame's less the picture's delay (RENDER_DELAY, the same 0.25 s as FX_LEAD).
    const { play, keep } = dueFx(enqueueFx([], fx), 1300 - FX_LEAD);
    expect(play.map((f) => f.t)).toEqual([1299.6, 1300]);
    expect(keep).toEqual([]);
  });

  it('a frame is a jump when it goes back, or more than 5 s past the newest', () => {
    expect([frameJumps(10, 9.8), frameJumps(10, 15), frameJumps(10, 15.01), frameJumps(-Infinity, 0)]).toEqual([true, false, true, true]);
    expect(frameJumps(10, 10.2)).toBe(false);
  });
});
