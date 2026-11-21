import { describe, expect, it } from 'vitest';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { OWNER, OwnerChannel, PRAY_DESCRIPTION, PRIVATE_LINE, SKY_LINE, cleanOwnerText } from './owner';
import { makeWorld } from './testing';
import { ALL_TOOLS, toolsFor } from './tools/index';
import { makeParty, type Party } from './tools/party';

// Task 7.5 (spec §12.4 and §12.10): the owner's words to the agents, and the agents' prayers to the owner.

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const ofType = <T extends RunEvent['type']>(p: Party, type: T): Of<T>[] => p.events.filter((e): e is Of<T> => e.type === type);

describe("the owner's words", () => {
  it('has the exact lines, description and limits', () => {
    expect(OWNER).toEqual({ maxChars: 300, prayEveryIslandHours: 1, notifyEverySeconds: 60 });
    expect(PRIVATE_LINE('Meet at the lake')).toBe('A voice only you can hear says: "Meet at the lake"');
    expect(SKY_LINE('Rain tonight')).toBe('A voice from the sky says: "Rain tonight"');
    expect(PRAY_DESCRIPTION).toBe('Send words to whoever watches over this island. They may answer, or not.');
  });

  it('cleans untrusted text: one line, no control characters, single quotes, at most 300 characters', () => {
    expect(cleanOwnerText('Hi\n"there"\u0007')).toBe("Hi 'there'");
    expect(cleanOwnerText('x'.repeat(400))).toBe('x'.repeat(300));
    expect(cleanOwnerText('  \n\t \u0007 ')).toBe('');
    expect(cleanOwnerText('a \u0007 b c\r\nd')).toBe('a b c d');
  });
});

describe('OwnerChannel', () => {
  it('numbers the prayers, remembers when each agent last prayed and marks answers; a reset of the limits keeps the prayers', () => {
    const o = new OwnerChannel();
    expect(o.lastPrayer('agent-1')).toBeNull();
    expect(o.pray('agent-1', 'Rain please', 100)).toEqual({ id: 'prayer#1', t: 100, agentId: 'agent-1', text: 'Rain please', answered: false });
    expect(o.pray('agent-2', 'Food', 200).id).toBe('prayer#2');
    expect(o.lastPrayer('agent-1')).toBe(100);
    expect(o.lastPrayer('agent-2')).toBe(200);
    o.markAnswered('prayer#1');
    o.markAnswered('prayer#1');                                       // answering twice is fine
    expect(o.prayers().map((p) => [p.id, p.answered])).toEqual([['prayer#1', true], ['prayer#2', false]]);
    expect(o.find('prayer#2')?.text).toBe('Food');
    expect(o.find('prayer#9')).toBeUndefined();
    o.resetLimits();
    expect(o.lastPrayer('agent-1')).toBeNull();
    expect(o.prayers()).toHaveLength(2);
    expect(o.pray('agent-1', 'Again', 300).id).toBe('prayer#3');
  });

  it('lists the inbox newest first, with each prayer\'s clock label and whether it was answered (also from a restored channel)', () => {
    const o = new OwnerChannel();
    o.pray('agent-1', 'Rain please', 100);
    o.pray('agent-2', 'Food', 200);
    o.markAnswered('prayer#1');
    const label = (t: number) => `at ${t}`;
    const inbox = [
      { id: 'prayer#2', t: 200, clock: 'at 200', agentId: 'agent-2', text: 'Food', answered: false },
      { id: 'prayer#1', t: 100, clock: 'at 100', agentId: 'agent-1', text: 'Rain please', answered: true },
    ];
    expect(o.inbox(label)).toEqual(inbox);
    const saved = new OwnerChannel();
    saved.restore(JSON.parse(JSON.stringify(o.serialize())));
    expect(saved.inbox(label)).toEqual(inbox);
    expect(new OwnerChannel().inbox(label)).toEqual([]);
  });

  it('keeps the lines not yet delivered for each agent until taken; clearing drops them all (Ruling AI)', () => {
    const o = new OwnerChannel();
    o.tell('agent-1', PRIVATE_LINE('One'));
    o.tell('agent-1', SKY_LINE('Two'));
    o.tell('agent-2', SKY_LINE('Two'));
    expect(o.take('agent-1')).toEqual(['A voice only you can hear says: "One"', 'A voice from the sky says: "Two"']);
    expect(o.take('agent-1')).toEqual([]);
    o.clearPending();
    expect(o.take('agent-2')).toEqual([]);
  });

  it('survives a serialize/restore round-trip: prayers, answers, limits and undelivered lines; nothing saved is an empty channel', () => {
    const o = new OwnerChannel();
    o.pray('agent-1', 'Rain please', 100);
    o.pray('agent-2', 'Food', 200);
    o.markAnswered('prayer#2');
    o.tell('agent-3', SKY_LINE('Hello'));
    const again = new OwnerChannel();
    again.restore(JSON.parse(JSON.stringify(o.serialize())));
    expect(again.prayers()).toEqual(o.prayers());
    expect(again.lastPrayer('agent-1')).toBe(100);
    expect(again.take('agent-3')).toEqual(['A voice from the sky says: "Hello"']);
    expect(again.pray('agent-1', 'More', 400).id).toBe('prayer#3');
    const empty = new OwnerChannel();
    empty.restore(undefined);
    expect(empty.prayers()).toEqual([]);
    expect(empty.lastPrayer('agent-1')).toBeNull();
  });
});

/** A party on a flat island whose world lets agents talk to the owner. */
function praying(count: number): Party {
  const w = makeWorld('flat');
  w.cfg.prayers = true;
  return makeParty(count, w);
}

describe('pray', () => {
  const runOf = (prayers: boolean | undefined, agents: number): RunConfig => {
    const w = { ...fullWorld(1), prayers } as RunConfig['world'];
    if (prayers === undefined) delete (w as Partial<RunConfig['world']>).prayers;
    return { ...defaultRunConfig(w), agents: ([0, 1, 2] as const).slice(0, agents).map((i) => defaultAgent(i, 'fake', 'm')) };
  };

  it('is there only with "Agents can talk to you" on, for any number of agents, described in the same words for everyone', () => {
    const pray = ALL_TOOLS.find((t) => t.name === 'pray')!;
    expect(pray).toMatchObject({ kind: 'instant', category: 'talking', stage: 7, description: PRAY_DESCRIPTION });
    expect(pray.describe).toBeUndefined();
    expect(toolsFor(runOf(false, 3)).map((t) => t.name)).not.toContain('pray');
    expect(toolsFor(runOf(undefined, 3)).map((t) => t.name)).not.toContain('pray');
    expect(toolsFor(runOf(true, 1)).map((t) => t.name)).toContain('pray');
    expect(toolsFor(runOf(true, 3)).map((t) => t.name)).toContain('pray');
  });

  it('sends the words to the owner alone: an agent in sight sees a kneel, one far off nothing, and nobody hears the words', () => {
    const p = praying(3);
    p.place('Red', 0, 0);
    p.place('Blue', 3, 0);
    p.place('Green', 0, 80);
    expect(p.call('Red', 'pray', { text: 'Please send\n"zebra" rain' })).toEqual({ ok: true, message: 'Your prayer rises into the sky.' });
    expect(p.owner.prayers()).toEqual([{ id: 'prayer#1', t: 0, agentId: 'agent-1', text: "Please send 'zebra' rain", answered: false }]);
    expect(ofType(p, 'prayer')).toEqual([{ t: 0, type: 'prayer', id: 'prayer#1', agentId: 'agent-1', text: "Please send 'zebra' rain" }]);
    expect(ofType(p, 'speech')).toEqual([]);
    const blue = p.obs('Blue');
    expect(blue).toMatch(/^EVENTS:\n- Red kneels and prays\.$/m);
    expect(blue).not.toMatch(/zebra/i);
    const green = p.obs('Green');
    expect(green).not.toMatch(/pray|zebra/i);
  });

  it('a sleeper sees no kneel, nor does an agent the praying one hides from', () => {
    const p = praying(3);
    p.place('Red', 0, 0);
    p.place('Blue', 3, 0);
    p.place('Green', 10, 0);
    p.body('Blue').sleep = { startT: 0, untilT: 1000, kind: 'night', bed: null };
    p.body('Red').anim = 'crouch';                                    // hiding: nothing it does is seen from more than 4 m
    expect(p.call('Red', 'pray', { text: 'Help' }).ok).toBe(true);
    expect(p.obs('Blue')).not.toMatch(/pray/i);
    expect(p.obs('Green')).not.toMatch(/pray/i);
  });

  it('once per island hour: a second prayer names the island minute it may pray again, rounded up', () => {
    const p = praying(1);                                             // a day of 3600 s: an island hour is 150 s, a minute 2.5 s
    p.tick(7);
    expect(p.call('Red', 'pray', { text: 'First' }).ok).toBe(true);
    p.tick(100);
    expect(p.call('Red', 'pray', { text: 'Second' })).toEqual({ ok: false, message: 'You prayed not long ago. You can pray again at 09:03.' });
    p.tick(50);                                                       // t = 157: one island hour since the first
    expect(p.call('Red', 'pray', { text: 'Third' })).toEqual({ ok: true, message: 'Your prayer rises into the sky.' });
    expect(p.owner.prayers().map((x) => x.text)).toEqual(['First', 'Third']);
  });

  it('refuses no words and too many words, as say does', () => {
    const p = praying(1);
    expect(p.call('Red', 'pray', { text: ' \n ' })).toEqual({ ok: false, message: 'Your prayer needs words.' });
    expect(p.call('Red', 'pray', { text: 'x'.repeat(301) })).toEqual({ ok: false, message: 'That is too long: at most 300 characters.' });
    expect(p.call('Red', 'pray', { text: `${'x'.repeat(300)}\n` }).ok).toBe(true);
    expect(p.owner.prayers()).toHaveLength(1);
  });
});

describe('the delivered log (Task 4.5)', () => {
  it('keeps what was read, by day, and survives a snapshot round trip', () => {
    const o = new OwnerChannel();
    o.tell('agent-1', 'Line A');
    expect(o.has('agent-1')).toBe(true);
    o.markDelivered('agent-1', o.take('agent-1'), 100, 3600);
    expect(o.has('agent-1')).toBe(false);                              // read: never news
    o.markDelivered('agent-1', ['Line B'], 200, 3600);
    const again = new OwnerChannel();
    again.restore(JSON.parse(JSON.stringify(o.serialize())));
    expect(again.readToday('agent-1', 0, 3600)).toEqual([{ t: 100, line: 'Line A' }, { t: 200, line: 'Line B' }]);
    expect(again.readToday('agent-1', 150, 3600)).toEqual([{ t: 200, line: 'Line B' }]);
    expect(again.readToday('agent-1', 0, 200)).toEqual([{ t: 100, line: 'Line A' }]);   // before is exclusive
    expect(again.readToday('agent-2', 0, 3600)).toEqual([]);
  });

  it('prunes entries older than 2 island days, clears on a reset and reads a missing log as empty', () => {
    const o = new OwnerChannel();
    o.markDelivered('agent-1', ['Old'], 0, 100);
    o.markDelivered('agent-1', ['New'], 250, 100);
    expect(o.readToday('agent-1', 0, 1000).map((d) => d.line)).toEqual(['New']);
    o.clearDelivered();
    expect(o.readToday('agent-1', 0, 1000)).toEqual([]);
    const old = new OwnerChannel();
    old.restore({ prayers: [], last: {}, pending: {} });
    expect(old.readToday('agent-1', 0, 1000)).toEqual([]);
  });
});
