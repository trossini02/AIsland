import { test, expect, type Page } from '@playwright/test';
import { chooseDemo, launchApp, pressStart, shot, showAllHighlights } from './helpers';

type Vec = { set(x: number, y: number, z: number): void };
type LiveGlobals = {
  __aislandWorldReady?: boolean; __aislandBlockEdits?: number;
  __aislandLiveView?: { camera: { position: Vec }; controls: { target: Vec; update(): void } };
};

const blockEdits = (page: Page): Promise<number> => page.evaluate(() => (globalThis as unknown as LiveGlobals).__aislandBlockEdits ?? 0);

/** Waits for the live view to finish loading the island. */
async function worldLoaded(page: Page): Promise<void> {
  await page.waitForFunction(() => (globalThis as unknown as LiveGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
}

test('Stage 6: build and craft on a Custom Full island, a Demo builder fells a tree, crafts planks and stacks a tower, and the report shows it', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Custom/ }).check();
    await expect(page.getByRole('group', { name: 'Island', exact: true }).getByRole('radio', { name: /^Full island/ })).toBeChecked();

    // Build and craft is on (kept from the Full island), and switches off and on again.
    const abilities = page.getByRole('group', { name: 'Abilities', exact: true });
    const build = abilities.getByRole('checkbox', { name: /^Build and craft \(chop, mine, dig, craft tools, build\)/ });
    await expect(build).toBeChecked();
    await build.uncheck();
    await expect(build).not.toBeChecked();
    await build.check();
    await expect(build).toBeChecked();
    await abilities.scrollIntoViewIfNeeded();
    await shot(page, 'stage6-setup');

    await chooseDemo(page, /Fake builder/);
    await pressStart(page);
    await worldLoaded(page);

    // At 20 times speed the tree comes down about 4 s in: a world change with blocks in it reaches the 3D view.
    await page.waitForFunction(() => ((globalThis as unknown as LiveGlobals).__aislandBlockEdits ?? 0) >= 1, null, { timeout: 30_000 });

    // Then it crafts planks and stacks them, crafting more halfway: the feed says where each block went (newest first).
    const feed = page.getByTestId('feed');
    const placed = feed.locator('[data-kind="action"]').filter({ has: page.locator('[data-tool="build"]'), hasText: 'You placed a planks block at' });
    await expect(placed.first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => placed.count(), { timeout: 30_000 }).toBe(8);
    expect(await blockEdits(page)).toBeGreaterThanOrEqual(9);     // the tree's blocks and the tower's eight

    // Pause and look at the 2 m tower from the south-east, a few metres off.
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect(bar.getByRole('button', { name: 'Resume' })).toBeVisible();
    const spot = async (n: number) => /at \((-?[\d.]+), (-?[\d.]+)\), ([\d.]+) m up/.exec(await placed.nth(n).innerText())!.slice(1).map(Number);
    const [x, y, base] = await spot(7);
    const [topX, topY, top] = await spot(0);
    expect([topX, topY, top]).toEqual([x, y, base + 1.75]);          // all eight on one spot, one on another
    await page.evaluate(({ x, y, base }) => {
      const v = (globalThis as unknown as LiveGlobals).__aislandLiveView!;
      v.controls.target.set(x, base + 1, y);                         // sim (x, y, h) is three.js (x, h, y)
      v.camera.position.set(x + 3.5, base + 2.4, y + 5.5);
      v.controls.update();
    }, { x, y, base });
    await page.waitForTimeout(800);
    await shot(page, 'build');

    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    // The report: building on the activity band (and in its key), the first build and the tallest-build record.
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 15_000 });
    await expect(report.getByTestId('activity').locator('.chart__cat--building').first()).toBeAttached();
    await expect(report.getByRole('list', { name: 'Activity colours' })).toContainText('Building');
    const highlights = report.getByRole('region', { name: 'Highlights' });
    await expect(highlights).toContainText("Red's first build");
    await expect(highlights).toContainText('Red placed a planks block at');
    // Ruling FS: one tallest-build record per island hour (150 s here), the best of that hour. The tower takes under two
    // island hours, and the last of its records is the whole tower.
    const records = highlights.getByRole('listitem').filter({ hasText: 'Red set a record: tallest build' });
    await expect(records.last()).toContainText('2 m');
    expect(await records.count()).toBeLessThanOrEqual(2);
    await expect(highlights.locator('.highlight__detail', { hasText: /^2 m$/ })).toHaveCount(1);
    // Who did what (Task 4.11): Red's tab names its main kinds of work, building among them; the overview counts them.
    await expect(report.getByTestId('agent-work')).toContainText(/^Most of its work, of \d+ actions? \(.*left out\): .*Building and craft \d+%/);   // U-I6: of how many
    await expect(report.getByTestId('role-spread')).toHaveText('Main kinds of work: 1 among 1 agent.');

    // For the picture only, and best effort: a taller window, so the first build, the records and the activity band are
    // in one view. Where the screen keeps the window smaller, the picture is simply shorter.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1424, 1120)).catch(() => {});
    await page.waitForFunction(() => (globalThis as unknown as { innerHeight: number }).innerHeight >= 1100, null, { timeout: 2_000 })
      .catch(() => { /* clamped: take the picture at the size it has */ });
    await showAllHighlights(highlights);                               // Red's first build is in its fold of first times (U-I2)
    await highlights.getByRole('listitem').filter({ hasText: "Red's first build" }).evaluate((el) => {
      el.scrollIntoView({ block: 'start' });
      el.ownerDocument.scrollingElement?.scrollTo(0, 0);              // only the page area scrolls; the cover band stays
    });
    await shot(page, 'stage6-report');
  } finally {
    await app.close();
  }
});
