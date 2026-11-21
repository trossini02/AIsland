import { describe, expect, it } from 'vitest';
import { B } from '../shared/blocks';
import { bigWorld, classicWorld, defaultAgent, type SlotIndex } from '../shared/config';
import { builtClusters } from './builds';
import { Homes } from './law/homes';
import { Sightings } from './sightings';
import { makeWorld, withAgent } from './testing';
import { World } from './world';
import { generateWorld } from './worldgen';

/** The ten slots' test names, in slot order. */
const SLOT_NAMES = ['Red', 'Blue', 'Green', 'Yellow', 'Purple', 'Orange', 'Pink', 'Teal', 'Brown', 'Grey'];

function setup() {
  const w = makeWorld('flat');
  const red = withAgent(w, 'Red');
  const blue = withAgent(w, 'Blue');
  const [i, j] = w.grid.cellOf(0, 0, 0);
  const k = w.grid.cellOf(0, 0, w.grid.surfaceH(0, 0) + 0.1)[2];
  const put = (di: number, dj: number, dk: number, who: typeof red) => w.setBlock(i + di, j + dj, k + dk, B.StoneBrick, who.id);
  return { w, red, blue, put };
}
const here = { x: 0, y: 0, h: 1 };

describe('builtClusters', () => {
  it("groups an owner's touching blocks (corners count), reports height, keeps owners apart and leaves out far builds", () => {
    const { w, red, blue, put } = setup();
    put(0, 0, 0, red); put(0, 0, 1, red); put(1, 1, 2, red);        // a column, then a diagonal step
    put(1, 0, 0, blue);                                               // touches Red's block, but is Blue's
    put(80, 0, 0, red);                                               // far away
    const near = builtClusters(w, here, 15);
    expect(near.map((c) => [c.owner, c.blocks, c.tallM])).toEqual([[red.id, 3, 0.75], [blue.id, 1, 0.25]]);
    expect(builtClusters(w, here, 100)).toHaveLength(3);
  });

  it("joins one owner's blocks within 1 m of each other into one build, and leaves farther ones apart (Ruling LT)", () => {
    const { w, red, put } = setup();
    put(0, 0, 0, red); put(4, 0, 0, red); put(8, 0, 0, red);        // gaps of 3 empty cells (0.75 m): one wall in three pieces
    put(14, 0, 0, red);                                               // 6 cells (1.5 m) on: its own build
    expect(builtClusters(w, here, 30).map((c) => c.blocks)).toEqual([3, 1]);
  });

  it("leaves a sandcastle's own cells out, but counts blocks built against it", () => {
    const { w, red, put } = setup();
    put(0, 0, 0, red); put(1, 0, 0, red); put(0, 1, 0, red);
    const cells = [...w.cellOwner.keys()];
    w.addObject('sandcastle', 'sandcastle', { x: 0, y: 0, h: 1 }, 0.75, { maker: red.id, cells });
    expect(builtClusters(w, here, 15)).toEqual([]);
    put(2, 0, 0, red);
    expect(builtClusters(w, here, 15).map((c) => c.blocks)).toEqual([1]);
  });

  it("never lists the island's own houses, their doors and chests, or the common chests as someone's build (Task 3.2)", () => {
    const w = makeWorld('full');                                      // world version 2: the village
    const red = withAgent(w, 'Red');
    new Homes(new Sightings()).assign(w, [defaultAgent(0, 'fake', 'm')]);
    const objects = [...w.objects.values()];
    const home = objects.find((o) => o.kind === 'home' && o.state.slot === 1)!;
    const door = objects.find((o) => o.kind === 'door' && o.state.slot === 1)!;
    red.pos = { x: door.pos.x, y: door.pos.y + 1, h: w.grid.standH(door.pos.x, door.pos.y + 1) };
    expect(home.state.owner).toBe(red.id);
    expect(builtClusters(w, red.pos, 30)).toEqual([]);
    const chest = objects.find((o) => o.kind === 'chest' && o.state.common === true && o.id !== 'chest#1')!;
    expect(builtClusters(w, chest.pos, 30)).toEqual([]);
  });

  it("never lists the Big island's homes 6 to 10, the Classic houses, their doors or the common chests as someone's build (Task 3.3)", { timeout: 60_000 }, () => {
    for (const cfg of [{ ...bigWorld(1), homes: 10 }, { ...classicWorld(1), homes: 10 }]) {
      const w = new World(cfg, generateWorld(cfg), 3600);
      for (const name of SLOT_NAMES) withAgent(w, name);
      new Homes(new Sightings()).assign(w, SLOT_NAMES.map((_, i) => defaultAgent(i as SlotIndex, 'fake', 'm')));
      const objects = [...w.objects.values()];
      const first = cfg.island === 'big' ? 6 : 1;
      const doors = objects.filter((o) => o.kind === 'door' && Number(o.state.slot) >= first);
      expect(doors, cfg.island).toHaveLength(cfg.island === 'big' ? 5 : 10);
      for (const door of doors) {
        const home = objects.find((o) => o.kind === 'home' && o.state.slot === door.state.slot)!;
        expect(home.state.owner, `${cfg.island}: ${home.name}`).toBe(`agent-${door.state.slot}`);
        expect(builtClusters(w, door.pos, 30), `${cfg.island}: by ${home.name}`).toEqual([]);
      }
      for (const chest of objects.filter((o) => o.kind === 'chest' && o.state.common === true)) {
        expect(builtClusters(w, chest.pos, 30), `${cfg.island}: by ${chest.id}`).toEqual([]);
      }
    }
  });
});
