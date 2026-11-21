import type { AislandApi } from '../../shared/ipc';
import type { FeedItem, LiveState } from '../../shared/live';
import { FEED_CAP, type KeyedFeedItem } from './components/Feed';

/**
 * Bug check 2026-11-14 F1: the Live feed, kept outside the Live screen, so it is still there when the owner leaves Live
 * and comes back. It keeps one run's lines, newest first and at most FEED_CAP, as the screen did.
 */
export interface FeedKeeper {
  /** The run's kept lines; another run's are dropped for it (its Live screen is opening). */
  open(runId: string): KeyedFeedItem[];
  /** Calls `cb` with the run's lines each time one comes in; returns the call that stops it. */
  watch(runId: string, cb: (items: KeyedFeedItem[]) => void): () => void;
}

/**
 * A feed keeper on `on` (api.on). It listens to the feed pushes once, from when it is made, so the lines that come
 * while the owner is on another screen are kept too. A different run starting to go (its live push says
 * running) starts the feed afresh for it, so its first lines are kept before its screen opens.
 */
export function keepFeed(on: AislandApi['on']): FeedKeeper {
  let kept: string | null = null;
  /** The run that is going: its last live push said running or paused. Looking at another run never drops its lines. */
  let going: string | null = null;
  let items: KeyedFeedItem[] = [];
  let seq = 0;
  let listening = false;
  const watchers = new Set<{ runId: string; cb: (items: KeyedFeedItem[]) => void }>();
  const keep = (runId: string): void => {
    if (kept === runId) return;
    kept = runId;
    items = [];
  };
  const listen = (): void => {
    if (listening) return;
    listening = true;
    on('feed', (item: FeedItem, runId: string) => {
      if (runId !== kept) return;
      items = [{ ...item, key: seq++ }, ...items].slice(0, FEED_CAP);
      for (const w of watchers) if (w.runId === runId) w.cb(items);
    });
    on('live', (s: LiveState, runId: string) => {
      if (s.status === 'running') keep(runId);
      if (s.status === 'running' || s.status === 'paused') going = runId;
      else if (going === runId) going = null;
    });
  };
  listen();                                                    // from the start: Live.tsx makes the app's keeper as it loads (review M3)
  return {
    open(runId) {
      listen();
      // Live for an idle run (one left paused) while another goes keeps the going run's lines (review M1).
      if (going !== null && kept === going && runId !== going) return [];
      keep(runId);
      return items;
    },
    watch(runId, cb) {
      listen();
      const w = { runId, cb };
      watchers.add(w);
      return () => { watchers.delete(w); };
    },
  };
}

/**
 * Whether the run had lines before its feed was kept here, so an empty feed has missed some (after the app was opened
 * again): an agent's card already shows a thought. Not the clock alone: a run's first thoughts come a few island seconds
 * in, or later with a slow model, and until then "Nothing yet" is true.
 */
export function linesMissed(live: LiveState | null): boolean {
  return live?.agents.some((a) => a.thought !== '') ?? false;
}
