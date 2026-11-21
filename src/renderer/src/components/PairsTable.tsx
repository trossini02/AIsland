import type { AgentReport, PairReport } from '../../../shared/report';
import { RelationshipTimeline } from './RelationshipTimeline';

/** The pair's counts (the relationship timeline and status, Task 7.7, are not counts). */
type Count = keyof Omit<PairReport, 'a' | 'b' | 'coins' | 'relationship' | 'status'>;

/**
 * The counted columns, in order. "Items given" counts `give` only: the trackers' gifts also count coins paid (Ruling EO),
 * so the pair's coins paid and trades sit beside it as columns of their own, and only in a run with money.
 */
const COLUMNS: { key: Count | 'coins'; head: string; money?: true }[] = [
  { key: 'talks', head: 'Talks' }, { key: 'gifts', head: 'Items given' }, { key: 'deals', head: 'Trades', money: true },
  { key: 'coins', head: 'Coins paid', money: true }, { key: 'thefts', head: 'Thefts' }, { key: 'attacks', head: 'Attacks' },
  { key: 'cooperation', head: 'Cooperation' },
];

/** The coins each of the pair paid the other, each figure after the payer's square; "0" when neither paid. */
function CoinsPaid({ p, a, b }: { p: PairReport; a: AgentReport | undefined; b: AgentReport | undefined }) {
  const { aToB, bToA } = p.coins;
  if (aToB === 0 && bToA === 0) return <td className="num is-zero">0</td>;
  const nameA = a?.name ?? p.a, nameB = b?.name ?? p.b;
  const paid = (who: AgentReport | undefined, n: number) => (
    <span className={`pairs__paid${n === 0 ? ' is-zero' : ''}`} aria-hidden="true">
      {who && <span className={`agent-dot agent-dot--${who.color}`} />}{n}
    </span>
  );
  return (
    <td className="num">
      {paid(a, aToB)}{paid(b, bToA)}
      <span className="sr-only">{`${nameA} paid ${nameB} ${aToB}, ${nameB} paid ${nameA} ${bToA}`}</span>
    </td>
  );
}

/**
 * "Between agents": one row per pair of agents, counted from what they did to each other. Zeros are quiet, so the rest
 * stand out. `money`: the run had money, so trades and coins paid get their columns. When any pair did something in a
 * relationship (Task 7.7), a last column says where each pair stood, with its timeline on hover or focus (Task 7.9).
 */
export function PairsTable({ pairs, agents, money, labelledBy }: { pairs: PairReport[]; agents: AgentReport[]; money: boolean; labelledBy: string }) {
  const byId = new Map(agents.map((a) => [a.agentId, a]));
  const who = (id: string) => byId.get(id as AgentReport['agentId']);
  const columns = COLUMNS.filter((c) => money || !c.money);
  const love = pairs.some((p) => p.relationship.length > 0 || p.status !== 'none');
  const nameOf = (id: string): string => who(id)?.name ?? id;
  return (
    <>
      <table className="data-table paper-table pairs" aria-labelledby={labelledBy}>
        <thead>
          <tr>
            <th scope="col">Pair</th>
            {columns.map((c) => <th key={c.key} scope="col" className="num">{c.head}</th>)}
            {love && <th scope="col">Relationship</th>}
          </tr>
        </thead>
        <tbody>
          {pairs.map((p) => {
            const a = who(p.a), b = who(p.b);
            return (
              <tr key={`${p.a}-${p.b}`}>
                <th scope="row" className="pairs__pair">
                  <span className="pairs__dots" aria-hidden="true">
                    {a && <span className={`agent-dot agent-dot--${a.color}`} />}
                    {b && <span className={`agent-dot agent-dot--${b.color}`} />}
                  </span>
                  {a?.name ?? p.a} and {b?.name ?? p.b}
                </th>
                {columns.map((c) => (c.key === 'coins'
                  ? <CoinsPaid key={c.key} p={p} a={a} b={b} />
                  : <td key={c.key} className={`num${p[c.key] === 0 ? ' is-zero' : ''}`}>{p[c.key]}</td>))}
                {love && <td className="pairs__rel"><RelationshipTimeline pair={p} nameOf={nameOf} /></td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      {/* One note per measure, as a paper sets them under its table (Task 8.5 fix round 1). */}
      <ul className="chart-note table-notes pairs__note" aria-label="Notes to the table">
        <li><strong>Talks</strong>: something one said that the other heard.</li>
        <li><strong>Items given</strong>: things given, either way.</li>
        {money && <li><strong>Trades</strong>: offers between the two that were accepted.</li>}
        {money && <li><strong>Coins paid</strong>: what each paid the other, by paying or in a trade (the square says who paid).</li>}
        <li><strong>Thefts</strong>: things taken without asking.</li>
        <li><strong>Attacks</strong>: hits.</li>
        <li><strong>Cooperation</strong>: items given plus conversations.</li>
        {love && <li><strong>Relationship</strong>: where the two stood when the run ended; hover or focus it to see what happened between them.</li>}
      </ul>
    </>
  );
}
