import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { B } from '../../../shared/blocks';
import { bigWorld, colorOfAgent, fullWorld } from '../../../shared/config';
import type { WorldObject } from '../../../shared/entities';
import { VoxelGrid } from '../../../sim/voxels';
import { generateWorld } from '../../../sim/worldgen';
import { BIG } from '../../../sim/worldgen/bigLayout';
import { chestHiddenCells } from './furniture';
import { AGENT_COLOURS } from './agentModel';
import { ItemLayer, MODELS, ObjectLayer, itemMesh, saplingStage } from './itemModels';

/** The hearth's opening in the house's fireplace (worldgen/structures.ts): from the floor up 0.5 m. */
const OPENING_TOP = 0.5;

const fire = (kind: 'fireplace' | 'campfire', lit: boolean): WorldObject =>
  ({ id: `${kind}#1`, kind, name: kind, pos: { x: 14, y: 0.5, h: 2 }, radius: 0.75, state: { lit } });

/** The flame of the object, as the layer drew it, and where it reaches in the world. */
function flameOf(layer: ObjectLayer, id: string): { visible: boolean; box: THREE.Box3 } {
  const f = (layer as unknown as { fires: Map<string, { flame: THREE.Group }> }).fires.get(id)!;
  f.flame.updateWorldMatrix(true, true);
  return { visible: f.flame.visible, box: new THREE.Box3().setFromObject(f.flame) };
}

describe('ObjectLayer onsen steam (Task 5.1)', () => {
  const pool: WorldObject = { id: 'onsen_pool#1', kind: 'onsen_pool', name: 'onsen pool', pos: { x: -12, y: -26, h: 1 }, radius: 2.5, state: {} };
  /** Every puff of steam the layer drew, as world-space boxes. */
  function puffs(scene: THREE.Scene): THREE.Box3[] {
    const out: THREE.Box3[] = [];
    scene.updateMatrixWorld(true);
    scene.traverse((o) => { if (o instanceof THREE.Mesh && o.name === 'onsen-steam') out.push(new THREE.Box3().setFromObject(o)); });
    return out;
  }

  it('rises in puffs over the pool, inside its rim and above the water', () => {
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, false);
    layer.upsert(pool);
    layer.update(0.5);
    const boxes = puffs(scene);
    expect(boxes.length).toBeGreaterThanOrEqual(4);
    for (const b of boxes) {
      const c = b.getCenter(new THREE.Vector3());
      expect(Math.hypot(c.x - pool.pos.x, c.z - pool.pos.y)).toBeLessThan(pool.radius);   // sim (x, y, h) → three.js (x, h, y)
      expect(c.y).toBeGreaterThan(pool.pos.h);
      expect(c.y).toBeLessThan(pool.pos.h + 3);
    }
    layer.remove(pool.id);
    expect(puffs(scene)).toEqual([]);
  });

  it('drifts with motion, and hangs still under reduced motion', () => {
    for (const reduced of [true, false]) {
      const scene = new THREE.Scene();
      const layer = new ObjectLayer(scene, reduced);
      layer.upsert(pool);
      layer.update(0.016);
      const before = puffs(scene).map((b) => b.min.toArray());
      layer.update(0.4);
      const after = puffs(scene).map((b) => b.min.toArray());
      if (reduced) expect(after).toEqual(before);
      else expect(after).not.toEqual(before);
    }
  });
});

describe('ObjectLayer fires (Task 3.8 visual pass)', () => {
  it('shows a fire lit while the run goes on: the update path redraws the flame', () => {
    const layer = new ObjectLayer(new THREE.Scene(), true);
    layer.upsert(fire('fireplace', false));
    expect(flameOf(layer, 'fireplace#1').visible).toBe(false);
    layer.upsert(fire('fireplace', true));
    expect(flameOf(layer, 'fireplace#1').visible).toBe(true);
  });

  it('keeps the whole fireplace flame inside the hearth opening, so none of it hides in the stone', () => {
    const layer = new ObjectLayer(new THREE.Scene(), true);
    layer.upsert(fire('fireplace', true));
    const { box } = flameOf(layer, 'fireplace#1');
    expect(box.min.y).toBeGreaterThanOrEqual(2);
    expect(box.max.y).toBeLessThanOrEqual(2 + OPENING_TOP - 0.02);
  });
});

describe('Task 7.3: a sapling, and the soup bowl, juice cup, flowers and pearl', () => {
  it('draws a sapling as a little stem with leaves, knee-high, standing on its spot', () => {
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, true);
    layer.upsert({ id: 'sapling#1', kind: 'sapling', name: 'sapling', pos: { x: 3, y: 4, h: 1 }, radius: 0.25, state: { plantedAt: 0, planter: 'agent-1' } });
    scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(scene);
    expect(box.isEmpty()).toBe(false);
    expect(box.min.y).toBeCloseTo(1, 3);                                   // sim (x, y, h) → three.js (x, h, y)
    expect(box.max.y).toBeGreaterThan(1.3);
    expect(box.max.y).toBeLessThan(2);
    const c = box.getCenter(new THREE.Vector3());
    expect(Math.hypot(c.x - 3, c.z - 4)).toBeLessThan(0.1);
    layer.remove('sapling#1');
    expect(new THREE.Box3().setFromObject(scene).isEmpty()).toBe(true);
  });

  it('gives each of the four new items its own little model', () => {
    for (const kind of ['soup', 'juice', 'flowers', 'pearl'] as const) {
      const scene = new THREE.Scene();
      const layer = new ItemLayer(scene);
      layer.upsert({ id: `${kind}#1`, kind, pos: { x: 0, y: 0, h: 1 }, vel: null, heldBy: null, owner: null, meta: {} });
      layer.update();
      const meshes: THREE.InstancedMesh[] = [];
      scene.traverse((o) => { if (o instanceof THREE.InstancedMesh) meshes.push(o); });
      expect(meshes, kind).toHaveLength(1);
      expect(meshes[0].count, kind).toBe(1);
      expect((meshes[0].material as THREE.MeshLambertMaterial).vertexColors, kind).toBe(true);
      const size = new THREE.Box3().setFromBufferAttribute(meshes[0].geometry.getAttribute('position') as THREE.BufferAttribute).getSize(new THREE.Vector3());
      expect(Math.max(size.x, size.y, size.z), kind).toBeLessThan(0.4);
    }
  });
});

describe('Task 7.4: the drum and the flute', () => {
  it('gives each instrument its own little model', () => {
    for (const kind of ['drum', 'flute'] as const) {
      const scene = new THREE.Scene();
      const layer = new ItemLayer(scene);
      layer.upsert({ id: `${kind}#1`, kind, pos: { x: 0, y: 0, h: 1 }, vel: null, heldBy: null, owner: null, meta: {} });
      layer.update();
      const meshes: THREE.InstancedMesh[] = [];
      scene.traverse((o) => { if (o instanceof THREE.InstancedMesh) meshes.push(o); });
      expect(meshes, kind).toHaveLength(1);
      expect((meshes[0].material as THREE.MeshLambertMaterial).vertexColors, kind).toBe(true);
      const size = new THREE.Box3().setFromBufferAttribute(meshes[0].geometry.getAttribute('position') as THREE.BufferAttribute).getSize(new THREE.Vector3());
      expect(Math.max(size.x, size.y, size.z), kind).toBeLessThan(0.5);
    }
  });
});

describe('Task 5.6: the tools and things of the jobs are small voxel models', () => {
  const KINDS = ['axe', 'stick', 'log', 'plank', 'stone_block', 'berries', 'fish'] as const;

  it('axe, stick, log, plank, stone_block, berries and fish each have a voxel model of two or more parts, under 0.6 m', () => {
    for (const kind of KINDS) {
      const parts = MODELS[kind];
      expect(parts, kind).toBeDefined();
      expect(parts!.length, kind).toBeGreaterThanOrEqual(2);
      expect(new Set(parts!.map((p) => p.c)).size, `${kind}: more than one colour`).toBeGreaterThanOrEqual(2);
      const mesh = itemMesh(kind)!;
      const size = new THREE.Box3().setFromObject(mesh).getSize(new THREE.Vector3());
      expect(Math.max(size.x, size.y, size.z), kind).toBeLessThan(0.6);
      expect(size.y, `${kind} rests on the ground`).toBeGreaterThan(0);
      expect(new THREE.Box3().setFromObject(mesh).min.y, `${kind} rests on y = 0`).toBeCloseTo(0, 6);
    }
  });

  it('draws them on the ground in their own colours, as one instanced mesh a kind', () => {
    for (const kind of KINDS) {
      const scene = new THREE.Scene();
      const layer = new ItemLayer(scene);
      layer.upsert({ id: `${kind}#1`, kind, pos: { x: 0, y: 0, h: 1 }, vel: null, heldBy: null, owner: null, meta: {} });
      layer.update();
      const meshes: THREE.InstancedMesh[] = [];
      scene.traverse((o) => { if (o instanceof THREE.InstancedMesh) meshes.push(o); });
      expect(meshes, kind).toHaveLength(1);
      expect((meshes[0].material as THREE.MeshLambertMaterial).vertexColors, kind).toBe(true);
    }
  });
});

describe('Task 8.0e (Ruling IX): a planted sapling visibly grows', () => {
  const DAY = 3600;
  const sapling = (plantedAt: number): WorldObject =>
    ({ id: 'sapling#7', kind: 'sapling', name: 'sapling', pos: { x: 3, y: 4, h: 1 }, radius: 0.25, state: { plantedAt, planter: 'agent-1' } });
  /** How tall the drawn sapling is, from its spot (metres). */
  function height(scene: THREE.Scene): number {
    scene.updateMatrixWorld(true);
    return new THREE.Box3().setFromObject(scene).max.y - 1;
  }

  it('is small, then medium, then a young tree over the day it takes to grow, from when it was planted', () => {
    expect(saplingStage(100, 100, DAY)).toBe('small');
    expect(saplingStage(100, 100 + DAY * 0.32, DAY)).toBe('small');
    expect(saplingStage(100, 100 + DAY * 0.34, DAY)).toBe('medium');
    expect(saplingStage(100, 100 + DAY * 0.66, DAY)).toBe('medium');
    expect(saplingStage(100, 100 + DAY * 0.67, DAY)).toBe('young');
    expect(saplingStage(100, 100 + DAY * 5, DAY)).toBe('young');                 // waiting for room to grow: it stays a young tree
    expect(saplingStage(100, 50, DAY)).toBe('small');                            // a replay seeking to before the planting
    expect(saplingStage(Number.NaN, 500, DAY)).toBe('small');
    expect(saplingStage(0, 500, 0)).toBe('small');
  });

  it('draws each stage taller than the last on its spot, and small again when the picture goes back in time', () => {
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, false);
    layer.upsert(sapling(1000));
    layer.setIslandTime(1000, DAY);
    const small = height(scene);
    layer.setIslandTime(1000 + DAY * 0.5, DAY);
    const medium = height(scene);
    layer.setIslandTime(1000 + DAY * 0.9, DAY);
    const young = height(scene);
    expect(small).toBeLessThan(0.7);                                             // knee-high, as before
    expect(medium).toBeGreaterThan(small + 0.3);
    expect(young).toBeGreaterThan(medium + 0.5);
    expect(young).toBeLessThan(3);                                               // smaller than the oak it becomes
    scene.updateMatrixWorld(true);
    const c = new THREE.Box3().setFromObject(scene).getCenter(new THREE.Vector3());
    expect(Math.hypot(c.x - 3, c.z - 4)).toBeLessThan(0.15);
    layer.setIslandTime(1000 + DAY * 0.1, DAY);
    expect(height(scene)).toBeCloseTo(small, 6);
  });

  it('grows in steps with nothing moving in between, the same under reduced motion', () => {
    const heights = [false, true].map((reduced) => {
      const scene = new THREE.Scene();
      const layer = new ObjectLayer(scene, reduced);
      layer.upsert(sapling(0));
      layer.setIslandTime(DAY * 0.5, DAY);
      const h = height(scene);
      for (let n = 0; n < 30; n++) layer.update(0.1);
      expect(height(scene)).toBe(h);
      return h;
    });
    expect(heights[1]).toBe(heights[0]);
  });

  it('a sapling upserted later (it was planted while the view was open) is drawn at its stage at once', () => {
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, true);
    layer.setIslandTime(DAY * 0.9, DAY);
    layer.upsert(sapling(0));
    expect(height(scene)).toBeGreaterThan(1.2);
  });
});

describe('Task 8.1: a thing in an agent\'s hands is drawn there, not where it lay', () => {
  it('stops drawing an item on the ground while the live state says an agent holds it, and draws it again once let go', () => {
    const scene = new THREE.Scene();
    const layer = new ItemLayer(scene);
    for (const id of ['ball#1', 'ball#2']) layer.upsert({ id, kind: 'ball', pos: { x: 0, y: 0, h: 1 }, vel: null, heldBy: null, owner: null, meta: {} });
    layer.update();
    const count = (): number => {
      let n = 0;
      scene.traverse((o) => { if (o instanceof THREE.InstancedMesh) n += o.count; });
      return n;
    };
    expect(count()).toBe(2);
    layer.setHeld(['ball#1']);
    layer.update();
    expect(count()).toBe(1);
    layer.setHeld([]);
    layer.update();
    expect(count()).toBe(2);
  });
});

describe('Task 3.5: doors', () => {
  const home = (owner: string | null): WorldObject =>
    ({ id: 'home#2', kind: 'home', name: 'home 2', pos: { x: 10, y: 5, h: 1 }, radius: 2.5, state: { slot: 2, owner, area: { x0: 7.5, x1: 12.5, y0: 2.5, y1: 7.5 } } });
  const door = (open: boolean, slot?: number): WorldObject => ({
    id: slot === undefined ? 'door#9' : 'door#2', kind: 'door', name: 'door', pos: { x: 10, y: 2.625, h: 1 }, radius: 0.5,
    state: { open, closed: true, side: 'north', area: { x0: 7.5, x1: 12.5, y0: 2.5, y1: 7.5 }, ...(slot === undefined ? {} : { slot }) },
  });
  /** The door's slab as drawn: its world box, its turn about the vertical, and its colour. */
  function slabOf(scene: THREE.Scene, id: string): { box: THREE.Box3; yaw: number; colour: number } {
    const slab = scene.getObjectByName(`door-slab:${id}`) as THREE.Mesh;
    slab.updateWorldMatrix(true, false);
    const q = new THREE.Quaternion();
    slab.getWorldQuaternion(q);
    return { box: new THREE.Box3().setFromObject(slab), yaw: new THREE.Euler().setFromQuaternion(q, 'YXZ').y, colour: (slab.material as THREE.MeshLambertMaterial).color.getHex() };
  }

  it("draws a door slab, turned when open, in its owner's colour", () => {
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, true);
    layer.set([home('agent-2'), door(false, 2)]);
    const shut = slabOf(scene, 'door#2');
    const size = shut.box.getSize(new THREE.Vector3());
    // 1.0 m along the wall (x: a north wall runs east-west), 2.25 m tall, 0.1 m thick, on the floor, on the wall line.
    expect(size.x).toBeCloseTo(1.0, 5);
    expect(size.y).toBeCloseTo(2.25, 5);
    expect(size.z).toBeCloseTo(0.1, 5);
    expect(shut.box.min.y).toBeCloseTo(1, 5);
    expect((shut.box.min.z + shut.box.max.z) / 2).toBeCloseTo(2.625, 5);
    expect(shut.colour).toBe(AGENT_COLOURS.blue);

    layer.upsert(door(true, 2));
    const open = slabOf(scene, 'door#2');
    expect(Math.abs(Math.abs(open.yaw - shut.yaw) - Math.PI / 2)).toBeLessThan(1e-6);
    const openSize = open.box.getSize(new THREE.Vector3());
    expect(openSize.z).toBeCloseTo(1.0, 5);                       // it swung into the room (south, map y up: three z up)
    expect(open.box.min.z).toBeGreaterThan(2.5);

    // The home changes hands (Homes.assign after the island loads): its door is drawn again in the new owner's colour.
    layer.upsert(home('agent-3'));
    expect(slabOf(scene, 'door#2').colour).toBe(AGENT_COLOURS.green);
    layer.upsert(door(false));
    layer.upsert(home(null));
    expect(slabOf(scene, 'door#2').colour).toBe(slabOf(scene, 'door#9').colour);    // nobody's: plank brown
  });

  it("a building's door, or a home's with nobody in it, is plank brown", () => {
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, true);
    layer.set([door(false), home(null), door(false, 2)]);
    const brown = slabOf(scene, 'door#9').colour;
    expect(slabOf(scene, 'door#2').colour).toBe(brown);
    expect(Object.values(AGENT_COLOURS)).not.toContain(brown);
  });

  // Housekeeping part 2 (Task 5.9's review): a door an agent hangs in a doorway it built (Task 3.9: `owner`, no slot) is
  // painted as the sim says whose it is, like a chest it sets down: in a home, the home owner's colour; else its maker's.
  it("a door an agent hung in a doorway it built: its maker's colour, or the home owner's inside a home", () => {
    const hung = (id: string, x: number, y: number): WorldObject => ({
      id, kind: 'door', name: 'door', pos: { x, y, h: 1 }, radius: 0.5, state: { open: false, closed: true, side: 'west', owner: 'agent-4', built: true, room: [] },
    });
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, true);
    layer.set([home('agent-2'), hung('door#20', 30, 30), hung('door#21', 10, 5)]);
    expect(slabOf(scene, 'door#20').colour).toBe(AGENT_COLOURS[colorOfAgent('agent-4')]);     // its own hut, out of any home
    expect(slabOf(scene, 'door#21').colour).toBe(AGENT_COLOURS.blue);                        // an inner doorway in agent-2's home
    layer.upsert(home('agent-3'));                                                           // the home changes hands
    expect(slabOf(scene, 'door#21').colour).toBe(AGENT_COLOURS.green);
  });
});

// ---------- Task 5.9: doors swing, chest lids open, blankets on the beds ----------

describe('Task 5.9: doors swing', () => {
  const area = { x0: 7.5, x1: 12.5, y0: 2.5, y1: 7.5 };
  const home = (owner: string | null): WorldObject =>
    ({ id: 'home#2', kind: 'home', name: 'home 2', pos: { x: 10, y: 5, h: 1 }, radius: 2.5, state: { slot: 2, owner, area } });
  const door = (open: boolean, side = 'north', id = 'door#2'): WorldObject => ({
    id, kind: 'door', name: 'door', pos: { x: 10, y: 2.625, h: 1 }, radius: 0.5, state: { open, closed: true, side, area, slot: 2 },
  });
  /** The slab's turn about the vertical (radians), as drawn. */
  const yawOf = (scene: THREE.Scene, id = 'door#2'): number => {
    const slab = scene.getObjectByName(`door-slab:${id}`)!;
    slab.updateWorldMatrix(true, false);
    return new THREE.Euler().setFromQuaternion(slab.getWorldQuaternion(new THREE.Quaternion()), 'YXZ').y;
  };
  /** The short way round between two turns (radians, 0..π). */
  const apart = (a: number, b: number): number => Math.abs(((((a - b) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);

  it('a door swings, it does not jump: partway after a frame or two, open by 0.3 s', () => {
    // The brief's "about halfway at 0.15 s": on the strong ease-out a door is 97% open by then, so the frames that show it
    // partway are the first few.
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, false);
    layer.set([home('agent-2'), door(false)]);
    const shut = yawOf(scene);
    layer.upsert(door(true));
    expect(yawOf(scene)).toBeCloseTo(shut, 9);                       // the same mesh, not yet turned
    layer.update(1 / 30);
    const part = apart(yawOf(scene), shut);
    expect(part).toBeGreaterThan(0.2);
    expect(part).toBeLessThan(Math.PI / 2 - 0.2);
    layer.update(0.3 - 1 / 30);
    expect(apart(yawOf(scene), shut)).toBeCloseTo(Math.PI / 2, 6);
    // Settled, it is drawn as Stage 3 drew an open door: swung into the room.
    const box = new THREE.Box3().setFromObject(scene.getObjectByName('door-slab:door#2')!);
    expect(box.getSize(new THREE.Vector3()).z).toBeCloseTo(1.0, 5);
    expect(box.min.z).toBeGreaterThan(2.5);
    // Shut again: back over 0.45 s.
    layer.upsert(door(false));
    layer.update(0.2);
    expect(apart(yawOf(scene), shut)).toBeGreaterThan(0.05);
    layer.update(0.25);
    expect(apart(yawOf(scene), shut)).toBeLessThan(1e-6);
  });

  it('turns the short way into the room, in every wall', () => {
    for (const side of ['north', 'south', 'east', 'west']) {
      const scene = new THREE.Scene();
      const layer = new ObjectLayer(scene, false);
      layer.set([home(null), door(false, side)]);
      const shut = yawOf(scene);
      layer.upsert(door(true, side));
      layer.update(0.3);
      const open = yawOf(scene);
      expect(apart(open, shut), side).toBeCloseTo(Math.PI / 2, 6);
      layer.upsert(door(false, side));
      for (let t = 0; t < 0.45; t += 0.05) {
        layer.update(0.05);
        const y = yawOf(scene);
        expect(apart(y, shut) + apart(y, open), `${side} mid-swing`).toBeCloseTo(Math.PI / 2, 6);   // on the quarter between
      }
    }
  });
});

describe('Task 5.9: chests and blankets', () => {
  const DIMS = { nx: 48, ny: 48, nh: 12, x0: 0, y0: 0, h0: 0 };
  /** A home (4 m square, owned by agent-2) on a stone floor: its back wall, a private chest against it and a bed. A common chest outside. */
  function island() {
    const g = new VoxelGrid(DIMS);
    for (let i = 0; i < 48; i++) for (let j = 0; j < 48; j++) g.set(i, j, 0, B.Stone);
    for (let i = 0; i < 16; i++) for (let k = 1; k <= 8; k++) g.set(i, 0, k, B.Planks);       // the home's north wall
    const fill = (i0: number, i1: number, j0: number, j1: number, k: number, b: number, out: number[]): void => {
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) { g.set(i, j, k, b); out.push(g.index(i, j, k)); }
    };
    const chestCells: number[] = [], commonCells: number[] = [], bedCells: number[] = [];
    fill(8, 10, 1, 2, 1, B.Planks, chestCells); fill(8, 10, 1, 2, 2, B.Log, chestCells);       // 0.75 × 0.5 m against the wall
    fill(30, 33, 30, 31, 1, B.Planks, commonCells); fill(30, 33, 30, 31, 2, B.Log, commonCells);
    // The bed: a frame, a mattress, and at its north end a headboard and a pillow a block above the mattress.
    fill(1, 4, 1, 8, 1, B.Planks, bedCells); fill(1, 4, 1, 8, 2, B.Cloth, bedCells);
    fill(1, 4, 1, 1, 3, B.Planks, bedCells); fill(1, 4, 2, 3, 3, B.Cloth, bedCells);
    const home = (owner: string | null): WorldObject =>
      ({ id: 'home#1', kind: 'home', name: 'home 1', pos: { x: 2, y: 2, h: 0.25 }, radius: 2, state: { slot: 1, owner, area: { x0: 0, x1: 4, y0: 0, y1: 4 } } });
    const chest = (items: { id: string }[] = []): WorldObject =>
      ({ id: 'chest#2', kind: 'chest', name: 'chest', pos: { x: 2.375, y: 0.5, h: 0.25 }, radius: 0.5, state: { items, cells: chestCells } });
    const common = (items: { id: string }[] = []): WorldObject =>
      ({ id: 'chest#1', kind: 'chest', name: 'chest', pos: { x: 8, y: 7.75, h: 0.25 }, radius: 0.5, state: { items, common: true, cells: commonCells } });
    const bed: WorldObject = { id: 'bed#1', kind: 'bed', name: 'bed', pos: { x: 0.75, y: 1.25, h: 0.25 }, radius: 1, state: { cells: bedCells } };
    return { g, home, chest, common, bed };
  }
  const lid = (scene: THREE.Scene, id = 'chest#2'): number => 0 - scene.getObjectByName(`chest-lid:${id}`)!.rotation.x;
  const body = (scene: THREE.Scene, id: string): THREE.Mesh => scene.getObjectByName(`chest-body:${id}`) as THREE.Mesh;
  /** Whether any corner of the mesh is coloured `hex` (its vertex colours are linear). */
  const hasColour = (m: THREE.Mesh, hex: number): boolean => {
    const c = new THREE.Color(hex), col = m.geometry.getAttribute('color');
    for (let v = 0; v < col.count; v++) if (Math.abs(col.getX(v) - c.r) + Math.abs(col.getY(v) - c.g) + Math.abs(col.getZ(v) - c.b) < 1e-4) return true;
    return false;
  };
  const named = (scene: THREE.Scene): string[] => {
    const out: string[] = [];
    scene.traverse((o) => { if (/^(door-slab|chest-body|chest-lid):/.test(o.name)) out.push(o.name); });
    return out;
  };
  const area = { x0: 0, x1: 4, y0: 0, y1: 4 };
  const door = (open: boolean): WorldObject =>
    ({ id: 'door#1', kind: 'door', name: 'door', pos: { x: 2, y: 3.875, h: 0.25 }, radius: 0.5, state: { open, side: 'south', area, slot: 1 } });

  it("a chest whose contents change opens its lid once; a private chest's plate is its owner's colour; a common chest has none", () => {
    const { g, home, chest, common } = island();
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, false);
    layer.setGrid(g);
    layer.set([home('agent-2'), chest(), common()]);
    layer.update(0.5);
    expect(lid(scene)).toBe(0);                                       // nothing opens as the island loads
    expect(body(scene, 'chest#2').userData.plate).toBe(AGENT_COLOURS.blue);
    expect(hasColour(body(scene, 'chest#2'), AGENT_COLOURS.blue)).toBe(true);
    expect(body(scene, 'chest#1').userData.plate).toBeNull();
    for (const c of Object.values(AGENT_COLOURS)) expect(hasColour(body(scene, 'chest#1'), c)).toBe(false);
    // Drawn where its voxels were: the footprint of its cells, on the floor, half a metre high.
    const b = new THREE.Box3().setFromObject(scene.getObjectByName('chest:chest#2')!);
    expect(b.min.x).toBeCloseTo(2, 2); expect(b.max.x).toBeCloseTo(2.75, 2);
    expect(b.min.y).toBeCloseTo(0.25, 2); expect(b.max.y).toBeCloseTo(0.75, 2);
    // Something goes in: the lid opens, holds, and shuts, once.
    layer.upsert(chest([{ id: 'stone#1' }]));
    layer.update(0.25);
    expect(lid(scene)).toBeCloseTo(1.2, 6);
    layer.update(0.6);
    expect(lid(scene)).toBeCloseTo(1.2, 6);
    layer.update(0.51);
    expect(lid(scene)).toBe(0);
    layer.update(2);
    expect(lid(scene)).toBe(0);
    layer.upsert(chest([{ id: 'stone#1' }]));                         // the same things: it stays shut
    layer.update(0.25);
    expect(lid(scene)).toBe(0);
    // Taken out again while the lid is shutting: it opens again from where it is, with no jump.
    layer.upsert(chest([]));
    layer.update(1.2);
    const shutting = lid(scene);
    expect(shutting).toBeGreaterThan(0);
    expect(shutting).toBeLessThan(1.2);
    layer.upsert(chest([{ id: 'stone#1' }]));
    expect(lid(scene)).toBeCloseTo(shutting, 6);
    layer.update(1 / 60);
    expect(lid(scene)).toBeGreaterThan(shutting);
    // The home changes hands: the plate is repainted, and the lid doesn't open for it.
    layer.update(2);
    layer.upsert(home('agent-3'));
    expect(body(scene, 'chest#2').userData.plate).toBe(AGENT_COLOURS.green);
    layer.update(0.25);
    expect(lid(scene)).toBe(0);
  });

  it('a door or chest removed mid-animation is dropped cleanly', () => {
    const { g, home, chest } = island();
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, false);
    layer.setGrid(g);
    layer.set([home('agent-2'), door(false), chest()]);
    layer.upsert(door(true));
    layer.upsert(chest([{ id: 'fish#1' }]));
    layer.update(0.1);
    layer.remove('door#1');
    layer.remove('chest#2');
    expect(() => { layer.update(0.1); layer.update(2); }).not.toThrow();
    expect(named(scene)).toEqual([]);
    // Upserted again, each is drawn afresh, at rest: the door open, the lid shut.
    layer.upsert(door(true));
    layer.upsert(chest([{ id: 'fish#1' }]));
    layer.update(0.1);
    expect(lid(scene)).toBe(0);
    expect(named(scene).sort()).toEqual(['chest-body:chest#2', 'chest-lid:chest#2', 'door-slab:door#1']);
  });

  it('a change caught up by a seek is drawn at rest: the door at its state, the lid shut (Task 5.9)', () => {
    const { g, home, chest } = island();
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, false);
    layer.setGrid(g);
    layer.set([home('agent-2'), door(false), chest()]);
    const slab = () => scene.getObjectByName('door-slab:door#1')!.parent!.rotation.y;
    const shut = slab();
    layer.upsert(door(true));
    layer.update(0.05);                                                 // mid-swing, then a seek
    layer.upsert(door(true), true);
    expect(Math.abs(slab() - shut)).toBeCloseTo(Math.PI / 2, 9);       // at rest at once, not left mid-swing
    layer.upsert(chest([{ id: 'fish#1' }]), true);
    layer.update(0.25);
    expect(lid(scene)).toBe(0);                                         // no lid opening for a change it skipped past
    layer.upsert(chest([{ id: 'fish#1' }, { id: 'fish#2' }]));         // played on: the next change opens it
    layer.update(0.25);
    expect(lid(scene)).toBeCloseTo(1.2, 6);
  });

  it('under reduced motion doors and lids snap', () => {
    const { g, home, chest } = island();
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, true);
    layer.setGrid(g);
    layer.set([home('agent-2'), door(false), chest()]);
    const slab = () => scene.getObjectByName('door-slab:door#1')!.parent!.rotation.y;
    const shut = slab();
    layer.upsert(door(true));
    expect(Math.abs(slab() - shut)).toBeCloseTo(Math.PI / 2, 9);       // open at once, no update needed
    layer.upsert(chest([{ id: 'fish#1' }]));
    expect(lid(scene)).toBe(1.2);                                       // open at once, held, then shut at once
    layer.update(1.0);
    expect(lid(scene)).toBe(1.2);
    layer.update(0.4);
    expect(lid(scene)).toBe(0);
  });

  it("a bed in a home gets a blanket in its owner's colour over the foot of its mattress, raised over whoever sleeps in it", () => {
    const { g, home, bed } = island();
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, false);
    layer.setGrid(g);
    layer.set([home('agent-2'), bed]);
    const blankets = scene.getObjectByName('blankets') as THREE.InstancedMesh;
    expect(blankets.count).toBe(1);
    const colour = new THREE.Color();
    blankets.getColorAt(0, colour);
    expect(colour.getHex()).toBe(new THREE.Color(AGENT_COLOURS.blue).getHex());
    const boxOf = (): THREE.Box3 => {
      const m = new THREE.Matrix4();
      blankets.getMatrixAt(0, m);
      return new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5)).applyMatrix4(m);
    };
    // The bed runs north-south, its pillow at the north end (y 0.5 to 1): the blanket covers its foot, short of the pillow.
    const flat = boxOf();
    expect(flat.max.z).toBeCloseTo(2.25, 2);                            // to the foot of the bed
    expect(flat.min.z).toBeGreaterThan(1.0 - 1e-6);                     // never over the pillow
    expect(flat.max.z - flat.min.z).toBeGreaterThan(0.75);
    expect(flat.max.y).toBeLessThan(0.75 + 0.1);                        // lying flat on the mattress (its top at 0.75)
    expect(flat.min.x).toBeLessThan(0.25); expect(flat.max.x).toBeGreaterThan(1.25);   // over both sides of the bed
    layer.setBedsInUse(new Map([['bed#1', 1]]));
    expect(boxOf().max.y).toBeGreaterThan(0.75 + 0.4);                   // over a body lying on it
    layer.setBedsInUse(new Map([['bed#1', 2]]));
    expect(boxOf().max.x - boxOf().min.x).toBeGreaterThan(flat.max.x - flat.min.x + 0.4);   // two under it: wider
    layer.setBedsInUse(new Map());
    expect(boxOf().max.y).toBeCloseTo(flat.max.y, 6);
    // Nobody's home: an undyed blanket. The home changes hands: the blanket is its new owner's colour.
    layer.upsert(home(null));
    blankets.getColorAt(0, colour);
    expect(Object.values(AGENT_COLOURS).map((c) => new THREE.Color(c).getHex())).not.toContain(colour.getHex());
    layer.upsert(home('agent-3'));
    blankets.getColorAt(0, colour);
    expect(colour.getHex()).toBe(new THREE.Color(AGENT_COLOURS.green).getHex());
  });

  // Final review (view M5): what one island showed is not kept for the next.
  it('a new island starts with nobody in its beds: the blanket lies flat until a frame says who sleeps there', () => {
    const { g, home, bed } = island();
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, false);
    layer.setGrid(g);
    layer.set([home('agent-2'), bed]);
    const top = (): number => {
      const m = new THREE.Matrix4();
      (scene.getObjectByName('blankets') as THREE.InstancedMesh).getMatrixAt(0, m);
      return new THREE.Box3(new THREE.Vector3(-0.5, -0.5, -0.5), new THREE.Vector3(0.5, 0.5, 0.5)).applyMatrix4(m).max.y;
    };
    const flat = top();
    layer.setBedsInUse(new Map([['bed#1', 1]]));
    expect(top()).toBeGreaterThan(flat + 0.3);
    layer.set([home('agent-2'), bed]);                                   // a replay going back loads the island again
    expect(top()).toBeCloseTo(flat, 6);
    layer.setBedsInUse(new Map([['bed#1', 1]]));                         // and its first frame says who lies there
    expect(top()).toBeGreaterThan(flat + 0.3);
  });

  it('a home taken away leaves its door nobody\'s; brought back with the same owner, the door is painted again', () => {
    const { g, home } = island();
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, true);
    layer.setGrid(g);
    layer.set([home('agent-2'), door(false)]);
    const paint = (): number => ((scene.getObjectByName('door-slab:door#1') as THREE.Mesh).material as THREE.MeshLambertMaterial).color.getHex();
    expect(paint()).toBe(AGENT_COLOURS.blue);
    layer.remove('home#1');
    expect(Object.values(AGENT_COLOURS)).not.toContain(paint());         // plank brown: nobody's
    layer.upsert(home('agent-2'));
    expect(paint()).toBe(AGENT_COLOURS.blue);
  });
});

// It builds a Big island and a Full one, which took over 5 s in the full suite (housekeeping part 2), as H1's other
// island-building tests did.
describe('Task 5.9 on a version-1 island (an old run)', { timeout: 60_000 }, () => {
  it("an old run's Big homes (no area) get blankets and chest plates in their owners' colours; the Full cabin's chest is hidden and drawn shut", () => {
    const gen = generateWorld({ ...bigWorld(1), worldgenVersion: 1 });
    const objects = gen.objects.map((o) => (o.kind === 'home' ? { ...o, state: { ...o.state, owner: `agent-${o.state.slot}` } } : o));
    const homes = objects.filter((o) => o.kind === 'home');
    expect(homes.length).toBe(5);
    expect(homes.every((o) => o.state.area === undefined)).toBe(true);      // version 1: its slot's rectangle (BIG.homes)
    const scene = new THREE.Scene();
    const layer = new ObjectLayer(scene, false);
    layer.setGrid(gen.grid);
    expect(() => { layer.set(objects); layer.update(0.5); }).not.toThrow();
    const ownerAt = (o: WorldObject): number => {
      const k = BIG.homes.findIndex((r) => o.pos.x > r.x0 && o.pos.x < r.x1 && o.pos.y > r.y0 && o.pos.y < r.y1);
      return AGENT_COLOURS[colorOfAgent(`agent-${k + 1}`)];
    };
    // Each home's bed has its blanket in its owner's colour.
    const blankets = scene.getObjectByName('blankets') as THREE.InstancedMesh;
    const beds = blankets.userData.beds as string[];
    expect(beds.length).toBe(5);
    const colour = new THREE.Color();
    beds.forEach((id, n) => {
      blankets.getColorAt(n, colour);
      expect(colour.getHex(), id).toBe(new THREE.Color(ownerAt(objects.find((o) => o.id === id)!)).getHex());
    });
    // Each home's chest has its owner's plate.
    for (const chest of objects.filter((o) => o.kind === 'chest' && BIG.homes.some((r) => o.pos.x > r.x0 && o.pos.x < r.x1 && o.pos.y > r.y0 && o.pos.y < r.y1))) {
      expect((scene.getObjectByName(`chest-body:${chest.id}`) as THREE.Mesh).userData.plate, chest.id).toBe(ownerAt(chest));
    }
    // The Full island's cabin chest (version 1: no items list, nobody's) is hidden and drawn, its lid shut.
    const full = generateWorld({ ...fullWorld(1), worldgenVersion: 1 });
    const cabin = full.objects.find((o) => o.kind === 'chest')!;
    expect(cabin.state.items).toBeUndefined();
    for (const c of cabin.state.cells as number[]) expect(chestHiddenCells(full.objects).has(c)).toBe(true);
    const fullScene = new THREE.Scene();
    const fullLayer = new ObjectLayer(fullScene, false);
    fullLayer.setGrid(full.grid);
    fullLayer.set(full.objects);
    fullLayer.update(0.5);
    expect(0 - fullScene.getObjectByName(`chest-lid:${cabin.id}`)!.rotation.x).toBe(0);
    expect((fullScene.getObjectByName(`chest-body:${cabin.id}`) as THREE.Mesh).userData.plate).toBeNull();
  });
});
