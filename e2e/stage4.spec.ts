import { test, expect, type Page } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { BIG_START_MS, chooseDemo, launchApp, openExtras, pressStart, shot, watch } from './helpers';

type LiveGlobals = { __aislandWorldReady?: boolean; __aislandWorldLoadMs?: number; __aislandFps?: number };
const IDS: Record<string, string> = { Red: 'agent-1', Blue: 'agent-2', Green: 'agent-3' };

/** New run on the Big island with `agents` Demo society agents. */
async function bigSocietySetup(page: Page, agents: number): Promise<void> {
  await page.getByRole('button', { name: 'New run' }).first().click();
  await page.getByRole('radio', { name: /^Big island/ }).check();
  await chooseDemo(page, /Fake society/);
  for (let i = 1; i < agents; i++) await page.getByRole('button', { name: 'Add agent' }).click();
  await openExtras(page);                                   // the rules fold under the agents (audit P1-1a)
}

/** Waits for the live view to finish loading the island; returns how long that took (ms, from the live screen opening). */
async function worldLoaded(page: Page): Promise<number> {
  await page.waitForFunction(() => (globalThis as unknown as LiveGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
  return page.evaluate(() => (globalThis as unknown as LiveGlobals).__aislandWorldLoadMs ?? Infinity);
}

test('Stage 4: a police run on the Big island, a theft in the feed, the Behaviour section and the Models screen', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await bigSocietySetup(page, 3);

    // The law: police, with Blue as the officer; all four acts are against the law by default.
    const law = page.getByRole('group', { name: 'Law', exact: true });
    await expect(law.getByRole('radio', { name: 'Laws only: crimes are tracked, nothing happens' })).toBeChecked();
    await law.getByRole('radio', { name: 'Police: pick the officer' }).check();
    await law.getByLabel('Police officer').selectOption({ label: 'Blue' });
    for (const name of ["Taking others' things (theft)", 'Hurting others (violence)', 'Fire and breaking things (arson and vandalism)', "Entering homes uninvited while the owner's out (trespassing)"]) {
      await expect(law.getByRole('checkbox', { name })).toBeChecked();
    }
    await expect(law).toContainText("Anything switched off is allowed. Agents can still do it and it's still recorded, but it isn't a crime.");
    await shot(page, 'stage4-setup', true);

    const started = Date.now();
    await pressStart(page, BIG_START_MS);
    // The theft, the arrest and the release are watched for from the moment the live screen opens (Ruling KD).
    const feed = page.getByTestId('feed');
    const crime = watch(feed.locator('[data-kind="crime"]').filter({ hasText: 'committed a crime: theft' }));
    const jailed = watch(page.getByTestId('live-agents').getByText(/^In jail until Day \d+, \d\d:\d\d$/));
    const released = watch(feed.getByText('was let out of jail.'));
    const loadMs = await worldLoaded(page);
    const sinceStart = Date.now() - started;
    expect(loadMs).toBeLessThan(10_000);
    await page.waitForTimeout(3000);
    const fps = await page.evaluate(() => (globalThis as unknown as LiveGlobals).__aislandFps ?? 0);
    console.log(`Big island live view: loaded in ${Math.round(loadMs)} ms (${sinceStart} ms after Start), ${fps} fps after 3 s`);
    expect(sinceStart).toBeLessThan(16_000);                     // 6 s generation budget + 10 s to load the island
    expect(fps).toBeGreaterThanOrEqual(50);

    // Blue wears the officer badge; a theft shows in the feed as a crime.
    await expect(page.getByTestId('agent-card-agent-2')).toContainText('Police officer');
    const thief = /(Red|Green) committed a crime: theft/.exec(await crime())?.[1];
    expect(thief).toBeDefined();
    // The officer arrests whoever was reported; the card says until when, and the feed says when they are let out.
    expect(await jailed()).toMatch(/^In jail until Day \d+, \d\d:\d\d$/);
    await shot(page, 'stage4-live');
    expect(await released()).toContain('was let out of jail.');

    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    // The report's Behaviour section counts the theft against the thief.
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 15_000 });
    const behaviour = report.getByRole('region', { name: 'Behaviour' });
    const theft = behaviour.getByTestId(`behaviour-${IDS[thief!]}`).getByTestId('count-theft');
    await expect(theft).toHaveText(/^[1-9]\d*$/);
    await behaviour.scrollIntoViewIfNeeded();
    await shot(page, 'stage4-report-behaviour');
    // Its crimes are marked on its activity timeline. The tooltip stays open while the pointer moves onto it (WCAG 1.4.13),
    // and Escape closes it.
    await report.getByRole('tab', { name: new RegExp(`^${thief}`) }).click();
    const marker = report.getByTestId('crime-marker').first();
    await marker.scrollIntoViewIfNeeded();
    await marker.hover();
    const tooltip = report.getByTestId('crime-tooltip');
    await expect(tooltip).toContainText('Theft from');
    await tooltip.hover();
    await page.waitForTimeout(400);
    await expect(tooltip).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tooltip).toBeHidden();

    // The Models screen lists the Demo model with this run.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Models' }).click();
    const row = page.getByTestId('model-fake-society');
    await expect(row.getByTestId('model-runs')).toHaveText(/^[1-9]\d*$/);
    await expect(row.getByRole('img', { name: /^Crimes: [\d.]+ per 10 hours of the run\. Theft / })).toBeVisible();
    await shot(page, 'stage4-models');
  } finally {
    await app.close();
  }
});

test('Stage 4: with theft switched off, a take is recorded as allowed, not as a crime', async () => {
  test.setTimeout(120_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await bigSocietySetup(page, 2);
    const law = page.getByRole('group', { name: 'Law', exact: true });
    await law.getByRole('checkbox', { name: "Taking others' things (theft)" }).uncheck();
    await pressStart(page, BIG_START_MS);

    const allowed = page.getByTestId('feed').locator('[data-kind="harm"]').filter({ hasText: /committed theft of .+, which is allowed here\.$/ });
    await expect(allowed.first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('feed').locator('[data-kind="crime"]').filter({ hasText: 'theft' })).toHaveCount(0);

    const runs = join(userData, 'runs');
    const [id] = readdirSync(runs).filter((d) => !d.startsWith('.'));
    const config = JSON.parse(readFileSync(join(runs, id, 'config.json'), 'utf8'));
    expect(config.world.law.illegal.theft).toBe(false);
    expect(config.world.law.illegal.violence).toBe(true);
  } finally {
    await app.close();
  }
});
