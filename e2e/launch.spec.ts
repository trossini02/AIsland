import { test, expect } from '@playwright/test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { classicWorld, defaultAgent, defaultRunConfig } from '../src/shared/config';
import { launchApp } from './helpers';

test('app opens a window titled AIsland', async () => {
  const { app, page } = await launchApp();
  expect(await page.title()).toBe('AIsland');
  // Exactly the wordmark: the first-run welcome's title is a heading too (Task 8.1).
  await expect(page.getByRole('heading', { name: 'AIsland', exact: true })).toBeVisible();
  await app.close();
});

test('the window stays on the app: a file address, a new window or a dropped file never replaces it (final review I1)', async () => {
  const { app, page } = await launchApp();
  const runs = page.getByRole('heading', { name: 'Runs', exact: true });
  await expect(runs).toBeVisible();
  const home = page.url();
  const file = pathToFileURL(resolve('README.md')).href;          // a real file on this computer
  await page.evaluate((u) => { (globalThis as unknown as { location: { href: string } }).location.href = u; }, file);
  await page.waitForTimeout(1500);
  // Read by the main process: Playwright's own page keeps waiting for the navigation the app refused.
  const shown = await app.evaluate(async ({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents;
    return { url: wc.getURL(), title: await wc.executeJavaScript('document.querySelector("h2.page-title")?.textContent ?? ""') as string };
  });
  expect(shown).toEqual({ url: home, title: 'Runs' });
  const opened = await page.evaluate((u) => (globalThis as unknown as { open(u: string): unknown }).open(u) === null, file);
  expect(opened).toBe(true);
  expect(app.windows()).toHaveLength(1);
  // A file dropped on the window: the page refuses the drop before the browser could open it.
  const refused = await page.evaluate(() => {
    const g = globalThis as unknown as { document: { body: EventTarget } };
    const over = new Event('dragover', { cancelable: true, bubbles: true });
    const drop = new Event('drop', { cancelable: true, bubbles: true });
    g.document.body.dispatchEvent(over);
    g.document.body.dispatchEvent(drop);
    return over.defaultPrevented && drop.defaultPrevented;
  });
  expect(refused).toBe(true);
  expect(await page.evaluate(() => (globalThis as unknown as { aisland: { runs: { list(): Promise<unknown[]> } } }).aisland.runs.list())).toEqual([]);
  await app.close();
});

test('app stores its data in AISLAND_USER_DATA', async () => {
  const { app, userData } = await launchApp();
  const path = await app.evaluate(({ app }) => app.getPath('userData'));
  expect(path).toBe(userData);
  await app.close();
});

test('window.aisland answers, offers Demo in e2e mode and never returns keys', async () => {
  const { app, page } = await launchApp();
  const result = await page.evaluate(async () => {
    const api = (globalThis as unknown as { aisland: Record<string, any> }).aisland;
    return { status: await api.keys.status(), dev: await api.devProviders(), active: await api.runs.active(), list: await api.runs.list() };
  });
  expect(result.dev).toEqual(['fake']);
  expect(result.active).toBeNull();
  expect(result.list).toEqual([]);
  expect(Object.values(result.status).every((v) => typeof v === 'boolean')).toBe(true);
  await app.close();
});

test('a Demo run starts, pushes live updates, pauses and stops through window.aisland', async () => {
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  const cfg = { ...defaultRunConfig(classicWorld(1)), agents: [defaultAgent(0, 'fake', 'fake')], spendingLimitUsd: null };
  const out = await page.evaluate(async (c) => {
    const api = (globalThis as unknown as { aisland: Record<string, any> }).aisland;
    const lives: any[] = [];
    const off = api.on('live', (s: unknown) => lives.push(s));
    const started = await api.runs.start(c);
    const second = await api.runs.start(c);
    await new Promise((r) => setTimeout(r, 1500));
    const sync = await api.runs.sync(started.runId);
    await api.runs.pause(started.runId);
    const paused = (await api.runs.list())[0].status;
    await api.runs.stop(started.runId);
    const stopped = (await api.runs.list())[0].status;
    off();
    return { started, second, simSeconds: sync.live.simSeconds, agents: sync.frame.agents.length, paused, stopped, lives: lives.length, active: await api.runs.active() };
  }, cfg);
  expect(out.started.ok).toBe(true);
  expect(out.second).toEqual({ ok: false, errors: ['Stop the current run first.'] });
  expect(out.simSeconds).toBeGreaterThan(0);
  expect(out.agents).toBe(1);
  expect([out.paused, out.stopped]).toEqual(['paused', 'stopped']);
  expect(out.lives).toBeGreaterThan(0);
  expect(out.active).toBeNull();
  await app.close();
});
