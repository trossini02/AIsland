import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { classicWorld, fullWorld } from '../shared/config';
import { dist2 } from '../shared/geometry';
import { refreshRooms } from './doors';
import { NavGrid } from './nav';
import { SPOT_SLACK, canReach, roomAt, useSpot } from './reach';
import { flatGenerated } from './testing';
import { CELL } from './voxels';
import { World } from './world';
import { generateWorld } from './worldgen';
import { FULL } from './worldgen/layout';

// Ruling NV (Task 3.7): hands reach an object only within reach and in its room, whatever room that is: a house, the
// cabin, or the room of a door an agent hung (Task 3.9). A door is reached from either side of its doorway.

/** A flat island with a 3 × 3 m room (x 0..3, y 0..3), roofed, its doorway in the south wall, and a door hung in it. */
function hungRoom() {
  const w = new World(fullWorld(1), flatGenerated(60, 1), 3600);
  for (let x = CELL / 2; x < 3; x += CELL) for (let y = CELL / 2; y < 3; y += CELL) {
    const edge = x < CELL || x > 3 - CELL || y < CELL || y > 3 - CELL;
    const doorway = y > 3 - CELL && x > 1 && x < 2;
    for (let h = 1 + CELL / 2; h < 3.75; h += CELL) {
      const b = h > 3.5 ? B.Roof : edge && !(doorway && h < 3.25) ? B.StoneBrick : B.Air;
      if (b !== B.Air) w.setBlock(...w.grid.cellOf(x, y, h), b);
    }
  }
  const door = w.addObject('door', 'door', { x: 1.5, y: 3 - CELL / 2, h: 1 }, 0.5, { open: false, closed: false, side: 'south' });
  refreshRooms(w, new NavGrid(w));
  const at = (x: number, y: number) => ({ x, y, h: 1 });
  return { w, door, at };
}

describe('reach (Ruling NV)', () => {
  it("a chest in a hung door's room: reached from inside only, and a walk to it heads for the room's middle", () => {
    const { w, door, at } = hungRoom();
    expect(door.state.closed).toBe(true);
    const chest = w.addObject('chest', 'chest', at(0.75, 0.75), 0.5, { items: [] });
    expect(roomAt(w, chest.pos)?.id).toBe(door.id);
    const outside = at(-0.6, 0.75);                                      // west of the west wall, within reach
    expect(dist2(outside, chest.pos)).toBeLessThanOrEqual(chest.radius + 1.5);
    expect(canReach(w, outside, chest)).toBe(false);
    expect(canReach(w, at(1.25, 1.25), chest)).toBe(true);
    const spot = useSpot(w, outside, chest);
    expect(spot.slack).toBe(SPOT_SLACK);
    expect(roomAt(w, spot.at)?.id).toBe(door.id);                        // inside: the walk goes in by the door
  });

  it('something outside, from inside the room by the wall: not reached, and the walk to it goes out', () => {
    const { w, door, at } = hungRoom();
    const sign = w.addObject('sign', 'sign', at(3.6, 1.25), 0.3, { text: 'hi' });
    const inside = at(2.25, 1.25);
    expect(roomAt(w, inside)?.id).toBe(door.id);
    expect(dist2(inside, sign.pos)).toBeLessThanOrEqual(sign.radius + 1.5);
    expect(canReach(w, inside, sign)).toBe(false);
    expect(canReach(w, at(4, 1.25), sign)).toBe(true);
    const spot = useSpot(w, inside, sign);
    expect(roomAt(w, spot.at)).toBeNull();
    expect(spot.at.x).toBeGreaterThan(sign.pos.x);                       // beyond it, away from the room
  });

  // H2 fix round 1: on the Classic island houses stand 1.5 m apart. From inside house 7 by its east wall, the next house's
  // nameplate (on house 4's west wall) was in reach through the wall, and its spot, a step away from house 7's middle, fell
  // inside house 4: the walk went in there and the hands still couldn't reach it. The spot is outdoors now, where they do.
  it("the next house's nameplate, from inside one's own by the wall: the spot is outdoors between the houses, in reach", () => {
    const cfg = { ...classicWorld(1), homes: 7 };
    const w = new World(cfg, generateWorld(cfg), 3600);
    const plate = w.objects.get('nameplate#4')!;
    const inside = { x: 4.875, y: 7.625, h: w.floorH(4.875, 7.625) };
    expect(roomAt(w, inside)?.id).toBe('door#7');
    expect(dist2(inside, plate.pos)).toBeLessThanOrEqual(plate.radius + 1.5);
    expect(canReach(w, inside, plate)).toBe(false);
    const { at } = useSpot(w, inside, plate);
    expect(roomAt(w, at), `${at.x},${at.y}`).toBeNull();
    expect(canReach(w, { ...at, h: w.floorH(at.x, at.y) }, plate)).toBe(true);
  });

  it("a building whose door is gone still keeps hands out through its walls: the Full cabin's chest (Ruling OE)", () => {
    const w = new World(fullWorld(1), generateWorld(fullWorld(1)), 3600);
    const chest = w.objects.get('chest#1')!;
    const at = (x: number, y: number) => ({ x, y, h: w.grid.standH(x, y) });
    const outside = at(chest.pos.x, FULL.house.y0 - 0.4);                // north of the cabin's north wall, within reach
    const inside = at(chest.pos.x, chest.pos.y + 1);
    expect(dist2(outside, chest.pos)).toBeLessThanOrEqual(chest.radius + 1.5);
    expect([canReach(w, outside, chest), canReach(w, inside, chest)]).toEqual([false, true]);
    w.removeObject('door#1');                                             // smashed: the cabin has no room any more
    expect(roomAt(w, chest.pos)).toBeNull();
    expect([canReach(w, outside, chest), canReach(w, inside, chest)]).toEqual([false, true]);
  });

  it('the wall test is no bar to a sign 1.25 m downhill, nor to a door from a shallow angle outside its doorway', () => {
    const { w, door, at } = hungRoom();
    for (let x = 5 + CELL / 2; x < 7; x += CELL) {
      for (let y = CELL / 2; y < 2; y += CELL) for (let h = 1 + CELL / 2; h < 2.25; h += CELL) w.setBlock(...w.grid.cellOf(x, y, h), B.Dirt);
    }
    const sign = w.addObject('sign', 'sign', at(4.4, 1), 0.3, { text: 'hi' });
    const up = { x: 5.4, y: 1, h: 2.25 };                                // on top of a mound 1.25 m high, 1 m from the sign
    expect(canReach(w, up, sign)).toBe(true);
    expect(canReach(w, at(3.2, 3.15), door)).toBe(true);                 // outside, beside the doorway, along the wall
  });

  it('a door is reached from either side of its doorway', () => {
    const { w, door, at } = hungRoom();
    expect(roomAt(w, at(1.25, 1.75))?.id).toBe(door.id);
    expect(canReach(w, at(1.25, 1.75), door)).toBe(true);                // inside
    expect(canReach(w, at(1.5, 3.75), door)).toBe(true);                 // outside
    expect(useSpot(w, at(1, 0.75), door)).toEqual({ at: door.pos, slack: door.radius + 1.5 });
  });
});
