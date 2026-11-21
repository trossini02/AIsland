import { useState } from 'react';
import { api, errorText } from '../api';
import { exportButtonText, exportedText } from '../analysisExport';

/**
 * "Export for analysis" on the Runs screen (Line A2): the ticked runs, or every run that has ended, as one folder of
 * long-form CSVs with a codebook (docs/data-codebook.md), beside the runs folder. Says where it went, with "Show folder".
 */
export function AnalysisExport({ ticked }: { ticked: readonly string[] }) {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ folder: string; runs: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = async (): Promise<void> => {
    setBusy(true); setProblem(null);
    try { setDone(await api.analysis.exportRuns(ticked.length > 0 ? [...ticked] : null)); } catch (e) { setProblem(errorText(e)); } finally { setBusy(false); }
  };
  const show = async (): Promise<void> => {
    try { await api.analysis.showFolder(); } catch (e) { setProblem(errorText(e)); }
  };
  return (
    <div className="compare-bar" data-testid="analysis-export">
      {/* What it writes, before it is pressed (audit U-I9); the result goes on a line of its own under the button. */}
      <p className="compare-bar__hint">Long-form CSV tables, with a codebook of every column.</p>
      <button type="button" className="btn btn--small" disabled={busy} onClick={() => { void run(); }}>{busy ? 'Exporting…' : exportButtonText(ticked.length)}</button>
      {done && (
        <p className="export__result note note--ok" role="status">
          {exportedText(done.runs)} <code className="export__folder" data-testid="analysis-folder">{done.folder}</code>{' '}
          <button type="button" className="btn btn--small btn--quiet" onClick={() => { void show(); }}>Show folder</button>
        </p>
      )}
      {problem && <p className="note note--error" role="alert">{problem}</p>}
    </div>
  );
}
