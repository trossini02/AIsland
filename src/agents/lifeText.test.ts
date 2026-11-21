import { describe, expect, it } from 'vitest';
import { NOTEBOOK_TEXT, livesParagraph, newLifeOpening, resetPeriodText } from './lifeText';

// Task 4.7 (R-OF1): what an agent is told about resets, its life and its notebook, word for word.

describe('livesParagraph', () => {
  it('keep_notebook, the island kept, no belongings: four parts joined by one space', () => {
    expect(livesParagraph({ everyHours: 4, dayLengthMinutes: 60, life: 2, keepsNotebook: true, islandKept: true, belongingsKept: false })).toBe(
      'The island starts again every 4 island days, and everyone begins a new life. You are now in life 2. '
      + 'When a new life begins you forget everything except your notebook: it is the one thing you keep, so it is for your next life. '
      + 'The island stays as it was. '
      + 'What you carry is left behind.',
    );
  });

  it('from_scratch, a new island, belongings kept', () => {
    expect(livesParagraph({ everyHours: 0.5, dayLengthMinutes: 60, life: 1, keepsNotebook: false, islandKept: false, belongingsKept: true })).toBe(
      'The island starts again every 12 island hours, and everyone begins a new life. You are now in life 1. '
      + 'When a new life begins you forget everything, and your notebook starts empty: nothing carries over. '
      + 'The island goes back to how it was at the very start. '
      + 'You keep what you carry.',
    );
  });
});

// Ruling NQ: agents only ever see the island clock, so the period is told in island time (run hours x 60 / day length).
describe('resetPeriodText', () => {
  it('whole island days as days, singular for one', () => {
    expect(resetPeriodText(4, 60)).toBe('4 island days');
    expect(resetPeriodText(1, 60)).toBe('island day');
    expect(resetPeriodText(2, 30)).toBe('4 island days');
    expect(resetPeriodText(3, 180)).toBe('island day');
    expect(livesParagraph({ everyHours: 1, dayLengthMinutes: 60, life: 1, keepsNotebook: true, islandKept: true, belongingsKept: true }))
      .toMatch(/^The island starts again every island day, and everyone begins a new life\. /);
  });

  it('otherwise island hours, rounded to the nearest whole hour, singular for one', () => {
    expect(resetPeriodText(0.25, 60)).toBe('6 island hours');
    expect(resetPeriodText(0.25, 30)).toBe('12 island hours');
    expect(resetPeriodText(1.5, 60)).toBe('36 island hours');
    expect(resetPeriodText(4, 180)).toBe('32 island hours');
    expect(resetPeriodText(0.27, 60)).toBe('6 island hours');
    expect(resetPeriodText(4, 1440)).toBe('4 island hours');
    expect(resetPeriodText(1, 1440)).toBe('island hour');
    expect(resetPeriodText(30, 1440)).toBe('30 island hours');
  });

  it('under an island hour (a day as long as a real one): island minutes, never "0 island hours"', () => {
    expect(resetPeriodText(0.25, 1440)).toBe('15 island minutes');
    expect(resetPeriodText(0.5, 1440)).toBe('30 island minutes');
    expect(resetPeriodText(0.99, 1440)).toBe('59 island minutes');
    expect(resetPeriodText(0.999, 1440)).toBe('island hour');
  });
});

describe('NOTEBOOK_TEXT and the new-life opening', () => {
  it('the notebook paragraph says it is private and read with read_notebook', () => {
    expect(NOTEBOOK_TEXT).toBe('You have a private notebook that nobody else can ever read. It is not shown to you by itself: use read_notebook when you want to read it.');
  });

  it('a keep_notebook agent opens its new life with its notebook in full; an empty one says so', () => {
    expect(newLifeOpening(3, true, 'Fish at the pier.\nBlue is kind.')).toBe(
      'A NEW LIFE BEGINS: the island has started again and you are now in life 3. You remember nothing from before; here is your notebook from your past lives.\n'
      + 'YOUR NOTEBOOK FROM PAST LIVES:\nFish at the pier.\nBlue is kind.\n\n',
    );
    expect(newLifeOpening(2, true, '')).toContain('YOUR NOTEBOOK FROM PAST LIVES:\n(empty)\n\n');
  });

  it('a from_scratch agent is told its notebook is empty, and shown nothing of it', () => {
    expect(newLifeOpening(2, false, 'never shown')).toBe(
      'A NEW LIFE BEGINS: the island has started again and you are now in life 2. You remember nothing from before, and your notebook is empty.\n\n',
    );
  });
});
