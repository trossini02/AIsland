import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { launchApp } from './helpers';

const shot = async (page: Page, name: string, fullPage = false): Promise<void> => {
  mkdirSync('test-results', { recursive: true });
  writeFileSync(`test-results/${name}.png`, await page.screenshot({ fullPage }));
};

test('Stage 2: three Demo agents live through a reset, and the report shows them together and life by life', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByLabel('Provider').selectOption({ label: 'Demo' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: /Fake explorer/ }).click();
    // A new agent starts on the model of the agent before it.
    await page.getByRole('button', { name: 'Add agent' }).click();
    await page.getByRole('button', { name: 'Add agent' }).click();
    await expect(page.getByTestId('setup-agent-agent-3').getByLabel('Model')).toHaveValue('Fake explorer');
    await page.getByLabel('Resets', { exact: true }).selectOption({ label: 'Every few hours' });
    await page.getByLabel('Hours between resets').fill('0.25');
    await expect(page.getByLabel('Changes to the island')).toBeVisible();
    await expect(page.getByLabel('Belongings')).toBeVisible();
    await page.getByRole('button', { name: 'Start' }).click();

    const cards = page.getByTestId('live-agents').getByRole('button', { name: /^Follow / });   // each card's toggle (its Inspect is apart)
    await expect(cards).toHaveCount(3);
    for (const id of ['agent-1', 'agent-2', 'agent-3']) await expect(page.getByTestId(`agent-card-${id}`)).toBeVisible();
    const bar = page.getByTestId('live-topbar');
    await expect(bar).toContainText('Life 1 · 0 resets');
    await expect(bar.getByTestId('next-reset')).toHaveText(/^Next at Day 1, \d\d:\d\d$/);

    // The notice board is read-only for the owner, beside the feed.
    await page.getByRole('tab', { name: 'Notice board' }).click();
    await expect(page.getByTestId('notice-board')).toBeVisible();
    await page.getByRole('tab', { name: 'Observation log' }).click();
    await expect(page.getByTestId('feed').getByRole('listitem').first()).toBeVisible({ timeout: 15_000 });
    await shot(page, 'stage2-live');

    await expect(bar).toContainText('Life 2', { timeout: 60_000 });
    await expect(bar).toContainText('1 reset');
    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 15_000 });
    for (const name of ['Red', 'Blue', 'Green']) await expect(report.getByRole('tab', { name: new RegExp(`^${name} · `) })).toBeVisible();
    await expect(report.getByRole('tab')).toHaveCount(3);
    const pairs = report.getByRole('table', { name: 'Between agents' });
    await expect(pairs.locator('tbody tr')).toHaveCount(3);
    const lives = report.getByRole('region', { name: 'Lives' });
    await expect(lives.getByRole('heading', { name: /^Life 1/ })).toBeVisible();
    await expect(lives.getByRole('heading', { name: /^Life 2/ })).toBeVisible();
    await expect(lives).toContainText('Red:');
    await pairs.scrollIntoViewIfNeeded();
    await shot(page, 'stage2-report-pairs');
    await lives.scrollIntoViewIfNeeded();
    await shot(page, 'stage2-report-lives');
  } finally {
    await app.close();
  }
});

test('Stage 2 setup: up to ten agents (Task 3.11), a key hint for each provider, memory and Talk settings', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    const add = page.getByRole('button', { name: 'Add agent' });
    for (let i = 0; i < 9; i++) await add.click();
    await expect(page.getByTestId(/^setup-agent-/)).toHaveCount(10);
    await expect(add).toBeDisabled();
    await expect(page.getByText('Up to 10 agents.')).toBeVisible();
    await shot(page, 'stage2-setup-ten', true);

    // Hours of the run, not of the island clock.
    await expect(page.getByTestId('time-help')).toContainText('not times on the island clock');

    // An agent with a personal prompt the owner wrote asks before it goes; one without just goes.
    const purple = page.getByTestId('setup-agent-agent-5');
    await purple.getByLabel('Personal prompt').fill('You love boats.');
    await purple.getByRole('button', { name: 'Remove Purple' }).click();
    const ask = page.getByRole('dialog', { name: 'Remove Purple?' });
    await ask.getByRole('button', { name: 'Keep' }).click();
    await expect(page.getByTestId(/^setup-agent-/)).toHaveCount(10);
    await purple.getByRole('button', { name: 'Remove Purple' }).click();
    await page.getByRole('dialog', { name: 'Remove Purple?' }).getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByTestId(/^setup-agent-/)).toHaveCount(9);
    await page.getByTestId('setup-agent-agent-4').getByRole('button', { name: 'Remove Yellow' }).click();
    await expect(page.getByTestId(/^setup-agent-/)).toHaveCount(8);
    await page.getByRole('button', { name: 'Add agent' }).click();
    await expect(add).toBeEnabled();

    // A provider with no saved key says so, and Start names the agent.
    const red = page.getByTestId('setup-agent-agent-1');
    await red.getByLabel('Provider').selectOption({ label: 'Anthropic' });
    await expect(red).toContainText('Add your Anthropic key in Settings');
    await expect(red.getByRole('button', { name: 'Open Settings' })).toBeVisible();
    await expect(page.getByTestId('start-problems')).toContainText('Red needs an Anthropic key. Add it in Settings.');

    // The memory setting reads "At each reset: Keeps notebook / Starts from scratch".
    const memory = red.getByRole('radiogroup', { name: 'At each reset' });
    await expect(memory.getByRole('radio', { name: /^Keeps notebook/ })).toBeChecked();
    await memory.getByRole('radio', { name: /^Starts from scratch/ }).check();
    await expect(memory.getByRole('radio', { name: /^Starts from scratch/ })).toBeChecked();

    await page.getByRole('radio', { name: /^Custom/ }).check();
    const talk = page.getByRole('group', { name: 'Abilities', exact: true }).getByLabel('Agents can talk');   // not "… to you" (Task 7.9)
    await expect(talk).toBeChecked();
    await talk.uncheck();
    await expect(talk).not.toBeChecked();

    // The setup is still there after a trip to Settings.
    await red.getByRole('button', { name: 'Open Settings' }).click();
    await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
    await page.getByRole('button', { name: 'Runs' }).click();
    await page.getByRole('button', { name: 'New run' }).first().click();
    await expect(page.getByTestId(/^setup-agent-/)).toHaveCount(9);
  } finally {
    await app.close();
  }
});

test('Settings: Anthropic and OpenAI keys, and the OpenAI price table', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();   // not the welcome's Open Settings (Task 8.1)
    for (const [label, id] of [['Anthropic key', 'anthropic'], ['OpenAI key', 'openai']] as const) {
      const key = page.getByLabel(label);
      await expect(key).toHaveAttribute('type', 'password');
      await expect(page.getByTestId(`${id}-status`)).toHaveText('Not set');
      await key.fill('sk-test-456');
      await key.press('Enter');
      await expect(page.getByTestId(`${id}-status`)).toHaveText('Saved');
      await expect(key).toHaveValue('');
    }

    await page.getByText('Edit the price table').click();
    const input = page.getByLabel('gpt-5 input price');
    await input.fill('-1');
    await page.getByRole('button', { name: 'Save prices' }).click();
    await expect(page.getByTestId('prices-note')).toHaveText('The prices for gpt-5 must be numbers that are 0 or more.');
    await input.fill('2');
    await page.getByRole('button', { name: 'Save prices' }).click();
    await expect(page.getByTestId('prices-note')).toHaveText('Prices saved.');

    await page.getByRole('button', { name: 'Runs' }).click();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();   // not the welcome's Open Settings (Task 8.1)
    await page.getByText('Edit the price table').click();
    await expect(page.getByLabel('gpt-5 input price')).toHaveValue('2');
    await expect(page.getByTestId('anthropic-status')).toHaveText('Saved');
  } finally {
    await app.close();
  }
});
