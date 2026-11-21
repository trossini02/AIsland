import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

/** Draws AIsland's icon: a small voxel island (grass, sand, one tree) on the sea. Original art, plain polygons, no antialiasing. */

type RGB = [number, number, number];
/** 1024 x 1024: a Mac build needs at least 512 (Task 8.2 review M2); the Windows .ico is made from it. Drawn on a 256 grid, scaled. */
const SIZE = 1024;
const S = SIZE / 256;
const png = new PNG({ width: SIZE, height: SIZE });

const hex = (s: string): RGB => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
const shade = (c: RGB, f: number): RGB => [Math.round(c[0] * f), Math.round(c[1] * f), Math.round(c[2] * f)];

function put(x: number, y: number, c: RGB): void {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
  const i = (y * SIZE + x) * 4;
  png.data[i] = c[0]; png.data[i + 1] = c[1]; png.data[i + 2] = c[2]; png.data[i + 3] = 255;
}

/** Fills a convex polygon by testing each pixel centre. */
function polygon(pts: [number, number][], c: RGB): void {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  for (let y = Math.floor(Math.min(...ys)); y <= Math.ceil(Math.max(...ys)); y++) {
    for (let x = Math.floor(Math.min(...xs)); x <= Math.ceil(Math.max(...xs)); x++) {
      const px = x + 0.5, py = y + 0.5;
      let sign = 0, inside = true;
      for (let i = 0; i < pts.length && inside; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
        const cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax);
        if (cross !== 0) { if (sign !== 0 && Math.sign(cross) !== sign) inside = false; sign = Math.sign(cross); }
      }
      if (inside) put(x, y, c);
    }
  }
}

// Sea, with rounded corners and a darker rim.
const SEA = hex('#1c6e9c'), SEA_DARK = hex('#134f75');
const R = 52 * S;
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const dx = Math.max(R - x, x - (SIZE - 1 - R), 0), dy = Math.max(R - y, y - (SIZE - 1 - R), 0);
    if (dx * dx + dy * dy > R * R) continue;
    const edge = Math.min(x, y, SIZE - 1 - x, SIZE - 1 - y);
    put(x, y, edge < 6 * S ? SEA_DARK : SEA);
  }
}

// Isometric cubes: i runs south-east, j south-west, level is the height in cubes.
const W = 20 * S;                   // half the width of a cube's top face
const OX = SIZE / 2, OY = 142 * S;
function cube(i: number, j: number, level: number, top: RGB): void {
  const cx = OX + (i - j) * W;
  const cy = OY + (i + j) * (W / 2) - level * W;
  polygon([[cx, cy - W / 2], [cx + W, cy], [cx, cy + W / 2], [cx - W, cy]], top);
  polygon([[cx - W, cy], [cx, cy + W / 2], [cx, cy + W / 2 + W], [cx - W, cy + W]], shade(top, 0.78));
  polygon([[cx + W, cy], [cx, cy + W / 2], [cx, cy + W / 2 + W], [cx + W, cy + W]], shade(top, 0.58));
}

const GRASS = hex('#6cc04a'), SAND = hex('#ecd58f'), DIRT = hex('#9a6b3f'), STONE = hex('#8b8f98');
const TRUNK = hex('#7a4b25'), LEAF = hex('#2f8f3c'), FLOWER = hex('#f2556b');

// 0 = water, 1 = sand, 2 = grass. A rounded blob of 5x5 columns.
const MAP = [
  [0, 1, 1, 1, 0],
  [1, 2, 2, 2, 1],
  [1, 2, 2, 2, 1],
  [1, 2, 2, 1, 1],
  [0, 1, 1, 1, 0],
];
const columns: { i: number; j: number; kind: number }[] = [];
MAP.forEach((row, j) => row.forEach((kind, i) => { if (kind) columns.push({ i: i - 2, j: j - 2, kind }); }));
columns.sort((a, b) => a.i + a.j - (b.i + b.j));
for (const c of columns) {
  cube(c.i, c.j, 0, c.kind === 2 ? DIRT : STONE);          // base layer, only its sides show at the rim
  cube(c.i, c.j, 1, c.kind === 2 ? GRASS : SAND);
}

// One tree and one flower on the grass, drawn after the ground.
cube(0, 0, 2, TRUNK);
cube(0, 0, 3, LEAF);
cube(0, 0, 4, shade(LEAF, 1.12));
cube(1, 0, 2, FLOWER);

const out = path.resolve('resources', 'icon.png');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, PNG.sync.write(png));
console.log(`Wrote ${out}`);
