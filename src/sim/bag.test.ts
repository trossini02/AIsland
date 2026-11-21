import { describe, expect, it } from 'vitest';
import type { ItemKind } from '../shared/entities';
import { ITEM_DEFS, pluralOf } from '../shared/items';
import { BAG_SLOTS, PILE, bagFull, bagSlots, holdingWords, pileWords, roomFor, slotsFor } from './bag';
import { sellPrice } from './economy';
import { makeWorld, withAgent } from './testing';
import { ALL_TOOLS } from './tools/index';
import { executeCall } from './tools/registry';
import { makeRig } from './tools/testkit';

// Task 3.6: the bag of five slots (spec §12, owner: a slot holds a pile of one kind, up to 10 materials; tools 1 per slot).

function setup() {
  const world = makeWorld('flat');
  const red = withAgent(world, 'Red');
  const blue = withAgent(world, 'Blue');
  const hold = (kind: ItemKind, owner: string | null = red.id): string => {
    const it = world.addItem(kind, { ...red.pos });
    it.heldBy = red.id;
    it.owner = owner as typeof it.owner;
    red.inventory.push(it.id);
    return it.id;
  };
  return { world, red, blue, hold };
}

describe('the bag', () => {
  it('ten sticks fill one slot and the eleventh opens a second', () =>
    expect([slotsFor(Array<ItemKind>(10).fill('stick')), slotsFor(Array<ItemKind>(11).fill('stick'))]).toEqual([1, 2]));

  it('a tool takes a slot of its own, and a big rock fills the bag', () => {
    expect(slotsFor(['pickaxe', 'axe'])).toBe(2);
    expect(slotsFor(['torch', 'torch'])).toBe(2);
    expect(slotsFor(['big_rock'])).toBe(BAG_SLOTS);
    const { world, red, hold } = setup();
    hold('shell');
    expect(roomFor(world, red, 'big_rock')).toBe(0);
    red.inventory = [];
    expect(roomFor(world, red, 'big_rock')).toBe(1);
    hold('big_rock');
    expect(roomFor(world, red, 'shell')).toBe(0);
    expect(bagSlots(world, red)).toBe(5);
  });

  it('has a pile size for every item kind', () => expect(Object.keys(PILE).sort()).toEqual(Object.keys(ITEM_DEFS).sort()));

  it('counts the room left: the top of its pile, then whole free slots', () => {
    const { world, red, hold } = setup();
    expect(roomFor(world, red, 'stick')).toBe(50);
    expect(roomFor(world, red, 'axe')).toBe(5);
    for (let n = 0; n < 7; n++) hold('stick');
    hold('pickaxe');
    expect(bagSlots(world, red)).toBe(2);
    expect(roomFor(world, red, 'stick')).toBe(3 + 3 * 10);
    expect(roomFor(world, red, 'shell')).toBe(30);
    for (const k of ['shell', 'axe', 'log'] as ItemKind[]) hold(k);
    expect(bagSlots(world, red)).toBe(5);
    expect(roomFor(world, red, 'stick')).toBe(3);
    expect(roomFor(world, red, 'shell')).toBe(9);
    expect(roomFor(world, red, 'plank')).toBe(0);
    expect(bagFull(world, red, 'plank')).toBe(true);
    expect(bagFull(world, red, 'stick')).toBe(false);
  });

  it('names piles with their counts, and whose the others are', () => {
    const { world, red, blue, hold } = setup();
    const s = [hold('stick'), hold('stick'), hold('stick', blue.id)];
    const pick = hold('pickaxe');
    for (let n = 0; n < 4; n++) hold('stick');
    const lone = hold('shell', blue.id);
    const items = red.inventory.map((id) => world.items.get(id)!);
    expect(pileWords(world, items, red.id)).toEqual([`7 sticks (${s[2]} is Blue's)`, pick, `${lone} (Blue's)`]);
    const green = withAgent(world, 'Green');
    world.items.get(s[0])!.owner = green.id;
    world.items.get(s[1])!.owner = blue.id;
    expect(pileWords(world, items, red.id)[0]).toBe(`7 sticks (${s[0]} is Green's) (${s[1]} and ${s[2]} are Blue's)`);
  });

  it('says the plural of every kind', () => {
    expect(['berries', 'fish', 'cooked_fish', 'dirt', 'sand', 'flowers', 'soup', 'juice', 'running_shoes'].map((k) => pluralOf(k as ItemKind)))
      .toEqual(['berries', 'fish', 'cooked fish', 'clumps of dirt', 'handfuls of sand', 'bunches of flowers', 'bowls of soup', 'cups of juice', 'pairs of running shoes']);
    expect(['stick', 'stone_block', 'torch', 'mystery_box', 'axe'].map((k) => pluralOf(k as ItemKind)))
      .toEqual(['sticks', 'stone blocks', 'torches', 'mystery boxes', 'axes']);
  });
});

describe('a pile named by its Holding word (Task 3.6 review, Important 1)', () => {
  it('drop, give, eat, sell, put_in and take_from find two of every kind by the word the Holding line shows', () => {
    const rig = makeRig(makeWorld('full'));
    const { world, agent: red } = rig.ctx;
    const market = { x: 20.5, y: 15.5, h: world.grid.standH(20.5, 15.5) };          // at the market counter
    red.pos = { ...market };
    const chest = [...world.objects.values()].find((o) => o.kind === 'chest' && o.state.common === true && o.id !== 'chest#1')!;
    const byChest = { x: chest.pos.x, y: chest.pos.y + 1, h: world.grid.standH(chest.pos.x, chest.pos.y + 1) };
    const blue = withAgent(world, 'Blue');
    blue.pos = { ...red.pos, x: red.pos.x + 0.5 };
    const call = (tool: string, args: Record<string, unknown>) => executeCall(rig.ctx, { tool, args }, ALL_TOOLS);
    for (const kind of Object.keys(ITEM_DEFS) as ItemKind[]) {
      const holdTwo = (): void => {
        red.inventory = [];
        blue.inventory = [];
        for (let n = 0; n < 2; n++) {
          const it = world.addItem(kind, { ...red.pos });
          it.heldBy = red.id;
          it.owner = red.id;
          if (kind === 'walkie_talkie') it.meta.channel = 1;            // a pair, as the owner drops it (Ruling OO)
          red.inventory.push(it.id);
        }
      };
      holdTwo();
      // Task 3.10: each walkie-talkie shows as itself with its channel, never as a pile; its plural still names them.
      const shown = /^2 (.+?);/.exec(holdingWords(world, red))?.[1] ?? '';
      if (kind !== 'walkie_talkie') expect(shown, kind).toBe(pluralOf(kind));
      else expect(holdingWords(world, red)).toBe(`${red.inventory.map((id) => `${id} (channel 1)`).join(', ')}; 2 of 5 bag slots used`);
      const word = kind === 'walkie_talkie' ? pluralOf(kind) : shown;
      const found = (tool: string, args: Record<string, unknown>) => {
        const r = call(tool, { item: word, ...args });
        expect(r.message, `${tool} "${word}"`).not.toMatch(/^You aren't holding/);
        return r;
      };
      expect(found('drop', { count: 2 }).ok, `drop "${word}"`).toBe(true);
      expect(red.inventory, `drop "${word}"`).toEqual([]);
      holdTwo();
      expect(found('give', { to: 'Blue', count: 2 }).message, `give "${word}"`).toMatch(/^You gave /);
      holdTwo();
      expect(found('eat', {}).ok, `eat "${word}"`).toBe(!!ITEM_DEFS[kind].food);
      holdTwo();
      expect(found('sell', {}).ok, `sell "${word}"`).toBe(sellPrice(kind) !== null);
      // Task 3.7: into a chest and out again by the same word (a big rock doesn't fit in a chest, nor a door or a chest: P16).
      holdTwo();
      red.pos = { ...byChest };
      const put = found('put_in', { chest: chest.id, count: 2 });
      expect(put.ok, `put_in "${word}": ${put.message}`).toBe(!['big_rock', 'door', 'chest'].includes(kind));
      if (put.ok) {
        expect(red.inventory, `put_in "${word}"`).toEqual([]);
        const back = call('take_from', { chest: chest.id, item: word, count: 2 });
        expect(back.message, `take_from "${word}"`).toMatch(/^You took /);
        expect(red.inventory, `take_from "${word}"`).toHaveLength(2);
      }
      red.pos = { ...market };
    }
  });
});
