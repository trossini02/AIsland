import { Fragment, useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { NO_SAVE_POINT } from '../../../shared/config';
import type { RunMeta } from '../../../shared/events';
import type { UnreadableRun } from '../../../shared/ipc';
import type { LiveState } from '../../../shared/live';
import type { Go } from '../App';
import { api, errorText } from '../api';
import { AgentDots } from '../components/AgentDots';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { IslandMark } from '../components/IslandMark';
import { IslandTime } from '../components/IslandTime';
import { StatusChip } from '../components/StatusChip';
import { Welcome } from '../components/Welcome';
import { canCompare, inOrder, startedLabels, tickHint } from '../experiments';
import { AnalysisExport } from '../components/AnalysisExport';
import { costText, formatUsd } from '../format';
import { activeAfter, typedName } from './homeModel';

const EMPTY = 'No runs yet. Each run you start is listed here, with its report.';
/**
 * What the app is, for whom, with one hard fact (Task 8.5, Taste: name the category on the first screen). Under the title on
 * every visit: the run list is the app's first screen.
 */
const LEAD = 'A lab for studying how AI models behave together. Each run gives one to ten agents the same island, tools and rules, and keeps every decision they make.';
const INTERRUPTED = 'This run was interrupted. Resume?';
/** The example run's group (U-C2): what it is, and that it is the app's, not the owner's. */
const EXAMPLE_NOTE = 'Comes with AIsland: a whole report and replay to open before your first run. Read-only, and left out of exports unless ticked.';
/** A run folder whose files can't be read (final review, Ruling KK item 6): listed by its folder name, with nothing to open. */
const CANT_OPEN = "This run can't be opened";

/** A run name's longest (validateRunConfig, and main's rename). */
const NAME_MAX = 60;

const isInterrupted = (r: RunMeta): boolean => r.status === 'paused' && r.pauseReason === 'crash_resume';
const canOpenLive = (r: RunMeta): boolean => r.status === 'running' || r.status === 'paused';

/** Copies the live numbers of the active run onto its row. */
function withLive(r: RunMeta, s: LiveState): RunMeta {
  return {
    ...r, status: s.status, pauseReason: s.pauseReason, pauseMessage: s.pauseMessage, simSeconds: s.simSeconds,
    clockLabel: s.clockLabel, costUsd: s.costUsd, spendingLimitUsd: s.spendingLimitUsd, costUnknown: s.costUnknown,
  };
}

interface Failure { runId: string; from: 'banner' | 'row'; message: string }

/** The run list: every island, where it is in its day, what it cost, and what you can do with it. */
export function Home({ go }: { go: Go }) {
  const [runs, setRuns] = useState<RunMeta[] | null>(null);
  /** The folders in the runs folder that can't be opened, by name, with the reason why (bug check N7). */
  const [unreadable, setUnreadable] = useState<UnreadableRun[]>([]);
  /** A run with no save point the owner chose to stop (bug check N1): the confirm is open while set. */
  const [stopping, setStopping] = useState<string | null>(null);
  const [stopBusy, setStopBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [resuming, setResuming] = useState<string | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  /** The open run (the controller's): it can't be renamed or deleted until it stops (audit P1-6). */
  const [active, setActive] = useState<string | null>(null);
  /** The run whose name is being edited (audit P1-6), or null. */
  const [renaming, setRenaming] = useState<string | null>(null);
  /**
   * The run (or unreadable folder) the owner asked to delete: the confirm is open while set (audit P1-6). `opener` is its
   * Delete button, which gets focus back when the run stays (Keep it, Escape, or a delete that failed).
   */
  const [deleting, setDeleting] = useState<{ id: string; name: string; opener: HTMLElement | null } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  /** The runs ticked to compare (Task 8.0j): only finished or stopped ones can be (Ruling IQ). */
  const [ticked, setTicked] = useState<string[]>([]);
  /** The example run that comes with the app (U-C2), listed apart from the owner's own runs; null when there is none. */
  const [example, setExample] = useState<RunMeta | null>(null);
  const known = useRef<Set<string>>(new Set());
  /** The first-run welcome (Task 8.1): shown until "Got it"; null until the settings are read, so it never flashes. */
  const [welcome, setWelcome] = useState<boolean | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let alive = true;
    api.settings.get().then((s) => { if (alive) setWelcome(!s.welcomeSeen); }, () => { if (alive) setWelcome(false); });
    return () => { alive = false; };
  }, []);
  const dismissWelcome = async (): Promise<void> => {
    await api.settings.set({ welcomeSeen: true });
    setWelcome(false);
    titleRef.current?.focus();                                       // the button that had focus is gone
  };
  const openExample = example ? (): void => go({ name: 'report', runId: example.id }) : undefined;
  const welcomePanel = welcome ? (
    <Welcome
      onSettings={() => go({ name: 'settings' })} onDismiss={dismissWelcome}
      onNewRun={runs !== null && runs.length > 0 ? () => go({ name: 'new' }) : undefined}
      onExample={openExample}
    />
  ) : null;

  const load = useCallback(async () => {
    try {
      const [{ runs: list, unreadable: broken, example: shipped }, open] = await Promise.all([
        api.runs.overview(),                                                     // one read of the runs folder (re-review N8)
        api.runs.active().catch(() => null),
      ]);
      known.current = new Set(list.map((r) => r.id));
      setActive(open);
      setRuns(list);
      setUnreadable(broken);
      setExample(shipped ?? null);
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // The active run pushes its live state; its row follows along. A run we haven't listed yet means a reload.
  useEffect(() => api.on('live', (s) => {
    if (!known.current.has(s.runId)) { void load(); return; }
    setActive((a) => activeAfter(a, s));                              // a run that ended is open no more (review M1)
    setRuns((list) => list?.map((r) => (r.id === s.runId ? withLive(r, s) : r)) ?? list);
  }), [load]);

  const resume = async (runId: string, from: Failure['from']): Promise<void> => {
    setResuming(runId);
    setFailure(null);
    try {
      await api.runs.resume(runId);
      go({ name: 'live', runId });
    } catch (e) {
      setFailure({ runId, from, message: errorText(e) });
      setResuming(null);
    }
  };

  /** Stops a run that can't go on (bug check N1): it has a log but no save point, so Resume can never take it further. */
  const stopStuck = async (runId: string): Promise<void> => {
    setStopBusy(true);
    try {
      await api.runs.stop(runId);
      setFailure(null);
      await load();
    } catch (e) {
      setFailure((f) => (f ? { ...f, message: errorText(e) } : f));
    } finally {
      setStopBusy(false);
      setStopping(null);
    }
  };
  /** Beside a resume that failed because there is no save point: the way to end the run instead. */
  const stopOffer = (f: Failure | null): ReactNode => (f?.message === NO_SAVE_POINT ? (
    <button type="button" className="btn btn--small" onClick={() => setStopping(f.runId)}>Stop this run</button>
  ) : null);
  const stopDialog = stopping && (
    <ConfirmDialog
      title="Stop this run?" confirmLabel="Stop run" cancelLabel="Keep it" danger busy={stopBusy} working="Stopping…"
      onConfirm={() => { void stopStuck(stopping); }} onCancel={() => setStopping(null)}
    >
      <p>It has no saved point, so it can&apos;t go on. Stopping it keeps its report, with everything its log has.</p>
    </ConfirmDialog>
  );

  /** Renames a run (audit P1-6); the error in plain words, or null once it is done. */
  const rename = async (runId: string, name: string): Promise<string | null> => {
    try {
      await api.runs.rename(runId, name);
      setRenaming(null);
      await load();
      return null;
    } catch (e) {
      return errorText(e);
    }
  };

  /**
   * Focus back on the Delete button that opened the dialog, once the dialog has gone (review I1): the dialog leaves that to
   * its opener. The page's title takes it if the button went meanwhile.
   */
  const giveFocusBack = (opener: HTMLElement | null): void => {
    requestAnimationFrame(() => { if (opener?.isConnected) opener.focus(); else titleRef.current?.focus(); });
  };
  /**
   * Moves the run's folder to the bin (audit P1-6). Its row goes, so focus goes to the page's title. One that couldn't go
   * says why under its row, and its Delete button has focus again (review I1, I4).
   */
  const remove = async (target: NonNullable<typeof deleting>): Promise<void> => {
    const runId = target.id;
    setDeleteBusy(true);
    try {
      await api.runs.delete(runId);
      setFailure(null);
      setTicked((t) => t.filter((x) => x !== runId));
      setDeleting(null);
      await load();
      titleRef.current?.focus();
    } catch (e) {
      // After an await React batches late: flush now, so the dialog is closed before focus goes back to its opener.
      flushSync(() => { setFailure({ runId, from: 'row', message: errorText(e) }); setDeleting(null); });
      giveFocusBack(target.opener);
    } finally {
      setDeleteBusy(false);
    }
  };
  const keep = (): void => {
    const opener = deleting?.opener ?? null;
    setDeleting(null);
    giveFocusBack(opener);
  };
  const deleteDialog = deleting && (
    <ConfirmDialog
      title="Delete this run?" confirmLabel="Delete run" cancelLabel="Keep it" danger busy={deleteBusy} working="Deleting…"
      onConfirm={() => { void remove(deleting); }} onCancel={keep}
    >
      <p>
        <strong>{deleting.name}</strong> goes to your computer&apos;s bin, with its report, notebooks and replay. You can bring
        it back from the bin until you empty it.
      </p>
    </ConfirmDialog>
  );

  if (loadError) {
    return (
      <section>
        <PageHead go={go} showNew={false} titleRef={titleRef} />
        {welcomePanel}
        <p className="note note--error" role="alert">Couldn&apos;t read your runs. {loadError}</p>
        <button type="button" className="btn" onClick={() => void load()}>Try again</button>
      </section>
    );
  }

  // Both the run list and the settings first (review minor 5): a welcome read late would push the list down as it came.
  if (runs === null || welcome === null) return <section aria-busy="true"><PageHead go={go} showNew={false} titleRef={titleRef} /></section>;

  // The example run (U-C2) is shown in its own group, read-only; it can be ticked like an ended run of the owner's.
  const exampleRows = (tickable: boolean) => example && (
    <tbody className="runs__example" data-testid="example-run">
      <tr className="runs__group">
        <th scope="rowgroup" colSpan={6}>
          <span className="runs__group-title">Example run</span>
          <span className="runs__group-note">{EXAMPLE_NOTE}</span>
        </th>
      </tr>
      <RunRow
        run={example} go={go} resuming={resuming} example editable={false}
        renaming={false} onRenameStart={() => {}} onRenameEnd={() => {}} onRename={async () => null} onDelete={() => {}}
        failure={null} stopOffer={null} onResume={() => {}} started={exampleStarted(example)}
        ticked={tickable ? ticked.includes(example.id) : null} onTick={(on) => setTicked((t) => (on ? [...t, example.id] : t.filter((x) => x !== example.id)))}
      />
    </tbody>
  );

  if (runs.length === 0 && unreadable.length === 0) {
    return (
      <section>
        <PageHead go={go} showNew={false} titleRef={titleRef} />
        {welcomePanel}
        {/* With the example run under it, the empty list is one compact row, so the first visit still fits the window (Ruling KX). */}
        <div className={`empty${openExample ? ' empty--compact' : ''}`}>
          {!openExample && <IslandMark size={4} className="empty__art" />}
          <div className="empty__words">
            <p className="empty__text">{EMPTY}</p>
            {/* Said once on the first screen (review M4): the welcome says it while it shows. */}
            {openExample && !welcome && (
              <p className="empty__example">No key yet? <button type="button" className="link-button" onClick={openExample}>Open the example run</button></p>
            )}
          </div>
          <button type="button" className="btn btn--primary" onClick={() => go({ name: 'new' })}>New run</button>
        </div>
        {example && <table className="runs runs--example-only"><RunHead />{exampleRows(false)}</table>}
      </section>
    );
  }

  const interrupted = runs.find(isInterrupted);
  // A run ticked and then resumed, or gone from the list, no longer counts. The example run counts as an ended run here,
  // but never in "every ended run": an export with nothing ticked leaves it out (main's exportForAnalysis).
  const ownComparable = runs.filter(canCompare);
  const comparable = example ? [...ownComparable, example] : ownComparable;
  const chosen = comparable.filter((r) => ticked.includes(r.id));
  // Each start line, to the second where two runs of one name started in the same minute (review M3).
  const started = startedLabels(runs);
  const tick = (id: string, on: boolean): void => setTicked((t) => (on ? [...t, id] : t.filter((x) => x !== id)));
  const compare = (): void => {
    const [a, b] = inOrder(chosen[0], chosen[1]);
    go({ name: 'compare', a: a.id, b: b.id });
  };
  return (
    <section>
      <PageHead go={go} showNew titleRef={titleRef} />
      {welcomePanel}
      {interrupted && (
        <div className="banner" data-testid="interrupted-banner">
          <svg className="banner__icon" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <circle cx="10" cy="10" r="8.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <path d="M7.75 6.5v7M12.25 6.5v7" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
          </svg>
          <div className="banner__body">
            <p className="banner__title">{INTERRUPTED}</p>
            <p className="banner__text"><strong>{interrupted.name}</strong>: {interrupted.pauseMessage}</p>
            {failure?.from === 'banner' && <p className="note note--error" role="alert">{failure.message}</p>}
            {failure?.from === 'banner' && stopOffer(failure)}
          </div>
          <button
            type="button" className="btn btn--primary" disabled={resuming !== null}
            onClick={() => void resume(interrupted.id, 'banner')}
          >
            Resume
          </button>
        </div>
      )}
      {comparable.length >= 2 && (
        <div className="compare-bar">
          <p className="compare-bar__hint" role="status" data-testid="compare-hint">{tickHint(chosen.length)}</p>
          <button type="button" className="btn btn--small" disabled={chosen.length !== 2} onClick={compare}>Compare</button>
        </div>
      )}
      {(ownComparable.length > 0 || chosen.length > 0) && <AnalysisExport ticked={chosen.map((r) => r.id)} />}
      <table className="runs">
        <RunHead />
        <tbody>
          {runs.map((r) => (
            <RunRow
              key={r.id} run={r} go={go} resuming={resuming}
              // The open run is the controller's: renamed or deleted only once it stops (audit P1-6).
              editable={r.status !== 'running' && r.id !== active}
              renaming={renaming === r.id} onRenameStart={() => setRenaming(r.id)} onRenameEnd={() => setRenaming(null)}
              onRename={(name) => rename(r.id, name)} onDelete={(opener) => setDeleting({ id: r.id, name: r.name, opener })}
              failure={failure?.from === 'row' && failure.runId === r.id ? failure.message : null}
              stopOffer={failure?.from === 'row' && failure.runId === r.id ? stopOffer(failure) : null}
              onResume={() => void resume(r.id, 'row')}
              started={started.get(r.id) ?? ''}
              // A tick box only where there are two ended runs to compare (review M8): one alone would do nothing.
              ticked={comparable.length >= 2 && canCompare(r) ? chosen.some((c) => c.id === r.id) : null} onTick={(on) => tick(r.id, on)}
            />
          ))}
          {unreadable.map(({ folder, reason }) => {
            // A delete that failed says why under the row, as a run's row does (review I4).
            const failed = failure?.from === 'row' && failure.runId === folder ? failure.message : null;
            return (
              <Fragment key={folder}>
                <tr data-testid="unreadable-run" className={failed ? 'has-failure' : undefined}>
                  <td className="runs__tick" />
                  <td className="run"><span className="run__name">{folder}</span></td>
                  <td className="status" colSpan={3}><span className="status__note">{CANT_OPEN}. {reason}</span></td>
                  <td className="actions">
                    <div className="actions__row">
                      <button
                        type="button" className="btn btn--small btn--quiet" aria-label={`Delete ${folder}`}
                        onClick={(e) => setDeleting({ id: folder, name: folder, opener: e.currentTarget })}
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
                {failed && <FailureRow message={failed} />}
              </Fragment>
            );
          })}
        </tbody>
        {exampleRows(comparable.length >= 2)}
      </table>
      {stopDialog}
      {deleteDialog}
    </section>
  );
}

/** The run table's column heads, for the owner's runs and the example run alike. */
function RunHead() {
  return (
    <thead>
      <tr>
        <th scope="col" className="runs__tick"><span className="sr-only">Compare</span></th>
        <th scope="col">Run</th>
        <th scope="col">Status</th>
        <th scope="col">Island time</th>
        <th scope="col" className="num">Cost</th>
        <th scope="col"><span className="sr-only">Actions</span></th>
      </tr>
    </thead>
  );
}

/** When the example run was recorded, as a run's start line reads ("Recorded 19 Nov, 10:07"). */
const exampleStarted = (r: RunMeta): string => (startedLabels([r]).get(r.id) ?? '').replace(/^Started/, 'Recorded');

function PageHead({ go, showNew, titleRef }: { go: Go; showNew: boolean; titleRef: RefObject<HTMLHeadingElement | null> }) {
  return (
    <>
      <div className="page-head">
        <h2 className="page-title" tabIndex={-1} ref={titleRef}>Runs</h2>
        {showNew && <button type="button" className="btn btn--primary" onClick={() => go({ name: 'new' })}>New run</button>}
      </div>
      <p className="page-lead">{LEAD}</p>
    </>
  );
}

function RunRow({
  run, go, resuming, failure, stopOffer, onResume, started, ticked, onTick, editable, renaming, onRenameStart, onRenameEnd, onRename, onDelete, example = false,
}: {
  run: RunMeta; go: Go; resuming: string | null; failure: string | null; onResume: () => void;
  /** The example run (U-C2): its state reads "Example", and only its report opens. */
  example?: boolean;
  /** Not the open run: it can be renamed and deleted (audit P1-6). */
  editable: boolean;
  /** Its name is being edited in place. */
  renaming: boolean; onRenameStart: () => void; onRenameEnd: () => void;
  /** Saves a new name: the error in plain words, or null once it is done. */
  onRename: (name: string) => Promise<string | null>;
  /** Delete pressed: gets the button, which has focus again if the run stays. */
  onDelete: (opener: HTMLElement) => void;
  /** Beside a failure: the way to stop a run that can't go on (bug check N1), or null. */
  stopOffer: ReactNode;
  /** "Started 13 Nov, 10:32", to the second when another run of its name started in the same minute. */
  started: string;
  /** Ticked to compare (Task 8.0j); null for a run that hasn't ended, which can't be. */
  ticked: boolean | null; onTick: (on: boolean) => void;
}) {
  const note = run.status !== 'paused' ? null : isInterrupted(run) ? 'Interrupted' : run.pauseMessage;
  const renameRef = useRef<HTMLButtonElement>(null);
  /**
   * Rename gets focus back once the name box goes, whether it saved or was let go: once the row is drawn without the box,
   * and only when focus went with the box (to the page), never taking it from a control the owner moved to.
   */
  const edits = (
    <>
      <button
        type="button" ref={renameRef} className="btn btn--small btn--quiet" aria-label={`Rename ${run.name}`}
        aria-expanded={renaming} disabled={renaming} onClick={onRenameStart}
      >
        Rename
      </button>
      <button type="button" className="btn btn--small btn--quiet" aria-label={`Delete ${run.name}`} onClick={(e) => onDelete(e.currentTarget)}>Delete</button>
    </>
  );
  const wasRenaming = useRef(false);
  useEffect(() => {
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (wasRenaming.current && !renaming && lost) renameRef.current?.focus();
    wasRenaming.current = renaming;
  }, [renaming]);
  return (
    <>
      <tr className={failure ? 'has-failure' : undefined}>
        <td className="runs__tick">
          {ticked !== null && (
            <input
              type="checkbox" className="runs__check" checked={ticked} aria-label={`Compare ${run.name}, ${started.replace(/^Started/, 'started')}`}
              onChange={(e) => onTick(e.target.checked)}
            />
          )}
        </td>
        <td className="run">
          {renaming ? <RenameField name={run.name} onSave={onRename} onCancel={onRenameEnd} /> : <span className="run__name">{run.name}</span>}
          <span className="run__meta">
            <AgentDots agents={run.agents} />
            <span>{started}</span>
          </span>
        </td>
        <td className="status">
          {example ? <span className="chip chip--finished" data-testid="example-chip">Example</span> : <StatusChip status={run.status} />}
          {note && <span className="status__note">{note}</span>}
        </td>
        <td><IslandTime label={run.clockLabel} /></td>
        <td className="num">
          <span className="cost">{costText(run.costUsd, (run.costUnknown ?? []).length > 0)}</span>
          <span className="cost__limit">{run.spendingLimitUsd === null ? 'no limit' : `limit ${formatUsd(run.spendingLimitUsd)}`}</span>
        </td>
        <td className="actions">
          <div className="actions__row">
            {canOpenLive(run) && (
              <button type="button" className="btn btn--small" onClick={() => go({ name: 'live', runId: run.id })}>Open live</button>
            )}
            {run.status === 'paused' && (
              <button type="button" className="btn btn--small" disabled={resuming !== null} onClick={onResume}>Resume</button>
            )}
            {/* Named with its run (audit P12), as Rename and Delete are. */}
            <button type="button" className="btn btn--small btn--quiet" aria-label={`Report for ${run.name}`} onClick={() => go({ name: 'report', runId: run.id })}>Report</button>
            {editable && !canOpenLive(run) && edits}
          </div>
          {/* A paused run already has three actions: Rename and Delete go on a line of their own under them. */}
          {editable && canOpenLive(run) && <div className="actions__row actions__row--more">{edits}</div>}
        </td>
      </tr>
      {failure && <FailureRow message={failure}>{stopOffer}</FailureRow>}
    </>
  );
}

/** Under a row: what went wrong with it, in plain words, read out at once. */
function FailureRow({ message, children }: { message: string; children?: ReactNode }) {
  return (
    <tr className="failure-row">
      <td colSpan={6}><p className="note note--error" role="alert">{message}</p>{children}</td>
    </tr>
  );
}

/**
 * A run's name, edited in place (audit P1-6): the box takes focus with the name selected, Enter (or Save) saves it, Escape
 * (or Cancel) lets it go. At most 60 characters, with a counter; a refusal from the app shows under the box.
 */
function RenameField({ name, onSave, onCancel }: { name: string; onSave: (name: string) => Promise<string | null>; onCancel: () => void }) {
  const [text, setText] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const ids = { input: useId(), count: useId(), error: useId() };
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    if (text.trim() === '') { setError('Give the run a name.'); return; }
    if (text.trim() === name) { onCancel(); return; }
    setBusy(true);
    const failed = await onSave(text);
    setBusy(false);
    setError(failed);
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
  };
  return (
    <form className="rename" onSubmit={(e) => void save(e)}>
      <label className="sr-only" htmlFor={ids.input}>New name for {name}</label>
      <input
        id={ids.input} ref={input} className="input rename__input" value={text} maxLength={NAME_MAX} autoComplete="off" spellCheck={false}
        aria-invalid={error ? true : undefined} aria-describedby={`${ids.count}${error ? ` ${ids.error}` : ''}`}
        onChange={(e) => { setText(typedName(e.target.value)); setError(null); }} onKeyDown={onKey}
      />
      <button type="submit" className="btn btn--small btn--primary" disabled={busy}>Save</button>
      <button type="button" className="btn btn--small btn--quiet" disabled={busy} onClick={onCancel}>Cancel</button>
      <p className="counter" id={ids.count}>{text.length} / {NAME_MAX}</p>
      {error && <p className="note note--error" id={ids.error} role="alert">{error}</p>}
    </form>
  );
}
