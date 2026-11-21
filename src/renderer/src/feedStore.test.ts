import { describe, expect, it } from 'vitest';
import type { AislandApi } from '../../shared/ipc';
import type { FeedItem, LiveState } from '../../shared/live';
import { FEED_CAP } from './components/Feed';
import { keepFeed, linesMissed } from './feedStore';

/** A stand-in for api.on: what listens to each channel, and how many times each was listened to. */
function pushes() {
  const listeners = new Map<string, ((payload: unknown, runId: string) => void)[]>();
  const calls = new Map<string, number>();
  const on = ((channel: string, cb: (payload: unknown, runId: string) => void) => {
    listeners.set(channel, [...(listeners.get(channel) ?? []), cb]);
    calls.set(channel, (calls.get(channel) ?? 0) + 1);
    return () => listeners.set(channel, (listeners.get(channel) ?? []).filter((c) => c !== cb));
  }) as unknown as AislandApi['on'];
  const send = (channel: 'feed' | 'live', payload: unknown, runId: string) => { for (const cb of listeners.get(channel) ?? []) cb(payload, runId); };
  return {
    on, calls,
    feed: (text: string, runId = 'run-a') => send('feed', { t: 1, agentId: 'agent-1', kind: 'thought', text } satisfies FeedItem, runId),
    live: (status: LiveState['status'], runId: string) => send('live', { runId, status } as LiveState, runId),
  };
}

const texts = (items: { text: string }[]) => items.map((i) => i.text);

describe('the Live feed kept outside the Live screen (Bug check 2026-11-14 F1)', () => {
  it('keeps the lines that come while no Live screen is open, and gives them back when it opens again', () => {
    const p = pushes();
    const feeds = keepFeed(p.on);
    const seen: string[][] = [];
    const off = feeds.watch('run-a', (items) => seen.push(texts(items)));
    expect(feeds.open('run-a')).toEqual([]);
    p.feed('one');
    off();                                                        // the owner goes to Models, then Runs
    p.feed('two');
    p.feed('three');
    expect(texts(feeds.open('run-a'))).toEqual(['three', 'two', 'one']);
    expect(seen).toEqual([['one']]);
  });

  it('listens from the start, so a run resumed before any Live screen opens keeps its first lines (review M3)', () => {
    const p = pushes();
    const feeds = keepFeed(p.on);
    p.live('running', 'run-b');
    p.feed('b one', 'run-b');
    expect(texts(feeds.open('run-b'))).toEqual(['b one']);
  });

  it('listens to the pushes once, however often the screen opens', () => {
    const p = pushes();
    const feeds = keepFeed(p.on);
    for (let i = 0; i < 4; i++) feeds.watch('run-a', () => {})();
    feeds.open('run-a');
    expect(p.calls.get('feed')).toBe(1);
  });

  it('keeps the newest FEED_CAP lines, newest first, each with its own key', () => {
    const p = pushes();
    const feeds = keepFeed(p.on);
    feeds.open('run-a');
    for (let i = 0; i < FEED_CAP + 5; i++) p.feed(`line ${i}`);
    const items = feeds.open('run-a');
    expect(items).toHaveLength(FEED_CAP);
    expect(items[0].text).toBe(`line ${FEED_CAP + 4}`);
    expect(new Set(items.map((i) => i.key)).size).toBe(FEED_CAP);
  });

  it("drops another run's lines, and starts afresh for a different run", () => {
    const p = pushes();
    const feeds = keepFeed(p.on);
    feeds.open('run-a');
    p.feed('a line');
    p.feed('b line', 'run-b');
    expect(texts(feeds.open('run-a'))).toEqual(['a line']);
    expect(feeds.open('run-b')).toEqual([]);
    p.feed('b line', 'run-b');
    expect(texts(feeds.open('run-b'))).toEqual(['b line']);
  });

  it('starts afresh when a different run starts going, so its first lines are kept before its screen opens', () => {
    const p = pushes();
    const feeds = keepFeed(p.on);
    feeds.open('run-a');
    p.feed('a line');
    p.live('stopped', 'run-a');
    p.live('running', 'run-b');
    p.feed('b line', 'run-b');
    expect(texts(feeds.open('run-b'))).toEqual(['b line']);
    p.live('stopped', 'run-a');                                   // the first run's memory check, still going on
    p.feed('b again', 'run-b');
    expect(texts(feeds.open('run-b'))).toEqual(['b again', 'b line']);
  });

  it("keeps the going run's lines when Live opens for an idle paused run meanwhile (review M1)", () => {
    const p = pushes();
    const feeds = keepFeed(p.on);
    feeds.open('run-b');
    p.live('running', 'run-b');
    p.feed('b one', 'run-b');
    expect(feeds.open('run-a')).toEqual([]);                      // a look at a run left paused after a crash
    p.live('running', 'run-b');
    p.feed('b two', 'run-b');
    p.live('paused', 'run-b');                                    // the going run paused: still the one going
    expect(feeds.open('run-a')).toEqual([]);
    expect(texts(feeds.open('run-b'))).toEqual(['b two', 'b one']);
    p.live('stopped', 'run-b');                                   // once it has stopped, another run's screen starts afresh
    p.feed('a line', 'run-a');
    expect(feeds.open('run-a')).toEqual([]);
    p.feed('a line', 'run-a');
    expect(texts(feeds.open('run-a'))).toEqual(['a line']);
  });
});

describe('whether an empty feed missed lines (Bug check 2026-11-14 F1)', () => {
  const live = (simSeconds: number, thoughts: string[]) => ({ simSeconds, agents: thoughts.map((thought) => ({ thought })) }) as unknown as LiveState;

  it('says no for a run just begun, though its clock is moving, until a first thought comes', () => {
    expect(linesMissed(null)).toBe(false);
    expect(linesMissed(live(4.5, ['', '']))).toBe(false);
  });

  it('says yes once a card shows a thought, as after the app was opened again', () => {
    expect(linesMissed(live(9000, ['A shell. The market buys those.', '']))).toBe(true);
  });
});
