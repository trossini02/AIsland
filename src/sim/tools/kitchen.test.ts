import { describe, expect, it } from 'vitest';
import { B } from '../../shared/blocks';
import type { ItemKind } from '../../shared/entities';
import { ITEM_DEFS } from '../../shared/items';
import { computeBehaviour } from '../../run/trackers';
import type { World } from '../world';
import { makeParty, type Party, type PartyName } from './party';

// Task 7.3, batch B (spec §12.3): make_soup and squeeze_juice, and eating what they make.

const call = (tool: string, args: Record<string, unknown> = {}) => ({ tool, args });

function hold(p: Party, name: PartyName, kind: ItemKind, owner: string | null = p.body(name).id): string {
  const a = p.body(name);
  const it = p.world.addItem(kind, { ...a.pos });
  it.heldBy = a.id;
  it.owner = owner as typeof it.owner;
  a.inventory.push(it.id);
  return it.id;
}

/** An item lying at (x, y), nobody's unless `owner` says. */
function lay(p: Party, kind: ItemKind, x: number, y: number, owner: string | null = null): string {
  const it = p.world.addItem(kind, { x, y, h: p.world.restingHeight(x, y) });
  it.owner = owner as typeof it.owner;
  return it.id;
}

/** A shallow stream across the flat island at x = 4..5 (fresh water, the top block), and a lit campfire at (1.5, 0). */
function kitchen(w: World): void {
  for (let x = 4; x < 5.5; x += 0.25) {
    for (let y = -10; y < 10; y += 0.25) {
      const [i, j] = w.grid.cellOf(x, y, 0);
      w.grid.set(i, j, w.grid.topSolid(i, j), B.Water);
    }
  }
  w.addObject('campfire', 'campfire', { x: 1.5, y: 0, h: 1 }, 0.75, { lit: true });
}

describe('make_soup', () => {
  it('by the lit campfire, near the stream, a held fish and berries on the ground make a soup; eating it gives 45 food and 20 water', () => {
    const p = makeParty(1);
    kitchen(p.world);
    p.place('Red', 0, 0);
    const fish = hold(p, 'Red', 'fish');
    const berries = lay(p, 'berries', 0.5, 0.5);
    lay(p, 'mushroom', 0.8, 0.5);                                  // a third food: only two are used, held first
    expect(p.decide('Red', [call('make_soup')])).toEqual([]);
    expect(p.tick(20.2).Red).toEqual(['make_soup: You made a soup.']);
    expect(p.world.items.has(fish)).toBe(false);
    expect(p.world.items.has(berries)).toBe(false);
    expect([...p.world.items.values()].filter((it) => it.kind === 'mushroom')).toHaveLength(1);
    const red = p.body('Red');
    const soup = p.world.items.get(red.inventory[0])!;
    expect(soup).toMatchObject({ kind: 'soup', owner: 'agent-1', heldBy: 'agent-1' });
    expect(ITEM_DEFS.soup.food).toEqual({ hunger: 45, thirst: 20 });
    red.vitals!.hunger = 30;
    red.vitals!.thirst = 50;
    expect(p.call('Red', 'eat', { item: 'soup' })).toEqual({ ok: true, message: 'You ate the soup. Food is now 75/100.' });
    expect(red.vitals!.thirst).toBe(70);
    expect(computeBehaviour(p.events, p.run)[0].counts.crafted).toBe(1);
  });

  it('is refused away from a lit fire, far from fresh water, or with fewer than 2 foods that are yours or nobody\'s', () => {
    const p = makeParty(2);
    kitchen(p.world);
    p.place('Red', -6, 0);
    hold(p, 'Red', 'fish');
    hold(p, 'Red', 'berries');
    expect(p.call('Red', 'make_soup')).toEqual({ ok: false, message: 'You need to be near a lit fire for that.' });
    p.world.addObject('campfire', 'campfire', { x: -20, y: 0, h: 1 }, 0.75, { lit: true });
    p.place('Red', -19, 0);
    expect(p.call('Red', 'make_soup')).toEqual({ ok: false, message: 'You need fresh water close by: a pond, lake, stream, spring or well.' });
    p.place('Red', 0, 0);
    p.body('Red').inventory = [p.body('Red').inventory[0]];
    expect(p.call('Red', 'make_soup')).toEqual({ ok: false, message: 'You need 2 foods: berries, fish, mushrooms or vegetables.' });
    lay(p, 'vegetable', 0.5, 0, 'agent-2');                        // Blue's: it doesn't count (Ruling FK), and Ruling GQ says so
    expect(p.call('Red', 'make_soup')).toEqual({ ok: false, message: "The vegetable is Blue's. You can only use your own." });
    lay(p, 'vegetable', 0.5, 0.3);
    expect(p.call('Red', 'make_soup').ok).toBe(true);
  });
});

describe('squeeze_juice', () => {
  it('2 berries become 1 juice in 5 s; one handful is refused', () => {
    const p = makeParty(1);
    p.place('Red', 0, 0);
    hold(p, 'Red', 'berries');
    expect(p.call('Red', 'squeeze_juice')).toEqual({ ok: false, message: 'You need 2 handfuls of berries.' });
    lay(p, 'berries', 0.4, 0);
    expect(p.decide('Red', [call('squeeze_juice')])).toEqual([]);
    expect(p.tick(5.2).Red).toEqual(['squeeze_juice: You squeezed a cup of juice.']);
    const held = p.body('Red').inventory.map((id) => p.world.items.get(id)!.kind);
    expect(held).toEqual(['juice']);
    expect([...p.world.items.values()].filter((it) => it.kind === 'berries')).toEqual([]);
    expect(ITEM_DEFS.juice.food).toEqual({ hunger: 5, thirst: 25 });
    p.body('Red').vitals!.thirst = 40;
    expect(p.call('Red', 'eat', { item: 'juice' }).ok).toBe(true);
    expect(p.body('Red').vitals!.thirst).toBe(65);
    expect(computeBehaviour(p.events, p.run)[0].counts.crafted).toBe(1);
  });
});
