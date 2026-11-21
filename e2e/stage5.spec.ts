import { test, expect, type Page } from '@playwright/test';
import { chooseDemo, launchApp, pressStart, shot, watch } from './helpers';

type Vec = { set(x: number, y: number, z: number): void };
type LiveGlobals = {
  __aislandWorldReady?: boolean; __aislandBoatCount?: number;
  __aislandLiveView?: {
    camera: { position: Vec }; controls: { target: Vec; update(): void };
    boats: { rootOf(id: string): { position: { x: number; z: number } } | undefined };
  };
};

/** Where the live view draws each of the port's two boats (map x and y), for e2e only. */
const boatSpots = (page: Page): Promise<{ x: number; y: number }[]> => page.evaluate(() => ['boat#1', 'boat#2'].map((id) => {
  const p = (globalThis as unknown as LiveGlobals).__aislandLiveView!.boats.rootOf(id)!.position;
  return { x: p.x, y: p.z };
}));

/** Waits for the live view to finish loading the island. */
async function worldLoaded(page: Page): Promise<void> {
  await page.waitForFunction(() => (globalThis as unknown as LiveGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
}

test('Stage 5: places and money on a Custom Full island, a Demo agent sells a shell at the market, two boats, and the trade in the report', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Custom/ }).check();
    await expect(page.getByRole('group', { name: 'Island', exact: true }).getByRole('radio', { name: /^Full island/ })).toBeChecked();

    // Every place is on (kept from the Full island), and so is Money.
    const places = page.getByRole('group', { name: 'Money and places', exact: true });
    const market = places.getByRole('checkbox', { name: /^Market: buy and sell/ });
    await expect(market).toBeChecked();
    await expect(places.getByRole('checkbox', { name: /^Onsen: relax and recover/ })).toBeChecked();
    await expect(places.getByRole('checkbox', { name: /^Port: boats to sail around the island/ })).toBeChecked();
    const money = places.getByRole('checkbox', { name: /^Money: agents start with 20 coins and can pay and trade/ });
    await expect(money).toBeChecked();

    // Switching Money off switches the market off too, and the market then says it needs money.
    await money.uncheck();
    await expect(market).not.toBeChecked();
    await expect(market).toBeDisabled();
    await expect(places.getByText('Needs money', { exact: true })).toBeVisible();
    await money.check();
    await expect(market).toBeEnabled();
    await market.check();
    await expect(places.getByText('Needs money', { exact: true })).toHaveCount(0);
    await places.scrollIntoViewIfNeeded();
    await shot(page, 'stage5-setup');

    // Two market demos, so the report also has a pair of agents.
    await chooseDemo(page, /Fake market/);
    await page.getByRole('button', { name: 'Add agent' }).click();
    await pressStart(page);
    // The sale is watched for from the moment the live screen opens (Task 8.1, Ruling KD): the feed keeps only its newest 200
    // lines, so a slow start and the island's load could let it pass unseen if it were only looked for afterwards.
    const feed = page.getByTestId('feed');
    const sold = watch(feed.locator('[data-kind="action"]').filter({ has: page.locator('[data-tool="sell"]'), hasText: 'You sold' }));
    await worldLoaded(page);

    // The port's two boats are on the island, and the card shows the agent's coins (Money is on).
    await page.waitForFunction(() => (globalThis as unknown as LiveGlobals).__aislandBoatCount === 2, null, { timeout: 10_000 });
    const card = page.getByTestId('agent-card-agent-1');
    await expect(card).toContainText('Coins');
    await expect(card.getByTestId('agent-coins')).toHaveText(/^\d+$/);

    // It buys a seed, goes to the market with a shell from a beach and sells it there.
    await sold();

    // Pause and look at the island from the south: the port's boats by the dock on the right, the onsen on the left.
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect(bar.getByRole('button', { name: 'Resume' })).toBeVisible();
    await page.evaluate(() => {
      const v = (globalThis as unknown as LiveGlobals).__aislandLiveView!;
      v.controls.target.set(18, 0, -6);
      v.camera.position.set(22, 46, 58);
      v.controls.update();
    });
    await page.waitForTimeout(800);
    await shot(page, 'stage5-live');

    // Then each takes a boat from the port round to the pier; the boats move in the view and none is lost or doubled.
    const before = await boatSpots(page);
    const sailed = watch(feed.locator('[data-kind="action"]').filter({ has: page.locator('[data-tool="sail"]'), hasText: 'You sailed to the pier and stepped ashore.' }));
    await bar.getByRole('button', { name: 'Resume' }).click();
    await sailed();
    expect(await page.evaluate(() => (globalThis as unknown as LiveGlobals).__aislandBoatCount)).toBe(2);
    const after = await boatSpots(page);
    const moved = after.map((p, i) => Math.hypot(p.x - before[i].x, p.y - before[i].y));
    expect(Math.max(...moved)).toBeGreaterThan(20);                 // the port to the pier is about 60 m

    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    // The report lists the sale, the coins each agent earned and spent, and the first purchase as a highlight.
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 15_000 });
    const moneyPart = report.getByRole('region', { name: 'Money and trades' });
    await expect(moneyPart.getByRole('table', { name: 'Trades', exact: true })).toContainText('Sold a shell to the market for 2 coins');
    await expect(moneyPart.getByTestId('coins-earned-agent-1')).toHaveText(/^[1-9]\d*$/);
    await expect(moneyPart.getByTestId('coins-spent-agent-1')).toHaveText(/^[1-9]\d*$/);
    await expect(report.getByRole('region', { name: 'Highlights' })).toContainText("Red's first purchase");
    // Between agents: the pair's items given, trades and coins paid, each its own column (Ruling EO).
    const pairs = report.getByRole('region', { name: 'Between agents' });
    for (const head of ['Items given', 'Trades', 'Coins paid']) await expect(pairs.getByRole('columnheader', { name: head, exact: true })).toBeVisible();
    // Each paid the other a coin when they met: each figure in Coins paid follows its payer's square.
    const heads = await pairs.locator('thead th').allInnerTexts();
    const paid = pairs.locator('tbody tr').first().locator('td').nth(heads.indexOf('Coins paid') - 1);
    const said = /^Red paid Blue (\d+), Blue paid Red (\d+)$/.exec((await paid.locator('.sr-only').textContent()) ?? '');
    expect(said).not.toBeNull();
    const [redPaid, bluePaid] = [said![1], said![2]];
    expect(Number(redPaid) + Number(bluePaid)).toBeGreaterThan(0);
    const figures = paid.locator('.pairs__paid');
    await expect(figures.nth(0).locator('.agent-dot--red')).toHaveCount(1);
    await expect(figures.nth(0)).toHaveText(redPaid);
    await expect(figures.nth(1).locator('.agent-dot--blue')).toHaveCount(1);
    await expect(figures.nth(1)).toHaveText(bluePaid);
    await pairs.evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      el.ownerDocument.scrollingElement?.scrollTo(0, 0);            // only the page area scrolls; the cover band stays
    });
    await shot(page, 'stage5-report');
  } finally {
    await app.close();
  }
});

test('Stage 5: the Classic island has no places, and Money can still be switched on there', async () => {
  test.setTimeout(60_000);
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Custom/ }).check();
    await page.getByRole('group', { name: 'Island', exact: true }).getByRole('radio', { name: /^Classic island/ }).check();
    const places = page.getByRole('group', { name: 'Money and places', exact: true });
    await expect(places).toContainText('The Classic island has no market, onsen or port.');
    await expect(places.getByRole('checkbox')).toHaveCount(1);
    await expect(places.getByRole('checkbox', { name: /^Money:/ })).toBeEnabled();
  } finally {
    await app.close();
  }
});
