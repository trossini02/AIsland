import type { Vitals } from '../sim/vitals';
import type { VoxelGrid } from '../sim/voxels';
import type { AgentColor, AgentId } from './config';
import type { AnimState } from './events';
import type { Pos, XY } from './geometry';

export type ItemKind = 'block'|'stone'|'big_rock'|'ball'|'stick'|'shell'
  | 'berries'|'fish'|'cooked_fish'|'mushroom'|'seed'|'vegetable'|'running_shoes'|'pickaxe'|'fishing_rod'|'mystery_box'
  | 'log'|'plank'|'stone_block'|'dirt'|'sand'|'axe'|'torch'
  | 'soup'|'juice'|'flowers'|'pearl'
  | 'drum'|'flute'
  | 'wooden_pickaxe'|'door'|'chest'
  | 'walkie_talkie';

/** A loose thing that can be picked up. Ids are `${kind}#${n}`. */
export interface Item { id: string; kind: ItemKind; pos: Pos; vel: Pos | null; heldBy: AgentId | null; owner: AgentId | null; meta: Record<string, unknown> }

export type ObjectKind = 'tree'|'bush'|'mushroom_patch'|'fallen_log'|'bed'|'table'|'chest'|'fireplace'|'desk'|'well'
  |'garden_plot'|'flag'|'umbrella'|'lounger'|'palm'|'campfire'|'tide_pool'|'pier'|'bridge'|'cave'|'sign'|'sand_writing'
  |'notice_board'|'market_counter'|'onsen_pool'|'boat'|'crate'
  |'home'|'door'|'nameplate'|'town_hall'|'police_desk'|'jail_cell'|'library_shelf'
  |'sapling'|'arrangement'|'sandcastle';

/** What `examine` says about an object, after its name: how it looks, never what to do with it. A kind without one shows its name only. */
export const OBJECT_DESCRIPTIONS: Partial<Record<ObjectKind, string>> = {
  tree: 'A tall tree with a sturdy trunk and a leafy crown.',
  palm: 'A palm tree leaning over the sand.',
  bush: 'A low, thick bush with small red berries.',
  mushroom_patch: 'A cluster of mushrooms growing in the shade.',
  fallen_log: 'An old tree trunk lying on the ground.',
  bed: 'A wooden bed with a mattress and a pillow.',
  table: 'A wooden table with a stool on each side.',
  chest: 'A wooden chest with a dark lid.',
  fireplace: 'A stone fireplace with a chimney that goes up through the roof.',
  desk: 'A small writing desk with a stool. A journal lies on it.',
  well: 'A round stone well with fresh water far down inside.',
  garden_plot: 'A raised bed of dark soil in a frame of planks.',
  flag: 'A flag on a pole, flying at the top of the mountain.',
  umbrella: 'A striped beach umbrella that throws a patch of shade.',
  lounger: 'A wooden beach lounger.',
  campfire: 'A ring of stones around a fire pit, with log seats.',
  tide_pool: 'A shallow pool of sea water among the rocks.',
  pier: 'A wooden pier that runs out over the sea.',
  bridge: 'A wooden bridge over the water.',
  cave: 'A dark opening into the mountain.',
  crate: 'A weathered wooden crate with a rope band, washed up by the sea.',
  sign: 'A wooden board on a post, with writing on it.',
  notice_board: 'A wooden notice board on two posts, where anyone can pin a note for the others to read.',
  home: 'A small wooden home with a bed, a table and a chest.',
  door: 'A plank door in a doorway. It opens when someone walks through and shuts behind them.',
  nameplate: 'A cream-coloured plate on the wall beside a door.',
  town_hall: 'A big wooden hall with benches facing a lectern, a place for meetings.',
  police_desk: 'A wooden desk with a stool, where the police take reports.',
  jail_cell: 'A small room with stone walls and a gap hung with cloth bars.',
  library_shelf: 'A tall bookshelf full of books about the island.',
  market_counter: 'A waist-high wooden counter.',
  onsen_pool: 'A round pool of steaming hot water in a rim of stone.',
  boat: 'A small wooden boat, moored on the water.',
  sapling: 'A young tree, knee-high, with a few small leaves.',
  arrangement: 'Small things laid out on the ground in a shape.',
  sandcastle: 'A little castle of sand with a tower at each corner.',
};

/** A fixed feature of the island. Ids are `${kind}#${n}`. `pos.h` is the height it stands on. */
export interface WorldObject { id: string; kind: ObjectKind; name: string; pos: Pos; radius: number; state: Record<string, unknown> }

/** A named area that agents can go to by name or alias. */
export interface Place { name: string; aliases: string[]; center: XY; radius: number; description: string }

export interface AgentBody { id: AgentId; name: string; color: AgentColor; pos: Pos; vel: Pos; facing: number;
  inventory: string[]; alive: boolean; coins: number; wearing: string[]; anim: AnimState;
  /** Present only while at least one vital is switched on in the world. */
  vitals?: Vitals;
  /**
   * Company and Fun (Task 4.10, `needs.ts`), 0..100 where 100 = full: present only with the world's "Company and fun" on.
   * `lonelyTold` / `boredTold`: its notice was given, and comes again only once the need has risen above 60.
   */
  needs?: { company: number; fun: number; lonelyTold?: boolean; boredTold?: boolean };
  /**
   * Set while the agent is asleep (island seconds); it is not asked to decide until this is cleared (Stage 2 Task 2.5). A
   * `night` sleep (begun at bedtime, 19:00–06:00) lasts until `untilT`, the next 06:00; a `nap` (by day) has no end of its
   * own (`untilT` Infinity) and lasts until energy is full, or becomes a night's at 19:00. `bed`: the bed's id it lies in,
   * or null on the ground. `getUpAt`: where it stood before lying down in that bed, where it gets up (a bed's top has no
   * walk-map way off it). A saved sleep without `kind` reads as a night's.
   */
  sleep?: { startT: number; untilT: number; kind: 'night' | 'nap'; bed: string | null; getUpAt?: Pos } | null;
  /** Why the agent last woke up, until its next observation tells it. */
  wakeReason?: string | null;
  /** Knocked down by a hit without health (island seconds): until then it lies still and its actions wait. */
  stunnedUntil?: number | null;
  /** The tree or palm the agent is up in (Task 7.3's climb_tree): it stands on top of its crown and sees farther. */
  upIn?: string | null }

export interface GeneratedWorld {
  grid: VoxelGrid; objects: WorldObject[]; items: Item[]; places: Place[]; spawns: Pos[]; boundaryR: number;
  /**
   * The cells the generator built as man-made structures (Ruling AV): public property, or a home owner's. Every other
   * cell is nature. Rebuilt from the seed with the island; an island without structures (Classic) has none.
   */
  structures?: Set<number>;
  /** The deck cells of a bridge the running track crosses (only the Full island has one): also structure cells. */
  trackBridge?: Set<number>;
  /** Features the generator found no room for and left out (e.g. `a boulder`); empty on every normal island. */
  skipped?: string[];
}
