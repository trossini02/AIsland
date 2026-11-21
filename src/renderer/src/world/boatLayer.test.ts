import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { fullWorld } from '../../../shared/config';
import type { WorldObject } from '../../../shared/entities';
import { generateWorld } from '../../../sim/worldgen';
import { BoatLayer, underDeck } from './boatLayer';

/** The deck of the dock and the pier: its top is 0.75 m over the sea and it is one 0.25 m cell thick. */
const DECK_UNDERSIDE = 0.5;

const moored = (id: string, x: number, y: number, stop = 'port'): WorldObject =>
  ({ id, kind: 'boat', name: 'boat', pos: { x, y, h: 0 }, radius: 1.25, state: { stop, riderId: null } });
const sailing = (x: number, y: number, riderId: string | null = null): WorldObject => ({
  id: 'boat#1', kind: 'boat', name: 'boat', pos: { x, y, h: 0 }, radius: 1.25,
  state: { stop: null, riderId, voyage: { from: 'port', to: 'pier', start: { x: 55, y: 7 }, dest: { x: 5, y: 55.8 }, along: 0 } },
});

/** Where the layer drew a boat, in map metres (three.js x and z). */
const where = (layer: BoatLayer, id: string): { x: number; y: number } => {
  const r = layer.rootOf(id)!;
  return { x: r.position.x, y: r.position.z };
};
const boxOf = (layer: BoatLayer, id: string): THREE.Box3 => {
  const r = layer.rootOf(id)!;
  r.updateWorldMatrix(true, true);
  return new THREE.Box3().setFromObject(r);
};

describe('BoatLayer (Task 5.4)', () => {
  it('shows each boat as a low hull: under the dock and pier decks, inside its radius, clear of the dock when moored', () => {
    const scene = new THREE.Scene();
    const layer = new BoatLayer(scene);
    layer.set([moored('boat#1', 55, 7), moored('boat#2', 55, 11)], 0);
    expect(layer.count).toBe(2);
    layer.update(0, 0.016);
    for (const id of ['boat#1', 'boat#2']) {
      const box = boxOf(layer, id);
      expect(box.max.y).toBeLessThan(DECK_UNDERSIDE);           // it passes under the decks on its way round
      expect(box.min.y).toBeLessThan(0);                        // it sits in the water
      expect(Math.max(box.max.x - box.min.x, box.max.z - box.min.z)).toBeLessThanOrEqual(2 * 1.25);
    }
    // A moored boat lies bow to the island, so at the Full port (dock y 8 to 10) neither touches the deck.
    expect(boxOf(layer, 'boat#1').max.z).toBeLessThan(8);
    expect(boxOf(layer, 'boat#2').min.z).toBeGreaterThan(10);
    layer.remove('boat#2');
    expect(layer.count).toBe(1);
    layer.dispose();
    expect(scene.children).toHaveLength(0);
  });

  it('glides between its updates, a second apart, carries on its way until the next one, and stops where it moors', () => {
    const layer = new BoatLayer(new THREE.Scene());
    layer.set([moored('boat#1', 55, 7)], 10);
    layer.upsert(sailing(55, 7), 10);                           // it sets off
    layer.upsert(sailing(55, 10), 11);
    layer.update(10.5, 0.016);
    expect(where(layer, 'boat#1').y).toBeCloseTo(8.5, 5);
    layer.update(11.5, 0.016);                                  // past its newest update: on at the same speed
    expect(where(layer, 'boat#1').y).toBeCloseTo(11.5, 5);
    layer.upsert(moored('boat#1', 55, 12, 'pier'), 12);
    layer.update(14, 0.016);
    expect(where(layer, 'boat#1').x).toBeCloseTo(55, 5);
    expect(where(layer, 'boat#1').y).toBeCloseTo(12, 5);
  });

  it('turns its bow the way it is going', () => {
    const layer = new BoatLayer(new THREE.Scene());
    layer.set([sailing(55, 7)], 10);
    layer.upsert(sailing(55, 10), 11);
    for (let t = 10.1; t < 11; t += 0.1) layer.update(t, 0.1);
    // Bearing 180 (south, +y on the map) is three.js +Z, where the model's bow points before it is turned.
    expect(Math.cos(layer.rootOf('boat#1')!.rotation.y)).toBeGreaterThan(0.99);
  });

  it('draws a boat with its rider aboard under the rider; the rider sits only once it is in the boat', () => {
    const layer = new BoatLayer(new THREE.Scene());
    layer.set([sailing(55, 7, 'agent-1')], 10);
    layer.upsert(sailing(55, 10, 'agent-1'), 11);
    layer.update(10.5, 0.016);
    expect(layer.seat('agent-1', { x: 47, y: 9 }, 90)).toBe(false);     // still hopping in from the landing
    expect(layer.seat('agent-2', { x: 55, y: 8.5 }, 180)).toBe(false);  // not its boat
    expect(layer.seat('agent-1', { x: 55.2, y: 8.6 }, 170)).toBe(true);
    expect(where(layer, 'boat#1')).toEqual({ x: 55.2, y: 8.6 });
  });

  /** Which way the boat's bow points, as a map direction (x east, y south). */
  const bow = (layer: BoatLayer): { x: number; y: number } => {
    const a = layer.rootOf('boat#1')!.rotation.y;
    return { x: Math.sin(a), y: Math.cos(a) };
  };

  it('a boat that comes in to moor at the port lies bow to the island again, clear of the dock', () => {
    const layer = new BoatLayer(new THREE.Scene());
    layer.set([sailing(55.6, 14)], 10);                         // coming up from the south
    layer.upsert(sailing(55.3, 11.5), 11);
    for (let t = 10.1; t < 11; t += 0.1) layer.update(t, 0.1);
    expect(bow(layer).y).toBeLessThan(-0.9);                    // heading north as it comes
    layer.upsert(moored('boat#1', 55, 11, 'port'), 11.2);
    for (let t = 11; t < 13.5; t += 0.1) layer.update(t, 0.1);
    expect(bow(layer).x).toBeLessThan(-0.95);                   // moored: bow west, to the island
  });

  it('a boat that jumps to the port (a new island at a reset) lies bow to the island at once', () => {
    const layer = new BoatLayer(new THREE.Scene());
    layer.set([sailing(20, 50)], 10);
    layer.upsert(sailing(23, 50), 11);
    for (let t = 10.1; t < 11; t += 0.1) layer.update(t, 0.1);
    expect(bow(layer).x).toBeGreaterThan(0.9);                  // heading east
    layer.upsert(moored('boat#1', 55, 7, 'port'), 11.5);
    layer.update(11.6, 0.016);
    expect(bow(layer).x).toBeLessThan(-0.95);
  });

  it('puts a boat straight at its new spot when it jumps there (a new island at a reset)', () => {
    const layer = new BoatLayer(new THREE.Scene());
    layer.set([sailing(20, 50)], 10);
    layer.upsert(sailing(23, 50), 11);
    layer.upsert(moored('boat#1', 55, 7), 11.5);
    layer.update(11.2, 0.016);
    expect(where(layer, 'boat#1')).toEqual({ x: 55, y: 7 });
  });
});

describe('underDeck (Task 5.4)', () => {
  const grid = generateWorld(fullWorld(1)).grid;
  it('is true under the Full dock\'s end and the pier, where the boats\' ring passes, and false out at sea', () => {
    expect(underDeck(grid, 55.27, 9, 0.25)).toBe(true);     // the ring under the dock's end
    expect(underDeck(grid, 0.5, 56, 0.25)).toBe(true);      // the ring under the pier
    expect(underDeck(grid, 55, 7, 0.25)).toBe(false);       // the port's moorings, beside the dock
    expect(underDeck(grid, 48.5, 28, 0.25)).toBe(false);
  });
});
