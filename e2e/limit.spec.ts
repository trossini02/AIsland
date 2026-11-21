import { test, expect } from '@playwright/test';
import { chooseDemo, launchApp, pressStart } from './helpers';

// Bug check 2026-11-14 I1, on the real New run screen: a spending limit the box can't read never becomes "no limit", and
// emptying the box is no limit, as the Start problem says. A number box reads '' both when it is empty and when it can't
// read its text, so the screen must ask the box's validity on every edit, not only on a change of its value.

const MESSAGE = 'The spending limit isn’t a number. Fix it, or empty the box for no limit.';

test('I1: an unreadable spending limit blocks Start, and an empty box is no limit', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake explorer/);
    const box = page.getByLabel('Spending limit ($)', { exact: true });
    const start = page.getByRole('button', { name: 'Start', exact: true });
    const problem = page.getByTestId('start-problems').getByText(MESSAGE);
    await expect(box).toHaveValue('5');
    await expect(start).toBeEnabled();

    // "1e" typed over $5: blocked.
    await box.press('Control+A');
    await box.pressSequentially('1e');
    await expect(problem).toBeVisible();
    await expect(start).toBeDisabled();

    // The unreadable box emptied: no problem, Start allowed.
    await box.press('Control+A');
    await box.press('Backspace');
    await expect(problem).toHaveCount(0);
    await expect(start).toBeEnabled();

    // From the empty box, "-" alone: blocked.
    await box.pressSequentially('-');
    await expect(problem).toBeVisible();
    await expect(start).toBeDisabled();

    // Emptied again: Start allowed, and the run has no limit.
    await box.press('Backspace');
    await expect(problem).toHaveCount(0);
    await expect(start).toBeEnabled();
    await pressStart(page);
    await expect(page.getByTestId('live-topbar')).toContainText('No spending limit');
  } finally {
    await app.close();
  }
});
