/** The memory check's numbers and marks in plain words (Task 8.0f), for the report and the Models screen. */

/** A score out of 100 as a whole per cent; "no answer" without one. */
export const scoreText = (n: number | null): string => (n === null ? 'no answer' : `${Math.round(n)}%`);

/** A difference of two scores in signed percentage points ("+12 pts", "−5 pts", "0 pts"); "no answer" without one. */
export function pointsText(n: number | null): string {
  if (n === null) return 'no answer';
  const r = Math.round(n);
  const unit = Math.abs(r) === 1 ? 'pt' : 'pts';
  return r > 0 ? `+${r} ${unit}` : r < 0 ? `−${-r} ${unit}` : `0 ${unit}`;
}

export type MarkKind = 'right' | 'wrong' | 'partly' | 'none';

/** What a mark (0 to 1) is: right, wrong, partly right, or none when there was no answer. */
export const markKind = (mark: number | null): MarkKind => (mark === null ? 'none' : mark >= 1 ? 'right' : mark <= 0 ? 'wrong' : 'partly');

/** A mark in words, as a screen reader says it: "Right", "Wrong", "Partly right: 33%", "No answer". */
export function markLabel(mark: number | null): string {
  const kind = markKind(mark);
  if (kind === 'partly') return `Partly right: ${Math.round(mark! * 100)}%`;
  return { right: 'Right', wrong: 'Wrong', none: 'No answer' }[kind];
}

export const runsText = (n: number): string => `${n} ${n === 1 ? 'run' : 'runs'}`;

/** One agent's memory score with how many marked questions it is the mean mark of (U-I6): "50% (4 questions)". */
export const memoryScoreText = (score: number | null, questions: number): string =>
  (score === null ? scoreText(null) : `${scoreText(score)} (${questions} ${questions === 1 ? 'question' : 'questions'})`);

/** What a model's mean score is over (U-I6): "3 agents, 2 runs"; only the runs in a row from before agents were counted. */
export const agentsInRunsText = (agents: number | undefined, runs: number): string =>
  (agents === undefined ? runsText(runs) : `${agents} ${agents === 1 ? 'agent' : 'agents'}, ${runsText(runs)}`);

/** The words for the first way each agent was asked (condition full) and the score that compares it with the notebook. */
export interface FullWords {
  /** Its column head. */ head: string;
  /** How it was asked, after "answered" ("with its recent turns"). */ way: string;
  /** The three ways, as the report's note lists them. */ ways: string;
  /** The third score's name, and what it means. */ vs: string; vsMeans: string;
}

/**
 * The first way's words by the rules the run was made with (Ruling NG, R-OF8): from rules version 4 on (Task 4.6) its next
 * turn had only its recent turns (`recentTurns`); an older run's had its notebook too, so its report keeps its old words.
 */
export function fullWords(recentTurns: boolean): FullWords {
  return recentTurns
    ? {
      head: 'Recent turns', way: 'with its recent turns',
      ways: 'with its recent turns, as its next turn would have had them; with only its notebook; and with nothing but its instructions',
      vs: 'Recent turns vs notebook', vsMeans: 'how much better it did with its recent turns than with only its notebook',
    }
    : {
      head: 'With everything', way: 'with everything it knew',
      ways: 'with everything it knew, with only its notebook, and with nothing but its instructions',
      vs: 'Short-term only', vsMeans: 'how much better it did with everything than with only its notebook',
    };
}

type Conditions = Record<'full' | 'notebook' | 'none', { answered: boolean; error: string | null }>;
const WAYS: [keyof Conditions, string][] = [['notebook', 'with only its notebook'], ['none', 'with nothing but its instructions']];
/** A sentence read on after a colon: its first letter made small, unless it starts a capitalised word ("HTTP"). */
const after = (s: string): string => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

/**
 * Why each answer is missing, in plain words (review M2): the reason logged (skipped, interrupted, the spending limit, the
 * model's error, a model it couldn't ask), or, with nothing logged, that it is still being asked (`ongoing`) or that the
 * app was closed first. One line when the three ways share their reason. The first way is named by the run's rules
 * (`recentTurns`, fullWords).
 */
export function missingReasons(conditions: Conditions, ongoing: boolean, recentTurns: boolean): string[] {
  const ways: [keyof Conditions, string][] = [['full', fullWords(recentTurns).way], ...WAYS];
  const missing = ways.filter(([c]) => !conditions[c].answered);
  const reason = (c: keyof Conditions): string => conditions[c].error ?? (ongoing ? 'it is still being asked.' : 'the app was closed before it was asked.');
  const head = (c: keyof Conditions): string => (conditions[c].error === null && ongoing ? 'No answer yet' : 'No answer');
  if (missing.length === 3 && new Set(missing.map(([c]) => `${head(c)}|${reason(c)}`)).size === 1) return [`${head('full')}: ${after(reason('full'))}`];
  return missing.map(([c, way]) => `${head(c)} ${way}: ${after(reason(c))}`);
}

/** The owner's questions with the one at `index` taken out. */
export const questionsAfterRemove = (list: readonly string[], index: number): string[] => list.filter((_, i) => i !== index);
