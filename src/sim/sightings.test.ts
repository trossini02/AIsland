import { describe, expect, it } from 'vitest';
import { Sightings } from './sightings';
import { makeWorld, withAgent } from './testing';

describe('Sightings.told (Task 2.4)', () => {
  it('is set by a line told to the agent, not by one it merely saw, and cleared by its take', () => {
    const w = makeWorld('flat');
    const red = withAgent(w, 'Red');
    const blue = withAgent(w, 'Blue');
    blue.pos = { ...red.pos, x: red.pos.x + 2 };
    const s = new Sightings();
    s.post(w, blue, () => 'Blue waved.');
    s.postAt(w, blue.pos, () => 'A stone fell.');
    expect(s.serialize()[red.id]).toEqual(['Blue waved.', 'A stone fell.']);
    expect(s.told(red.id)).toBe(false);                         // seen, not told
    s.tell(red.id, 'Blue paid you 2 coins.');
    expect(s.told(red.id)).toBe(true);
    expect(s.told(blue.id)).toBe(false);
    s.take(red.id);
    expect(s.told(red.id)).toBe(false);
    s.tellOnce(blue.id, "It's too hot here.");
    expect(s.toldState()).toEqual([blue.id]);
    const back = new Sightings();
    back.restoreTold(s.toldState());
    expect(back.told(blue.id)).toBe(true);
    back.restoreTold([]);
    expect(back.told(blue.id)).toBe(false);
  });

  it('a line aimed at one agent (`to`) is told to it when it gets the line, and merely seen by the rest (Ruling MB)', () => {
    const w = makeWorld('flat');
    const red = withAgent(w, 'Red');
    const blue = withAgent(w, 'Blue');
    const green = withAgent(w, 'Green');
    blue.pos = { ...red.pos, x: red.pos.x + 2 };
    green.pos = { ...red.pos, x: red.pos.x + 3 };
    const s = new Sightings();
    s.post(w, red, (v) => (v.id === blue.id ? 'Red waved at you.' : 'Red waved at Blue.'), undefined, blue.id);
    expect([s.told(blue.id), s.told(green.id)]).toEqual([true, false]);
    s.take(blue.id);
    blue.sleep = { startT: 0, untilT: 100, kind: 'night', bed: null };
    s.post(w, red, () => 'Red waved at you.', undefined, blue.id);
    expect(s.told(blue.id)).toBe(false);                        // a sleeper gets no line, so it is told nothing
    blue.sleep = null;
    s.post(w, red, (v) => (v.id === blue.id ? null : 'Red whispers something to Blue.'), undefined, blue.id);
    expect(s.told(blue.id)).toBe(false);                        // no line for it: nothing told
  });
});
