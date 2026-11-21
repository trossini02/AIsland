import { useEffect, useState } from 'react';
import type { RunComparison } from '../../../run/experiments';
import type { Go } from '../App';
import { api, errorText } from '../api';
import { ComparePanel } from '../components/ComparePanel';

/** Any two saved runs side by side (spec §16.4, Ruling GM): reached from the run list's Compare or a report's "Compare with…". */
export function Compare({ a, b, go }: { a: string; b: string; go: Go }) {
  const [comparison, setComparison] = useState<RunComparison | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.runs.compare(a, b).then((c) => { if (alive) setComparison(c); }, (e) => { if (alive) setFailure(errorText(e)); });
    return () => { alive = false; };
  }, [a, b]);

  return (
    <section className="compare-screen" data-testid="compare-screen" aria-busy={comparison === null && failure === null}>
      <div className="page-head">
        <h2 className="page-title" tabIndex={-1}>Compare two runs</h2>
        <button type="button" className="btn" onClick={() => go({ name: 'home' })}>Back to runs</button>
      </div>
      {failure && <p className="note note--error" role="alert">These runs can&apos;t be compared. {failure}</p>}
      {comparison && <ComparePanel comparison={comparison} level={3} onOpen={(runId) => go({ name: 'report', runId })} />}
    </section>
  );
}
