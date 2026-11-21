import { describe, expect, it } from 'vitest';
import { agentsInRunsText, markLabel, markKind, memoryScoreText, missingReasons, pointsText, questionsAfterRemove, runsText, scoreText } from './interview';

describe('a memory score with what it is of (U-I6)', () => {
  it("says how many questions one agent's score is the mean mark of", () => {
    expect(memoryScoreText(50, 4)).toBe('50% (4 questions)');
    expect(memoryScoreText(100, 1)).toBe('100% (1 question)');
    expect(memoryScoreText(null, 4)).toBe('no answer');
  });

  it("says how many agents, in how many runs, a model's mean score comes from", () => {
    expect(agentsInRunsText(3, 2)).toBe('3 agents, 2 runs');
    expect(agentsInRunsText(1, 1)).toBe('1 agent, 1 run');
    expect(agentsInRunsText(undefined, 2)).toBe('2 runs');      // a row from before agents were counted
  });
});

describe('the memory check in words (Task 8.0f)', () => {
  it('a score is a whole per cent; a difference is signed percentage points; none is "no answer"', () => {
    expect(scoreText(66.666)).toBe('67%');
    expect(scoreText(0)).toBe('0%');
    expect(scoreText(null)).toBe('no answer');
    expect(pointsText(12.4)).toBe('+12 pts');
    expect(pointsText(-5)).toBe('−5 pts');
    expect(pointsText(0.2)).toBe('0 pts');
    expect(pointsText(1)).toBe('+1 pt');
    expect(pointsText(null)).toBe('no answer');
  });

  it('a mark is right, wrong, partly right (with its share) or no answer, in words a screen reader can say', () => {
    expect([markKind(1), markKind(0), markKind(0.5), markKind(null)]).toEqual(['right', 'wrong', 'partly', 'none']);
    expect(markLabel(1)).toBe('Right');
    expect(markLabel(0)).toBe('Wrong');
    expect(markLabel(1 / 3)).toBe('Partly right: 33%');
    expect(markLabel(null)).toBe('No answer');
  });

  it('counts runs in words', () => {
    expect(runsText(1)).toBe('1 run');
    expect(runsText(3)).toBe('3 runs');
  });

  it('says the true reason for each answer missing, once when all three share it (review M2)', () => {
    const cond = (answered: boolean, error: string | null) => ({ answered, score: null, error });
    const three = (error: string | null) => ({ full: cond(false, error), notebook: cond(false, error), none: cond(false, error) });
    expect(missingReasons(three('You skipped the questions.'), false, true)).toEqual(['No answer: you skipped the questions.']);
    expect(missingReasons(three('The run had been interrupted.'), false, true)).toEqual(['No answer: the run had been interrupted.']);
    expect(missingReasons(three(null), false, true)).toEqual(['No answer: the app was closed before it was asked.']);
    expect(missingReasons(three(null), true, true)).toEqual(['No answer yet: it is still being asked.']);
    expect(missingReasons({ full: cond(true, null), notebook: cond(false, 'Spending limit reached.'), none: cond(false, 'The model took too long to answer.') }, false, true))
      .toEqual(['No answer with only its notebook: spending limit reached.', 'No answer with nothing but its instructions: the model took too long to answer.']);
    expect(missingReasons({ full: cond(true, null), notebook: cond(true, null), none: cond(true, null) }, false, true)).toEqual([]);
  });

  it("names the first way by the run's rules: its recent turns from Task 4.6 on, everything it knew before (Ruling NG, R-OF8)", () => {
    const cond = (answered: boolean, error: string | null) => ({ answered, score: null, error });
    const firstMissing = { full: cond(false, 'Spending limit reached.'), notebook: cond(true, null), none: cond(true, null) };
    expect(missingReasons(firstMissing, false, true)).toEqual(['No answer with its recent turns: spending limit reached.']);
    expect(missingReasons(firstMissing, false, false)).toEqual(['No answer with everything it knew: spending limit reached.']);
  });

  it('removing a question keeps the others in order', () => {
    expect(questionsAfterRemove(['a', 'b', 'c'], 1)).toEqual(['a', 'c']);
    expect(questionsAfterRemove(['a'], 0)).toEqual([]);
  });
});
