import { contextBridge, ipcRenderer } from 'electron';
import { API_METHODS, PUSH_CHANNELS, type AislandApi, type PushEvents } from '../shared/ipc';

/** Builds window.aisland: every method path in the allowlist becomes one call to the main process. */
function build(): AislandApi {
  const api: Record<string, unknown> = {};
  for (const path of API_METHODS) {
    const [group, name] = path.split('.');
    const call = (...args: unknown[]): Promise<unknown> => ipcRenderer.invoke('aisland', path, ...args);
    if (name === undefined) api[group] = call;
    else {
      const section = (api[group] ??= {}) as Record<string, unknown>;
      section[name] = call;
    }
  }
  api.on = <K extends keyof PushEvents>(channel: K, cb: (payload: PushEvents[K], runId: string) => void): (() => void) => {
    if (!(PUSH_CHANNELS as readonly string[]).includes(channel)) throw new Error(`Unknown channel: ${String(channel)}`);
    const listener = (_e: unknown, ch: string, payload: PushEvents[K], runId: string): void => { if (ch === channel) cb(payload, runId); };
    ipcRenderer.on('aisland:push', listener);
    return () => { ipcRenderer.removeListener('aisland:push', listener); };
  };
  return api as unknown as AislandApi;
}

contextBridge.exposeInMainWorld('aisland', build());
