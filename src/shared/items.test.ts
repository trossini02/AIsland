import { describe, expect, it } from 'vitest';
import { DROPPABLE, DROP_EFFECTS, ITEM_DEFS, itemPhrase } from './items';

describe('what the owner can drop (Task 3.8)', () => {
  it('lists the droppable kinds in shared code, each with a one-line effect in plain words', () => {
    // Task 3.10: the walkie-talkie pair comes last, so the mystery box's draws stay as they were.
    expect(DROPPABLE).toEqual(['running_shoes', 'pickaxe', 'fishing_rod', 'seed', 'ball', 'mystery_box', 'berries', 'fish', 'stick', 'block', 'walkie_talkie']);
    expect(Object.keys(DROP_EFFECTS).sort()).toEqual([...DROPPABLE].sort());
    for (const k of DROPPABLE) expect(DROP_EFFECTS[k], k).toMatch(/^[A-Z][^.]*\.$/);
    expect(DROP_EFFECTS.running_shoes).toBe('Worn, they make running 50% faster.');
  });

  it('names an item as a sentence would: with "a" or "an", or none for a pair or a handful', () => {
    expect(itemPhrase('running_shoes')).toBe('running shoes');
    expect(itemPhrase('berries')).toBe('berries');
    expect(itemPhrase('pickaxe')).toBe('a pickaxe');
    expect(itemPhrase('mystery_box')).toBe('a mystery box');
    expect(itemPhrase('axe')).toBe('an axe');
    expect(itemPhrase('nonsense')).toBe('something');
  });
});

describe('ITEM_DEFS', () => {
  it('gives the stage 1 items real values', () => {
    expect(ITEM_DEFS.big_rock).toMatchObject({ massKg: 120, small: false, floats: false });
    expect(ITEM_DEFS.ball).toMatchObject({ bounce: 0.5, floats: true, small: true });
    expect(ITEM_DEFS.stick).toMatchObject({ floats: true, small: true });
    for (const k of ['block', 'stone', 'shell'] as const) expect(ITEM_DEFS[k]).toMatchObject({ small: true, floats: false });
  });

  it('has a named, described entry for every kind, with later kinds small', () => {
    // Task 7.3 added soup, juice, flowers and pearl; Task 7.4 drum and flute; Task 3.9 the wooden pickaxe, the door and the chest;
    // Task 3.10 the walkie-talkie.
    expect(Object.keys(ITEM_DEFS)).toHaveLength(33);
    for (const [kind, d] of Object.entries(ITEM_DEFS)) {
      expect(d.name.length, kind).toBeGreaterThan(0);
      expect(d.description.length, kind).toBeGreaterThan(0);
      expect(d.massKg, kind).toBeGreaterThan(0);
      expect(d.bounce, kind).toBeGreaterThanOrEqual(0);
      if (kind !== 'big_rock') expect(d.small, kind).toBe(true);
    }
  });
});
