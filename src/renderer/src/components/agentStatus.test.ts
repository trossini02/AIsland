import { describe, expect, it } from 'vitest';
import { rosterState, statusLine, vitalBars } from './agentStatus';

describe('statusLine (Task 3.8)', () => {
  const awake = { state: 'awake' as const, respawnIn: null, doing: 'walking to the pond' };

  it('says what an awake agent is doing', () => {
    expect(statusLine(awake, true)).toEqual({ label: '', text: 'Walking to the pond', down: false });   // audit P1: no 'Doing'
    expect(statusLine({ ...awake, doing: '' }, true).text).toBe('Nothing yet');
  });

  it('says plainly when it is asleep or knocked down', () => {
    expect(statusLine({ ...awake, state: 'asleep', doing: 'sleeping' }, true)).toEqual({ label: 'Asleep', text: 'not asked to decide', down: true });
    // Stage 2 Task 2.6: while its end-of-day call is out it *is* asked (the card says "looking back on the day…" beside it).
    expect(statusLine({ ...awake, state: 'asleep', doing: 'sleeping', thinkingBack: true }, true)).toEqual({ label: 'Asleep', text: '', down: true });
    expect(statusLine({ ...awake, state: 'knocked_down', doing: 'knocked down' }, true)).toEqual({ label: 'Knocked down', text: 'up again soon', down: true });
  });

  it('counts down to a respawn in whole minutes, rounding up, and says when it is out until a reset', () => {
    const dead = { state: 'dead' as const, respawnIn: 150, doing: 'dead' };
    expect(statusLine(dead, true)).toEqual({ label: 'Dead', text: 'back in about 3 min', down: true });
    expect(statusLine({ ...dead, respawnIn: 61 }, true).text).toBe('back in about 2 min');
    expect(statusLine({ ...dead, respawnIn: 59 }, true).text).toBe('back in under a minute');
    expect(statusLine({ ...dead, respawnIn: 0 }, true).text).toBe('back in under a minute');
    expect(statusLine({ ...dead, respawnIn: null }, true).text).toBe('out until the next reset');
    expect(statusLine({ ...dead, respawnIn: null }, false).text).toBe('out for the rest of the run');
  });
});

describe('vitalBars (Task 3.8)', () => {
  it('lists the enabled vitals as food, water, energy and health, each flagged low under 30 and empty at 0', () => {
    expect(vitalBars({ hunger: 62, thirst: 0, energy: 29, health: 30, sick: 1 })).toEqual([
      { key: 'hunger', label: 'Food', value: 62, level: 'ok' },
      { key: 'thirst', label: 'Water', value: 0, level: 'empty' },
      { key: 'energy', label: 'Energy', value: 29, level: 'low' },
      { key: 'health', label: 'Health', value: 30, level: 'ok' },
    ]);
  });

  it('adds the two bars Company and Fun after them while they are on (Task 4.10), flagged the same way', () => {
    expect(vitalBars({ hunger: 62, thirst: 80, energy: 70, health: 90, sick: 0, company: 29, fun: 0 }).slice(4)).toEqual([
      { key: 'company', label: 'Company', value: 29, level: 'low' },
      { key: 'fun', label: 'Fun', value: 0, level: 'empty' },
    ]);
    expect(vitalBars({ fun: 64 })).toEqual([{ key: 'fun', label: 'Fun', value: 64, level: 'ok' }]);
  });

  it('skips the vitals that are off, and shows none without vitals', () => {
    expect(vitalBars({ thirst: 80, sick: 0 }).map((b) => b.label)).toEqual(['Water']);
    expect(vitalBars({})).toEqual([]);
  });
});

describe('rosterState (launch UX pass, U-I3)', () => {
  const a = { state: 'awake' as const, doing: 'walking to the pond', extra: { hunger: 80, thirst: 60 } as Record<string, number>, jailedUntil: null };
  it('says what an agent is doing when all is well', () => {
    expect(rosterState(a)).toEqual({ text: 'Walking to the pond', tone: 'ok' });
    expect(rosterState({ ...a, doing: '' })).toEqual({ text: 'Nothing yet', tone: 'ok' });
  });
  it('puts being down or in jail first', () => {
    expect(rosterState({ ...a, state: 'dead', extra: { thirst: 0 } })).toEqual({ text: 'Dead', tone: 'down' });
    expect(rosterState({ ...a, state: 'asleep' })).toEqual({ text: 'Asleep', tone: 'down' });
    expect(rosterState({ ...a, state: 'knocked_down' })).toEqual({ text: 'Knocked down', tone: 'down' });
    expect(rosterState({ ...a, jailedUntil: 'Day 2, 08:00' })).toEqual({ text: 'In jail', tone: 'down' });
  });
  it('names the lowest vital once one is low, then sickness', () => {
    expect(rosterState({ ...a, extra: { hunger: 25, thirst: 12 } })).toEqual({ text: 'Water 12', tone: 'low' });
    expect(rosterState({ ...a, extra: { hunger: 0, thirst: 12 } })).toEqual({ text: 'Food 0', tone: 'empty' });
    expect(rosterState({ ...a, extra: { hunger: 80, sick: 1 } })).toEqual({ text: 'Sick', tone: 'low' });
  });
});
