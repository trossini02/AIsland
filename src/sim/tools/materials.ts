import { B } from '../../shared/blocks';
import type { ItemKind } from '../../shared/entities';
import { ITEM_DEFS } from '../../shared/items';

/**
 * The block `build` makes of each material (Task 6.3), in the order the tool names them. Its own module, so hands.ts
 * (place_block, which builds with them since Task 1.7) and craft.ts (build) both read it. (hands.ts and craft.ts do import each
 * other now, for buildAt and the walk; both only call across at run time.)
 */
export const BUILD_BLOCKS: Partial<Record<ItemKind, number>> = {
  plank: B.Planks, stone_block: B.StoneBrick, log: B.Log, dirt: B.Dirt, sand: B.Sand, block: B.StoneBrick,
};

/** True for an item kind `build` makes a block of. */
export function buildsWith(kind: ItemKind): boolean { return BUILD_BLOCKS[kind] !== undefined; }

/** The materials place_block and build name, in words ("plank, stone block, log, dirt or sand"); the toy block is left out. One source for every text that lists them. */
export const MATERIAL_WORDS = ((): string => {
  const names = (Object.keys(BUILD_BLOCKS) as ItemKind[]).filter((k) => k !== 'block').map((k) => ITEM_DEFS[k].name);
  return `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
})();
