import { describe, expect, it } from 'vitest';
import { SimClock } from '../sim/clock';
import { countCalls } from './callCounts';
import type { CallEntry } from './calls';

describe('countCalls', () => {
  it('splits calls into day and bedtime per agent per island day', () => {
    const clock = new SimClock(1800);
    const at = (d: number, h: number, m: number, agentId: string, purpose: 'decision' | 'think_back'): CallEntry =>
      ({ kind: 'call', t: clock.tAt(d, h, m), agentId, purpose, life: 1 }) as unknown as CallEntry;
    const calls = [
      at(1, 10, 0, 'a', 'decision'), at(1, 10, 0, 'b', 'decision'),
      at(1, 20, 0, 'a', 'decision'), at(1, 20, 0, 'b', 'think_back'),
      at(2, 3, 0, 'a', 'decision'),
    ];
    const n = countCalls(calls, clock, 2);
    expect(n.total).toBe(5);
    expect(n.day).toBe(2);
    expect(n.bedtime).toBe(3);
    expect(n.byPurpose).toEqual({ decision: 4, think_back: 1 });
    // The last call is at Day 2 03:00; the run is 19 hours long from the 08:00 start, 19/24 of a day.
    expect(n.islandDays).toBeCloseTo(calls.length ? clock.tAt(2, 3, 0) / 1800 : 0, 6);
    expect(n.perAgentPerDay).toBeCloseTo(5 / 2 / n.islandDays, 6);
  });
});
