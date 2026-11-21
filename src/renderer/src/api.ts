import type { AislandApi } from '../../shared/ipc';

/** The preload bridge (window.aisland), typed. */
export const api: AislandApi = (globalThis as unknown as { aisland: AislandApi }).aisland;

const FALLBACK = 'Something went wrong. Try again.';
/** Electron wraps errors thrown in the main process: "Error invoking remote method 'aisland': Error: <message>". */
const WRAPPER = /^Error invoking remote method '[^']*': (?:\w*Error: )?/;

/** The plain-words message of an error from the main process, without Electron's wrapper. */
export function errorText(e: unknown): string {
  const message = e instanceof Error ? e.message.replace(WRAPPER, '').trim() : '';
  return message || FALLBACK;
}
