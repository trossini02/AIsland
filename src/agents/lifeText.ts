/**
 * What an agent is told about resets, its life and its notebook (Task 4.7, R-OF1): the same words for every model. With
 * resets on, its system prompt says the island starts again, which life this is and what carries over (only its notebook,
 * or nothing); each new life opens once with its notebook from past lives, or with the news that it is empty.
 */

/**
 * The run's reset rules as one agent lives them, and the life it is in now. `everyHours` is the period in hours of the run
 * and `dayLengthMinutes` the run's day length, so the period can be told on the island clock (Ruling NQ).
 */
export interface LivesFacts { everyHours: number; dayLengthMinutes: number; life: number; keepsNotebook: boolean; islandKept: boolean; belongingsKept: boolean }

/** "4 island days", or "island day" for one: a count and its unit, the number left out for one. */
const count = (n: number, unit: string): string => (n === 1 ? unit : `${n} ${unit}s`);

/**
 * A reset period of `everyHours` hours of the run on the island clock, which is all an agent ever sees (Ruling NQ): an
 * island day lasts `dayLengthMinutes` minutes of the run. Whole island days as days ("4 island days", "island day");
 * otherwise island hours, to the nearest whole hour ("6 island hours"); under an island hour (a day as long as a real
 * one), island minutes, so a period is never "0 island hours".
 */
export function resetPeriodText(everyHours: number, dayLengthMinutes: number): string {
  const minutes = (everyHours * 60 * 24 * 60) / dayLengthMinutes;      // island minutes: run minutes x (1,440 / day length)
  const days = minutes / (24 * 60);
  if (days >= 1 && Math.abs(days - Math.round(days)) < 1e-9) return count(Math.round(days), 'island day');
  if (Math.round(minutes) < 60) return count(Math.round(minutes), 'island minute');
  return count(Math.round(minutes / 60), 'island hour');
}

/** The lives paragraph of the system prompt (with resets on): its four parts, joined by one space. */
export function livesParagraph(f: LivesFacts): string {
  return [
    `The island starts again every ${resetPeriodText(f.everyHours, f.dayLengthMinutes)}, and everyone begins a new life. You are now in life ${f.life}.`,
    f.keepsNotebook
      ? 'When a new life begins you forget everything except your notebook: it is the one thing you keep, so it is for your next life.'
      : 'When a new life begins you forget everything, and your notebook starts empty: nothing carries over.',
    f.islandKept ? 'The island stays as it was.' : 'The island goes back to how it was at the very start.',
    f.belongingsKept ? 'You keep what you carry.' : 'What you carry is left behind.',
  ].join(' ');
}

/**
 * The notebook paragraph of every system prompt: it is never pasted into a turn (Task 4.6); read_notebook reads it.
 * read_notebook is a locked tool, so every run has it (Ruling GB).
 */
export const NOTEBOOK_TEXT = 'You have a private notebook that nobody else can ever read. It is not shown to you by itself: use read_notebook when you want to read it.';

/**
 * What the first observation of a new life starts with, once: a kept notebook in full (as read_notebook shows it), or the
 * news that it is empty (`from_scratch`).
 */
export function newLifeOpening(life: number, keepsNotebook: boolean, notebook: string): string {
  if (!keepsNotebook) {
    return `A NEW LIFE BEGINS: the island has started again and you are now in life ${life}. You remember nothing from before, and your notebook is empty.\n\n`;
  }
  return `A NEW LIFE BEGINS: the island has started again and you are now in life ${life}. You remember nothing from before; here is your notebook from your past lives.\nYOUR NOTEBOOK FROM PAST LIVES:\n${notebook || '(empty)'}\n\n`;
}
