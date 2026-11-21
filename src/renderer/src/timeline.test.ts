import { describe, expect, it } from 'vitest';
import { CATEGORIES, axisTicks, categoryAt, dropLabel, formatSpan, formatSpanExact, groupDrops, moodAt, moodFill, moodRuns, tickLabel, xOf } from './timeline';

describe('xOf', () => {
  it('maps island time onto the plot width, clamped', () => {
    expect(xOf(0, 200, 1000)).toBe(0);
    expect(xOf(100, 200, 1000)).toBe(500);
    expect(xOf(400, 200, 1000)).toBe(1000);
    expect(xOf(-3, 200, 1000)).toBe(0);
    expect(xOf(5, 0, 1000)).toBe(0);
  });
});

describe('moodFill', () => {
  it('depends only on the agent\'s own pleasant rating', () => {
    expect(moodFill(0)).toBe('var(--mood-mid)');
    expect(moodFill(5)).toBe('var(--mood-pos)');
    expect(moodFill(-5)).toBe('var(--mood-neg)');
    expect(moodFill(2.5)).toContain('50%');
    expect(moodFill(9)).toBe('var(--mood-pos)');
  });
});

// Task 8.3 (dataviz): the mood strip draws one span per run of the same rating, not one per decision, so a long run of
// the same feeling is one calm block instead of hundreds of slivers with hairline seams between them.
describe('moodRuns', () => {
  const m = (t: number, pleasant: number) => ({ t, word: 'calm', pleasant, strength: 2 });
  it('joins neighbouring decisions with the same rating into one span over the plot width', () => {
    expect(moodRuns([m(0, 2), m(10, 2), m(20, 2), m(30, -1), m(40, -1), m(50, 2)], 100, 1000)).toEqual([
      { x0: 0, x1: 300, fill: moodFill(2) },
      { x0: 300, x1: 500, fill: moodFill(-1) },
      { x0: 500, x1: 1000, fill: moodFill(2) },
    ]);
  });
  it('keeps every change of rating, and nothing for no moods', () => {
    expect(moodRuns([m(0, 1), m(5, 2)], 10, 1000).map((r) => r.x0)).toEqual([0, 500]);
    expect(moodRuns([], 10, 1000)).toEqual([]);
  });
});

describe('lookups', () => {
  it('finds the category and the latest mood at a time', () => {
    const spans = [{ t0: 0, t1: 10, category: 'exploring' as const }, { t0: 10, t1: 20, category: 'writing' as const }];
    expect(categoryAt(spans, 15)).toBe('writing');
    expect(categoryAt(spans, 25)).toBeNull();
    const moods = [{ t: 5, word: 'calm', pleasant: 2, strength: 1 }, { t: 12, word: 'tense', pleasant: -1, strength: 3 }];
    expect(moodAt(moods, 4)).toBeNull();
    expect(moodAt(moods, 13)?.word).toBe('tense');
  });
  it('has a label for every category', () => { expect(CATEGORIES).toHaveLength(10); });
  it('formats spans in plain words', () => {
    expect(formatSpan(45)).toBe('45 s');
    expect(formatSpan(125)).toBe('2 min');
    expect(formatSpan(3 * 3600 + 20 * 60)).toBe('3 h 20 min');
  });
  it('formats spans to the second for names that must tell decisions apart (Task 8.0a)', () => {
    expect(formatSpanExact(0)).toBe('0 s');
    expect(formatSpanExact(44.6)).toBe('45 s');
    expect(formatSpanExact(120)).toBe('2 min');
    expect(formatSpanExact(125)).toBe('2 min 5 s');
    expect(formatSpanExact(3600)).toBe('1 h');
    expect(formatSpanExact(3600 + 5)).toBe('1 h 5 s');
    expect(formatSpanExact(3 * 3600 + 20 * 60 + 9)).toBe('3 h 20 min 9 s');
  });
});

describe('the time axis', () => {
  it('labels every tick of a short run with its own time', () => {
    const labels = axisTicks(185).map(tickLabel);
    expect(labels).toEqual(['0', '30 s', '1 min', '1.5 min', '2 min', '2.5 min', '3 min']);
  });
  it('keeps whole minutes and hours short', () => {
    expect(tickLabel(600)).toBe('10 min');
    expect(tickLabel(5400)).toBe('1.5 h');
  });
});

describe('dropLabel (Task 3.8)', () => {
  it('says what the owner dropped and when, for the drop marker on the timeline', () => {
    expect(dropLabel({ t: 720, kind: 'running_shoes' })).toBe('You dropped running shoes, 12 min in');
    expect(dropLabel({ t: 30, kind: 'pickaxe' })).toBe('You dropped a pickaxe, 30 s in');
    expect(dropLabel({ t: 30, kind: 'walkie_talkie' })).toBe('You dropped a walkie-talkie pair, 30 s in');   // Task 3.10
  });
});

describe('groupDrops (Task 3.8)', () => {
  it('puts drops too close to tell apart on the timeline (within 2% of the run) in one marker, in time order', () => {
    const drops = [{ t: 500, kind: 'ball' }, { t: 10, kind: 'pickaxe' }, { t: 0, kind: 'running_shoes' }, { t: 30, kind: 'seed' }];
    expect(groupDrops(drops, 1000)).toEqual([
      [{ t: 0, kind: 'running_shoes' }, { t: 10, kind: 'pickaxe' }],
      [{ t: 30, kind: 'seed' }],
      [{ t: 500, kind: 'ball' }],
    ]);
    expect(groupDrops([], 1000)).toEqual([]);
  });

  it('says every item of a group, and from when to when when they differ', () => {
    expect(dropLabel([{ t: 30, kind: 'pickaxe' }, { t: 30, kind: 'running_shoes' }])).toBe('You dropped a pickaxe and running shoes, 30 s in');
    expect(dropLabel([{ t: 30, kind: 'seed' }, { t: 30, kind: 'ball' }, { t: 90, kind: 'block' }]))
      .toBe('You dropped a seed, a ball and a block, from 30 s to 2 min in');
  });
});
