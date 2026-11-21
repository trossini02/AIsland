import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ALL_ILLEGAL, bigWorld, classicWorld, fullWorld, type WorldConfig } from '../../shared/config';
import { generateWorld, spawnSpots } from './index';
import { TREE_KINDS } from './structures';

const NO_PLACES = { market: false, onsen: false, port: false };
const ALL_PLACES = { market: true, onsen: true, port: true };
const sha256 = (data: Uint8Array): string => createHash('sha256').update(data).digest('hex');

/**
 * The world-generation version (Task 0.2, R-OF8, Ruling LF): a saved run rebuilds its island with the generator it was made
 * with, so its replay and report show the island its agents lived on. Version 1, which a run saved before versions reads as,
 * is the generator as it was before this build.
 */
describe('world-generation versions', () => {
  // Pins v1 through generateWorld, the path replays and resumes use. Classic and Full are the pins of classic.test.ts and
  // full.test.ts (Ruling AS); Big seed 909146722 is the owner's 5-agent run, pinned from the code before Task 0.2.
  // Final review (worldgen M1): the objects (trees without their cells), items, places and spawns are pinned too, as for
  // versions 2 and 3, and a police run's Full island with every place on. Each second hash was made with the code before
  // Task 0.2 (013342e) and is the same at be704f8; the grid hashes are the pins above, unmoved.
  it("version 1 builds exactly today's islands", { timeout: 60_000 }, () => {
    const pin = (w: WorldConfig): [string, string] => {
      const g = generateWorld({ ...w, worldgenVersion: 1 });
      const objects = g.objects.map((o) => (TREE_KINDS.has(o.kind) ? { ...o, state: { ...o.state, cells: undefined } } : o));
      return [sha256(g.grid.data), sha256(new TextEncoder().encode(JSON.stringify([objects, g.items, g.places, g.spawns])))];
    };
    expect(pin(classicWorld(1))).toEqual([
      '3894a68e3f94420a24624ccee8e18298ffd26032884ab2c3892d21f3b9a0958f', '66a39d8083301c1c904338e0408d59a234f1cdbaae58f59f07adb6edc09333be',
    ]);
    expect(pin({ ...fullWorld(1), places: NO_PLACES })).toEqual([
      '43da07e18945a224755256cf17d254f42df3aef017bf24796215bd4373f175c1', '509563fae33a365dfd790195f115200211c7bf2913f06bf14f5f4cd5034d5774',
    ]);
    expect(pin({ ...bigWorld(909146722), places: ALL_PLACES })).toEqual([
      'e5b3933e81dcb289fd6b740ed7fe1f1dab45b8a79ae2de72507be3c436504740', '8777f1d349337e934c4cf3ff2a68d85c53bc0f5e9813529b09112c56635f07f6',
    ]);
    const police: WorldConfig['law'] = { enforcement: 'police', officer: 'agent-1', illegal: { ...ALL_ILLEGAL } };
    expect(pin({ ...fullWorld(1), places: ALL_PLACES, law: police })).toEqual([
      'b9471118d02335e46e7a029eb31579535bd0b6d96fa6eafd221ac8472ba2f9e2', '0f3c2c0395c2865f825d9e7ef5e2e4f4f96b4bbb7ebd1823e2631c9f7afd9fd1',
    ]);
  });

  // Final review (worldgen M2): where agents start is read with the run's own version, never the newest by default.
  it("spawnSpots gives a version's own spawns, and the version can't be left out", () => {
    expect(spawnSpots('full', 1)).toHaveLength(5);
    expect(spawnSpots('full', 3)).toHaveLength(10);
    expect(spawnSpots('full', 3).slice(0, 5)).toEqual(spawnSpots('full', 1));
    // @ts-expect-error the version is required: left out, an old run would start at the newest version's spots
    const leftOut = (): unknown => spawnSpots('full');
    expect(leftOut).toBeTypeOf('function');
  });

  // Task 3.2 (Ruling LF, R-OF6): version 2 is version 1 plus the Full island's village. Pinned per size step (Ruling MM): the
  // voxels, then the objects (trees without their cells: they are derived from the seed, Ruling FI), items, places and spawns.
  it('version 2 builds the Full island with its village of small houses', { timeout: 60_000 }, () => {
    const pin = (homes: number): [string, string] => {
      const g = generateWorld({ ...fullWorld(1), homes, worldgenVersion: 2 });
      const objects = g.objects.map((o) => (TREE_KINDS.has(o.kind) ? { ...o, state: { ...o.state, cells: undefined } } : o));
      return [sha256(g.grid.data), sha256(new TextEncoder().encode(JSON.stringify([objects, g.items, g.places, g.spawns])))];
    };
    expect(pin(3)).toEqual([                     // roomy houses
      '87ef6d6bdcd62e8a153323daa391b66b43d4835f9828f4de593bd040146d7458', 'aba495c6c510644e2eb6d18ecae3a7127623ec51b7769fe210a0daaa91237ecf',
    ]);
    expect(pin(5)).toEqual([                     // medium: every preset's five
      '7af8b3ff4ca959f179985d3727ce29aa9caba96eb1f027d7ccbf4b5d83ce4274', 'ff135efcd7b436629c605aed4ca01a1ff196ee03412bcbaf8769a8d4886ae018',
    ]);
    expect(pin(10)).toEqual([                    // small
      '000b4e5431b0028db0238fc62b2a2adf8334d59161c8544a8e85591e5e8da237', 'f8e9f8429294ecb86f1202728c8cac1aa2328d8c1dfc68ecf2184196788184a8',
    ]);
  });

  // Task 3.3: version 2 on the Big island (homes 6 to 10 behind its five, medium for 7 and small for 10) and on the Classic
  // island (a house per agent, one count per size step), pinned the same way.
  it('version 2 builds the Big and Classic islands with their villages', { timeout: 60_000 }, () => {
    const pin = (w: WorldConfig): [string, string] => {
      const g = generateWorld({ ...w, worldgenVersion: 2 });
      const objects = g.objects.map((o) => (TREE_KINDS.has(o.kind) ? { ...o, state: { ...o.state, cells: undefined } } : o));
      return [sha256(g.grid.data), sha256(new TextEncoder().encode(JSON.stringify([objects, g.items, g.places, g.spawns])))];
    };
    expect(pin({ ...bigWorld(1), homes: 7 })).toEqual([             // medium homes 6 and 7
      'a7acf0abe2d16d2ddaea494c30d0b78196d635a52679e8c3f68e7ac1b33cfbe9', '504bd80f9215cc2a06e5e6fdff7b95645c241974e8e28b61794c48fb98eeeeeb',
    ]);
    expect(pin({ ...bigWorld(1), homes: 10 })).toEqual([            // small homes 6 to 10
      '5a6dbda28fd5314c93a46be3d357ae8e9321b570dfd652da23895820b2d972ba', '8a04b614c5c13cb0f79fdd5693b2d930c74a92f47702ceecc760d65092def0ba',
    ]);
    expect(pin({ ...classicWorld(1), homes: 4 })).toEqual([         // roomy
      '7c8689dae2cbb97ee2883df4862f18adf9a9e79774cf0eaf53559bcc21c39d00', '0131e2c11736b199c589782c61733f7ebe95d35d7310d0d3c0fc61b5ac896527',
    ]);
    expect(pin({ ...classicWorld(1), homes: 7 })).toEqual([         // medium
      '9536a10af06d5208a78f3c2d9d9af3777c65494952c1bd7dadd836e4c5da5895', '1297af6c54730cb24b9724dd7a3c9f16becdadb1d14e98f8683fb73eda38a1b5',
    ]);
    expect(pin({ ...classicWorld(1), homes: 10 })).toEqual([        // small
      '4be091002435fc222bf0a34508f3b3585fc03bca7ae45fe1e98387363aa6380a', '0d9f4898aa79a66fc61c593b5cf85d72156c911c74a9f61174944d3c37f81be3',
    ]);
  });

  // Task TR (Ruling PF): version 3 is version 2 without the running track on the Full and Big islands (no track, lane line,
  // track bridge or "running track" place, nor any levelling or keeping clear for it). The Classic island never had one:
  // its version 3 is its version 2, byte for byte.
  it('version 3 builds the Classic island exactly as version 2 does', { timeout: 60_000 }, () => {
    const pin = (w: WorldConfig, worldgenVersion: number): [string, string] => {
      const g = generateWorld({ ...w, worldgenVersion });
      const objects = g.objects.map((o) => (TREE_KINDS.has(o.kind) ? { ...o, state: { ...o.state, cells: undefined } } : o));
      return [sha256(g.grid.data), sha256(new TextEncoder().encode(JSON.stringify([objects, g.items, g.places, g.spawns])))];
    };
    for (const homes of [4, 7, 10]) expect(pin({ ...classicWorld(1), homes }, 3), `${homes} houses`).toEqual(pin({ ...classicWorld(1), homes }, 2));
  });

  // Pinned the same way as version 2, per size step. On the Full island the forest, its sticks and the flowers are drawn
  // without keeping clear of the track, so they differ from version 2's; the Big island keeps every object and item.
  it('version 3 builds the Full and Big islands without the running track', { timeout: 60_000 }, () => {
    const pin = (w: WorldConfig): [string, string] => {
      const g = generateWorld({ ...w, worldgenVersion: 3 });
      const objects = g.objects.map((o) => (TREE_KINDS.has(o.kind) ? { ...o, state: { ...o.state, cells: undefined } } : o));
      return [sha256(g.grid.data), sha256(new TextEncoder().encode(JSON.stringify([objects, g.items, g.places, g.spawns])))];
    };
    expect(pin({ ...fullWorld(1), homes: 3 })).toEqual([       // roomy houses
      '38b54f56b5fb96ef47568e60260e9750734cd115b8d1f2107a08c4b3671a5e61', 'ee29ff63f246145beed03317d9c267bb2be0450017c3f774ff42bc18348a3517',
    ]);
    expect(pin({ ...fullWorld(1), homes: 5 })).toEqual([       // medium: every preset's five
      '9ef7a0f073846fce58c969827dd830b78ea64031d4537b0dbe3e9242de5c740f', 'f27d20c40bdb6428beb402dfe8db1ba9be0c13b30fc1ac5ae3533dd056f293bf',
    ]);
    expect(pin({ ...fullWorld(1), homes: 10 })).toEqual([      // small
      'bcd4619b2dc726aab7146519459d0c2fd1134a3bd5d815a97e3c32fcc1fe4a9c', '735b14b2894946555a5e5afbb2a72371e5f08b763b8d0185b83ec67bd3820751',
    ]);
    expect(pin({ ...bigWorld(1), homes: 7 })).toEqual([        // medium homes 6 and 7
      '4f527776986d66af9121501288286c417112768d63b1cb27d63dbc14befa496b', '9c132e2344f98a2bf36337f5210d5fe50fb4036d72493dbd7c75353667a8924a',
    ]);
    expect(pin({ ...bigWorld(1), homes: 10 })).toEqual([       // small homes 6 to 10
      'a295abef54cbcbbb68d7bc6c173b7d31df98eb3b41755ade7d1b16834d18f79d', '609bb9c692784de369b21ae944675f11c5ae37fb1f434d7208b9a685baea7e50',
    ]);
  });

  it('refuses a world version the app does not know', () => {
    expect(() => generateWorld({ ...fullWorld(1), worldgenVersion: 7 })).toThrow('This island was made by a newer version of the app (world version 7).');
  });
});
