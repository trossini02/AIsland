import type { PricePerM } from '../../shared/agentTypes';

/**
 * Anthropic list prices in USD per million tokens, keyed by model id.
 * Source: the claude-api skill's model table and cache pricing notes, 2026-11-11 (first-party API, 5-minute cache writes).
 * Cache reads are NOT a flat 0.1x: 0.05x on Opus 5.5 and Sonnet 5.5, 0.025x on Fable 5.2/5.1, 0.1x elsewhere.
 * The spec's older table is superseded by this one. Thinking tokens are billed as output (reasoning stays null).
 * Haiku 5.5 uses its rate card for prompts up to 100K tokens (above that it is $0.50 / $2.50); AIsland prompts stay below.
 */
export const ANTHROPIC_PRICES: Record<string, PricePerM & { cacheWrite: number }> = {
  'claude-fable-5-2': { input: 8, output: 40, cacheRead: 0.2, cacheWrite: 10, reasoning: null },
  'claude-fable-5-1': { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5, reasoning: null },
  'claude-fable-5': { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5, reasoning: null },
  'claude-opus-5-5': { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5, reasoning: null },
  'claude-opus-5': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, reasoning: null },
  'claude-opus-4-8': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, reasoning: null },
  'claude-opus-4-7': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, reasoning: null },
  'claude-opus-4-6': { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25, reasoning: null },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, reasoning: null },
  'claude-sonnet-5': { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5, reasoning: null },
  'claude-sonnet-4-6': { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75, reasoning: null },
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125, reasoning: null },
  'claude-haiku-4-5': { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25, reasoning: null },
};

/** The table entry for a model id (a trailing -YYYYMMDD date is ignored), or null when the model is unknown. */
export function anthropicPrice(model: string): (PricePerM & { cacheWrite: number }) | null {
  return ANTHROPIC_PRICES[model] ?? ANTHROPIC_PRICES[model.replace(/-\d{8}$/, '')] ?? null;
}
