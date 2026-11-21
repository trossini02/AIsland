import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { B, BLOCKS } from '../../../shared/blocks';
import { colorOfAgent } from '../../../shared/config';
import type { Item, ItemKind, WorldObject } from '../../../shared/entities';
import type { Pos, XY } from '../../../shared/geometry';
import { SAPLING_GROW_DAYS } from '../../../shared/rules';
import { CELL, type VoxelGrid } from '../../../sim/voxels';
import { BIG } from '../../../sim/worldgen/bigLayout';
import { AGENT_COLOURS } from './agentColours';
import {
  DOOR_OPEN, LID, bedFrame, blanketBox, chestFrame, doorAngle, lidAgain, lidAngle, lidDone, type BedFrame, type BedPose,
} from './furniture';

/** How each loose item looks: a box (w, h, d in metres) in one colour. Original, simple shapes. */
const ITEM_LOOKS: Record<ItemKind, { size: [number, number, number]; colour: number }> = {
  block: { size: [0.25, 0.25, 0.25], colour: 0x9a9ca3 },
  stone: { size: [0.14, 0.09, 0.12], colour: 0x8a8b92 },
  big_rock: { size: [1.0, 0.75, 0.9], colour: 0x6f6e76 },
  ball: { size: [0.24, 0.24, 0.24], colour: 0xf06a3c },
  stick: { size: [0.6, 0.05, 0.05], colour: 0x8a6440 },
  shell: { size: [0.1, 0.05, 0.08], colour: 0xf3d6c8 },
  berries: { size: [0.1, 0.08, 0.1], colour: 0x9b2f5e },
  fish: { size: [0.3, 0.08, 0.1], colour: 0x8fb4c8 },
  cooked_fish: { size: [0.3, 0.08, 0.1], colour: 0xc0763a },
  mushroom: { size: [0.1, 0.12, 0.1], colour: 0xd8553f },
  seed: { size: [0.06, 0.04, 0.06], colour: 0xb89a5a },
  vegetable: { size: [0.14, 0.12, 0.14], colour: 0xe08a2c },
  running_shoes: { size: [0.28, 0.12, 0.14], colour: 0x2fb5c8 },
  pickaxe: { size: [0.5, 0.08, 0.08], colour: 0x7a7e86 },
  fishing_rod: { size: [1.2, 0.04, 0.04], colour: 0x9a7448 },
  mystery_box: { size: [0.4, 0.4, 0.4], colour: 0xa65ad0 },
  log: { size: [0.9, 0.25, 0.25], colour: 0x6e4a2e },
  plank: { size: [0.9, 0.06, 0.25], colour: 0xc79a5b },
  stone_block: { size: [0.25, 0.25, 0.25], colour: 0x84868e },
  dirt: { size: [0.18, 0.12, 0.18], colour: 0x8a6547 },
  sand: { size: [0.18, 0.1, 0.18], colour: 0xe3d49a },
  axe: { size: [0.5, 0.08, 0.08], colour: 0x6b7078 },
  torch: { size: [0.06, 0.45, 0.06], colour: 0xf0a030 },
  soup: { size: [0.22, 0.1, 0.22], colour: 0xb07a46 },
  juice: { size: [0.1, 0.14, 0.1], colour: 0xb8285a },
  flowers: { size: [0.2, 0.3, 0.14], colour: 0xd8404a },
  pearl: { size: [0.05, 0.05, 0.05], colour: 0xf4f0e6 },
  drum: { size: [0.22, 0.18, 0.22], colour: 0x9a5b34 },
  flute: { size: [0.04, 0.04, 0.36], colour: 0xc79a5b },
  // Task 3.9: what craft makes for building with: the door and the chest lie as plank boxes until hung or set down.
  wooden_pickaxe: { size: [0.5, 0.08, 0.08], colour: 0xa87a48 },
  door: { size: [0.5, 0.06, 1.0], colour: 0x7a5434 },
  chest: { size: [0.6, 0.4, 0.4], colour: 0xc79a5b },
  walkie_talkie: { size: [0.08, 0.04, 0.2], colour: 0x2f3440 },   // Task 3.10: drawn by its MODELS entry
};

/** One block of a small voxel model: size and centre (metres, the model rests on y = 0) and its colour. */
export type ModelPart = { s: [number, number, number]; at: [number, number, number]; c: number };

/**
 * Original little models for the items, lying down, their long side along z (a tool's head, a rod's tip, at −z, so a hand
 * holds it by +z); every other kind stays a plain box.
 */
export const MODELS: Partial<Record<ItemKind, ModelPart[]>> = {
  running_shoes: [
    { s: [0.12, 0.06, 0.2], at: [-0.08, 0.03, 0], c: 0x2fb5c8 }, { s: [0.12, 0.06, 0.2], at: [0.08, 0.03, 0], c: 0x2fb5c8 },
    { s: [0.12, 0.05, 0.08], at: [-0.08, 0.085, -0.06], c: 0xf2f4f7 }, { s: [0.12, 0.05, 0.08], at: [0.08, 0.085, -0.06], c: 0xf2f4f7 },
    { s: [0.12, 0.02, 0.2], at: [-0.08, 0.01, 0], c: 0xf2f4f7 }, { s: [0.12, 0.02, 0.2], at: [0.08, 0.01, 0], c: 0xf2f4f7 },
  ],
  pickaxe: [
    { s: [0.05, 0.05, 0.55], at: [0, 0.03, 0], c: 0x8a6440 },
    { s: [0.34, 0.06, 0.07], at: [0, 0.03, -0.26], c: 0x7a7e86 }, { s: [0.06, 0.06, 0.06], at: [-0.2, 0.03, -0.26], c: 0xb9bdc6 },
    { s: [0.06, 0.06, 0.06], at: [0.2, 0.03, -0.26], c: 0xb9bdc6 },
  ],
  // Task 3.9: the wooden pickaxe is the pickaxe with a head of wood (a darker plank, paler tips).
  wooden_pickaxe: [
    { s: [0.05, 0.05, 0.55], at: [0, 0.03, 0], c: 0x8a6440 },
    { s: [0.34, 0.06, 0.07], at: [0, 0.03, -0.26], c: 0xa87a48 }, { s: [0.06, 0.06, 0.06], at: [-0.2, 0.03, -0.26], c: 0xc79a5b },
    { s: [0.06, 0.06, 0.06], at: [0.2, 0.03, -0.26], c: 0xc79a5b },
  ],
  fishing_rod: [
    { s: [0.04, 0.04, 0.9], at: [0, 0.03, 0], c: 0x9a7448 }, { s: [0.06, 0.06, 0.1], at: [0, 0.04, 0.35], c: 0x3a3d44 },
    { s: [0.015, 0.015, 0.3], at: [0, 0.03, -0.6], c: 0xe8e8e8 }, { s: [0.04, 0.04, 0.04], at: [0, 0.03, -0.77], c: 0xd8553f },
  ],
  mystery_box: [
    { s: [0.4, 0.4, 0.4], at: [0, 0.2, 0], c: 0xa65ad0 }, { s: [0.42, 0.08, 0.42], at: [0, 0.36, 0], c: 0x7b3fa8 },
    { s: [0.08, 0.42, 0.08], at: [0, 0.2, 0.2], c: 0xf5d547 }, { s: [0.12, 0.12, 0.04], at: [0, 0.24, 0.21], c: 0xfff2b0 },
  ],
  // Task 7.3's kitchen and finds. A wooden bowl of amber soup with a fleck of herb on top.
  soup: [
    { s: [0.2, 0.03, 0.2], at: [0, 0.015, 0], c: 0x7a5434 }, { s: [0.24, 0.07, 0.04], at: [0, 0.065, 0.1], c: 0x8a6440 },
    { s: [0.24, 0.07, 0.04], at: [0, 0.065, -0.1], c: 0x8a6440 }, { s: [0.04, 0.07, 0.16], at: [0.1, 0.065, 0], c: 0x8a6440 },
    { s: [0.04, 0.07, 0.16], at: [-0.1, 0.065, 0], c: 0x8a6440 }, { s: [0.16, 0.03, 0.16], at: [0, 0.075, 0], c: 0xd99a4e },
    { s: [0.04, 0.02, 0.04], at: [0.03, 0.095, -0.02], c: 0x6aa84f },
  ],
  // A pale cup of berry juice.
  juice: [
    { s: [0.09, 0.02, 0.09], at: [0, 0.01, 0], c: 0xe9e4d8 }, { s: [0.09, 0.11, 0.02], at: [0, 0.075, 0.035], c: 0xe9e4d8 },
    { s: [0.09, 0.11, 0.02], at: [0, 0.075, -0.035], c: 0xe9e4d8 }, { s: [0.02, 0.11, 0.05], at: [0.035, 0.075, 0], c: 0xe9e4d8 },
    { s: [0.02, 0.11, 0.05], at: [-0.035, 0.075, 0], c: 0xe9e4d8 }, { s: [0.05, 0.02, 0.05], at: [0, 0.12, 0], c: 0xb8285a },
  ],
  // A bunch of wild flowers lying on its side: green stems tied together, three blooms of the island's colours.
  flowers: [
    { s: [0.03, 0.03, 0.22], at: [0, 0.015, 0.02], c: 0x4f8f3a }, { s: [0.03, 0.03, 0.2], at: [0.04, 0.015, 0.03], c: 0x4f8f3a },
    { s: [0.05, 0.03, 0.03], at: [0.02, 0.02, 0.06], c: 0xd9d0c0 },
    { s: [0.07, 0.06, 0.06], at: [-0.02, 0.03, -0.1], c: 0xd8404a }, { s: [0.06, 0.06, 0.06], at: [0.05, 0.03, -0.09], c: 0xf0c43a },
    { s: [0.06, 0.05, 0.05], at: [0.01, 0.06, -0.12], c: 0xf6f3ea },
  ],
  // A pearl: a little pale bead, its light side up.
  pearl: [
    { s: [0.05, 0.04, 0.05], at: [0, 0.02, 0], c: 0xe8e2d4 }, { s: [0.03, 0.015, 0.03], at: [0, 0.045, 0], c: 0xfffdf6 },
  ],
  // Task 3.10: a walkie-talkie lying on its back: a dark body, its aerial at −z, a grey grille and a yellow talk button.
  walkie_talkie: [
    { s: [0.07, 0.035, 0.14], at: [0, 0.0175, 0.01], c: 0x2f3440 }, { s: [0.014, 0.014, 0.07], at: [0.022, 0.012, -0.095], c: 0x1b1d24 },
    { s: [0.05, 0.006, 0.04], at: [0, 0.038, 0.035], c: 0x7a7e86 }, { s: [0.022, 0.008, 0.022], at: [0, 0.039, -0.025], c: 0xf5d547 },
  ],
  // Task 7.4's instruments. A small hand drum: a wooden body with two dark bands and a pale skin on top.
  drum: [
    { s: [0.22, 0.15, 0.22], at: [0, 0.075, 0], c: 0x9a5b34 }, { s: [0.2, 0.02, 0.2], at: [0, 0.16, 0], c: 0xefe0bf },
    { s: [0.23, 0.025, 0.23], at: [0, 0.03, 0], c: 0x5c3a22 }, { s: [0.23, 0.025, 0.23], at: [0, 0.125, 0], c: 0x5c3a22 },
  ],
  // A wooden flute lying down: a thin pipe, a darker mouthpiece, and a row of finger holes along its top.
  flute: [
    { s: [0.04, 0.04, 0.36], at: [0, 0.02, 0], c: 0xc79a5b }, { s: [0.046, 0.046, 0.035], at: [0, 0.023, 0.165], c: 0x8a6440 },
    { s: [0.02, 0.006, 0.02], at: [0, 0.042, -0.1], c: 0x4a3322 }, { s: [0.02, 0.006, 0.02], at: [0, 0.042, -0.05], c: 0x4a3322 },
    { s: [0.02, 0.006, 0.02], at: [0, 0.042, 0], c: 0x4a3322 }, { s: [0.02, 0.006, 0.02], at: [0, 0.042, 0.05], c: 0x4a3322 },
  ],
  // A lit torch lying down (Task 4.5): a stick handle, a dark wrapped head, and a two-tone flame at its end.
  torch: [
    { s: [0.05, 0.05, 0.42], at: [0, 0.025, 0.06], c: 0x8a6440 }, { s: [0.08, 0.08, 0.1], at: [0, 0.04, -0.19], c: 0x4a3322 },
    { s: [0.1, 0.12, 0.1], at: [0, 0.07, -0.29], c: 0xff7a1a }, { s: [0.05, 0.1, 0.05], at: [0, 0.1, -0.3], c: 0xffd34a },
  ],
  // Task 5.6's tools and the things of the jobs, each under 0.6 m. An axe: a wooden handle with a dark grip at its end, and a
  // grey head with a pale edge to one side.
  axe: [
    { s: [0.05, 0.05, 0.5], at: [0, 0.035, 0.02], c: 0x8a6440 }, { s: [0.06, 0.06, 0.05], at: [0, 0.035, 0.245], c: 0x5c3a22 },
    { s: [0.13, 0.07, 0.11], at: [0.04, 0.035, -0.19], c: 0x6b7078 }, { s: [0.04, 0.07, 0.15], at: [0.12, 0.035, -0.19], c: 0xd3d7de },
  ],
  // A stick: two lengths of branch meeting at a bend, and a twig.
  stick: [
    { s: [0.04, 0.04, 0.3], at: [0, 0.02, 0.12], c: 0x8a6440 }, { s: [0.04, 0.04, 0.26], at: [0.035, 0.02, -0.14], c: 0x7a5636 },
    { s: [0.08, 0.025, 0.025], at: [-0.05, 0.0125, 0.05], c: 0x8a6440 },
  ],
  // A log: dark bark with a darker band round it, and pale end grain with a ring at each end.
  log: [
    { s: [0.22, 0.22, 0.5], at: [0, 0.11, 0], c: 0x6e4a2e }, { s: [0.225, 0.04, 0.5], at: [0, 0.07, 0], c: 0x5c3e26 },
    { s: [0.17, 0.17, 0.012], at: [0, 0.11, 0.256], c: 0xd2a868 }, { s: [0.17, 0.17, 0.012], at: [0, 0.11, -0.256], c: 0xd2a868 },
    { s: [0.07, 0.07, 0.014], at: [0, 0.11, 0.257], c: 0xa87a48 }, { s: [0.07, 0.07, 0.014], at: [0, 0.11, -0.257], c: 0xa87a48 },
  ],
  // A plank: a pale board with a groove down its middle and darker ends.
  plank: [
    { s: [0.24, 0.05, 0.53], at: [0, 0.025, 0], c: 0xc79a5b }, { s: [0.025, 0.006, 0.53], at: [0, 0.05, 0], c: 0x8a6440 },
    { s: [0.24, 0.05, 0.012], at: [0, 0.025, 0.271], c: 0xa87a48 }, { s: [0.24, 0.05, 0.012], at: [0, 0.025, -0.271], c: 0xa87a48 },
  ],
  // A stone block: grey, a dark mortar line, and a lighter row chamfered round its top.
  stone_block: [
    { s: [0.24, 0.19, 0.24], at: [0, 0.095, 0], c: 0x84868e }, { s: [0.245, 0.012, 0.245], at: [0, 0.06, 0], c: 0x6c6e75 },
    { s: [0.2, 0.04, 0.2], at: [0, 0.2, 0], c: 0x9a9ca3 },
  ],
  // Berries: three beads in three reds, a leaf and a stem.
  berries: [
    { s: [0.05, 0.05, 0.05], at: [-0.03, 0.025, 0.02], c: 0x9b2f5e }, { s: [0.05, 0.05, 0.05], at: [0.03, 0.025, 0.025], c: 0xb8285a },
    { s: [0.05, 0.05, 0.05], at: [0, 0.025, -0.03], c: 0x8a2350 }, { s: [0.07, 0.012, 0.04], at: [0.005, 0.056, 0], c: 0x4f9a4a },
    { s: [0.012, 0.03, 0.012], at: [0, 0.07, 0], c: 0x3e6b2e },
  ],
  // A fish: a blue-grey body with a pale belly, a fin, a tail and a dark eye, its head at −z.
  fish: [
    { s: [0.07, 0.08, 0.22], at: [0, 0.04, 0], c: 0x8fb4c8 }, { s: [0.072, 0.025, 0.16], at: [0, 0.0125, 0], c: 0xdfe9ee },
    { s: [0.02, 0.1, 0.06], at: [0, 0.05, 0.14], c: 0x6f94a8 }, { s: [0.015, 0.03, 0.08], at: [0, 0.095, 0], c: 0x6f94a8 },
    { s: [0.074, 0.02, 0.02], at: [0, 0.055, -0.08], c: 0x1c1d24 },
  ],
};

/**
 * A kind's look as one mesh of its own (Task 8.1), for an item drawn in an agent's hand: its geometry and material are the
 * caller's to dispose of. Null for a kind the island doesn't know.
 */
export function itemMesh(kind: string): THREE.Mesh | null {
  if (!(kind in ITEM_LOOKS)) return null;
  const { geo, coloured } = lookGeometry(kind as ItemKind);
  const mat = new THREE.MeshLambertMaterial({ color: coloured ? 0xffffff : ITEM_LOOKS[kind as ItemKind].colour, vertexColors: coloured, flatShading: true });
  return new THREE.Mesh(geo, mat);
}

/** The geometry for a kind: the voxel model (with a colour on each corner) or a box. */
function lookGeometry(kind: ItemKind): { geo: THREE.BufferGeometry; coloured: boolean } {
  const parts = MODELS[kind];
  if (!parts) {
    const look = ITEM_LOOKS[kind];
    return { geo: new THREE.BoxGeometry(...look.size).translate(0, look.size[1] / 2, 0), coloured: false };
  }
  return { geo: partsGeometry(parts), coloured: true };
}

/** Boxes merged into one geometry, each corner in its box's colour (a vertex-coloured material draws it). */
function partsGeometry(parts: readonly ModelPart[]): THREE.BufferGeometry {
  const boxes = parts.map((p) => {
    const g = new THREE.BoxGeometry(...p.s).translate(...p.at).toNonIndexed();
    const col = new THREE.Color(p.c);
    const n = g.getAttribute('position').count;
    g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: n }, () => [col.r, col.g, col.b]).flat(), 3));
    return g;
  });
  const geo = mergeGeometries(boxes, false);
  boxes.forEach((g) => g.dispose());
  return geo;
}

/** sim (x, y, h) → three.js (x, h, y). */
export const toThree = (p: { x: number; y: number; h: number }, out = new THREE.Vector3()): THREE.Vector3 => out.set(p.x, p.h, p.y);

interface KindView { mesh: THREE.InstancedMesh; geo: THREE.BufferGeometry; mat: THREE.Material; index: Map<string, number> }

/**
 * Loose items: one InstancedMesh per kind. Adding or removing items (or picking them up) rebuilds
 * that kind; a move only rewrites the moved item's instance matrix. Held items are hidden.
 */
export class ItemLayer {
  private readonly items = new Map<string, Item>();
  private readonly kinds = new Map<ItemKind, KindView>();
  private readonly dirty = new Set<ItemKind>();
  private readonly m = new THREE.Matrix4();
  private readonly v = new THREE.Vector3();

  constructor(private readonly scene: THREE.Scene) {}

  set(items: Item[]): void {
    for (const kind of this.kinds.keys()) this.dirty.add(kind);
    this.items.clear();
    for (const it of items) this.upsert(it);
  }

  /** The items in agents' hands now (Task 8.1, from the live state): they are drawn in the hands, not here. */
  private held = new Set<string>();
  setHeld(ids: readonly string[]): void {
    const next = new Set(ids);
    for (const id of new Set([...this.held, ...next])) {
      if (this.held.has(id) === next.has(id)) continue;
      const it = this.items.get(id);
      if (it) this.dirty.add(it.kind);
    }
    this.held = next;
  }

  upsert(it: Item): void {
    const old = this.items.get(it.id);
    if (old) this.dirty.add(old.kind);
    this.items.set(it.id, { ...it, pos: { ...it.pos } });
    this.dirty.add(it.kind);
  }

  remove(id: string): void {
    const it = this.items.get(id);
    if (!it) return;
    this.items.delete(id);
    this.dirty.add(it.kind);
  }

  /** Where an item is now (Task 5.3: where a shot of fire at it lands), or null for none in view. */
  posOf(id: string): Pos | null {
    const it = this.items.get(id);
    return it ? { ...it.pos } : null;
  }

  move(id: string, pos: Pos): void {
    const it = this.items.get(id);
    if (!it || (it.pos.x === pos.x && it.pos.y === pos.y && it.pos.h === pos.h)) return;
    it.pos = { ...pos };
    if (this.dirty.has(it.kind)) return;                          // the coming rebuild places it
    const view = this.kinds.get(it.kind);
    const n = view?.index.get(id);
    if (!view || n === undefined) return;                          // held, so not shown
    this.place(view.mesh, n, it);
    view.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Rebuilds the kinds whose set of shown items changed; call once per rendered frame. */
  update(): void {
    for (const kind of this.dirty) this.rebuild(kind);
    this.dirty.clear();
  }

  private place(mesh: THREE.InstancedMesh, n: number, it: Item): void {
    const turn = (hash(it.id) % 628) / 100;                       // each item lies at its own angle
    this.m.makeRotationY(turn).setPosition(toThree(it.pos, this.v));
    mesh.setMatrixAt(n, this.m);
  }

  private rebuild(kind: ItemKind): void {
    const shown = [...this.items.values()].filter((it) => it.kind === kind && it.heldBy === null && !this.held.has(it.id));
    let view = this.kinds.get(kind);
    if (!view) {
      const { geo, coloured } = lookGeometry(kind);
      const mat = new THREE.MeshLambertMaterial({ color: coloured ? 0xffffff : ITEM_LOOKS[kind].colour, vertexColors: coloured, flatShading: true });
      view = { mesh: this.instanced(geo, mat, shown.length), geo, mat, index: new Map() };
      this.kinds.set(kind, view);
    } else if (view.mesh.instanceMatrix.count < shown.length) {
      this.scene.remove(view.mesh);
      view.mesh.dispose();                                          // the kind's geometry and material are reused
      view.mesh = this.instanced(view.geo, view.mat, shown.length);
    }
    const { mesh, index } = view;
    index.clear();
    shown.forEach((it, n) => { index.set(it.id, n); this.place(mesh, n, it); });
    mesh.count = shown.length;
    mesh.instanceMatrix.needsUpdate = true;
  }

  private instanced(geo: THREE.BufferGeometry, mat: THREE.Material, needed: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(geo, mat, Math.max(8, needed * 2));
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    return mesh;
  }

  dispose(): void {
    for (const v of this.kinds.values()) {
      this.scene.remove(v.mesh);
      v.mesh.dispose();
      v.geo.dispose();
      v.mat.dispose();
    }
    this.kinds.clear();
  }
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

const SAND_INK = '#9c8752';

/** Draws sand writing on a transparent canvas, shrinking the letters until the words fit. */
function sandTexture(text: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 256;
  const g = c.getContext('2d')!;
  let size = 150;
  do {
    g.font = `italic 600 ${size}px Georgia, 'Times New Roman', serif`;
    size -= 8;
  } while (g.measureText(text).width > c.width - 40 && size > 30);
  g.fillStyle = SAND_INK;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, c.width / 2, c.height / 2, c.width - 40);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/** Solid lit things cast shadows (Task 8.0e); flames, steam and writing in the sand don't. */
const castsShadow = (m: THREE.Material | THREE.Material[]): boolean =>
  !Array.isArray(m) && m instanceof THREE.MeshLambertMaterial && !m.transparent;

/** How far a planted sapling has grown (Task 8.0e, Ruling IX): small, then medium, then a young tree, before it is an oak. */
export type SaplingStage = 'small' | 'medium' | 'young';
const SAPLING_STAGES: readonly SaplingStage[] = ['small', 'medium', 'young'];

/**
 * The stage of a sapling planted at `plantedAt` at island time `t` (island seconds), by thirds of its growing time
 * (SAPLING_GROW_DAYS island days). One still waiting for room to become a tree stays a young tree; before its planting (a
 * replay seeking back) or with no clock yet it is small.
 */
export function saplingStage(plantedAt: number, t: number, dayLengthSec: number): SaplingStage {
  const grow = SAPLING_GROW_DAYS * dayLengthSec;
  const u = (t - plantedAt) / grow;
  if (!(grow > 0) || !Number.isFinite(u)) return 'small';
  return SAPLING_STAGES[Math.max(0, Math.min(2, Math.floor(u * 3)))];
}

/** One stage's look: boxes (w, h, d and the height of the centre) of bark, then of leaves. */
const SAPLING_LOOKS: Record<SaplingStage, { bark: [number, number, number][]; leaves: [number, number, number, number][] }> = {
  // Knee-high: a thin stem with a small tuft (Task 7.3's sapling).
  small: { bark: [[0.06, 0.42, 0.06]], leaves: [[0.22, 0.14, 0.22, 0.44], [0.12, 0.08, 0.12, 0.55]] },
  // Waist-high: a longer stem with a fuller crown.
  medium: { bark: [[0.08, 0.86, 0.08]], leaves: [[0.42, 0.3, 0.42, 0.85], [0.26, 0.2, 0.26, 1.08]] },
  // A young tree taller than the agents, still much smaller than the oak it becomes.
  young: { bark: [[0.14, 1.5, 0.14]], leaves: [[0.9, 0.55, 0.9, 1.65], [0.62, 0.35, 0.62, 2.05], [0.3, 0.2, 0.3, 2.3]] },
};

/** Steam over an onsen pool (Task 5.1): puffs that rise this high over this long, swelling then thinning away. */
const STEAM_PUFFS = 7, STEAM_RISE = 1.4, STEAM_SECONDS = 3.2, STEAM_SIZE = 0.42;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/** One pool's steam: its puffs, where each rises from (x, z offsets in metres) and the pool's own phase. */
interface Steam { puffs: THREE.Mesh[]; from: [number, number][]; phase: number }

/** A door's slab (Task 3.5): as wide and tall as a doorway (structures.ts: 4 voxels by 9), a plank thick. */
const DOOR = { w: 1.0, h: 2.25, t: 0.1 };
/** A door that is nobody's home's: plank brown, darker than the walls round it. */
const DOOR_BROWN = 0x7a5434;
/** Along a door's wall, and into its room, by the wall it is in (map metres; x east, y south). */
const DOOR_ALONG: Record<string, XY> = { north: { x: 1, y: 0 }, south: { x: 1, y: 0 }, west: { x: 0, y: 1 }, east: { x: 0, y: 1 } };
const DOOR_INWARD: Record<string, XY> = { north: { x: 0, y: 1 }, south: { x: 0, y: -1 }, west: { x: 1, y: 0 }, east: { x: -1, y: 0 } };
/** A turn (radians) taken the short way round: −π to π. */
const shortTurn = (a: number): number => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));

/**
 * A door drawn (Task 5.9): its object, its hinge and slab, the hinge's turn shut and open (open the short way round from
 * shut, into the room), the angle drawn now (0 shut, DOOR_OPEN open) and the swing under way.
 */
interface DoorView { obj: WorldObject; hinge: THREE.Group; slab: THREE.Mesh; shut: number; open: number; angle: number; swing: { from: number; to: number; t: number } | null }

/**
 * A chest (Task 5.9): its voxels are hidden and it is drawn as two meshes, its body (planks, two dark bands and, on a
 * private chest, a plate in its owner's colour) and its lid (a log's brown) on a hinge along its back. The body is the
 * lower 60% of its height.
 */
const CHEST = { body: 0.6, band: 0x5c3a22, bandW: 0.06, bandAt: 0.3, plate: [0.14, 0.1, 0.02] as const };
const PLANKS = BLOCKS[B.Planks].color, LOG = BLOCKS[B.Log].color;
/** A chest drawn: its object, frame and meshes, the contents and plate it was drawn with, and its lid's clock (null: shut). */
interface ChestView {
  obj: WorldObject; frame: ReturnType<typeof chestFrame>; body: THREE.Mesh; lid: THREE.Mesh; items: string; plate: number | null; t: number | null;
}
/** What a chest holds, as the ids of its things, in order: a change opens its lid once. */
const itemsOf = (o: WorldObject): string =>
  (Array.isArray(o.state.items) ? o.state.items : []).map((it) => (typeof it === 'string' ? it : String((it as { id?: unknown })?.id))).join(',');
/** The blanket of a bed in a home nobody owns: undyed wool. */
const UNDYED = 0xd9cfbd;
/** A home (Task 5.9): its slot, its owner and its inside (its footprint less a voxel all round, as the sim's `homeInside`). */
interface HomeView { slot: number; owner: string | null; inside: { x0: number; x1: number; y0: number; y1: number } | null }

/** A home's inside: its `state.area` (a version-1 Big home has none: its slot's rectangle) less a voxel all round. */
function homeInside(o: WorldObject): HomeView['inside'] {
  const a = o.state.area as Partial<Record<'x0' | 'x1' | 'y0' | 'y1', unknown>> | undefined;
  const r = a && [a.x0, a.x1, a.y0, a.y1].every((v) => typeof v === 'number')
    ? (a as { x0: number; x1: number; y0: number; y1: number }) : BIG.homes[Number(o.state.slot) - 1];
  return r ? { x0: r.x0 + CELL, x1: r.x1 - CELL, y0: r.y0 + CELL, y1: r.y1 - CELL } : null;
}

/**
 * The objects that are not already part of the voxels: signs (a post with a board), sand writing
 * (a canvas decal), the flame of a lit campfire or fireplace, which gets a point light at night, the steam over an
 * onsen pool (still under reduced motion), a sapling (Task 7.3; the tree it grows into is voxels), and a door (Task 3.5:
 * a plank slab in its doorway, turned into the room when open, in its home owner's colour). Task 5.9: a door keeps its
 * mesh and swings to its state; a chest is drawn as a body and a lid (its voxels hidden by the view), the lid opening once
 * each time its contents change; and each bed in a home has a blanket in its owner's colour.
 */
export class ObjectLayer {
  private readonly shown = new Map<string, { obj: THREE.Object3D; dispose: () => void }>();
  private readonly fires = new Map<string, { flame: THREE.Group; light: THREE.PointLight; lit: boolean }>();
  private readonly post = new THREE.BoxGeometry(0.1, 1.3, 0.1).translate(0, 0.65, 0);
  private readonly board = new THREE.BoxGeometry(0.85, 0.5, 0.06).translate(0, 1.2, 0);
  private readonly crateBox = new THREE.BoxGeometry(0.7, 0.6, 0.5);
  private readonly crateBand = new THREE.BoxGeometry(0.74, 0.14, 0.54);
  // A sapling (Task 7.3) at each stage of its growth (Task 8.0e): its bark and its leaves.
  private readonly saplingGeos = Object.fromEntries(SAPLING_STAGES.map((stage) => {
    const look = SAPLING_LOOKS[stage];
    return [stage, {
      bark: look.bark.map(([w, h, d]) => new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0)),
      leaves: look.leaves.map(([w, h, d, y]) => new THREE.BoxGeometry(w, h, d).translate(0, y, 0)),
    }];
  })) as Record<SaplingStage, { bark: THREE.BoxGeometry[]; leaves: THREE.BoxGeometry[] }>;
  /** The saplings shown: the group each is drawn in, when it was planted, and the stage drawn now. */
  private readonly saplings = new Map<string, { group: THREE.Group; plantedAt: number; stage: SaplingStage | null }>();
  /** The island time the picture shows and the island day's length, for the saplings' growth. */
  private islandT = 0;
  private dayLengthSec = 0;
  /** Set when what casts a shadow changed (an object came, went or grew): the view redraws the shadows. */
  private shadowsChanged = false;
  private readonly bark = new THREE.MeshLambertMaterial({ color: 0x6e4a2e, flatShading: true });
  private readonly leaves = new THREE.MeshLambertMaterial({ color: 0x4f9a3f, flatShading: true });
  private readonly flameGeo = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0);
  private readonly wood = new THREE.MeshLambertMaterial({ color: 0x7a5434, flatShading: true });
  private readonly planks = new THREE.MeshLambertMaterial({ color: 0xd2a868, flatShading: true });
  private readonly flameOuter = new THREE.MeshBasicMaterial({ color: 0xff7a1a });
  private readonly flameInner = new THREE.MeshBasicMaterial({ color: 0xffd34a });
  private readonly steams = new Map<string, Steam>();
  private readonly puffGeo = new THREE.BoxGeometry(1, 1, 1);
  private readonly steamMat = new THREE.MeshLambertMaterial({ color: 0xf2f5f7, transparent: true, opacity: 0.42, depthWrite: false });
  private night = 0;
  private time = 0;
  /** A door's slab, from its hinge jamb along +x, standing on y = 0; and its paint, one per colour. */
  private readonly doorGeo = new THREE.BoxGeometry(DOOR.w, DOOR.h, DOOR.t).translate(DOOR.w / 2, DOOR.h / 2, 0);
  private readonly doorPaint = new Map<number, THREE.MeshLambertMaterial>();
  /** The doors shown, and each home's owner by its slot: a home's door is painted in its owner's colour. */
  private readonly doors = new Map<string, DoorView>();
  private readonly homeOwners = new Map<number, string | null>();
  /** Task 5.9: the island's grid (chests and beds are drawn from their cells), the homes, the chests and the beds. */
  private grid: Pick<VoxelGrid, 'dims' | 'get'> | null = null;
  private readonly homes = new Map<string, HomeView>();
  private readonly chests = new Map<string, ChestView>();
  private readonly chestMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  private readonly lidGeos = new Map<string, THREE.BufferGeometry>();
  private readonly beds = new Map<string, { obj: WorldObject; frame: BedFrame | null }>();
  private bedList: { id: string; x: number; y: number; pose: BedPose }[] | null = null;
  private bedsInUse: ReadonlyMap<string, number> = new Map();
  /** Every blanket, one instanced box each (so ten homes cost one draw call), in the colour of its home's owner. */
  private blankets: THREE.InstancedMesh;
  private readonly blanketGeo = new THREE.BoxGeometry(1, 1, 1);
  private readonly blanketMat = new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true });
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly v = new THREE.Vector3();
  private readonly size = new THREE.Vector3();
  private readonly colour = new THREE.Color();

  constructor(private readonly scene: THREE.Scene, private readonly reducedMotion: boolean) {
    this.blankets = this.blanketMesh(16);
  }

  /** The island's grid (Task 5.9): a chest is drawn where its cells are, a bed's blanket and sleepers lie as its cells say. */
  setGrid(grid: Pick<VoxelGrid, 'dims' | 'get'> | null): void { this.grid = grid; }

  set(objects: WorldObject[]): void {
    for (const id of [...this.shown.keys(), ...this.beds.keys(), ...this.homes.keys()]) this.remove(id);
    this.homeOwners.clear();
    this.bedsInUse = new Map();                                           // nobody in the new island's beds until a frame says so
    for (const o of objects) if (o.kind === 'home') this.noteHome(o);       // first, so each door knows its owner
    for (const o of objects) this.upsert(o);
  }

  /** Keeps a home's owner; when it changed (a run gives out its homes after the island is shown), its door is painted again. */
  private noteHome(o: WorldObject): boolean {
    const slot = Number(o.state.slot);
    const owner = typeof o.state.owner === 'string' ? o.state.owner : null;
    this.homes.set(o.id, { slot, owner, inside: homeInside(o) });
    if (this.homeOwners.has(slot) && this.homeOwners.get(slot) === owner) return false;
    this.homeOwners.set(slot, owner);
    return true;
  }

  /**
   * Draws an object that came or changed. `atRest` (Task 5.9): a change a replay's seek passes: a door is drawn at its state
   * and a chest's lid stays shut, with no swing or lid opening.
   */
  upsert(o: WorldObject, atRest = false): void {
    if (o.kind === 'home' && this.noteHome(o)) this.repaint(Number(o.state.slot));
    if (o.kind === 'door' && this.swingTo(o, atRest)) return;              // the same mesh, swinging to its new state
    if (o.kind === 'chest' && this.restock(o, atRest)) return;             // the same meshes, its lid opening if its contents changed
    this.unshow(o.id);
    if (o.kind === 'bed') {
      this.beds.set(o.id, { obj: o, frame: this.grid ? bedFrame(this.grid, o) : null });
      this.bedsChanged();
    }
    const made = this.make(o);
    if (!made) return;
    made.obj.position.copy(toThree(o.pos));
    made.obj.traverse((m) => { if (m instanceof THREE.Mesh && castsShadow(m.material)) m.castShadow = true; });
    this.scene.add(made.obj);
    this.shown.set(o.id, made);
    this.shadowsChanged = true;
  }

  remove(id: string): void {
    this.unshow(id);
    if (this.beds.delete(id)) this.bedsChanged();
    const home = this.homes.get(id);
    if (home) {
      this.homes.delete(id);
      this.homeOwners.delete(home.slot);           // its door is nobody's now; a home back in the slot paints it again
      this.repaint(home.slot);                     // the blankets too
    }
  }

  /** Takes an object's drawing away (a door or a chest mid-animation too: nothing of it is left to step). */
  private unshow(id: string): void {
    const s = this.shown.get(id);
    if (!s) return;
    this.scene.remove(s.obj);
    s.dispose();
    this.shown.delete(id);
    this.fires.delete(id);
    this.steams.delete(id);
    this.saplings.delete(id);
    this.doors.delete(id);
    this.chests.delete(id);
    this.shadowsChanged = true;
  }

  /**
   * A home changed hands: its door, any door an agent hung inside it, its chest's plate and its bed's blanket are painted
   * again.
   */
  private repaint(slot: number): void {
    for (const d of this.doors.values()) {
      if (d.obj.state.slot === undefined ? typeof d.obj.state.owner === 'string' : Number(d.obj.state.slot) === slot) this.paintDoor(d);
    }
    for (const c of this.chests.values()) this.paintChest(c);
    this.drawBlankets();
  }

  /** The home whose inside holds the spot, or null. */
  private homeAt(p: XY): HomeView | null {
    for (const h of this.homes.values()) if (h.inside && p.x >= h.inside.x0 && p.x <= h.inside.x1 && p.y >= h.inside.y0 && p.y <= h.inside.y1) return h;
    return null;
  }

  /**
   * Whose colour a thing is painted in (Task 5.9), as the sim says whose it is: a home's door, chest and bed are its home
   * owner's; a chest an agent set down is its maker's (`state.owner`); a common chest is nobody's. A door an agent hung in a
   * doorway it built (`state.owner`, no slot: placing.ts) is its maker's too, or in a home the home owner's (housekeeping
   * part 2); a building's own door is nobody's.
   */
  private ownerOf(o: WorldObject): string | null {
    if (o.kind === 'door' && o.state.slot !== undefined) return this.homeOwners.get(Number(o.state.slot)) ?? null;
    if (o.kind === 'door') return typeof o.state.owner === 'string' ? this.homeAt(o.pos)?.owner ?? o.state.owner : null;
    if (o.kind === 'chest' && o.state.common === true) return null;
    if (o.kind === 'chest' && typeof o.state.owner === 'string') return o.state.owner;
    return this.homeAt(o.pos)?.owner ?? null;
  }

  /** An owner's agent colour, or null for nobody. */
  private static colourOf(owner: string | null): number | null {
    return owner ? AGENT_COLOURS[colorOfAgent(owner)] : null;
  }

  /** A door's slab: on the wall line, along the wall, from one jamb; open, turned 90° about that jamb into the room. */
  private makeDoor(o: WorldObject): THREE.Group {
    const along = DOOR_ALONG[String(o.state.side)] ?? DOOR_ALONG.north;
    const inward = DOOR_INWARD[String(o.state.side)] ?? along;
    const hinge = new THREE.Group();
    hinge.position.set(-along.x * DOOR.w / 2, 0, -along.y * DOOR.w / 2);   // map x is three's x, map y three's z
    const shut = Math.atan2(-along.y, along.x);                             // the slab's +x along the wall
    const view: DoorView = {
      obj: o, hinge, slab: new THREE.Mesh(this.doorGeo, this.doorPaintOf(o)), shut, open: shut + shortTurn(Math.atan2(-inward.y, inward.x) - shut),
      angle: o.state.open === true ? DOOR_OPEN : 0, swing: null,
    };
    view.slab.name = `door-slab:${o.id}`;
    hinge.add(view.slab);
    this.turnDoor(view);
    const g = new THREE.Group();
    g.add(hinge);
    this.doors.set(o.id, view);
    return g;
  }

  /** A door's paint: its owner's colour (`ownerOf`), or plank brown for a building's door or a home nobody owns; one per colour. */
  private doorPaintOf(o: WorldObject): THREE.MeshLambertMaterial {
    const colour = ObjectLayer.colourOf(this.ownerOf(o)) ?? DOOR_BROWN;
    let paint = this.doorPaint.get(colour);
    if (!paint) this.doorPaint.set(colour, (paint = new THREE.MeshLambertMaterial({ color: colour, flatShading: true })));
    return paint;
  }

  private paintDoor(d: DoorView): void { d.slab.material = this.doorPaintOf(d.obj); }

  private turnDoor(d: DoorView): void { d.hinge.rotation.y = d.shut + (d.open - d.shut) * (d.angle / DOOR_OPEN); }

  /**
   * A door already drawn, in the same doorway (Task 5.9): it keeps its mesh, is painted again, and swings to its state from
   * the angle drawn now (`doorAngle`); under reduced motion it is there at once. False for one not drawn or hung elsewhere.
   */
  private swingTo(o: WorldObject, atRest: boolean): boolean {
    const d = this.doors.get(o.id);
    if (!d || d.obj.state.side !== o.state.side || d.obj.pos.x !== o.pos.x || d.obj.pos.y !== o.pos.y || d.obj.pos.h !== o.pos.h) return false;
    d.obj = o;
    this.paintDoor(d);
    const to = o.state.open === true ? DOOR_OPEN : 0;
    if (to === (d.swing?.to ?? d.angle) && !(atRest && d.swing)) return true;
    if (this.reducedMotion || atRest) {
      d.angle = to;
      d.swing = null;
      this.turnDoor(d);
      this.shadowsChanged = true;
    } else d.swing = { from: d.angle, to, t: 0 };
    return true;
  }

  /** A chest's body and lid, where its cells are, its front away from the wall behind it (`chestFrame`). */
  private makeChest(o: WorldObject): THREE.Group {
    const frame = chestFrame(this.grid, o);
    const plate = ObjectLayer.colourOf(this.ownerOf(o));
    const body = new THREE.Mesh(this.chestBody(frame, plate), this.chestMat);
    body.name = `chest-body:${o.id}`;
    body.userData.plate = plate;
    const bodyH = frame.height * CHEST.body;
    const lid = new THREE.Mesh(this.lidGeometry(frame), this.chestMat);
    lid.name = `chest-lid:${o.id}`;
    lid.position.set(0, bodyH, -frame.depth / 2);                         // its hinge, along the top of the body's back
    const chest = new THREE.Group();
    chest.add(body, lid);
    chest.position.set(frame.x - o.pos.x, frame.h - o.pos.h, frame.y - o.pos.y);   // in the group placed at its spot
    chest.rotation.y = Math.PI - (frame.heading * Math.PI) / 180;           // its front (+z) the way it faces
    body.receiveShadow = lid.receiveShadow = true;
    const g = new THREE.Group();
    g.name = `chest:${o.id}`;
    g.add(chest);
    this.chests.set(o.id, { obj: o, frame, body, lid, items: itemsOf(o), plate, t: null });
    return g;
  }

  /** A chest's body: its planks, two dark bands round it, and on a private chest a plate in its owner's colour, at the front. */
  private chestBody(f: ChestView['frame'], plate: number | null): THREE.BufferGeometry {
    const h = f.height * CHEST.body;
    const parts: ModelPart[] = [{ s: [f.length, h, f.depth], at: [0, h / 2, 0], c: PLANKS }];
    for (const side of [-1, 1]) parts.push({ s: [CHEST.bandW, h + 0.004, f.depth + 0.02], at: [side * f.length * CHEST.bandAt, (h + 0.004) / 2, 0], c: CHEST.band });
    const [pw, ph, pd] = CHEST.plate;
    if (plate !== null) parts.push({ s: [pw, ph, pd], at: [0, h - ph / 2 - 0.03, f.depth / 2 + pd / 2], c: plate });
    return partsGeometry(parts);
  }

  /** A lid of a chest's size, from its back edge (the hinge, at the origin) to its front; one per size, shared. */
  private lidGeometry(f: ChestView['frame']): THREE.BufferGeometry {
    const lidH = f.height * (1 - CHEST.body);
    const key = `${f.length},${f.depth},${lidH}`;
    let geo = this.lidGeos.get(key);
    if (!geo) this.lidGeos.set(key, (geo = partsGeometry([{ s: [f.length, lidH, f.depth], at: [0, lidH / 2, f.depth / 2], c: LOG }])));
    return geo;
  }

  /** A chest's plate, painted again when its owner changed (a home changing hands): its body is built again. */
  private paintChest(c: ChestView): void {
    const plate = ObjectLayer.colourOf(this.ownerOf(c.obj));
    if (plate === c.plate) return;
    c.body.geometry.dispose();
    c.body.geometry = this.chestBody(c.frame, plate);
    c.body.userData.plate = c.plate = plate;
  }

  /**
   * A chest already drawn on the same cells (Task 5.9): painted again, and, if what it holds is not what was drawn, its lid
   * opens and shuts once (`lidAngle`; a change while it moves carries on from where it is, `lidAgain`). Under reduced
   * motion the lid is open at once for as long as it would be, then shut at once. False for one not drawn or moved.
   */
  private restock(o: WorldObject, atRest: boolean): boolean {
    const c = this.chests.get(o.id);
    if (!c || JSON.stringify(c.obj.state.cells ?? null) !== JSON.stringify(o.state.cells ?? null)) return false;
    c.obj = o;
    this.paintChest(c);
    const items = itemsOf(o);
    if (items === c.items) return true;
    c.items = items;
    c.t = atRest ? null : this.reducedMotion || c.t === null ? 0 : lidAgain(c.t);
    this.placeLid(c);
    return true;
  }

  private placeLid(c: ChestView): void {
    const angle = c.t === null ? 0 : this.reducedMotion ? (c.t < LID.open + LID.hold ? LID.angle : 0) : lidAngle(c.t);
    c.lid.rotation.x = -angle;                                              // its front edge up and back, about the hinge
  }

  /**
   * The island time the picture shows (island seconds) and the day's length (Task 8.0e, Ruling IX): each sapling is drawn
   * at its stage of growth, in steps, with nothing moving in between; going back in time draws it smaller again.
   */
  setIslandTime(t: number, dayLengthSec: number): void {
    this.islandT = t;
    this.dayLengthSec = dayLengthSec;
    for (const s of this.saplings.values()) this.drawSapling(s);
  }

  /** True once after something that casts a shadow changed. */
  takeShadowChange(): boolean {
    const changed = this.shadowsChanged;
    this.shadowsChanged = false;
    return changed;
  }

  /**
   * Where each bed lays a sleeper (Task 5.9, for the view): its id, its spot (the middle of its mattress, where the sim lays
   * a sleeper) and its pose (`bedPose`); a bed with no cells is left out.
   */
  bedPoses(): readonly { id: string; x: number; y: number; pose: BedPose }[] {
    return (this.bedList ??= [...this.beds].flatMap(([id, b]) => (b.frame ? [{ id, x: b.obj.pos.x, y: b.obj.pos.y, pose: b.frame.pose }] : [])));
  }

  /** How many sleepers the view draws in each bed (Task 5.9): a blanket is raised over them, and widened over two. */
  setBedsInUse(counts: ReadonlyMap<string, number>): void {
    if (counts.size === this.bedsInUse.size && [...counts].every(([id, n]) => this.bedsInUse.get(id) === n)) return;
    this.bedsInUse = new Map(counts);
    this.drawBlankets();
  }

  private bedsChanged(): void {
    this.bedList = null;
    this.drawBlankets();
  }

  private blanketMesh(capacity: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(this.blanketGeo, this.blanketMat, capacity);
    mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    mesh.name = 'blankets';
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.castShadow = mesh.receiveShadow = true;
    this.scene.add(mesh);
    return mesh;
  }

  /** Every bed in a home gets its blanket (`blanketBox`), in its home owner's colour, or undyed in a home nobody owns. */
  private drawBlankets(): void {
    const list = [...this.beds].flatMap(([id, b]) => {
      const home = b.frame ? this.homeAt(b.obj.pos) : null;
      return home && b.frame ? [{ id, frame: b.frame, colour: ObjectLayer.colourOf(home.owner) ?? UNDYED }] : [];
    });
    if (list.length > this.blankets.instanceMatrix.count) {
      this.scene.remove(this.blankets);
      this.blankets.dispose();
      this.blankets = this.blanketMesh(list.length * 2);
    }
    list.forEach(({ id, frame, colour }, n) => {
      const box = blanketBox(frame, this.bedsInUse.get(id) ?? 0);
      this.q.setFromAxisAngle(this.v.set(0, 1, 0), Math.PI - (box.heading * Math.PI) / 180);
      this.m.compose(this.v.set(box.x, (box.bottom + box.top) / 2, box.y), this.q, this.size.set(box.width, box.top - box.bottom, box.length));
      this.blankets.setMatrixAt(n, this.m);
      this.blankets.setColorAt(n, this.colour.setHex(colour));
    });
    this.blankets.count = list.length;
    this.blankets.visible = list.length > 0;
    this.blankets.userData.beds = list.map((b) => b.id);
    this.blankets.instanceMatrix.needsUpdate = true;
    if (this.blankets.instanceColor) this.blankets.instanceColor.needsUpdate = true;
    this.shadowsChanged = true;
  }

  private drawSapling(s: { group: THREE.Group; plantedAt: number; stage: SaplingStage | null }): void {
    const stage = saplingStage(s.plantedAt, this.islandT, this.dayLengthSec);
    if (stage === s.stage) return;
    s.stage = stage;
    s.group.clear();
    const geos = this.saplingGeos[stage];
    for (const g of geos.bark) s.group.add(new THREE.Mesh(g, this.bark));
    for (const g of geos.leaves) s.group.add(new THREE.Mesh(g, this.leaves));
    s.group.traverse((m) => { if (m instanceof THREE.Mesh) m.castShadow = true; });
    this.shadowsChanged = true;
  }

  /** 0 by day, 1 at night: lit fires glow and light up their surroundings after dark. */
  setNight(night: number): void {
    this.night = night;
    for (const f of this.fires.values()) f.light.intensity = f.lit ? 6 * night : 0;
  }

  update(dt: number): void {
    this.stepFurniture(dt);                                                 // under reduced motion too: a lid shuts in time
    if (this.reducedMotion) return;
    this.time += dt;
    for (const [id, f] of this.fires) {
      const k = hash(id) % 7;
      f.flame.scale.y = 1 + 0.12 * Math.sin(this.time * 9 + k) * Math.sin(this.time * 5.3);
    }
    for (const s of this.steams.values()) this.placeSteam(s);
  }

  /** Each swinging door and moving lid a frame on (Task 5.9); the shadows are drawn again once as each comes to rest. */
  private stepFurniture(dt: number): void {
    for (const d of this.doors.values()) {
      if (!d.swing) continue;
      d.swing.t += dt;
      d.angle = doorAngle(d.swing.from, d.swing.to, d.swing.t);
      this.turnDoor(d);
      if (d.angle === d.swing.to) { d.swing = null; this.shadowsChanged = true; }
    }
    for (const c of this.chests.values()) {
      if (c.t === null) continue;
      c.t += dt;
      if (this.reducedMotion ? c.t >= LID.open + LID.hold : lidDone(c.t)) { c.t = null; this.shadowsChanged = true; }
      this.placeLid(c);
    }
  }

  /** Each puff at its point in a rise: it climbs from the water, swelling, then thins away and starts again. */
  private placeSteam(s: Steam): void {
    s.puffs.forEach((puff, n) => {
      const u = (this.time / STEAM_SECONDS + n / s.puffs.length + s.phase) % 1;
      const size = STEAM_SIZE * Math.max(0.15, Math.sin(Math.PI * (0.1 + 0.9 * u))) * (0.7 + 0.6 * u);
      const [x, z] = s.from[n];
      puff.position.set(x + 0.12 * Math.sin(n + u * 3), 0.15 + size / 2 + u * STEAM_RISE, z + 0.12 * Math.cos(n + u * 3));
      puff.scale.setScalar(size);
    });
  }

  private make(o: WorldObject): { obj: THREE.Object3D; dispose: () => void } | null {
    const text = typeof o.state.text === 'string' ? o.state.text : '';
    if (o.kind === 'door') return { obj: this.makeDoor(o), dispose: () => {} };
    if (o.kind === 'chest') {
      const g = this.makeChest(o);
      const body = this.chests.get(o.id)!.body;
      return { obj: g, dispose: () => body.geometry.dispose() };            // its lid's geometry is shared
    }
    if (o.kind === 'sign') {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(this.post, this.wood), new THREE.Mesh(this.board, this.planks));
      g.rotation.y = ((hash(o.id) % 8) * Math.PI) / 4;
      return { obj: g, dispose: () => {} };
    }
    if (o.kind === 'sand_writing') {
      const tex = sandTexture(text);
      const mat = new THREE.MeshLambertMaterial({ map: tex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
      const geo = new THREE.PlaneGeometry(3, 0.75).rotateX(-Math.PI / 2);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.y = 0.01;
      mesh.renderOrder = 1;
      const g = new THREE.Group();
      g.add(mesh);
      return { obj: g, dispose: () => { tex.dispose(); mat.dispose(); geo.dispose(); } };
    }
    if (o.kind === 'crate') {
      const g = new THREE.Group();
      const body = new THREE.Mesh(this.crateBox, this.planks);
      body.position.y = 0.3;
      const band = new THREE.Mesh(this.crateBand, this.wood);
      band.position.y = 0.3;
      g.add(body, band);
      g.rotation.y = ((hash(o.id) % 8) * Math.PI) / 4;
      return { obj: g, dispose: () => {} };
    }
    if (o.kind === 'sapling') {
      const g = new THREE.Group();
      g.rotation.y = ((hash(o.id) % 8) * Math.PI) / 4;
      const s = { group: g, plantedAt: typeof o.state.plantedAt === 'number' ? o.state.plantedAt : Number.NaN, stage: null };
      this.saplings.set(o.id, s);
      this.drawSapling(s);
      return { obj: g, dispose: () => {} };
    }
    if (o.kind === 'campfire' || o.kind === 'fireplace') {
      const lit = o.kind === 'campfire' ? o.state.lit !== false : o.state.lit === true;     // a fireplace starts cold
      const g = new THREE.Group();
      const flame = new THREE.Group();
      const outer = new THREE.Mesh(this.flameGeo, this.flameOuter);
      const hearth = o.kind === 'fireplace';
      const k = hearth ? 0.6 : 1;                                          // a smaller fire, all of it inside the hearth's 0.5 m opening
      outer.scale.set(0.34 * k, 0.5 * k, 0.34 * k);
      const inner = new THREE.Mesh(this.flameGeo, this.flameInner);
      inner.scale.set(0.2 * k, 0.68 * k, 0.2 * k);
      flame.add(outer, inner);
      flame.position.set(0, hearth ? 0.03 : 0.2, hearth ? 0.125 : 0);       // on the hearth's floor; over the campfire's stones
      flame.visible = lit;
      const light = new THREE.PointLight(0xff9a4a, 0, 14, 1.6);
      light.position.y = 0.9;
      g.add(flame, light);
      this.fires.set(o.id, { flame, light, lit });
      this.setNight(this.night);
      return { obj: g, dispose: () => light.dispose() };
    }
    if (o.kind === 'onsen_pool') {
      const g = new THREE.Group();
      const phase = (hash(o.id) % 1000) / 1000;
      const steam: Steam = { puffs: [], from: [], phase };
      for (let n = 0; n < STEAM_PUFFS; n++) {
        const puff = new THREE.Mesh(this.puffGeo, this.steamMat);
        puff.name = 'onsen-steam';
        puff.renderOrder = 3;
        const [a, r] = [n * GOLDEN_ANGLE + phase * Math.PI * 2, o.radius * 0.65 * Math.sqrt((n + 0.5) / STEAM_PUFFS)];
        steam.puffs.push(puff);
        steam.from.push([Math.cos(a) * r, Math.sin(a) * r]);
        g.add(puff);
      }
      this.steams.set(o.id, steam);
      this.placeSteam(steam);
      return { obj: g, dispose: () => {} };
    }
    return null;
  }

  dispose(): void {
    for (const id of [...this.shown.keys()]) this.remove(id);
    this.scene.remove(this.blankets);
    this.blankets.dispose();
    for (const x of [
      this.post, this.board, this.crateBox, this.crateBand, this.flameGeo, this.wood, this.planks, this.flameOuter, this.flameInner,
      this.puffGeo, this.steamMat, this.bark, this.leaves, this.doorGeo, ...this.doorPaint.values(),
      ...Object.values(this.saplingGeos).flatMap((g) => [...g.bark, ...g.leaves]),
      this.chestMat, ...this.lidGeos.values(), this.blanketGeo, this.blanketMat,
    ]) x.dispose();
  }
}
