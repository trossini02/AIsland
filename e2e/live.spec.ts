import { test, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { launchApp } from './helpers';

test('Live screen: world, agent card, clock, feed, pause and resume, stop to the report', async () => {
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /Classic/ }).check();
    await page.getByLabel('Provider').selectOption({ label: 'Demo' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: /Fake explorer/ }).click();
    await page.getByRole('button', { name: 'Start' }).click();

    const bar = page.getByTestId('live-topbar');
    await expect(bar).toBeVisible();
    await expect(page.locator('canvas')).toBeVisible();
    await expect(page.getByTestId('agent-card-agent-1')).toContainText('Red');

    const clock = page.getByTestId('clock-label');
    await expect(clock).toHaveText(/Day \d+, \d\d:\d\d/);
    const first = await clock.textContent();
    await expect(clock).not.toHaveText(first ?? '', { timeout: 5000 });

    await expect(page.getByTestId('feed').getByRole('listitem').first()).toBeVisible({ timeout: 10_000 });

    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/live-screen.png', await page.screenshot());

    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect(bar.getByTestId('run-status')).toHaveText('Paused');
    await bar.getByRole('button', { name: 'Resume' }).click();
    await expect(bar.getByTestId('run-status')).toHaveText('Running');

    await bar.getByRole('button', { name: 'Stop' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Keep running' }).click();
    await expect(dialog).toBeHidden();
    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    await expect(page.getByTestId('report')).toBeVisible({ timeout: 15_000 });
  } finally {
    await app.close();
  }
});

test('Live screen: with reduced motion on, nothing slides or scales', async () => {
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /Classic/ }).check();
    await page.getByLabel('Provider').selectOption({ label: 'Demo' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: /Fake explorer/ }).click();
    await page.getByRole('button', { name: 'Start' }).click();
    const item = page.getByTestId('feed').getByRole('listitem').first();
    await expect(item).toBeVisible({ timeout: 10_000 });
    expect(await item.evaluate((el) => (globalThis as unknown as { getComputedStyle(e: unknown): { animationName: string } }).getComputedStyle(el).animationName)).toBe('fade-in');
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Stop' }).click();
    expect(await page.getByRole('dialog').evaluate((el) => (globalThis as unknown as { getComputedStyle(e: unknown): { animationName: string } }).getComputedStyle(el).animationName)).toBe('fade-in');
  } finally {
    await app.close();
  }
});

test('Live screen: an agent card clicked while the island is still loading is followed once it has loaded', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await page.getByLabel('Provider').selectOption({ label: 'Demo' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: /Fake explorer/ }).click();
    await page.getByRole('button', { name: 'Start' }).click();
    const card = page.getByTestId('agent-card-agent-1');
    await card.click();                            // the Full island takes about a second to build
    await expect(card).toContainText('Following');
    // Following keeps the camera within about 16 m of the agent (Task 2.11: it stayed on the whole island).
    await page.waitForFunction(() => {
      const d = (globalThis as unknown as { __aislandLiveView?: { followDistance: number | null } }).__aislandLiveView?.followDistance;
      return typeof d === 'number' && d < 20;
    }, null, { timeout: 15_000 });
  } finally {
    await app.close();
  }
});

// Task 8.1: the island's camera. Under reduced motion every move is at once, so each step can be checked as it lands.
type V3 = { x: number; y: number; z: number; set(x: number, y: number, z: number): void };
type CameraGlobals = {
  __aislandWorldReady?: boolean;
  __aislandLiveView?: { camera: { position: V3 }; controls: { target: V3; update(): void }; cameraClamps: number };
};
const pose = (page: import('@playwright/test').Page) => page.evaluate(() => {
  const v = (globalThis as unknown as CameraGlobals).__aislandLiveView!;
  const { x, y, z } = v.camera.position, t = v.controls.target;
  return { camera: { x, y, z }, target: { x: t.x, y: t.y, z: t.z } };
});
const apart = (p: Awaited<ReturnType<typeof pose>>): number =>
  Math.hypot(p.camera.x - p.target.x, p.camera.y - p.target.y, p.camera.z - p.target.z);

test('Live screen: a follow glides to the agent but keeps the owner\'s zoom, and the wheel ends the glide at once (Ruling KH)', async () => {
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).first().check();
    await page.getByLabel('Provider').selectOption({ label: 'Demo' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: /Fake explorer/ }).click();
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.waitForFunction(() => (globalThis as unknown as CameraGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
    type Follow = { __aislandLiveView?: { followDistance: number | null } };
    const distance = (): Promise<number | null> => page.evaluate(() => (globalThis as unknown as Follow).__aislandLiveView?.followDistance ?? null);
    const card = page.getByTestId('agent-card-agent-1');
    await card.click();
    await expect(card).toContainText('Following');
    // At once, while the camera still glides over to the agent, the owner turns the wheel out (20 notches, about 2.8 times
    // as far): the glide ends, and the follow keeps that distance from then on.
    const box = (await page.locator('canvas').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    for (let i = 0; i < 20; i++) await page.mouse.wheel(0, 100);
    await page.waitForTimeout(1000);
    expect(await distance()).toBeGreaterThan(30);
    await page.waitForTimeout(1000);
    expect(await distance()).toBeGreaterThan(30);                                // still: nothing pulls it back
    await expect(card).toContainText('Following');
  } finally {
    await app.close();
  }
});

test('Live screen: the camera stays above the island, moves by keyboard, and Reset view brings it back (Task 8.1)', async () => {
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).first().check();
    await page.getByLabel('Provider').selectOption({ label: 'Demo' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: /Fake explorer/ }).click();
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.waitForFunction(() => (globalThis as unknown as CameraGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
    const home = await pose(page);

    // Sent under the island, the camera comes back above the ground at once; sent far out to sea, it is pulled back.
    await page.evaluate(() => {
      const v = (globalThis as unknown as CameraGlobals).__aislandLiveView!;
      v.controls.target.set(0, 0, 0);
      v.camera.position.set(4, -12, 6);
      v.controls.update();
    });
    await expect.poll(async () => (await pose(page)).camera.y).toBeGreaterThan(0);
    await page.evaluate(() => {
      const v = (globalThis as unknown as CameraGlobals).__aislandLiveView!;
      v.controls.target.set(500, 0, 0);
      v.camera.position.set(520, 30, 20);
      v.controls.update();
    });
    await expect.poll(async () => (await pose(page)).target.x).toBeLessThanOrEqual(64);

    // The island is a keyboard stop: the arrow keys pan the view, + and - zoom, and the hint says so while it has focus.
    const canvas = page.locator('canvas');
    await page.getByRole('button', { name: 'Reset view' }).click();
    await expect.poll(async () => (await pose(page)).camera).toEqual(home.camera);
    await canvas.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');                                     // focus by the keyboard: the hint shows
    await expect(page.getByText('Arrow keys move the view, + and − zoom, Esc stops following')).toBeVisible();
    await page.keyboard.press('ArrowUp');
    const panned = await pose(page);
    expect(Math.hypot(panned.target.x - home.target.x, panned.target.z - home.target.z)).toBeGreaterThan(1);
    expect(apart(panned)).toBeCloseTo(apart(home), 3);
    await page.keyboard.press('+');
    expect(apart(await pose(page))).toBeLessThan(apart(panned));
    await page.keyboard.press('-');
    await page.keyboard.press('-');
    expect(apart(await pose(page))).toBeGreaterThan(apart(panned));

    // Following an agent, then Reset view: the view goes home and the card no longer follows.
    const card = page.getByTestId('agent-card-agent-1');
    await card.click();
    await expect(card).toContainText('Following');
    await page.getByRole('button', { name: 'Reset view' }).click();
    await expect(card).not.toContainText('Following');
    await expect.poll(async () => (await pose(page)).camera).toEqual(home.camera);
    await expect.poll(async () => (await pose(page)).target).toEqual(home.target);
  } finally {
    await app.close();
  }
});
