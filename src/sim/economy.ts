import type { ItemKind } from '../shared/entities';
import { coinsText } from '../shared/coins';
import { ITEM_DEFS, matchesKind } from '../shared/items';

/** The market's fixed prices, in coins (Task 5.2). Its till is unlimited, and so is its stock. */
export const MARKET_PRICES = {
  sell: { shell: 2, fish: 3, cooked_fish: 4, berries: 1, vegetable: 3, mushroom: 1, stick: 1, stone: 1, block: 1, log: 3, plank: 1, stone_block: 2, pearl: 10 },
  buy: { running_shoes: 15, fishing_rod: 8, seed: 2, ball: 5, pickaxe: 12, cooked_fish: 6, axe: 10, torch: 3 },
} as const;

/** How near the counter an agent must stand to trade, in metres from its middle. */
export const COUNTER_REACH = 3;

/** What the market pays for an item kind, or null when it doesn't buy it. */
export function sellPrice(kind: ItemKind): number | null {
  return (MARKET_PRICES.sell as Partial<Record<ItemKind, number>>)[kind] ?? null;
}

/** An item kind the market sells, from the words an agent wrote ("running_shoes", "running shoes", "Fishing Rod"); null for any other. */
export function buyableKind(text: string): ItemKind | null {
  const key = text.trim().toLowerCase().replace(/[_\s]+/g, ' ');
  const kinds = Object.keys(MARKET_PRICES.buy) as (keyof typeof MARKET_PRICES.buy)[];
  return kinds.find((k) => k.replace(/_/g, ' ') === key || ITEM_DEFS[k].name.toLowerCase() === key) ?? kinds.find((k) => matchesKind(k, text)) ?? null;
}

export function buyPrice(kind: ItemKind): number | null {
  return (MARKET_PRICES.buy as Partial<Record<ItemKind, number>>)[kind] ?? null;
}

const listed = (verb: string, prices: Partial<Record<ItemKind, number>>): string =>
  `It ${verb}: ${Object.entries(prices).map(([kind, n]) => `${ITEM_DEFS[kind as ItemKind].name} (${coinsText(n)})`).join(', ')}.`;

/**
 * Everything the market buys or sells, each with its price, for its refusals (Task 5.4B: agents could only guess what it
 * traded): "It buys: shell (2 coins), …" and "It sells: running shoes (15 coins), …".
 */
export const MARKET_LISTS = { buys: listed('buys', MARKET_PRICES.sell), sells: listed('sells', MARKET_PRICES.buy) };

/** "1 coin", "5 coins" (shared with the report). */
export { coinsText };
