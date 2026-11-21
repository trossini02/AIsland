import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PAGE, pairPng, pairShots } from './pairShots';

// Task 5.12: each Stage 5 picture before and after, side by side, for the owner.

/** A picture `w` x `h` all in one colour. */
function png(w: number, h: number, rgb: [number, number, number] = [200, 10, 10]): PNG {
  const p = new PNG({ width: w, height: h });
  for (let i = 0; i < w * h; i++) p.data.set([...rgb, 255], i * 4);
  return p;
}
const at = (p: PNG, x: number, y: number): number[] => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)];

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-pairs-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('pairPng', () => {
  it('lays the before and the after side by side', () => {
    const p = pairPng(png(10, 8), png(12, 6));
    expect([p.width, p.height]).toEqual([38, 8]);
  });

  it('puts the before on the left and the after on the right, both at the top, on the page colour', () => {
    const p = pairPng(png(10, 8, [1, 2, 3]), png(12, 6, [4, 5, 6]), 4);
    expect([p.width, p.height]).toEqual([26, 8]);
    expect(at(p, 0, 0)).toEqual([1, 2, 3, 255]);
    expect(at(p, 9, 7)).toEqual([1, 2, 3, 255]);
    expect(at(p, 12, 3)).toEqual([...PAGE, 255]);                // the gap
    expect(at(p, 14, 0)).toEqual([4, 5, 6, 255]);
    expect(at(p, 25, 5)).toEqual([4, 5, 6, 255]);
    expect(at(p, 20, 7)).toEqual([...PAGE, 255]);                // under the shorter after
  });
});

describe('pairShots', () => {
  it('writes pair-<name>.png for every name in both folders, and only those', () => {
    const [before, after, out] = ['before', 'after', 'pairs'].map((d) => path.join(dir, d));
    for (const d of [before, after]) fs.mkdirSync(d);
    fs.writeFileSync(path.join(before, 'stage5-door.png'), PNG.sync.write(png(4, 3)));
    fs.writeFileSync(path.join(after, 'stage5-door.png'), PNG.sync.write(png(5, 2)));
    fs.writeFileSync(path.join(before, 'stage5-bed.png'), PNG.sync.write(png(4, 3)));    // no after: no pair
    fs.writeFileSync(path.join(after, 'stage5-perf.json'), '{}');                       // not a picture
    expect(pairShots(before, after, out)).toEqual(['pair-stage5-door.png']);
    const pair = PNG.sync.read(fs.readFileSync(path.join(out, 'pair-stage5-door.png')));
    expect([pair.width, pair.height]).toEqual([4 + 16 + 5, 3]);
  });
});
