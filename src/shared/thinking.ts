import { thinkingCannotBeOff } from './anthropicModels';
import type { ProviderId, RunConfig } from './config';
import { openaiThinkingCannotBeOff } from './openaiModels';

export const THINKING_STAYS_ON = "This model can't switch thinking off; it runs at its lowest level.";

/**
 * True for models that can't switch thinking off (they run at their lowest level instead).
 * Anthropic and OpenAI ids use their own rules. On OpenRouter, "anthropic/…" ids are matched with the
 * Anthropic rule after dropping the prefix, any ":variant" suffix, and turning version dots into dashes
 * ("anthropic/claude-opus-5.5" → "claude-opus-5-5"); "openai/…" ids use the OpenAI rule without the prefix.
 * Every other id, and local or demo models, count as able to switch it off.
 */
export function cannotSwitchThinkingOff(provider: ProviderId, model: string): boolean {
  if (provider === 'anthropic') return thinkingCannotBeOff(model);
  if (provider === 'openai') return openaiThinkingCannotBeOff(model);
  if (provider !== 'openrouter') return false;
  const [vendor, rest = ''] = model.split(':')[0].split('/', 2);
  if (vendor === 'anthropic') return thinkingCannotBeOff(rest.replace(/\./g, '-'));
  if (vendor === 'openai') return openaiThinkingCannotBeOff(rest);
  return false;
}

/**
 * The thinking level a model really runs at (R-I2): Low for one that can't switch thinking off when the run says Off, the
 * run's level otherwise. Its reply allowance and the cost estimate follow it, the same for one model on every provider.
 */
export function effectiveThinking(provider: ProviderId, model: string, thinking: RunConfig['thinking']): RunConfig['thinking'] {
  return thinking === 'off' && cannotSwitchThinkingOff(provider, model) ? 'low' : thinking;
}

/** The plain-words note for an agent whose model keeps thinking although the run says Off; null otherwise. */
export function thinkingNote(provider: ProviderId, model: string, thinking: RunConfig['thinking']): string | null {
  return thinking === 'off' && cannotSwitchThinkingOff(provider, model) ? THINKING_STAYS_ON : null;
}
