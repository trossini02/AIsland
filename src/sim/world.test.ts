import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { ITEM_DEFS } from '../shared/items';
import { bigWorld } from '../shared/config';
import { makeWorld, withAgent } from './testing';
import { World } from './world';
import { generateWorld } from './worldgen';

describe('World', () => {
  it('resolveTarget', () => {
    const w = makeWorld('full'); const red = withAgent(w);
    expect(w.resolveTarget('House', red.pos)).toMatchObject({ kind: 'place' });
    expect(w.resolveTarget('the pond', red.pos)).toMatchObject({ kind: 'place' });
    expect(w.resolveTarget('stone#1', red.pos)).toMatchObject({ kind: 'item' });
    expect(w.resolveTarget('red', red.pos)).toMatchObject({ kind: 'agent' });
    expect(w.resolveTarget('12.5, -3', red.pos)).toEqual({ kind: 'point', at: { x: 12.5, y: -3 } });
    expect(w.resolveTarget('0,70', red.pos)).toMatchObject({ kind: 'error', message: "That spot is outside the island's waters." });
    expect((w.resolveTarget('zzz', red.pos) as any).message).toMatch(/^I don't know "zzz"\. Known places: /);
    expect(w.resolveTarget('', red.pos)).toMatchObject({ kind: 'error' });
    expect(w.resolveTarget('ball', red.pos)).toMatchObject({ kind: 'item' });
  });
  describe('names agents use for targets (Task 1.9)', () => {
    const big = new World(bigWorld(1), generateWorld(bigWorld(1)), 3600);
    const at = { x: 0, y: 0, h: 1 };
    it('accepts a place as the observation writes it', () => expect(big.resolveTarget("home 1 (Red's)", at)).toMatchObject({ kind: 'place' }));
    it('accepts bracketed coordinates', () => {
      const w = makeWorld('full');
      expect(w.resolveTarget('(-14, 4)', at)).toEqual({ kind: 'point', at: { x: -14, y: 4 } });
    });
    it('strips an owner mark from an id', () => {
      const w = makeWorld('full');
      expect(w.resolveTarget('stone#1 (yours)', at)).toMatchObject({ kind: 'item' });
    });
    it('says an id is gone instead of listing the places', () => {
      const w = makeWorld('full');
      expect(w.resolveTarget('log#14', at)).toEqual({ kind: 'error', message: "There's no log#14 (gone or out of sight)." });
    });
    it('"home" means the home object you own, and falls back to the old path when you own none', () => {
      const homes = [...big.objects.values()].filter((o) => o.kind === 'home');
      homes[2].state.owner = 'agent-5';
      for (const word of ['home', 'my home', 'My House']) {
        expect(big.resolveTarget(word, at, 'agent-5'), word).toMatchObject({ kind: 'object', obj: { id: homes[2].id } });
      }
      expect(big.resolveTarget('home', at, 'agent-1')).toEqual(big.resolveTarget('home', at));
    });
  });
  it('ids, edits and deltas', () => {
    const w = makeWorld('full');
    expect(w.nextId('stone')).toBe('stone#9');
    w.setBlock(256, 256, 40, B.Stone);
    expect(w.takeDelta().blocks).toEqual([[w.grid.index(256, 256, 40), B.Stone]]);
    expect(w.takeDelta().blocks).toEqual([]);
  });
  it('resting height and nearby', () => {
    const f = makeWorld('flat');
    const b1 = f.addItem('block', { x: 0.1, y: 0.1, h: 1 }); const b2 = f.addItem('block', { x: 0.1, y: 0.1, h: 1.25 });
    expect(f.restingHeight(0.1, 0.1)).toBeCloseTo(f.grid.surfaceH(0.1, 0.1) + 0.5);
    expect(f.nearby({ x: 0, y: 0, h: 1 }, 5).items.map(i => i.id)).toEqual([b1.id, b2.id]);
  });
  it('flat world terrain, sea and bounds', () => {
    const f = makeWorld('flat');
    expect(f.grid.surfaceH(0, 0)).toBeCloseTo(1);
    expect(f.isSea(0, 0)).toBe(false);
    expect(f.isSea(50, 0)).toBe(true);
    expect(f.isWater(50, 0)).toBe(true);
    expect(f.inBounds(0, 58)).toBe(true);
    expect(f.inBounds(0, 59)).toBe(false);
    f.boundaryR = 30;
    expect(f.inBounds(0, 30)).toBe(true);
    expect(f.inBounds(0, 31)).toBe(false);
  });
  it('withAgent covers all five slots', () => {
    const f = makeWorld('flat');
    const bodies = ['Red', 'Blue', 'Green', 'Yellow', 'Purple'].map((n) => withAgent(f, n));
    expect(bodies.map((b) => b.id)).toEqual(['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5']);
    expect(bodies.map((b) => b.color)).toEqual(['red', 'blue', 'green', 'yellow', 'purple']);
    expect(new Set(bodies.map((b) => b.pos.x)).size).toBe(5);
  });
  it('matches kinds with spaces and skips held items', () => {
    const f = makeWorld('flat'); const red = withAgent(f);
    const r = f.addItem('big_rock', { x: 2, y: 2, h: 1 });
    expect(f.resolveTarget('Big Rock', red.pos)).toMatchObject({ kind: 'item', item: { id: r.id } });
    r.heldBy = red.id;
    expect(f.resolveTarget('big rock', red.pos)).toMatchObject({ kind: 'error', message: "You don't see any big rock nearby." });
    expect(f.nearby(red.pos, 10).items).toEqual([]);
  });
  it('finds the nearest object by its name as well as its kind (Task 3.8 run: pick "berry bush" was not found)', () => {
    const f = makeWorld('flat'); const red = withAgent(f);
    const far = f.addObject('bush', 'berry bush', { x: red.pos.x + 9, y: red.pos.y, h: 1 }, 0.5, { berries: 3, growT: 0 });
    const near = f.addObject('bush', 'berry bush', { x: red.pos.x + 3, y: red.pos.y, h: 1 }, 0.5, { berries: 3, growT: 0 });
    expect(f.resolveTarget('berry bush', red.pos)).toMatchObject({ kind: 'object', obj: { id: near.id } });
    expect(f.resolveTarget('the Berry Bush', red.pos)).toMatchObject({ kind: 'object', obj: { id: near.id } });
    expect(f.resolveTarget('bush', red.pos)).toMatchObject({ kind: 'object', obj: { id: near.id } });
    f.removeObject(near.id);
    expect(f.resolveTarget('berry bush', red.pos)).toMatchObject({ kind: 'object', obj: { id: far.id } });
    // Too far to find by name: said plainly, not "I don't know" (Ruling CA check: "berry_bush" from the garden).
    far.pos = { x: red.pos.x + 40, y: red.pos.y, h: 1 };
    expect(f.resolveTarget('berry_bush', red.pos)).toEqual({ kind: 'error', message: "You don't see any berry bush nearby." });
    expect(f.resolveTarget('bush', red.pos)).toEqual({ kind: 'error', message: "You don't see any bush nearby." });
  });

  it('recognises every item kind as a kind name', () => {
    const f = makeWorld('flat'); const red = withAgent(f);
    for (const kind of Object.keys(ITEM_DEFS)) {
      expect(f.resolveTarget(kind, red.pos)).toMatchObject({ kind: 'error' });
      expect((f.resolveTarget(kind, red.pos) as any).message).toMatch(/^You don't see any /);
    }
    expect(f.resolveTarget('mystery box', red.pos)).toEqual({ kind: 'error', message: "You don't see any mystery box nearby." });
  });
});

describe('resolveTarget by item kind (Task 5.5)', () => {
  it('finds a nearby item named in the singular or the plural', () => {
    const w = makeWorld('flat'); const red = withAgent(w);
    const berries = w.addItem('berries', { ...red.pos });
    const torch = w.addItem('torch', { ...red.pos });
    expect(w.resolveTarget('berry', red.pos)).toMatchObject({ kind: 'item', item: berries });
    expect(w.resolveTarget('torches', red.pos)).toMatchObject({ kind: 'item', item: torch });
    expect(w.resolveTarget('berr', red.pos)).toMatchObject({ kind: 'error' });
  });
});

describe('a word that names an item kind and an object kind (Task 3.9: door, chest)', () => {
  it('"chest" finds the chest object, not a chest item lying nearby', () => {
    const w = makeWorld('full'); const red = withAgent(w);
    const object = [...w.objects.values()].find((o) => o.kind === 'chest')!;
    red.pos = { x: object.pos.x, y: object.pos.y + 1.5, h: object.pos.h };
    const item = w.addItem('chest', { ...red.pos });                     // nearer than the object
    expect(w.resolveTarget('chest', red.pos)).toMatchObject({ kind: 'object', obj: object });
    expect(w.resolveTarget(item.id, red.pos)).toMatchObject({ kind: 'item', item });   // by its id it is the item
    const door = [...w.objects.values()].find((o) => o.kind === 'door')!;
    w.addItem('door', { ...red.pos });
    expect(w.resolveTarget('door', { ...door.pos, x: door.pos.x + 1 })).toMatchObject({ kind: 'object', obj: door });
  });

  it('with no such object within range the item is found; with neither, the item words', () => {
    const f = makeWorld('flat'); const red = withAgent(f);
    expect(f.resolveTarget('chest', red.pos)).toEqual({ kind: 'error', message: "You don't see any chest nearby." });
    const item = f.addItem('chest', { ...red.pos });
    expect(f.resolveTarget('chest', red.pos)).toMatchObject({ kind: 'item', item });
  });
});
