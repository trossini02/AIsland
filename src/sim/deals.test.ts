import { describe, expect, it } from 'vitest';
import type { AgentId } from '../shared/config';
import type { RunEvent, RunEventBody } from '../shared/events';
import { DEAL, Deals, parseSide, sideKinds, sideText, type Offer } from './deals';
import { Sightings } from './sightings';

const NAMES: Record<string, string> = { 'agent-1': 'Red', 'agent-2': 'Blue', 'agent-3': 'Green' };
const RED = 'agent-1' as AgentId;
const BLUE = 'agent-2' as AgentId;

function setup() {
  const deals = new Deals((id) => NAMES[id] ?? id);
  const sightings = new Sightings();
  const events: RunEvent[] = [];
  let now = 0;
  const emit = (e: RunEventBody) => { events.push({ t: now, ...e } as RunEvent); };
  const step = (t: number) => { now = t; deals.step(t, sightings, emit); };
  return { deals, sightings, events, step };
}

const offer = (deals: Deals, o: Partial<Omit<Offer, 'id'>> = {}): Offer => deals.offer({
  from: RED, to: BLUE, give: { items: ['shell#3'], coins: 2 }, want: { items: ['fish'], coins: 0 }, until: 150, ...o,
});

describe('parseSide in the singular (Task 5.5)', () => {
  it('reads "berry" and "torches" as the kinds', () => {
    expect(parseSide('berry, a torch')).toEqual({ items: ['berries', 'torch'], coins: 0 });
    expect(parseSide('torches, running shoe')).toEqual({ items: ['torch', 'running_shoes'], coins: 0 });
    expect(parseSide('berr')).toHaveProperty('error');
  });
});

describe('parseSide', () => {
  it('reads items (ids or kinds) and coins, separated by commas', () => {
    expect(parseSide('shell#3, 2 coins')).toEqual({ items: ['shell#3'], coins: 2 });
    expect(parseSide('fish')).toEqual({ items: ['fish'], coins: 0 });
    expect(parseSide('1 coin')).toEqual({ items: [], coins: 1 });
    expect(parseSide('  ')).toEqual({ items: [], coins: 0 });
  });

  it('takes ids in any case, kinds by key or name with or without "a", and "and" as a separator', () => {
    expect(parseSide('Shell#3, a Fish, running shoes, an axe')).toEqual({ items: ['shell#3', 'fish', 'running_shoes', 'axe'], coins: 0 });
    expect(parseSide('shell#3 and 2 coins')).toEqual({ items: ['shell#3'], coins: 2 });
    expect(parseSide('sand')).toEqual({ items: ['sand'], coins: 0 });            // "and" inside a word is no separator
  });

  it('reads a count before a kind as that many ("4 planks"), as agents write it', () => {
    expect(parseSide('4 planks')).toEqual({ items: ['plank', 'plank', 'plank', 'plank'], coins: 0 });
    expect(parseSide('2 stone blocks, 3 coins')).toEqual({ items: ['stone_block', 'stone_block'], coins: 3 });
    expect(parseSide('3 planks, a stone')).toEqual({ items: ['plank', 'plank', 'plank', 'stone'], coins: 0 });
    expect(parseSide('5 planks')).toEqual({ error: 'At most 4 items on each side.' });
    expect(parseSide('999999999 planks')).toEqual({ error: 'At most 4 items on each side.' });
    expect(parseSide('0 planks')).toHaveProperty('error');
    expect(parseSide('2 shell#3')).toHaveProperty('error');
  });

  it(`refuses more than ${DEAL.maxItems} items, odd coins and things that are not items`, () => {
    expect(parseSide('shell, shell, fish, stick, stone')).toEqual({ error: 'At most 4 items on each side.' });
    const odd = { error: 'Coins come in whole numbers, said once, like "2 coins".' };
    expect(parseSide('2.5 coins')).toEqual(odd);
    expect(parseSide('-2 coins')).toEqual(odd);
    expect(parseSide('2 coins, 3 coins')).toEqual(odd);
    expect(parseSide('gold')).toEqual({ error: '"gold" isn\'t an item or coins. Name items by id (shell#3) or kind (shell), and coins like "2 coins".' });
    expect(parseSide('offer#1')).toEqual({ error: '"offer#1" isn\'t an item or coins. Name items by id (shell#3) or kind (shell), and coins like "2 coins".' });
  });
});

describe('sideText and sideKinds', () => {
  it('names ids as written, kinds with "a", and coins in the singular for 1', () => {
    expect(sideText({ items: ['shell#3'], coins: 2 })).toBe('shell#3 and 2 coins');
    expect(sideText({ items: ['fish'], coins: 0 })).toBe('a fish');
    expect(sideText({ items: [], coins: 1 })).toBe('1 coin');
    expect(sideText({ items: ['shell#3', 'axe'], coins: 5 })).toBe('shell#3, an axe and 5 coins');
  });

  it('gives the kinds of the items, for the event log', () => {
    expect(sideKinds({ items: ['shell#3', 'fish'], coins: 2 })).toEqual({ items: ['shell', 'fish'], coins: 2 });
    expect(sideKinds({ items: ['running_shoes#12'], coins: 0 })).toEqual({ items: ['running_shoes'], coins: 0 });
  });
});

describe('Deals', () => {
  it('numbers offers offer#1, offer#2, … and lists the open ones from an agent', () => {
    const { deals } = setup();
    const a = offer(deals);
    const b = offer(deals, { to: 'agent-3' });
    const c = offer(deals, { from: BLUE, to: RED });
    expect([a.id, b.id, c.id]).toEqual(['offer#1', 'offer#2', 'offer#3']);
    expect(deals.openFrom(RED).map((o) => o.id)).toEqual(['offer#1', 'offer#2']);
    expect(deals.get('offer#3')).toEqual({ id: 'offer#3', from: BLUE, to: RED, give: { items: ['shell#3'], coins: 2 }, want: { items: ['fish'], coins: 0 }, until: 150 });
    deals.close('offer#1');
    expect(deals.get('offer#1')).toBeUndefined();
    expect(deals.openFrom(RED).map((o) => o.id)).toEqual(['offer#2']);
  });

  it('an offer lapses at its time: both agents are told, and a lapse is logged', () => {
    const { deals, sightings, events, step } = setup();
    offer(deals);
    step(149.9);
    expect(deals.get('offer#1')).toBeDefined();
    expect(events).toEqual([]);
    step(150);
    expect(deals.get('offer#1')).toBeUndefined();
    expect(sightings.take(RED)).toEqual(['Your offer to Blue (offer#1) lapsed.']);
    expect(sightings.take(BLUE)).toEqual(["Red's offer (offer#1) lapsed."]);
    expect(events).toEqual([{
      t: 150, type: 'deal', id: 'offer#1', action: 'lapse', from: RED, to: BLUE, give: { items: ['shell'], coins: 2 }, want: { items: ['fish'], coins: 0 },
    }]);
  });

  it('keeps open offers and the count in a snapshot; clear() drops the offers but ids keep counting', () => {
    const { deals } = setup();
    offer(deals);
    offer(deals, { to: 'agent-3', until: 300 });
    const saved = JSON.parse(JSON.stringify(deals.serialize())) as unknown;
    const again = new Deals((id) => NAMES[id] ?? id);
    again.restore(saved);
    expect(again.get('offer#1')).toEqual(deals.get('offer#1'));
    expect(again.openFrom(RED)).toHaveLength(2);
    expect(offer(again).id).toBe('offer#3');
    again.clear();
    expect(again.openFrom(RED)).toEqual([]);
    expect(offer(again).id).toBe('offer#4');
  });

  it('restores nothing from a snapshot taken before money', () => {
    const { deals } = setup();
    deals.restore(undefined);
    expect(deals.openFrom(RED)).toEqual([]);
    expect(offer(deals).id).toBe('offer#1');
  });
});
