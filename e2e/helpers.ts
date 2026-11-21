import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export async function launchApp(
  env: Record<string, string> = {},
): Promise<{ app: ElectronApplication; page: Page; userData: string }> {
  const userData = mkdtempSync(join(tmpdir(), 'aisland-e2e-'));
  const app = await electron.launch({
    args: [resolve('out/main/index.js')],
    env: { ...process.env, AISLAND_USER_DATA: userData, AISLAND_E2E: '1', ...env } as Record<string, string>,
  });
  const page = await app.firstWindow();
  return { app, page, userData };
}

/**
 * How long a Big-island start may take before the live screen shows. A Full island starts in about 0.9 s (max 1.25 s in
 * 100 e2e starts, Task 4.8), but a Big one builds its island in the main process first (budget 6 s, Task 4.1) and took
 * 3.1 to 4.2 s in 40 e2e starts: too close to the 5 s default. A refused start still fails at once.
 */
export const BIG_START_MS = 15_000;

/** Island minutes since the run's first midnight, from a clock label ("Day 1, 08:10" is 490), or -1 for anything else. */
export function islandMinutes(label: string | null): number {
  const m = /^Day (\d+), (\d\d):(\d\d)$/.exec(label ?? '');
  return m ? (Number(m[1]) - 1) * 1440 + Number(m[2]) * 60 + Number(m[3]) : -1;
}

/**
 * Starts recording every island clock the app pushes to the live screen, from now on (Task 8.1, in the style of Ruling KD):
 * a check about the clock right after Start then reads what the run itself pushed, not what the screen happened to show at
 * the moment the test looked, which a busy machine can make late. Returns a reader of the clocks recorded so far.
 */
export async function recordClocks(page: Page): Promise<() => Promise<string[]>> {
  type G = { aisland: { on(ch: 'live', cb: (s: { clockLabel: string }) => void): () => void }; __aislandClocks?: string[] };
  await page.evaluate(() => {
    const g = globalThis as unknown as G;
    g.__aislandClocks = [];
    g.aisland.on('live', (s) => { g.__aislandClocks!.push(s.clockLabel); });
  });
  return () => page.evaluate(() => (globalThis as unknown as G).__aislandClocks ?? []);
}

/**
 * Watches for `target` to show from now on, and gives its text once it has (Ruling KD; moved here from stage4 in Task 8.1, for stage5 too). The feed keeps only its newest 200
 * lines (FEED_CAP) and a card's jail line lasts a few seconds at speed 50, so a slow start followed by the island's load
 * and the 3 s fps sample could let them pass unseen if they were only looked for afterwards. Awaiting the result fails
 * the test if it never showed.
 */
export function watch(target: Locator, timeout = 60_000): () => Promise<string> {
  const seen = target.first().waitFor({ state: 'visible', timeout })
    .then(() => target.first().innerText())
    .then((text) => ({ text }), (error: unknown) => ({ error }));
  return async () => {
    const r = await seen;
    if ('error' in r) throw r.error;
    return r.text;
  };
}

/** Saves a screenshot under test-results/: of the window (the whole page with `fullPage`), or of one element (a canvas, say). */
export async function shot(target: Page | Locator, name: string, fullPage = false): Promise<void> {
  mkdirSync('test-results', { recursive: true });
  writeFileSync(`test-results/${name}.png`, 'goto' in target ? await target.screenshot({ fullPage }) : await target.screenshot());
}

/** Picks the Demo provider and one of its models for the first agent ("Fake explorer", "Fake society", "Fake market", "Fake builder"). */
export async function chooseDemo(page: Page, model: RegExp): Promise<void> {
  await page.getByLabel('Provider').selectOption({ label: 'Demo' });
  await page.getByLabel('Model').click();
  await page.getByRole('option', { name: model }).click();
}

/**
 * Presses Start and waits for the live screen's Stop button. If the run could not start, the New run screen shows why
 * in an alert: fail at once with those words, so a failed start never reads as a slow one. With AISLAND_E2E_TIMING set,
 * it logs how long the start took. `timeout` is the expect default (5 s) unless a spec passes its own (see BIG_START_MS).
 */
export async function pressStart(page: Page, timeout?: number): Promise<void> {
  const at = Date.now();
  await page.getByRole('button', { name: 'Start', exact: true }).click();      // not "Start over" (a restored or prefilled setup)
  const stop = page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' });
  const refused = page.locator('.new-run [role="alert"]');
  await expect(stop.or(refused)).toBeVisible({ timeout });
  if (await refused.isVisible()) throw new Error(`The run did not start: ${await refused.innerText()}`);
  if (process.env.AISLAND_E2E_TIMING) console.log(`start took ${Date.now() - at} ms`);
}

/**
 * Opens New run's "Rules and extras" fold (launch UI pass, audit P1-1a): the law, the switches, Smarter agents, the Tools step
 * and Custom's groups sit in it, folded under the agents. Nothing happens when it is open already (Custom opens it).
 */
export async function openExtras(page: Page): Promise<void> {
  const fold = page.getByTestId('extras').locator('details');
  if (!(await fold.evaluate((d) => (d as unknown as { open: boolean }).open))) await fold.locator('summary').click();
}

/**
 * Sizes the window's page area. A 1920 x 1080 page may not fit a smaller screen's work area (Windows keeps a window on its
 * screen), so whatever the window can't reach the page gets by emulation, which lays it out exactly as at that size.
 */
export async function setSize(app: ElectronApplication, page: Page, w: number, h: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [cw, ch]) => BrowserWindow.getAllWindows()[0].setContentSize(cw, ch), [w, h]);
  await page.setViewportSize({ width: w, height: h });
  await page.waitForFunction(([cw, ch]) => {
    const g = globalThis as unknown as { innerWidth: number; innerHeight: number };
    return g.innerWidth === cw && g.innerHeight === ch;
  }, [w, h], { timeout: 5_000 });
}

type Measured = { scrollWidth: number; clientWidth: number; className: string; textContent: string | null; querySelectorAll(s: string): ArrayLike<Measured> };

/** How far the page reaches past its right edge (0 when nothing scrolls sideways). */
export const sideways = (page: Page): Promise<number> => page.evaluate(() => {
  const d = (globalThis as unknown as { document: { documentElement: Measured; querySelector(s: string): Measured | null } }).document;
  const s = d.querySelector('.app__scroll');
  return Math.max(d.documentElement.scrollWidth - d.documentElement.clientWidth, s ? s.scrollWidth - s.clientWidth : 0);
});

/** Every element inside `root` (itself too) whose text is cut off sideways: wider inside than the box that shows it (a box of 1px is hidden from sight on purpose). */
export const clipped = (root: Locator): Promise<string[]> => root.evaluate((el) => {
  const all = [el as unknown as Measured, ...((el as unknown as Measured).querySelectorAll('*') as unknown as Measured[])];
  return all.filter((n) => n.scrollWidth > n.clientWidth + 0.5 && n.clientWidth > 1)
    .map((n) => `${n.className || 'element'} "${(n.textContent ?? '').trim().slice(0, 40)}" (${n.scrollWidth} > ${n.clientWidth})`);
});

/**
 * Shows every highlight of a report (launch UX pass, U-I2): the list opens on the eight that matter most, with "Show all"
 * for the rest, and each agent's first times folded apart. A test that reads them all opens both first.
 */
export async function showAllHighlights(scope: Locator): Promise<void> {
  const more = scope.getByRole('button', { name: /^Show all \d+ highlights/ });
  if (await more.count()) await more.click();
  // One at a time: each opened fold leaves the closed ones, so the first closed one is always the next.
  const closed = scope.locator('details.highlights__fold:not([open]) > summary');
  while (await closed.count()) await closed.first().click();
}
