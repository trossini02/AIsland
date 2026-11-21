import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';
import { describe, expect, it } from 'vitest';

/**
 * Task 8.2 review M2: electron-builder needs an app icon of at least 512 x 512 for a Mac build, and makes the Windows
 * .ico from the same file. The icon is drawn at 1024 x 1024 by scripts/make-icon.ts.
 */
describe('the app icon', () => {
  it('is a square PNG of 1024 x 1024, big enough for every platform the builder knows', () => {
    const png = PNG.sync.read(fs.readFileSync(path.resolve('resources', 'icon.png')));
    expect([png.width, png.height]).toEqual([1024, 1024]);
  });
});
