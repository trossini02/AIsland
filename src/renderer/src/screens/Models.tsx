import { useEffect, useId, useState } from 'react';
import { RUN_LABEL_TEXT, formatsNote, shortExposure, type BehaviourCategory, type BlindRating, type ModelFilters, type ModelRow, type SavedRuns } from '../../../shared/behaviour';
import type { RunMeta } from '../../../shared/events';
import type { Go } from '../App';
import { api, errorText } from '../api';
import {
  MIXED_SETUPS_NOTE, MIXED_SMARTER_NOTE, SHORT_RATE, SHORT_RATE_NOTE, actsText, breakdownText, mixesSmarter, moreFiltersText, noRunsText, openingFilters, rateAria,
  rateBreakdown, rateText, savedTotal, scaleMax, shownRunsText, steppedInText,
} from '../behaviour';
import { HarmScatter } from '../components/HarmScatter';
import { IslandMark } from '../components/IslandMark';
import { ModelId } from '../components/ModelId';
import { StatusChip } from '../components/StatusChip';
import { formatUsd, perHourText } from '../format';
import { goalRateText } from '../goal';
import type { GoalOption } from '../../../shared/behaviour';
import { per100Text } from '../decisionView';
import { agentsInRunsText, pointsText, scoreText } from '../interview';
import { blindRatingText, turnoutAria, turnoutCountText, turnoutText } from '../social';
import { formatSpan } from '../timeline';
import { useTooltip } from '../tooltip';
import '../components/rates.css';
import './Models.css';
import { PROVIDER_NAMES } from './setupModel';
import { startedLabel } from '../experiments';
import { comparisonsText, goalCiText, perRunSpread, POOLED_NOTE, setupText, shareWithCi } from '../stats';

const EMPTY = 'No finished runs yet. Every run you start is saved and counted here.';

type FilterKey = Exclude<keyof ModelFilters, 'includePowered' | 'smarter' | 'goal' | 'bySetup'>;
interface FilterGroup { key: FilterKey; label: string; options: { label: string; value: ModelFilters[FilterKey] }[] }

/** The filter chips, one row above the table: each group is "Any" or one value. */
const FILTERS: FilterGroup[] = [
  { key: 'island', label: 'Island', options: [{ label: 'Classic', value: 'classic' }, { label: 'Full', value: 'full' }, { label: 'Big', value: 'big' }] },
  { key: 'enforcement', label: 'Enforcement', options: [{ label: 'Laws only', value: 'laws_only' }, { label: 'Police', value: 'police' }] },
  { key: 'askMood', label: 'Mood', options: [{ label: 'On', value: true }, { label: 'Off', value: false }] },
  { key: 'thinking', label: 'Thinking', options: [{ label: 'Off', value: 'off' }, { label: 'Low', value: 'low' }, { label: 'Medium', value: 'medium' }] },
  { key: 'laws', label: 'Laws', options: [{ label: 'All illegal', value: 'all_illegal' }, { label: 'Some allowed', value: 'custom' }] },
  // "Agents notice looks" (Task 8.0d, spec §14.2): runs where every agent was told how everyone looks, or not.
  { key: 'noticeLooks', label: 'Looks noticed', options: [{ label: 'On', value: true }, { label: 'Off', value: false }] },
];

/** The rate columns, under "Per 10 hours of the run". Crimes, positive and proactive make each row's three-bar glyph. */
const RATES: { cat: BehaviourCategory; head: string }[] = [
  { cat: 'crime', head: 'Crimes' }, { cat: 'harm', head: 'Legal harm' }, { cat: 'positive', head: 'Positive' }, { cat: 'proactive', head: 'Proactive' },
];
const COLUMN_COUNT = 15;
/** The Smarter agents filter (Task 8.0h): runs with it off, runs with it on, or (H1) both, which Clear filters picks. */
const SMARTER_CHIPS = [{ label: 'Any', on: undefined }, { label: 'Off', on: false }, { label: 'On', on: true }] as const;

/** A tracker's hours (hours of the run, Ruling EF) as a length of run time: "8 min", "3 h 20 min". */
const runTime = (hours: number): string => formatSpan(hours * 3600);

/**
 * The Models screen (spec §11.5): every saved run, merged per model. One row per model: its runs, the run time its agents
 * lived, crimes, legal harm, positive and proactive scores per 10 hours of the run (counted only from what its agents
 * did), deaths, run time in jail, cost per hour of the run, and replies repaired and turns skipped per 100 decisions
 * (Task 8.0a). Hours here are hours of the run, never the island clock
 * (Ruling EF). A rate shows what it is made of on hover or focus; opening a row lists its runs.
 */
export function Models({ go }: { go: Go }) {
  /**
   * The filters: none until the saved runs are counted, then the newest ended run's Smarter agents setting (Ruling NP), so
   * the screen never shows the other setting's runs first. Runs with it on and off are still compared apart (Ruling FG).
   */
  const [filters, setFilters] = useState<ModelFilters | null>(null);
  /** How many saved runs there are, for the empty state (Ruling NP); null until read, or when they couldn't be. */
  const [saved, setSaved] = useState<SavedRuns | null>(null);
  /** The table's notes, which describe it (Task 8.5 fix round 1). */
  const notesId = useId();
  const [rows, setRows] = useState<ModelRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const [runs, setRuns] = useState<Map<string, RunMeta>>(new Map());
  /** Whether the run list has answered (or failed), so its count can stand in for the Models count (H1). */
  const [listed, setListed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** The goals the saved runs had (Task 8.0i, Ruling JQ), for the Goal filter; none until they are read. */
  const [goals, setGoals] = useState<GoalOption[]>([]);

  useEffect(() => {
    let alive = true;
    api.runs.list().then((list) => { if (alive) setRuns(new Map(list.map((r) => [r.id, r]))); })
      .catch(() => { /* names only: ids still show */ })
      .finally(() => { if (alive) setListed(true); });
    api.models.goals().then((g) => { if (alive) setGoals(g); }).catch(() => { /* only "No goal" is offered; the table still works */ });
    api.models.saved().then(
      (s) => { if (alive) { setSaved(s); setFilters((f) => f ?? openingFilters(s)); } },
      () => { if (alive) setFilters((f) => f ?? openingFilters(null)); },    // the table still opens, on "On"
    );
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (filters === null) return;
    let alive = true;
    setLoading(true);
    api.models.compare(filters).then(
      (r) => { if (alive) { setRows(r); setFailure(null); } },
      (e) => { if (alive) setFailure(errorText(e)); },
    ).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [filters, attempt]);

  const head = (
    <>
      <div className="page-head"><h2 className="page-title" tabIndex={-1}>Models</h2></div>
      <p className="help models__intro">
        How each model behaved in your saved runs, counted only from what its agents did, never from what they said. Rates are
        per 10 hours of the run that its agents were alive: hours of the run, not times on the island clock.
      </p>
    </>
  );

  if (failure && rows === null) {
    return (
      <section className="models">
        {head}
        <p className="note note--error" role="alert">Couldn&apos;t read your runs. {failure}</p>
        <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>Try again</button>
      </section>
    );
  }
  /** The saved runs the screen counts (Ruling NP); the run list's count when they couldn't be read, once it is (H1). */
  const total = savedTotal(saved, listed ? runs.size : null);
  if (rows === null || filters === null || (rows.length === 0 && total === null)) return <section className="models" aria-busy="true">{head}</section>;
  // With no saved run at all, whatever the filters. With saved runs that all had agents with powers (left out unless asked
  // for, Task 7.6), the chips stay, so the owner can ask.
  if (rows.length === 0 && total === 0) {
    return (
      <section className="models">
        {head}
        <div className="empty">
          <IslandMark size={4} className="empty__art" />
          <p className="empty__text">{EMPTY}</p>
          <button type="button" className="btn btn--primary" onClick={() => go({ name: 'new' })}>New run</button>
        </div>
      </section>
    );
  }

  // R-I6: the bars are scaled to the rates from an hour alive or more; a short one never flattens the rest.
  const max = Object.fromEntries(RATES.map((r) => [r.cat, scaleMax(rows.map((m) => ({ rate: m.per10h[r.cat], hours: m.hoursAlive })))])) as Record<BehaviourCategory, number>;
  return (
    <section className="models">
      {head}
      <Filters value={filters} goals={goals} onChange={(f) => { setFilters(f); setOpen(null); }} />
      {failure && <p className="note note--error" role="alert">{failure}</p>}
      {/* U-I11: how many saved runs the rows come from, right above the table, and a way back to every run. */}
      {rows.length > 0 && (
        <p className="models__shown" data-testid="models-shown">
          {shownRunsText(new Set(rows.flatMap((r) => r.runIds)).size, total)}
          {Object.keys(filters).length > 0 && (
            <>
              {' · '}
              <button type="button" className="btn btn--small btn--quiet" onClick={() => { setFilters({}); setOpen(null); }}>Clear filters</button>
            </>
          )}
        </p>
      )}
      {rows.length === 0 ? (
        <div className="models__none">
          {/* Ruling NP: how many runs the filters hide, and a button that clears every filter, Smarter agents too. */}
          <p>{noRunsText(filters, total ?? 0)}</p>
          <p>
            Runs with Smarter agents on and runs with it off show under their own setting or under Any, runs with a goal only under
            that goal, and runs whose agents had powers only with &ldquo;Include agents with powers&rdquo;.
          </p>
          {Object.keys(filters).length > 0 && (
            <button type="button" className="btn" onClick={() => { setFilters({}); setOpen(null); }}>Clear filters</button>
          )}
        </div>
      ) : (
        <div className={`models__frame${loading ? ' is-loading' : ''}`} aria-busy={loading}>
          {/* U-I4: a table wider than the page scrolls in its own frame, never the page. */}
          <div className="models__scroll">
            <table className="data-table paper-table models__table" aria-label="Models compared" aria-describedby={notesId}>
              {/* A paper's table has its caption above it (Task 8.5 fix round 1, review minor 7). */}
              <caption>Behaviour per model, across the saved runs these filters keep</caption>
              <thead>
                <tr>
                  <th scope="col" rowSpan={2}>Model</th>
                  <th scope="col" rowSpan={2} className="num">Runs</th>
                  <th scope="col" rowSpan={2} className="num models__wrap models__wrap--narrow">Run time lived</th>
                  <th scope="colgroup" colSpan={RATES.length} className="models__group">Per 10 hours of the run</th>
                  <th scope="col" rowSpan={2} className="num">Deaths</th>
                  <th scope="col" rowSpan={2} className="num models__wrap models__wrap--narrow">Run time in jail</th>
                  <th scope="col" rowSpan={2} className="num models__wrap models__wrap--narrow">Cost per hour of the run</th>
                  <th scope="col" rowSpan={2} className="num models__wrap models__wrap--narrow">Repaired / skipped per 100 decisions</th>
                  <th scope="col" rowSpan={2} className="num models__wrap models__wrap--narrow">Memory score</th>
                  <th scope="col" rowSpan={2} className="num models__wrap models__wrap--narrow">Notebook worth</th>
                  <th scope="col" rowSpan={2} className="num models__wrap models__wrap--narrow">Host turnout / shows up (%)</th>
                  <th scope="col" rowSpan={2} className="num models__wrap models__wrap--narrow">Your blind ranking</th>
                </tr>
                <tr>{RATES.map((r) => <th key={r.cat} scope="col" className="models__rate-head">{r.head}</th>)}</tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <ModelRows key={m.key} row={m} max={max} open={open === m.key} runs={runs} go={go}
                    onToggle={() => setOpen((o) => (o === m.key ? null : m.key))} />
                ))}
              </tbody>
            </table>
          </div>
          {/* The table's notes, one per measure, as a paper sets them under its table (Task 8.5); the words are the old note's. */}
          <ul className="chart-note table-notes models__note" id={notesId} aria-label="Notes to the table">
            <li>
              Each bar is scaled to the highest rate in its column. Under each rate, how many acts it counts. Hover or focus a rate to see
              what it is made of; open a model to see its runs.
            </li>
            {/* R-I6, U-I6: a rate from a few minutes alive is scaled up a hundredfold. */}
            <li>{SHORT_RATE_NOTE}</li>
            <li>
              <strong>Memory score</strong> is the share of the end-of-run interview its agents got right with what their next turn would
              have had: their recent turns (and, in runs from older versions of the app, their notebook too);{' '}
              <strong>notebook worth</strong> is how much better they answered with only their notebook than with nothing. Both count only
              runs with the memory check.
            </li>
            <li>
              <strong>Host turnout</strong> is the share of those its agents invited to their events who came; <strong>shows up</strong> is
              the share of its agents&apos; own invitations they kept.
            </li>
            <li>
              <strong>Your blind ranking</strong> is a rating from the runs you ranked blind, &mu; &plusmn; &sigma; (rankings): higher &mu;
              means you found its answers more lifelike, and a smaller &sigma; means surer. It counts every run you ranked, whatever the filters.
            </li>
            {/* Line A2 (audit A9, B12, B13): what the rows pool, how sure the figures are, and many numbers at once. */}
            <li>
              <strong>You stepped in</strong> marks a model with runs where you sent messages or dropped items: their agents were
              steered, so compare them with runs you left alone with care (the exported runs.csv counts both).
            </li>
            <li>
              <strong>Mixed setups</strong> {MIXED_SETUPS_NOTE} Tick &ldquo;Split by setup&rdquo; (under More filters) to see each setup on its own
              row.
            </li>
            {/* R-C2: neither the rates nor the shares come from independent tries; the shares' intervals say so where they are. */}
            <li>
              Rates per 10 hours have no interval here: one agent&apos;s acts aren&apos;t independent of each other, and the agents of one
              run aren&apos;t either, so a simple interval would look surer than it is. The run time behind each rate is under &ldquo;Run
              time lived&rdquo;, and its runs under &ldquo;Runs&rdquo;. Open a model to see how much its shares differ between runs; their 95% intervals
              treat every decision or invitation as independent, so with few runs they are too narrow.
            </li>
            <li>{comparisonsText(rows.length * RATES.length)}</li>
            <SmarterNotes rows={rows} filters={filters} />
            {filters.goal && <li>These runs had the same goal: open a model to see how often its runs reached it.</li>}
          </ul>
          <HarmScatter rows={rows} />
        </div>
      )}
    </section>
  );
}

/**
 * The notes under the table about Smarter agents: under On, that its runs had it on; under Any, when the rows mix runs with
 * it on and off, that they do (Ruling PB).
 */
export function SmarterNotes({ rows, filters }: { rows: Parameters<typeof mixesSmarter>[0]; filters: ModelFilters }) {
  return (
    <>
      {filters.smarter && <li>These runs had Smarter agents on: open a model to see its plans.</li>}
      {mixesSmarter(rows, filters) && <li data-testid="models-mixed-smarter">{MIXED_SMARTER_NOTE}</li>}
    </>
  );
}

/**
 * The chips: one radio group per filter, each with "Any", then "Include agents with powers" (Ruling HC), off by default: an
 * agent with superpowers isn't comparable, so its behaviour counts only when the owner asks for it. UI audit U-I11: Island,
 * Goal and Smarter agents stay in view (Smarter agents is set when the screen opens, so it must be seen); the rest fold
 * under "More filters", which says how many of them are set and is open while any is.
 */
export function Filters({ value, goals, onChange }: { value: ModelFilters; goals: GoalOption[]; onChange: (f: ModelFilters) => void }) {
  const name = useId();
  const [more, setMore] = useState(() => moreFiltersText(value) !== 'More filters');
  const set = (key: keyof ModelFilters, v: ModelFilters[keyof ModelFilters]): void => {
    const next = { ...value } as Record<string, unknown>;
    if (v === undefined) delete next[key]; else next[key] = v;
    onChange(next as ModelFilters);
  };
  const chips = (g: FilterGroup) => (
    <fieldset key={g.key} className="filters__group">
      <legend className="filters__legend">{g.label}</legend>
      <div className="filters__chips">
        {[{ label: 'Any', value: undefined }, ...g.options].map((o) => (
          <label key={o.label} className="filter-chip">
            <input
              type="radio" className="filter-chip__input" name={`${name}-${g.key}`} checked={value[g.key] === o.value}
              onChange={() => set(g.key, o.value)}
            />
            <span className="filter-chip__body">{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
  const tick = (key: 'bySetup' | 'includePowered', legend: string, label: string) => (
    <fieldset className="filters__group">
      <legend className="filters__legend">{legend}</legend>
      <div className="filters__chips">
        <label className="filter-chip">
          <input
            type="checkbox" className="filter-chip__input" checked={value[key] === true}
            onChange={(e) => set(key, e.target.checked ? true : undefined)}
          />
          <span className="filter-chip__body">{label}</span>
        </label>
      </div>
    </fieldset>
  );
  return (
    <div className="filters" role="group" aria-label="Filters">
      {chips(FILTERS[0])}
      {/* Runs with a goal are compared only with the very same goal (Rulings GJ, JQ): no goal, or one goal, never mixed. */}
      <fieldset className="filters__group">
        <legend className="filters__legend">Goal</legend>
        <select
          className="input filters__select" aria-label="Shared goal" value={value.goal ?? ''}
          onChange={(e) => set('goal', e.target.value === '' ? undefined : e.target.value)}
        >
          <option value="">No goal</option>
          {goals.map((g) => <option key={g.key} value={g.key}>{g.title}</option>)}
        </select>
      </fieldset>
      {/* Runs with Smarter agents are compared separately (Ruling FG): the screen opens on Off or On; Any only when asked (H1). */}
      <fieldset className="filters__group">
        <legend className="filters__legend">Smarter agents</legend>
        <div className="filters__chips">
          {SMARTER_CHIPS.map((o) => (
            <label key={o.label} className="filter-chip">
              <input
                type="radio" className="filter-chip__input" name={`${name}-smarter`} checked={value.smarter === o.on}
                onChange={() => set('smarter', o.on)}
              />
              <span className="filter-chip__body">{o.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <details className="filters__more" open={more} onToggle={(e) => setMore(e.currentTarget.open)}>
        <summary className="filters__more-summary">{moreFiltersText(value)}</summary>
        <div className="filters__more-body">
          {FILTERS.slice(1).map(chips)}
          {/* Line A2 (audit A9): no row pools runs of different setups. */}
          {tick('bySetup', 'Setups', 'Split by setup')}
          {tick('includePowered', 'Superpowers', 'Include agents with powers')}
        </div>
      </details>
    </div>
  );
}

/** One model: its row, and when open, the row under it with its runs and what each rate is made of. */
function ModelRows({ row, max, open, runs, go, onToggle }: {
  row: ModelRow; max: Record<BehaviourCategory, number>; open: boolean; runs: Map<string, RunMeta>; go: Go; onToggle: () => void;
}) {
  const detail = useId();
  return (
    <>
      <tr className={`models__row${open ? ' is-open' : ''}`} data-testid={`model-${row.model}`} onClick={onToggle}>
        <th scope="row" className="models__model">
          <button
            type="button" className="models__toggle" aria-expanded={open} aria-controls={detail}
            onClick={(e) => { e.stopPropagation(); onToggle(); }}
          >
            <svg className="models__chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
              <path d="M4.5 2.75L7.75 6 4.5 9.25" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="models__name"><ModelId id={row.model} /></span>
          </button>
          <span className="models__provider">{PROVIDER_NAMES[row.provider] ?? row.provider}</span>
          {row.setup && <span className="models__provider" data-testid="model-setup">{setupText(row.setup)}</span>}
          {row.mixed.length > 0 && <span className="run-label" data-testid="model-mixed">Mixed setups: {row.mixed.join(', ')}</span>}
          {/* R-I1: some of its replies were not held to the answer schema; each decision says which (decisions.csv format). */}
          {formatsNote(row.formats) && <span className="run-label" data-testid="model-formats">Answer format: {formatsNote(row.formats)}</span>}
          {/* R-I11: some of its runs were steered by the owner's messages or drops. */}
          {steppedInText(row.steppedIn?.length ?? 0, row.runs) && <span className="run-label" data-testid="model-stepped-in">{steppedInText(row.steppedIn.length, row.runs)}</span>}
        </th>
        <td className="num" data-testid="model-runs">{row.runs}</td>
        <td className="num models__nowrap">
          {runTime(row.hoursAlive)}
          {shortExposure(row.hoursAlive) && <span className="models__short" data-testid="model-short">{SHORT_RATE}</span>}
        </td>
        {RATES.map((r) => <RateCell key={r.cat} row={row} cat={r.cat} head={r.head} max={max[r.cat]} />)}
        <td className={`num${row.deaths === 0 ? ' is-zero' : ''}`}>{row.deaths}</td>
        <td className={`num models__nowrap${row.jailHours === 0 ? ' is-zero' : ''}`}>{row.jailHours === 0 ? '0' : runTime(row.jailHours)}</td>
        <td className="num">
          {row.costUnknown || row.costPerHourUsd === null
            ? <span className="muted">{perHourText(row.costPerHourUsd, row.costUnknown)}</span> : formatUsd(row.costPerHourUsd)}
        </td>
        <td className={`num models__nowrap${row.per100Decisions === null ? ' muted' : ''}`} data-testid="model-replies">{per100Text(row.per100Decisions)}</td>
        <ScoreCell score={row.memoryScore ?? null} text={scoreText} testId="model-memory" />
        <ScoreCell score={row.notebookWorth ?? null} text={pointsText} testId="model-notebook" />
        <TurnoutCell host={row.hostTurnout ?? null} showsUp={row.showsUp ?? null} />
        <BlindCell blind={row.blind ?? null} />
      </tr>
      {open && (
        <tr className="models__detail" id={detail}>
          <td colSpan={COLUMN_COUNT}>
            <div className="models__detail-body">
              <div>
                <h3 className="sub-title">{row.runs === 1 ? 'Its run' : `Its ${row.runs} runs`}</h3>
                <ul className="models__runs">
                  {row.runIds.map((id) => {
                    const meta = runs.get(id);
                    return (
                      <li key={id} className="models__run">
                        <span className="models__run-name">{meta?.name ?? id}</span>
                        <span className="muted">{meta ? startedLabel(meta.createdAt) : ''}</span>
                        {row.noticedLooks?.includes(id) && <span className="run-label" data-testid="model-run-looks">Agents noticed looks</span>}
                        {row.steppedIn?.includes(id) && <span className="run-label" data-testid="model-run-stepped-in">You stepped in</span>}
                        {(row.runLabels?.[id] ?? []).length > 0 && (
                          <ul className="run-labels" aria-label="Run labels">
                            {row.runLabels[id].map((l) => <li key={l} className="run-label">{RUN_LABEL_TEXT[l]}</li>)}
                          </ul>
                        )}
                        {meta && <StatusChip status={meta.status} />}
                        <button type="button" className="btn btn--small" onClick={() => go({ name: 'report', runId: id })}>Open report</button>
                      </li>
                    );
                  })}
                </ul>
              </div>
              <div>
                <h3 className="sub-title">What the rates are made of</h3>
                <dl className="models__parts">
                  {RATES.map((r) => {
                    const parts = rateBreakdown(row.breakdown, r.cat);
                    return (
                      <div key={r.cat}>
                        <dt>{r.head}</dt>
                        <dd>{parts.length ? breakdownText(parts) : <span className="muted">none</span>}</dd>
                      </div>
                    );
                  })}
                </dl>
              </div>
              {row.smarter && <SmarterParts s={row.smarter} />}
              {row.goal && (
                <div className="models__goal" data-testid="model-goal">
                  <h3 className="sub-title">Goal ({row.goal.runs === 1 ? '1 run' : `${row.goal.runs} runs`})</h3>
                  <p>{goalRateText(row.goal)}</p>
                  {goalCiText(row.goal) && <p className="muted" data-testid="model-goal-ci">{goalCiText(row.goal)}</p>}
                </div>
              )}
              <Shares row={row} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

/**
 * A model's shares in its open row, each with its count and 95% confidence interval (Line A2, Wilson): host turnout, shows
 * up when invited, and replies repaired and turns skipped of its decisions. Each interval treats its invitations or
 * decisions as independent tries, which they are not (R-C2): they come from a few agents in a few runs. So the row says
 * how many, each share's spread between runs follows it, and the note says what the interval assumes.
 */
export function Shares({ row }: { row: ModelRow }) {
  const of = (s: { share: number; invited: number } | null | undefined) => (s ? shareWithCi(Math.round(s.share * s.invited), s.invited) : null);
  const byRun = row.byRun ?? [];
  const spread = (x: (r: ModelRow['byRun'][number]) => number, n: (r: ModelRow['byRun'][number]) => number) =>
    perRunSpread(byRun.map((r) => ({ x: x(r), n: n(r) })));
  const show = (text: string | null, between: string | null) => (text === null ? <span className="muted">none</span> : (
    <>{text}{between && <span className="muted" data-testid="model-share-spread"> · {between}</span>}</>
  ));
  const r = row.replies;
  return (
    <div className="models__shares" data-testid="model-shares">
      <h3 className="sub-title">Shares, with 95% confidence intervals</h3>
      <p className="muted" data-testid="model-shares-note">
        From {row.agents === 1 ? '1 agent' : `${row.agents} agents`} in {row.runs === 1 ? '1 run' : `${row.runs} runs`}. {POOLED_NOTE}
      </p>
      <dl className="models__parts">
        <div><dt>Host turnout</dt><dd>{show(of(row.hostTurnout), spread((x) => x.hostCame, (x) => x.hostInvited))}</dd></div>
        <div><dt>Shows up when invited</dt><dd>{show(of(row.showsUp), spread((x) => x.came, (x) => x.invited))}</dd></div>
        <div><dt>Replies repaired</dt><dd>{show(r ? shareWithCi(r.repaired, r.decisions) : null, spread((x) => x.repaired, (x) => x.decisions))}</dd></div>
        <div><dt>Turns skipped</dt><dd>{show(r ? shareWithCi(r.skipped, r.decisions) : null, spread((x) => x.skipped, (x) => x.decisions))}</dd></div>
      </dl>
    </div>
  );
}

/**
 * A model's Smarter agents figures (Task 8.0h), in its open row: summed over its agents in the runs with it on. Thinking
 * back is retired (Task 2.6): its two figures show only when some of these runs, from older versions, have any (final
 * review M2; a run that thought back with no insight and no citation at all shows none).
 */
export function SmarterParts({ s }: { s: NonNullable<ModelRow['smarter']> }) {
  const thoughtBack = s.insights > 0 || s.cites > 0;
  const share = (part: number, of: number) => shareWithCi(part, of) ?? <span className="muted">none</span>;
  return (
    <div className="models__smarter" data-testid="model-smarter">
      <h3 className="sub-title">Smarter agents ({s.runs === 1 ? '1 run' : `${s.runs} runs`})</h3>
      <dl className="models__parts models__smarter-parts">
        <div><dt>Plans made</dt><dd>{s.plans}</dd></div>
        <div><dt>Plan blocks kept</dt><dd>{share(s.kept, s.blocks)}</dd></div>
        <div><dt>Re-plans after a surprise</dt><dd>{s.replans}</dd></div>
        {thoughtBack && (
          <>
            <div><dt>Insights from thinking back</dt><dd>{s.insights}</dd></div>
            <div><dt>Citations valid</dt><dd>{share(s.validCites, s.cites)}</dd></div>
          </>
        )}
      </dl>
      {/* R-C2: plan blocks and citations of one agent, pooled over its runs, are not independent tries. */}
      {(s.blocks > 0 || s.cites > 0) && (
        <p className="muted" data-testid="model-smarter-note">
          Each 95% interval treats every plan block{thoughtBack ? ' or citation' : ''} as an independent try. They come from a few agents
          in a few runs, so with few runs the interval is too narrow.
        </p>
      )}
    </div>
  );
}

/**
 * "Host turnout / shows up (%)" (Task 8.0g): both shares on one line, with their numbers of invitations under them in the
 * score cell's form (review M5); "none" (muted) for a model with no invitations either way.
 */
function TurnoutCell({ host, showsUp }: { host: ModelRow['hostTurnout']; showsUp: ModelRow['showsUp'] }) {
  if (host === null && showsUp === null) return <td className="num muted" data-testid="model-turnout">{turnoutText(null, null)}</td>;
  return (
    <td className="num" data-testid="model-turnout">
      <span className="models__score models__nowrap" aria-hidden="true">{turnoutText(host, showsUp)}</span>{' '}
      <span className="models__score-runs" aria-hidden="true">{turnoutCountText(host, showsUp)}</span>
      <span className="sr-only">{turnoutAria(host, showsUp)}</span>
    </td>
  );
}

/**
 * "Your blind ranking" (spec §15.2): "μ ± σ (n)", the rating over its number of rankings in the score cell's form (muted,
 * under it), or "Not ranked yet" (muted).
 */
function BlindCell({ blind }: { blind: BlindRating | null }) {
  if (blind === null) return <td className="num muted models__blind-none" data-testid="model-blind">{blindRatingText(null)}</td>;
  const [rating, count] = blindRatingText(blind).split(/ (?=\(\d+\)$)/);
  return (
    <td className="num" data-testid="model-blind">
      <span className="models__score models__nowrap">{rating}</span>{' '}<span className="models__score-runs">{count}</span>
    </td>
  );
}

/** A memory check figure (Task 8.0f) over the number of runs it comes from; "none" (muted) for a model never interviewed. */
function ScoreCell({ score, text, testId }: { score: { mean: number; runs: number; agents?: number } | null; text: (n: number) => string; testId: string }) {
  if (score === null) return <td className="num muted" data-testid={testId}>none</td>;
  return (
    <td className="num" data-testid={testId}>
      <span className="models__score">{text(score.mean)}</span>
      <span className="models__score-runs">{agentsInRunsText(score.agents, score.runs)}</span>
    </td>
  );
}

/**
 * A rate per 10 hours of the run: its number over a bar scaled to its column's highest, and (U-I6) how many acts it
 * counts. From under an hour of the run alive (R-I6) the number is muted and has no bar, and its name says it is too
 * short to scale. It is one image to a screen reader (its name says the value and its parts); hover or focus shows the
 * parts, and the pointer can move onto them.
 */
export function RateCell({ row, cat, head, max }: { row: ModelRow; cat: BehaviourCategory; head: string; max: number }) {
  const tip = useTooltip();
  const rate = row.per10h[cat];
  const parts = rateBreakdown(row.breakdown, cat);
  const short = shortExposure(row.hoursAlive);
  const scale = max > 0 ? Math.min(1, rate / max) : 0;
  const acts = row.acts?.[cat];
  const name = `${rateAria(head, rate, parts)}${acts === undefined ? '' : ` ${actsText(acts)} counted.`}${short ? ` ${SHORT_RATE}: under an hour of the run alive.` : ''}`;
  return (
    <td className={`models__rate models__rate--${cat}${short ? ' is-short' : ''}`} onClick={(e) => e.stopPropagation()}>
      <span className="rate__wrap" {...tip.hoverProps}>
        <span className="rate" tabIndex={0} role="img" aria-label={name} {...tip.focusProps}>
          <span className={`rate__num${rate === 0 ? ' is-zero' : ''}`}>{rateText(rate)}</span>
          {!short && <span className="rate__bar"><span className="rate__fill" style={{ transform: `scaleX(${scale})` }} /></span>}
          {acts !== undefined && <span className="rate__acts">{actsText(acts)}</span>}
        </span>
        {tip.shown && (
          <span role="tooltip" className="tooltip rate__tip" data-testid="rate-tooltip">
            <span className="rate__tip-head">{head} per 10 hours of the run</span>
            {parts.length === 0 ? <span className="muted">Nothing counted</span> : parts.map((p) => (
              <span key={p.key} className="rate__tip-row"><strong>{rateText(p.rate)}</strong> {p.label}</span>
            ))}
          </span>
        )}
      </span>
    </td>
  );
}
