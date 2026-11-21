import { test, expect } from '@playwright/test';
import { chooseDemo, launchApp, pressStart } from './helpers';

// Bug check 2026-11-14 F2: a run that ends by itself while its slow model still answers the memory check; the owner goes to
// Runs and opens its report, which says the agents are still answering and has the Skip the Live screen has. Skip there:
// the notice goes, the report shows the answers as skipped, and focus is on the report's title, not on the page.
test('F2: Skip on a report opened while the agents answer shows the answers as skipped, with focus on its title', async () => {
  test.setTimeout(240_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '1500' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Classic/ }).check();
    await chooseDemo(page, /Fake slow answers/);                 // its interview answers take a minute unless called off
    await page.getByLabel(/^Pace:/).focus();
    await page.keyboard.press('End');                            // the slowest pace: fewest decisions
    await pressStart(page);
    await expect(page.getByTestId('interview-banner')).toBeVisible({ timeout: 120_000 });   // ended by itself, answering

    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Runs' }).click();
    await page.getByRole('button', { name: 'Report' }).first().click();
    const report = page.getByTestId('report');
    const notice = report.getByTestId('report-interview-banner');
    await expect(notice).toContainText('The agents are still answering the questions');

    await notice.getByRole('button', { name: 'Skip the questions' }).click();
    await expect(notice).toHaveCount(0, { timeout: 15_000 });
    await expect(report.getByRole('region', { name: /Red's interview/ })).toContainText('No answer: you skipped the questions.');
    await expect(report.getByRole('heading', { level: 2 })).toBeFocused();
  } finally {
    await app.close();
  }
});
