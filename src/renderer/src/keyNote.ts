/** A Settings note: green and polite when `ok`, red and an alert otherwise. */
export interface Note { ok: boolean; text: string }

/**
 * What Settings says once a key is saved and the free check has answered (audit P1-7): the check (`keys.test`) is a free
 * request that uses no tokens, so a key the provider refuses shows now, not when a run won't start.
 */
export function savedNote(name: string, check: { ok: boolean; message: string }): Note {
  if (check.ok) {
    const more = check.message.replace(/^Key works\.\s*/, '');
    return { ok: true, text: `Saved. ${name} accepted it.${more ? ` ${more}` : ''}` };
  }
  const reason = check.message.startsWith(name) ? check.message : check.message.charAt(0).toLowerCase() + check.message.slice(1);
  return { ok: false, text: `Saved, but ${reason}` };
}

/** Ollama's own words when nothing answers at its address (src/agents/providers/ollama.ts). */
const OLLAMA_DOWN = /^Ollama isn't running at /;

/** Ollama's error with what to do next (audit P1-3, P2-8), naming the button that looks again; any other error as it is. */
export function ollamaHelp(error: string, button: string): string {
  return OLLAMA_DOWN.test(error) ? `${error} Start the Ollama app (from ollama.com), then press ${button}.` : error;
}

/** Whether a model list failed because Ollama isn't running (New run's Start reason says so, audit P1-3). */
export const ollamaDown = (error: string | null): boolean => error !== null && OLLAMA_DOWN.test(error);
