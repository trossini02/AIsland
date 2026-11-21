/**
 * Full island layout in map metres (x east, y south), copied from spec §4.2.
 * One change from the spec: `cave.end` is (-3,-19), not (-5,-19), so the 7 m
 * tunnel reaches far enough into the mountain to have rock overhead (Ruling B).
 */
export const FULL = {
  shore: { c: { x: 0, y: 1.5 }, r: 50.5 },          // north edge y=-49 (4 m beach), south y=52 (13 m beach)
  grass: { c: { x: 0, y: -3 }, r: 42 },
  track: { c: { x: 0, y: -3 }, r: 36, width: 1.5 },
  mountain: { c: { x: 3, y: -18 }, baseR: 14, height: 15, trailStart: { x: -1.45, y: -5.8 } },
  cave: { mouth: { x: -10, y: -19 }, end: { x: -3, y: -19 }, width: 1.5, height: 2 },
  forest: { c: { x: -19, y: 10 }, rx: 11, ry: 14, trees: 70 },
  spring: { x: -2, y: -9 }, pond: { c: { x: -7, y: 3 }, rx: 2, ry: 1.5 },
  stream: [{x:-2,y:-9},{x:-7,y:3},{x:-15,y:6},{x:-25,y:9},{x:-33.5,y:10.5},{x:-42,y:14},{x:-50,y:18}],
  bridge: { x: -33.5, y: 10.5 },
  house: { x0: 10, x1: 18, y0: 0, y1: 6, door: { x: 14, y: 6 } },
  // The police post, built only for police runs (Task 4.6, Ruling DS), with its jail cell in the south-east corner.
  police: { x0: -4, x1: 2, y0: 12, y1: 17, cell: { x0: -1, x1: 2, y0: 14, y1: 17 } },
  garden: { x0: 11, x1: 16, y0: 8, y1: 12 }, well: { x: 20, y: 9 },
  board: { x: 19.5, y: 3 },
  meadow: { c: { x: 24, y: -12 }, r: 8 }, bigRock: { x: 26, y: -15 },
  pier: { from: { x: 0, y: 50 }, to: { x: 0, y: 60 }, width: 3 },
  campfire: { x: -26, y: 38 }, tidePools: { x: 35, y: -30 },
  market: { x0: 19, x1: 25, y0: 13, y1: 18 }, onsen: { c: { x: -12, y: -26 }, r: 3 },
  port: { x0: 44, x1: 57, y0: 8, y1: 10 },
  paths: [
    [{x:14,y:6.5},{x:12,y:20},{x:8,y:44}],          // house → south beach
    [{x:10,y:2},{x:4,y:-2},{x:-1.45,y:-5.8}],       // house → mountain trail
    [{x:10,y:3},{x:2,y:3},{x:-4.5,y:3}],            // house → pond
    [{x:-9.5,y:3},{x:-11,y:7}],                     // pond → forest
    [{x:16,y:0},{x:18,y:-4},{x:22,y:-7}],           // house → meadow
  ],
  boundaryR: 58,
} as const;
