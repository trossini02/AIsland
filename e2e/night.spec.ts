import { test, expect } from '@playwright/test';
import { chooseDemo, islandMinutes, launchApp, pressStart, shot, watch } from './helpers';

// Stage 2 Task 2.7 (R-OF5, Ruling ME): when every agent sleeps, the night is skipped. Live says "The night passes…" while
// the light sweeps to dawn, morning comes, and the feed says the night passed quickly.

test('the night passes on the live screen, then morning comes', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await chooseDemo(page, /Fake villager/);                  // both go to bed at 19:00
    await page.getByRole('button', { name: 'Add agent' }).click();
    await page.getByLabel('Model').nth(1).click();
    await page.getByRole('option', { name: /Fake villager/ }).click();
    await page.getByLabel('Day length').selectOption({ label: '30 minutes' });
    await expect(page.getByLabel(/^Pace:/)).toHaveValue('10');
    await pressStart(page);

    // Watched from the start: at speed 50 the night passes in a moment, and the banner stays for the light's sweep.
    const banner = watch(page.getByTestId('night-banner').locator('.night-banner'), 120_000);
    const text = await banner();
    expect(text).toContain('The night passes…');
    expect(text).toContain('Everyone is asleep, so the island skips ahead to the morning.');
    await shot(page, 'night-passing');

    const clock = page.getByTestId('clock-label');
    await expect.poll(async () => islandMinutes(await clock.textContent()), { timeout: 60_000 }).toBeGreaterThanOrEqual(1440 + 6 * 60);
    await expect(page.getByTestId('feed')).toContainText('Everyone slept, so the night passed quickly.');
    await expect(page.getByTestId('night-banner').locator('.night-banner')).toHaveCount(0);
    await shot(page, 'night-morning');
  } finally {
    await app.close();
  }
});
