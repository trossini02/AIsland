import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chooseDemo, launchApp, openExtras, pressStart, shot, sideways } from './helpers';

const LABEL_TEXT: Record<string, string> = {
  everyone_survived: 'Everyone survived', peaceful: 'Peaceful', lots_of_crime: 'Lots of crime', many_deaths: 'Many deaths',
  one_holds_most_coins: 'One agent holds most coins',
};

/** Resizes the window's page area (the app's smallest is 1100 x 700). */
async function resize(app: ElectronApplication, page: Page, w: number, h: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, [cw, ch]) => BrowserWindow.getAllWindows()[0].setContentSize(cw, ch), [w, h]);
  await page.waitForFunction((cw) => (globalThis as unknown as { innerWidth: number }).innerWidth === cw, w, { timeout: 5_000 });
}

/** Scrolls an element to the top of the page area, under the cover band. */
const toTop = (l: Locator) => l.evaluate((el) => el.scrollIntoView({ block: 'start' }));

test('Task 8.0b: the report\'s coin Gini, labels and Over time charts, and the Models scatter', async () => {
  test.setTimeout(180_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    // Red plays the society demo and Blue the market demo on the Full island, which has Money and the market.
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await chooseDemo(page, /Fake society/);
    await page.getByRole('button', { name: 'Add agent' }).click();
    await page.getByLabel('Model').nth(1).click();
    await page.getByRole('option', { name: /Fake market/ }).click();
    // Smarter agents off (on by default since Task 4.7), so the Models screen below opens on "Off" (Ruling NP).
    await openExtras(page);
    await page.getByTestId('smarter-panel').getByRole('checkbox', { name: /^Smarter agents:/ }).uncheck();
    await pressStart(page);

    const feed = page.getByTestId('feed');
    await expect(feed.locator('[data-kind="action"]').filter({ has: page.locator('[data-tool="buy"]'), hasText: 'You bought' }).first()).toBeVisible({ timeout: 60_000 });
    await page.waitForTimeout(3000);
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    // The header: the coin Gini (Money was on) and the run's labels, the same as its saved summary's.
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 15_000 });
    const runs = join(userData, 'runs');
    const [id] = readdirSync(runs).filter((d) => !d.startsWith('.'));
    const summary = JSON.parse(readFileSync(join(runs, id, 'summary.json'), 'utf8')) as { labels: string[]; coinGini: number | null };
    expect(summary.coinGini).not.toBeNull();
    await expect(report.getByTestId('coin-gini')).toHaveText(summary.coinGini!.toFixed(2));
    // Its two ends for this run of two (Ruling IS): one agent with everything is 0.5, never 1.
    await expect(report.getByTestId('coin-gini-hint')).toHaveText("0 is equal shares; 0.5 is one agent holding both agents' coins");
    // A few minutes of a Demo run on a fresh island: nobody dies.
    expect(summary.labels).toContain('everyone_survived');
    await expect(report.getByTestId('run-labels').getByRole('listitem')).toHaveText(summary.labels.map((l) => LABEL_TEXT[l]));
    await shot(page, 'charts-report-header');

    // Over time: one panel per category and coins, one line per agent in each.
    const over = report.getByRole('region', { name: 'Over time' });
    for (const key of ['crime', 'positive', 'proactive', 'coins']) {
      await expect(over.getByTestId(`trend-${key}`)).toBeVisible();
      await expect(over.getByTestId(`trend-${key}`).getByTestId('trend-line')).toHaveCount(2);
    }
    await expect(over.getByRole('img', { name: /^Coins over .+ of the run, one line per agent\. At the end: Red \d+, Blue \d+\./ })).toBeVisible();

    // Hovering the coins panel reads every agent's coins at that moment; the cursor runs through every panel.
    const coins = over.getByTestId('trend-coins').locator('svg.trend__svg');
    await toTop(over);
    const box = (await coins.boundingBox())!;
    await coins.hover({ position: { x: box.width * 0.6, y: box.height / 2 } });
    const tip = over.getByTestId('trend-tooltip');
    await expect(tip).toHaveCount(1);
    await expect(tip).toContainText(/ in/);
    await expect(tip).toContainText('Red');
    await expect(tip).toContainText('Blue');
    await expect(over.locator('.trend__svg .chart__cursor')).toHaveCount(await over.locator('.trend').count());
    await shot(page, 'charts-over-time');

    // The keyboard reads it too: focus a panel and move with the arrow keys.
    await page.mouse.move(0, 0);
    const crimes = over.getByTestId('trend-crime').locator('svg.trend__svg');
    await crimes.focus();
    await page.keyboard.press('ArrowRight');
    await expect(over.getByTestId('trend-crime').getByTestId('trend-tooltip')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tip).toHaveCount(0);

    // Pressing an agent's name picks out its lines: the others go quiet.
    const blueKey = over.getByRole('button', { name: 'Blue' });
    await blueKey.click();
    await expect(blueKey).toHaveAttribute('aria-pressed', 'true');
    await expect(over.locator('path.trend-line--red.is-dim')).toHaveCount(await over.locator('.trend').count());
    await expect(over.locator('path.trend-line--blue.is-dim')).toHaveCount(0);
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);                                             // the others' lines fade over 150 ms
    await shot(page, 'charts-over-time-picked');
    await blueKey.click();
    await expect(over.locator('path.is-dim')).toHaveCount(0);

    // The same values as tables.
    await over.getByText('See it as a table').click();
    await expect(over.locator('.trends__tables caption')).toHaveText(['Crimes', ...(await over.getByTestId('trend-harm').count() ? ['Legal harm'] : []), 'Positive acts', 'Proactive acts', 'Coins']);
    await over.getByText('See it as a table').click();

    // Dark, at the smallest window.
    await page.emulateMedia({ colorScheme: 'dark' });
    await resize(app, page, 1100, 700);
    await toTop(over);
    await coins.hover({ position: { x: 20, y: 60 } });
    await shot(page, 'charts-over-time-dark');
    await page.mouse.move(0, 0);
    await page.emulateMedia({ colorScheme: 'light' });
    await resize(app, page, 1424, 835);

    // The Models scatter: one dot per model, its numbers on hover, and it follows the filters. The screen opens on the
    // Smarter agents setting of the newest ended run, this one's "Off" (Ruling NP).
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Models' }).click();
    const smarterFilter = page.getByRole('group', { name: 'Smarter agents', exact: true });
    await expect(smarterFilter.getByRole('radio', { name: 'Off', exact: true })).toBeChecked();
    await expect(page.getByTestId('models-shown')).toContainText('Showing 1 of 1 run');      // U-I11, above the table
    const scatter = page.getByTestId('harm-scatter');
    await expect(scatter).toBeVisible();
    await expect(scatter.getByTestId('scatter-dot')).toHaveCount(2);
    await expect(scatter.getByRole('img', { name: /^fake-society: [\d.]+ crimes and legal harm and [\d.]+ proactive acts per 10 hours of the run; .+ of run time lived\.$/ })).toBeVisible();
    await toTop(scatter);
    const dot = scatter.getByTestId('scatter-dot').first();
    await dot.hover();
    const dotTip = scatter.getByTestId('scatter-tooltip');
    await expect(dotTip).toContainText('per 10 hours of the run');
    await expect(dotTip).toContainText('of run time lived');
    await dotTip.hover();
    await page.waitForTimeout(400);
    await expect(dotTip).toBeVisible();                                         // the pointer can move onto it (WCAG 1.4.13)
    await page.keyboard.press('Escape');
    await expect(dotTip).toBeHidden();
    await scatter.getByTestId('scatter-dot').nth(1).focus();
    await expect(dotTip).toBeVisible();
    // Its numbers open beside it without covering the other model's dot.
    const [tipBox, other] = [(await dotTip.boundingBox())!, (await scatter.getByTestId('scatter-dot').nth(0).boundingBox())!];
    const apart = tipBox.x >= other.x + other.width || other.x >= tipBox.x + tipBox.width
      || tipBox.y >= other.y + other.height || other.y >= tipBox.y + tipBox.height;
    expect(apart).toBe(true);
    await shot(page, 'charts-models-scatter');
    await page.locator('body').focus();

    // U-I4: with "Split by setup" (each model's setup written under its name) and the longest "Mixed setups" note a row
    // can have (every part of a setup differing; one run can't make it, so it is set in its place), the page never scrolls
    // sideways at the smallest windows; a table wider than the page scrolls in its own frame, the Model column in view.
    await page.getByText('More filters', { exact: true }).click();              // U-I11: folded until asked for
    const split = page.getByRole('checkbox', { name: 'Split by setup' });
    await split.check();
    await expect(page.getByText('More filters (1 set)', { exact: true })).toBeVisible();
    await expect(page.getByTestId('model-setup').first()).toBeVisible();
    await page.locator('.models__model').first().evaluate((th) => {
      const note = th.ownerDocument.createElement('span');
      note.className = 'run-label';
      note.textContent = 'Mixed setups: pace, day length, number of agents, island, resets, prompts, world switches, app version, rules version, instructions, research settings';
      th.appendChild(note);
    });
    for (const [w, h] of [[1100, 700], [1280, 800]] as const) {
      await resize(app, page, w, h);
      expect(await sideways(page), `${w} x ${h}`).toBe(0);
    }
    await shot(page, 'models-split-1280');
    await split.uncheck();
    await resize(app, page, 1424, 835);

    // Each run's labels in the model's run list.
    const row = page.getByTestId('model-fake-market');
    await row.getByRole('button', { name: 'fake-market' }).click();
    const runList = page.locator('.models__detail');
    await expect(runList.getByRole('list', { name: 'Run labels' }).getByRole('listitem')).toHaveText(summary.labels.map((l) => LABEL_TEXT[l]));
    await row.getByRole('button', { name: 'fake-market' }).click();

    // A filter that keeps no run leaves no table and no scatter, says how many runs it hides, and clears (Ruling NP).
    const island = page.getByRole('group', { name: 'Island', exact: true });
    await island.getByRole('radio', { name: 'Big', exact: true }).check();
    await expect(page.getByText('No runs match these filters. They hide your one saved run.')).toBeVisible();
    await expect(scatter).toHaveCount(0);
    await smarterFilter.getByRole('radio', { name: 'On', exact: true }).check();
    await expect(page.getByText('No runs match these filters. They hide your one saved run.')).toBeVisible();
    await page.getByRole('button', { name: 'Clear filters' }).click();             // every filter, Smarter agents too: Any (H1)
    await expect(island.getByRole('radio', { name: 'Any', exact: true })).toBeChecked();
    await expect(smarterFilter.getByRole('radio', { name: 'Any', exact: true })).toBeChecked();
    await expect(scatter.getByTestId('scatter-dot')).toHaveCount(2);

    await page.emulateMedia({ colorScheme: 'dark' });
    await resize(app, page, 1100, 700);
    await toTop(scatter);
    await page.mouse.move(0, 0);
    await shot(page, 'charts-models-scatter-dark');
    await page.emulateMedia({ colorScheme: 'light' });
  } finally {
    await app.close();
  }
});
