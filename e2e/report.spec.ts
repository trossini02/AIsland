import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launchApp, showAllHighlights } from './helpers';

test('Report screen: highlights, per-agent timelines, mood, notebook, replay and export', async () => {
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /Classic/ }).check();
    await page.getByLabel('Provider').selectOption({ label: 'Demo' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: /Fake explorer/ }).click();
    await page.getByRole('button', { name: 'Start' }).click();
    await expect(page.getByTestId('live-topbar')).toBeVisible();
    await page.waitForTimeout(4000);
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 15_000 });
    await expect(report.getByRole('heading', { name: 'Highlights' })).toBeVisible();
    await expect(report.getByRole('tab', { name: 'Red' })).toBeVisible();
    await expect(report.locator('svg[data-testid="activity"] rect').first()).toBeVisible();
    expect(await report.locator('svg[data-testid="activity"] rect').count()).toBeGreaterThan(0);
    await expect(report.getByTestId('mood-strip')).toBeVisible();
    await expect(report.getByTestId('notebook')).toBeVisible();

    // Links to every section (audit U-I1): pressing one scrolls there and puts focus on its title; the export is in the head too.
    const sections = report.getByRole('navigation', { name: 'Report sections' });
    await expect(sections.getByRole('button', { name: 'Highlights' })).toBeVisible();
    await sections.getByRole('button', { name: 'Take it with you' }).click();
    await expect(report.getByRole('heading', { name: 'Take it with you' })).toBeFocused();
    await expect(sections.getByRole('button', { name: 'Take it with you' })).toHaveAttribute('aria-current', 'location');
    await expect(report.locator('.page-head').getByRole('button', { name: 'Export for analysis' })).toBeVisible();

    // The charts share one x-axis: same left edge and width.
    const a = await report.locator('svg[data-testid="activity"]').boundingBox();
    const m = await report.locator('svg[data-testid="mood-svg"]').boundingBox();
    expect(Math.abs((a?.x ?? 0) - (m?.x ?? 1))).toBeLessThan(0.5);
    expect(Math.abs((a?.width ?? 0) - (m?.width ?? 1))).toBeLessThan(0.5);

    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/report-screen.png', await page.screenshot({ fullPage: true }));

    await report.getByTestId('readout').scrollIntoViewIfNeeded();
    writeFileSync('test-results/report-screen-2.png', await page.screenshot());
    // The mood strip has a real tooltip on hover and on keyboard focus.
    await report.locator('svg[data-testid="mood-svg"]').hover();
    await expect(report.getByTestId('mood-tooltip')).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(report.getByTestId('mood-tooltip')).toBeHidden();
    await report.locator('svg[data-testid="mood-svg"]').focus();
    await expect(report.getByTestId('mood-tooltip')).toContainText(/Strength|No mood/);

    // The tab names the agent, its model and its memory setting.
    await expect(report.getByRole('tab', { name: /^Red · .*notebook/ })).toBeVisible();

    await showAllHighlights(report);                                     // a short run's highlights are all first times, folded (U-I2)
    const replay = report.getByRole('button', { name: /^Replay/ }).first();
    await expect(replay).toBeVisible();
    await replay.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('canvas')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Play' })).toBeEnabled({ timeout: 10_000 });
    await dialog.getByRole('button', { name: 'Play' }).click();
    await dialog.getByRole('button', { name: 'Pause' }).click();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('canvas')).toHaveCount(0);       // the replay's WorldView is gone with the modal

    // "Show in folder" asks the main process to open the run's folder (stubbed here, so no Explorer window opens).
    await app.evaluate(({ shell }) => { (shell as unknown as { openPath: () => Promise<string> }).openPath = async () => ''; });
    await report.getByRole('button', { name: 'Show in folder' }).click();
    await expect(report.getByRole('alert')).toHaveCount(0);

    // One export for analysis (audit U-I9): the run list's CSV tables and codebook, for this run alone.
    await report.getByRole('button', { name: 'Export this run for analysis' }).click();
    const folder = report.getByTestId('export-folder');
    await expect(folder).toBeVisible({ timeout: 10_000 });
    const path = (await folder.textContent())?.trim() ?? '';
    expect(path.length).toBeGreaterThan(3);
    expect(existsSync(join(path, 'decisions.csv'))).toBe(true);
    expect(existsSync(join(path, 'codebook.md'))).toBe(true);
  } finally {
    await app.close();
  }
});

test('Report screen: a long agent tab label is shown whole, and in full on hover', async () => {
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /Classic/ }).check();
    await page.getByLabel('Agent name').fill('Bartholomew Wigglesworth');
    await page.getByLabel('Provider').selectOption({ label: 'Demo' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: /Fake explorer/ }).click();
    await page.getByRole('button', { name: 'Start' }).click();
    await expect(page.getByTestId('live-topbar')).toBeVisible();
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    const tab = page.getByTestId('report').getByRole('tab', { name: /^Bartholomew Wigglesworth · / });
    await expect(tab).toBeVisible({ timeout: 15_000 });
    await expect(tab).toHaveAttribute('title', /^Bartholomew Wigglesworth · .* · keeps notebook$/);
    expect(await tab.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);     // nothing is cut off
  } finally {
    await app.close();
  }
});
