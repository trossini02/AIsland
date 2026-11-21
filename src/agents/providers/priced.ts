import { costOfUsage } from '../pricing';
import type { PricePerM, Provider } from './types';

/**
 * A provider whose replies always carry a cost when the model's price is known (final review C1): a paid reply that came
 * back without one (OpenRouter sometimes leaves `usage.cost` out) is priced from its tokens at the model's known price.
 * With no price either, the cost stays unknown (null), never $0, and the run counts it as unknown.
 */
export function withKnownPrices(inner: Provider, priceOf: (model: string) => PricePerM | null): Provider {
  return {
    id: inner.id,
    listModels: () => inner.listModels(),
    async complete(req) {
      const reply = await inner.complete(req);
      if (reply.costUsd !== null) return reply;
      const price = priceOf(req.model);
      return price ? { ...reply, costUsd: costOfUsage(price, reply.usage) } : reply;
    },
  };
}
