import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { LiveAgent } from '../../../shared/live';
import { Feed, feedPropsEqual, type KeyedFeedItem } from './Feed';

/** The feed's lines as the owner reads them: the HTML rendered, its tags dropped and its entities decoded. */
function lines(items: KeyedFeedItem[]): string[] {
  const agents = [{ id: 'agent-1', name: 'Red', color: 'red' }, { id: 'agent-2', name: 'Blue', color: 'blue' }] as LiveAgent[];
  const html = renderToStaticMarkup(createElement(Feed, { items, agents }));
  return [...html.matchAll(/<span class="feed__text">(.*?)<\/span><\/li>/g)].map((m) =>
    m[1].replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim());
}

const speech = (volume: KeyedFeedItem['volume'], text: string, to?: 'agent-2'): KeyedFeedItem =>
  ({ key: 1, t: 60, agentId: 'agent-1', kind: 'speech', volume, text, ...(to ? { to } : {}) });

describe('Feed lines (Task 7.9, review M6)', () => {
  it('shows a whisper with whom it was for, and a song, with their words quoted, as the brief words them', () => {
    expect(lines([speech('whisper', 'meet me at the pond', 'agent-2')])).toEqual(['Red whispers to Blue: "meet me at the pond"']);
    expect(lines([speech('sing', 'la la la')])).toEqual(['Red sings: "la la la"']);
  });

  it('shows a radio line as said on the radio, its words quoted (Task 3.10)', () => {
    expect(lines([speech('radio', 'where are you')])).toEqual(['Red says on the radio: "where are you"']);
  });

  it('keeps say and shout as they were', () => {
    expect(lines([speech('say', 'hello')])).toEqual(['Red says hello']);
    expect(lines([speech('shout', 'over here')])).toEqual(['Red shouts over here']);
  });

  it("shows the owner's own words and a prayer's", () => {
    expect(lines([{ key: 2, t: 61, agentId: null, kind: 'owner', text: 'You to Red: "Hello Red"' }])).toEqual(['You to Red: "Hello Red"']);
    expect(lines([{ key: 3, t: 62, agentId: 'agent-1', kind: 'prayer', text: 'prayed: "Please send food."' }])).toEqual(['Red prayed: "Please send food."']);
  });
});

describe('the feed draws again only when what it shows changes (renderer M7)', () => {
  const agents = [{ id: 'agent-1', name: 'Red', color: 'red', thought: 'a' }] as LiveAgent[];
  const items: KeyedFeedItem[] = [speech('say', 'hi')];
  const onInspect = (): void => {};
  it('is skipped on a live push that changes only the agents’ other state', () => {
    const next = [{ ...agents[0], thought: 'b', doing: 'walking' }] as LiveAgent[];
    expect(feedPropsEqual({ items, agents, onInspect }, { items, agents: next, onInspect })).toBe(true);
  });
  it('draws for a new line, a renamed agent, another colour, or another inspect handler', () => {
    expect(feedPropsEqual({ items, agents, onInspect }, { items: [...items], agents, onInspect })).toBe(false);
    expect(feedPropsEqual({ items, agents, onInspect }, { items, agents: [{ ...agents[0], name: 'Rose' }], onInspect })).toBe(false);
    expect(feedPropsEqual({ items, agents, onInspect }, { items, agents: [{ ...agents[0], color: 'blue' }], onInspect })).toBe(false);
    expect(feedPropsEqual({ items, agents, onInspect }, { items, agents, onInspect: () => {} })).toBe(false);
    expect(feedPropsEqual({ items, agents, titled: true }, { items, agents, titled: false })).toBe(false);
  });
});

describe('an empty feed (Bug check 2026-11-14 F1)', () => {
  const empty = (missed?: boolean) => renderToStaticMarkup(createElement(Feed, { items: [], agents: [], missed }));

  it('says the first thoughts come here while none has come yet', () => {
    expect(empty()).toContain('Nothing yet. The first thoughts show up here.');
    expect(empty(false)).toContain('Nothing yet. The first thoughts show up here.');
  });

  it('says nothing new has come, and where the rest is, when it missed earlier lines', () => {
    const html = empty(true);
    expect(html).toContain('Nothing new since you opened this screen. The report has everything so far.');
    expect(html).not.toContain('The first thoughts');
  });

  it('is drawn again when that changes, though the lines are the same (renderer M7)', () => {
    expect(feedPropsEqual({ items: [], agents: [], missed: false }, { items: [], agents: [], missed: true })).toBe(false);
  });
});
