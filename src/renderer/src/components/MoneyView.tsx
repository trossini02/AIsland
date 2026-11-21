import type { AgentReport, TradeEntry } from '../../../shared/report';
import { cutNote } from '../behaviour';
import { formatSpan } from '../timeline';
import { tradeText, tradeWho } from '../trades';

/** How many trades the table lists before it says how many more there were (the export has every one). */
const TRADES_SHOWN = 50;

/**
 * "Money and trades" (Task 5.4): the coins each agent earned and spent over the run, then every trade in time order
 * (the market's buys and sales, and the trades between agents that were accepted).
 */
export function MoneyView({ agents, trades, nameOf }: { agents: AgentReport[]; trades: TradeEntry[]; nameOf: (id: string) => string }) {
  const colourOf = new Map(agents.map((a) => [a.agentId as string, a.color]));
  const cut = cutNote(trades.length, TRADES_SHOWN);
  const figure = (n: number, testId: string) => <td className={`num${n === 0 ? ' is-zero' : ''}`} data-testid={testId}>{n}</td>;
  return (
    <>
      <p className="chart-note money__note">
        Coins each agent got and gave: at the market, from and to the others, and in fines. The coins each life starts with
        aren&apos;t counted.
      </p>
      <table className="data-table money__coins" aria-label="Coins each agent earned and spent">
        <thead>
          <tr><th scope="col">Agent</th><th scope="col" className="num">Coins earned</th><th scope="col" className="num">Coins spent</th></tr>
        </thead>
        <tbody>
          {agents.map((a) => (
            <tr key={a.agentId}>
              <th scope="row" className="money__agent"><span className={`agent-dot agent-dot--${a.color}`} aria-hidden="true" />{a.name}</th>
              {figure(a.stats.coinsEarned, `coins-earned-${a.agentId}`)}
              {figure(a.stats.coinsSpent, `coins-spent-${a.agentId}`)}
            </tr>
          ))}
        </tbody>
      </table>

      <h4 className="panel-title" id="trades-title">Trades</h4>
      {trades.length === 0 ? (
        <p className="chart-note trades__none">No one bought, sold or traded anything in this run.</p>
      ) : (
        <table className="data-table trades" aria-labelledby="trades-title">
          <thead><tr><th scope="col">At</th><th scope="col">Who</th><th scope="col">What</th></tr></thead>
          <tbody>
            {trades.slice(0, TRADES_SHOWN).map((e, i) => {
              const who = tradeWho(e);
              return (
                <tr key={i}>
                  <td className="trades__at">{formatSpan(e.t)}</td>
                  <td className="trades__who">
                    {who.map((id) => {
                      const colour = colourOf.get(id);
                      return colour ? <span key={id} className={`agent-dot agent-dot--${colour}`} aria-hidden="true" /> : null;
                    })}
                    {who.map(nameOf).join(' and ')}
                  </td>
                  <td>{tradeText(e, nameOf)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {cut && <p className="chart-note trades__cut">{cut}</p>}
    </>
  );
}
