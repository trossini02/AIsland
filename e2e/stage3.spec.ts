import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { launchApp } from './helpers';

const shot = async (page: Page, name: string, fullPage = false): Promise<void> => {
  mkdirSync('test-results', { recursive: true });
  writeFileSync(`test-results/${name}.png`, await page.screenshot({ fullPage }));
};

test('Stage 3: a Custom world with vitals and zombies, an item dropped from the sky, and its mark in the report', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Custom/ }).check();

    // Custom: the four vitals, the one rule, death, and the events.
    for (const vital of ['Hunger', 'Thirst', 'Sleep', 'Health']) await page.getByRole('checkbox', { name: new RegExp(`^${vital}`) }).check();
    const hurtSelf = page.getByRole('checkbox', { name: /^Agents can hurt themselves/ });
    await expect(hurtSelf).not.toBeChecked();
    await expect(page.getByRole('radiogroup', { name: 'When an agent dies' }).getByRole('radio', { name: /^Comes back/ })).toBeChecked();
    await page.getByRole('checkbox', { name: /^Zombies at night/ }).check();
    for (const kind of ['Storm', 'Crate washes ashore', 'Heatwave', 'Fog', 'Fish run at the pier', 'Shooting stars']) {
      await expect(page.getByRole('checkbox', { name: new RegExp(`^${kind}`) })).toBeChecked();
    }
    await shot(page, 'stage3-setup', true);

    await page.getByLabel('Provider').selectOption({ label: 'Demo' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: /Fake explorer/ }).click();
    await page.getByRole('button', { name: 'Start' }).click();

    // The card shows the four vitals bars, and Fun: Company and fun is on (Task 4.10), and a lone agent has no company.
    const card = page.getByTestId('agent-card-agent-1');
    for (const name of ['Food', 'Water', 'Energy', 'Health', 'Fun']) await expect(card.getByRole('meter', { name })).toBeVisible();
    await expect(card.getByRole('meter')).toHaveCount(5);

    // Pick running shoes; Esc puts the item back.
    const drop = page.getByRole('button', { name: 'Drop an item' });
    await drop.click();
    // H1 (Task 3.12): a speech bubble, however high its own z-index (each new one goes on top), stays under the open
    // palette: the labels' layer keeps its bubbles' order to itself. A bubble is put right over the palette to check.
    const onTop = await page.locator('.drop__panel').evaluate((panel) => {
      type El = { getBoundingClientRect(): { left: number; top: number; width: number; height: number }; contains(o: unknown): boolean };
      type Doc = { querySelector(s: string): { appendChild(e: unknown): void } | null; createElement(t: string): { className: string; style: Record<string, string>; remove(): void }; elementFromPoint(x: number, y: number): unknown };
      const doc = (globalThis as unknown as { document: Doc }).document;
      const r = (panel as unknown as El).getBoundingClientRect();
      const bubble = doc.createElement('div');
      bubble.className = 'world-tag';
      Object.assign(bubble.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, zIndex: '9999', pointerEvents: 'auto' });
      doc.querySelector('.world-overlay')!.appendChild(bubble);
      const hit = doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      bubble.remove();
      return (panel as unknown as El).contains(hit);
    });
    expect(onTop, 'the Drop palette is drawn over a speech bubble').toBe(true);
    await page.getByRole('button', { name: /^Running shoes/ }).click();
    const hint = page.getByTestId('drop-hint');
    await expect(hint).toContainText('running shoes');
    await page.keyboard.press('Escape');
    await expect(hint).toBeHidden();

    // Far out at sea is refused in plain words; the canvas centre is on the island.
    await drop.click();
    await page.getByRole('button', { name: /^Running shoes/ }).click();
    const canvas = page.locator('canvas');
    const box = (await canvas.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.04);
    await expect(page.getByTestId('drop-result')).toHaveText('That spot is outside the island.');
    await expect(hint).toBeVisible();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByTestId('feed')).toContainText('fell from the sky', { timeout: 15_000 });
    await expect(hint).toBeHidden();
    await shot(page, 'stage3-live');

    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    // The report marks the drop on the activity timeline.
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 15_000 });
    const marker = report.getByTestId('drop-marker');
    await expect(marker).toHaveCount(1);
    await expect(marker).toHaveAccessibleName(/^You dropped running shoes/);
    await marker.scrollIntoViewIfNeeded();
    await marker.hover();
    await expect(report.getByTestId('drop-tooltip')).toContainText('You dropped running shoes');
    await expect(report.getByTestId('drop-tooltip')).toHaveRole('tooltip');
    await shot(page, 'stage3-report');
  } finally {
    await app.close();
  }
});
