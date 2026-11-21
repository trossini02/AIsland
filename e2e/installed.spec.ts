import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { classicWorld, defaultAgent, defaultRunConfig } from '../src/shared/config';
import { shot } from './helpers';

/**
 * Opt-in check of the installed app (Task 8.2): the Windows installer's AIsland.exe on a fresh profile, as the owner
 * first meets it. No keys, no Ollama (a wrong address is set, so a running Ollama doesn't matter), and no AISLAND_E2E,
 * so the test-only Demo model is gone. Install it first, then:
 *   dist/AIsland-Setup-0.1.0.exe /S /D=<scratch>\AIslandInstall
 *   AISLAND_INSTALLED_EXE=<scratch>\AIslandInstall\AIsland.exe npx playwright test e2e/installed.spec.ts
 */
const EXE = process.env.AISLAND_INSTALLED_EXE ?? '';
const EMPTY = 'No runs yet. Each run you start is listed here, with its report.';
/** Nothing listens here (the discard port), so Ollama is "not running" whatever this computer has. */
const NO_OLLAMA = 'http://127.0.0.1:9';

test.skip(EXE === '', 'Opt-in: set AISLAND_INSTALLED_EXE to an installed AIsland.exe.');

/** The fresh profiles this file made: each is removed when its test is done (task 8.2 review M6). */
const profiles: string[] = [];

/** The installed app on a fresh profile, with no AISLAND_* or ELECTRON_* variable from this shell. */
async function launchInstalled(): Promise<ElectronApplication> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !k.startsWith('AISLAND_') && !k.startsWith('ELECTRON_')) env[k] = v;
  env.AISLAND_USER_DATA = mkdtempSync(join(tmpdir(), 'aisland-installed-'));
  profiles.push(env.AISLAND_USER_DATA);
  return electron.launch({ executablePath: EXE, args: [], env });
}

// After the app has closed: Windows may hold its files for a moment, so the removal retries.
test.afterEach(() => {
  for (const dir of profiles.splice(0)) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test('the installed app opens on a fresh profile and says in plain words what is missing', async () => {
  test.setTimeout(120_000);
  const app = await launchInstalled();
  try {
    const page = await app.firstWindow();
    expect(await app.evaluate(({ app: a }) => a.isPackaged)).toBe(true);

    // Home, with the welcome and the empty run list.
    await expect(page).toHaveTitle('AIsland');
    await expect(page.getByText(EMPTY)).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('region', { name: 'Your first run in three steps' })).toBeVisible();
    await shot(page, 'installed-home');

    // Settings: no keys saved, and Ollama isn't found at the wrong address.
    const nav = page.getByRole('navigation', { name: 'Main' });
    await nav.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByTestId('openrouter-status')).toHaveText('Not set');
    await page.getByLabel('Ollama address').fill(NO_OLLAMA);
    await page.getByRole('button', { name: 'Check' }).click();
    await expect(page.getByTestId('ollama-result'))
      .toHaveText(`Ollama isn't running at ${NO_OLLAMA}. Start the Ollama app (from ollama.com), then press Check.`, { timeout: 15_000 });

    // New run: no Demo provider in the installed app.
    await nav.getByRole('button', { name: 'Runs' }).click();
    await page.getByRole('button', { name: 'New run' }).first().click();
    const provider = page.getByLabel('Provider');
    expect(await page.evaluate(() => (globalThis as unknown as { aisland: { devProviders(): Promise<string[]> } }).aisland.devProviders())).toEqual([]);
    await expect(provider.locator('option')).toHaveText(['OpenRouter', 'Anthropic', 'OpenAI', 'Ollama']);

    // OpenRouter without a key: the card and Start say so, and the app itself refuses to start such a run.
    await expect(provider).toHaveValue('openrouter');
    await expect(page.getByText('Add your OpenRouter key in Settings to use it here.')).toBeVisible();
    await expect(page.getByTestId('start-problems')).toContainText('Red needs an OpenRouter key. Add it in Settings.');
    await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeDisabled();
    const setup = { ...defaultRunConfig(classicWorld(1)), agents: [defaultAgent(0, 'openrouter', 'openai/gpt-4o-mini')] };
    const refused = await page.evaluate(
      (cfg) => (globalThis as unknown as { aisland: { runs: { start(c: unknown): Promise<{ ok: boolean; errors?: string[] }> } } }).aisland.runs.start(cfg),
      setup,
    );
    expect(refused.ok).toBe(false);
    expect(refused.errors).toContain('Add your OpenRouter key in Settings first.');

    // Ollama while it isn't running: the model list says why, and under the field what to do (audit P1-3).
    await provider.selectOption({ label: 'Ollama' });
    await page.getByLabel('Model').click();
    await expect(page.locator('.picker__status')).toHaveText(`Ollama isn't running at ${NO_OLLAMA}.`, { timeout: 15_000 });
    await expect(page.locator('.picker__warn .note--warn'))
      .toHaveText(`Ollama isn't running at ${NO_OLLAMA}. Start the Ollama app (from ollama.com), then press Check again.`);
  } finally {
    await app.close();
  }
});

// Pre-review fixes (Ruling KI): the app's own name (so its folder is %APPDATA%\AIsland), no update file, and no menu
// (so no Reload and no DevTools), while copy and paste still work in a text box. The menu is pinned by the
// getApplicationMenu check; the copy and paste step checks Chromium's own Ctrl+C/V, which is what a key reaches with no
// menu on Windows (task 8.2 review M5). The owner's clipboard is put back afterwards, whatever happens: its text, rich
// text and picture (task 8.2 review M4); files copied in Explorer can't be put back this way.
// The first three are soft, so one run reports each that is wrong.
test('the installed app is named AIsland, ships no update file, has no menu, and copy and paste still work', async () => {
  test.setTimeout(120_000);
  expect.soft(existsSync(join(dirname(EXE), 'resources', 'app-update.yml'))).toBe(false);
  const app = await launchInstalled();
  let clipboard: string | null = null;
  try {
    // Everything on it, kept inside the app (pictures and rich text too, task 8.2 review M4), and its text here as well,
    // in case the app can't give the rest back.
    clipboard = await app.evaluate(async ({ clipboard: c }) => {
      (globalThis as { __aislandClipboard?: unknown }).__aislandClipboard = await c.read();
      return c.readText();
    });
    const page = await app.firstWindow();
    await expect(page.getByText(EMPTY)).toBeVisible({ timeout: 15_000 });
    expect.soft(await app.evaluate(({ app: a }) => a.getName())).toBe('AIsland');
    expect.soft(await app.evaluate(({ Menu }) => Menu.getApplicationMenu() === null)).toBe(true);

    await page.getByRole('button', { name: 'New run' }).first().click();
    const prompt = page.getByLabel('Personal prompt');
    await prompt.fill('Copy me.');
    await prompt.press('Control+A');
    await prompt.press('Control+C');
    await prompt.press('End');
    await prompt.press('Control+V');
    await expect(prompt).toHaveValue('Copy me.Copy me.');
  } finally {
    try {
      if (clipboard !== null) {
        const text = clipboard;
        await app.evaluate(async ({ clipboard: c }, fallback) => {
          const items = (globalThis as { __aislandClipboard?: Electron.ClipboardItem[] }).__aislandClipboard;
          try {
            if (!items?.length) throw new Error('nothing kept');
            await c.write(items);
          } catch {
            await c.writeText(fallback);              // at least the text comes back, as it always did
          }
        }, text);
      }
    } catch (e) {
      console.error('Putting the clipboard back failed:', e);    // the app is closed all the same
    }
    await app.close();
  }
});

// Final review I1 (Ruling KK item 4): the installed app's own page is a file inside its app.asar, so only this build tests
// the packaged path. A file address never replaces the app, and the app's page still answers over IPC afterwards.
test('the installed app stays on its own page when asked to open a file', async () => {
  test.setTimeout(120_000);
  const app = await launchInstalled();
  try {
    const page = await app.firstWindow();
    await expect(page.getByText(EMPTY)).toBeVisible({ timeout: 15_000 });
    const home = page.url();
    expect(home).toContain('app.asar');
    await page.evaluate((u) => { (globalThis as unknown as { location: { href: string } }).location.href = u; }, pathToFileURL(EXE).href);
    await page.waitForTimeout(1500);
    // Read by the main process: Playwright's own page keeps waiting for the navigation the app refused.
    const shown = await app.evaluate(async ({ BrowserWindow }) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      const list = await wc.executeJavaScript('window.aisland.runs.list().then((l) => l.length)') as number;
      return { url: wc.getURL(), title: await wc.executeJavaScript('document.querySelector("h2.page-title")?.textContent ?? ""') as string, list };
    });
    expect(shown).toEqual({ url: home, title: 'Runs', list: 0 });
  } finally {
    await app.close();
  }
});
