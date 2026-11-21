import { test, expect, type Page } from '@playwright/test';
import { chooseDemo, launchApp, pressStart, shot } from './helpers';

// Research audit group 1 (R-C1, R-I1, R-I9, R-I10): New run's Research settings, folded away; what they set reaches the
// run, its report says it, and "Run again" keeps the island seed.

const stop = async (page: Page): Promise<void> => {
  await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
  await expect(page.getByTestId('report')).toBeVisible({ timeout: 60_000 });
};

test('Research settings: the island seed, sampling and the slot shuffle reach the run, its report and Run again', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake explorer/);
    await page.getByLabel('Memory check at the end').uncheck();
    const research = page.getByTestId('research');
    await expect(research.locator('details')).not.toHaveAttribute('open', '');       // folded away to start with
    await research.locator('summary').click();

    // The island seed: shown, drawn anew, typed.
    const seed = research.getByLabel('Island seed');
    const first = await seed.inputValue();
    expect(first).toMatch(/^\d+$/);
    await research.getByRole('button', { name: 'New seed (island)' }).click();
    await expect(seed).not.toHaveValue(first);
    await seed.fill('4242');
    await expect(page.getByTestId('research-summary')).toContainText('island seed 4242');
    // The run seed (review I4) is the island seed until set; then its own.
    const runSeed = research.getByLabel('Run seed');
    await expect(runSeed).toHaveValue('4242');
    await runSeed.fill('77');
    await expect(page.getByTestId('research-summary')).toContainText('island seed 4242 · run seed 77');

    // Sampling for every agent: the Demo explorer takes the sampling seed, not the temperature, and says so before Start.
    await research.getByLabel('Temperature').first().fill('0.5');
    await research.getByLabel('Sampling seed').first().fill('7');
    await expect(page.getByTestId('research-notes-agent-1')).toContainText('temperature 0.5 not sent: The Demo model is scripted');
    await research.getByLabel('Shuffle agent slots').check();
    await shot(page, 'research-settings');

    // An out-of-range value is a Start reason.
    await research.getByLabel('Temperature').first().fill('3');
    await expect(page.getByTestId('start-problems')).toContainText('Temperature must be between 0 and 2.');
    await research.getByLabel('Temperature').first().fill('0.5');

    await pressStart(page);
    await page.waitForTimeout(2000);
    await stop(page);
    const note = page.getByTestId('report').getByTestId('research-note').first();
    await expect(note).toContainText('Sampling asked: temperature 0.5 · sampling seed 7.');
    await expect(note).toContainText('temperature 0.5 not sent');

    // Run again with a change keeps the island seed and the settings.
    await page.getByTestId('report').getByRole('region', { name: 'Experiments' }).getByRole('button', { name: 'Run again with a change' }).click();
    await expect(page.getByRole('heading', { name: 'New run' })).toBeVisible();
    await page.getByTestId('research').locator('summary').click();
    await expect(page.getByTestId('research').getByLabel('Island seed')).toHaveValue('4242');
    await expect(page.getByTestId('research').getByLabel('Run seed')).toHaveValue('77');
    await expect(page.getByTestId('research').getByLabel('Shuffle agent slots')).toBeChecked();
    await expect(page.getByTestId('research-summary')).toContainText('temperature 0.5 · sampling seed 7');
  } finally {
    await app.close();
  }
});
