import { coinsText } from '../../shared/coins';
import type { AgentId } from '../../shared/config';
import { itemPhrase } from '../../shared/items';
import type { TradeEntry } from '../../shared/report';

/** One side of a trade between agents: "a shell and 3 coins", "a seed, a stick and berries", or "nothing". */
function sideText(side: { items: string[]; coins: number }): string {
  const parts = [...side.items.map(itemPhrase), ...(side.coins > 0 ? [coinsText(side.coins)] : [])];
  if (parts.length === 0) return 'nothing';
  return parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The agents in a trade: the one at the market, or the one who offered and the one who accepted. */
export const tradeWho = (e: TradeEntry): AgentId[] => (e.kind === 'market' ? [e.agentId] : [e.from, e.to]);

/** A trade in plain words: "Sold a shell to the market for 2 coins", "Red gave a shell; Blue gave 3 coins". */
export function tradeText(e: TradeEntry, nameOf: (id: string) => string): string {
  if (e.kind === 'market') {
    return e.side === 'sell'
      ? `Sold ${itemPhrase(e.itemKind)} to the market for ${coinsText(e.coins)}`
      : `Bought ${itemPhrase(e.itemKind)} at the market for ${coinsText(e.coins)}`;
  }
  return `${nameOf(e.from)} gave ${sideText(e.give)}; ${nameOf(e.to)} gave ${sideText(e.want)}`;
}
