import type { ProviderId } from '../../shared/config';
import { ollamaDown } from './keyNote';

/**
 * Check again under a model list that didn't load (audit P1-3), shared by every list of the same provider (review M8): one
 * press asks again for every agent on that provider, so each agent's Start reason clears together.
 */
const tries = new Map<ProviderId, number>();
const listeners = new Set<() => void>();

/** How many times Check again was pressed for this provider (a model list asks again when it changes). */
export const modelListTry = (provider: ProviderId): number => tries.get(provider) ?? 0;

/** Asks every model list of this provider to load again. */
export function checkModelsAgain(provider: ProviderId): void {
  tries.set(provider, modelListTry(provider) + 1);
  for (const l of listeners) l();
}

/** Hears every Check again (for useSyncExternalStore); returns the way to stop. */
export function onCheckAgain(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** What the list that was asked again says once it answers (review I2): read out, so a press is never met with silence. */
export function checkedAgainNote(error: string | null): string {
  if (error === null) return 'The models loaded.';
  return ollamaDown(error) ? "Checked again: Ollama still isn't running." : "Checked again: the list still didn't load.";
}
