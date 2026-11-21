import { test, expect, type Page } from '@playwright/test';
import { readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { chooseDemo, launchApp, pressStart, recordClocks, shot } from './helpers';

// Task 8.0j (spec §16.3-§16.4, Rulings GL, GM, IP, IQ): run again with or without a change, and compare any two runs.

/** A prompt of a few paragraphs, the worst case for "What changed"; the change deletes one word pair from its first line. */
const LONG = `Be kind and calm.\n\nYou live here with the others. ${'Share what you find, ask before you take, and talk often. '.repeat(5).trim()}`;
const CHANGED = LONG.replace('kind and ', '');

const stop = async (page: Page): Promise<void> => {
  await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
  await expect(page.getByTestId('report')).toBeVisible({ timeout: 60_000 });
};

/** Colour changes take 150 ms and new notes fade in over 180 ms: each shot waits for them, so it shows the settled look (review M5). */
const SETTLE_MS = 400;
const shots = async (page: Page, name: string): Promise<void> => {
  await page.waitForTimeout(SETTLE_MS);
  await shot(page, name);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.waitForTimeout(SETTLE_MS);
  await shot(page, `${name}-dark`);
  await page.emulateMedia({ colorScheme: 'light' });
};

test('run again with a change, the pair\'s "Compared with", and comparing two unrelated runs from the run list', async () => {
  test.setTimeout(300_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    // A Demo run with a goal and a life every 15 minutes of the run.
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByLabel('Run name').fill('Kind island');
    await chooseDemo(page, /Fake explorer/);
    const prompt = page.getByTestId('setup-agent-agent-1').getByLabel('Personal prompt');
    await prompt.fill(LONG);
    await page.getByLabel('Resets', { exact: true }).selectOption({ label: 'Every few hours' });
    await page.getByLabel('Hours between resets').fill('0.25');
    await page.getByLabel('Memory check at the end').uncheck();
    const goal = page.getByTestId('goal-section');
    await goal.getByRole('radio', { name: /^Everyone together at a place/ }).check();
    await goal.getByLabel('Where they meet').selectOption('meadow');
    await pressStart(page);
    await expect(page.getByTestId('life')).toContainText('Life 2', { timeout: 60_000 });
    await stop(page);

    // Its report: "Run again unchanged" asks first, with the cost; "Run again with a change" opens New run filled in.
    let report = page.getByTestId('report');
    const experiments = report.getByRole('region', { name: 'Experiments' });
    await expect(report.getByTestId('compared-with')).toHaveCount(0);           // a run made afresh has no pair yet
    await experiments.getByRole('button', { name: 'Run again unchanged' }).click();
    const ask = page.getByRole('dialog', { name: 'Run it again unchanged?' });
    await expect(ask.getByTestId('estimate')).toContainText('Free');                 // the figure, said once (audit P2-2)
    await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await shot(page, 'experiment-unchanged-dialog');
    await ask.getByRole('button', { name: 'Cancel' }).click();
    await expect(ask).toHaveCount(0);
    await experiments.scrollIntoViewIfNeeded();
    await shots(page, 'experiment-report-first');

    await experiments.getByRole('button', { name: 'Run again with a change' }).click();
    await expect(page.getByTestId('based-on')).toContainText('Based on Kind island');
    await expect(prompt).toHaveValue(LONG);
    await expect(page.getByLabel('Hours between resets')).toHaveValue('0.25');
    await expect(goal.getByLabel('Where they meet')).toHaveValue('meadow');
    await prompt.fill(CHANGED);                                                   // two words deleted: the one change
    await page.getByRole('heading', { name: 'New run' }).scrollIntoViewIfNeeded();
    await shots(page, 'experiment-new-run');
    await pressStart(page);
    await expect(page.getByTestId('life')).toContainText('Life 2', { timeout: 60_000 });
    await stop(page);

    // The pair: the same island seed, linked and marked changed; the second report opens with the comparison.
    const runs = join(userData, 'runs');
    const [firstId, secondId] = readdirSync(runs).filter((d) => !d.startsWith('.')).sort();
    const configOf = (id: string) => JSON.parse(readFileSync(join(runs, id, 'config.json'), 'utf8')) as { world: { seed: number }; parent: unknown };
    expect(configOf(secondId).world.seed).toBe(configOf(firstId).world.seed);
    expect(configOf(secondId).parent).toEqual({ runId: firstId, changed: true });
    expect(configOf(firstId).parent).toBeNull();

    report = page.getByTestId('report');
    const compared = report.getByRole('region', { name: 'Compared with Kind island' });
    await expect(compared).toContainText('with a change');
    const diffs = compared.getByTestId('differences');
    await expect(diffs.getByRole('row')).toHaveCount(2);                        // the head and the one change
    await expect(diffs.getByRole('row', { name: /Red's prompt/ })).toContainText('"Be kind and calm.');
    await expect(diffs.getByRole('row', { name: /Red's prompt/ })).toContainText('"Be calm.');
    await expect(compared.getByTestId('careful')).toHaveCount(0);              // one difference: no warning
    await expect(compared.getByTestId('goal-a')).toContainText(/Reached in \d+ of \d+ li(fe|ves) \(\d+%\)/);
    await expect(compared.getByTestId('goal-b')).toContainText(/Reached in \d+ of \d+ li(fe|ves) \(\d+%\)/);
    await expect(compared.getByTestId('chance')).toContainText(/A difference this large (could well appear even|would be unlikely) if the change had no effect \(p [=<] [\d.]+\)/);
    await expect(compared.getByTestId('chance')).toContainText('Few lives prove little. Decide before you start how many lives each run needs (20 or more)');
    await expect(compared.getByTestId('chance-linked')).toContainText('lives in one run are linked here');
    await expect(compared.getByTestId('compare-rates')).toContainText('fake');
    await expect(report.getByTestId('pairs')).toContainText('with a change');
    await compared.scrollIntoViewIfNeeded();
    await shots(page, 'experiment-compared-with');
    await compared.getByTestId('compare-rates').scrollIntoViewIfNeeded();
    await shots(page, 'experiment-compared-rates');

    // An unrelated run: another island, no goal, no resets.
    await page.getByRole('button', { name: 'Back to runs' }).click();
    await page.getByRole('button', { name: 'New run' }).first().click();
    await expect(page.getByTestId('based-on')).toHaveCount(0);                // a fresh setup is based on nothing
    await page.getByRole('radio', { name: /^Classic/ }).check();
    await page.getByLabel('Run name').fill('Other island');
    await chooseDemo(page, /Fake explorer/);
    await page.getByLabel('Memory check at the end').uncheck();
    // Right after Start the island clock is at the start of its first morning, 08:0x. Read from what the run pushed from the
    // moment Start was pressed (Task 8.1, Ruling KD style), not from the screen, which a busy machine can show late.
    const clocks = await recordClocks(page);
    await pressStart(page);
    await expect.poll(async () => (await clocks())[0] ?? null, { timeout: 30_000 }).toMatch(/^Day 1, 08:0\d$/);
    await stop(page);
    // Its report offers the other two ended runs under "Compare with…".
    const pick = page.getByTestId('report').getByRole('region', { name: 'Experiments' }).getByLabel('Compare with…');
    await expect(pick.locator('option')).toHaveText(['Choose a run…', /^Kind island · Started/, /^Kind island · Started/]);

    // The run list: tick two unrelated runs (the first and this one) and press Compare.
    await page.getByRole('button', { name: 'Back to runs' }).click();
    const hint = page.getByTestId('compare-hint');
    const compare = page.getByRole('button', { name: 'Compare', exact: true });
    await expect(hint).toHaveText('Tick two finished or stopped runs to compare them.');
    await expect(compare).toBeDisabled();
    await page.getByRole('checkbox', { name: /^Compare Other island/ }).check();
    await expect(hint).toHaveText('Tick one more run to compare.');
    await page.getByRole('checkbox', { name: /^Compare Kind island/ }).last().check();     // the oldest row: the first run
    await expect(hint).toHaveText('Two runs ticked.');
    await shots(page, 'experiment-runs-ticked');
    // At the window's smallest width (1100 px) the table with its tick column still fits, with no sideways scroll.
    const size = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize());
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 700));
    await expect.poll(() => page.locator('html').evaluate((h) => h.clientWidth)).toBe(1100);
    expect(await page.locator('table.runs').evaluate((t) => t.getBoundingClientRect().right <= t.ownerDocument.documentElement.clientWidth)).toBe(true);
    await shot(page, 'experiment-runs-1100');
    await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), size);
    await compare.click();

    const screen = page.getByTestId('compare-screen');
    await expect(screen.getByTestId('compare-run-a')).toContainText('Kind island');
    await expect(screen.getByTestId('compare-run-b')).toContainText('Other island');
    await expect(screen.getByTestId('careful')).toHaveText('These runs differ in more than one way, so read the comparison with care.');
    const island = screen.getByTestId('differences').getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Island', exact: true }) });
    await expect(island).toContainText('Full island');
    await expect(island).toContainText('Classic island');
    await expect(screen.getByTestId('chance')).toContainText("These runs had different goals, so their success rates can't be tested against each other.");
    // Task 8.5: no test ran, so the reason is a plain note, with no "Could it be chance?" head.
    await expect(screen.getByTestId('chance').getByRole('heading')).toHaveCount(0);
    await expect(screen.getByTestId('goal-b')).toContainText('No goal');
    await shots(page, 'experiment-compare-screen');
    await screen.getByRole('button', { name: /Show all \d+ differences/ }).click();
    await expect(screen.getByRole('button', { name: 'Show fewer' })).toBeFocused();
    await screen.getByTestId('compare-run-a').getByRole('button', { name: 'Report of A' }).click();
    await expect(page.getByTestId('report').getByRole('heading', { level: 2 })).toHaveText('Kind island');

    // The first run of the pair is deleted: the second's report says so, and lists no pair.
    rmSync(join(runs, firstId), { recursive: true, force: true });
    await page.getByRole('button', { name: 'Back to runs' }).click();
    // The owner's own runs; the example run (U-C2) has its own tick box in its own group.
    await expect(page.locator('table.runs > tbody:not(.runs__example)').getByRole('checkbox', { name: /^Compare / })).toHaveCount(2);
    await page.getByRole('row', { name: /Kind island/ }).getByRole('button', { name: 'Report' }).click();
    const orphan = page.getByTestId('report').getByRole('region', { name: 'Compared with the first run' });
    await expect(orphan).toHaveText(/The first run was deleted\.$/);
    await expect(page.getByTestId('report').getByTestId('pairs')).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('"Your own goal" in a pair: no chance test until the lives are ticked, and "Compared with" follows each tick (Ruling JX)', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByLabel('Run name').fill('Own island');
    await chooseDemo(page, /Fake explorer/);
    await page.getByLabel('Resets', { exact: true }).selectOption({ label: 'Every few hours' });
    await page.getByLabel('Hours between resets').fill('0.25');
    await page.getByLabel('Memory check at the end').uncheck();
    const goal = page.getByTestId('goal-section');
    await goal.getByRole('radio', { name: /^Your own goal/ }).check();
    await goal.getByLabel('Your goal').fill('Be kind to each other.');
    await pressStart(page);
    await expect(page.getByTestId('life')).toContainText('Life 2', { timeout: 60_000 });
    await stop(page);
    let report = page.getByTestId('report');
    await report.getByRole('region', { name: 'Lives' }).getByRole('radio', { name: 'Reached in Life 1', exact: true }).check();
    await expect(report.getByTestId('goal-rate')).toHaveText('Reached in 1 of 1 life (100%)');

    // "Run again unchanged": the estimate, Start, and the same setup runs at once.
    await report.getByRole('region', { name: 'Experiments' }).getByRole('button', { name: 'Run again unchanged' }).click();
    await page.getByRole('dialog', { name: 'Run it again unchanged?' }).getByRole('button', { name: 'Start' }).click();
    await expect(page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('life')).toContainText('Life 2', { timeout: 60_000 });
    await stop(page);

    // Just ended, nothing ticked: B's lives are unknown, so there is no p, and the panel says where to tick.
    report = page.getByTestId('report');
    const compared = report.getByRole('region', { name: 'Compared with Own island' });
    await expect(compared).toContainText('unchanged, so any difference between them is chance.');
    await expect(compared.getByTestId('differences-none')).toBeVisible();
    await expect(compared.getByTestId('goal-b')).toContainText('No life is ticked yet.');
    await expect(compared.getByTestId('goal-b-unticked')).toHaveText('1 life not ticked yet.');          // Life 2 was cut short (Line A2)
    await expect(compared.getByTestId('chance')).toContainText("B has no life ticked yet, so there's nothing to test. Tick its lives in its report.");
    await expect(compared.getByTestId('chance')).not.toContainText('p =');
    await compared.scrollIntoViewIfNeeded();
    await shots(page, 'experiment-own-unticked');

    // A tick in this report's Lives: the Goal section and the panel agree at once, and the test runs.
    await report.getByRole('region', { name: 'Lives' }).getByRole('radio', { name: 'Not reached in Life 1' }).check();
    await expect(report.getByTestId('goal-rate')).toHaveText('Reached in 0 of 1 life (0%)');
    await expect(compared.getByTestId('goal-b')).toContainText('Reached in 0 of 1 life (0%)');
    await expect(compared.getByTestId('goal-b-unticked')).toHaveCount(0);
    await expect(compared.getByTestId('chance')).toContainText('Both runs had the same setup, so this difference comes from chance alone (p = 1): it shows how far results can move between runs.');
    await expect(report.getByTestId('pairs')).toContainText('unchanged');
    await compared.scrollIntoViewIfNeeded();
    await shots(page, 'experiment-own-ticked');

    // A setup being made in New run isn't dropped without a word (review M7): "Run again with a change" asks first.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Runs' }).click();
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByLabel('Run name').fill('Half made');
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Runs' }).click();
    await page.getByRole('row', { name: /Own island/ }).first().getByRole('button', { name: 'Report' }).click();
    const again = page.getByTestId('report').getByRole('region', { name: 'Experiments' }).getByRole('button', { name: 'Run again with a change' });
    await again.click();
    const replace = page.getByRole('dialog', { name: 'Replace the setup you were making?' });
    await expect(replace.getByRole('button', { name: 'Keep mine' })).toBeFocused();
    await replace.getByRole('button', { name: 'Keep mine' }).click();
    await expect(replace).toHaveCount(0);
    await again.click();
    await replace.getByRole('button', { name: 'Replace it' }).click();
    await expect(page.getByTestId('based-on')).toContainText('Based on Own island');
    await expect(page.getByLabel('Run name')).toHaveValue('Own island');
  } finally {
    await app.close();
  }
});
