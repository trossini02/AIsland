import { test, expect, type Locator, type Page } from '@playwright/test';
import { BIG_START_MS, chooseDemo, launchApp, pressStart, shot } from './helpers';

// Task 8.0c (spec §14.1, §14.4; Rulings FA, IT, IU): each agent's looks, the Looks editor, and the new agent model.

type LiveGlobals = {
  __aislandWorldReady?: boolean; __aislandFps?: number;
  __aislandLiveView?: { agentParts(id: string): string[] };
};
type DemoGlobals = {
  location: { search: string }; __aislandWorldReady?: boolean;
  __aislandWorldView?: {
    setClock(h: number, p: string): void; agentParts(id: string): string[];
    camera: { position: { set(x: number, y: number, z: number): void } }; controls: { target: { set(x: number, y: number, z: number): void }; update(): void };
  };
  __aislandLineup?: { x: number; y: number; h: number };
};

/** Presses Tab until `target` has focus (at most `max` presses): the way a keyboard user reaches it. */
async function tabTo(page: Page, target: Locator, max = 40): Promise<void> {
  for (let i = 0; i < max; i++) {
    if (await target.evaluate((el) => el === (el as unknown as { ownerDocument: { activeElement: unknown } }).ownerDocument.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  await expect(target).toBeFocused();
}

/** Presses ArrowRight in a radio group until the option named `name` is the checked one. */
async function arrowTo(page: Page, group: Locator, name: string): Promise<void> {
  const option = group.getByRole('radio', { name, exact: true });
  for (let i = 0; i < 12 && !(await option.isChecked()); i++) await page.keyboard.press('ArrowRight');
  await expect(option).toBeChecked();
  await expect(option).toBeFocused();
}

const SETTLE_MS = 400;
async function shots(page: Page, name: string, target?: Locator): Promise<void> {
  const take = async (n: string): Promise<void> => {
    await page.waitForTimeout(SETTLE_MS);
    if (target) { const { writeFileSync, mkdirSync } = await import('node:fs'); mkdirSync('test-results', { recursive: true }); writeFileSync(`test-results/${n}.png`, await target.screenshot()); }
    else await shot(page, n);
  };
  await take(name);
  await page.emulateMedia({ colorScheme: 'dark' });
  await take(`${name}-dark`);
  await page.emulateMedia({ colorScheme: 'light' });
}

test("the Looks editor by keyboard alone: Randomise, Reset, Red's hair and outfit, and the live model wears them", async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake explorer/);
    const card = page.getByTestId('setup-agent-agent-1');
    const looks = card.getByRole('group', { name: 'Looks' });
    const summary = looks.getByTestId('looks-summary');
    const DEFAULT = 'Medium height, regular build, light skin, short dark brown hair, red shirt and trousers';
    await expect(summary).toHaveText(DEFAULT);

    // Open the editor from the keyboard: focus starts inside it, on the first row's choice.
    const open = looks.getByRole('button', { name: 'Change looks' });
    await open.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: "Red's looks" });
    await expect(dialog).toBeVisible();
    const said = dialog.getByTestId('looks-description');
    await expect(said).toHaveText(DEFAULT);
    await expect(dialog.getByRole('radiogroup', { name: 'Skin' }).getByRole('radio', { checked: true })).toBeFocused();

    // Randomise always changes the look; Reset brings back Red's own.
    await tabTo(page, dialog.getByRole('button', { name: 'Randomise' }));
    await page.keyboard.press('Enter');
    await expect(said).not.toHaveText(DEFAULT);
    await page.keyboard.press('Enter');                                       // again: still never the same look twice running
    const twice = (await said.textContent()) ?? '';
    await page.keyboard.press('Enter');
    await expect(said).not.toHaveText(twice);
    await tabTo(page, dialog.getByRole('button', { name: 'Reset' }));
    await page.keyboard.press('Enter');
    await expect(said).toHaveText(DEFAULT);

    // Hair and outfit, by Tab and the arrow keys.
    const hair = dialog.getByRole('radiogroup', { name: 'Hair', exact: true });
    await tabTo(page, hair.getByRole('radio', { checked: true }));
    await arrowTo(page, hair, 'Ponytail');
    const outfit = dialog.getByRole('radiogroup', { name: 'Outfit', exact: true });
    await tabTo(page, outfit.getByRole('radio', { checked: true }));
    await arrowTo(page, outfit, 'Dress');
    const colour = dialog.getByRole('radiogroup', { name: 'Hair colour' });
    await tabTo(page, colour.getByRole('radio', { checked: true }));
    await expect(colour.getByRole('radio', { checked: true })).toHaveAccessibleName('Dark brown');
    const CHOSEN = 'Medium height, regular build, light skin, dark brown hair in a ponytail, red dress';
    await expect(said).toHaveText(CHOSEN);
    await shots(page, 'looks-editor', dialog);

    // Done keeps it; focus goes back to the button that opened the editor.
    await tabTo(page, dialog.getByRole('button', { name: 'Done' }));
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
    await expect(summary).toHaveText(CHOSEN);

    // Cancel and Escape change nothing.
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await tabTo(page, dialog.getByRole('button', { name: 'Randomise' }));
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(summary).toHaveText(CHOSEN);

    // The live model wears it (the parts hook lists what was built).
    await pressStart(page);
    await page.waitForFunction(() => (globalThis as unknown as LiveGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
    const parts = await page.evaluate(() => (globalThis as unknown as LiveGlobals).__aislandLiveView!.agentParts('agent-1'));
    expect(parts.some((p) => p.startsWith('hair.ponytail.'))).toBe(true);
    expect(parts.some((p) => p.startsWith('outfit.dress.'))).toBe(true);
    expect(parts.some((p) => p.startsWith('hair.short.') || p.startsWith('outfit.shirt_trousers.'))).toBe(false);
    expect(parts).toContain('badge');
  } finally {
    await app.close();
  }
});

test('five agents on the Big island: each in its own default look, at 50 fps or more (Task 4.8)', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Big island/ }).check();
    await chooseDemo(page, /Fake society/);
    for (let i = 1; i < 5; i++) await page.getByRole('button', { name: 'Add agent' }).click();
    const summaries = page.getByTestId('looks-summary');
    await expect(summaries).toHaveCount(5);
    expect(new Set(await summaries.allInnerTexts()).size).toBe(5);
    await page.getByTestId('setup-agent-agent-1').scrollIntoViewIfNeeded();
    await shots(page, 'looks-setup-cards');

    // The tallest look with a hat and a bun still fits the preview, from the front and turned around; Cancel keeps Purple's own.
    const purple = page.getByTestId('setup-agent-agent-5');
    await purple.getByRole('button', { name: 'Change looks' }).click();
    const dialog = page.getByRole('dialog', { name: "Purple's looks" });
    await dialog.getByRole('radiogroup', { name: 'Hair', exact: true }).getByRole('radio', { name: 'Bun' }).check();
    await dialog.getByRole('radiogroup', { name: 'Accessory' }).getByRole('radio', { name: 'Straw hat' }).check();
    await shots(page, 'looks-editor-tall-hat', dialog);
    await dialog.getByRole('button', { name: 'Turn around' }).click();
    await page.waitForTimeout(300);                                            // the half turn takes 450 ms
    await shots(page, 'looks-editor-tall-hat-back', dialog);
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(purple.getByTestId('looks-summary')).toHaveText('Tall, regular build, lightest skin, long blonde hair, purple robe, scarf');

    await pressStart(page, BIG_START_MS);
    await page.waitForFunction(() => (globalThis as unknown as LiveGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
    await page.waitForTimeout(3000);
    const fps = await page.evaluate(() => (globalThis as unknown as LiveGlobals).__aislandFps ?? 0);
    console.log(`Big island with 5 agents: ${fps} fps after 3 s`);
    expect(fps).toBeGreaterThanOrEqual(50);
    const styles = await page.evaluate(() => ['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5']
      .map((id) => (globalThis as unknown as LiveGlobals).__aislandLiveView!.agentParts(id).find((p) => p.startsWith('hair.'))?.split('.')[1]));
    expect(styles).toEqual(['short', 'curly', 'ponytail', 'bun', 'long']);
  } finally {
    await app.close();
  }
});

for (const reduced of [false, true]) {
  test(`five agents side by side in the world demo, standing and in poses${reduced ? ' (reduced motion)' : ''}`, async () => {
    const { app, page } = await launchApp();
    try {
      await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
      for (const [poses, name] of [['idle', 'standing'], ['walk,sit,crouch,carry,climb', 'poses'], ['sleep,dead,jump,run,idle', 'poses-2']] as const) {
        await Promise.all([
          page.waitForURL((u) => u.search.endsWith(`lineup=${poses}`)),
          page.evaluate((p) => { (globalThis as unknown as DemoGlobals).location.search = `?view=world-demo&lineup=${p}`; }, poses),
        ]);
        await page.waitForFunction(() => (globalThis as unknown as DemoGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
        await page.evaluate(() => {
          const g = globalThis as unknown as DemoGlobals;
          const at = g.__aislandLineup!;
          g.__aislandWorldView!.camera.position.set(at.x, at.h + 2.2, at.y + 7.5);
          g.__aislandWorldView!.controls.target.set(at.x, at.h + 0.9, at.y);
          g.__aislandWorldView!.controls.update();
        });
        await page.waitForTimeout(800);
        const parts = await page.evaluate(() => ['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5']
          .map((id) => (globalThis as unknown as DemoGlobals).__aislandWorldView!.agentParts(id)));
        for (const p of parts) expect(p).toContain('badge');
        if (!reduced) {
          const { writeFileSync, mkdirSync } = await import('node:fs');
          mkdirSync('test-results', { recursive: true });
          writeFileSync(`test-results/looks-lineup-${name}.png`, await page.locator('canvas').screenshot());
          if (name === 'standing') {                                           // the island has no light and dark theme: its own night
            await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.setClock(22, 'night'));
            await page.waitForTimeout(800);
            writeFileSync('test-results/looks-lineup-night.png', await page.locator('canvas').screenshot());
          }
        }
      }
    } finally {
      await app.close();
    }
  });
}

test('opening the Looks editor many times never runs the page out of WebGL contexts, and the card pictures stay real', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  const warnings: string[] = [];
  page.on('console', (m) => { if (/WebGL|context lost/i.test(m.text())) warnings.push(m.text()); });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake explorer/);
    const card = page.getByTestId('setup-agent-agent-1');
    const open = card.getByRole('button', { name: 'Change looks' });
    for (let i = 0; i < 25; i++) {                                           // Chromium allows a page about 16 contexts
      await open.click();
      await expect(page.getByRole('dialog', { name: "Red's looks" })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await open.click();
    const dialog = page.getByRole('dialog', { name: "Red's looks" });
    await dialog.getByRole('radiogroup', { name: 'Hair', exact: true }).getByRole('radio', { name: 'Curly' }).check();
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(card.getByTestId('looks-summary')).toHaveText('Medium height, regular build, light skin, curly dark brown hair, red shirt and trousers');
    const src = (await card.locator('.looks-summary__thumb img').getAttribute('src')) ?? '';
    expect(warnings).toEqual([]);
    expect(src.length).toBeGreaterThan(3000);                                 // a blank picture of that size is about 1,200 characters
  } finally {
    await app.close();
  }
});

test('a saved look the app cannot draw, through "Run again with a change": New run opens, and Looks and Reset work (fix round 1, I1)', async () => {
  test.setTimeout(180_000);
  const first = await launchApp({ AISLAND_SIM_SPEED: '20' });
  const { userData } = first;
  try {
    const { page } = first;
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByLabel('Run name').fill('Odd looks');
    await chooseDemo(page, /Fake explorer/);
    await page.getByLabel('Memory check at the end').uncheck();
    await pressStart(page);
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    await expect(page.getByTestId('report')).toBeVisible({ timeout: 60_000 });
  } finally {
    await first.app.close();
  }

  // The saved setup is edited by hand: colours past the lists, a style that doesn't exist, a skin tone of the wrong type.
  const { readdirSync, readFileSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const runs = join(userData, 'runs');
  const [id] = readdirSync(runs).filter((d) => !d.startsWith('.'));
  const file = join(runs, id, 'config.json');
  const config = JSON.parse(readFileSync(file, 'utf8')) as { agents: { appearance: Record<string, unknown> }[] };
  config.agents[0].appearance = { ...config.agents[0].appearance, outfitColour: 12, hairColour: 'x', hair: 'mohawk', skin: -3 };
  writeFileSync(file, JSON.stringify(config));

  const { app, page } = await launchApp({ AISLAND_USER_DATA: userData });
  try {
    await page.getByRole('row', { name: /Odd looks/ }).getByRole('button', { name: 'Report' }).click();
    await page.getByTestId('report').getByRole('region', { name: 'Experiments' }).getByRole('button', { name: 'Run again with a change' }).click();
    const card = page.getByTestId('setup-agent-agent-1');
    const DEFAULT = 'Medium height, regular build, light skin, short dark brown hair, red shirt and trousers';
    await expect(card.getByTestId('looks-summary')).toHaveText(DEFAULT);
    await expect(page.getByTestId('start-problems')).toHaveCount(0);
    await card.getByRole('button', { name: 'Change looks' }).click();
    const dialog = page.getByRole('dialog', { name: "Red's looks" });
    await expect(dialog.getByTestId('looks-description')).toHaveText(DEFAULT);
    await dialog.getByRole('button', { name: 'Randomise' }).click();
    await dialog.getByRole('button', { name: 'Reset' }).click();
    await expect(dialog.getByTestId('looks-description')).toHaveText(DEFAULT);
    await dialog.getByRole('button', { name: 'Done' }).click();
    await expect(card.getByTestId('looks-summary')).toHaveText(DEFAULT);
  } finally {
    await app.close();
  }
});
