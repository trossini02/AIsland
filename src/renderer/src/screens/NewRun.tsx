import { useEffect, useMemo, useRef, useState } from 'react';
import type { Estimate } from '../../../agents/pricing';
import type { AgentId, ProviderId, RunConfig } from '../../../shared/config';
import type { Go } from '../App';
import { api, errorText } from '../api';
import { BusyLabel } from '../components/BusyLabel';
import { EstimatePanel } from '../components/EstimatePanel';
import { ResearchSettings } from '../components/ResearchSettings';
import { AgentsSetup } from './AgentsSetup';
import { goalText } from '../../../shared/goals';
import {
  addAgent, chooseTools, initialSetup, keyProblems, priceProblems, removeAgent, setupProblems, samePrompt, setAgentField, setAgentModel, setAgentName, setAgentPrompt,
  setAgentProvider, setAppearance, setPowers, setRunField, setSex, setToolsOn, toolChoicesOf, type ToolChoices,
} from './setupModel';
import { extrasSummary, listProblems, problemTarget, withoutModelAsks, type ProblemTarget } from './startProblems';
import { WorldChoice, WorldRules } from './WorldSetup';

/** The setup being made, kept while the owner visits another screen (Settings, for a key) until a run starts. */
let draft: RunConfig | null = null;
/** The owner's own Tools switches in that setup (Ruling HU), kept with it. */
let draftChoices: ToolChoices = {};
/** The name of the run that setup was made from with "Run again with a change" (Task 8.0j), kept with it. */
let draftBasedOn: string | null = null;
/** Whether "Rules and extras" was open in that setup, kept with it. */
let draftExtrasOpen = false;

const reducedMotion = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Takes the owner to a Start reason's field (audit P1-1b): scrolls it to the middle of the view and gives it focus. The field
 * is the control itself, or the first one inside it (a group of checks, the goal).
 */
function focusField(field: string): void {
  const el = document.querySelector<HTMLElement>(`[data-field="${CSS.escape(field)}"]`);
  if (!el) return;
  const control = el.matches('input, select, textarea, button') ? el : el.querySelector<HTMLElement>('input:not([disabled]), select, textarea, button:not([disabled])');
  el.scrollIntoView({ block: 'center', behavior: reducedMotion() ? 'auto' : 'smooth' });
  (control ?? el).focus({ preventScroll: true });
}

/** New run holds a setup the owner changed and hasn't started: "Run again with a change" asks before replacing it (review M7). */
export const hasDraft = (): boolean => draft !== null;

/**
 * The new-run flow: the world, the agents and the run settings, with the cost always in view. `basedOn`: opened by "Run
 * again with a change" (spec §16.3), filled in with that run's setup and linked to it; the island seed is kept (Ruling GL).
 */
export function NewRun({ go, basedOn = null }: { go: Go; basedOn?: { config: RunConfig; name: string } | null }) {
  const [opened] = useState(() => {
    if (basedOn) { draft = basedOn.config; draftChoices = toolChoicesOf(basedOn.config); draftBasedOn = basedOn.name; }
    return { restored: draft !== null, basedOn: draft?.parent ? draftBasedOn : null };
  });
  const restored = opened.restored;
  const [config, setConfigState] = useState<RunConfig>(() => draft ?? initialSetup());
  const [toolChoices, setToolChoices] = useState<ToolChoices>(() => (draft ? draftChoices : {}));
  /** "Rules and extras" open (audit P1-1a): folded to start with, open for Custom, and opened by a Start reason inside it. */
  const [extrasOpen, setExtrasOpenState] = useState(() => (draft ? draftExtrasOpen || draft.world.startingPoint === 'custom' : false));
  const setExtrasOpen = (open: boolean): void => { draftExtrasOpen = open; setExtrasOpenState(open); };
  /** Each agent's model list error (audit P1-3), null once one loaded: a Start reason. */
  const [listErrors, setListErrors] = useState<Partial<Record<AgentId, string | null>>>({});
  /** A field to focus once the fold it is in has opened. */
  const pending = useRef<string | null>(null);
  const [parentName, setParentName] = useState<string | null>(opened.basedOn);
  const [keys, setKeys] = useState<Record<ProviderId, boolean> | null>(null);
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  /** The latest cost estimate (null while one is on its way): which agents' prices are unknown (final review C1). */
  const [estimate, setEstimate] = useState<Estimate | null>(null);
  const problems = useMemo(
    () => [
      ...withoutModelAsks(setupProblems(config), config, listErrors), ...keyProblems(config, keys), ...listProblems(config, listErrors),
      ...priceProblems(config, estimate?.unknownPrices ?? null, estimate?.pricesUnread === true),
    ],
    [config, keys, estimate, listErrors],
  );

  useEffect(() => {
    const field = pending.current;
    if (field === null || !extrasOpen) return;
    pending.current = null;
    focusField(field);
  }, [extrasOpen]);

  /** A Start reason pressed: its field, opening "Rules and extras" first when it is in there. */
  const goTo = (target: ProblemTarget): void => {
    if (target.fold && !extrasOpen) {
      pending.current = target.field;
      setExtrasOpen(true);
      return;
    }
    focusField(target.field);
  };
  /** Picking Custom opens the rules, which it is about; another starting point leaves the fold as the owner left it. */
  const changeWorld = (change: (c: RunConfig) => RunConfig): void => {
    const next = change(config);
    if (next.world.startingPoint === 'custom' && config.world.startingPoint !== 'custom') setExtrasOpen(true);
    setConfig(() => next);
  };

  const setConfig = (change: (c: RunConfig) => RunConfig): void => {
    setConfigState((c) => { const next = change(c); draft = next; return next; });
  };

  /** The owner switches tools on or off: the setup changes, and the switches are remembered as the owner's own (Ruling HU). */
  const switchTools = (names: string[], on: boolean): void => {
    const next = chooseTools(toolChoices, names, on);
    draftChoices = next;
    setToolChoices(next);
    setConfig((c) => setToolsOn(c, names, on));
  };

  useEffect(() => {
    let alive = true;
    api.keys.status().then((s) => { if (alive) setKeys(s); }).catch(() => { /* Start still checks keys in the main process */ });
    return () => { alive = false; };
  }, []);

  const start = async (): Promise<void> => {
    setStarting(true);
    setFailure(null);
    try {
      const r = await api.runs.start(config);
      if (r.ok && r.runId) {
        draft = null;
        draftChoices = {};
        draftBasedOn = null;
        draftExtrasOpen = false;
        go({ name: 'live', runId: r.runId });
      } else setFailure((r.errors ?? []).join(' ') || "The run didn't start. Try again.");
    } catch (e) {
      setFailure(errorText(e));
    } finally {
      setStarting(false);
    }
  };

  const startOver = (): void => {
    draft = null;
    draftChoices = {};
    draftBasedOn = null;
    setExtrasOpen(false);
    setConfigState(initialSetup());
    setToolChoices({});
    setParentName(null);
    setFailure(null);
  };

  return (
    <section className="new-run">
      <div className="page-head">
        <h2 className="page-title" tabIndex={-1}>New run</h2>
        {restored && <button type="button" className="btn btn--quiet" onClick={startOver}>Start over</button>}
      </div>
      {/* The setup framed as an experiment's (Task 8.5 fix round 1, Ruling KX); a run made from another says how instead. */}
      {!(parentName !== null && config.parent) && (
        <p className="page-lead">
          Set up the experiment: the island, its rules and the AI models that take part. Every agent gets the same island, tools
          and rules, unless you set something for one agent on purpose.
        </p>
      )}
      {parentName !== null && config.parent && (
        <p className="based-on" data-testid="based-on">
          Based on <strong>{parentName}</strong>: the same setup on the same island. Change what you want to test, then start.
          The two runs are kept as a pair, and each report compares them.
        </p>
      )}
      <div className="new-run__layout">
        <div className="new-run__steps">
          {/* The one required choice, the agents' models, comes right after the island (audit P1-1a); the optional rules fold away under them. */}
          <WorldChoice config={config} onChange={changeWorld} toolChoices={toolChoices} />
          <AgentsSetup
            config={config}
            keys={keys}
            onSettings={() => go({ name: 'settings' })}
            onAdd={() => setConfig(addAgent)}
            onRemove={(id) => setConfig((c) => removeAgent(c, id))}
            onProvider={(id, p) => setConfig((c) => setAgentProvider(c, id, p))}
            onModel={(id, m) => setConfig((c) => setAgentModel(c, id, m))}
            onName={(id, n) => setConfig((c) => setAgentName(c, id, n))}
            onPrompt={(id, p) => setConfig((c) => setAgentPrompt(c, id, p))}
            onMemory={(id, m) => setConfig((c) => setAgentField(c, id, 'onReset', m))}
            onSex={(id, sex) => setConfig((c) => setSex(c, id, sex))}
            onPowers={(id, powers) => setConfig((c) => setPowers(c, id, powers))}
            onAppearance={(id, look) => setConfig((c) => setAppearance(c, id, look))}
            onField={(k, v) => setConfig((c) => setRunField(c, k, v))}
            onSetup={setConfig}
            onModelsError={(id, error) => setListErrors((e) => (e[id] === error ? e : { ...e, [id]: error }))}
          />
          <section className="setup-section extras" aria-labelledby="extras-title" data-testid="extras">
            <details className="extras__fold" open={extrasOpen} onToggle={(e) => { if (e.currentTarget.open !== extrasOpen) setExtrasOpen(e.currentTarget.open); }}>
              <summary className="extras__summary">
                <span className="extras__head">
                  <svg className="extras__chevron" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                    <path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                  <span className="setup-section__title extras__title" id="extras-title">Rules and extras</span>
                  <span className="extras__optional">optional</span>
                </span>
                <span className="extras__now" data-testid="extras-summary">{extrasSummary(config, config.world.toolsOff.length)}</span>
              </summary>
              <div className="extras__body">
                <WorldRules config={config} onChange={setConfig} onTools={switchTools} />
              </div>
            </details>
          </section>
          {/* Sampling, seeds and slots for experiments (research audit R-C1, R-I9, R-I10): folded away, advanced. */}
          <ResearchSettings config={config} onChange={setConfig} />
        </div>
        <aside className="new-run__side">
          <EstimatePanel config={config} onEstimate={setEstimate} />
          {(config.goal || samePrompt(config)) && (
            <ul className="setup-summary" aria-label="This run">
              {config.goal && (
                <li data-testid="summary-goal"><span className="setup-summary__key">Goal:</span> {goalText(config.goal) || 'your own, not written yet'}</li>
              )}
              {samePrompt(config) && <li data-testid="same-prompt">Same prompt for every agent</li>}
            </ul>
          )}
          <div className="start">
            {problems.length > 0 && (
              <ul className="start__problems" data-testid="start-problems">
                {problems.map((p) => {
                  const target = problemTarget(p, config);
                  return (
                    <li key={p}>
                      {/* Each reason takes the owner to its field (audit P1-1b); one it can't place stays words. */}
                      {target ? <button type="button" className="link-button start__problem" onClick={() => goTo(target)}>{p}</button> : p}
                    </li>
                  );
                })}
              </ul>
            )}
            {failure && <p className="note note--error" role="alert">{failure}</p>}
            <button
              type="button" className="btn btn--primary start__button"
              disabled={problems.length > 0 || starting} onClick={() => void start()}
            >
              <BusyLabel busy={starting} idle="Start" working="Starting…" />
            </button>
          </div>
        </aside>
      </div>
    </section>
  );
}
