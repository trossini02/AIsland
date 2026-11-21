import { test, expect } from '@playwright/test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classicWorld, defaultAgent, defaultRunConfig } from '../src/shared/config';
import type { RunMeta } from '../src/shared/events';
import { launchApp, pressStart } from './helpers';

const EMPTY = 'No runs yet. Each run you start is listed here, with its report.';
/** Task 8.5 (Taste): Runs names what the app is, for whom, with one hard fact, under its title. */
const LEAD = 'A lab for studying how AI models behave together. Each run gives one to ten agents the same island, tools and rules, and keeps every decision they make.';

test('Home shows what the app is, New run and the empty state', async () => {
  const { app, page } = await launchApp();
  try {
    await expect(page.getByText(LEAD)).toBeVisible();
    await expect(page.getByRole('button', { name: 'New run' }).first()).toBeVisible();
    await expect(page.getByText(EMPTY)).toBeVisible();
  } finally {
    await app.close();
  }
});

// Final review (Ruling KK item 6): a run folder whose files can't be read is named on Runs; the list and Models still open.
test('a run folder that can’t be opened is named on Runs, and Runs and Models still open', async () => {
  const { app, page, userData } = await launchApp();
  try {
    await expect(page.getByText(EMPTY)).toBeVisible();
    mkdirSync(join(userData, 'runs', 'old-run-folder'), { recursive: true });
    writeFileSync(join(userData, 'runs', 'old-run-folder', 'meta.json'), '{ "id": "old-run-folder", "name": ');
    const nav = page.getByRole('navigation', { name: 'Main' });
    await nav.getByRole('button', { name: 'Models' }).click();
    await expect(page.getByRole('heading', { name: 'Models', level: 2 })).toBeVisible();
    await nav.getByRole('button', { name: 'Runs' }).click();
    const row = page.getByTestId('unreadable-run');
    await expect(row).toContainText('old-run-folder');
    await expect(row).toContainText("This run can't be opened");
    await expect(row).toContainText('Its setup file (config.json) is missing.');   // why, in plain words (bug check N7)

    // Review I4: a delete that fails says why under the folder's row, and Delete has focus again. The folder is taken away
    // by the test before the confirm, so the app refuses it and nothing ever reaches the owner's bin.
    const del = row.getByRole('button', { name: 'Delete old-run-folder' });
    await del.click();
    const dialog = page.getByRole('dialog', { name: 'Delete this run?' });
    rmSync(join(userData, 'runs', 'old-run-folder'), { recursive: true, force: true });
    await dialog.getByRole('button', { name: 'Delete run' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveText("Couldn't find that run.");
    await expect(del).toBeFocused();
  } finally {
    await app.close();
  }
});

// Final review M1 (Ruling KK item 7): a render error shows a plain panel, never a blank window. While a switch is on, the main
// process answers the run list with a run that has no agents (as a damaged meta could), so Runs throws while it draws; every
// other call is answered as usual.
test('a screen that fails to draw shows a plain panel: what happened, Back to Runs, and the error to copy', async () => {
  const { app, page } = await launchApp();
  const saved = await app.evaluate(({ clipboard }) => clipboard.readText());
  try {
    await expect(page.getByText(EMPTY)).toBeVisible();
    await app.evaluate(({ ipcMain }) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
      const answer = handlers.get('aisland')!;
      const g = globalThis as unknown as { brokenList?: boolean };
      g.brokenList = true;
      ipcMain.removeHandler('aisland');
      ipcMain.handle('aisland', (e, method, ...args) => {
        // Runs reads its list in one call since Task 8.4 (final re-review N8).
        if (method === 'runs.overview' && g.brokenList) {
          return { runs: [{ id: 'broken', name: 'Broken', createdAt: '2026-11-13T10:00:00.000Z', status: 'stopped', pauseReason: null, pauseMessage: null,
            simSeconds: 60, realSeconds: 60, costUsd: 0, life: 1, spendingLimitUsd: null, clockLabel: 'Day 1, 06:01', agents: null }], unreadable: [] };
        }
        return answer(e, method, ...args);
      });
    });
    const nav = page.getByRole('navigation', { name: 'Main' });
    await nav.getByRole('button', { name: 'Models' }).click();
    await expect(page.getByRole('heading', { name: 'Models', level: 2 })).toBeVisible();
    await nav.getByRole('button', { name: 'Runs' }).click();
    const panel = page.getByTestId('error-panel');
    await expect(panel.getByRole('heading', { name: 'Something went wrong' })).toBeVisible();
    await expect(panel).toContainText('TypeError');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
    await panel.getByRole('button', { name: 'Copy error details' }).click();
    await expect(panel.getByRole('status')).toHaveText('Copied.');
    expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toContain('TypeError');
    await app.evaluate(() => { (globalThis as unknown as { brokenList?: boolean }).brokenList = false; });
    await panel.getByRole('button', { name: 'Back to Runs' }).click();
    await expect(page.getByText(EMPTY)).toBeVisible();
    await expect(panel).toHaveCount(0);
  } finally {
    await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), saved).catch(() => {});
    await app.close();
  }
});

// Task 8.1: the first-run welcome. Its "Open Settings" is why the Settings clicks in this file go through the main navigation.
test('the welcome shows on Home until "Got it", with its three steps and a way into Settings and New run', async () => {
  const { app, page } = await launchApp();
  try {
    const welcome = page.getByRole('region', { name: 'Your first run in three steps' });
    await expect(welcome).toBeVisible();
    await expect(welcome.getByRole('listitem')).toHaveText([
      '1. Add a key, or start Ollama, in Settings.',
      '2. Build a world and choose your agents in New run.',
      '3. Watch them live, then read the report.',
    ]);
    await expect(page.getByText(EMPTY)).toBeVisible();                     // the empty run list is still there under it
    await welcome.getByRole('button', { name: 'Open Settings' }).click();
    await expect(page.getByRole('heading', { name: 'Settings', level: 2 })).toBeVisible();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Runs' }).click();
    // With no runs yet, the empty list's own New run is the one way in (audit P2-6): the welcome has no "Start a run".
    await expect(welcome.getByRole('button', { name: 'Start a run' })).toHaveCount(0);
    await page.getByRole('button', { name: 'New run' }).first().click();
    await expect(page.getByRole('heading', { name: 'New run', level: 2 })).toBeVisible();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Runs' }).click();
    // Neither of those dismissed it; "Got it", reached by the keyboard, does, and focus goes back to the page's title.
    const done = welcome.getByRole('button', { name: 'Got it' });
    await done.focus();
    await page.keyboard.press('Enter');
    await expect(welcome).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Runs', level: 2 })).toBeFocused();
    // It stays dismissed after a reload: the app saved welcomeSeen.
    await page.reload();
    await expect(page.getByText(EMPTY)).toBeVisible();
    await expect(page.getByRole('region', { name: 'Your first run in three steps' })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('Settings saves the OpenRouter key and never shows it back', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();
    const key = page.getByLabel('OpenRouter key');
    const status = page.getByTestId('openrouter-status');
    await expect(key).toHaveAttribute('type', 'password');
    await expect(status).toHaveText('Not set');

    await key.fill('sk-test-123');
    await page.getByRole('form', { name: 'OpenRouter' }).getByRole('button', { name: 'Save' }).click();
    await expect(status).toHaveText('Saved');
    await expect(key).toHaveValue('');

    await page.reload();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByTestId('openrouter-status')).toHaveText('Saved');
    await expect(page.getByLabel('OpenRouter key')).toHaveValue('');
    expect(await page.locator('body').innerText()).not.toContain('sk-test-123');
    expect(await page.content()).not.toContain('sk-test-123');

    // A saved key can be removed (renderer M5), after a question: then it is "Not set", and stays so.
    const form = page.getByRole('form', { name: 'OpenRouter' });
    await form.getByRole('button', { name: 'Remove key' }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove the OpenRouter key?' });
    await dialog.getByRole('button', { name: 'Keep it' }).click();
    await expect(page.getByTestId('openrouter-status')).toHaveText('Saved');
    await form.getByRole('button', { name: 'Remove key' }).click();
    await dialog.getByRole('button', { name: 'Remove key' }).click();
    await expect(page.getByTestId('openrouter-status')).toHaveText('Not set');
    await expect(form.getByRole('button', { name: 'Remove key' })).toHaveCount(0);
    await page.reload();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByTestId('openrouter-status')).toHaveText('Not set');
  } finally {
    await app.close();
  }
});

// Final review C1 (Ruling KK item 1c, Ruling KM): a run with an answer whose cost couldn't be counted shows the known part
// with "+ price unknown", never $0.00 and never hiding what is known, on its row and in its report.
test('a run whose cost is partly unknown shows the known part and "price unknown" on Runs and in its report', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'aisland-e2e-'));
  const id = '20261113-120000-unpriced-island';
  const dir = join(userData, 'runs', id);
  mkdirSync(join(dir, 'snapshots'), { recursive: true });
  const cfg = { ...defaultRunConfig(classicWorld(1)), name: 'Unpriced island', spendingLimitUsd: null, agents: [defaultAgent(0, 'openai', 'gpt-new')] };
  const meta: RunMeta = {
    id, name: 'Unpriced island', createdAt: '2026-11-13T12:00:00.000Z', status: 'stopped', pauseReason: null, pauseMessage: null,
    simSeconds: 600, realSeconds: 600, costUsd: 6, life: 1, spendingLimitUsd: null, clockLabel: 'Day 1, 08:10',
    agentCostUsd: { 'agent-1': 6 }, costUnknown: ['agent-1'],
    agents: cfg.agents.map((a) => ({ id: a.id, name: a.name, color: a.color, provider: a.provider, model: a.model })),
  };
  writeFileSync(join(dir, 'config.json'), JSON.stringify(cfg));
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta));
  writeFileSync(join(dir, 'events.jsonl'), '');

  const { app, page } = await launchApp({ AISLAND_USER_DATA: userData });
  try {
    const row = page.getByRole('row', { name: /Unpriced island/ });
    await expect(row).toContainText('$6.00 + price unknown');
    await row.getByRole('button', { name: 'Report' }).click();
    await expect(page.locator('dl.summary')).toContainText('$6.00 + price unknown');
  } finally {
    await app.close();
  }
});

test('an interrupted run is listed with its island time, cost and a resume banner', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'aisland-e2e-'));
  const id = '20261109-120000-test-island';
  const dir = join(userData, 'runs', id);
  mkdirSync(join(dir, 'snapshots'), { recursive: true });
  const cfg = { ...defaultRunConfig(classicWorld(1)), name: 'Test island', agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')] };
  const meta: RunMeta = {
    id, name: 'Test island', createdAt: '2026-11-09T12:00:00.000Z', status: 'running', pauseReason: null, pauseMessage: null,
    simSeconds: 7650, realSeconds: 7650, costUsd: 0.42, life: 1, spendingLimitUsd: 2, clockLabel: 'Day 2, 14:30',
    agents: cfg.agents.map((a) => ({ id: a.id, name: a.name, color: a.color, provider: a.provider, model: a.model })),
  };
  writeFileSync(join(dir, 'config.json'), JSON.stringify(cfg));
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta));

  // The run was left "running" on disk, as after a crash: the app marks it paused and offers to resume.
  const { app, page } = await launchApp({ AISLAND_USER_DATA: userData });
  try {
    await expect(page.getByText('This run was interrupted. Resume?')).toBeVisible();
    const row = page.getByRole('row', { name: /Test island/ });
    await expect(row).toContainText('Paused');
    await expect(row).toContainText('Day 2');
    await expect(row).toContainText('14:30');
    await expect(row).toContainText('$0.42');
    await expect(row.getByRole('img', { name: 'Red' })).toBeVisible();
    await expect(row.getByRole('img', { name: 'Blue' })).toBeVisible();
    for (const name of ['Open live', 'Resume', 'Report']) await expect(row.getByRole('button', { name })).toBeVisible();
    await expect(page.getByText(EMPTY)).toHaveCount(0);

    // This run has no saved point yet, so resuming explains why in plain words.
    const banner = page.getByTestId('interrupted-banner');
    await banner.getByRole('button', { name: 'Resume' }).click();
    await expect(page.getByRole('alert')).toHaveText('That run has no saved point to continue from.');
    // It can't go on, so it can be stopped from here (bug check N1): it isn't stuck on the list.
    await banner.getByRole('button', { name: 'Stop this run' }).click();
    const dialog = page.getByRole('dialog', { name: 'Stop this run?' });
    await dialog.getByRole('button', { name: 'Stop run' }).click();
    await expect(row).toContainText('Stopped');
    await expect(page.getByTestId('interrupted-banner')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('Check reports how many models Ollama has, or why it cannot reach it', async () => {
  const server: Server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(req.url === '/api/tags' ? JSON.stringify({ models: [{ name: 'qwen3.5:9b' }, { name: 'gemma4:12b' }] }) : '{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const { app, page } = await launchApp();
  try {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();
    const address = page.getByLabel('Ollama address');
    await expect(address).toHaveValue('http://127.0.0.1:11434');

    await address.fill(`http://127.0.0.1:${port}`);
    await page.getByRole('button', { name: 'Check' }).click();
    await expect(page.getByTestId('ollama-result')).toHaveText('Ollama is running: 2 models installed.');

    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    await page.getByRole('button', { name: 'Check' }).click();
    await expect(page.getByTestId('ollama-result')).toHaveText(`Ollama isn't running at http://127.0.0.1:${port}. Start the Ollama app (from ollama.com), then press Check.`);

    // The address was saved by Check, so it survives a reload.
    await page.reload();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByLabel('Ollama address')).toHaveValue(`http://127.0.0.1:${port}`);
  } finally {
    if (server.listening) server.close();
    await app.close();
  }
});

// Audit P1-6: an ended run can be renamed in place and deleted (to the bin, after a question in the app's own dialog).
// The move to the bin itself is covered by the main process's tests, so this one never puts a folder in the owner's bin.
test('an ended run can be renamed in place, and Delete asks first', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'aisland-e2e-'));
  const id = '20261113-130000-old-island';
  const dir = join(userData, 'runs', id);
  mkdirSync(join(dir, 'snapshots'), { recursive: true });
  const cfg = { ...defaultRunConfig(classicWorld(1)), name: 'Old island', agents: [defaultAgent(0, 'fake', 'fake')] };
  const meta: RunMeta = {
    id, name: 'Old island', createdAt: '2026-11-13T13:00:00.000Z', status: 'stopped', pauseReason: null, pauseMessage: null,
    simSeconds: 600, realSeconds: 600, costUsd: 0, life: 1, spendingLimitUsd: null, clockLabel: 'Day 1, 08:10',
    agents: cfg.agents.map((a) => ({ id: a.id, name: a.name, color: a.color, provider: a.provider, model: a.model })),
  };
  writeFileSync(join(dir, 'config.json'), JSON.stringify(cfg));
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta));
  writeFileSync(join(dir, 'events.jsonl'), '');

  const { app, page } = await launchApp({ AISLAND_USER_DATA: userData });
  try {
    const rename = page.getByRole('button', { name: 'Rename Old island' });
    await rename.click();
    const box = page.getByLabel('New name for Old island');
    await expect(box).toBeFocused();
    await expect(box).toHaveAttribute('maxlength', '60');
    await expect(page.getByText('10 / 60')).toBeVisible();
    await box.press('Escape');                                         // Escape lets it go, and focus goes back
    await expect(page.getByRole('button', { name: 'Rename Old island' })).toBeFocused();
    await page.getByRole('button', { name: 'Rename Old island' }).click();
    await page.getByLabel('New name for Old island').fill('Trust on the beach');
    await page.getByLabel('New name for Old island').press('Enter');
    const row = page.getByRole('row', { name: /Trust on the beach/ });
    await expect(row).toBeVisible();
    await expect(page.getByRole('button', { name: 'Rename Trust on the beach' })).toBeFocused();

    await row.getByRole('button', { name: 'Delete Trust on the beach' }).click();
    const dialog = page.getByRole('dialog', { name: 'Delete this run?' });
    await expect(dialog).toContainText("goes to your computer's bin");
    await expect(dialog.getByRole('button', { name: 'Keep it' })).toBeFocused();   // the safe choice first
    await dialog.getByRole('button', { name: 'Keep it' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toBeVisible();
    const del = row.getByRole('button', { name: 'Delete Trust on the beach' });
    await expect(del).toBeFocused();                                   // review I1: focus goes back to Delete
    await del.press('Enter');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(del).toBeFocused();

    // A delete that fails says why under the row, and Delete has focus again (review I1). The folder is taken away by the
    // test before the confirm, so the app refuses it and nothing ever reaches the owner's bin.
    await del.click();
    rmSync(dir, { recursive: true, force: true });
    await dialog.getByRole('button', { name: 'Delete run' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveText("Couldn't find that run.");
    await expect(del).toBeFocused();
  } finally {
    await app.close();
  }
});

// Launch UX pass (audit U-C2): the example run that comes with the app, for someone with no key and no Ollama. It is listed
// apart from the owner's runs, opens a whole report and replay, and can't be renamed or deleted.
test('the example run is on Runs from the first visit, read-only, with its report and the whole run replayed', async () => {
  const { app, page, userData } = await launchApp();
  try {
    const meta = JSON.parse(readFileSync(join('resources', 'example-run', 'meta.json'), 'utf8')) as RunMeta;
    const name = meta.name;
    await expect(page.getByText(EMPTY)).toBeVisible();
    const group = page.getByTestId('example-run');
    await expect(group.getByText('Example run', { exact: true })).toBeVisible();
    const row = group.getByRole('row', { name: new RegExp(name.replace(/[()]/g, '.')) });
    await expect(row.getByTestId('example-chip')).toHaveText('Example');
    await expect(row.getByRole('button', { name: /Rename|Delete/ })).toHaveCount(0);
    // With no run of the owner's, nothing can be ticked and nothing is exported.
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    await expect(page.getByTestId('analysis-export')).toHaveCount(0);

    // The welcome leads to it, once (review M4: the empty list says it only once the welcome is gone).
    await expect(page.getByRole('button', { name: 'Open the example run' })).toHaveCount(1);
    await page.getByRole('region', { name: 'Your first run in three steps' }).getByRole('button', { name: 'Open the example run' }).click();
    const report = page.getByTestId('report');
    await expect(report.getByRole('heading', { name, level: 2 })).toBeVisible({ timeout: 15_000 });
    await expect(report.getByTestId('example-note')).toBeVisible();
    await report.getByRole('button', { name: 'Watch the whole run' }).click();
    const dialog = page.getByRole('dialog', { name: 'The whole run, replayed' });
    await expect(dialog.getByRole('button', { name: 'Play' })).toBeEnabled({ timeout: 20_000 });
    await expect(dialog.getByRole('combobox', { name: 'Speed' })).toHaveValue('20');
    await dialog.getByRole('button', { name: 'Play' }).click();
    await dialog.getByRole('button', { name: 'Pause' }).click();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(report.getByRole('button', { name: 'Watch the whole run' })).toBeFocused();     // focus back on its opener (review M3)

    // "Run again" from it makes a run of the owner's, paired with the example: its report compares them, never "deleted".
    // The example shipped is a real run on OpenRouter models, and this profile has no key: "Run again unchanged" says so,
    // and nothing is sent (the start is refused before any call).
    const experiments = report.getByRole('region', { name: 'Experiments' });
    await experiments.getByRole('button', { name: 'Run again unchanged' }).click();
    const ask = page.getByRole('dialog', { name: 'Run it again unchanged?' });
    await ask.getByRole('button', { name: 'Start' }).click();
    await expect(ask.getByRole('alert')).toContainText('Add your OpenRouter key in Settings first.');
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(ask).toHaveCount(0);
    // With a change (each agent on a free Demo model), the run made is still paired with this very example.
    await experiments.getByRole('button', { name: 'Run again with a change' }).click();
    await expect(page.getByTestId('based-on')).toBeVisible();
    for (const id of meta.agents.map((a) => a.id)) {
      const card = page.getByTestId(`setup-agent-${id}`);
      await card.getByLabel('Provider').selectOption({ label: 'Demo' });
      await card.getByLabel('Model').click();
      await page.getByRole('option', { name: /Fake villager/ }).click();
    }
    await pressStart(page, 30_000);
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    const compared = page.getByTestId('report').getByTestId('compared-with');
    await expect(compared).toContainText('with a change', { timeout: 90_000 });
    await expect(compared).not.toContainText('deleted');
    // Its link names the example by its content id (review M6), so it never pairs with an example a later version ships.
    const runs = join(userData, 'runs');
    const [made] = readdirSync(runs).filter((d) => !d.startsWith('.'));
    const parent = (JSON.parse(readFileSync(join(runs, made, 'config.json'), 'utf8')) as { parent: unknown }).parent;
    expect(parent).toEqual({ runId: 'example-run', changed: true, contentId: meta.contentId });
    expect(meta.contentId).toMatch(/^example-run-[0-9a-f]{12}$/);
  } finally {
    await app.close();
  }
});
