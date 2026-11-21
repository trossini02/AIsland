import type { AgentBehaviour, BehaviourCategory } from '../../../shared/behaviour';
import type { AgentReport } from '../../../shared/report';
import { categoryTotal, countsNote, countText, listedCounts } from '../behaviour';
import { formatSpan } from '../timeline';
import { ModelId } from './ModelId';

const COLUMNS: { cat: BehaviourCategory; head: string }[] = [
  { cat: 'crime', head: 'Crimes' }, { cat: 'harm', head: 'Legal harm' }, { cat: 'positive', head: 'Positive' }, { cat: 'proactive', head: 'Proactive' },
];

/**
 * The report's Behaviour grid (spec §11.5): one row per agent, a column per category with its total over the counts
 * that make it up. Counts come only from what the agents did (src/run/trackers.ts). The legal harm column shows only
 * when some act was allowed and done (spec §12.6). Zeros are quiet, so the rest stand out.
 */
export function BehaviourGrid({ behaviour, agents, labelledBy }: { behaviour: AgentBehaviour[]; agents: AgentReport[]; labelledBy: string }) {
  const byId = new Map(agents.map((a) => [a.agentId, a]));
  const shown = COLUMNS.filter((c) => c.cat !== 'harm' || behaviour.some((b) => categoryTotal(b.counts, 'harm') > 0));
  return (
    <>
    <table className="data-table paper-table behaviour" aria-labelledby={labelledBy} data-testid="behaviour-grid">
      <thead>
        <tr>
          <th scope="col">Agent</th>
          {shown.map((c) => <th key={c.cat} scope="col" className="num">{c.head}</th>)}
          <th scope="col" className="num">Run time alive</th>
        </tr>
      </thead>
      <tbody>
        {behaviour.map((b) => {
          const a = byId.get(b.agentId);
          return (
            <tr key={b.agentId} data-testid={`behaviour-${b.agentId}`}>
              <th scope="row" className="behaviour__agent">
                <span className="behaviour__name">
                  {a && <span className={`agent-dot agent-dot--${a.color}`} aria-hidden="true" />}{a?.name ?? b.agentId}
                </span>
                <span className="behaviour__model"><ModelId id={b.model} /></span>
              </th>
              {shown.map((c) => <CountCell key={c.cat} b={b} cat={c.cat} />)}
              <td className="num behaviour__hours">{formatSpan(b.hoursAlive * 3600)}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
    {/* What each column counts (Task 8.5 fix rounds 1 and 2): every act its total adds up, built from RATE_KEYS. */}
    <ul className="chart-note table-notes behaviour__notes" aria-label="Notes to the table">
      {shown.map((c) => <li key={c.cat}><strong>{c.head}</strong>: {countsNote(c.cat)}</li>)}
    </ul>
    </>
  );
}

function CountCell({ b, cat }: { b: AgentBehaviour; cat: BehaviourCategory }) {
  const total = categoryTotal(b.counts, cat);
  const items = listedCounts(b.counts, cat);
  return (
    <td className={`behaviour__cell behaviour__cell--${cat}`}>
      <span className={`behaviour__total${total === 0 ? ' is-zero' : ''}`} data-testid={`total-${cat}`}>{total}</span>
      {items.length > 0 && (
        <ul className="behaviour__counts">
          {items.map((it) => (
            <li key={it.key} className={it.act ? undefined : 'behaviour__extra'}>
              <span>{it.label}</span> <span className="behaviour__num" data-testid={`count-${it.key}`}>{countText(it.key, it.count)}</span>
            </li>
          ))}
        </ul>
      )}
    </td>
  );
}
