import { describe, expect, it } from 'vitest';
import type { TradeEntry } from '../../shared/report';
import { tradeText, tradeWho } from './trades';

const names: Record<string, string> = { 'agent-1': 'Red', 'agent-2': 'Blue' };
const nameOf = (id: string): string => names[id] ?? id;

describe('the report\'s trades, in plain words (Task 5.4)', () => {
  it('says what was sold to the market or bought there, and by whom', () => {
    const sale: Extract<TradeEntry, { kind: 'market' }> = { t: 1, kind: 'market', agentId: 'agent-1', side: 'sell', itemKind: 'shell', coins: 2 };
    expect(tradeText(sale, nameOf)).toBe('Sold a shell to the market for 2 coins');
    expect(tradeWho(sale)).toEqual(['agent-1']);
    expect(tradeText({ ...sale, side: 'buy', itemKind: 'running_shoes', coins: 15 }, nameOf)).toBe('Bought running shoes at the market for 15 coins');
    expect(tradeText({ ...sale, side: 'buy', itemKind: 'axe', coins: 1 }, nameOf)).toBe('Bought an axe at the market for 1 coin');
  });

  it('says what each side of a trade between agents gave', () => {
    const deal: Extract<TradeEntry, { kind: 'deal' }> = {
      t: 4, kind: 'deal', from: 'agent-1', to: 'agent-2', give: { items: ['shell', 'fish'], coins: 0 }, want: { items: [], coins: 3 },
    };
    expect(tradeText(deal, nameOf)).toBe('Red gave a shell and a fish; Blue gave 3 coins');
    expect(tradeWho(deal)).toEqual(['agent-1', 'agent-2']);
    expect(tradeText({ ...deal, give: { items: ['ball'], coins: 2 }, want: { items: ['seed', 'stick', 'berries'], coins: 0 } }, nameOf))
      .toBe('Red gave a ball and 2 coins; Blue gave a seed, a stick and berries');
    expect(tradeText({ ...deal, want: { items: [], coins: 0 } }, nameOf)).toBe('Red gave a shell and a fish; Blue gave nothing');
  });
});
