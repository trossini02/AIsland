import { describe, expect, it } from 'vitest';
import type { AgentId } from '../shared/config';
import type { XY } from '../shared/geometry';
import { SimClock } from '../sim/clock';
import {
  DORMANT_MAX_S, EARSHOT_M, HURT_NEWS, REACTION_DELAY, TurnSchedule, hasNews, inEarshot, isDormant, phaseOffsets, phaseOrder, slotAtOrAfter, toApply,
  type AskMark, type NewsInput,
} from './turns';

const FIVE = ['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5'] as AgentId[];
const TEN = Array.from({ length: 10 }, (_, i) => `agent-${i + 1}`) as AgentId[];   // AgentId widens to 10 in Stage 3

/** Asks every agent the moment it is due, from `from` until `until`; gives each agent's ask times. */
function drive(s: TurnSchedule, from: number, until: number): Record<string, number[]> {
  const asks: Record<string, number[]> = {};
  for (let t = from; t <= until; t = s.earliest()) {
    for (const id of s.due(t)) {
      (asks[id] ??= []).push(t);
      s.taken(id, t);
    }
  }
  return asks;
}

describe('turn phases', () => {
  it('spreads agents evenly on the tick grid', () => {
    expect(phaseOffsets(10, 2)).toEqual([0, 5]);
    expect(phaseOffsets(10, 3)).toEqual([0, 3.3, 6.7]);
    expect(phaseOffsets(5, 10)).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5]);
    expect(phaseOffsets(10, 1)).toEqual([0]);
    const s = new TurnSchedule(FIVE, 10, 4, () => 1);
    const order = s.orderAt(0);
    expect(order.map((id) => s.serialize().next[id])).toEqual([0, 2, 4, 6, 8]);   // a fresh run: each at its phase
  });

  it('finds the first slot at or after a time, even far into a run', () => {
    expect(slotAtOrAfter(0, 3.3, 10)).toBe(3.3);
    expect(slotAtOrAfter(3.3, 3.3, 10)).toBe(3.3);                // on a slot: kept
    expect(slotAtOrAfter(3.4, 3.3, 10)).toBe(13.3);
    expect(slotAtOrAfter(0, 10, 10)).toBe(0);                      // an offset of a whole pace is phase 0
    expect(slotAtOrAfter(8.3, 3.3, 5)).toBe(8.3);                  // (8.3 - 3.3) / 5 is a hair over 1 in floats
    const skipped: string[] = [];                                  // float drift never skips a slot, far into a run too
    for (let pace = 5; pace <= 60; pace += 0.5) {
      for (let n = 1; n <= 10; n++) {
        for (const off of phaseOffsets(pace, n)) {
          for (const k of [0, 1, 2, 3, 5, 7, 11, 100, 999, 10007]) {
            const slot = Math.round((off + k * pace) * 1000) / 1000;
            if (slotAtOrAfter(slot, off, pace) !== slot || slotAtOrAfter(slot - pace / 2, off, pace) !== slot) {
              skipped.push(`${slot} (pace ${pace}, offset ${off})`);
            }
          }
        }
      }
    }
    expect(skipped).toEqual([]);
  });

  it('reshuffles at each dawn from the seed alone', () => {
    const seed = 12345;
    const ids = [...FIVE];
    expect(phaseOrder(seed, 3, ids)).toEqual(phaseOrder(seed, 3, ids));
    expect([...phaseOrder(seed, 3, ids)].sort()).toEqual(FIVE);   // a reordering of the same agents
    expect(ids).toEqual(FIVE);                                     // the input is left as it was
    const days = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(new Set(days.map((d) => phaseOrder(seed, d, FIVE)[0])).size).toBe(5);   // each agent comes first sometimes
    expect(days.map((d) => phaseOrder(seed + 1, d, FIVE))).not.toEqual(days.map((d) => phaseOrder(seed, d, FIVE)));

    const clock = new SimClock(1800);
    const dayAt = (t: number) => clock.dawnDay(t);
    const a = new TurnSchedule(FIVE, 10, seed, dayAt), b = new TurnSchedule(FIVE, 10, seed, dayAt);
    for (const d of days) {
      const dawn = clock.tAt(d + 1, 6, 0);
      expect(a.orderAt(dawn)).toEqual(b.orderAt(dawn));
      expect(a.orderAt(dawn)).toEqual(phaseOrder(seed, d + 1, FIVE));
      expect(a.orderAt(dawn - 0.1)).toEqual(phaseOrder(seed, d, FIVE));
    }
  });

  it('gives each agent turns one pace apart within a day', () => {
    const pace = 10, clock = new SimClock(1800), end = 2 * 1800;
    const s = new TurnSchedule(FIVE, pace, 7, (t) => clock.dawnDay(t));
    const asks = drive(s, 0, end);
    const dawns = [clock.nextDawnT(0), clock.nextDawnT(clock.nextDawnT(0))];
    expect(dawns[1]).toBeLessThan(end);
    let odd = 0;
    for (const id of FIVE) {
      const ts = asks[id];
      expect(ts.length).toBeGreaterThan(300);
      const oddStarts: number[] = [];
      for (let i = 1; i < ts.length; i++) {
        const gap = ts[i] - ts[i - 1];
        if (Math.abs(gap - pace) < 1e-6) continue;
        expect(gap).toBeGreaterThanOrEqual(pace / 2 - 1e-6);
        expect(gap).toBeLessThan(1.5 * pace);
        oddStarts.push(ts[i - 1]);
      }
      expect(oddStarts.length).toBeLessThanOrEqual(dawns.length);
      for (const o of oddStarts) {
        expect(dawns.some((D) => o >= D - pace / 2 - 1e-6 && o < D + pace / 2 + 1e-6), `${id} at ${o}`).toBe(true);
      }
      odd += oddStarts.length;
    }
    expect(odd).toBeGreaterThan(0);                                // the reshuffle moved someone's phase
    const dayOne = FIVE.map((id) => asks[id].find((t) => t >= 100)! % pace).map((o) => Math.round(o * 10) / 10);
    expect(dayOne.sort((x, y) => x - y)).toEqual(phaseOffsets(pace, 5));   // spread evenly
  });

  it('agents due at the same instant come in step order, rotated each turn', () => {
    const pace = 0.5;
    const s = new TurnSchedule(TEN, pace, 3, () => 1);
    const order = s.orderAt(0);
    expect(s.stepOrder(0)).toEqual(order);
    expect(s.stepOrder(0.5)).toEqual([...order.slice(1), order[0]]);
    expect(s.stepOrder(5)).toEqual(order);                         // ten turns on, round again
    const firsts = new Map<number, Set<AgentId>>();                // phase on the 0.1 s grid -> who came first there
    let shared = 0;
    for (let t = 0; t < 10 * pace; t = s.earliest()) {
      const due = s.due(t);
      if (due.length > 1) {
        shared++;
        expect(due).toEqual(s.stepOrder(t).filter((id) => due.includes(id)));
        const phase = Math.round((t % pace) * 10);
        firsts.set(phase, (firsts.get(phase) ?? new Set()).add(due[0]));
      }
      for (const id of due) s.taken(id, t);
    }
    expect(shared).toBeGreaterThan(0);                             // the offsets collide
    expect(firsts.size).toBeGreaterThan(0);
    for (const who of firsts.values()) expect(who.size).toBe(2);   // the one first in a shared slot changes
  });
});

describe('when a decision applies', () => {
  const rank = (id: AgentId) => FIVE.indexOf(id);
  const at = (pos: Partial<Record<AgentId, XY>>) => (id: AgentId) => pos[id]!;

  it('applies a decision 5 s after it was asked', () => {
    expect(REACTION_DELAY).toBe(5);
    const p = { agentId: 'agent-1' as AgentId, t: 0 };
    const posOf = at({ 'agent-1': { x: 0, y: 0 } });
    expect(toApply([p], 4.9, [], posOf, rank)).toEqual([]);
    expect(toApply([p], 5, [], posOf, rank)).toEqual([p]);
    expect(toApply([p], 5 - 1e-9, [], posOf, rank)).toEqual([p]);   // float noise is no delay
    expect(toApply([], 100, [], posOf, rank)).toEqual([]);
  });

  it('applies early for a looker in earshot, not for one far away', () => {
    expect(EARSHOT_M).toBe(15);
    expect(inEarshot({ x: 0, y: 0 }, { x: 9, y: 12 })).toBe(true);
    expect(inEarshot({ x: 0, y: 0 }, { x: 15.01, y: 0 })).toBe(false);
    const p = { agentId: 'agent-1' as AgentId, t: 0 };
    const posOf = at({ 'agent-1': { x: 0, y: 0 } });
    expect(toApply([p], 3.3, [{ id: 'agent-2', pos: { x: 10, y: 0 } }], posOf, rank)).toEqual([p]);
    expect(toApply([p], 3.3, [{ id: 'agent-2', pos: { x: 20, y: 0 } }], posOf, rank)).toEqual([]);
    expect(toApply([p], 3.3, [{ id: 'agent-1', pos: { x: 0, y: 0 } }], posOf, rank)).toEqual([]);   // not for itself
  });

  it('radio partners count as in earshot (Task 3.10, P11): far apart but linked, a looker forces the earlier decision', () => {
    const p = { agentId: 'agent-1' as AgentId, t: 0 };
    const posOf = at({ 'agent-1': { x: 0, y: 0 } });
    const far = [{ id: 'agent-2' as AgentId, pos: { x: 80, y: 0 } }];
    const linked = (a: AgentId, b: AgentId) => [a, b].sort().join() === 'agent-1,agent-2';
    expect(toApply([p], 3.3, far, posOf, rank)).toEqual([]);
    expect(toApply([p], 3.3, far, posOf, rank, linked)).toEqual([p]);
    expect(toApply([p], 3.3, [{ id: 'agent-3', pos: { x: 80, y: 0 } }], posOf, rank, linked)).toEqual([]);   // not linked to Red
    expect(toApply([p], 3.3, [{ id: 'agent-1', pos: { x: 0, y: 0 } }], posOf, rank, () => true)).toEqual([]);   // not for itself
  });

  it('never applies a decision before an earlier-asked one', () => {
    const p1 = { agentId: 'agent-1' as AgentId, t: 0, tag: 'far' };
    const p2 = { agentId: 'agent-2' as AgentId, t: 2, tag: 'near' };
    const p3 = { agentId: 'agent-4' as AgentId, t: 2.5, tag: 'later' };
    const posOf = at({ 'agent-1': { x: 0, y: 0 }, 'agent-2': { x: 100, y: 0 }, 'agent-4': { x: 0, y: 100 } });
    const lookers = [{ id: 'agent-3' as AgentId, pos: { x: 105, y: 0 } }];
    const got = toApply([p3, p2, p1], 3, lookers, posOf, rank);
    expect(got).toEqual([p1, p2]);                                 // p3 was asked later and nobody looks near it
    expect(got[0]).toBe(p1);                                       // the caller's own objects come back
    const q1 = { agentId: 'agent-3' as AgentId, t: 1 }, q2 = { agentId: 'agent-2' as AgentId, t: 1 };
    expect(toApply([q1, q2], 6, [], posOf, rank)).toEqual([q2, q1]);   // asked together: in step order
  });
});

describe('a saved schedule', () => {
  it('a restored schedule goes on where it was', () => {
    const clock = new SimClock(1800);
    const dayAt = (t: number) => clock.dawnDay(t);
    const a = new TurnSchedule(FIVE, 10, 9, dayAt);
    drive(a, 0, 1700);                                             // past the first dawn
    const now = a.earliest();
    const b = new TurnSchedule(FIVE, 10, 9, dayAt, a.serialize(), now);
    expect(b.serialize()).toEqual(a.serialize());
    for (let i = 0, t = now; i < 60; i++, t = a.earliest()) {
      expect(b.earliest()).toBe(t);
      const due = a.due(t);
      expect(b.due(t)).toEqual(due);
      for (const id of due) { a.taken(id, t); b.taken(id, t); }
    }
    b.rewind('agent-3', 7);
    expect(b.due(7)).toContain('agent-3');
    expect(b.earliest()).toBe(7);

    const copy = a.serialize();
    copy.next['agent-1'] = -1;
    expect(a.serialize().next['agent-1']).not.toBe(-1);            // the save is a copy

    const c = new TurnSchedule(FIVE, 10, 9, dayAt, { next: { 'agent-1': 1234.5 } }, 1000);
    expect(c.serialize().next['agent-1']).toBe(1234.5);
    expect(c.serialize().next['agent-2']).toBe(slotAtOrAfter(1000, c.offsetOf('agent-2', 1000), 10));   // missing: next slot
    expect(() => c.offsetOf('agent-9' as AgentId, 0)).toThrow();
  });
});

describe('hasNews and isDormant', () => {
  const mark: AskMark = { t: 0, health: 80, bands: [0, 1, 0] };
  const quiet: NewsInput = {
    heard: false, owner: false, plans: false, told: false, failed: false, burned: false, health: 80, bands: [0, 1, 0], mark, zombieInSight: false,
  };

  it('has no news when nothing changed since the ask', () => {
    expect(hasNews(quiet)).toBe(false);
  });

  it.each(['heard', 'owner', 'plans', 'told', 'failed', 'burned', 'zombieInSight'] as const)('%s is news', (flag) => {
    expect(hasNews({ ...quiet, [flag]: true })).toBe(true);
  });

  it('a hurt since the ask (health down 5 or more) is news; a slow drain, the same or more is not (Ruling MC)', () => {
    expect(HURT_NEWS).toBe(5);
    expect(hasNews({ ...quiet, health: 70 })).toBe(true);           // 80 -> 70
    expect(hasNews({ ...quiet, health: 75 })).toBe(true);           // 80 -> 75
    expect(hasNews({ ...quiet, health: 75.5 })).toBe(false);        // a starving agent's slow loss
    expect(hasNews({ ...quiet, health: 80 })).toBe(false);
    expect(hasNews({ ...quiet, health: 95 })).toBe(false);
    expect(hasNews({ ...quiet, health: null, mark: { ...mark, health: null } })).toBe(false);   // no health on this island
  });

  it('a vital crossing a warning line since the ask is news; getting better is not', () => {
    expect(hasNews({ ...quiet, bands: [1, 1, 0] })).toBe(true);     // food 0 -> 1
    expect(hasNews({ ...quiet, bands: [0, 2, 0] })).toBe(true);     // water 1 -> 2
    expect(hasNews({ ...quiet, bands: [0, 1, 3] })).toBe(true);     // energy 0 -> 3
    expect(hasNews({ ...quiet, bands: [0, 0, 0] })).toBe(false);    // water 1 -> 0
  });

  it('with no mark (never asked, or a reset since), only the flags are news', () => {
    expect(hasNews({ ...quiet, mark: undefined, health: 10, bands: [3, 3, 3] })).toBe(false);
    expect(hasNews({ ...quiet, mark: undefined, heard: true })).toBe(true);
  });

  it('a sleeper is dormant whatever happens, unless its end-of-day turn is due (Task 2.6)', () => {
    expect(isDormant({ asleep: true, endOfDayDue: false, underWay: null, news: true, sinceAsk: 500 })).toBe(true);
    expect(isDormant({ asleep: true, endOfDayDue: true, underWay: null, news: false, sinceAsk: 0 })).toBe(false);
  });

  it('an agent with nothing under way (sitting, hiding, standing) is never dormant', () => {
    expect(isDormant({ asleep: false, endOfDayDue: false, underWay: null, news: false, sinceAsk: 0 })).toBe(false);
  });

  it('a job or a wait is dormant until news or the cap: an agent is asked at least every 120 s (Ruling MA)', () => {
    expect(DORMANT_MAX_S).toBe(120);
    for (const underWay of ['job', 'wait'] as const) {
      expect(isDormant({ asleep: false, endOfDayDue: false, underWay, news: false, sinceAsk: 10 })).toBe(true);
      expect(isDormant({ asleep: false, endOfDayDue: false, underWay, news: false, sinceAsk: 119.9 })).toBe(true);
      expect(isDormant({ asleep: false, endOfDayDue: false, underWay, news: false, sinceAsk: 120 })).toBe(false);   // the cap, per agent
      expect(isDormant({ asleep: false, endOfDayDue: false, underWay, news: true, sinceAsk: 10 })).toBe(false);
    }
    expect(isDormant({ asleep: true, endOfDayDue: false, underWay: null, news: false, sinceAsk: 500 })).toBe(true);   // a sleeper has no cap (R-OF5)
  });
});

describe('the marks a schedule keeps', () => {
  it('commits, saves, restores and clears each agent\'s mark', () => {
    const s = new TurnSchedule(FIVE, 10, 9, () => 1);
    expect(s.markOf('agent-1')).toBeUndefined();
    s.mark('agent-1', { t: 30, health: 90, bands: [0, 1] });
    expect(s.markOf('agent-1')).toEqual({ t: 30, health: 90, bands: [0, 1] });
    const saved = s.serialize();
    expect(saved.marks).toEqual({ 'agent-1': { t: 30, health: 90, bands: [0, 1] } });
    saved.marks['agent-1'].bands.push(3);
    expect(s.markOf('agent-1')!.bands).toEqual([0, 1]);             // the save is a copy
    const b = new TurnSchedule(FIVE, 10, 9, () => 1, s.serialize(), 40);
    expect(b.markOf('agent-1')).toEqual({ t: 30, health: 90, bands: [0, 1] });
    expect(new TurnSchedule(FIVE, 10, 9, () => 1, { next: {} }, 40).markOf('agent-1')).toBeUndefined();   // saved before marks
    b.clearMarks();
    expect(b.markOf('agent-1')).toBeUndefined();
    expect(b.serialize().marks).toEqual({});
  });
});
