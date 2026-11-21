import { GRID_BIG, type VoxelGrid } from '../voxels';
import { BIG } from './bigLayout';
import { generateTerrain, withoutTrack, type TerrainLayout } from './terrain';

/** The Big island as the terrain generator sees it (spec §11.2). */
export const BIG_TERRAIN: TerrainLayout = {
  shore: BIG.shore, grass: BIG.grass, track: BIG.track,
  mountain: BIG.mountain, rockH: 14, snowH: 21, cave: BIG.cave,
  spring: BIG.spring, pond: BIG.lake, stream: BIG.stream, paths: BIG.paths,
  flat: [BIG.square, BIG.townHall, BIG.police, BIG.library, BIG.shop, ...BIG.homes, BIG.farm],
};

/**
 * Terrain voxels of the Big island on GRID_BIG, by the same rules as the Full island's. `track` false: without the running
 * track (world version 3, Task TR).
 */
export function generateBigTerrain(seed: number, track = true): VoxelGrid {
  return generateTerrain(seed, track ? BIG_TERRAIN : withoutTrack(BIG_TERRAIN), GRID_BIG);
}
