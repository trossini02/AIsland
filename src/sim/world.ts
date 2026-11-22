import { START_COINS, type AgentConfig, type AgentId, type WorldConfig } from '../shared/config';
import { B, isLiquid, isOverhead, isSolid } from '../shared/blocks';
import { OBJECT_DESCRIPTIONS, type AgentBody, type GeneratedWorld, type Item, type ItemKind, type ObjectKind, type Place, type WorldObject } from '../shared/entities';
import { ITEM_DEFS, matchesKind } from '../shared/items';
import { dist2 } from '../shared/geometry';
import type { Pos, XY } from '../shared/geometry';
import { builtClusters } from './builds';
import { SimClock } from './clock';
import { applyFall, surfaceBelow } from './movement';
import { restingHeightOf } from './physics';
import { agentByName } from './sight';
import { fullNeeds } from './needs';
import { anyVitalOn, initialVitals } from './vitals';
import { CELL, VoxelGrid } from './voxels';
import { FULL } from './worldgen/layout';
import { TREE_KINDS } from './worldgen/structures';

export const REACH = 1.5;
/**
 * How far up or down a body reaches another, in metres: a zombie's hit (Task 3.5), and a hand between an agent up a tree and
 * one that isn't up the same tree (Ruling GN, handReach).
 */
export const REACH_UP = 1.5;
const EPS = 1e-9;
/** Voxels of air a floor needs under a block an agent built for that block to be a ceiling (2 m, as the walk map has it). */
const CEILING_ROOM = 8;

/**
 * The object as it is saved and sent (Ruling FI): a tree's or palm's `state.cells` are derived data, rebuilt from the
 * island on restore (restoreWorld), so snapshots, the live view's payloads and the log go without them. Every other
 * object, and a tree without cells, is returned as it is.
 */
export function withoutTreeCells(o: WorldObject): WorldObject {
  if (!TREE_KINDS.has(o.kind) || !('cells' in o.state)) return o;
  const { cells: _cells, ...state } = o.state;
  return { ...o, state };
}

/**
 * The object as the live view and the log get each change of it: a tree without its cells (Ruling FI), and a door an
 * agent hung (Task 3.9) without its room's cells, up to 144 numbers that every opening and shutting would log again; they
 * are derived (refreshRooms works them out), and a snapshot keeps them. Every other object is returned as it is.
 */
export function withoutDerived(o: WorldObject): WorldObject {
  if (o.kind !== 'door' || !('room' in o.state)) return withoutTreeCells(o);
  const { room: _room, ...state } = o.state;
  return { ...o, state };
}

/** An agent that came down when the ground under it went: how far, and the health the fall took (0 when it did no harm). */
export interface Settled { agent: AgentBody; dropM: number; damage: number }

export interface WorldDelta {
  blocks: [cell: number, b: number][];
  itemsAdded: Item[];
  itemsRemoved: string[];
  objectsChanged: WorldObject[];
  objectsRemoved: string[];
  /** Cells that caught fire and cells that stopped burning (Task 4.5); a cell is in at most one of the two. */
  fires: { started: number[]; ended: number[] };
}

export type Target =
  | { kind: 'place'; place: Place; at: XY }
  | { kind: 'item'; item: Item; at: XY }
  | { kind: 'object'; obj: WorldObject; at: XY }
  | { kind: 'agent'; agent: AgentBody; at: XY }
  | { kind: 'point'; at: XY }
  | { kind: 'error'; message: string };

/** How far a kind word finds a loose item (resolveTarget; pick_up's made door or chest, Task 3.9). */
export const ITEM_RANGE = 15;
export const OBJECT_RANGE = 30;
const COORDS = /^\(?\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)?$/;
/** One trailing mark the observation adds to a name: "home 1 (Red's)", "stone#3 (yours)". */
export const TRAILING_MARK = /\s*\([^()]*\)$/;
const ID_SHAPE = /^[a-z_]+#\d+$/i;
const OWN_HOME_WORDS = new Set(['home', 'my home', 'my house']);

const ITEM_KINDS = Object.keys(ITEM_DEFS) as ItemKind[];
/** Item kinds that name an object kind too (Task 3.9: a door, a chest): such a word means the object first (resolveTarget). */
const OBJECT_TOO = ITEM_KINDS.filter((k) => k in OBJECT_DESCRIPTIONS);

/** Lower-case, underscores and runs of spaces become one space. */
export function norm(s: string): string {
  return s.trim().toLowerCase().replace(/[_\s]+/g, ' ');
}

function emptyDelta(): WorldDelta {
  return { blocks: [], itemsAdded: [], itemsRemoved: [], objectsChanged: [], objectsRemoved: [], fires: { started: [], ended: [] } };
}

export class World {
  grid: VoxelGrid;
  clock: SimClock;
  places: Place[];
  spawns: Pos[];
  boundaryR: number;
  objects = new Map<string, WorldObject>();
  items = new Map<string, Item>();
  agents = new Map<AgentId, AgentBody>();
  edits = new Map<number, number>();
  /**
   * The cells agents built (Task 6.3, `build`), each its builder's: what `ownerOfCell` reads first (Ruling AV). Any other
   * change to a cell leaves it nobody's (setBlock). Saved in snapshots; it goes with its island, so a reset keeps it only
   * when "Changes to the island" is kept (Ruling FM).
   */
  cellOwner = new Map<number, AgentId>();
  /** Block changes so far (each setBlock is one): a walk keeps the count from when its way was planned (Ruling FP). */
  blockChanges = 0;
  /**
   * Each changed cell's place in that count, at its latest change: what a walk under way heeds (Ruling FP). Not saved, as
   * no walk outlives a resume.
   */
  readonly changedAt = new Map<number, number>();
  idCounters: Record<string, number> = {};
  /**
   * The cells the island's generator built (buildings, the pier, the well and so on): what `ownerOfCell` counts as public
   * or a home owner's. Fixed for the island: it comes from the seed again when a run is resumed, and a smashed cell
   * stays in it (as Air, through the edits).
   */
  readonly structures: ReadonlySet<number>;
  /** The deck of a bridge the running track crosses (the Full island's): part of the track, so protected like it. */
  readonly trackBridge: ReadonlySet<number>;
  private delta: WorldDelta = emptyDelta();
  /** `doors()`'s cache, and the objects map it was taken from. */
  private doorList: WorldObject[] | null = null;
  private doorMap: Map<string, WorldObject> | null = null;
  /** Each cell whose fire changed since the last takeDelta, and whether it burns now: the delta's `fires`. */
  private fireMarks = new Map<number, boolean>();

  constructor(readonly cfg: WorldConfig, gen: GeneratedWorld, dayLengthSec: number) {
    this.grid = gen.grid;
    this.structures = gen.structures ?? new Set();
    this.trackBridge = gen.trackBridge ?? new Set();
    this.places = gen.places;
    this.spawns = gen.spawns;
    this.boundaryR = gen.boundaryR;
    this.clock = new SimClock(dayLengthSec);
    for (const o of gen.objects) { this.objects.set(o.id, o); this.seedId(o.id); }
    for (const it of gen.items) { this.items.set(it.id, it); this.seedId(it.id); }
  }

  get t(): number { return this.clock.t; }

  private seedId(id: string): void {
    const m = /^(.*)#(\d+)$/.exec(id);
    if (!m) return;
    const n = Number(m[2]);
    if (n > (this.idCounters[m[1]] ?? 0)) this.idCounters[m[1]] = n;
  }

  /** Changes one block: an edit, kept and sent on. `owner`: the agent that built it (Task 6.3); without one the cell is nobody's. */
  setBlock(i: number, j: number, k: number, b: number, owner?: AgentId): void {
    this.grid.set(i, j, k, b);
    const cell = this.grid.index(i, j, k);
    this.edits.set(cell, b);
    this.changedAt.set(cell, ++this.blockChanges);
    if (owner) this.cellOwner.set(cell, owner);
    else this.cellOwner.delete(cell);
    this.delta.blocks.push([cell, b]);
  }

  /** The running track: its surface (Track, TrackLine) or a bridge deck it runs over. Nothing may break or change it. */
  isTrackCell(cell: number): boolean {
    const b = this.grid.data[cell];
    return b === B.Track || b === B.TrackLine || this.trackBridge.has(cell);
  }

  nextId(prefix: string): string {
    const n = (this.idCounters[prefix] ?? 0) + 1;
    this.idCounters[prefix] = n;
    return `${prefix}#${n}`;
  }

  addAgent(cfg: AgentConfig, spawnIndex: number): AgentBody {
    const s = this.spawns[spawnIndex];
    const body: AgentBody = {
      id: cfg.id, name: cfg.name, color: cfg.color, pos: { x: s.x, y: s.y, h: s.h }, vel: { x: 0, y: 0, h: 0 },
      facing: 0, inventory: [], alive: true, coins: this.cfg.money ? START_COINS : 0, wearing: [], anim: 'idle',
      ...(anyVitalOn(this.cfg.vitals) ? { vitals: initialVitals() } : {}),
      ...(this.cfg.socialNeeds ? { needs: fullNeeds() } : {}),           // Company and Fun (Task 4.10)
    };
    this.agents.set(cfg.id, body);
    return body;
  }

  addItem(kind: ItemKind, pos: Pos): Item {
    const item: Item = { id: this.nextId(kind), kind, pos: { ...pos }, vel: null, heldBy: null, owner: null, meta: {} };
    this.items.set(item.id, item);
    this.delta.itemsAdded.push(item);
    return item;
  }

  removeItem(id: string): void {
    if (!this.items.delete(id)) return;
    this.delta.itemsRemoved.push(id);
  }

  /** Puts an item that was out of the world (kept in a chest) back into it, under its own id. */
  putBackItem(item: Item): void {
    this.items.set(item.id, item);
    this.delta.itemsRemoved = this.delta.itemsRemoved.filter((id) => id !== item.id);   // put away and taken out in one tick
    this.delta.itemsAdded.push(item);
  }

  addObject(kind: ObjectKind, name: string, pos: Pos, radius: number, state: Record<string, unknown> = {}): WorldObject {
    const obj: WorldObject = { id: this.nextId(kind), kind, name, pos: { ...pos }, radius, state };
    if (kind === 'door') this.doorList = null;
    this.objects.set(obj.id, obj);
    this.delta.objectsChanged.push(obj);
    return obj;
  }

  /**
   * The island's doors (Task 3.5), cached: a new list whenever a door comes or goes, or `objects` is replaced (a resume),
   * so the zombies can ask about them every step for next to nothing.
   */
  doors(): readonly WorldObject[] {
    if (!this.doorList || this.doorMap !== this.objects) {
      this.doorList = [...this.objects.values()].filter((o) => o.kind === 'door');
      this.doorMap = this.objects;
    }
    return this.doorList;
  }

  updateObject(o: WorldObject): void {
    if (o.kind === 'door' && this.objects.get(o.id) !== o) this.doorList = null;   // another object under a door's id
    this.objects.set(o.id, o);
    if (!this.delta.objectsChanged.includes(o)) this.delta.objectsChanged.push(o);
  }

  removeObject(id: string): void {
    if (this.objects.get(id)?.kind === 'door') this.doorList = null;
    if (!this.objects.delete(id)) return;
    this.delta.objectsRemoved.push(id);
    this.delta.objectsChanged = this.delta.objectsChanged.filter(o => o.id !== id);
  }

  /**
   * A cell caught fire (`burning`) or stopped burning, for the live view and replays (Task 4.5). The last change of a
   * cell in one delta wins: it leaves the other list.
   */
  fireChanged(cell: number, burning: boolean): void {
    this.fireMarks.delete(cell);                                   // so the cell goes to the end, in the order of the changes
    this.fireMarks.set(cell, burning);
  }

  /** Removes sand writing whose time is up. */
  expireObjects(): void {
    for (const o of [...this.objects.values()]) {
      if (o.kind === 'sand_writing' && typeof o.state.expiresT === 'number' && o.state.expiresT <= this.t) this.removeObject(o.id);
    }
  }

  private topBlock(x: number, y: number): number {
    const [i, j] = this.grid.cellOf(x, y, 0);
    const k = this.grid.topAny(i, j);
    return k < 0 ? B.Air : this.grid.get(i, j, k);
  }

  isSea(x: number, y: number): boolean {
    return this.topBlock(x, y) !== B.Water && this.grid.standH(x, y) < 0;
  }

  isWater(x: number, y: number): boolean {
    if (this.isSea(x, y)) return true;
    const top = this.topBlock(x, y);
    return top === B.Water || top === B.HotWater;
  }

  /**
   * Metres: the floor at (x, y): the top of the highest solid block that isn't overhead (as `standH`), read as the walk map
   * reads it (`floorUnder`): under a roof an agent built (Task 3.9), the floor of the room under it, and in a doorway under
   * a roof, the threshold (housekeeping part 2). So what is let go of in an agent's own room, or in a doorway, lies on its
   * floor, not on its roof or on the lintel.
   */
  floorH(x: number, y: number): number {
    const g = this.grid;
    const [i, j] = g.cellOf(x, y, g.dims.h0);
    const standable = (k: number): boolean => { const b = g.get(i, j, k); return isSolid(b) && !isOverhead(b); };
    let k = g.dims.nh - 1;
    while (k >= 0 && !standable(k)) k--;
    if (k < 0) return g.dims.h0;
    return g.dims.h0 + (this.floorUnder(i, j, k) + 1) * CELL;
  }

  /**
   * The floor voxel of column (i, j) whose highest block a body could stand on is voxel k: one rule for the walk map
   * (NavGrid.column) and floorH (housekeeping part 2: they had a rule each, and read a block of an agent's right under a
   * roof or leaves, and a doorway, differently). A block an agent built is read by `ceilingFloorUnder`, whatever lies on
   * it; else a block with something solid right on it (a doorway's lintel under the roof) gives way to the highest floor
   * below it with a body's room over it (`coveredFloorUnder`); else it is k.
   */
  floorUnder(i: number, j: number, k: number): number {
    const g = this.grid;
    if (this.cellOwner.has(g.index(i, j, k))) return this.ceilingFloorUnder(i, j, k) ?? k;
    return k + 1 < g.dims.nh && isSolid(g.get(i, j, k + 1)) ? this.coveredFloorUnder(i, j, k) : k;
  }

  /**
   * The floor under a block an agent built (voxel k of column i, j, its column's top) when that block is a ceiling, or null
   * when it is not (Task 3.9; its reviews: one rule for the walk map, NavGrid.column, and floorH). The rule has no walls in
   * it: going down from the block, first the blocks any agent built straight below it (a roof or a lintel can be more than
   * one block thick, and two agents can build one together), then air and what is walked under, never stood on (leaves, a
   * roof, cloth: housekeeping part 2, so a plank in a tree's leaves or on a house's roof is no floor up there), to the first
   * block below, which is the floor if a body stands on it (not water, not a canopy) with CEILING_ROOM over it. So a block on
   * the ground or on another block, a deck over water and a build over a cave's rock roof are no ceilings. Ruling OJ's cost:
   * a deck, an upper floor or a bridge over a dry pit with 2 m of air under it is a ceiling too, and reads the floor below it;
   * and since housekeeping part 2, so is a block laid on leaves, a generated roof or cloth with 2 m under it: walked under,
   * no longer stood on (before, the leaves or roof under it stopped the rule and its top was the floor).
   */
  ceilingFloorUnder(i: number, j: number, k: number): number | null {
    const g = this.grid;
    let b = k - 1;
    while (b >= 0 && isSolid(g.get(i, j, b)) && this.cellOwner.has(g.index(i, j, b))) b--;
    const top = b;
    const passed = (block: number): boolean => !isLiquid(block) && (!isSolid(block) || isOverhead(block));   // a flower too
    while (b >= 0 && passed(g.get(i, j, b))) b--;
    const floor = g.get(i, j, b);
    return b >= 0 && top - b >= CEILING_ROOM && isSolid(floor) && !isOverhead(floor) ? b : null;
  }

  /**
   * For a block (voxel k of column i, j) with something solid right on it: the highest block below it a body stands on with
   * CEILING_ROOM of headroom (a doorway's threshold under the lintel), or k if there is none (a wall under the roof).
   */
  private coveredFloorUnder(i: number, j: number, k: number): number {
    const g = this.grid;
    for (let b = k - 1; b >= 0; b--) {
      const floor = g.get(i, j, b);
      if (!isSolid(floor) || isOverhead(floor)) continue;
      let clear = true;
      for (let q = b + 1; q <= Math.min(b + CEILING_ROOM, g.dims.nh - 1) && clear; q++) clear = !isSolid(g.get(i, j, q));
      if (clear) return b;
    }
    return k;
  }

  /** Where a thing dropped at (x, y) comes to rest: the floor (`floorH`) plus 0.25 per resting block item in that cell. */
  restingHeight(x: number, y: number): number {
    const [ci, cj] = this.grid.cellOf(x, y, 0);
    let n = 0;
    for (const it of this.items.values()) {
      if (it.kind !== 'block' || it.heldBy !== null) continue;
      const [i, j] = this.grid.cellOf(it.pos.x, it.pos.y, 0);
      if (i === ci && j === cj) n++;
    }
    return this.floorH(x, y) + 0.25 * n;
  }

  /**
   * After a block in the column at (x, y) is taken away (chop, mine, dig, smash: Stage 6 Review Focus 2), whatever stood
   * on it comes down onto what is under it now. Items lying still settle lowest first, so a stack of blocks stays a stack
   * (one in flight lands by itself). Agents standing there come down too, unless in the air, climbing or in a boat; a
   * drop past 3 m hurts through the one fall path (applyFall: only with hurtSelf and health on). Returns those agents.
   */
  settleAround(x: number, y: number): Settled[] {
    const [ci, cj] = this.grid.cellOf(x, y, 0);
    const here = (p: XY) => { const [i, j] = this.grid.cellOf(p.x, p.y, 0); return i === ci && j === cj; };
    const lying = [...this.items.values()].filter((it) => it.heldBy === null && it.vel === null && here(it.pos)).sort((a, b) => a.pos.h - b.pos.h);
    for (const it of lying) {
      const h = restingHeightOf(this, it);
      if (h < it.pos.h - EPS) it.pos.h = h;
    }
    const riders = new Set([...this.objects.values()].filter((o) => o.kind === 'boat').map((o) => o.state.riderId));
    const out: Settled[] = [];
    for (const a of this.agents.values()) {
      if (!a.alive || a.anim === 'jump' || a.anim === 'climb' || riders.has(a.id) || !here(a.pos)) continue;
      const h = surfaceBelow(this, a.pos.x, a.pos.y, a.pos.h);
      if (h >= a.pos.h - EPS) continue;
      const dropM = a.pos.h - h;
      a.pos.h = h;
      out.push({ agent: a, dropM, damage: applyFall(this, a, dropM) });
    }
    return out;
  }

  inBounds(x: number, y: number): boolean {
    return Math.hypot(x, y) <= this.boundaryR;
  }

  nearby(from: Pos, radius: number): { items: Item[]; objects: WorldObject[]; agents: AgentBody[]; places: Place[] } {
    const d = (p: XY) => dist2(from, p);
    const sorted = <T>(arr: T[], pos: (t: T) => XY) => arr.sort((a, b) => d(pos(a)) - d(pos(b)));
    return {
      items: sorted([...this.items.values()].filter(i => i.heldBy === null && d(i.pos) <= radius), i => i.pos),
      objects: sorted([...this.objects.values()].filter(o => d(o.pos) <= radius), o => o.pos),
      agents: sorted([...this.agents.values()].filter(a => d(a.pos) <= radius), a => a.pos),
      places: sorted(this.places.filter(p => d(p.center) <= radius + p.radius), p => p.center),
    };
  }

  /**
   * `self`: who is asking, so "home" can mean their own home; `host`: the owner whose home it moved into (Ruling NW), so
   * "home" is that shared home first (H1), its own with none there.
   */
  resolveTarget(text: string, from: Pos, self?: AgentId, host?: AgentId | null): Target {
    let raw = (text ?? '').trim();
    if (!raw) {
      return { kind: 'error', message: "Say where: a place name, an id like stone#3, an agent's name, or x,y coordinates." };
    }

    const m = COORDS.exec(raw);
    if (m) {
      const at = { x: Number(m[1]), y: Number(m[2]) };
      if (!this.inBounds(at.x, at.y)) return { kind: 'error', message: "That spot is outside the island's waters." };
      return { kind: 'point', at };
    }

    const unmarked = raw.replace(TRAILING_MARK, '');
    if (unmarked) raw = unmarked;

    if (self && OWN_HOME_WORDS.has(norm(raw))) {
      const homeOf = (owner: AgentId) => [...this.objects.values()].find((o) => o.kind === 'home' && o.state.owner === owner);
      const mine = (host ? homeOf(host) : undefined) ?? homeOf(self);
      if (mine) return { kind: 'object', obj: mine, at: { x: mine.pos.x, y: mine.pos.y } };
    }

    const item = this.items.get(raw);
    if (item) return { kind: 'item', item, at: { x: item.pos.x, y: item.pos.y } };
    const obj = this.objects.get(raw);
    if (obj) return { kind: 'object', obj, at: { x: obj.pos.x, y: obj.pos.y } };

    if (ID_SHAPE.test(raw)) return { kind: 'error', message: `There's no ${raw} (gone or out of sight).` };

    const key = norm(raw);
    const named = agentByName(this, from, raw);                    // a hider more than 4 m off can't be named (Ruling GH)
    if (named) return 'message' in named ? { kind: 'error', message: named.message } : { kind: 'agent', agent: named, at: { x: named.pos.x, y: named.pos.y } };

    const pkey = key.replace(/^the /, '');
    for (const place of this.places) {
      if ([place.name, ...place.aliases].some(n => norm(n).replace(/^the /, '') === pkey)) {
        return { kind: 'place', place, at: { ...place.center } };
      }
    }

    // A build as YOU SEE names it ("your build", "Blue's build"): the nearest block of that agent's nearest build.
    const built = /^(?:(my|your)|(.+)['’]s) build$/.exec(key);
    const builder = built ? (built[1] ? self : [...this.agents.values()].find((a) => norm(a.name) === norm(built[2]))?.id) : undefined;
    if (builder) {
      const b = builtClusters(this, from, Infinity).find((c) => c.owner === builder);
      return b ? { kind: 'point', at: { x: b.nearest.x, y: b.nearest.y } } : { kind: 'error', message: `You don't see ${raw}.` };
    }

    const nearest =<T extends { pos: Pos }>(all: Iterable<T>, ok: (t: T) => boolean, range: number): T | undefined =>
      [...all].filter(t => ok(t) && dist2(from, t.pos) <= range).sort((a, b) => dist2(from, a.pos) - dist2(from, b.pos))[0];

    // A word that names an object kind as well as an item kind (Task 3.9: door, chest) means the object: the nearest
    // within OBJECT_RANGE wins over any item of that kind (one is named by its id), and only without one is it the item.
    const both = OBJECT_TOO.find(k => matchesKind(k, pkey));
    const objectToo = both ? nearest(this.objects.values(), o => o.kind === both, OBJECT_RANGE) : undefined;
    if (objectToo) return { kind: 'object', obj: objectToo, at: { x: objectToo.pos.x, y: objectToo.pos.y } };
    const foundItem = nearest(this.items.values(), i => i.heldBy === null && matchesKind(i.kind, pkey), ITEM_RANGE);
    if (foundItem) return { kind: 'item', item: foundItem, at: { x: foundItem.pos.x, y: foundItem.pos.y } };
    if (ITEM_KINDS.some(k => matchesKind(k, pkey))) return { kind: 'error', message: `You don't see any ${raw} nearby.` };

    // By kind (bush) or by the name it is shown with (berry bush), as the tools' "an id or a name" promises.
    const isIt = (o: WorldObject): boolean => norm(o.kind) === pkey || norm(o.name) === pkey;
    const foundObj = nearest(this.objects.values(), isIt, OBJECT_RANGE);
    if (foundObj) return { kind: 'object', obj: foundObj, at: { x: foundObj.pos.x, y: foundObj.pos.y } };
    if ([...this.objects.values()].some(isIt)) return { kind: 'error', message: `You don't see any ${pkey} nearby.` };

    return { kind: 'error', message: `I don't know "${raw}". Known places: ${this.places.map(p => p.name).join(', ')}.` };
  }

  /** Returns and clears the pending changes. */
  takeDelta(): WorldDelta {
    const d = this.delta;
    for (const [cell, burning] of this.fireMarks) (burning ? d.fires.started : d.fires.ended).push(cell);
    this.delta = emptyDelta();
    this.fireMarks = new Map();
    return d;
  }
}
