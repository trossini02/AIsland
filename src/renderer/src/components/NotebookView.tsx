import type { NotebookEntry } from '../../../shared/report';
import { formatSpan } from '../timeline';

const LATEST = 5;

/** The agent's notebook, in full. It's private to the agents; the human researcher reads it here. */
export function NotebookView({ entries, final, name, id }: { entries: NotebookEntry[]; final: string; name: string; id: string }) {
  const latest = entries.slice(-LATEST).reverse();
  return (
    <section className="notebook" data-testid="notebook" aria-labelledby={`nb-${id}`}>
      <h4 id={`nb-${id}`} className="panel-title">{name}&apos;s notebook</h4>
      <p className="chart-note">Private to the agents. You&apos;re the only one who reads it.</p>
      <h5 className="sub-title">Latest entries</h5>
      {latest.length === 0 ? (
        <p className="chart-note">{name} didn&apos;t write anything in the notebook.</p>
      ) : (
        <ol className="notebook__entries">
          {latest.map((e, i) => (
            <li key={i} className="notebook__entry">
              <span className="notebook__when">{formatSpan(e.t)} in · {e.mode === 'replace' ? 'rewrote the notebook' : 'added'}</span>
              <p className="notebook__text">{e.text}</p>
            </li>
          ))}
        </ol>
      )}
      <h5 className="sub-title">Final notebook</h5>
      {final.trim() ? <div className="notebook__final" tabIndex={0} role="region" aria-label={`${name}'s final notebook`}>{final}</div> : <p className="chart-note">Empty.</p>}
    </section>
  );
}
