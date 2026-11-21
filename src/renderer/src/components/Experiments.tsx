import { useEffect, useId, useState } from 'react';
import type { RunConfig } from '../../../shared/config';
import type { RunMeta } from '../../../shared/events';
import type { RunComparison } from '../../../run/experiments';
import type { Go } from '../App';
import { api, errorText } from '../api';
import { canCompare, firstRunGone, inOrder, pairsOf, startedLabels, unchangedBlocked } from '../experiments';
import { linksTo } from '../../../shared/example';
import { hasDraft } from '../screens/NewRun';
import { BusyLabel } from './BusyLabel';
import { ComparePanel } from './ComparePanel';
import { ConfirmDialog } from './ConfirmDialog';
import { EstimatePanel } from './EstimatePanel';

/**
 * A run as a list names it: "Kind island · Started 13 Nov, 10:32" (a "Run again" keeps the name), to the second where two
 * runs of one name started in the same minute (review M3).
 */
const runLabel = (r: RunMeta, started: ReadonlyMap<string, string>): string => [r.name, started.get(r.id)].filter(Boolean).join(' · ');

/**
 * "Run again unchanged" (spec §16.3, Ruling GL): the same setup starts at once, after the usual cost estimate and a yes.
 * A start the main process refuses says why here. A setup that can't start unchanged (`unchangedBlocked`: its meeting
 * place is gone, Task TR) says so instead, and its button opens it in New run, as "Run again with a change" does (`withChange`).
 */
function RunAgainDialog({ config, name, go, onClose, withChange }: {
  config: RunConfig; name: string; go: Go; onClose: () => void; withChange: () => void;
}) {
  const [starting, setStarting] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const start = async (): Promise<void> => {
    setStarting(true); setFailure(null);
    try {
      const r = await api.runs.start(config);
      if (r.ok && r.runId) { go({ name: 'live', runId: r.runId }); return; }
      setFailure((r.errors ?? []).join(' ') || "The run didn't start. Try again.");
    } catch (e) {
      setFailure(errorText(e));
    }
    setStarting(false);
  };
  const blocked = unchangedBlocked(config);
  if (blocked) {
    return (
      <ConfirmDialog title="This run can’t start unchanged" confirmLabel="Run again with a change" cancelLabel="Cancel" onConfirm={withChange} onCancel={onClose}>
        <p className="note note--warn" role="alert">{blocked}</p>
      </ConfirmDialog>
    );
  }
  return (
    <ConfirmDialog
      title="Run it again unchanged?" confirmLabel="Start" working="Starting…" cancelLabel="Cancel" busy={starting}
      onConfirm={() => { void start(); }} onCancel={onClose}
    >
      <p>The same setup as <strong>{name}</strong>, on the same island. Any difference between the two runs is chance.</p>
      <EstimatePanel config={config} />
      {failure && <p className="note note--error" role="alert">{failure}</p>}
    </ConfirmDialog>
  );
}

/**
 * The report's Experiments (spec §16.3-§16.4): "Run again with a change" and "Run again unchanged", "Compare with…" any
 * other ended run, and the list of this run's pairs, each opening the comparison. `runs`: the run list, null while it loads.
 */
export function ExperimentsSection({ runId, name, ended, runs, go }: { runId: string; name: string; ended: boolean; runs: RunMeta[] | null; go: Go }) {
  const pickId = useId();
  const [busy, setBusy] = useState<'change' | 'unchanged' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [unchanged, setUnchanged] = useState<RunConfig | null>(null);
  /** "Run again with a change" while New run holds a setup not started yet (review M7): this run's setup, waiting for a yes. */
  const [replacing, setReplacing] = useState<RunConfig | null>(null);
  const [picked, setPicked] = useState('');
  const me = runs?.find((r) => r.id === runId);
  const others = (runs ?? []).filter((r) => r.id !== runId && canCompare(r));
  const other = others.find((r) => r.id === picked);
  const pairs = runs ? pairsOf(runs, runId) : [];
  const started = startedLabels(runs ?? []);

  const again = async (kind: 'change' | 'unchanged'): Promise<void> => {
    setBusy(kind); setProblem(null);
    try {
      const config = await api.runs.setupFrom(runId);
      if (kind === 'change' && !hasDraft()) { go({ name: 'new', basedOn: { config, name } }); return; }
      if (kind === 'change') setReplacing(config);
      else setUnchanged(config);
    } catch (e) {
      setProblem(`This run's setup couldn't be read. ${errorText(e)}`);
    }
    setBusy(null);
  };
  const compareWith = (r: RunMeta): void => {
    if (!me) return;
    const [a, b] = inOrder(me, r);
    go({ name: 'compare', a: a.id, b: b.id });
  };

  return (
    <section aria-labelledby="experiments-title" className="report__section experiments">
      <h3 id="experiments-title" className="section-title">Experiments</h3>
      <p className="chart-note experiments__note">
        Run the same setup again, on the same island, to see how much is chance; or change one thing, such as a word in a prompt,
        and see what it does. The two runs are kept as a pair.
      </p>
      <div className="experiments__actions">
        <button type="button" className="btn" disabled={busy !== null} onClick={() => { void again('change'); }}>
          <BusyLabel busy={busy === 'change'} idle="Run again with a change" working="Opening…" />
        </button>
        <button type="button" className="btn" disabled={busy !== null} onClick={() => { void again('unchanged'); }}>
          <BusyLabel busy={busy === 'unchanged'} idle="Run again unchanged" working="Opening…" />
        </button>
      </div>
      {problem && <p className="note note--error" role="alert">{problem}</p>}

      <div className="experiments__compare">
        {!ended || (runs !== null && others.length === 0) ? (
          <>
            <p className="label">Compare with…</p>
            <p className="help">
              {!ended ? 'You can compare this run with another once it has ended.' : 'There’s no other finished or stopped run to compare it with yet.'}
            </p>
          </>
        ) : (
          <div className="experiments__pick">
            <label className="label experiments__pick-label" htmlFor={pickId}>Compare with…</label>
            <select id={pickId} className="input experiments__select" value={picked} disabled={runs === null} onChange={(e) => setPicked(e.target.value)}>
              <option value="">Choose a run…</option>
              {others.map((r) => <option key={r.id} value={r.id}>{runLabel(r, started)}</option>)}
            </select>
            <button type="button" className="btn" disabled={!other || !me} onClick={() => { if (other) compareWith(other); }}>Compare</button>
          </div>
        )}
      </div>

      {pairs.length > 0 && (
        <>
          <h4 className="panel-title">Pairs with this run</h4>
          <ul className="pairs-list" data-testid="pairs">
            {pairs.map((p) => (
              <li key={`${p.first.id}|${p.second.id}`} className="pairs-list__item">
                <span className="pairs-list__runs">
                  <span className="pairs-list__run">{p.first.id === runId ? 'This run' : runLabel(p.first, started)}</span>
                  <span aria-hidden="true"> → </span><span className="sr-only"> then </span>
                  <span className="pairs-list__run">{p.second.id === runId ? 'this run' : runLabel(p.second, started)}</span>
                </span>
                <span className="pairs-list__kind">{p.changed ? 'with a change' : 'unchanged'}</span>
                {canCompare(p.first) && canCompare(p.second)
                  ? <button type="button" className="btn btn--small btn--quiet" onClick={() => go({ name: 'compare', a: p.first.id, b: p.second.id })}>Compare<span className="sr-only"> this pair</span></button>
                  : <span className="pairs-list__kind">still going</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {unchanged && (
        <RunAgainDialog
          config={unchanged} name={name} go={go} onClose={() => setUnchanged(null)}
          withChange={() => { setUnchanged(null); void again('change'); }}
        />
      )}
      {replacing && (
        <ConfirmDialog
          title="Replace the setup you were making?" confirmLabel="Replace it" cancelLabel="Keep mine"
          onConfirm={() => go({ name: 'new', basedOn: { config: replacing, name } })} onCancel={() => setReplacing(null)}
        >
          <p>New run still holds a setup you haven&apos;t started. Running <strong>{name}</strong> again with a change puts its setup in that one&apos;s place.</p>
        </ConfirmDialog>
      )}
    </section>
  );
}

/**
 * A linked run's "Compared with" (spec §16.3: a pair's report opens with the comparison already shown): this run against
 * the one it was made from, once both have ended; when that one isn't listed, whether it was deleted or can't be opened. `refresh` changes
 * with each tick the owner saves on this report, and the comparison is read again (Ruling JX: it never goes stale).
 */
export function ComparedWith({ runId, ended, runs, refresh = 0 }: { runId: string; ended: boolean; runs: RunMeta[]; refresh?: number }) {
  const me = runs.find((r) => r.id === runId);
  const link = me?.parent ?? null;
  // Only the very run it was made from (review M6): never a later example run, which has the same id.
  const first = link ? runs.find((r) => linksTo(link, r)) : undefined;
  const ready = ended && first !== undefined && canCompare(first);
  const [comparison, setComparison] = useState<RunComparison | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  /** The run folders that can't be opened, read only when the first run isn't listed (review N5). */
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const missing = link !== null && first === undefined;

  useEffect(() => {
    if (!missing) return undefined;
    let alive = true;
    api.runs.unreadable().then((u) => { if (alive) setUnreadable(u); }, () => { /* said as deleted */ });
    return () => { alive = false; };
  }, [missing]);

  useEffect(() => {
    if (!ready || !link) return undefined;
    let alive = true;
    api.runs.compare(link.runId, runId).then(
      (c) => { if (alive) { setComparison(c); setFailure(null); } },
      (e) => { if (alive) setFailure(errorText(e)); },
    );
    return () => { alive = false; };
  }, [ready, link?.runId, runId, refresh]);

  if (!link) return null;
  return (
    <section aria-labelledby="compared-title" className="report__section compared-with" data-testid="compared-with">
      <h3 id="compared-title" className="section-title">Compared with {first ? first.name : 'the first run'}</h3>
      {!first ? (
        <p className="chart-note">{firstRunGone(link.runId, unreadable)}</p>
      ) : (
        <>
          <p className="chart-note compared-with__note">
            This run was made from it with “Run again”, {link.changed ? 'with a change.' : 'unchanged, so any difference between them is chance.'} A is the
            first run, B this one.
          </p>
          {!ready && <p className="chart-note">You can compare them once both have ended.</p>}
          {failure && <p className="note note--error" role="alert">They can&apos;t be compared. {failure}</p>}
          {comparison && <ComparePanel comparison={comparison} level={4} roles={{ a: 'the first run', b: 'this run' }} />}
        </>
      )}
    </section>
  );
}
