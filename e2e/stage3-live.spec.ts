import { test, expect, type Page } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chooseDemo, launchApp, pressStart } from './helpers';

/** A Demo run: Custom with the four vitals on, or the Full island. A start that fails says why (the old start-up flake). */
async function startDemo(page: Page, world: 'custom-vitals' | 'full'): Promise<void> {
  await page.getByRole('button', { name: 'New run' }).first().click();
  if (world === 'full') await page.getByRole('radio', { name: /^Full island/ }).check();
  else {
    await page.getByRole('radio', { name: /^Custom/ }).check();
    for (const vital of ['Hunger', 'Thirst', 'Sleep', 'Health']) await page.getByRole('checkbox', { name: new RegExp(`^${vital}`) }).check();
  }
  await chooseDemo(page, /Fake explorer/);
  await pressStart(page);
}

/**
 * The start-up flake's cause (Task CM): about 1 Full-island seed in 35 used to throw while generating the island, and a
 * new run takes its seed from the clock, so now and then Start did nothing and startDemo timed out waiting for Stop.
 * This seed was one of them; a run on it must start.
 */
test('a Full island on a seed that used to fail to generate starts like any other', async () => {
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    type Pinned = { __realNow?: () => number };
    await page.evaluate(() => {
      (globalThis as unknown as Pinned).__realNow = Date.now;
      Date.now = () => 879813057;                               // initialSetup's seed is Date.now() % 1e9
    });
    await page.getByRole('button', { name: 'New run' }).first().click();
    await expect(page.getByRole('heading', { name: 'New run' })).toBeVisible();   // the setup, and its seed, exist now
    await page.evaluate(() => { Date.now = (globalThis as unknown as Pinned).__realNow!; });
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await chooseDemo(page, /Fake explorer/);
    await pressStart(page);
    await expect(page.getByTestId('agent-card-agent-1')).toBeVisible();
    const [id] = readdirSync(join(userData, 'runs'));
    expect(JSON.parse(readFileSync(join(userData, 'runs', id, 'config.json'), 'utf8')).world.seed).toBe(879813057);
  } finally {
    await app.close();
  }
});

async function pickShoes(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Drop an item' }).click();
  await page.getByRole('button', { name: /^Running shoes/ }).click();
  await expect(page.getByTestId('drop-hint')).toContainText('running shoes');
}

test('a live card has a real Follow button, and its vitals meters are read on their own', async () => {
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await startDemo(page, 'custom-vitals');
    const card = page.getByTestId('agent-card-agent-1');
    const follow = card.getByRole('button', { name: /^Follow/ });
    await expect(follow).toHaveCount(1);
    await expect(follow).toHaveAccessibleName('Follow Red');
    // The card's one other button is Inspect (Task 8.0a), a button of its own beside the toggle, never inside it.
    await expect(card.getByRole('button')).toHaveCount(2);
    await expect(follow.getByRole('button')).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Inspect Red’s latest decision' })).toHaveCount(1);
    await expect(follow).toHaveAttribute('aria-pressed', 'false');
    // The meters are not part of the button, so a screen reader reads each one with its name and words.
    await expect(follow.getByRole('meter')).toHaveCount(0);
    await expect(card.getByRole('meter')).toHaveCount(5);                 // the four vitals and Fun (Task 4.10)
    await expect(card.getByRole('meter', { name: 'Water' })).toHaveAttribute('aria-valuetext', /^\d+ of 100(, low|, empty)?$/);
    // A click anywhere on the card still follows; the keyboard uses the button.
    await card.click();
    await expect(follow).toHaveAttribute('aria-pressed', 'true');
    await expect(card).toContainText('Following');
    await follow.focus();
    await page.keyboard.press('Enter');
    await expect(follow).toHaveAttribute('aria-pressed', 'false');
  } finally {
    await app.close();
  }
});

test('two quick clicks on the island drop the picked item once', async () => {
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await startDemo(page, 'full');
    await pickShoes(page);
    const box = (await page.locator('canvas').boundingBox())!;
    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
    const fell = page.getByTestId('feed').getByText(/fell from the sky/);
    await expect(fell.first()).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(1500);                    // time for a second drop to land, were there one
    await expect(fell).toHaveCount(1);
  } finally {
    await app.close();
  }
});

test('Esc with the Stop dialog open over a picked item closes only the dialog', async () => {
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await startDemo(page, 'full');
    await pickShoes(page);
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Stop' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId('drop-hint')).toBeVisible();            // the item is still picked
    await expect(bar.getByRole('button', { name: 'Pause' })).toBeVisible();  // and the run goes on
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('drop-hint')).toBeHidden();
  } finally {
    await app.close();
  }
});

/** How far the camera is from the agent it follows (null: following nobody), from the dev/e2e hook on the Live view. */
const followDistance = (page: Page): Promise<number | null> =>
  page.evaluate(() => (globalThis as unknown as { __aislandLiveView?: { followDistance: number | null } }).__aislandLiveView?.followDistance ?? null);

test('Esc on the Stop dialog closes only the dialog; Esc on the island stops following, and the card says so', async () => {
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await startDemo(page, 'full');
    const follow = page.getByTestId('agent-card-agent-1').getByRole('button', { name: 'Follow Red' });
    await follow.click();
    await expect(follow).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => followDistance(page)).not.toBeNull();
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await page.waitForTimeout(300);
    expect(await followDistance(page)).not.toBeNull();              // the camera still follows Red
    await expect(follow).toHaveAttribute('aria-pressed', 'true');

    await page.locator('canvas').focus();
    await page.keyboard.press('Escape');                           // now Esc is the island's: it stops following
    await expect.poll(() => followDistance(page)).toBeNull();
    await expect(follow).toHaveAttribute('aria-pressed', 'false');
  } finally {
    await app.close();
  }
});
