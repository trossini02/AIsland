import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PNG } from 'pngjs';

// Task 5.12: each Stage 5 picture before and after, side by side, for the owner.
//   node --import tsx scripts/pairShots.ts <beforeDir> <afterDir> <outDir>
// writes pair-<name>.png for every picture name found in both folders.

/** The page colour (DESIGN.md's Sea White, #f2f6f6): the gap between the two, and the space under the shorter one. */
export const PAGE: readonly [number, number, number] = [0xf2, 0xf6, 0xf6];

/** `before` on the left and `after` on the right, `gap` pixels apart, both at the top, on the page colour. */
export function pairPng(before: PNG, after: PNG, gap = 16): PNG {
  const out = new PNG({ width: before.width + gap + after.width, height: Math.max(before.height, after.height) });
  for (let i = 0; i < out.width * out.height; i++) out.data.set([...PAGE, 255], i * 4);
  PNG.bitblt(before, out, 0, 0, before.width, before.height, 0, 0);
  PNG.bitblt(after, out, 0, 0, after.width, after.height, before.width + gap, 0);
  return out;
}

/** Writes pair-<name>.png into `outDir` for every .png name in both `beforeDir` and `afterDir`; the names written, in order. */
export function pairShots(beforeDir: string, afterDir: string, outDir: string): string[] {
  const pictures = (dir: string): Set<string> => new Set(fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.png')));
  const after = pictures(afterDir);
  const names = [...pictures(beforeDir)].filter((f) => after.has(f)).sort();
  fs.mkdirSync(outDir, { recursive: true });
  const read = (dir: string, f: string): PNG => PNG.sync.read(fs.readFileSync(path.join(dir, f)));
  return names.map((f) => {
    const name = `pair-${f}`;
    fs.writeFileSync(path.join(outDir, name), PNG.sync.write(pairPng(read(beforeDir, f), read(afterDir, f))));
    return name;
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [beforeDir, afterDir, outDir] = process.argv.slice(2);
  if (!beforeDir || !afterDir || !outDir) {
    console.error('usage: node --import tsx scripts/pairShots.ts <beforeDir> <afterDir> <outDir>');
    process.exit(2);
  }
  for (const name of pairShots(beforeDir, afterDir, outDir)) console.log(path.join(outDir, name));
}
