import { useId } from 'react';
import type { GoalLife, GoalReport } from '../../../shared/report';
import { goalLifeLabel, goalMarkKind, goalMedianText, goalRateText, lastLifeNote, onlyLifeTickNote, untickedText } from '../goal';
import { goalCiText } from '../stats';
import { MarkGlyph } from './InterviewView';

/** A life's mark: a tick when it counted and reached the goal, a cross when it counted and didn't, a dash when it isn't counted. */
const kindOf = goalMarkKind;

/** One life's mark, drawn (no glyphs) and named for a screen reader: "Life 2: reached, 5 min in". */
export function GoalMark({ life, ended }: { life: GoalLife; ended: boolean }) {
  const kind = kindOf(life);
  return <span className={`mark mark--${kind}`} role="img" aria-label={goalLifeLabel(life, ended)}><MarkGlyph kind={kind} /></span>;
}

/**
 * The strip of lives (spec §16.1): one cell per life in order, its mark over its number, so a run of 48 lives reads at a
 * glance and wraps when it must. Each cell's name says it in words.
 */
export function GoalStrip({ lives, ended }: { lives: GoalLife[]; ended: boolean }) {
  return (
    <ol className="goal-strip" aria-label="Each life" data-testid="goal-strip">
      {lives.map((l) => (
        <li key={l.life} className={`goal-strip__life goal-strip__life--${kindOf(l)}`}>
          <GoalMark life={l} ended={ended} />
          <span className="goal-strip__n" aria-hidden="true">{l.life}</span>
        </li>
      ))}
    </ol>
  );
}

/**
 * The owner's word on one life of "Your own goal": "Reached" or "Not reached", neither chosen until the owner ticks one,
 * since a life not ticked yet is unknown, not missed (Ruling JX). Each choice is named with its life for a screen reader.
 */
export function GoalTick({ life, disabled, describedBy, onTick }: {
  life: GoalLife; disabled: boolean; describedBy?: string; onTick: (life: number, reached: boolean) => void;
}) {
  const name = useId();
  const choice = (reached: boolean, title: string) => (
    <label className="check goal-tick__choice">
      <input
        type="radio" name={name} checked={life.ticked === true && life.reached === reached} disabled={disabled} aria-describedby={describedBy}
        onChange={() => onTick(life.life, reached)}
      />
      <span><span className="check__title">{title}</span><span className="sr-only"> in Life {life.life}</span></span>
    </label>
  );
  return (
    <div className="goal-tick" role="radiogroup" aria-label={`Life ${life.life}`}>
      {choice(true, 'Reached')}
      {choice(false, 'Not reached')}
    </div>
  );
}

/**
 * The report's Goal section (spec §16.1): "Reached in X of Y lives (Z%)" as its figure, the goal in the words every agent
 * got, the median time to reach it, and the strip of lives. For "Your own goal", the owner ticks each life, reached or not,
 * under Lives when the run had resets, else here (`tick`); the lives not ticked yet are said, as they aren't counted (Ruling JX).
 */
export function GoalResult({ goal, ended, tick }: {
  goal: GoalReport; ended: boolean;
  /** The owner's tick of a run with one life (it has no Lives section); null otherwise. */
  tick: { busy: boolean; problem: string | null; onTick: (life: number, reached: boolean) => void } | null;
}) {
  const tickId = useId();
  const median = goalMedianText(goal);
  const only = goal.lives[0];
  const last = lastLifeNote(goal, ended);
  const waiting = ended ? untickedText(goal.unticked) : null;
  return (
    <div className="goal-result">
      <p className="goal-result__rate" data-testid="goal-rate">{goalRateText(goal, goal.auto, ended)}</p>
      {/* Line A2: how sure the rate is, from how many lives. */}
      {goalCiText(goal) && <p className="chart-note goal-result__note" data-testid="goal-ci">{goalCiText(goal)}</p>}
      <p className="chart-note goal-result__note">
        The goal: “{goal.text}”.{median && <> {median}</>}{' '}
        {goal.auto ? 'Each life is one try, checked by the app from what happened.' : `Each life is one try. You tick each life as reached or not${goal.lives.length > 1 ? ', under Lives below' : ''}; a life not ticked yet isn’t counted.`}
        {last && <> {last}</>}
      </p>
      {waiting && <p className="chart-note goal-result__note" data-testid="goal-unticked">{waiting}</p>}
      <GoalStrip lives={goal.lives} ended={ended} />
      {tick && only && (
        <div className="goal-result__tick">
          <GoalTick life={only} disabled={!ended || tick.busy} describedBy={tickId} onTick={tick.onTick} />
          <p className="help" id={tickId}>{onlyLifeTickNote(only, ended)}</p>
          {tick.problem && <p className="note note--error" role="alert">{tick.problem}</p>}
        </div>
      )}
    </div>
  );
}
