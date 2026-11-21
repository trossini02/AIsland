import { describe, expect, it } from 'vitest';
import type { ItemKind } from '../../shared/entities';
import type { RunEvent } from '../../shared/events';
import { makeWorld } from '../testing';
import { makeParty, type Party, type PartyName } from './party';

// Ruling GQ (Task 7.4 fix round 1): one check of whose a thing is before it is used up or turned into something. A borrowed
// or stolen thing keeps its owner: the borrower can't sell, trade, cook, plant, skip or burn it; eating it is a theft.

type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const ofType = <T extends RunEvent['type']>(p: Party, type: T): Of<T>[] => p.events.filter((e): e is Of<T> => e.type === type);

/** A thing of `kind` in `name`'s hands, owned by `owner` (by default the holder). */
function hold(p: Party, name: PartyName, kind: ItemKind, owner: string | null = p.body(name).id): string {
  const a = p.body(name);
  const it = p.world.addItem(kind, { ...a.pos });
  it.heldBy = a.id;
  it.owner = owner as typeof it.owner;
  a.inventory.push(it.id);
  return it.id;
}

/** Red lends Blue a thing of `kind` (through lend itself): Blue holds it, Red owns it. */
function lent(p: Party, kind: ItemKind): string {
  const id = hold(p, 'Red', kind);
  expect(p.call('Red', 'lend', { agent: 'Blue', item: id }).ok).toBe(true);
  return id;
}

function party(): Party {
  const p = makeParty(3, makeWorld('full'));
  p.place('Red', 0, 20);
  p.place('Blue', 1, 20);
  p.place('Green', 2, 20);
  return p;
}

describe('a borrower (Ruling GQ)', () => {
  it('can\'t sell or trade a lent thing', () => {
    const p = party();
    const shell = lent(p, 'shell');
    expect(p.call('Blue', 'sell', { item: shell })).toEqual({ ok: false, message: "The shell is Red's. The market buys only your own things." });
    expect(p.call('Blue', 'offer_trade', { agent: 'Green', give: shell, want: '1 coin' })).toEqual({ ok: false, message: `${shell} isn't yours to trade.` });
  });

  it('eating lent berries is a theft from the lender, recorded once; another of its own is no theft', () => {
    const p = party();
    const berries = lent(p, 'berries');
    expect(p.call('Blue', 'eat', { item: berries })).toMatchObject({ ok: true, message: expect.stringMatching(/^You ate the berries\. They were Red's\./) });
    expect(ofType(p, 'crime')).toEqual([expect.objectContaining({ kind: 'theft', offender: 'agent-2', victim: 'agent-1', target: berries, illegal: true })]);
    expect(p.obs('Red')).toContain(`- Blue ate your ${berries}.`);
    expect(p.obs('Green')).toContain(`- You saw Blue eat Red's ${berries}.`);
    hold(p, 'Blue', 'berries');
    expect(p.call('Blue', 'eat', { item: 'berries' }).message).toMatch(/^You ate the berries\. Food/);
    expect(ofType(p, 'crime')).toHaveLength(1);
  });

  it('can\'t cook, plant, skip, burn or open a lent thing, nor make soup, juice or a flute of it', () => {
    const p = party();
    const fish = lent(p, 'fish');
    expect(p.call('Blue', 'cook', { item: 'fish' })).toEqual({ ok: false, message: "The fish is Red's. You can only use your own." });
    const seed = lent(p, 'seed');
    expect(p.call('Blue', 'plant', { seed })).toEqual({ ok: false, message: "The seed is Red's. You can only use your own." });
    expect(p.call('Blue', 'use', { item: seed })).toEqual({ ok: false, message: "The seed is Red's. You can only use your own." });
    expect(p.world.items.get(fish)).toMatchObject({ heldBy: 'agent-2', owner: 'agent-1' });
    expect(p.world.items.get(seed)).toMatchObject({ heldBy: 'agent-2', owner: 'agent-1' });

    const q = party();
    const stone = lent(q, 'stone');
    expect(q.call('Blue', 'skip_stone', {})).toEqual({ ok: false, message: "The stone is Red's. You can only use your own." });
    q.body('Blue').inventory = [];
    q.world.removeItem(stone);
    lent(q, 'stick');
    expect(q.call('Blue', 'light_fire', { target: 'campfire' })).toEqual({ ok: false, message: "The stick is Red's. You can only use your own." });
    expect(q.call('Blue', 'make_instrument', { kind: 'flute' })).toEqual({ ok: false, message: "You're missing: 1 stick (the stick nearby is Red's)." });
    const box = lent(q, 'mystery_box');
    expect(q.call('Blue', 'use', { item: box })).toEqual({ ok: false, message: "The mystery box is Red's. You can only use your own." });

    const r = party();
    lent(r, 'berries');
    lent(r, 'berries');
    expect(r.call('Blue', 'squeeze_juice')).toEqual({ ok: false, message: "The berries are Red's. You can only use your own." });
  });

  it('of two of a kind, uses its own: the cooked fish is the cook\'s, made of its own fish', () => {
    const p = party();
    const theirs = lent(p, 'fish');
    const mine = hold(p, 'Blue', 'fish');
    const fire = [...p.world.objects.values()].find((o) => o.kind === 'campfire')!;
    p.place('Blue', fire.pos.x + 1, fire.pos.y);
    fire.state.lit = true;
    p.decide('Blue', [{ tool: 'cook', args: { item: 'fish' } }]);
    expect(p.tick(12).Blue).toEqual([expect.stringMatching(/^cook: You cooked the fish \(cooked_fish#\d+\)\.$/)]);
    expect(p.world.items.has(mine)).toBe(false);
    expect(p.world.items.get(theirs)).toMatchObject({ heldBy: 'agent-2', owner: 'agent-1' });
    const cooked = [...p.world.items.values()].find((it) => it.kind === 'cooked_fish')!;
    expect(cooked.owner).toBe('agent-2');
  });
});

describe('a thief eating what it stole (Ruling GQ)', () => {
  it('is not a second theft', () => {
    const p = party();
    const berries = p.world.addItem('berries', { x: 1, y: 20.5, h: p.world.grid.standH(1, 20.5) });
    berries.owner = 'agent-1';
    expect(p.call('Blue', 'take', { item: berries.id }).ok).toBe(true);
    expect(ofType(p, 'crime')).toHaveLength(1);
    expect(p.call('Blue', 'eat', { item: 'berries' })).toMatchObject({ ok: true, message: expect.stringMatching(/^You ate the berries\. They were Red's\./) });
    expect(ofType(p, 'crime')).toHaveLength(1);
  });
});
