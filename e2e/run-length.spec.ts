import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chooseDemo, launchApp, pressStart, setSize, sideways } from './helpers';

// Task RL (the owner, 2026-11-20): the run length is a bar of ten stops, 1 hour to 1 week, with "Until stopped" as a tick
// box under it. Arrow keys move one stop, Home and End go to the ends, and the estimate follows the length.

const DIR = 'test-results/run-length';

/** The bar's value in words, as shown beside it and as a screen reader hears it, and the estimate's decisions line. */
async function expectLength(page: Page, words: string, decisions: RegExp | string): Promise<void> {
  await expect(page.getByRole('slider', { name: 'Run length' })).toHaveAttribute('aria-valuetext', words);
  await expect(page.getByTestId('run-length-words')).toHaveText(words);
  await expect(page.getByTestId('estimate')).toContainText(decisions);
}

test('Task RL: the run length bar goes from 1 hour to 1 week by keys, Until stopped greys it out, and a 1-hour run starts', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake explorer/);
    const bar = page.getByRole('slider', { name: 'Run length' });
    const untilStopped = page.getByRole('checkbox', { name: /^Until stopped/ });
    await expect(bar).toHaveAttribute('data-field', 'run-length');                 // Start's reasons still find it
    // At a 10 s pace an agent decides 360 times an hour (the thousands mark follows the computer's language, if any).
    await expectLength(page, '8 hours', /About 2[,.]?880 decisions per agent/);

    await bar.focus();
    await page.keyboard.press('Home');
    await expectLength(page, '1 hour', 'About 360 decisions per agent');
    await page.keyboard.press('End');
    await expectLength(page, '1 week', /About 60[,.]?480 decisions per agent/);
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');            // 3 days, 2 days, 1 day
    await expectLength(page, '1 day', /About 8[,.]?640 decisions per agent/);
    await page.keyboard.press('ArrowRight');
    await expectLength(page, '2 days', /About 17[,.]?280 decisions per agent/);
    await page.keyboard.press('ArrowLeft');
    await expectLength(page, '1 day', /About 8[,.]?640 decisions per agent/);

    // Until stopped: the bar is greyed out and the run has no end, with no length beside it (a screen reader hears "until
    // stopped", housekeeping part 2); unticked, the bar has its length back.
    await untilStopped.check();
    await expect(bar).toBeDisabled();
    await expect(bar).toHaveAttribute('aria-valuetext', 'until stopped');
    await expect(page.getByTestId('run-length-words')).toHaveText('');
    await expect(page.getByTestId('estimate')).toContainText('Decisions: as many as you let it make');
    await untilStopped.uncheck();
    await expect(bar).toBeEnabled();
    await expectLength(page, '1 day', /About 8[,.]?640 decisions per agent/);

    // A 1-hour run with resets "every few hours" (3 hours) gets the reset message, which says what to do, at the reset hours.
    await bar.focus();
    await page.keyboard.press('Home');
    await expectLength(page, '1 hour', 'About 360 decisions per agent');
    await page.getByLabel('Resets', { exact: true }).selectOption({ label: 'Every few hours' });
    await expect(page.getByTestId('start-problems')).toContainText('Resets must happen more often than the run length: pick a shorter time between resets, or a longer run.');
    await expect(page.getByRole('button', { name: 'Start' })).toBeDisabled();
    await page.getByLabel('Resets', { exact: true }).selectOption({ label: 'Never' });

    // The main process takes a 1-hour run too.
    await pressStart(page);
  } finally {
    await app.close();
  }
});

test('Task RL: pictures of the bar at 1 hour, 1 day and 1 week, and with Until stopped ticked, at 1100 x 700 in both themes', async () => {
  const { app, page } = await launchApp();
  try {
    await setSize(app, page, 1100, 700);
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake explorer/);
    const bar = page.getByRole('slider', { name: 'Run length' });
    await bar.evaluate((el) => (el as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'center' }));
    expect(await sideways(page)).toBe(0);
    mkdirSync(DIR, { recursive: true });
    // Each picture at rest: no focus ring round the bar (the keyboard moves it between pictures).
    const snap = async (name: string): Promise<void> => {
      await bar.blur();
      for (const theme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: theme });
        await page.mouse.move(0, 0);
        await page.waitForTimeout(300);
        writeFileSync(`${DIR}/task-RL-${name}-${theme}.png`, await page.screenshot());
      }
      await page.emulateMedia({ colorScheme: 'light' });
    };
    await bar.focus();
    await page.keyboard.press('Home');
    await expect(page.getByTestId('run-length-words')).toHaveText('1 hour');
    await snap('1-hour');
    await bar.focus();
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('run-length-words')).toHaveText('1 day');
    await snap('1-day');
    await bar.focus();
    await page.keyboard.press('End');
    await expect(page.getByTestId('run-length-words')).toHaveText('1 week');
    await snap('1-week');
    await page.getByRole('checkbox', { name: /^Until stopped/ }).check();
    await expect(bar).toBeDisabled();
    await snap('until-stopped');
  } finally {
    await app.close();
  }
});
