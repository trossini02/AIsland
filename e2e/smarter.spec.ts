import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chooseDemo, launchApp, openExtras, pressStart, shot } from './helpers';

// Task 8.0h (spec §15.3, Ruling FG): the Smarter agents switch, its plain-words panel, its estimate lines and the report tag.
// Stage 2 Task 2.6: thinking back is gone; every agent that can sleep has one end-of-day call per night, whatever the switch says.

test('Smarter agents: the panel explains each part; on, the estimate has its lines, and the run is tagged and compared apart', async () => {
  test.setTimeout(180_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    // The Full island has vitals, so its agents can sleep: the estimate has its "End of the day" line (Task 2.6).
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await chooseDemo(page, /Fake explorer/);
    await page.getByRole('button', { name: 'Add agent' }).click();
    await page.getByLabel('Day length').selectOption({ label: '30 minutes' });

    // On by default in a new run (Task 4.7, Ruling LI P9): day plans and remembering are ticked, and the estimate has its
    // "Remembering" line. The panel says what each part does and what it costs.
    await openExtras(page);
    const panel = page.getByTestId('smarter-panel');
    const toggle = panel.getByRole('checkbox', { name: /^Smarter agents:/ });
    await expect(toggle).toBeChecked();
    await expect(panel).toContainText('On by default.');
    for (const words of ['Day plans:', 'It plans its day in blocks', 'Remembering:', 'reminded of 6 things']) {
      await expect(panel).toContainText(words);
    }
    await expect(panel).not.toContainText(/thinking back/i);
    await expect(panel).toContainText('What it costs: a little more text every turn.');
    await expect(panel).toContainText('Runs with this on are compared separately on the Models screen.');
    const parts = ['Day plans', 'Remembering'].map((p) => panel.getByRole('checkbox', { name: new RegExp(`^${p}:`) }));
    await expect(panel.getByRole('checkbox')).toHaveCount(1 + parts.length);
    for (const p of parts) { await expect(p).toBeEnabled(); await expect(p).toBeChecked(); }
    await expect(page.getByTestId('estimate-remember')).toContainText('Remembering: free');

    // Off: the parts wait for the switch, and the estimate loses its "Remembering" line.
    await toggle.uncheck();
    for (const p of parts) {
      await expect(p).not.toBeChecked();                     // shown unticked while the switch is off (audit P2-28)
      await expect(p).toBeDisabled();
    }
    await expect(page.getByTestId('estimate-remember')).toHaveCount(0);
    await expect(page.getByTestId('estimate-endofday')).toContainText('End of the day: free');   // whatever the switch says
    await panel.scrollIntoViewIfNeeded();
    await shot(page, 'smarter-setup-off');

    // On again: the parts come back ticked, and the estimate gets its "Remembering" line (free for the Demo model).
    await toggle.check();
    for (const p of parts) { await expect(p).toBeEnabled(); await expect(p).toBeChecked(); }
    await expect(page.getByTestId('estimate-remember')).toContainText('Remembering: free');
    await expect(page.getByTestId('estimate-endofday')).toContainText('End of the day: free');
    await parts[1].uncheck();
    await expect(page.getByTestId('estimate-remember')).toHaveCount(0);
    await parts[1].check();
    await expect(page.getByTestId('estimate-remember')).toBeVisible();
    await toggle.focus();
    await panel.scrollIntoViewIfNeeded();
    await shot(page, 'smarter-setup');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'smarter-setup-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    // The live card shows the planned block beside what it does (the explorer makes no plan).
    await pressStart(page);
    await expect(page.getByTestId('agent-plan-agent-1')).toContainText('Plan');
    await expect(page.getByTestId('agent-plan-agent-1')).toContainText('nothing planned right now');
    // Past island midnight (1,200 s of the run), where thinking back used to stop island time.
    await expect(page.getByTestId('clock-label')).toContainText('Day 2', { timeout: 90_000 });
    await shot(page, 'smarter-live');
    // The inspector shows what the latest decision was reminded of, as the model got it.
    await page.getByRole('button', { name: 'Inspect Red’s latest decision' }).click();
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByTestId('decision-remembered').getByRole('listitem').first()).toHaveText(/^Day \d, \d\d:\d\d: /);
    await drawer.getByTestId('decision-remembered').scrollIntoViewIfNeeded();
    await shot(page, 'smarter-inspector');
    await page.keyboard.press('Escape');
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    // The report: the header's tag, and each agent's plans.
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 60_000 });
    const tag = report.getByTestId('smarter-tag');
    await expect(tag.getByRole('listitem')).toHaveText(['Day plans', 'Remembering']);
    const mine = report.getByRole('region', { name: "Red's plans and thoughts" });
    await expect(mine).toContainText('Plans made');
    await expect(mine).not.toContainText('Thoughts page');
    await shot(page, 'smarter-report-header');
    await mine.scrollIntoViewIfNeeded();
    await shot(page, 'smarter-report-agent');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'smarter-report-agent-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    // The log: remembering reached the observations, and nobody thought back.
    const runs = join(userData, 'runs');
    const [id] = readdirSync(runs).filter((d) => !d.startsWith('.'));
    const events = readFileSync(join(runs, id, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as {
      type: string; agentId?: string; observation?: string;
    });
    expect(events.some((e) => e.type === 'decision' && e.observation!.includes('\nYOU REMEMBER:\n'))).toBe(true);
    expect(events.filter((e) => e.type === 'think_back')).toEqual([]);

    // Models: runs with it on and off are compared apart. The screen opens on the newest ended run's setting (Ruling NP),
    // this run's "On", so it shows; "Off" hides it; back on "On", opening the model shows its figures.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Models' }).click();
    const smarterFilter = page.getByRole('group', { name: 'Smarter agents' });
    await expect(smarterFilter.getByRole('radio', { name: 'On' })).toBeChecked();
    await expect(page.getByTestId('model-fake')).toBeVisible();
    await smarterFilter.getByRole('radio', { name: 'Off' }).check();
    await expect(page.getByTestId('model-fake')).toHaveCount(0);
    await smarterFilter.getByRole('radio', { name: 'On' }).check();
    const row = page.getByTestId('model-fake');
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'fake' }).click();
    const figures = page.getByTestId('model-smarter');
    await expect(figures).toContainText('Smarter agents (1 run)');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 700));
    await page.waitForFunction(() => (globalThis as unknown as { innerWidth: number }).innerWidth === 1100);
    await figures.scrollIntoViewIfNeeded();
    await shot(page, 'smarter-models');
    const fits = await page.locator('.models__table').evaluate((t) => t.getBoundingClientRect().right <= t.parentElement!.getBoundingClientRect().right + 1);
    expect(fits).toBe(true);
  } finally {
    await app.close();
  }
});

test('the end of the day: a sleeper\'s feed line says where it lies, and its one call at bedtime is tagged in the inspector', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await chooseDemo(page, /Fake villager/);                  // it goes to bed at 19:00
    await page.getByLabel('Day length').selectOption({ label: '30 minutes' });
    await pressStart(page);

    // Ruling MF: where it lay down, in the owner's feed, in plain words with no id (fix round 1, minor 5).
    const feed = page.getByTestId('feed');
    const lay = feed.locator('.feed__item[data-kind="action"]').filter({ has: page.locator('[data-tool="sleep"]') })
      .filter({ hasText: /sleeps: (in their own bed|in a bed( at the [^.#]+| in [^.#]+'s home)?|on [^.#]+ \(rest \d+% of a bed\))\./ });
    await expect(lay).toHaveCount(1, { timeout: 60_000 });
    await expect(lay).toContainText('Red sleeps:');
    await expect(lay).not.toContainText('#');
    // Its end-of-day decision (asked as it lay down): the Demo model's thought for it is "Time to rest.", and that line's
    // Inspect opens that very decision (Ruling IE), which the inspector tags. (Its "latest decision" changes as soon as
    // something wakes it, so the feed line is the steady way in.)
    const evening = feed.locator('.feed__item[data-kind="thought"]').filter({ hasText: 'Time to rest.' }).first();
    await expect(evening).toBeVisible({ timeout: 30_000 });
    await evening.getByRole('button', { name: /^Inspect Red’s decision at / }).click();
    const drawer = page.getByRole('dialog');
    await expect(drawer.getByTestId('decision-endofday')).toHaveText('End of the day');
    await expect(drawer.locator('.decision__text').first()).toContainText('END OF THE DAY: You are lying down to sleep.');
    await expect(drawer.locator('.decision__text').first()).not.toContainText('Busy: sleeping');   // Ruling ML
    await shot(page, 'end-of-day-inspector');
    await page.keyboard.press('Escape');
    await shot(page, 'end-of-day-feed');
  } finally {
    await app.close();
  }
});
