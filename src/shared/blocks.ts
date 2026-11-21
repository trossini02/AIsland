export const B = {
  Air: 0, Grass: 1, Dirt: 2, Sand: 3, Stone: 4, Rock: 5, Snow: 6, Water: 7,
  Track: 8, TrackLine: 9, Path: 10, Log: 11, Leaves: 12, PalmLeaves: 13,
  Planks: 14, Roof: 15, FlowerRed: 16, FlowerYellow: 17, FlowerWhite: 18,
  Cloth: 19, Bush: 20, Gravel: 21, StoneBrick: 22, HotWater: 23, CaveRock: 24,
} as const;

export interface BlockDef { id: number; name: string; color: number; solid: boolean; liquid: boolean; overhead: boolean }

// Bush is overhead because pine needles are built from it (a bush on the ground is walked through).
// Cave rock is ground (Ruling LA): the mountain over the cave tunnel is stood on, not walked under.
const OVERHEAD_IDS: number[] = [B.Roof, B.Leaves, B.PalmLeaves, B.Cloth, B.Bush];

function def(id: number, name: string, color: number, solid = true, liquid = false): BlockDef {
  return { id, name, color, solid, liquid, overhead: OVERHEAD_IDS.includes(id) };
}

/** Indexed by block id. Original palette, 0xRRGGBB. */
export const BLOCKS: BlockDef[] = [
  def(B.Air, 'Air', 0x000000, false),
  def(B.Grass, 'Grass', 0x6fae4a),
  def(B.Dirt, 'Dirt', 0x8a6547),
  def(B.Sand, 'Sand', 0xe3d49a),
  def(B.Stone, 'Stone', 0x9a9ca3),
  def(B.Rock, 'Rock', 0x6b6a72),
  def(B.Snow, 'Snow', 0xf2f6fa),
  def(B.Water, 'Water', 0x3f8fd0, false, true),
  def(B.Track, 'Track', 0xc4503f),          // red running-track surface
  def(B.TrackLine, 'Track line', 0xe8e2c8),
  def(B.Path, 'Path', 0xb89c72),
  def(B.Log, 'Log', 0x6e4a2e),
  def(B.Leaves, 'Leaves', 0x3f8a3c),
  def(B.PalmLeaves, 'Palm leaves', 0x58b05a),
  def(B.Planks, 'Planks', 0xc79a5b),
  def(B.Roof, 'Roof', 0xb5503c),
  def(B.FlowerRed, 'Red flower', 0xd8404a, false),
  def(B.FlowerYellow, 'Yellow flower', 0xf0c43a, false),
  def(B.FlowerWhite, 'White flower', 0xf6f3ea, false),
  def(B.Cloth, 'Cloth', 0xd9d0c0),
  def(B.Bush, 'Bush', 0x2f6f3a),
  def(B.Gravel, 'Gravel', 0x8c8780),
  def(B.StoneBrick, 'Stone brick', 0x84868e),
  def(B.HotWater, 'Hot water', 0x62c4c8, false, true),
  def(B.CaveRock, 'Cave rock', 0x686770),
];

export function isSolid(b: number): boolean {
  return BLOCKS[b]?.solid ?? false;
}

export function isLiquid(b: number): boolean {
  return BLOCKS[b]?.liquid ?? false;
}

/** True for blocks an agent walks under (roof, canopy, cloth). */
export function isOverhead(b: number): boolean {
  return BLOCKS[b]?.overhead ?? false;
}
