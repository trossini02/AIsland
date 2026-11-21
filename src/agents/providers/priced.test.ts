import { describe, expect, it } from 'vitest';
import { costOfUsage } from '../pricing';
import { FakeProvider } from './fake';
import { withKnownPrices } from './priced';

const PRICE = { input: 1, output: 4, cacheRead: 0.1, reasoning: null };
const USAGE = { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 100, reasoningTokens: 0 };
const req = (model: string) => ({ model, system: 's', messages: [{ role: 'user' as const, content: 'hi' }], schema: {}, thinking: 'off' as const, maxOutputTokens: 600, timeoutMs: 1000 });

describe('costOfUsage (final review C1)', () => {
  it('prices fresh input, cached input and output per million tokens; with no cache price cached tokens cost the input price', () => {
    expect(costOfUsage(PRICE, USAGE)).toBeCloseTo((200 * 1 + 800 * 0.1 + 100 * 4) / 1e6, 12);
    expect(costOfUsage({ ...PRICE, cacheRead: null }, USAGE)).toBeCloseTo((1000 * 1 + 100 * 4) / 1e6, 12);
  });

  it('prices thinking tokens, which are inside the output, at the thinking price when there is one', () => {
    const u = { ...USAGE, outputTokens: 100, reasoningTokens: 60 };
    expect(costOfUsage({ ...PRICE, reasoning: 2 }, u)).toBeCloseTo((200 + 80 + 40 * 4 + 60 * 2) / 1e6, 12);
    expect(costOfUsage(PRICE, u)).toBeCloseTo((200 + 80 + 100 * 4) / 1e6, 12);
  });
});

describe('withKnownPrices (final review C1)', () => {
  it('works out the cost of a paid reply that came back without one from the model’s known price', async () => {
    const p = withKnownPrices(new FakeProvider({ costUsd: null }), (m) => (m === 'priced' ? PRICE : null));
    expect((await p.complete(req('priced'))).costUsd).toBeCloseTo(costOfUsage(PRICE, USAGE), 12);
  });

  it('keeps the provider’s own cost, and leaves the cost unknown when the price is unknown too', async () => {
    const own = withKnownPrices(new FakeProvider({ costUsd: 0.5 }), () => PRICE);
    expect((await own.complete(req('priced'))).costUsd).toBe(0.5);
    const none = withKnownPrices(new FakeProvider({ costUsd: null }), () => null);
    expect((await none.complete(req('unpriced'))).costUsd).toBeNull();
    expect(none.id).toBe('fake');
  });
});
