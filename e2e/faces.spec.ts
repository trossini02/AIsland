import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { chooseDemo, launchApp, openExtras, pressStart, shot } from './helpers';

// Task 8.0d (spec §14.2, §14.3; Rulings FC, IV, IW, JY): faces that show each agent's own mood, and "Agents notice looks".

type Face = { expression: string; shown: string; blinks: number };
type LiveGlobals = { __aislandWorldReady?: boolean; __aislandLiveView?: { agentFace(id: string): Face | null } };
type DemoGlobals = {
  location: { search: string }; __aislandWorldReady?: boolean;
  __aislandWorldView?: {
    setClock(h: number, p: string): void; setExpressions(faces: Record<string, string>): void; agentFace(id: string): Face | null;
    camera: { position: { set(x: number, y: number, z: number): void } }; controls: { target: { set(x: number, y: number, z: number): void }; update(): void };
  };
  __aislandLineup?: { x: number; y: number; h: number };
};

const EXPRESSIONS = [
  'neutral', 'content', 'happy', 'excited', 'calm', 'sad', 'upset', 'angry', 'scared', 'surprised', 'tired', 'bored', 'in_love', 'asleep', 'dizzy', 'dead', 'sick',
];

const liveFace = (page: Page, id: string): Promise<Face | null> =>
  page.evaluate((agent) => (globalThis as unknown as LiveGlobals).__aislandLiveView?.agentFace(agent) ?? null, id);

for (const reduced of [false, true]) {
  test(`a Demo run's own mood shows on Red's card and face${reduced ? '; reduced motion: no blinking' : ', and Red blinks now and then'}`, async () => {
    test.setTimeout(120_000);
    const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
    try {
      await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
      await page.getByRole('button', { name: 'New run' }).first().click();
      await chooseDemo(page, /Fake explorer/);
      await page.getByRole('button', { name: 'Add agent' }).click();
      await pressStart(page);
      await page.waitForFunction(() => (globalThis as unknown as LiveGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
      // The Demo explorer always reports "curious", pleasant 2, strength 2: no word on the list, so pleasant 2 makes it happy.
      const card = page.getByTestId('agent-card-agent-1');
      await expect(card.locator('.mood__word')).toHaveText('curious', { timeout: 30_000 });
      const icon = card.getByRole('img', { name: 'Face: happy' });
      await expect(icon).toBeVisible();
      await expect(icon).toHaveAttribute('data-expression', 'happy');
      await expect.poll(async () => (await liveFace(page, 'agent-1'))?.shown, { timeout: 10_000 }).toBe('happy');
      if (!reduced) {
        await expect.poll(async () => (await liveFace(page, 'agent-1'))?.blinks ?? 0, { timeout: 15_000 }).toBeGreaterThan(0);
        await card.screenshot({ path: 'test-results/faces-card.png' });
        await page.emulateMedia({ colorScheme: 'dark' });
        await card.screenshot({ path: 'test-results/faces-card-dark.png' });
        await page.emulateMedia({ colorScheme: 'light' });
        await shot(page, 'faces-live');
      } else {
        await page.waitForTimeout(8000);                                       // at least two blinks' worth of time
        expect((await liveFace(page, 'agent-1'))?.blinks).toBe(0);
        expect((await liveFace(page, 'agent-2'))?.blinks).toBe(0);
      }
    } finally {
      await app.close();
    }
  });
}

/** Points the world demo's camera at an agent's face from the front, close up. */
async function faceCamera(page: Page, x: number): Promise<void> {
  await page.evaluate((ax) => {
    const g = globalThis as unknown as DemoGlobals;
    const at = g.__aislandLineup!;
    g.__aislandWorldView!.camera.position.set(ax, at.h + 1.5, at.y + 1.6);
    g.__aislandWorldView!.controls.target.set(ax, at.h + 1.45, at.y);
    g.__aislandWorldView!.controls.update();
  }, x);
}

/** Lays out PNG tiles in rows of `columns`, for one picture of many faces. */
function grid(tiles: Buffer[], columns: number): Buffer {
  const pngs = tiles.map((t) => PNG.sync.read(t));
  const w = pngs[0].width, h = pngs[0].height;
  const rows = Math.ceil(pngs.length / columns);
  const out = new PNG({ width: w * columns, height: h * rows });
  out.data.fill(255);
  pngs.forEach((p, i) => PNG.bitblt(p, out, 0, 0, Math.min(w, p.width), Math.min(h, p.height), (i % columns) * w, Math.floor(i / columns) * h));
  return PNG.sync.write(out);
}

test('the 17 faces on one agent, by day and at night, and the body states in their poses (screenshots)', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp();
  try {
    // Reduced motion (fix round 1, review minor 1): a face changes at once and never blinks, so every shot shows its face.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const open = async (poses: string): Promise<void> => {
      await Promise.all([
        page.waitForURL((u) => u.search.endsWith(`lineup=${poses}`)),
        page.evaluate((p) => { (globalThis as unknown as DemoGlobals).location.search = `?view=world-demo&lineup=${p}`; }, poses),
      ]);
      await page.waitForFunction(() => (globalThis as unknown as DemoGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
    };
    await open('idle');
    const lineup = await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandLineup!);
    const redX = lineup.x - 2 * 1.6;                                           // Red stands first in the row
    await faceCamera(page, redX);
    const canvas = page.locator('canvas');
    const box = (await canvas.boundingBox())!;
    const clip = { x: box.x + box.width / 2 - 160, y: box.y + box.height / 2 - 160, width: 320, height: 320 };
    const tiles = async (faces: string[]): Promise<Buffer[]> => {
      const out: Buffer[] = [];
      for (const e of faces) {
        await page.evaluate((f) => (globalThis as unknown as DemoGlobals).__aislandWorldView!.setExpressions({ 'agent-1': f }), e);
        await expect.poll(() => page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.agentFace('agent-1')?.shown)).toBe(e);
        await page.waitForTimeout(250);
        out.push(await page.screenshot({ clip }));
      }
      return out;
    };
    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/faces-grid.png', grid(await tiles(EXPRESSIONS), 6));
    await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.setClock(22, 'night'));
    await page.waitForTimeout(600);
    writeFileSync('test-results/faces-grid-night.png', grid(await tiles(['neutral', 'happy', 'sad', 'angry', 'asleep', 'dizzy']), 6));

    // The body states in their poses: asleep lying down, dead greyed, knocked down standing (dizzy), sick, and a mood.
    await open('sleep,dead,idle,idle,idle');
    await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.setExpressions({
      'agent-1': 'asleep', 'agent-2': 'dead', 'agent-3': 'dizzy', 'agent-4': 'sick', 'agent-5': 'in_love',
    }));
    await page.evaluate(() => {
      const g = globalThis as unknown as DemoGlobals;
      const at = g.__aislandLineup!;
      g.__aislandWorldView!.camera.position.set(at.x, at.h + 2.6, at.y + 5.5);
      g.__aislandWorldView!.controls.target.set(at.x, at.h + 0.8, at.y);
      g.__aislandWorldView!.controls.update();
    });
    await page.waitForTimeout(800);
    writeFileSync('test-results/faces-body-states.png', await canvas.screenshot());
    await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.setClock(22, 'night'));
    await page.waitForTimeout(600);
    writeFileSync('test-results/faces-body-states-night.png', await canvas.screenshot());
  } finally {
    await app.close();
  }
});

test('"Agents notice looks": the switch and its help, the looks help lines, the report tag and the Models filter', async () => {
  test.setTimeout(150_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByLabel('Run name').fill('Noticed looks');
    await chooseDemo(page, /Fake explorer/);
    await page.getByRole('button', { name: 'Add agent' }).click();
    await page.getByLabel('Memory check at the end').uncheck();
    const card = page.getByTestId('setup-agent-agent-1');
    const looksHelp = card.getByTestId('looks-help');
    await expect(looksHelp).toHaveText("Only how it's drawn on the island. The agents aren't told.");

    await openExtras(page);                                   // the rules fold under the agents (audit P1-1a)
    const toggle = page.getByRole('checkbox', { name: /^Agents notice looks/ });
    await expect(toggle).not.toBeChecked();
    await toggle.check();
    await expect(page.getByText('Other agents are told how each agent looks. Leave off to keep looks out of the experiment.')).toBeVisible();
    // Both help lines come from the one list of what agents are told (Rulings KA, KB): skin tone and build included.
    await expect(looksHelp).toHaveText("Every agent is told its own and the others' height, build, skin tone, hair, outfit and accessory.");
    await toggle.scrollIntoViewIfNeeded();
    await shot(page, 'notice-looks-switch');
    await card.getByRole('button', { name: 'Change looks' }).click();
    const dialog = page.getByRole('dialog', { name: "Red's looks" });
    await expect(dialog.getByTestId('looks-editor-help')).toHaveText(
      "How Red is drawn on the island. Agents notice looks is on. Every agent is told Red's height, build, skin tone, hair, outfit and accessory. It doesn't change anything they can do.",
    );
    await page.keyboard.press('Escape');

    await pressStart(page);
    await page.waitForTimeout(3000);
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 60_000 });
    await expect(report.getByTestId('looks-tag')).toHaveText('Agents noticed looks');
    await shot(page, 'notice-looks-report');

    // The log: a sighting of the other agent carries its look, skin tone and build included (Ruling KB). The prompt's own-look
    // line is pinned by the unit tests (notice-looks.test.ts).
    const runs = join(userData, 'runs');
    const [id] = readdirSync(runs).filter((d) => !d.startsWith('.'));
    const events = readFileSync(join(runs, id, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { type: string; observation?: string });
    expect(events.some((e) => e.type === 'decision' && /\(agent; [a-z ]+, [a-z]+ build, [a-z ]+ skin, /.test(e.observation ?? ''))).toBe(true);

    // Models: Any shows the run; Off hides it; On shows it, marked.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Models' }).click();
    const row = page.getByTestId('model-fake');
    await expect(row).toBeVisible();
    await page.getByText('More filters', { exact: true }).click();              // U-I11: the rarer filters are folded
    const filter = page.getByRole('group', { name: 'Looks noticed' });
    await filter.getByRole('radio', { name: 'Off' }).check();
    await expect(row).toHaveCount(0);
    await filter.getByRole('radio', { name: 'On' }).check();
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'fake' }).click();
    await expect(page.getByTestId('model-run-looks')).toHaveText('Agents noticed looks');
    await shot(page, 'notice-looks-models');
  } finally {
    await app.close();
  }
});
