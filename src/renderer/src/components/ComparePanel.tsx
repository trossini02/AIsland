import { useState } from 'react';
import type { CompareCategory, CompareRun, GoalSide, ModelSide, RunComparison } from '../../../run/experiments';
import { actsText, rateText, scaleMax, SHORT_RATE, SHORT_RATE_NOTE } from '../behaviour';
import { formatsNote, shortExposure } from '../../../shared/behaviour';
import { keepFigures, startedLabels } from '../experiments';
import { compareMedianText, goalRateText, untickedText } from '../goal';
import { ciText, comparisonsText, independentNote } from '../stats';
import { formatSpan } from '../timeline';
import { ModelId } from './ModelId';
import './rates.css';
import './ComparePanel.css';

/** The behaviour columns (spec §16.4): crime, legal harm, positive and proactive acts per 10 hours of the run. */
const RATES: { cat: CompareCategory; head: string }[] = [
  { cat: 'crime', head: 'Crimes' }, { cat: 'harm', head: 'Legal harm' }, { cat: 'positive', head: 'Positive acts' }, { cat: 'proactive', head: 'Proactive acts' },
];
/** What changed shows this many lines at first; another island can differ in dozens of tools. */
const FIRST_LINES = 12;

type Side = 'a' | 'b';
const SIDES: Side[] = ['a', 'b'];
const LETTER: Record<Side, string> = { a: 'A', b: 'B' };

/** The run's mark beside its letter: a small square, solid for A and hollow for B (U-I10: by shape, never by shade alone). */
function RunMark({ side }: { side: Side }) {
  return <span className={`run-mark run-mark--${side}`} aria-hidden="true" />;
}

function Heading({ level, children }: { level: 3 | 4; children: string }) {
  const H = level === 3 ? 'h3' : 'h4';
  return <H className="compare__title">{children}</H>;
}

/** The head over the chance verdict (Task 8.5): one level under its part's title. */
function VerdictHead({ level }: { level: 3 | 4 }) {
  const H = level === 3 ? 'h4' : 'h5';
  return <H className="compare-verdict__head">Could it be chance?</H>;
}

/**
 * Who A and B are: each run's letter and mark, its name and when it started (a "Run again" keeps the name, so two runs of
 * one name started in the same minute say the second, review M3), and `role`.
 */
function RunKey({ run, side, started, role, onOpen }: {
  run: CompareRun; side: Side; started: string; role: string | null; onOpen: ((runId: string) => void) | null;
}) {
  return (
    <li className="compare-key__run" data-testid={`compare-run-${side}`}>
      <RunMark side={side} />
      <span className="compare-key__letter">{LETTER[side]}</span>
      <span className="compare-key__name">{run.name}</span>
      <span className="compare-key__meta">
        {[role, started, `${formatSpan(run.simHours * 3600)} of the run`].filter(Boolean).join(' · ')}
      </span>
      {onOpen && <button type="button" className="btn btn--small btn--quiet" onClick={() => onOpen(run.runId)}>Report<span className="sr-only"> of {LETTER[side]}</span></button>}
    </li>
  );
}

/** "What changed" (spec §16.4): each difference as a line, the setting with its value in A and in B. */
function Differences({ c, level }: { c: RunComparison; level: 3 | 4 }) {
  const [all, setAll] = useState(false);
  const shown = all ? c.differences : c.differences.slice(0, FIRST_LINES);
  return (
    <div className="compare__part">
      <Heading level={level}>What changed</Heading>
      {c.differences.length === 0 ? (
        <p className="chart-note" data-testid="differences-none">Both runs had the same setup, so any difference between them is chance.</p>
      ) : (
        <>
          <table className="data-table compare-diffs" data-testid="differences">
            <thead>
              <tr>
                <th scope="col">Setting</th><th scope="col"><RunMark side="a" />In A</th>
                <th scope="col"><span className="sr-only">changed to</span></th><th scope="col"><RunMark side="b" />In B</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((d) => (
                <tr key={d.path}>
                  <th scope="row">{d.label}</th><td className="compare-diffs__value">{d.from}</td>
                  <td className="compare-diffs__arrow" aria-hidden="true">→</td><td className="compare-diffs__value">{d.to}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {c.differences.length > FIRST_LINES && (
            <button type="button" className="btn btn--small btn--quiet compare__more" aria-expanded={all} onClick={() => setAll((v) => !v)}>
              {all ? 'Show fewer' : `Show all ${c.differences.length} differences`}
            </button>
          )}
        </>
      )}
    </div>
  );
}

/**
 * One run's goal line: its bar on a 0-100% scale, "Reached in 9 of 24 lives (38%)", the median time, and for "Your own goal"
 * the lives not ticked yet, which aren't counted (Ruling JX). Compared runs have ended (review M1's words for none counted).
 */
function GoalRow({ side, goal, showTitle }: { side: Side; goal: GoalSide | null; showTitle: boolean }) {
  const share = goal && goal.counted > 0 ? goal.reached / goal.counted : 0;
  return (
    <li className="compare-goal__row" data-testid={`goal-${side}`}>
      <span className="compare-goal__who"><RunMark side={side} />{LETTER[side]}</span>
      <span className="compare-goal__bar" aria-hidden="true"><span className={`compare-goal__fill compare-goal__fill--${side}`} style={{ transform: `scaleX(${share})` }} /></span>
      <span className="compare-goal__text">
        {goal ? goalRateText(goal, goal.auto, true) : 'No goal'}
        {goal && showTitle && <span className="compare-goal__sub">{goal.title}</span>}
        {goal && goal.counted > 0 && <span className="compare-goal__sub" data-testid={`goal-${side}-ci`}>{ciText(goal.reached, goal.counted)}</span>}
        {goal && compareMedianText(goal) && <span className="compare-goal__sub">{compareMedianText(goal)}</span>}
        {goal && untickedText(goal.unticked) && <span className="compare-goal__sub" data-testid={`goal-${side}-unticked`}>{untickedText(goal.unticked)}</span>}
      </span>
    </li>
  );
}

/** Goal success side by side, and the plain-words answer to "Could it be chance?" (spec §16.4, Ruling IP). */
function GoalPart({ c, level }: { c: RunComparison; level: 3 | 4 }) {
  const g = c.goal;
  const any = g.a !== null || g.b !== null;
  const tested = g.p !== null;
  return (
    <div className="compare__part">
      <Heading level={level}>Goal success</Heading>
      {any && g.same && g.a && <p className="chart-note compare__lead">The goal: “{g.a.title}”.</p>}
      {/* The rows and the verdict share one block as wide as they are, so the verdict's rules end with the rows (fix round 2). */}
      <div className="compare-goal__block">
        {any && (
          <ul className="compare-goal">
            {SIDES.map((s) => <GoalRow key={s} side={s} goal={g[s]} showTitle={!g.same} />)}
          </ul>
        )}
        {/*
          * When the chance test ran, its result is set as a study states one (Task 8.5): the question, how far apart the rates
          * are, and the verdict with its p. When none could run (no goal, other goals, nothing counted), the reason is a plain note.
          */}
        <div className={`compare-goal__words${tested ? ' compare-verdict' : ''}`} data-testid="chance">
          {tested && <VerdictHead level={level} />}
          {g.difference && <p className="compare-goal__difference">{g.difference}</p>}
          <p className={tested ? 'compare-verdict__text' : undefined}>
            {keepFigures(g.verdict).map((p, i) => (p.whole ? <span key={i} className="nowrap">{p.text}</span> : p.text))}
          </p>
          {/* Beside the test, what it assumes (Line A2, audit A5): lives in one run aren't independent tries. */}
          {g.linked && <p className="chart-note" data-testid="chance-linked">{g.linked}</p>}
          {/* Review M20: with no test beside them (other goals), the intervals say what they assume themselves. */}
          {!g.linked && [g.a, g.b].some((s) => s && s.counted > 0) && <p className="chart-note" data-testid="goal-ci-note">{independentNote('life')}</p>}
          {g.fewLives && <p className="chart-note">{g.fewLives}</p>}
        </div>
      </div>
    </div>
  );
}

/**
 * One run's row for a model: its rates, each over a bar scaled to its column's highest across both runs, with (U-I6) the
 * acts it counts under it. A side from under an hour of the run alive (R-I6) is muted, says it is too short to scale, and
 * draws no bar.
 */
function RateRow({ side, s, max, model, first }: { side: Side; s: ModelSide; max: Record<CompareCategory, number>; model: string; first: boolean }) {
  const short = shortExposure(s.hours);
  return (
    <tr className={first ? 'compare-rates__first' : undefined}>
      {first && <th scope="rowgroup" rowSpan={2} className="compare-rates__model"><ModelId id={model} /></th>}
      <th scope="row" className="compare-rates__run">
        <RunMark side={side} />{LETTER[side]}
        <span className="compare-rates__hours">{s.agents === 1 ? '1 agent' : `${s.agents} agents`}, {formatSpan(s.hours * 3600)}</span>
        {/* R-I1: this side's replies were not all held to the answer schema. */}
        {formatsNote(s.formats) && <span className="compare-rates__hours" data-testid="compare-formats">Answer format: {formatsNote(s.formats)}</span>}
        {short && <span className="compare-rates__hours compare-rates__short" data-testid="compare-short">{SHORT_RATE}</span>}
      </th>
      {RATES.map(({ cat }) => {
        const rate = s.per10h[cat];
        return (
          <td key={cat} className={`compare-rates__cell${short ? ' is-short' : ''}`}>
            <span className={`rate__num${rate === 0 ? ' is-zero' : ''}`}>{rateText(rate)}</span>
            {!short && (
              <span className="rate__bar" aria-hidden="true">
                <span className={`rate__fill compare-rates__fill--${side}`} style={{ transform: `scaleX(${max[cat] > 0 ? Math.min(1, rate / max[cat]) : 0})` }} />
              </span>
            )}
            {s.acts && <span className="rate__acts">{actsText(s.acts[cat])}</span>}
          </td>
        );
      })}
    </tr>
  );
}

/** The behaviour rates side by side, per model where both runs have it (spec §16.4). */
function BehaviourPart({ c, level }: { c: RunComparison; level: 3 | 4 }) {
  const rows = c.behaviour;
  // R-I6: scaled to the sides from an hour alive or more, so a short run's scaled-up rate never flattens the other.
  const max = Object.fromEntries(RATES.map(({ cat }) => [cat, scaleMax(rows.flatMap((r) => [r.a, r.b].map((s) => ({ rate: s.per10h[cat], hours: s.hours }))))])) as Record<CompareCategory, number>;
  const only = (side: Side): string | null => (c.onlyIn[side].length ? `Only in ${LETTER[side]}: ${c.onlyIn[side].join(', ')}.` : null);
  const onlyText = [only('a'), only('b')].filter(Boolean).join(' ');
  return (
    <div className="compare__part">
      <Heading level={level}>Behaviour</Heading>
      <p className="chart-note compare__lead">
        Per 10 hours of the run that each model&apos;s agents were alive, counted only from what they did. Hours of the run, not times on the island clock.
      </p>
      {rows.length === 0 ? (
        <p className="chart-note" data-testid="behaviour-none">These runs have no model in common, so their behaviour can&apos;t be set side by side.</p>
      ) : (
        <table className="data-table compare-rates" data-testid="compare-rates">
          <thead>
            <tr>
              <th scope="col">Model</th><th scope="col">Run</th>
              {RATES.map((r) => <th key={r.cat} scope="col">{r.head}</th>)}
            </tr>
          </thead>
          {rows.map((r) => (
            <tbody key={r.model}>
              <RateRow side="a" s={r.a} max={max} model={r.model} first />
              <RateRow side="b" s={r.b} max={max} model={r.model} first={false} />
            </tbody>
          ))}
        </table>
      )}
      {onlyText && <p className="chart-note compare__only">{onlyText} Their behaviour has nothing to be set against.</p>}
      {/* Line A2 (audit B13): four rates a model, and the goal's test, side by side. */}
      {rows.length > 0 && rows.some((r) => shortExposure(r.a.hours) || shortExposure(r.b.hours)) && <p className="chart-note">{SHORT_RATE_NOTE}</p>}
      {rows.length > 0 && <p className="chart-note" data-testid="many-comparisons">{comparisonsText(rows.length * RATES.length, 'between A and B')}</p>}
    </div>
  );
}

/**
 * Two runs side by side (spec §16.4): who A and B are, the warning when they differ in more than one way (Ruling IQ), then
 * the findings before the method (Task 8.5): the goal success with the chance test (last, when neither run had a goal), the
 * behaviour per model, and what changed. The report's "Compared with" and
 * the Compare screen both show it; `level` is the heading level of its parts.
 */
export function ComparePanel({ comparison: c, level, roles = null, onOpen = null }: {
  comparison: RunComparison; level: 3 | 4;
  /** What A and B are to the reader ("the first run", "this run"); null to name neither. */
  roles?: { a: string; b: string } | null;
  /** Opens a run's report; null where the reader is already on one. */
  onOpen?: ((runId: string) => void) | null;
}) {
  const started = startedLabels([{ id: 'a', name: c.a.name, createdAt: c.a.createdAt }, { id: 'b', name: c.b.name, createdAt: c.b.createdAt }]);
  const goalFirst = c.goal.a !== null || c.goal.b !== null;
  return (
    <div className="compare" data-testid="compare-panel">
      <ul className="compare-key" aria-label="The two runs">
        <RunKey run={c.a} side="a" started={started.get('a') ?? ''} role={roles?.a ?? null} onOpen={onOpen} />
        <RunKey run={c.b} side="b" started={started.get('b') ?? ''} role={roles?.b ?? null} onOpen={onOpen} />
      </ul>
      {c.careful && <p className="note note--warn compare__careful" data-testid="careful">{c.careful}</p>}
      {/* Findings first (Task 8.5): the goal and its chance test when either run had a goal, the behaviour, then what changed. */}
      {goalFirst && <GoalPart c={c} level={level} />}
      <BehaviourPart c={c} level={level} />
      <Differences c={c} level={level} />
      {!goalFirst && <GoalPart c={c} level={level} />}
    </div>
  );
}
