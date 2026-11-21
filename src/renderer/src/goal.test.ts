import { describe, expect, it } from 'vitest';
import type { GoalReport } from '../../shared/report';
import { compareMedianText, goalLifeLabel, goalMarkKind, goalMedianText, goalRateText, lastLifeNote, liveGoalText, onlyLifeTickNote, untickedText } from './goal';

// Task 8.0i (spec §16.1): the goal's words on the report and the live screen.

const report = (reached: number, counted: number, medianSeconds: number | null = null): GoalReport => ({
  goal: { id: 'fish', n: 2, place: null, text: null }, text: 'catch 2 fish between you', paragraph: '', auto: true, lives: [], reached, counted, unticked: 0, medianSeconds,
});

describe('the goal\'s words', () => {
  it('"Reached in X of Y lives (Z%)", rounded, one life said once', () => {
    expect(goalRateText(report(9, 24))).toBe('Reached in 9 of 24 lives (38%)');
    expect(goalRateText(report(1, 1))).toBe('Reached in 1 of 1 life (100%)');
    expect(goalRateText(report(0, 3))).toBe('Reached in 0 of 3 lives (0%)');
  });

  it('with no life counted yet, says so, with no percent; for your own goal, that nothing is ticked', () => {
    expect(goalRateText(report(0, 0))).toBe('No life has ended yet, so nothing is counted.');
    expect(goalRateText({ ...report(0, 0), unticked: 2 }, false)).toBe('No life is ticked yet.');
    expect(goalRateText(report(1, 2), false)).toBe('Reached in 1 of 2 lives (50%)');
    // Every life ticked, but the only one was cut short and ticked "not reached": known, yet not counted.
    expect(goalRateText(report(0, 0), false, true)).toBe('No life is counted.');
  });

  it('once the run has ended, a goal the app checks with no life counted says just that (review M1)', () => {
    expect(goalRateText(report(0, 0), true, true)).toBe('No life is counted.');
    expect(goalRateText({ ...report(0, 0), unticked: 1 }, false, true)).toBe('No life is ticked yet.');
  });

  it('"Your own goal": how many lives wait for a tick (Ruling JX); nothing when none do', () => {
    expect(untickedText(1)).toBe('1 life not ticked yet.');
    expect(untickedText(24)).toBe('24 lives not ticked yet.');
    expect(untickedText(0)).toBeNull();
  });

  it('the median time to reach it, in lengths of the run, said to be over the lives that reached it (audit A3)', () => {
    expect(goalMedianText(report(2, 3, 4320))).toBe('Median time to reach it, among the 2 lives that reached it: 1 h 12 min into a life.');
    expect(goalMedianText(report(1, 20, 60))).toBe('Median time to reach it, among the 1 life that reached it: 1 min into a life.');
    expect(goalMedianText(report(2, 3, null))).toBeNull();
    // The comparison's shorter line says the same.
    expect(compareMedianText(report(5, 24, 720))).toBe('Median 12 min into a life, among the 5 lives that reached it');
    expect(compareMedianText(report(0, 24, null))).toBeNull();
  });

  it('each life\'s mark, for a screen reader too', () => {
    const life = { life: 2, t0: 900, t1: 1800, afterSeconds: 300, counted: true };
    expect(goalLifeLabel({ ...life, reached: true })).toBe('Life 2: reached, 5 min in');
    expect(goalLifeLabel({ ...life, reached: true, afterSeconds: null })).toBe('Life 2: reached');
    expect(goalLifeLabel({ ...life, reached: false, afterSeconds: null })).toBe('Life 2: not reached');
    expect(goalLifeLabel({ ...life, reached: false, afterSeconds: null, counted: false })).toBe('Life 2: not over, not counted');
    expect(goalLifeLabel({ ...life, reached: false, afterSeconds: null, counted: false }, true)).toBe('Life 2: cut short, not counted');
    expect(goalLifeLabel({ ...life, reached: false, afterSeconds: null, counted: false, ticked: false }, true)).toBe('Life 2: not ticked yet');
    expect(goalLifeLabel({ ...life, reached: false, afterSeconds: null, counted: true, ticked: true }, true)).toBe('Life 2: not reached');
  });

  it('a life that is not a full try says why it isn\u2019t counted, reached or not (Line A2)', () => {
    const life = { life: 3, t0: 1800, t1: 2100, afterSeconds: 200, counted: false };
    expect(goalLifeLabel({ ...life, reached: true, cut: 'stopped' }, true)).toBe('Life 3: cut short by Stop, not counted (reached, 3 min in)');
    expect(goalLifeLabel({ ...life, reached: false, afterSeconds: null, cut: 'stopped' }, true)).toBe('Life 3: cut short by Stop, not counted');
    expect(goalLifeLabel({ ...life, reached: true, cut: 'short' }, true)).toBe('Life 3: shorter than the others, not counted (reached, 3 min in)');
    expect(goalLifeLabel({ ...life, reached: true, cut: 'going' })).toBe('Life 3: not over, not counted (reached, 3 min in)');
    // Your own goal: a cut life is not counted whether or not it was ticked.
    expect(goalLifeLabel({ ...life, reached: false, afterSeconds: null, cut: 'stopped', ticked: false }, true)).toBe('Life 3: cut short by Stop, not counted');
    expect(goalLifeLabel({ ...life, reached: true, afterSeconds: null, cut: 'stopped', ticked: true }, true)).toBe('Life 3: cut short by Stop, not counted (ticked reached)');
  });

  it('the live screen: whether this life has reached it, or missed it, or is decided as it ends', () => {
    const live = { text: 'catch 2 fish between you', auto: true, atEnd: false, reached: false, missed: false };
    expect(liveGoalText(live)).toBe('Not yet in this life');
    expect(liveGoalText({ ...live, reached: true })).toBe('Reached in this life');
    expect(liveGoalText({ ...live, text: 'everyone survives', atEnd: true })).toBe('Decided when this life ends');
    expect(liveGoalText({ ...live, text: 'everyone survives', atEnd: true, missed: true })).toBe('Missed in this life');
    expect(liveGoalText({ ...live, text: 'Be kind', auto: false })).toBe('You judge it in the report');
  });

  it('the note under the rate says how the last life counts, only when it matters (Line A2: reached or not, alike)', () => {
    type Cut = NonNullable<GoalReport['lives'][number]['cut']> | null;
    const lives = (cut: Cut, reached = false): GoalReport['lives'] => [
      { life: 1, t0: 0, t1: 900, reached: true, afterSeconds: 100, counted: true, cut: null },
      { life: 2, t0: 900, t1: 1000, reached, afterSeconds: reached ? 50 : null, counted: cut === null, cut },
    ];
    const g = (auto: boolean, cut: Cut, reached = false): GoalReport => ({ ...report(1, cut === null ? 2 : 1), auto, lives: lives(cut, reached) });
    expect(lastLifeNote(g(true, null), true)).toBeNull();
    const stopped = 'The last life was cut short by Stop, so it isn’t counted, reached or not: counting only the lives that reached the goal would make it look likelier than it is.';
    expect(lastLifeNote(g(true, 'stopped'), true)).toBe(stopped);
    expect(lastLifeNote(g(true, 'stopped', true), true)).toBe(stopped);
    expect(lastLifeNote(g(true, 'short', true), true)).toBe('The last life was shorter than the others (the run’s length isn’t a whole number of resets), so it isn’t counted, reached or not.');
    expect(lastLifeNote(g(true, 'going'), false)).toBe('The life going on now counts once it ends.');
    expect(lastLifeNote(g(false, 'stopped'), true)).toBe('The last life was cut short by Stop, so it isn’t counted, ticked or not.');
    expect(lastLifeNote(g(false, 'going'), false)).toBe('You can tick the lives once the run has ended.');
    const only: GoalReport = { ...report(0, 0), lives: [{ life: 1, t0: 0, t1: 600, reached: true, afterSeconds: 60, counted: false, cut: 'stopped' }] };
    expect(lastLifeNote(only, true)).toBe('The only life was cut short by Stop, so it isn’t counted, reached or not: counting only the lives that reached the goal would make it look likelier than it is.');
  });

  it('the tick of a run with one life says when that life can\u2019t count (Line A2)', () => {
    const life = { life: 1, t0: 0, t1: 600, reached: false, afterSeconds: null, counted: false, ticked: false };
    expect(onlyLifeTickNote({ ...life, cut: 'stopped' }, true)).toBe('This life was cut short by Stop, so it isn’t counted, whatever you tick.');
    expect(onlyLifeTickNote({ ...life, cut: null }, true)).toBe('Your own goal isn’t checked by the app: tick whether you judge it reached.');
    expect(onlyLifeTickNote({ ...life, cut: 'going' }, false)).toBe('You can tick it once the run has ended.');
  });
});

describe('a life\'s mark in the strip (Line A2)', () => {
  it('a tick only for a counted life that reached it; a life not counted is a dash, even when it reached it', () => {
    const l = { life: 1, t0: 0, t1: 900, afterSeconds: 60 };
    expect(goalMarkKind({ ...l, reached: true, counted: true })).toBe('right');
    expect(goalMarkKind({ ...l, reached: false, counted: true })).toBe('wrong');
    expect(goalMarkKind({ ...l, reached: true, counted: false })).toBe('none');                 // e.g. cut short by Stop
    expect(goalMarkKind({ ...l, reached: false, counted: false })).toBe('none');
  });
});
