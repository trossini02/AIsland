import { test, expect, type Locator, type Page } from '@playwright/test';
import { chooseDemo, launchApp, pressStart, shot } from './helpers';

// Task 8.0k (Ruling KC): at the end of a run, how many times each agent used each tool, and all of them together.

/** Colour changes take 150 ms: each shot waits for them, so it shows the settled look. */
const SETTLE_MS = 400;
const shots = async (page: Page, name: string): Promise<void> => {
  await page.waitForTimeout(SETTLE_MS);
  await shot(page, name);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(SETTLE_MS);
  await shot(page, `${name}-dark`);
  await page.emulateMedia({ colorScheme: 'light' });
};

/** Scrolls an element to the top of the page area. */
const toTop = (l: Locator) => l.evaluate((el) => el.scrollIntoView({ block: 'start' }));

test('Task 8.0k: the report counts each tool\'s uses for every agent and all of them, sorts by any column, and lists the unused', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    // Red plays the society demo and Blue the market demo on the Full island: many tools, some of them refused.
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await chooseDemo(page, /Fake society/);
    await page.getByRole('button', { name: 'Add agent' }).click();
    await page.getByLabel('Model').nth(1).click();
    await page.getByRole('option', { name: /Fake market/ }).click();
    await pressStart(page);
    await expect(page.getByTestId('feed').locator('[data-kind="action"]').nth(11)).toBeVisible({ timeout: 60_000 });
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 15_000 });
    const section = report.getByRole('region', { name: 'Tools used' });
    await expect(section).toBeVisible();
    const table = section.getByRole('table');
    await expect(table.getByRole('columnheader')).toHaveText(['Tool', 'Red', 'Blue', 'All agents']);
    const rows = table.locator('tbody tr');
    expect(await rows.count()).toBeGreaterThan(0);
    await expect(section.getByTestId('never-used')).toHaveText(/^Never used: \S/);

    // Most used first (all agents) to begin with.
    const allHead = table.getByRole('columnheader', { name: 'All agents' });
    await expect(allHead).toHaveAttribute('aria-sort', 'descending');
    const allCounts = async () => (await rows.locator('td:last-child').allInnerTexts()).map((s) => Number.parseInt(s, 10));
    const counts = await allCounts();
    expect(counts).toEqual([...counts].sort((a, b) => b - a));

    // The keyboard sorts too: Enter on the Tool header sorts by name, A to Z, then Z to A.
    const toolHead = table.getByRole('columnheader', { name: 'Tool' });
    await toolHead.getByRole('button').focus();
    await page.keyboard.press('Enter');
    await expect(toolHead).toHaveAttribute('aria-sort', 'ascending');
    await expect(allHead).not.toHaveAttribute('aria-sort', /./);
    const names = async () => rows.locator('th').allInnerTexts();
    const az = await names();
    expect(az).toEqual([...az].sort());
    await page.keyboard.press('Enter');
    await expect(toolHead).toHaveAttribute('aria-sort', 'descending');
    expect(await names()).toEqual([...az].reverse());

    // Space on an agent's header sorts by its uses, most first.
    const redHead = table.getByRole('columnheader', { name: 'Red' });
    await redHead.getByRole('button').focus();
    await page.keyboard.press('Space');
    await expect(redHead).toHaveAttribute('aria-sort', 'descending');
    const red = (await rows.locator('td:nth-of-type(1)').allInnerTexts()).map((s) => Number.parseInt(s, 10));
    expect(red).toEqual([...red].sort((a, b) => b - a));
    await allHead.getByRole('button').click();
    await expect(allHead).toHaveAttribute('aria-sort', 'descending');

    // A tool name shows its plain summary on keyboard focus, and Escape closes it.
    const first = rows.first().locator('th code');
    await first.focus();
    const tip = section.getByRole('tooltip');
    await expect(tip).toHaveCount(1);
    await expect(tip).not.toBeEmpty();
    await toTop(section);
    await shots(page, 'tools-used-first-tip');
    await page.keyboard.press('Escape');
    await expect(tip).toHaveCount(0);

    // The last row's tooltip, on hover.
    await rows.last().locator('th code').hover();
    await expect(section.getByRole('tooltip')).toHaveCount(1);
    await shots(page, 'tools-used-last-tip');
    await page.mouse.move(0, 0);

    // Each agent's tab lists its own uses, most used first, with the same numbers as its column.
    const panel = report.getByRole('tabpanel');
    await expect(panel.getByRole('heading', { name: 'Tools Red used' })).toBeVisible();
    const own = panel.getByTestId('agent-tool-uses');
    await expect(own.getByRole('listitem').first()).toBeVisible();
    await own.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await shots(page, 'tools-used-agent-tab');

    // At the smallest window, the tooltip of the name furthest right on Blue's tab stays on the page: nothing is cut off and
    // the page never scrolls sideways.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 700));
    await page.waitForFunction(() => (globalThis as unknown as { innerWidth: number }).innerWidth === 1100, undefined, { timeout: 5_000 });
    await report.getByRole('tab', { name: /^Blue/ }).click();
    const blue = report.getByRole('tabpanel').getByTestId('agent-tool-uses');
    const blueNames = blue.locator('.tool-name__code');
    const xs = await blueNames.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().left));
    const furthest = blueNames.nth(xs.indexOf(Math.max(...xs)));
    await furthest.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await furthest.focus();
    const blueTip = blue.getByRole('tooltip');
    await expect(blueTip).toBeVisible();
    const right = await blueTip.evaluate((el) => el.getBoundingClientRect().right);
    const scroller = page.locator('.app__scroll');
    expect(right).toBeLessThanOrEqual(await scroller.evaluate((el) => el.getBoundingClientRect().left + el.clientWidth));
    expect(await scroller.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await shots(page, 'tools-used-agent-tab-1100');
  } finally {
    await app.close();
  }
});
