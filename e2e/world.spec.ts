import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { launchApp } from './helpers';

type DemoGlobals = { location: { search: string }; __aislandWorldReady?: boolean; __aislandWorldLoadMs: number; __aislandFps: number };

test('the world demo shows the Full island, loads in under 5 s and keeps 30+ fps', async () => {
  const { app, page } = await launchApp();
  try {
    await page.evaluate(() => { (globalThis as unknown as DemoGlobals).location.search = '?view=world-demo'; });
    await page.waitForFunction(() => (globalThis as unknown as DemoGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
    const loadMs = await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldLoadMs);
    expect(loadMs).toBeLessThan(5000);

    await page.waitForTimeout(3000);
    const fps = await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandFps);
    expect(fps).toBeGreaterThanOrEqual(30);

    const shot = await page.locator('canvas').screenshot();
    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/world-full.png', shot);
    const png = PNG.sync.read(shot);
    const colours = new Set<string>();
    for (const [fx, fy] of [[0.5, 0.5], [0.05, 0.05], [0.5, 0.35], [0.3, 0.6], [0.7, 0.55], [0.95, 0.95]]) {
      const i = (Math.floor(fy * png.height) * png.width + Math.floor(fx * png.width)) * 4;
      colours.add(`${png.data[i]},${png.data[i + 1]},${png.data[i + 2]}`);
    }
    expect(colours.size).toBeGreaterThanOrEqual(3);
    console.log(`world demo: loaded in ${Math.round(loadMs)} ms, ${fps} fps`);
  } finally {
    await app.close();
  }
});

test('the world demo is the normal app without the view parameter', async () => {
  const { app, page } = await launchApp();
  try {
    await expect(page.getByRole('heading', { name: 'AIsland', exact: true })).toBeVisible();   // the wordmark, not the welcome's title (Task 8.1)
    expect(await page.locator('canvas').count()).toBe(0);
  } finally {
    await app.close();
  }
});

type ViewGlobals = DemoGlobals & {
  __aislandWorldView?: { zombieCount: number; setClock(h: number, p: string): void; camera: { position: { set(x: number, y: number, z: number): void } }; controls: { target: { set(x: number, y: number, z: number): void }; update(): void } };
};

for (const reduced of [false, true]) {
  test(`the world demo draws the night's zombies${reduced ? ' (reduced motion)' : ''}`, async () => {
    const { app, page } = await launchApp();
    try {
      await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
      await page.evaluate(() => { (globalThis as unknown as DemoGlobals).location.search = '?view=world-demo'; });
      await page.waitForFunction(() => (globalThis as unknown as DemoGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
      await page.evaluate(() => {
        const view = (globalThis as unknown as ViewGlobals).__aislandWorldView!;
        view.setClock(23, 'night');
        view.camera.position.set(-3, 5, 57);
        view.controls.target.set(-5, 1.2, 47);
        view.controls.update();
      });
      await page.waitForFunction(() => (globalThis as unknown as ViewGlobals).__aislandWorldView!.zombieCount === 3, null, { timeout: 10_000 });
      await page.waitForTimeout(1500);
      mkdirSync('test-results', { recursive: true });
      writeFileSync(`test-results/zombies-night${reduced ? '-reduced' : ''}.png`, await page.locator('canvas').screenshot());
    } finally {
      await app.close();
    }
  });
}
