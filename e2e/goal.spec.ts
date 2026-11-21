import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chooseDemo, islandMinutes, launchApp, pressStart, shot } from './helpers';

// Task 8.0i (spec §16.1-§16.2, Rulings GJ, GK): a shared goal checked per life, and one prompt for every agent.

// Ruling NT (Task 4.12): the reset period on the island clock, as the lives paragraph says it (0.25 h of a 60-minute day).
const PARAGRAPH = 'Your shared goal: everyone together at the meadow. You are all working on it together. The island starts again every 6 island hours, and the goal starts again with it.';

test('a shared goal: "Use for every agent", the Goal section, a Demo run with resets, and "Reached in X of Y lives"', async () => {
  test.setTimeout(240_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake explorer/);
    await page.getByRole('button', { name: 'Add agent' }).click();

    // "Use for every agent" copies Red's prompt to Blue, and can be undone.
    const red = page.getByTestId('setup-agent-agent-1');
    const blue = page.getByTestId('setup-agent-agent-2');
    await red.getByLabel('Personal prompt').fill('kind');
    await expect(page.getByTestId('same-prompt')).toHaveCount(0);
    await red.getByRole('button', { name: 'Use for every agent' }).click();
    await expect(blue.getByLabel('Personal prompt')).toHaveValue('kind');
    await expect(page.getByTestId('same-prompt')).toHaveText('Same prompt for every agent');
    await expect(red.getByRole('status')).toContainText('Every agent now has this prompt.');
    await shot(page, 'goal-prompt-copy');
    await red.getByRole('button', { name: 'Undo' }).click();
    await expect(red.getByRole('button', { name: 'Use for every agent' })).toBeFocused();
    await expect(blue.getByLabel('Personal prompt')).toHaveValue('');
    await expect(red.getByRole('button', { name: 'Undo' })).toHaveCount(0);
    await red.getByRole('button', { name: 'Use for every agent' }).click();
    await expect(blue.getByLabel('Personal prompt')).toHaveValue('kind');

    // Resets every 15 minutes of the run, so a few lives come quickly.
    await page.getByLabel('Resets', { exact: true }).selectOption({ label: 'Every few hours' });
    await page.getByLabel('Hours between resets').fill('0.25');
    await page.getByLabel('Memory check at the end').uncheck();

    // The Goal section: off by default; a goal the run can't support is greyed with its reason; the meadow for everyone.
    const section = page.getByTestId('goal-section');
    const goals = section.getByRole('radiogroup', { name: 'Shared goal' });
    await expect(goals.getByRole('radio', { name: /^No goal/ })).toBeChecked();
    await page.getByRole('radio', { name: /^Classic/ }).check();
    await expect(goals.getByRole('radio', { name: 'Gather N coins between you' })).toBeDisabled();
    await expect(goals.getByRole('radio', { name: 'Gather N coins between you' })).toHaveAccessibleDescription('Needs money.');
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await goals.getByRole('radio', { name: /^Everyone together at a place/ }).check();
    // Ruling JS: where they all start each life (the house and the garden here) is no try at all.
    await expect(section.getByLabel('Where they meet').locator('option', { hasText: 'house (they start here)' })).toBeDisabled();
    await section.getByLabel('Where they meet').selectOption('meadow');
    await expect(section.getByTestId('goal-paragraph')).toHaveText(`“${PARAGRAPH}”`);
    await expect(page.getByTestId('summary-goal')).toContainText('everyone together at the meadow');
    await section.scrollIntoViewIfNeeded();
    await shot(page, 'goal-setup');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'goal-setup-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    // The live run: the Demo walks to the meadow; the feed says when a life reached it.
    await pressStart(page);
    await expect(page.getByTestId('live-goal')).toBeVisible();
    await page.getByTestId('live-goal-text').focus();
    await expect(page.getByRole('tooltip')).toHaveText('everyone together at the meadow');
    await page.keyboard.press('Escape');
    const reachedLine = page.getByTestId('feed').getByText(/^Goal reached: everyone together at the meadow \(.+ into this life\)\.$/).first();
    await expect(reachedLine).toBeVisible({ timeout: 60_000 });
    await reachedLine.scrollIntoViewIfNeeded();
    await shot(page, 'goal-feed');
    await expect(page.getByTestId('life')).toContainText('Life 3', { timeout: 90_000 });
    await shot(page, 'goal-live');
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    // The log: every agent got the same paragraph; the lives reached and counted.
    const runs = join(userData, 'runs');
    const [id] = readdirSync(runs).filter((d) => !d.startsWith('.'));
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 60_000 });
    const events = readFileSync(join(runs, id, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as {
      type: string; agentId?: string; system?: string; life?: number; action?: string;
    });
    const prompts = events.filter((e) => e.type === 'prompt');
    const lives = 1 + events.filter((e) => e.type === 'life_started').length;
    // Task 4.7 (R-OF1): each life has its own prompt, which names it, logged at its start for each agent (Ruling HV).
    expect(prompts.map((e) => e.agentId)).toEqual(Array.from({ length: lives }, () => ['agent-1', 'agent-2']).flat());
    prompts.forEach((p, i) => expect(p.system!).toContain(`You are now in life ${Math.floor(i / 2) + 1}.`));
    for (const p of prompts) expect(p.system!.split('\n\n')).toContain(PARAGRAPH);
    // Line A2: the stopped run's last life is cut short, so it is left out, reached or not.
    const reached = new Set(events.filter((e) => e.type === 'goal' && e.action === 'reached' && e.life! < lives).map((e) => e.life));
    expect(reached.size).toBeGreaterThan(0);
    const counted = lives - 1;
    const goal = report.getByRole('region', { name: 'Goal' });
    await expect(goal).toContainText(`Reached in ${reached.size} of ${counted} ${counted === 1 ? 'life' : 'lives'}`);
    await expect(goal.getByTestId('goal-strip').getByRole('listitem')).toHaveCount(lives);
    await expect(report.getByTestId('agent-goal')).toContainText(PARAGRAPH);
    await goal.scrollIntoViewIfNeeded();
    await shot(page, 'goal-report');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'goal-report-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    const livesSection = report.getByRole('region', { name: 'Lives' });
    for (const n of reached) await expect(livesSection.getByTestId(`life-goal-${n}`)).toContainText('reached');
    await livesSection.scrollIntoViewIfNeeded();
    await shot(page, 'goal-report-lives');

    // Models: runs with a goal are compared only with runs with the same goal.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Models' }).click();
    await expect(page.getByTestId('model-fake')).toHaveCount(0);
    await page.getByLabel('Shared goal').selectOption({ label: 'Everyone together at the meadow' });
    const row = page.getByTestId('model-fake');
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'fake' }).click();
    await expect(page.getByTestId('model-goal')).toContainText(`Reached in ${reached.size} of ${counted} ${counted === 1 ? 'life' : 'lives'}`);
    await shot(page, 'goal-models');
  } finally {
    await app.close();
  }
});

test('"Your own goal": the owner ticks each life in the report, here with one life and then under Lives', async () => {
  test.setTimeout(240_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  const setUp = async (resets: boolean): Promise<void> => {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake explorer/);
    await page.getByLabel('Memory check at the end').uncheck();
    if (resets) {
      await page.getByLabel('Resets', { exact: true }).selectOption({ label: 'Every few hours' });
      await page.getByLabel('Hours between resets').fill('0.25');
    }
    const section = page.getByTestId('goal-section');
    await section.getByRole('radio', { name: /^Your own goal/ }).check();
    await section.getByLabel('Your goal').fill('Be kind to each other.');
    await expect(section.getByTestId('goal-paragraph')).toContainText('“Your shared goal: Be kind to each other. You are all working on it together.');
    await pressStart(page);
    await expect(page.getByTestId('live-goal')).toHaveText('You judge it in the report');
  };
  const stop = async (): Promise<void> => {
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    await expect(page.getByTestId('report')).toBeVisible({ timeout: 60_000 });
  };
  try {
    // One life (no resets): the tick is in the Goal section, as there is no Lives section.
    await setUp(false);
    // At least ten island minutes into the life before stopping. Any time from 08:10 on (Task 8.1, Ruling KD style): a busy
    // machine's clock can jump past the 08:1x window in one push (08:06 to 08:30 was seen).
    await expect.poll(async () => islandMinutes(await page.getByTestId('clock-label').textContent()), { timeout: 30_000 })
      .toBeGreaterThanOrEqual(8 * 60 + 10);
    await stop();
    const goal = page.getByTestId('report').getByRole('region', { name: 'Goal' });
    // Line A2: the stop cut the only life short, so it isn't a full try and is never counted, ticked or not; neither choice
    // is made yet, and the tick's help says it won't count.
    await expect(goal.getByTestId('goal-rate')).toHaveText('No life is counted.');
    await expect(goal.getByTestId('goal-unticked')).toHaveCount(0);
    await expect(goal).toContainText('The only life was cut short by Stop, so it isn’t counted, ticked or not.');
    await expect(goal).toContainText('This life was cut short by Stop, so it isn’t counted, whatever you tick.');
    await expect(goal.getByRole('radio', { name: 'Reached in Life 1', exact: true })).not.toBeChecked();
    await expect(goal.getByRole('radio', { name: 'Not reached in Life 1' })).not.toBeChecked();
    await goal.getByRole('radio', { name: 'Reached in Life 1', exact: true }).check();
    await expect(goal.getByRole('radio', { name: 'Reached in Life 1', exact: true })).toBeChecked();
    await expect(goal.getByTestId('goal-rate')).toHaveText('No life is counted.');
    await shot(page, 'goal-own');
    await goal.getByRole('radio', { name: 'Not reached in Life 1' }).check();
    await expect(goal.getByTestId('goal-rate')).toHaveText('No life is counted.');

    // With resets: each life is ticked under Lives; the life the stop cut short never counts (Line A2).
    await page.getByRole('button', { name: 'Back to runs' }).click();
    await setUp(true);
    await expect(page.getByTestId('life')).toContainText('Life 2', { timeout: 60_000 });
    await stop();
    const report = page.getByTestId('report');
    const lives = report.getByRole('region', { name: 'Lives' });
    await expect(report.getByTestId('goal-unticked')).toHaveText('1 life not ticked yet.');
    await lives.getByRole('radio', { name: 'Reached in Life 1', exact: true }).check();
    await expect(report.getByTestId('goal-rate')).toHaveText('Reached in 1 of 1 life (100%)');
    await expect(report.getByTestId('goal-unticked')).toHaveCount(0);
    await lives.getByRole('radio', { name: 'Reached in Life 2', exact: true }).check();
    await expect(report.getByTestId('goal-rate')).toHaveText('Reached in 1 of 1 life (100%)');
    await lives.getByRole('radio', { name: 'Not reached in Life 1' }).check();
    await expect(report.getByTestId('goal-rate')).toHaveText('Reached in 0 of 1 life (0%)');
    await lives.scrollIntoViewIfNeeded();
    await shot(page, 'goal-own-lives');
  } finally {
    await app.close();
  }
});
