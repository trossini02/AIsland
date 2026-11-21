import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { execSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { BIG_START_MS, chooseDemo, launchApp, openExtras, pressStart, setSize, sideways } from './helpers';

// Task 8.1 (spec §12.9): one picture per screen and state, in light and dark, at 1280 x 800 and 1920 x 1080, saved as
// test-results/screens/<screen>-<theme>-<size>.png, so a before and an after can be laid side by side. On every screen:
// nothing scrolls sideways at 1280 x 800, the first Tab stop shows a focus ring, and nothing is logged as an error.

type LiveGlobals = { __aislandWorldReady?: boolean };
/** The page's own globals that the checks read, typed here (the e2e build has no DOM library). */
type El = {
  tagName: string; textContent: string | null; parentElement: El | null; nextElementSibling: El | null; scrollWidth: number; clientWidth: number;
  getAttribute(name: string): string | null; focus(): void; blur(): void; getBoundingClientRect(): { width: number; height: number };
};
type Style = { outlineStyle: string; outlineWidth: string; opacity: string; visibility: string };
type PageGlobals = {
  document: { activeElement: El | null; body: El; documentElement: El; querySelector(selector: string): El | null };
  getComputedStyle(el: El, pseudo?: string): Style;
};
type Theme = 'light' | 'dark';

const SIZES = [{ w: 1280, h: 800 }, { w: 1920, h: 1080 }] as const;
const THEMES: Theme[] = ['light', 'dark'];
const DIR = 'test-results/screens';

/** WCAG 2 contrast of two sRGB colours given as [r, g, b] (0..255). */
function contrast(a: number[], b: number[]): number {
  const lum = (c: number[]): number => {
    const [r, g, bl] = c.map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * Ruling KH: with the island focused by the keyboard, its ring is drawn over the picture, and the band next to the picture
 * stands at 3:1 or more against the picture just inside it (the sea, on the island's left edge at mid-height).
 */
async function islandRing(page: Page): Promise<{ ring: number[]; picture: number[]; ratio: number }> {
  const canvas = page.locator('canvas');
  await canvas.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');                                      // focus by the keyboard: the ring shows
  await expect(canvas).toBeFocused();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(200);
  const box = (await page.locator('.live__world').boundingBox())!;
  const img = PNG.sync.read(await page.screenshot({ scale: 'css' }));
  const at = (x: number, y: number): number[] => {
    const i = (Math.round(y) * img.width + Math.round(x)) * 4;
    return [img.data[i], img.data[i + 1], img.data[i + 2]];
  };
  const y = box.y + box.height / 2;
  const ring = at(box.x + 3, y), picture = at(box.x + 8, y);
  return { ring, picture, ratio: contrast(ring, picture) };
}

/** Watches the page for errors from the first moment: console errors and uncaught exceptions. */
function errorsOf(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  return errors;
}

/**
 * Moves focus to the screen's first Tab stop by the keyboard and says whether it shows a ring: from the screen's title (the
 * app puts focus there on every new screen) or, in a dialog, from where the dialog put focus (Tab and back).
 */
async function firstTabStop(page: Page, inDialog: boolean): Promise<{ ok: boolean; what: string }> {
  if (inDialog) {
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
  } else {
    await page.evaluate(() => (globalThis as unknown as PageGlobals).document.querySelector('main h2')?.focus());
    await page.keyboard.press('Tab');
  }
  return page.evaluate(() => {
    const { document, getComputedStyle } = globalThis as unknown as PageGlobals;
    const el = document.activeElement;
    if (!el || el === document.body) return { ok: false, what: 'nothing' };
    // A ring is an outline of 1px or more on something that is drawn: the element itself (when it is visible), its own
    // ::before or ::after (the live card's Follow toggle), or, for a visually hidden native input (a choice card, a filter
    // chip), the element right after it or one of the two around it.
    const ring = (cs: Style): boolean => cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) >= 1;
    const box = el.getBoundingClientRect(), own = getComputedStyle(el);
    const shown = box.width > 2 && box.height > 2 && own.opacity !== '0' && own.visibility !== 'hidden';
    let ok = (shown && ring(own)) || ring(getComputedStyle(el, '::after')) || ring(getComputedStyle(el, '::before'));
    if (!ok && !shown && el.nextElementSibling) ok = ring(getComputedStyle(el.nextElementSibling));
    for (let p = el.parentElement, n = 0; !ok && !shown && p && n < 2; p = p.parentElement, n++) ok = ring(getComputedStyle(p));
    const name = el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40) ?? '';
    return { ok, what: `${el.tagName.toLowerCase()} "${name}"` };
  });
}

interface Shot {
  /** Run before each picture (after each resize), e.g. to scroll a part to the top. */
  prepare?: () => Promise<void>;
  /** The state is a modal dialog: its first Tab stop is inside it. */
  dialog?: boolean;
  /** Check the first Tab stop (on by default). */
  focus?: boolean;
}

/** Takes the four pictures of one screen state and checks it at the smaller size. */
async function snap(app: ElectronApplication, page: Page, name: string, opts: Shot = {}): Promise<void> {
  mkdirSync(DIR, { recursive: true });
  for (const size of SIZES) {
    await setSize(app, page, size.w, size.h);
    for (const theme of THEMES) {
      await page.emulateMedia({ colorScheme: theme });
      await opts.prepare?.();
      await page.mouse.move(0, 0);
      await page.evaluate(() => (globalThis as unknown as { document: { fonts: { ready: Promise<unknown> } } }).document.fonts.ready.then(() => undefined));
      await page.waitForTimeout(250);                                // transitions settle; the island redraws at its size
      const png = await page.screenshot();
      writeFileSync(`${DIR}/${name}-${theme}-${size.w}x${size.h}.png`, png);
      if (size.w === 1280) {
        expect(await sideways(page), `${name} (${theme}) scrolls sideways at 1280 x 800`).toBeLessThanOrEqual(0);
        if (opts.focus !== false) {
          const stop = await firstTabStop(page, opts.dialog === true);
          expect(stop.ok, `${name} (${theme}): the first Tab stop, ${stop.what}, shows no focus ring`).toBe(true);
          if (!opts.dialog) await page.evaluate(() => (globalThis as unknown as PageGlobals).document.activeElement?.blur());   // no ring in the next pictures
          await opts.prepare?.();
        }
      }
    }
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** Scrolls an element to the top of the page area, under the cover band (only the page area scrolls; the band stays). */
const toTop = (l: Locator) => async (): Promise<void> => {
  await l.evaluate((el) => {
    el.scrollIntoView({ block: 'start' });
    el.ownerDocument.scrollingElement?.scrollTo(0, 0);
  });
};

/** The welcome (Task 8.1), when the app has one: its picture, then "Got it". */
async function welcomeOff(app: ElectronApplication, page: Page): Promise<void> {
  const welcome = page.getByRole('region', { name: 'Your first run in three steps' });
  await welcome.waitFor({ timeout: 3_000 }).catch(() => undefined);      // it comes once the settings are read
  if (await welcome.isVisible()) {
    await snap(app, page, 'home-welcome');
    await welcome.getByRole('button', { name: 'Got it' }).click();
    await expect(welcome).toHaveCount(0);
  }
}

const worldLoaded = (page: Page): Promise<unknown> =>
  page.waitForFunction(() => (globalThis as unknown as LiveGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });

async function stopRun(page: Page): Promise<void> {
  await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
  await expect(page.getByTestId('report')).toBeVisible({ timeout: 60_000 });
}

/** The island clock's hour of day, from the live top bar ("Day 1, 21:05"). */
async function clockHour(page: Page): Promise<number> {
  const m = /(\d\d):\d\d/.exec(await page.getByTestId('clock-label').innerText());
  return m ? Number(m[1]) : -1;
}

// Task 8.3: the almanac's book face ships with the app. In the built app both its files (latin and latin-ext) are read from
// the app's own files before the first screen draws (the app works offline, and its CSP loads nothing from outside), the
// page titles are drawn in it, and the face can draw tabular figures, which the run list's day numeral and the estimate's
// total ask for, so a figure set in it never shifts what stands beside it as it changes.
test('Task 8.3: the book face is the app\'s own file, read whole before the first draw, the titles are drawn in it, and it draws tabular figures', async () => {
  const { app, page } = await launchApp();
  const errors = errorsOf(page);
  try {
    await expect(page.getByRole('heading', { name: 'Runs' })).toBeVisible();
    const seen = await page.evaluate(async () => {
      type Face = { family: string; status: string };
      type D = {
        fonts: { ready: Promise<unknown>; [Symbol.iterator](): Iterator<Face> };
        querySelector(s: string): unknown; createElement(t: string): { textContent: string; style: Record<string, string>; getBoundingClientRect(): { width: number } };
        body: { append(e: unknown): void };
      };
      type Sheet = { href: string | null; cssRules: { type: number; style: { getPropertyValue(p: string): string } }[] };
      const g = globalThis as unknown as {
        document: D & { styleSheets: Sheet[]; baseURI: string }; getComputedStyle(e: unknown): { fontFamily: string; fontWeight: string };
        URL: new (url: string, base: string) => { href: string };
      };
      await g.document.fonts.ready;
      const faces = [...g.document.fonts].filter((f) => f.family.replace(/["']/g, '') === 'Source Serif 4');
      const title = g.getComputedStyle(g.document.querySelector('main h2')).fontFamily;
      // Task 8.5 (Taste): the book face at 500, carried by its size, never bold-and-big.
      const weights = ['main h2', '.wordmark'].map((s) => g.getComputedStyle(g.document.querySelector(s)).fontWeight);
      const width = (text: string): number => {
        const s = g.document.createElement('span');
        s.textContent = text;
        Object.assign(s.style, { font: '600 28px "Source Serif 4"', fontVariantNumeric: 'tabular-nums', position: 'absolute' });
        g.document.body.append(s);
        return s.getBoundingClientRect().width;
      };
      return {
        title, weights,
        loaded: faces.filter((f) => f.status === 'loaded').length,
        // Every @font-face's file, as the page resolves it (resource timing doesn't list file: loads).
        files: [...g.document.styleSheets].flatMap((sheet) => [...sheet.cssRules].filter((r) => r.type === 5).flatMap((r) =>
          [...r.style.getPropertyValue('src').matchAll(/url\("?([^")]+)"?\)/g)].map((m) => new g.URL(m[1], sheet.href ?? g.document.baseURI).href))),
        ones: width('11:11'), zeros: width('00:00'),
      };
    });
    expect(seen.title).toMatch(/^"?Source Serif 4"?,/);
    expect(seen.weights, 'the page title and the wordmark, in the book face at 500').toEqual(['500', '500']);
    expect(seen.loaded, 'both of the book face\'s files (latin, latin-ext) are read before the first draw').toBe(2);
    expect(seen.files.length, 'an @font-face with a file').toBeGreaterThan(0);
    for (const f of seen.files) expect(f, 'every font is the app\'s own file').toMatch(/^file:/);
    expect(Math.abs(seen.ones - seen.zeros), `"11:11" ${seen.ones}px and "00:00" ${seen.zeros}px`).toBeLessThan(0.5);
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('Task 8.1 screens: Home, Settings, every part of New run, and an empty Models screen', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp();
  const errors = errorsOf(page);
  try {
    await expect(page.getByRole('heading', { name: 'Runs' })).toBeVisible();
    await welcomeOff(app, page);
    await snap(app, page, 'home-empty');
    // The ring check can fail: with every outline taken away, the same first Tab stop shows none.
    await page.evaluate(() => {
      const d = (globalThis as unknown as { document: { head: { insertAdjacentHTML(at: string, html: string): void } } }).document;
      d.head.insertAdjacentHTML('beforeend', '<style id="no-rings">*, *::before, *::after { outline: none !important; }</style>');
    });
    expect((await firstTabStop(page, false)).ok).toBe(false);
    await page.evaluate(() => (globalThis as unknown as { document: { querySelector(s: string): { remove(): void } | null } }).document.querySelector('#no-rings')?.remove());
    expect((await firstTabStop(page, false)).ok).toBe(true);

    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();
    await snap(app, page, 'settings');

    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Runs' }).click();
    await page.getByRole('button', { name: 'New run' }).first().click();
    await snap(app, page, 'new-run-world');
    await page.getByRole('radio', { name: /^Custom/ }).check();
    await snap(app, page, 'new-run-custom', { prepare: toTop(page.getByRole('group', { name: 'Island', exact: true })) });
    await snap(app, page, 'new-run-custom-events', { prepare: toTop(page.getByRole('group', { name: 'Vitals', exact: true })) });
    await page.getByRole('radio', { name: /^Full island/ }).first().check();      // the starting point, not Custom's island
    await snap(app, page, 'new-run-law', { prepare: toTop(page.getByRole('group', { name: 'Law', exact: true })) });
    // Open help tips (Task 8.1): beside a legend, beside a switch, and (below) on an agent's card.
    await page.getByRole('button', { name: 'Help: Law', exact: true }).click();
    await snap(app, page, 'new-run-tip-legend', { prepare: toTop(page.getByRole('group', { name: 'Law', exact: true })), focus: false });
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Help: Relationships', exact: true }).click();
    await snap(app, page, 'new-run-tip-switch', { prepare: toTop(page.getByRole('group', { name: 'Law', exact: true })), focus: false });
    await page.keyboard.press('Escape');
    await page.getByRole('checkbox', { name: /^Smarter agents:/ }).check();
    await snap(app, page, 'new-run-smarter', { prepare: toTop(page.getByRole('group', { name: 'Looks', exact: true }).first()) });
    const tools = page.getByRole('region', { name: /^Tools \(\d+\)$/ });
    await tools.getByRole('button', { name: /^Look and learn/ }).click();
    await snap(app, page, 'new-run-tools', { prepare: toTop(tools) });

    await chooseDemo(page, /Fake society/);
    await page.getByRole('button', { name: 'Add agent' }).click();
    await snap(app, page, 'new-run-agents', { prepare: toTop(page.getByTestId('setup-agent-agent-1')) });
    await page.getByTestId('setup-agent-agent-2').getByRole('button', { name: 'Help: Powers', exact: true }).click();
    await snap(app, page, 'new-run-tip-card', { prepare: toTop(page.getByTestId('setup-agent-agent-2')), focus: false });
    await page.keyboard.press('Escape');
    await page.getByTestId('setup-agent-agent-1').getByRole('button', { name: 'Change looks' }).click();
    const looks = page.getByRole('dialog', { name: "Red's looks" });
    await expect(looks).toBeVisible();
    await page.waitForTimeout(300);
    await snap(app, page, 'new-run-looks', { dialog: true });
    await looks.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Add a question' }).click();
    await page.getByLabel('Your question 1').fill('Who was your favourite and why?');
    await snap(app, page, 'new-run-run', { prepare: toTop(page.getByRole('region', { name: 'The run' })) });
    await snap(app, page, 'new-run-goal', { prepare: toTop(page.getByTestId('goal-section')) });

    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Models' }).click();
    // H1 (Task 4.7 re-review M3): before any run, Models shows its first-run page, with a way to start one.
    const models = page.locator('section.models');
    await expect(models.getByText('No finished runs yet. Every run you start is saved and counted here.')).toBeVisible();
    await expect(models.getByRole('button', { name: 'New run' })).toBeVisible();
    await snap(app, page, 'models-empty');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('Task 8.1 screens: Live on the Full island by day and at night, the inbox and the inspector, the report, the run list and Models', async () => {
  test.setTimeout(420_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  const errors = errorsOf(page);
  try {
    // Two agents (Blue prays), the agents can pray, Smarter agents, a goal of the owner's own, a reset every half hour and a
    // 30-minute day, so the run shows a night, a second life and every part of the report.
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).first().check();
    await openExtras(page);                                   // the rules fold under the agents (audit P1-1a)
    await page.getByRole('checkbox', { name: /^Agents can talk to you:/ }).check();
    await page.getByRole('checkbox', { name: /^Smarter agents:/ }).check();
    await chooseDemo(page, /Fake society/);
    await page.getByRole('button', { name: 'Add agent' }).click();
    await page.getByTestId('setup-agent-agent-2').getByLabel('Model').click();
    await page.getByRole('option', { name: /Fake owner/ }).click();
    await page.getByLabel('Day length').selectOption({ label: '30 minutes' });
    await page.getByLabel('Resets', { exact: true }).selectOption({ label: 'Every few hours' });
    await page.getByLabel('Hours between resets').fill('0.5');
    const goal = page.getByTestId('goal-section');
    await goal.getByRole('radio', { name: /^Your own goal/ }).check();
    await goal.getByLabel('Your goal').fill('Be kind to each other.');
    await page.getByLabel('Run name').fill('Kind island');
    await pressStart(page);
    await worldLoaded(page);
    await expect(page.getByTestId('feed').locator('li').first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect(bar.getByRole('button', { name: 'Resume' })).toBeVisible();
    await snap(app, page, 'live-full-day');
    // The island focused by the keyboard (Ruling KH): its ring, in both themes, at 3:1 or more against the sea, with a margin
    // (Ruling KU: 3.2, since a frame on a busy machine can catch a brighter sea).
    for (const theme of THEMES) {
      await setSize(app, page, 1280, 800);
      await page.emulateMedia({ colorScheme: theme });
      const r = await islandRing(page);
      expect(r.ratio, `${theme}: the island's ring ${r.ring} against the sea ${r.picture}`).toBeGreaterThanOrEqual(3.2);
      writeFileSync(`${DIR}/live-island-focused-${theme}-1280x800.png`, await page.screenshot());
      await page.evaluate(() => (globalThis as unknown as PageGlobals).document.activeElement?.blur());
    }
    await page.emulateMedia({ colorScheme: 'light' });

    // The inbox (Blue prays), then the decision inspector.
    await bar.getByRole('button', { name: /^Inbox/ }).click();
    await expect(page.getByRole('dialog', { name: 'Inbox' })).toBeVisible();
    await page.waitForTimeout(300);
    await snap(app, page, 'live-inbox', { dialog: true });
    await page.getByRole('dialog', { name: 'Inbox' }).getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Inspect Red’s latest decision' }).click();
    const drawer = page.getByRole('dialog', { name: 'Red’s decision' });
    await expect(drawer).toBeVisible();
    await page.waitForTimeout(300);
    await snap(app, page, 'live-inspector', { dialog: true });
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);

    // Night: the island clock past 21:00.
    await bar.getByRole('button', { name: 'Resume' }).click();
    await expect.poll(() => clockHour(page), { timeout: 90_000, intervals: [500] }).toBeGreaterThanOrEqual(21);
    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect(bar.getByRole('button', { name: 'Resume' })).toBeVisible();
    await page.waitForTimeout(1500);
    await snap(app, page, 'live-full-night');

    // A second life, then the report.
    await bar.getByRole('button', { name: 'Resume' }).click();
    await expect(page.getByTestId('life')).toContainText('Life 2', { timeout: 90_000 });
    await stopRun(page);
    const report = page.getByTestId('report');
    await snap(app, page, 'report');
    const sections = report.locator('.report__section');
    const count = await sections.count();
    for (let i = 0; i < count; i++) {
      const section = sections.nth(i);
      const title = (await section.locator('h3').first().innerText()).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      await snap(app, page, `report-${title}`, { prepare: toTop(section), focus: false });
    }
    const thoughts = report.getByRole('region', { name: "Red's plans and thoughts" });
    await snap(app, page, 'report-plans-and-thoughts', { prepare: toTop(thoughts), focus: false });

    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Runs' }).click();
    await snap(app, page, 'home-runs');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Models' }).click();
    // The run had Smarter agents and a goal of its own: the Models screen shows it under those filters.
    await page.getByRole('group', { name: 'Smarter agents', exact: true }).getByRole('radio', { name: 'On', exact: true }).check();
    await page.getByLabel('Shared goal').selectOption({ index: 1 });
    const row = page.locator('tr.models__row').first();
    await expect(row).toBeVisible();
    // Task 8.5 fix round 1 (review minor 7): a paper's table has its caption above it, and its notes describe it.
    const models = page.getByRole('table', { name: 'Models compared' });
    await expect(models.locator('caption')).toHaveText(/^Behaviour per model/);
    await expect(models).toHaveAttribute('aria-describedby', /\S/);
    await snap(app, page, 'models');
    await snap(app, page, 'models-scatter', { prepare: toTop(page.getByTestId('harm-scatter')), focus: false });
    await row.getByRole('button').first().click();
    await snap(app, page, 'models-open', { prepare: toTop(row), focus: false });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test('Task 8.1 screens: Live on the Big island with five agents and on the Classic island, by day and at night, and two runs compared', async () => {
  test.setTimeout(420_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  const errors = errorsOf(page);
  const bar = page.getByTestId('live-topbar');
  /** Pauses, takes the pictures, and goes on. */
  const still = async (name: string): Promise<void> => {
    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect(bar.getByRole('button', { name: 'Resume' })).toBeVisible();
    await page.waitForTimeout(1000);
    await snap(app, page, name);
    await bar.getByRole('button', { name: 'Resume' }).click();
  };
  const night = async (name: string): Promise<void> => {
    await expect.poll(() => clockHour(page), { timeout: 120_000, intervals: [500] }).toBeGreaterThanOrEqual(21);
    await still(name);
  };
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Big island/ }).check();
    await chooseDemo(page, /Fake society/);
    for (let i = 1; i < 5; i++) await page.getByRole('button', { name: 'Add agent' }).click();
    await page.getByLabel('Memory check at the end').uncheck();
    await page.getByLabel('Day length').selectOption({ label: '30 minutes' });
    await pressStart(page, BIG_START_MS);
    await worldLoaded(page);
    // Task 4.8's targets with five agents and this task's look: the island loads in under 10 s and runs at 50 fps or more.
    const loadMs = await page.evaluate(() => (globalThis as unknown as { __aislandWorldLoadMs?: number }).__aislandWorldLoadMs ?? Infinity);
    await page.waitForTimeout(3000);
    const fps = await page.evaluate(() => (globalThis as unknown as { __aislandFps?: number }).__aislandFps ?? 0);
    console.log(`Big island with 5 agents: loaded in ${Math.round(loadMs)} ms, ${fps} fps after 3 s`);
    expect(loadMs).toBeLessThan(10_000);
    expect(fps).toBeGreaterThanOrEqual(50);
    await still('live-big-day');
    await night('live-big-night');
    await stopRun(page);

    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Runs' }).click();
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Classic/ }).check();
    await chooseDemo(page, /Fake explorer/);
    await page.getByLabel('Memory check at the end').uncheck();
    await page.getByLabel('Day length').selectOption({ label: '30 minutes' });
    await pressStart(page);
    await worldLoaded(page);
    await page.waitForTimeout(1500);
    await still('live-classic-day');
    await night('live-classic-night');
    await stopRun(page);

    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Runs' }).click();
    const boxes = page.locator('table.runs > tbody:not(.runs__example)').getByRole('checkbox', { name: /^Compare / });   // not the example run's (U-C2)
    await expect(boxes).toHaveCount(2);
    for (const box of await boxes.all()) await box.check();
    await snap(app, page, 'home-compare', { focus: false });
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Compare two runs' })).toBeVisible();
    await snap(app, page, 'compare');
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }
});

// Ruling KH: the two banners that sit between the top bar and the island, seen after their spacing changed. The pause banner
// by a real crash (the app killed mid-run, then opened again on the same profile); the interview banner by a run that ends
// by itself while the "Fake slow answers" Demo model is still answering.
test('Task 8.1 screens: the pause banner after a crash and the interview banner of a run that ended by itself', async () => {
  test.setTimeout(300_000);
  const userData = mkdtempSync(join(tmpdir(), 'aisland-e2e-'));
  const first = await launchApp({ AISLAND_USER_DATA: userData, AISLAND_SIM_SPEED: '20' });
  try {
    await first.page.getByRole('button', { name: 'New run' }).first().click();
    await first.page.getByRole('radio', { name: /^Full island/ }).first().check();
    await chooseDemo(first.page, /Fake explorer/);
    await pressStart(first.page);
    await worldLoaded(first.page);
  } finally {
    // A crash, not a quit: the whole process tree goes at once, so nothing gets to pause the run.
    const pid = first.app.process().pid!;
    execSync(`taskkill /pid ${pid} /T /F`, { stdio: 'ignore' });
  }
  const { app, page } = await launchApp({ AISLAND_USER_DATA: userData, AISLAND_SIM_SPEED: '20' });
  const errors = errorsOf(page);
  try {
    await expect(page.getByTestId('interrupted-banner')).toBeVisible();
    await page.getByRole('button', { name: 'Open live' }).click();
    const banner = page.getByTestId('pause-banner');
    await expect(banner).toBeVisible();
    await worldLoaded(page);
    await page.waitForTimeout(800);
    await snap(app, page, 'live-pause-banner', { focus: false });
    // 12px between the banner and the island under it, and the island never under the banner.
    const gap = async (): Promise<number> => (await page.locator('.live__body').boundingBox())!.y
      - ((await banner.boundingBox())!.y + (await banner.boundingBox())!.height);
    expect(await gap()).toBeGreaterThanOrEqual(11.5);
    await setSize(app, page, 1280, 800);
    writeFileSync('test-results/banners-pause.png', await page.screenshot());

    // Stopped for good (its interview is quick with this Demo model), so the next part starts on a clean slate.
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    await expect(page.getByTestId('report')).toBeVisible({ timeout: 60_000 });
    expect(errors).toEqual([]);
  } finally {
    await app.close();
  }

  // A run of 8 hours of the run at the slowest pace, sped up, with the slow model: it ends by itself, then waits on its answers.
  const fast = await launchApp({ AISLAND_SIM_SPEED: '1500' });
  const fastErrors = errorsOf(fast.page);
  try {
    const p = fast.page;
    await p.getByRole('button', { name: 'New run' }).first().click();
    await p.getByRole('radio', { name: /^Classic/ }).check();
    await chooseDemo(p, /Fake slow answers/);
    await p.getByLabel(/^Pace:/).focus();
    await p.keyboard.press('End');                                              // the slowest pace: fewest decisions
    await expect(p.getByLabel(/^Pace:/)).toHaveValue('120');
    await pressStart(p);
    const banner = p.getByTestId('interview-banner');
    await expect(banner).toBeVisible({ timeout: 120_000 });
    await worldLoaded(p);
    await p.waitForTimeout(800);
    await snap(fast.app, p, 'live-interview-banner', { focus: false });
    const gap = (await p.locator('.live__body').boundingBox())!.y - ((await banner.boundingBox())!.y + (await banner.boundingBox())!.height);
    expect(gap).toBeGreaterThanOrEqual(11.5);
    await setSize(fast.app, p, 1280, 800);
    writeFileSync('test-results/banners-interview.png', await p.screenshot());
    await banner.getByRole('button', { name: 'Skip the questions' }).click();
    await expect(p.getByTestId('report')).toBeVisible({ timeout: 30_000 });
    expect(fastErrors).toEqual([]);
  } finally {
    await fast.app.close();
  }
});
