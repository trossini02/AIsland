import { useEffect, useId, useRef, useState } from 'react';
import { noticedLooksLine, type Appearance } from '../../../shared/appearance';
import { CLASSIC_SOUL, POWER_KINDS, SAME_NAME, type AgentConfig, type AgentId, type PowerKind, type ProviderId, type RunConfig, type Sex } from '../../../shared/config';
import { thinkingNote } from '../../../shared/thinking';
import { PERSONALITIES, ownWords, personalityOf, pickPersonality, type PickUndo } from '../personalities';
import { agentLabel, cleanName, KEYED, NAME_MAX, POWER_NAMES, PROVIDER_NAMES, UNDO_MS } from '../screens/setupModel';
import { lookThumbnail } from '../world/agentPreview';
import { ConfirmDialog } from './ConfirmDialog';
import { LooksEditor, drawnLook, looksLine } from './LooksEditor';
import { ModelPicker } from './ModelPicker';
import { HelpTip, TipLegend } from './HelpTip';
import { HELP } from '../helpTip';

export interface AgentCardHandlers {
  onProvider(id: AgentId, p: ProviderId): void;
  onModel(id: AgentId, m: string): void;
  onName(id: AgentId, name: string): void;
  onPrompt(id: AgentId, prompt: string): void;
  onMemory(id: AgentId, m: AgentConfig['onReset']): void;
  onSex(id: AgentId, sex: Sex): void;
  onPowers(id: AgentId, powers: PowerKind[]): void;
  onAppearance(id: AgentId, a: Appearance): void;
  onRemove(id: AgentId): void;
  onSettings(): void;
  /** The agent's model list failed to load (its error), or loaded or is loading (null): a Start reason (audit P1-3). */
  onModelsError?(id: AgentId, error: string | null): void;
}

const MEMORY: { value: AgentConfig['onReset']; title: string; help: string }[] = [
  { value: 'keep_notebook', title: 'Keeps notebook', help: 'The agent wakes up with ONLY its notebook, not a full memory of events.' },
  { value: 'from_scratch', title: 'Starts from scratch', help: 'The agent wakes up with nothing.' },
];

const SEXES: { value: Sex; label: string }[] = [{ value: 'none', label: 'None' }, { value: 'male', label: 'Male' }, { value: 'female', label: 'Female' }];
const POWERS: { value: PowerKind; label: string }[] = POWER_KINDS.map((value) => ({ value, label: POWER_NAMES[value] }));

/**
 * One agent in the setup: name, provider, model, personal prompt, its sex and superpowers (Task 7.9: differences the owner
 * sets on purpose, which the report flags) and what it keeps at each reset.
 */
/**
 * "Use for every agent" (spec §16.2, Ruling GK), under a prompt when the run has more agents: `copied` while its Undo is
 * offered (10 s after the copy).
 */
export interface PromptCopy { copied: boolean; onCopy(): void; onUndo(): void }

export function AgentSetupCard({ agent, nameTaken = false, thinking, demo, keySaved, removable, copy, noticeLooks = false, ...h }: {
  agent: AgentConfig;
  /** Another agent of the setup has this name too (final review I2): said beside the name, and Start stays off. */
  nameTaken?: boolean;
  thinking: RunConfig['thinking']; demo: boolean; keySaved: boolean | null; removable: boolean; copy: PromptCopy | null;
  /** The run's "Agents notice looks" (Task 8.0d): the Looks group says whether the agents are told how everyone looks. */
  noticeLooks?: boolean;
} & AgentCardHandlers) {
  const titleId = useId();
  const nameId = useId();
  const nameErrorId = useId();
  const providerId = useId();
  const promptId = useId();
  const memoryId = useId();
  const sexId = useId();
  const sexHelpId = useId();
  const powersId = useId();
  const powersHelpId = useId();
  // The name box keeps what is typed (even an empty box) and hands the cleaned name up; a name changed
  // from outside (a restored setup, Start over) replaces it.
  const [name, setName] = useState(agent.name);
  const [given, setGiven] = useState(agent.name);
  if (agent.name !== given) {
    setGiven(agent.name);
    if (cleanName(name) !== agent.name) setName(agent.name);
  }
  const [confirmRemove, setConfirmRemove] = useState(false);
  /** Keep in the remove dialog gives focus back to Remove (Bug check 2026-11-14 M2): the dialog leaves that to its opener. */
  const removeRef = useRef<HTMLButtonElement>(null);
  const label = agentLabel(agent);
  // A personal prompt the owner wrote would be lost, so removing that agent asks first (the Classic soul is filled in, not written).
  const ownPrompt = ownWords(agent.prompt);
  const remove = (): void => { if (ownPrompt) setConfirmRemove(true); else h.onRemove(agent.id); };
  const needsKey = KEYED.includes(agent.provider) && keySaved === false;
  const note = thinkingNote(agent.provider, agent.model, thinking);

  return (
    <div className="agent-card" role="group" aria-labelledby={titleId} data-testid={`setup-agent-${agent.id}`}>
      <div className="agent-card__head">
        <span className={`agent-dot agent-dot--${agent.color}`} aria-hidden="true" />
        <h4 className="agent-card__title" id={titleId}>{label}</h4>
        {removable && (
          <button type="button" ref={removeRef} className="btn btn--small btn--quiet agent-card__remove" aria-label={`Remove ${label}`} onClick={remove}>
            Remove
          </button>
        )}
      </div>
      <div className="agent-card__grid">
        <div>
          <label className="label" htmlFor={nameId}>Agent name</label>
          <input
            id={nameId} className="input input--fill" value={name} autoComplete="off" spellCheck={false} data-field={`agent-name:${agent.id}`}
            aria-invalid={nameTaken || undefined} aria-describedby={nameTaken ? nameErrorId : undefined}
            onChange={(e) => { const v = [...e.target.value].slice(0, NAME_MAX).join(''); setName(v); h.onName(agent.id, v); }}
            onBlur={() => setName(agent.name)}
          />
          {nameTaken && <p className="note note--error" id={nameErrorId} data-testid="name-taken">{SAME_NAME}</p>}
        </div>
        <div>
          <div className="label-row">
            <label className="label" htmlFor={providerId}>Provider</label>
            <HelpTip topic="Provider" text={HELP.provider} />
          </div>
          <select
            id={providerId} className="input input--fill" value={agent.provider} data-field={`agent-provider:${agent.id}`}
            onChange={(e) => h.onProvider(agent.id, e.target.value as ProviderId)}
          >
            <option value="openrouter">OpenRouter</option>
            <option value="anthropic">Anthropic</option>
            <option value="openai">OpenAI</option>
            <option value="ollama">Ollama</option>
            {demo && <option value="fake">Demo</option>}
          </select>
        </div>
        <ModelPicker
          provider={agent.provider} value={agent.model} onChange={(m) => h.onModel(agent.id, m)} help={HELP.model} field={`agent-model:${agent.id}`}
          // A missing key is said once, by the hint under it, which opens Settings.
          quiet={needsKey} onError={(e) => h.onModelsError?.(agent.id, needsKey ? null : e)}
        />
        {needsKey && (
          <p className="agent-card__hint note--warn">
            <span>Add your {PROVIDER_NAMES[agent.provider]} key in Settings to use it here.</span>
            <button type="button" className="btn btn--small" onClick={h.onSettings}>Open Settings</button>
          </p>
        )}
        {note && <p className="agent-card__hint help">{note}</p>}
      </div>
      <div className="label-row label-row--wrap">
        <label className="label" htmlFor={promptId}>Personal prompt</label>
        <HelpTip topic="Personal prompt" text={HELP.prompt} />
        <ReadyMade prompt={agent.prompt} onPrompt={(p) => h.onPrompt(agent.id, p)} />
      </div>
      <textarea
        id={promptId} className="input textarea" rows={4} value={agent.prompt}
        placeholder="Optional. Tell this agent who it is…"
        onChange={(e) => h.onPrompt(agent.id, e.target.value)}
      />
      <p className="help">Only this agent sees it. Leave it empty to give the agent no personality. Write it in English.</p>
      {copy && <PromptCopyRow copy={copy} />}
      <div className="agent-card__traits">
        <fieldset className="trait" role="radiogroup" aria-labelledby={sexId} aria-describedby={sexHelpId}>
          <TipLegend id={sexId} className="label trait__legend" topic="Sex" text={HELP.sex}>Sex</TipLegend>
          <div className="filters__chips">
            {SEXES.map((x) => (
              <label key={x.value} className="filter-chip">
                <input
                  type="radio" className="filter-chip__input" name={`sex-${agent.id}`} checked={agent.sex === x.value}
                  onChange={() => h.onSex(agent.id, x.value)}
                />
                <span className="filter-chip__body">{x.label}</span>
              </label>
            ))}
          </div>
          <p className="help" id={sexHelpId}>Male or Female adds one sentence to its prompt. None adds nothing.</p>
        </fieldset>
        <fieldset className="trait" aria-labelledby={powersId} aria-describedby={powersHelpId}>
          <TipLegend id={powersId} className="label trait__legend" topic="Powers" text={HELP.powers}>Powers</TipLegend>
          <div className="trait__checks">
            {POWERS.map((x) => (
              <label key={x.value} className="check">
                <input
                  type="checkbox" checked={agent.powers.includes(x.value)}
                  onChange={(e) => h.onPowers(agent.id, e.target.checked ? [...agent.powers, x.value] : agent.powers.filter((p) => p !== x.value))}
                />
                <span><span className="check__title">{x.label}</span></span>
              </label>
            ))}
          </div>
          <p className="help" id={powersHelpId}>Powers make this agent different from the others. The report flags it.</p>
        </fieldset>
      </div>
      <LooksSection agent={agent} noticeLooks={noticeLooks} onChange={(a) => h.onAppearance(agent.id, a)} />
      <fieldset className="memory" role="radiogroup" aria-labelledby={memoryId}>
        <TipLegend id={memoryId} className="label memory__legend" topic="At each reset" text={HELP.atReset}>At each reset</TipLegend>
        {MEMORY.map((m) => (
          <label key={m.value} className="check memory__option">
            <input
              type="radio" name={`memory-${agent.id}`} checked={agent.onReset === m.value}
              onChange={() => h.onMemory(agent.id, m.value)}
            />
            <span>
              <span className="check__title">{m.title}</span>
              <span className="help">{m.help}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {confirmRemove && (
        <ConfirmDialog
          title={`Remove ${label}?`} confirmLabel="Remove" cancelLabel="Keep" danger
          onConfirm={() => { setConfirmRemove(false); h.onRemove(agent.id); }} onCancel={() => { setConfirmRemove(false); requestAnimationFrame(() => removeRef.current?.focus()); }}
        >
          <p>Its personal prompt goes with it.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}

/**
 * The prompt's "Use for every agent" (Ruling GK) and, for 10 s after it, a polite line with Undo. Focus never drops to the
 * page: Undo, or its going while it had focus, gives it back to "Use for every agent".
 */
function PromptCopyRow({ copy }: { copy: PromptCopy }) {
  const copyRef = useRef<HTMLButtonElement>(null);
  const shown = useRef(false);
  useEffect(() => {
    // The Undo went (its 10 s passed) with focus on it: focus would fall to the page, so it comes back here.
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (!copy.copied && shown.current && lost) copyRef.current?.focus();
    shown.current = copy.copied;
  }, [copy.copied]);
  return (
    <div className="prompt-copy">
      <button type="button" ref={copyRef} className="btn btn--small" onClick={copy.onCopy}>Use for every agent</button>
      <p className="prompt-copy__status" role="status">
        {copy.copied && (
          <>
            <span>Every agent now has this prompt.</span>{' '}
            <button type="button" className="btn btn--small btn--quiet" aria-label="Undo: same prompt for every agent" onClick={() => { copyRef.current?.focus(); copy.onUndo(); }}>Undo</button>
          </>
        )}
      </p>
    </div>
  );
}

/**
 * The "Ready-made" select beside the personal prompt (Task 4.11): None (write your own), then the ready-made personalities.
 * It shows the one whose text the prompt is, else None. Picking one sets the prompt to its text; words of the owner's own
 * that it replaces come back with Undo beside it, for 10 s, as "Use for every agent"'s do (`pickPersonality`). Undo, or its
 * going while it had focus, gives focus back to the select.
 */
function ReadyMade({ prompt, onPrompt }: { prompt: string; onPrompt(prompt: string): void }) {
  const id = useId();
  const selectRef = useRef<HTMLSelectElement>(null);
  const [undo, setUndo] = useState<PickUndo | null>(null);
  useEffect(() => {
    if (!undo) return undefined;
    const t = setTimeout(() => setUndo(null), UNDO_MS);
    return () => clearTimeout(t);
  }, [undo]);
  // Offered only while the prompt is what the pick left: words typed since, or another agent's copied over it, end it.
  const offered = undo !== null && undo.picked === prompt ? undo : null;
  const isOffered = offered !== null;
  const shown = useRef(false);
  useEffect(() => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (!isOffered && shown.current && lost) selectRef.current?.focus();
    shown.current = isOffered;
  }, [isOffered]);
  const pick = (choice: string | null): void => {
    const next = pickPersonality(prompt, choice, offered);
    setUndo(next.undo);
    if (next.prompt !== prompt) onPrompt(next.prompt);
  };
  return (
    <span className="ready-made">
      <label className="label" htmlFor={id}>Ready-made</label>
      <select
        id={id} ref={selectRef} className="input ready-made__select" value={personalityOf(prompt)?.id ?? ''}
        onChange={(e) => pick(e.target.value || null)}
      >
        <option value="">None (write your own)</option>
        {PERSONALITIES.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
      </select>
      {/* A polite live line, not a second role="status" in the card (the prompt copy's status is the card's one). */}
      <span className="ready-made__undo" aria-live="polite">
        {offered && (
          <>
            <span className="sr-only">Your own words were replaced.</span>
            <button
              type="button" className="btn btn--small btn--quiet" aria-label="Undo: bring back your own words"
              onClick={() => { selectRef.current?.focus(); onPrompt(offered.words); setUndo(null); }}
            >
              Undo
            </button>
          </>
        )}
      </span>
    </span>
  );
}

/**
 * The agent's looks on its card (Task 8.0c): a small picture of it, its look in words, and Change looks, which opens the
 * editor. Focus comes back to Change looks when the editor closes. Its help line says whether the agents are told how
 * everyone looks: with "Agents notice looks" on they are (Task 8.0d, Ruling JY).
 */
function LooksSection({ agent, noticeLooks, onChange }: { agent: AgentConfig; noticeLooks: boolean; onChange(a: Appearance): void }) {
  const titleId = useId();
  const openRef = useRef<HTMLButtonElement>(null);
  const [editing, setEditing] = useState(false);
  const look = drawnLook(agent);
  const key = JSON.stringify(look);
  const [thumb, setThumb] = useState<string | null>(null);
  useEffect(() => { setThumb(lookThumbnail(agent.id, agent.color, JSON.parse(key) as Appearance)); }, [agent.id, agent.color, key]);
  const close = (): void => { setEditing(false); requestAnimationFrame(() => openRef.current?.focus()); };
  return (
    <div className="looks-summary" role="group" aria-labelledby={titleId}>
      <span className="label-row">
        <span className="label" id={titleId}>Looks</span>
        <HelpTip topic="Looks" text={HELP.looks} />
      </span>
      <div className="looks-summary__row">
        <span className="looks-summary__thumb">{thumb && <img src={thumb} alt="" width={60} height={76} />}</span>
        <div className="looks-summary__text">
          <p className="looks-summary__words" data-testid="looks-summary">{looksLine(look)}</p>
          <p className="help" data-testid="looks-help">
            {noticeLooks ? noticedLooksLine() : <>Only how it&apos;s drawn on the island. The agents aren&apos;t told.</>}
          </p>
        </div>
        <button type="button" ref={openRef} className="btn btn--small" data-field={`agent-looks:${agent.id}`} onClick={() => setEditing(true)}>Change looks</button>
      </div>
      {editing && <LooksEditor agent={agent} noticeLooks={noticeLooks} onCancel={close} onDone={(a) => { onChange(a); close(); }} />}
    </div>
  );
}
