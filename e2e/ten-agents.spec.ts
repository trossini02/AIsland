import { test, expect, type Locator } from '@playwright/test';
import { BIG_START_MS, chooseDemo, clipped, launchApp, pressStart, setSize, shot, sideways } from './helpers';

// Task 3.11 (R-OF3): up to ten agents. New run takes ten and no more; at the smallest window (1100 x 700) every live card can
// be brought wholly into sight, and the report shows ten whole tabs, with nothing pushing the page sideways.

type Rect = { left: number; right: number; top: number; bottom: number; width: number; height: number };
type Node = {
  scrollWidth: number; clientWidth: number; className: string; textContent: string | null;
  getBoundingClientRect(): Rect; querySelectorAll(s: string): ArrayLike<Node>;
};
type LiveGlobals = { __aislandWorldReady?: boolean; __aislandFps?: number };

/** Whether `item` lies wholly inside `box`'s visible area. */
async function whollyIn(item: Locator, box: Locator): Promise<boolean> {
  const outer = await box.elementHandle();
  return item.evaluate((el, o) => {
    const r = (el as unknown as Node).getBoundingClientRect(), b = (o as unknown as Node).getBoundingClientRect();
    return r.height > 0 && r.top >= b.top - 0.5 && r.bottom <= b.bottom + 0.5 && r.left >= b.left - 0.5 && r.right <= b.right + 0.5;
  }, outer);
}

/** How many lines a piece of text takes (one box per line), so a word that breaks mid-word shows as a second line. */
const lineCount = (el: Locator): Promise<number> => el.evaluate((e) => {
  const doc = (e as unknown as { ownerDocument: { createRange(): { selectNodeContents(n: unknown): void; getClientRects(): { length: number } } } }).ownerDocument;
  const range = doc.createRange();
  range.selectNodeContents(e);
  return range.getClientRects().length;
});

const IDS = Array.from({ length: 10 }, (_, i) => `agent-${i + 1}`);

test('ten agents: set up, live at 1100 x 700 with every card reachable, and a report with ten whole tabs', async () => {
  test.setTimeout(420_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Big island/ }).check();
    await chooseDemo(page, /Fake society/);
    const add = page.getByRole('button', { name: 'Add agent' });
    for (let i = 1; i < 10; i++) await add.click();
    await expect(page.getByTestId(/^setup-agent-/)).toHaveCount(10);
    await expect(add).toBeDisabled();
    await expect(page.getByText('Up to 10 agents.')).toBeVisible();
    await expect(page.getByTestId('setup-agent-agent-10')).toContainText('Grey');
    await page.getByLabel('Memory check at the end').uncheck();

    await setSize(app, page, 1100, 700);
    expect.soft(await sideways(page), 'New run with ten agents at 1100 px scrolls sideways').toBeLessThanOrEqual(0);
    await expect(page.getByTestId('estimate').locator('.estimate__agents li')).toHaveCount(10);
    // The tenth card's head beside the cost of all ten, then the end of the list: Add agent is off at ten.
    await page.getByTestId('setup-agent-agent-10').evaluate((el) => (el as unknown as { scrollIntoView(o: object): void }).scrollIntoView({ block: 'start' }));
    await page.mouse.move(0, 0);
    await shot(page, 'ten-agents-setup');
    await add.scrollIntoViewIfNeeded();
    await shot(page, 'ten-agents-setup-end');

    await setSize(app, page, 1280, 800);
    await pressStart(page, 2 * BIG_START_MS);
    await page.waitForFunction(() => (globalThis as unknown as LiveGlobals).__aislandWorldReady === true, null, { timeout: 60_000 });
    await expect(page.getByTestId('feed').locator('[data-kind="thought"]').nth(9)).toBeVisible({ timeout: 90_000 });
    await page.waitForTimeout(3000);
    const fps = await page.evaluate(() => (globalThis as unknown as LiveGlobals).__aislandFps ?? 0);
    console.log(`Big island with 10 agents: ${fps} fps after 3 s`);

    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect(bar.getByRole('button', { name: 'Resume' })).toBeVisible();
    await setSize(app, page, 1100, 700);
    await page.waitForTimeout(800);
    const cards = page.getByTestId('live-agents');
    await expect(cards.locator(':scope > li')).toHaveCount(10);
    // Launch UX pass (U-I3): with ten agents the side is a roster, one line each, all in sight at once with no scrolling.
    for (const id of IDS) {
      const row = page.getByTestId(`agent-row-${id}`);
      expect.soft(await whollyIn(row, cards), `${id}'s row is in sight beside the island`).toBe(true);
      await expect.soft(page.getByTestId(`agent-state-${id}`)).not.toHaveText('');
    }
    expect.soft(await sideways(page), 'Live with ten agents at 1100 px scrolls sideways').toBeLessThanOrEqual(0);
    await page.mouse.move(0, 0);
    await shot(page, 'ten-agents-live');
    // Following one opens its whole note in its place; the others stay rows, and the log keeps its room. From the keyboard
    // the agent keeps focus both ways (review I1): on its note's toggle once followed, on its line's name once let go.
    await page.getByTestId('agent-row-agent-3').getByRole('button', { name: /^Follow / }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('agent-card-agent-3').locator('.live-agent__hit')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('agent-row-agent-3').locator('.roster-row__name')).toBeFocused();
    await page.getByTestId('agent-row-agent-3').click();
    await expect(page.getByTestId('agent-card-agent-3')).toBeVisible();
    await expect(page.getByTestId('agent-row-agent-3')).toHaveCount(0);
    await expect(page.getByTestId('agent-card-agent-1')).toHaveCount(0);
    await page.getByTestId('agent-row-agent-10').scrollIntoViewIfNeeded();
    expect.soft(await whollyIn(page.getByTestId('agent-row-agent-10'), cards), 'the last row can be brought into sight with a note open').toBe(true);
    await page.mouse.move(0, 0);
    await shot(page, 'ten-agents-live-end');
    await bar.getByRole('button', { name: 'Resume' }).click();

    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 90_000 });
    const tabs = report.getByRole('tablist', { name: 'Agents' });
    await expect(tabs.getByRole('tab')).toHaveCount(10);
    for (const [w, h] of [[1100, 700], [1920, 1080]] as const) {
      await setSize(app, page, w, h);
      await tabs.scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
      expect.soft(await clipped(tabs), `the agents' tabs at ${w} x ${h}`).toEqual([]);
      for (const id of IDS) {
        expect.soft(await whollyIn(tabs.locator(`#tab-${id}`), tabs), `${id}'s tab whole at ${w} x ${h}`).toBe(true);
        // Whole means no word is broken: the name and the model line each stay on one line (the tabs wrap, their words don't).
        for (const part of ['.tab__name', '.model-id']) {
          expect.soft(await lineCount(tabs.locator(`#tab-${id} ${part}`)), `${id}'s ${part} on one line at ${w} x ${h}`).toBe(1);
        }
      }
      expect.soft(await sideways(page), `the report with ten agents at ${w} px scrolls sideways`).toBeLessThanOrEqual(0);
      if (w === 1100) await shot(page, 'ten-agents-report');
    }
    await setSize(app, page, 1100, 700);
    await tabs.getByRole('tab', { name: /Grey/ }).click();
    await expect(report.locator('#panel-agent-10')).toBeVisible();
    await tabs.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);                                            // the tabs' underline moves over in 200 ms
    await shot(page, 'ten-agents-report-grey');
  } finally {
    await app.close();
  }
});
