import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { launchApp } from './helpers';

// Task 8.0e (spec §14.4; Rulings FB, IX): pictures of the island's look, taken from the world demo with a fixed camera
// and clock, so a before and an after can be laid side by side: Full by day, close up late in the day, a forest, the Big
// village and its forest, the night, and the five agents by day and by night (faces and chest badges must stay readable).

type V3 = { set(x: number, y: number, z: number): void };
type DemoGlobals = {
  location: { search: string }; __aislandWorldReady?: boolean;
  __aislandStandH?: (x: number, y: number) => number;
  __aislandLineup?: { x: number; y: number; h: number };
  __aislandWorldView?: {
    setClock(h: number, p: string): void; camera: { position: V3 }; controls: { target: V3; update(): void };
    look: { shadows: boolean; shadowDraws: number; decor: number; bodyShadows: number; waterTime: number; swayTime: number };
    roofCuts: { id: string; fade: number }[];
  };
};

type Look = NonNullable<DemoGlobals['__aislandWorldView']>['look'];
const lookOf = (page: Page): Promise<Look> => page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.look);

/** A picture: the island, the hour, where the camera looks (map metres) and where it stands, relative to that spot. */
interface View { name: string; search: string; hour: number; at: [x: number, y: number] | 'lineup'; from: [dx: number, up: number, dy: number] }

const VIEWS: View[] = [
  { name: 'full-day', search: '', hour: 10, at: [0, 0], from: [62, 60, 70] },
  { name: 'full-house-afternoon', search: '', hour: 16, at: [14, 4], from: [18, 13, 22] },
  { name: 'full-forest', search: '', hour: 15, at: [-19, 10], from: [16, 12, 22] },
  { name: 'big-village', search: '&island=big', hour: 15, at: [27, 30], from: [36, 30, 46] },
  { name: 'big-village-close', search: '&island=big', hour: 15, at: [10, 49], from: [9, 6, 12] },
  { name: 'big-forest', search: '&island=big', hour: 15, at: [-45, 30], from: [26, 18, 30] },
  { name: 'full-night', search: '', hour: 23, at: [0, 0], from: [62, 60, 70] },
  { name: 'lineup-day', search: '&lineup=idle,walk,sit,carry,idle', hour: 10, at: 'lineup', from: [0, 2.2, 8] },
  { name: 'lineup-night', search: '&lineup=idle,walk,sit,carry,idle', hour: 23, at: 'lineup', from: [0, 2.2, 8] },
  // Task 3.2 (Ruling MM): the Full island's village with three roomy houses and with ten small ones.
  { name: 'full-village-3', search: '&homes=3', hour: 15, at: [6, 15], from: [14, 20, 24] },
  { name: 'full-village-10', search: '&homes=10', hour: 15, at: [3.5, 17], from: [16, 22, 26] },
  // Task 3.3: the Big island's homes 6 to 10 behind its five (from the south, and from the north over the back lane), and the
  // Classic island with three roomy houses, seven medium ones and ten small ones.
  { name: 'big-homes', search: '&island=big&homes=10', hour: 15, at: [12, 56], from: [14, 20, 24] },
  { name: 'big-homes-lane', search: '&island=big&homes=10', hour: 15, at: [6, 58], from: [-8, 14, -13] },
  { name: 'classic-village-3', search: '&island=classic&homes=3', hour: 15, at: [0, 0], from: [18, 26, 24] },
  { name: 'classic-village-7', search: '&island=classic&homes=7', hour: 15, at: [0, 0], from: [18, 26, 24] },
  { name: 'classic-village-10', search: '&island=classic&homes=10', hour: 15, at: [0, 0], from: [18, 26, 24] },
  // Task 3.5: home 1's door on the Full island with ten houses, shut and open (it is Red's: painted red).
  { name: 'door-shut', search: '&homes=10', hour: 15, at: [6, 10.75], from: [0, 1.6, 4] },
  { name: 'door-open', search: '&homes=10&doors=open', hour: 15, at: [6, 10.75], from: [0, 1.6, 4] },
  // Task 3.7: the common chest by the Full village square (ten houses).
  { name: 'common-chest', search: '&homes=10', hour: 15, at: [8, 15], from: [0, 2, 3] },
  // Task 3.11: all ten agents side by side, each in its own colour.
  { name: 'lineup-ten', search: '&lineup=idle&count=10', hour: 10, at: 'lineup', from: [0, 3, 14] },
];

async function openDemo(page: Page, search: string): Promise<void> {
  const want = `?view=world-demo${search}`;
  await page.evaluate((s) => { (globalThis as unknown as DemoGlobals).location.search = s; }, want);
  await page.waitForURL((u) => u.search === want);                  // the new page, not the island before it
  await page.waitForFunction(() => (globalThis as unknown as DemoGlobals).__aislandWorldReady === true, null, { timeout: 60_000 });
}

/** How many different colours a picture shows at nine spread-out points (a blank canvas shows one). */
function coloursIn(png: Buffer): number {
  const img = PNG.sync.read(png);
  const seen = new Set<string>();
  for (const fy of [0.2, 0.5, 0.8]) {
    for (const fx of [0.2, 0.5, 0.8]) {
      const i = (Math.floor(fy * img.height) * img.width + Math.floor(fx * img.width)) * 4;
      seen.add(`${img.data[i]},${img.data[i + 1]},${img.data[i + 2]}`);
    }
  }
  return seen.size;
}

async function aim(page: Page, v: View): Promise<void> {
  await page.evaluate(({ hour, at, from }) => {
    const g = globalThis as unknown as DemoGlobals;
    const view = g.__aislandWorldView!;
    const spot = at === 'lineup' ? g.__aislandLineup! : { x: at[0], y: at[1], h: g.__aislandStandH!(at[0], at[1]) };
    const lookH = at === 'lineup' ? spot.h + 0.95 : spot.h;
    view.setClock(hour, hour >= 20 || hour < 5 ? 'night' : 'day');
    view.controls.target.set(spot.x, lookH, spot.y);
    view.camera.position.set(spot.x + from[0], lookH + from[1], spot.y + from[2]);
    view.controls.update();
  }, { hour: v.hour, at: v.at, from: v.from });
}

test("the island's look: the twenty pictures, each with its shadows and a real picture", async () => {
  test.setTimeout(240_000);
  const { app, page } = await launchApp();                          // one launch; each island (or the lineup) loads once
  try {
    mkdirSync('test-results', { recursive: true });
    for (const search of [...new Set(VIEWS.map((v) => v.search))]) {
      await openDemo(page, search);
      for (const v of VIEWS.filter((w) => w.search === search)) {
        await aim(page, v);
        await page.waitForTimeout(1500);
        const png = await page.locator('canvas').screenshot();
        writeFileSync(`test-results/world-look-${v.name}.png`, png);
        expect((await lookOf(page)).shadows, v.name).toBe(true);
        expect(coloursIn(png), v.name).toBeGreaterThanOrEqual(3);
        // Task 5.8: a low look at a house from outside keeps its roof on.
        if (v.name === 'big-village-close') {
          expect(await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.roofCuts), v.name).toEqual([]);
        }
      }
    }
  } finally {
    await app.close();
  }
});

test("the island's look: shadows drawn again only when the light moves, decorations, and water and tufts that move", async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  try {
    await openDemo(page, '');
    await page.waitForTimeout(1500);
    const first = await lookOf(page);
    expect(first.shadows).toBe(true);
    expect(first.decor).toBeGreaterThan(3000);                      // tufts, leaves, frames and eaves on the Full island
    expect(first.bodyShadows).toBe(5);                               // the two walkers and the three zombies
    // The light stands still: the shadows are not drawn again frame after frame.
    await page.waitForTimeout(1000);
    const still = await lookOf(page);
    expect(still.shadowDraws).toBe(first.shadowDraws);
    expect(still.waterTime).toBeGreaterThan(first.waterTime);
    expect(still.swayTime).toBeGreaterThan(first.swayTime);
    // The light moves with the clock: the shadows follow it.
    await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.setClock(15, 'day'));
    await expect.poll(async () => (await lookOf(page)).shadowDraws).toBeGreaterThan(still.shadowDraws);
  } finally {
    await app.close();
  }
});

test("the island's look under reduced motion: the water and the tufts stand still, the shadows stay", async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openDemo(page, '');
    await page.waitForTimeout(2000);
    const look = await lookOf(page);
    expect(look.waterTime).toBe(0);
    expect(look.swayTime).toBe(0);
    expect(look.shadows).toBe(true);
    expect(look.decor).toBeGreaterThan(3000);
  } finally {
    await app.close();
  }
});

// Task 8.1 (the deferred minor from Task 8.0d): faces must read on every look. Close-ups of the five in a row on all six
// skin tones (darkest first, then the lightest), with and without glasses, open eyes and shut ones, by day and by night.
// It only takes the pictures (and checks each is a real one); whether the faces read is checked by eye on them, and the
// colours are pinned by agentModel.test.ts (eye whites, lids, frames).
test('pictures of the faces on every skin tone, with and without glasses (Task 8.1)', async () => {
  test.setTimeout(240_000);
  const { app, page } = await launchApp();
  try {
    mkdirSync('test-results', { recursive: true });
    for (const skins of ['5,4,3,2,1', '0,1,2,3,4']) {
      for (const accessory of ['none', 'glasses']) {
        for (const face of ['neutral', 'happy', 'asleep']) {
          await openDemo(page, `&lineup=idle&skins=${skins}&accessory=${accessory}&face=${face}`);
          for (const hour of [10, 23]) {
            await page.evaluate((h) => {
              const g = globalThis as unknown as DemoGlobals;
              const view = g.__aislandWorldView!;
              const spot = g.__aislandLineup!;
              view.setClock(h, h >= 20 ? 'night' : 'day');
              view.controls.target.set(spot.x, spot.h + 1.5, spot.y);
              view.camera.position.set(spot.x, spot.h + 1.75, spot.y + 4.6);
              view.controls.update();
            }, hour);
            await page.waitForTimeout(700);
            const png = await page.locator('canvas').screenshot();
            writeFileSync(`test-results/faces-${skins.replace(/,/g, '')}-${accessory}-${face}-${hour >= 20 ? 'night' : 'day'}.png`, png);
            expect(coloursIn(png)).toBeGreaterThanOrEqual(3);
          }
        }
      }
    }
  } finally {
    await app.close();
  }
});

// Task 8.1: things in hands (the newest in the right, the one before in the left; a big rock against the chest in the carry
// pose), and name tags that hide behind the mountain but not in the open.
test('held things are drawn in the hands, and name tags hide behind the mountain (Task 8.1)', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  try {
    mkdirSync('test-results', { recursive: true });
    await openDemo(page, '&lineup=idle,carry,walk,idle,idle&held=shell+ball,big_rock,stick,fish+seed,flute');
    type Held = DemoGlobals & { __aislandWorldView?: { agentParts(id: string): string[]; tagsBehind: string[] } };
    const parts = (id: string): Promise<string[]> =>
      page.evaluate((a) => (globalThis as unknown as Held).__aislandWorldView!.agentParts(a).filter((p) => p.startsWith('held.')), id);
    expect((await parts('agent-1')).sort()).toEqual(['held.left', 'held.right']);
    expect(await parts('agent-2')).toEqual(['held.right']);                     // the big rock, against the chest
    for (const hour of [10]) {
      await page.evaluate((h) => {
        const g = globalThis as unknown as DemoGlobals;
        const view = g.__aislandWorldView!;
        const spot = g.__aislandLineup!;
        view.setClock(h, 'day');
        view.controls.target.set(spot.x, spot.h + 1.1, spot.y);
        view.camera.position.set(spot.x + 1.5, spot.h + 2.2, spot.y + 5.2);
        view.controls.update();
      }, hour);
      await page.waitForTimeout(800);
      writeFileSync('test-results/held-things-day.png', await page.locator('canvas').screenshot());
    }
    // In the open, from the south, every tag shows; from low on the far side of the mountain, the mountain hides them all.
    const behind = (): Promise<string[]> => page.evaluate(() => (globalThis as unknown as Held).__aislandWorldView!.tagsBehind);
    await expect.poll(behind).toEqual([]);
    await page.evaluate(() => {
      const g = globalThis as unknown as DemoGlobals;
      const view = g.__aislandWorldView!;
      const spot = g.__aislandLineup!;
      view.controls.target.set(spot.x, spot.h + 1.5, spot.y);
      view.camera.position.set(spot.x, spot.h + 6, spot.y - 75);
      view.controls.update();
    });
    await expect.poll(async () => (await behind()).sort(), { timeout: 5_000 }).toEqual(['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5']);
    writeFileSync('test-results/tags-behind-mountain.png', await page.locator('canvas').screenshot());
  } finally {
    await app.close();
  }
});
