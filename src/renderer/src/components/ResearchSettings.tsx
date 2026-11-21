import { useId, useState } from 'react';
import { agentLabel, runSeedOf, type AgentId, type RunConfig } from '../../../shared/config';
import { REPLY_LIMITS, SEED_MAX, notesText, researchOf, samplingText, type SamplingSettings } from '../../../shared/sampling';
import { agentNotes, dropAgentSampling, newSeed, setAgentSampling, setFormatTrial, setRunSeed, setSampling, setShuffleSlots, setWorldSeed } from '../research';
import { limitFromBox } from '../screens/setupModel';
import './ResearchSettings.css';

type Change = (change: (c: RunConfig) => RunConfig) => void;

/** The four settings, as their boxes name them. */
const FIELDS: { key: keyof SamplingSettings; label: string; step: number; min: number; max: number; empty: string }[] = [
  { key: 'temperature', label: 'Temperature', step: 0.1, min: 0, max: 2, empty: 'Provider default' },
  { key: 'topP', label: 'Top-p', step: 0.05, min: 0, max: 1, empty: 'Provider default' },
  { key: 'seed', label: 'Sampling seed', step: 1, min: 0, max: SEED_MAX, empty: 'None sent' },
  { key: 'maxReplyTokens', label: 'Reply limit (tokens)', step: 50, min: REPLY_LIMITS.min, max: REPLY_LIMITS.max, empty: '600 (AIsland)' },
];

/** One number box: empty is "not set" (null); what it can't read is NaN, which Start then names. */
function NumberBox({ label, value, onChange, field, step, min, max, empty }: {
  label: string; value: number | null; onChange: (v: number | null) => void; field: string; step: number; min: number; max: number; empty: string;
}) {
  const id = useId();
  const unreadable = value !== null && Number.isNaN(value);
  const set = (el: HTMLInputElement): void => onChange(limitFromBox(el.value, el.validity.badInput));
  return (
    <div className="research__field">
      <label className="label" htmlFor={id}>{label}</label>
      <input
        id={id} className="input input--fill num-input" type="number" inputMode="decimal" step={step} min={min} max={max} data-field={field}
        value={value === null || unreadable ? '' : value} placeholder={unreadable ? 'Type it again' : empty}
        onChange={(e) => set(e.target)} onInput={(e) => set(e.currentTarget)}
      />
    </div>
  );
}

/** The four boxes for the run, or for one agent. */
function SamplingBoxes({ value, onChange, field }: { value: SamplingSettings; onChange: (k: keyof SamplingSettings, v: number | null) => void; field: string }) {
  return (
    <div className="research__grid">
      {FIELDS.map((f) => (
        <NumberBox key={f.key} label={f.label} step={f.step} min={f.min} max={f.max} empty={f.empty} value={value[f.key]} field={`${field}-${f.key}`} onChange={(v) => onChange(f.key, v)} />
      ))}
    </div>
  );
}

/** What the fold says while closed: the island seed, the run's settings, how many agents have their own, and the shuffle. */
function summaryOf(c: RunConfig): string {
  const r = researchOf(c);
  const own = c.agents.filter((a) => r.agents[a.id]).length;
  return [
    `island seed ${Number.isNaN(c.world.seed) ? '?' : c.world.seed}`, c.runSeed === undefined ? null : `run seed ${Number.isNaN(c.runSeed) ? '?' : c.runSeed}`, samplingText(r.sampling), own ? `${own} ${own === 1 ? 'agent' : 'agents'} with their own` : null,
    r.shuffleSlots ? 'slots shuffled' : null, r.formatTrial ? null : 'no format trial',
  ].filter(Boolean).join(' · ');
}

/**
 * One seed (R-I10, review I4): shown, typed, copied, or drawn anew; "Run again" keeps it. What the box can't read is NaN,
 * which Start names. Its words sit beside it, never in its label.
 */
function SeedBox({ label, kind, seed, set, help, field }: { label: string; kind: string; seed: number; set: (v: number) => void; help: string; field: string }) {
  const id = useId();
  const helpId = useId();
  const [copied, setCopied] = useState(false);
  const read = (el: HTMLInputElement): void => set(el.validity.badInput || el.value === '' ? NaN : Number(el.value));
  const copy = (): void => {
    void navigator.clipboard?.writeText(String(seed)).then(() => setCopied(true), () => setCopied(false));
  };
  return (
    <div className="research__seed">
      <label className="label" htmlFor={id}>{label}</label>
      <div className="field-row">
        <input
          id={id} className="input num-input" type="number" inputMode="numeric" step={1} min={0} data-field={field} aria-describedby={helpId}
          value={Number.isNaN(seed) ? '' : seed} placeholder="Type a seed" onChange={(e) => { setCopied(false); read(e.target); }} onInput={(e) => read(e.currentTarget)}
        />
        {/* Each pair named for its seed, so the two pairs are told apart by ear too (the visible words stay in the name). */}
        <button type="button" className="btn btn--quiet" aria-label={`${copied ? 'Copied' : 'Copy'} (${kind})`} onClick={copy} disabled={Number.isNaN(seed)}>{copied ? 'Copied' : 'Copy'}</button>
        <button type="button" className="btn btn--quiet" aria-label={`New seed (${kind})`} onClick={() => { setCopied(false); set(newSeed()); }}>New seed</button>
      </div>
      <p className="help" id={helpId}>{help}</p>
    </div>
  );
}

/**
 * New run's "Research settings" (research audit R-C1): what every model is asked to sample with, folded away to start
 * with. Empty boxes send nothing, so each provider uses its own default, as a run without them does. Each agent can have
 * its own, and each says, before Start, which settings its model won't take and why; the run records the same.
 */
export function ResearchSettings({ config, onChange }: { config: RunConfig; onChange: Change }) {
  const [open, setOpen] = useState(false);
  const r = researchOf(config);
  const notes = agentNotes(config);
  const titleId = useId();
  // Every check's label is its title alone, its words beside it (aria-describedby): no label here holds "model" or
  // "provider", so "Model" and "Provider" still find the agent cards' pickers alone.
  const shuffleHelp = useId();
  const trialHelp = useId();
  return (
    <section className="setup-section extras research" aria-labelledby={titleId} data-testid="research">
      <details className="extras__fold" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="extras__summary">
          <span className="extras__head">
            <svg className="extras__chevron" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
              <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="setup-section__title extras__title" id={titleId}>Research settings</span>
            <span className="extras__optional">advanced</span>
          </span>
          <span className="extras__now" data-testid="research-summary">{summaryOf(config)}</span>
        </summary>
        <div className="extras__body">
          <fieldset className="world-group" data-testid="research-seeds">
            <legend className="label">Seed and slots</legend>
            <SeedBox
              label="Island seed" kind="island" field="world-seed" seed={config.world.seed} set={(v) => onChange((c) => setWorldSeed(c, v))}
              help="Builds the island: its land, places and things. Nothing else."
            />
            <SeedBox
              label="Run seed" kind="run" field="run-seed" seed={runSeedOf(config)} set={(v) => onChange((c) => setRunSeed(c, v))}
              help="Draws the order of turns, chance events (daily events, zombies, fire) and the slot shuffle. Until you set it, it is the island seed."
            />
            <label className="check">
              <input
                type="checkbox" checked={r.shuffleSlots} data-field="shuffle-slots" aria-describedby={shuffleHelp}
                onChange={(e) => onChange((c) => setShuffleSlots(c, e.target.checked))}
              />
              <span className="check__line"><strong className="check__title">Shuffle agent slots</strong></span>
            </label>
            <p className="help" id={shuffleHelp}>
              Each model gets a slot drawn from the run seed. A slot is an agent&apos;s name, colour, home and start spot. Only the
              models move, with their own sampling: names, prompts, powers and looks stay with their slot. The run records where
              each model came from.
            </p>
            <p className="help" data-testid="research-guidance">
              For a study: agents in one run meet and change each other, so they aren&apos;t independent tries; compare runs, not
              agents. Make replicates: run the same setup several times. For replicates on the same island, change only the
              run seed; to vary the island too, change both. Shuffle the slots so a model isn&apos;t always the same agent in
              the same home.
            </p>
          </fieldset>
          <fieldset className="world-group" data-field="sampling">
            <legend className="label">Sampling, for every agent</legend>
            <SamplingBoxes value={r.sampling} field="sampling" onChange={(k, v) => onChange((c) => setSampling(c, k, v))} />
            <p className="help">
              Leave a box empty to send nothing, so each provider uses its own default. The reply limit is for each decision turn,
              before any thinking allowance. Not every model takes every setting: what it won't take is listed below, and
              the run records what each call sent.
            </p>
          </fieldset>
          <fieldset className="world-group">
            <legend className="label">Answer format</legend>
            <label className="check">
              <input
                type="checkbox" checked={r.formatTrial} data-field="format-trial" aria-describedby={trialHelp}
                onChange={(e) => onChange((c) => setFormatTrial(c, e.target.checked))}
              />
              <span className="check__line"><strong className="check__title">Answer format trial</strong></span>
            </label>
            <p className="help" id={trialHelp}>
              On by default: a model whose first reply with the answer schema takes over 60 seconds goes on without it, which
              keeps a run going when a provider stalls. Switch it off so a model goes without the schema only when its provider
              refuses it, never because a reply was slow. Each decision records its format.
            </p>
          </fieldset>
          <fieldset className="world-group" data-testid="research-agents">
            <legend className="label">Each agent</legend>
            <ul className="research__agents">
              {config.agents.map((a) => {
                const own = r.agents[a.id];
                const said = notesText(notes[a.id] ?? []);
                return (
                  <li key={a.id} className="research__agent" data-testid={`research-agent-${a.id}`}>
                    <label className="check">
                      <input
                        type="checkbox" checked={own !== undefined} aria-describedby={`${titleId}-${a.id}`}
                        onChange={(e) => onChange((c) => (e.target.checked ? setAgentSampling(c, a.id, 'temperature', researchOf(c).sampling.temperature) : dropAgentSampling(c, a.id)))}
                      />
                      <span className="check__line"><strong className="check__title">{agentLabel(a)}: own sampling</strong></span>
                    </label>
                    <p className="help" id={`${titleId}-${a.id}`}>
                      {a.model || 'No model chosen yet'}. {own ? `Its own: ${samplingText(own)}` : `The run's: ${samplingText(r.sampling)}`}.
                    </p>
                    {own && <SamplingBoxes value={own} field={`sampling-${a.id}`} onChange={(k, v) => onChange((c) => setAgentSampling(c, a.id as AgentId, k, v))} />}
                    {said && <p className="help research__notes" data-testid={`research-notes-${a.id}`}>{said}</p>}
                  </li>
                );
              })}
            </ul>
          </fieldset>
        </div>
      </details>
    </section>
  );
}
