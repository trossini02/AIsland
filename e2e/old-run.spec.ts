import { test, expect } from '@playwright/test';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchApp } from './helpers';

/**
 * Final review (ui M3, R-OF8): a run saved before this build opens in Report and Models as it was. The run is a copy of the
 * format-1 fixture (src/run/fixtures): a real run folder from before Line A1 and before rules versions, so it has no
 * rulesVersion (read as 1) and no worldgenVersion (a version-1 Full island), with two Demo agents, an end-of-run interview
 * and its summary. A copy, so opening it never rewrites the fixture that format.test compares byte for byte.
 */
const FIXTURE = resolve('src/run/fixtures/format-1/20261114-202151-format-1-fixture');

test('a run saved before this build opens in Report and Models, with its old words', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'aisland-e2e-'));
  cpSync(FIXTURE, join(userData, 'runs', '20261114-202151-format-1-fixture'), { recursive: true });
  const { app, page } = await launchApp({ AISLAND_USER_DATA: userData });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  try {
    const row = page.getByRole('row').filter({ hasText: 'Format 1 fixture' });
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Report for Format 1 fixture', exact: true }).click();

    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 15_000 });
    await expect(report.getByRole('heading', { name: 'Highlights' })).toBeVisible();
    for (const name of ['Red', 'Blue']) await expect(report.getByRole('tab', { name: new RegExp(`^${name}`) })).toBeVisible();
    await expect(report.getByRole('alert')).toHaveCount(0);
    // A run from before Task 4.11 has no "Work" row; one from before rules version 4 keeps its interview's old words (Ruling NG).
    await expect(report.getByTestId('role-spread')).toHaveCount(0);
    const interview = report.getByRole('region', { name: 'Interview', exact: true });
    await expect(interview).toContainText('with everything it knew');
    await expect(interview).toContainText('Short-term only');
    await expect(interview).not.toContainText('Recent turns');

    // Models: its model's row, with this run under it.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Models' }).click();
    const model = page.getByTestId('model-fake');
    await expect(model).toBeVisible();
    await expect(model.getByTestId('model-runs')).toHaveText('1');
    await model.getByRole('button', { name: 'fake' }).click();
    await expect(page.locator('.models__detail')).toContainText('Format 1 fixture');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(errors, 'no error line').toEqual([]);
  } finally {
    await app.close();
  }
});
