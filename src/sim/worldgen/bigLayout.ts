/**
 * Big island layout in map metres (x east, y south), copied from spec §11.2. Bearings are compass
 * bearings around the track's centre: 0 = north (−y), 90 = east (+x), 180 = south (+y).
 * The running track is an open arc (Ruling R): nothing crosses it but the pier and port paths.
 * Task 4.2 re-routed four paths that ran through the village buildings (the library, the town hall,
 * home 3 and the police station) round them, and added short paths from the square and the home
 * lane to each building's door.
 */
export const BIG = {
  shore: { c: { x: 0, y: 4 }, r: 101 }, grass: { c: { x: 0, y: -3 }, r: 88 },
  track: { c: { x: 0, y: -3 }, r: 80, width: 1.5, fromDeg: 90, toDeg: 180 },   // bearings: 90 = east (80,-3) → 180 = south (0,77)
  mountain: { c: { x: -5, y: -52 }, baseR: 24, height: 26, trailStart: { x: -5, y: -28 } },
  cave: { mouth: { x: -29, y: -52 }, end: { x: -16, y: -52 }, width: 1.5, height: 2 },
  spring: { x: -8, y: -32 }, lake: { c: { x: -14, y: 0 }, rx: 6, ry: 4 },
  stream: [{x:-8,y:-32},{x:-14,y:0},{x:-30,y:6},{x:-50,y:10},{x:-78,y:14},{x:-106,y:20}],
  forest: { c: { x: -45, y: 30 }, rx: 20, ry: 24, trees: 250 },
  square: { x0: 16, x1: 40, y0: 13, y1: 31 }, board: { x: 28, y: 22 }, well: { x: 34, y: 26 },
  townHall: { x0: 20, x1: 36, y0: 2, y1: 11 }, police: { x0: 43, x1: 53, y0: 15, y1: 27, cell: { x0: 49, x1: 53, y0: 22, y1: 27 } },
  library: { x0: 4, x1: 13, y0: 15, y1: 27 }, shop: { x0: 21, x1: 35, y0: 34, y1: 42 },
  homes: [0,1,2,3,4].map(k => ({ x0: -2 + 9.5 * k, x1: 5 + 9.5 * k, y0: 46, y1: 53 })),
  farm: { x0: -14, x1: 0, y0: 28, y1: 40 },
  meadow: { c: { x: 45, y: -30 }, r: 16 }, bigRock: { x: 50, y: -35 },
  onsen: { c: { x: 18, y: -58 }, r: 3 },
  pier: { from: { x: 0, y: 105 }, to: { x: 0, y: 118 }, width: 3 }, port: { x0: 92, x1: 110, y0: 10, y1: 13 },
  campfire: { x: -50, y: 78 }, tidePools: { x: 65, y: -68 },
  paths: [
    [{x:16,y:14},{x:-6,y:6},{x:-14,y:4}],              // square → lake, north of the library
    [{x:-20,y:4},{x:-30,y:14},{x:-38,y:22}],           // lake → forest
    [{x:-8,y:-4},{x:-6,y:-20},{x:-5,y:-28}],           // lake → mountain trail
    [{x:39,y:13},{x:38,y:-4},{x:44,y:-18}],            // square → meadow, east of the town hall
    [{x:28,y:31},{x:28,y:34}],                         // square → shop door
    [{x:15.75,y:31},{x:15.75,y:57},{x:10,y:70},{x:2,y:104}],   // square → home lane → pier, between homes 2 and 3 (crosses the track arc at ground level)
    [{x:40,y:29},{x:55,y:29},{x:70,y:16},{x:92,y:11.5}],       // square → port, south of the police station (crosses the track arc at ground level)
    [{x:-6,y:44},{x:44,y:44}],                         // home lane
    [{x:28,y:11},{x:28,y:13}],                         // square → town hall door
    [{x:40,y:21},{x:43,y:21}],                         // square → police station door
    [{x:13,y:21},{x:16,y:21}],                         // square → library door
    ...[1.5, 11, 20.5, 30, 39.5].map((x) => [{x,y:44},{x,y:46}]),   // home lane → each home's door
  ],
  boundaryR: 118,
} as const;
