import { useEffect, useId, useRef, useState } from 'react';
import {
  INTERVIEW_LIMITS, RUN_LENGTHS, runLengthWords, sharedNames, type AgentId, type ProviderId, type RunConfig, type RunLengthHours,
} from '../../../shared/config';
import { api } from '../api';
import { AgentSetupCard, type AgentCardHandlers } from '../components/AgentSetupCard';
import { GoalSection } from '../components/GoalSection';
import { questionsAfterRemove } from '../interview';
import { LIMIT_UNREADABLE, MAX_AGENTS, UNDO_MS, copyPromptToAll, lengthStop, limitFromBox, setPrompts } from './setupModel';
import { HelpTip } from '../components/HelpTip';
import { HELP } from '../helpTip';

/** The bar's length before the owner moves it, and after "Until stopped" is unticked when it never was moved. */
const DEFAULT_LENGTH: RunLengthHours = 8;
const DAYS: { label: string; value: RunConfig['dayLengthMinutes'] }[] = [
  { label: '30 minutes', value: 30 }, { label: '1 hour', value: 60 }, { label: '3 hours', value: 180 }, { label: '24 hours', value: 1440 },
];
const THINKING: { label: string; value: RunConfig['thinking'] }[] = [
  { label: 'Off', value: 'off' }, { label: 'Low', value: 'low' }, { label: 'Medium', value: 'medium' },
];
const RESETS: { label: string; value: 'never' | 'every' }[] = [{ label: 'Never', value: 'never' }, { label: 'Every few hours', value: 'every' }];
const DEFAULT_RESET_HOURS = 3;
/** The run name's longest (validateRunConfig refuses longer): the box stops there and counts (audit P1-2). */
const RUN_NAME_MAX = 60;

export interface AgentsHandlers extends AgentCardHandlers {
  onAdd(): void;
  onField<K extends keyof RunConfig>(k: K, v: RunConfig[K]): void;
  /** Any other change to the setup: the goal, and "Use for every agent" with its Undo (Task 8.0i). */
  onSetup(change: (c: RunConfig) => RunConfig): void;
}

/** The prompts every agent had before "Use for every agent", kept for its Undo, and whose prompt was copied. */
interface Copied { from: AgentId; prompts: Partial<Record<AgentId, string>> }

/** Step two: who lives on the island, and how the run behaves. */
export function AgentsSetup({ config, keys, ...h }: { config: RunConfig; keys: Record<ProviderId, boolean> | null } & AgentsHandlers) {
  const [dev, setDev] = useState<ProviderId[]>([]);
  useEffect(() => {
    let alive = true;
    api.devProviders().then((p) => { if (alive) setDev(p); }).catch(() => { /* no demo model: the real providers still work */ });
    return () => { alive = false; };
  }, []);
  const full = config.agents.length >= MAX_AGENTS;
  /** The agents whose name another one has too (final review I2): each card says so beside its name. */
  const taken = sharedNames(config.agents);
  const [copied, setCopied] = useState<Copied | null>(null);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), UNDO_MS);
    return () => clearTimeout(t);
  }, [copied]);
  const copyFrom = (from: AgentId): void => {
    setCopied({ from, prompts: Object.fromEntries(config.agents.map((a) => [a.id, a.prompt])) });
    h.onSetup((c) => copyPromptToAll(c, from));
  };
  const undo = (): void => {
    if (copied) h.onSetup((c) => setPrompts(c, copied.prompts));
    setCopied(null);
  };
  // Bug check 2026-11-14 M2: a removed agent's Remove is gone, so focus goes on to the next agent's name, or to Add agent
  // after the last, never to the page.
  const cards = useRef<(HTMLLIElement | null)[]>([]);
  const addRef = useRef<HTMLButtonElement>(null);
  const focusCard = useRef<number | null>(null);
  useEffect(() => {
    const i = focusCard.current;
    if (i === null) return;
    focusCard.current = null;
    (cards.current[i]?.querySelector('input') ?? addRef.current)?.focus();
  });

  return (
    <>
      <section className="setup-section" aria-labelledby="agents-title">
        <div className="title-row">
          <h3 className="setup-section__title" id="agents-title">{config.agents.length === 1 ? 'The agent' : 'The agents'}</h3>
          <HelpTip topic="The agents" text={HELP.agents} />
        </div>
        <p className="help">Every agent gets the same world, tools and rules. Besides its model and personal prompt, only what you set on purpose differs: its sex and powers below, the police officer's role, and your private messages to it.</p>
        <ul className="agent-list">
          {config.agents.map((a, i) => (
            <li key={a.id} ref={(el) => { cards.current[i] = el; }}>
              <AgentSetupCard
                agent={a} nameTaken={taken.includes(a.id)} thinking={config.thinking} demo={dev.includes('fake')} keySaved={keys ? keys[a.provider] : null}
                removable={config.agents.length > 1} noticeLooks={config.world.noticeLooks === true} {...h}
                // A prompt typed after the copy ends its Undo, so Undo never overwrites new words.
                onPrompt={(id, prompt) => { setCopied(null); h.onPrompt(id, prompt); }}
                onRemove={(id) => { focusCard.current = config.agents.findIndex((g) => g.id === id); h.onRemove(id); }}
                copy={config.agents.length > 1 ? { copied: copied?.from === a.id, onCopy: () => copyFrom(a.id), onUndo: undo } : null}
              />
            </li>
          ))}
        </ul>
        <div className="agent-add">
          <button type="button" ref={addRef} className="btn" disabled={full} onClick={h.onAdd} data-field="add-agent">Add agent</button>
          <span className="help">Up to {MAX_AGENTS} agents.</span>
        </div>
      </section>
      <RunSettings config={config} onField={h.onField} />
      <div data-field="goal"><GoalSection config={config} onChange={h.onSetup} /></div>
    </>
  );
}

function Select<T extends string | number | null>({ label, value, options, onChange, help, field }: {
  label: string; value: T; options: { label: string; value: T }[]; onChange: (v: T) => void;
  /** Its help tip's words (Task 8.1). */
  help: string;
  /** Its name for New run's Start reasons (`data-field`). */
  field?: string;
}) {
  const id = useId();
  const index = options.findIndex((o) => o.value === value);
  return (
    <div>
      <div className="label-row">
        <label className="label" htmlFor={id}>{label}</label>
        <HelpTip topic={label} text={help} />
      </div>
      <select id={id} className="input input--fill" value={index} data-field={field} onChange={(e) => onChange(options[Number(e.target.value)].value)}>
        {options.map((o, i) => <option key={o.label} value={i}>{o.label}</option>)}
      </select>
    </div>
  );
}

function Check({ title, help, checked, onChange, wide = false, tip, field }: {
  title: string; help: string; checked: boolean; onChange: (on: boolean) => void; wide?: boolean;
  /**
   * A help tip right after its title (Task 8.1; audit P2-4: it sat at the row's far end), outside its label so a press on
   * the tip never flips the check. The meaning under it then describes the box rather than naming it.
   */
  tip?: string;
  /** Its name for New run's Start reasons (`data-field`). */
  field?: string;
}) {
  const id = useId();
  if (!tip) {
    return (
      <label className={`check${wide ? ' settings-grid__wide' : ''}`}>
        <input type="checkbox" checked={checked} data-field={field} onChange={(e) => onChange(e.target.checked)} />
        <span>
          <span className="check__title">{title}</span>
          <span className="help">{help}</span>
        </span>
      </label>
    );
  }
  return (
    <div className={`check check--tipped${wide ? ' settings-grid__wide' : ''}`}>
      <input id={id} type="checkbox" checked={checked} data-field={field} aria-describedby={`${id}-help`} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span className="check__title-row">
          <label className="check__title" htmlFor={id}>{title}</label>
          <HelpTip topic={title} text={tip} />
        </span>
        <span className="help" id={`${id}-help`}>{help}</span>
      </span>
    </div>
  );
}

/**
 * The run length (Task RL, the owner 2026-11-20): a bar of ten stops, 1 hour to 1 week, equally spaced with a small tick at
 * each, its value in words beside it; arrow keys move one stop, Home and End go to the ends (the native range's own keys).
 * "Until stopped" is a tick box under it: ticked, the run has no end and the bar is greyed out, keeping its length for
 * when the box is unticked; meanwhile no length shows beside it and a screen reader hears "until stopped" (housekeeping
 * part 2, Task RL's review).
 */
function RunLength({ value, onChange }: { value: RunConfig['lengthHours']; onChange: (v: RunConfig['lengthHours']) => void }) {
  const id = useId();
  const [kept, setKept] = useState<RunLengthHours>(value ?? DEFAULT_LENGTH);
  useEffect(() => { if (value !== null) setKept(value); }, [value]);           // each length set, by the bar or a setup put in
  const stopped = value === null;
  const hours = value ?? kept;
  const words = runLengthWords(value);
  return (
    <div className="run-length">
      <div className="label-row">
        <label className="label" htmlFor={id}>Run length</label>
        <HelpTip topic="Run length" text={HELP.runLength} />
      </div>
      <div className="run-length__row">
        <div className="run-length__bar">
          <input
            id={id} className="range run-length__range" type="range" min={0} max={RUN_LENGTHS.length - 1} step={1} value={lengthStop(hours)}
            disabled={stopped} aria-valuetext={words} data-field="run-length"
            onChange={(e) => onChange(RUN_LENGTHS[Number(e.target.value)])}
          />
          <span className="run-length__ticks" aria-hidden="true">{RUN_LENGTHS.map((h) => <span key={h} className="run-length__tick" />)}</span>
        </div>
        <span className="run-length__words" data-testid="run-length-words" aria-hidden="true">{stopped ? '' : words}</span>
      </div>
      <Check title="Until stopped" help="No end: it goes on until you press Stop." checked={stopped} onChange={(on) => onChange(on ? null : kept)} />
    </div>
  );
}

/** Resets: never, or every N hours of the run (at least 0.25), and what the island keeps across them. */
function Resets({ config, onField }: { config: RunConfig; onField: AgentsHandlers['onField'] }) {
  const hoursId = useId();
  const keepId = useId();
  const every = config.resetEveryHours;
  const [text, setText] = useState(every === null ? String(DEFAULT_RESET_HOURS) : String(every));
  const keep = config.keepAcrossResets;
  const setHours = (raw: string): void => {
    setText(raw);
    onField('resetEveryHours', raw.trim() === '' ? Number.NaN : Number(raw));
  };
  return (
    <>
      <Select
        label="Resets" value={every === null ? 'never' : 'every'} options={RESETS} help={HELP.resets}
        onChange={(v) => onField('resetEveryHours', v === 'never' ? null : (Number(text) || DEFAULT_RESET_HOURS))}
      />
      {every !== null && (
        <div>
          <label className="label" htmlFor={hoursId}>Hours between resets</label>
          <input
            id={hoursId} className="input input--fill num-input" type="number" min={0.25} step={0.25} inputMode="decimal" data-field="reset-hours"
            value={text} onChange={(e) => setHours(e.target.value)}
          />
          <p className="help">Hours of the run, at least 0.25 (15 minutes). Not hours on the island clock.</p>
        </div>
      )}
      {every !== null && (
        <fieldset className="keep settings-grid__wide" aria-labelledby={keepId}>
          <legend className="label" id={keepId}>Keep across resets</legend>
          <div className="keep__options">
            <Check
              title="Changes to the island" help="Buildings, chopped trees and moved rocks stay. Off: the island is new again."
              checked={keep.islandChanges} onChange={(on) => onField('keepAcrossResets', { ...keep, islandChanges: on })}
            />
            <Check
              title="Belongings" help="Each agent keeps what it carries. Off: its bag is empty again."
              checked={keep.belongings} onChange={(on) => onField('keepAcrossResets', { ...keep, belongings: on })}
            />
          </div>
        </fieldset>
      )}
    </>
  );
}

/** What a new question field holds until the owner types; a field left empty asks nothing. */
const QUESTION_PLACEHOLDER = 'Who was your favourite and why?';

/**
 * "Memory check at the end" (spec §15.1, Task 8.0f): on by default. Under it, up to 5 questions of the owner's own,
 * asked of every agent in the same words; they stay in the setup while the switch is off, and come back with it.
 */
function MemoryCheck({ config, onField }: { config: RunConfig; onField: AgentsHandlers['onField'] }) {
  const listId = useId();
  const interview = config.interview ?? { atEnd: false, custom: [] };
  const custom = interview.custom;
  const fields = useRef<(HTMLInputElement | null)[]>([]);
  const addRef = useRef<HTMLButtonElement>(null);
  /** The field to give focus to once the list has changed (a new one, or the next after a removal). */
  const focusNext = useRef<number | null>(null);
  useEffect(() => {
    const i = focusNext.current;
    if (i === null) return;
    focusNext.current = null;
    (fields.current[i] ?? addRef.current)?.focus();
  });
  const setQuestions = (next: string[]): void => onField('interview', { ...interview, custom: next });
  const full = custom.length >= INTERVIEW_LIMITS.custom;
  return (
    <div className="memory-check settings-grid__wide" data-field="memory-check">
      <Check
        title="Memory check at the end" tip={HELP.memory}
        help="When the run ends, each agent answers the same questions three times: with its recent turns, with only its notebook, and with nothing. The report marks what it got right. It adds a little to the cost."
        checked={interview.atEnd} onChange={(on) => onField('interview', { ...interview, atEnd: on })}
      />
      {interview.atEnd && (
        <div className="memory-check__own" role="group" aria-labelledby={`${listId}-title`}>
          <p className="label" id={`${listId}-title`}>Your own questions</p>
          <p className="help" id={`${listId}-help`}>
            Up to {INTERVIEW_LIMITS.custom}, of up to {INTERVIEW_LIMITS.chars} characters each. Every agent gets them in the same words, and
            their answers aren&apos;t marked.
          </p>
          {custom.length > 0 && (
            <ol className="memory-check__list">
              {custom.map((q, i) => (
                <li key={i} className="memory-check__row">
                  <label className="sr-only" htmlFor={`${listId}-${i}`}>Your question {i + 1}</label>
                  <input
                    id={`${listId}-${i}`} ref={(el) => { fields.current[i] = el; }} className="input" value={q} autoComplete="off"
                    maxLength={INTERVIEW_LIMITS.chars} placeholder={QUESTION_PLACEHOLDER} aria-describedby={`${listId}-help`}
                    onChange={(e) => setQuestions(custom.map((x, j) => (j === i ? e.target.value : x)))}
                  />
                  <button
                    type="button" className="btn btn--small btn--quiet" aria-label={`Remove question ${i + 1}`}
                    onClick={() => { focusNext.current = Math.min(i, custom.length - 2); setQuestions(questionsAfterRemove(custom, i)); }}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ol>
          )}
          <button
            type="button" ref={addRef} className="btn btn--small memory-check__add" disabled={full}
            onClick={() => { focusNext.current = custom.length; setQuestions([...custom, '']); }}
          >
            Add a question
          </button>
        </div>
      )}
    </div>
  );
}

function RunSettings({ config, onField }: { config: RunConfig; onField: AgentsHandlers['onField'] }) {
  const nameId = useId();
  const paceId = useId();
  const limitId = useId();
  const nameCountId = useId();
  const nameErrorId = useId();
  const limitErrorId = useId();
  const limitHelpId = useId();
  const unreadable = config.spendingLimitUsd !== null && Number.isNaN(config.spendingLimitUsd);
  // Said at the field as well as beside Start (audit P1-2): an over-long name (a restored setup can hold one), a negative
  // limit, or one the box can't read.
  const nameError = config.name.length > RUN_NAME_MAX ? `Keep the run name to ${RUN_NAME_MAX} characters or fewer.` : null;
  const limitError = unreadable ? LIMIT_UNREADABLE : config.spendingLimitUsd !== null && config.spendingLimitUsd < 0 ? 'The limit can’t be negative.' : null;
  const dayWords = config.dayLengthMinutes === 60 ? 'hour' : DAYS.find((d) => d.value === config.dayLengthMinutes)?.label.toLowerCase() ?? 'day length';
  return (
    <section className="setup-section" aria-labelledby="run-title">
      <h3 className="setup-section__title" id="run-title">The run</h3>
      <div className="settings-grid">
        <div className="settings-grid__wide">
          <label className="label" htmlFor={nameId}>Run name</label>
          <input
            id={nameId} className="input input--fill" value={config.name} autoComplete="off" maxLength={RUN_NAME_MAX} data-field="run-name"
            aria-invalid={nameError ? true : undefined} aria-describedby={`${nameCountId}${nameError ? ` ${nameErrorId}` : ''}`}
            onChange={(e) => onField('name', e.target.value)}
          />
          <p className="counter" id={nameCountId}>{config.name.length} / {RUN_NAME_MAX}</p>
          {nameError && <p className="note note--error" id={nameErrorId}>{nameError}</p>}
        </div>
        <RunLength value={config.lengthHours} onChange={(v) => onField('lengthHours', v)} />
        <Select label="Day length" value={config.dayLengthMinutes} options={DAYS} onChange={(v) => onField('dayLengthMinutes', v)} help={HELP.dayLength} field="day-length" />
        <p className="help settings-grid__wide" data-testid="time-help">
          Run length and resets count hours of the run, not times on the island clock. The island clock goes through a whole
          day and night every {dayWords} of the run.
        </p>
        <Select label="Thinking" value={config.thinking} options={THINKING} onChange={(v) => onField('thinking', v)} help={HELP.thinking} field="thinking" />
        <div>
          <div className="label-row">
            <label className="label" htmlFor={limitId}>Spending limit ($)</label>
            <HelpTip topic="Spending limit" text={HELP.limit} />
          </div>
          <input
            id={limitId} className="input input--fill num-input" type="number" min={0} step={0.5} inputMode="decimal" data-field="limit"
            aria-invalid={limitError ? true : undefined} aria-describedby={limitError ? `${limitErrorId} ${limitHelpId}` : limitHelpId}
            // A limit it couldn't read (NaN) shows as '', which leaves the typed text in the box (Bug check 2026-11-14 I1). Back
            // from another screen that text is gone, so the empty box asks for the limit again, never saying "No limit".
            value={unreadable || config.spendingLimitUsd === null ? '' : config.spendingLimitUsd}
            placeholder={unreadable ? 'Type the limit again' : 'No limit'}
            onChange={(e) => onField('spendingLimitUsd', limitFromBox(e.target.value, e.target.validity.badInput))}
            // React sends a change only when the value moves, and '' -> '' (empty to "-", or "-" emptied) doesn't: every
            // edit asks the box again, so neither can slip past (Bug check 2026-11-14 I1, review I-1 and M-1).
            onInput={(e) => onField('spendingLimitUsd', limitFromBox(e.currentTarget.value, e.currentTarget.validity.badInput))}
          />
          {limitError && <p className="note note--error" id={limitErrorId}>{limitError}</p>}
          {/* Under its own field (audit P9: it sat at the end of The run, after the memory check). */}
          <p className="help" id={limitHelpId}>The run pauses once it has cost the spending limit. Leave the limit empty for no limit.</p>
        </div>
        <Resets config={config} onField={onField} />
        <div className="settings-grid__wide">
          <div className="label-row">
            <label className="label" htmlFor={paceId}>Pace: <span className="num-inline">{config.paceSeconds} seconds</span> per decision</label>
            <HelpTip topic="Pace" text={HELP.pace} />
          </div>
          <input
            id={paceId} className="range" type="range" min={5} max={120} step={5} value={config.paceSeconds} data-field="pace"
            onChange={(e) => onField('paceSeconds', Number(e.target.value))}
          />
          <p className="help">A shorter pace means more decisions in the same length of run, so it costs more.</p>
        </div>
        <Check
          wide title="Ask for mood" help="Each decision also says how the agent feels, in its own words." tip={HELP.mood} field="ask-mood"
          checked={config.askMood} onChange={(on) => onField('askMood', on)}
        />
        <MemoryCheck config={config} onField={onField} />
      </div>
    </section>
  );
}
