import { test, expect, type Page } from '@playwright/test';
import { chooseDemo, launchApp, pressStart, shot } from './helpers';

/** The decision drawer and its three tabs. */
function drawer(page: Page) {
  return page.getByRole('dialog', { name: /^Red’s decision/ });
}

test('Task 8.0a: inspect a decision from a feed line, the agent card and the report; Esc closes it and focus goes back', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake explorer/);
    await pressStart(page);

    // 1. A thought line in the feed. The run is paused first, so the feed holds still while we read it.
    const feed = page.getByTestId('feed');
    await expect(feed.locator('[data-kind="thought"]').nth(1)).toBeVisible({ timeout: 20_000 });
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect(bar.getByRole('button', { name: 'Resume' })).toBeVisible();
    const line = feed.locator('[data-kind="thought"]').first();
    const thought = (await line.locator('.feed__text').innerText()).replace(/^Red thinks\s+/, '').trim();
    expect(thought.length).toBeGreaterThan(0);
    const inspect = line.getByRole('button', { name: /^Inspect Red’s decision/ });
    // Its name tells decisions apart to the second (Ruling IJ), not to the minute.
    await expect(inspect).toHaveAccessibleName(/^Inspect Red’s decision at \d+ (s|min|h)\b/);
    await line.hover();
    await expect(inspect).toHaveCSS('opacity', '1');
    await shot(page, 'inspect-feed-hover');
    await inspect.click();

    const d = drawer(page);
    await expect(d).toBeVisible();
    // Task 8.5: the entry leads with the agent's own words for this turn, the very thought the feed line shows.
    await expect(d.getByTestId('decision-thought')).toHaveText(thought);
    await expect(d.getByTestId('decision-thought')).toHaveCSS('font-family', /^"?Source Serif 4"?,/);
    await expect(d.getByRole('tab', { name: 'Shown' })).toHaveAttribute('aria-selected', 'true');
    await expect(d.getByRole('tab', { name: 'Answer' })).toBeVisible();
    await expect(d.getByRole('tab', { name: 'Read as' })).toBeVisible();
    // Shown: what the agent was shown, and the system prompt with its tool names behind a disclosure.
    await expect(d.getByRole('tabpanel')).toContainText('YOU SEE');
    await d.getByText('System prompt').click();
    await expect(d.getByTestId('decision-system')).toContainText('You are Red.');
    await expect(d.getByTestId('decision-tools')).toContainText('look_around');
    await expect(d.getByTestId('decision-usage')).toContainText(/tokens read \(\d[\d,]* reused\) · \d[\d,]* written · \d[\d,]* thinking · \$/);
    await page.mouse.move(0, 0);
    await shot(page, 'inspect-drawer-shown');

    // Answer: the model's raw reply, the very thought the feed line shows.
    await d.getByRole('tab', { name: 'Answer' }).click();
    const raw = d.getByTestId('decision-raw');
    await expect(raw).toContainText(JSON.stringify({ thought }).slice(1, -1));
    await expect(raw).toHaveCSS('font-family', /mono|Consolas|Cascadia/i);
    // Read as: what the app made of it. Arrow keys move between the tabs.
    await d.getByRole('tab', { name: 'Answer' }).press('ArrowRight');
    await expect(d.getByRole('tab', { name: 'Read as' })).toHaveAttribute('aria-selected', 'true');
    await expect(d.getByRole('tab', { name: 'Read as' })).toBeFocused();
    await expect(d.getByTestId('decision-actions')).toContainText(/go_to|look_around|pick_up|throw|write_notebook/);
    await shot(page, 'inspect-drawer-read-as');

    await page.keyboard.press('Escape');
    await expect(d).toBeHidden();
    await expect(inspect).toBeFocused();

    // An action line opens the decision that made it (Ruling IE): its actions hold that line's tool.
    const act = feed.locator('[data-kind="action"]').filter({ has: page.getByRole('button', { name: /^Inspect/ }) }).first();
    // The line reads in plain words (audit P1-4); the tool's own name rides along on it.
    const tool = (await act.locator('[data-tool]').getAttribute('data-tool'))!;
    const actInspect = act.getByRole('button', { name: /^Inspect Red’s decision/ });
    await actInspect.click();
    await expect(d).toBeVisible();
    await d.getByRole('tab', { name: 'Read as' }).click();
    await expect(d.getByTestId('decision-actions')).toContainText(tool);
    await page.keyboard.press('Escape');
    await expect(d).toBeHidden();
    await expect(actInspect).toBeFocused();

    // The feed is one tab stop (Ruling IJ): Tab lands on one line, the arrows move between lines, and Enter on a
    // decision's line inspects it. Its Inspect buttons are no tab stops of their own.
    const lines = feed.locator('.feed__item');
    await expect(feed.locator('[tabindex="0"]')).toHaveCount(1);
    await expect(feed.locator('button:not([tabindex="-1"])')).toHaveCount(0);
    const cardInspect = page.getByTestId('agent-card-agent-1').getByRole('button', { name: 'Inspect Red’s latest decision' });
    await cardInspect.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Home');
    await expect(lines.first()).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(lines.nth(1)).toBeFocused();
    await expect(lines.nth(1)).toHaveAttribute('tabindex', '0');
    await page.keyboard.press('Tab');
    await expect(feed.locator(':focus')).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(lines.nth(1)).toBeFocused();
    const thoughtAt = await lines.evaluateAll((els) => els.findIndex((el) => el.getAttribute('data-kind') === 'thought'));
    await page.keyboard.press('Home');
    for (let n = 0; n < thoughtAt; n++) await page.keyboard.press('ArrowDown');
    await expect(lines.nth(thoughtAt)).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(d).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(d).toBeHidden();
    await expect(lines.nth(thoughtAt)).toBeFocused();

    // 2. The agent card: Red's latest decision.
    await cardInspect.click();
    await expect(d).toBeVisible();
    await d.getByRole('tab', { name: 'Answer' }).click();
    await expect(d.getByTestId('decision-raw')).toContainText('"thought"');
    await page.emulateMedia({ colorScheme: 'dark' });
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 700)).catch(() => {});
    await page.waitForFunction(() => (globalThis as unknown as { innerWidth: number }).innerWidth <= 1100, null, { timeout: 2_000 }).catch(() => {});
    await shot(page, 'inspect-drawer-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await d.getByRole('button', { name: 'Close' }).click();
    await expect(d).toBeHidden();
    await expect(cardInspect).toBeFocused();

    // 3. Stop; the report's agent tab gives repaired and skipped replies per 100 decisions, and its timeline has Inspect.
    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 15_000 });
    await expect(report.getByText('Repaired / skipped per 100 decisions')).toBeVisible();
    await expect(report.getByTestId('per-100')).toHaveText('0.0 / 0.0');
    const moment = report.getByRole('button', { name: /^Inspect Red’s decision at/ });
    // Reading a moment on the band sets what Inspect opens, and it stays once the pointer has left the band.
    const band = report.getByTestId('activity');
    await band.scrollIntoViewIfNeeded();
    const box = (await band.boundingBox())!;
    await band.hover({ position: { x: box.width * 0.6, y: box.height / 2 } });
    await expect(report.getByTestId('readout')).toContainText(' in: ');
    await page.mouse.move(0, 0);
    await expect(moment).not.toHaveAccessibleName('Inspect Red’s decision at 0 s');
    // WCAG 2.5.3 Label in Name (Ruling IJ): what it says is what it is called.
    await expect(moment).toHaveAccessibleName((await moment.innerText()).trim());
    await moment.scrollIntoViewIfNeeded();
    await shot(page, 'inspect-report');
    await moment.click();
    await expect(d).toBeVisible();
    await expect(d.getByTestId('decision-when')).toContainText('Day 1');
    await page.keyboard.press('Escape');
    await expect(d).toBeHidden();
    await expect(moment).toBeFocused();

    // 4. The Models screen: a column of repaired and skipped replies per 100 decisions, which fits at 1100 px.
    await page.getByRole('button', { name: 'Models' }).click();
    await expect(page.getByRole('columnheader', { name: 'Repaired / skipped per 100 decisions' })).toBeVisible();
    await expect(page.getByTestId('model-replies').first()).toHaveText('0.0 / 0.0');
    const width = await page.locator('.models__table').evaluate((el) => [el.scrollWidth, el.clientWidth]);
    expect(width[0]).toBeLessThanOrEqual(width[1] + 1);
    await shot(page, 'inspect-models-1100');
  } finally {
    await app.close();
  }
});

// H1 fix round (review half 2, Minor 6): the first turn of a new life was sent its opening just before its observation; the
// inspector shows it, folded away, on that turn alone.
test('H1: the inspector shows a new life opening on the first turn of that life, and on no other', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake explorer/);
    await page.getByLabel('Resets', { exact: true }).selectOption({ label: 'Every few hours' });
    await page.getByLabel('Hours between resets').fill('0.25');                     // a new life at 15 min of the run
    await page.getByLabel('Memory check at the end').uncheck();
    await pressStart(page);
    await expect(page.getByTestId('life')).toContainText('Life 2', { timeout: 90_000 });
    const feed = page.getByTestId('feed');
    // Red's first answered turn of life 2: the earliest of its feed lines' decisions at or after 15 min (900 s).
    const seconds = (label: string): number => {
      const [, h, m, s] = /at (?:(\d+) h)? ?(?:(\d+) min)? ?(?:(\d+) s)?$/.exec(label) ?? [];
      return Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0);
    };
    const buttons = feed.getByRole('button', { name: /^Inspect Red’s decision at / });
    await expect.poll(async () => (await buttons.evaluateAll((bs) => bs.map((b) => (b as unknown as { getAttribute(n: string): string }).getAttribute('aria-label'))))
      .some((l) => seconds(l) >= 900), { timeout: 60_000 }).toBe(true);
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect(bar.getByRole('button', { name: 'Resume' })).toBeVisible();
    // One label per decision: a decision's thought line and its action lines name the same one.
    const labels = [...new Set(await buttons.evaluateAll((bs) => bs.map((b) => (b as unknown as { getAttribute(n: string): string }).getAttribute('aria-label'))))];
    const life2 = labels.filter((l) => seconds(l) >= 900).sort((a, b) => seconds(a) - seconds(b));
    const life1 = labels.filter((l) => seconds(l) < 900);
    await feed.getByRole('button', { name: life2[0], exact: true }).first().click();
    const d = drawer(page);
    await expect(d).toBeVisible();
    const opening = d.getByTestId('decision-opening');
    await expect(opening).toBeVisible();
    await opening.getByText('The new life’s opening, sent just before this').click();
    await expect(opening).toContainText('A NEW LIFE BEGINS');
    await page.keyboard.press('Escape');
    for (const other of [life2[1], life1[0]].filter((l): l is string => !!l)) {
      await feed.getByRole('button', { name: other, exact: true }).first().click();
      await expect(drawer(page)).toBeVisible();
      await expect(drawer(page).getByTestId('decision-opening')).toHaveCount(0);
      await page.keyboard.press('Escape');
    }
  } finally {
    await app.close();
  }
});
