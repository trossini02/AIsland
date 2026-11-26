import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { PNG } from 'pngjs';
import { B } from '../src/shared/blocks';
import { bigWorld } from '../src/shared/config';
import { generateWorld } from '../src/sim/worldgen';
import { AGENT_COLOURS } from '../src/renderer/src/world/agentColours';
import { buildingsOf } from '../src/renderer/src/world/buildings';
import type { Frame, RunEvent } from '../src/shared/events';
import { FX_EVENTS, fxFrom, type WorldFx } from '../src/shared/fx';
import { chooseDemo, launchApp, pressStart, showAllHighlights } from './helpers';

// Task 5.1 (owner-feedback Stage 5): every picture of the looks-and-movement work, and the frame-time probe. The pictures
// come from the world demo's scenes (`?view=world-demo&scene=<name>`) with a fixed camera and a frozen clock, so a "before"
// and an "after" can be laid side by side. Run it after a build: `npm run build && npx playwright test e2e/stage5-looks.spec.ts`.
// It writes test-results/stage5-<name>.png and test-results/stage5-perf.json. Later tasks add rows to SHOTS. Task 5.12: the
// frame time is the median of five runs (Ruling LK), with ten agents, and Review Focus 3's crowd (stage5-perf-crowd.json).

type V3 = { x: number; y: number; z: number; set(x: number, y: number, z: number): void };
type P3 = { x: number; y: number; h: number };
type Camera = { at: [number, number]; from: [number, number, number]; hour: number; phase: string };
type DemoGlobals = {
  location: { search: string }; __aislandWorldReady?: boolean;
  __aislandStandH?: (x: number, y: number) => number;
  __aislandDrop?: { x: number; y: number } | null;
  __aislandScene?: { camera: Camera; step: number; play?: () => void };
  __aislandWorldView?: {
    setClock(h: number, p: string): void; camera: { position: V3 }; controls: { target: V3; update(): void };
    stepFor(seconds: number, fps?: number): void; resumeLoop(): void;
    frameStats: { fps: number; tickMs: number; drawCalls: number; triangles: number };
    roofCuts: { id: string; fade: number }[];
    followDistance: number | null;
    setPickMode(cb: ((p: { x: number; y: number }) => void) | null): void;
    fxPlayed: { strike: number; gesture: number; bolt: number; lift: number };
    agentParts(id: string): string[];
    buildingPieces(id: string): { kind: string; colour: number }[];
    applyDelta(d: unknown): void;
    pushFrame(f: unknown): void;
    drawnPosition(id: string): P3 | null;
    fireCount: number; firesDrawn: number;
    propPieces: { kind: string; x: number; y: number; z: number; sx: number; sy: number; sz: number }[];
    propHiddenCells: number[];
  };
};

/**
 * A picture: the scene's name, the demo's query string, and, if a task needs it, a different camera, its own `play`
 * (a script run in the page, after the scene's) and how many seconds to run.
 */
interface Shot { name: string; search: string; camera?: Partial<Camera>; play?: string; step?: number; fps?: number; reducedMotion?: boolean }

const SCENES = [
  'house-outside', 'house-inside', 'door', 'bed', 'bed-partners', 'chest-open', 'attack', 'attack-zombie-hits', 'market', 'onsen', 'port', 'village-night', 'village-crowd', 'big-town',
];
const SHOTS: Shot[] = [
  ...SCENES.map((name) => ({ name, search: `&scene=${name}` })),
  // Task 5.4: five moves side by side (the lineup's own camera, from 8 m in front, at 10:00), played from a fixed start.
  { name: 'lineup-moves', search: '&lineup=walk,run,jump,climb_down,sleep' },
  // Task 5.5: one burst of each particle kind in a row (close camera), 0.15 s after they go off.
  { name: 'burst', search: '&lineup=idle&burst=chips,stone,dirt,sparks,splash,dust,sand,petals' },
  // Task 5.6: the nine jobs, five at a time, with the tools in hand. The lineup's play runs 3.28 s of the jobs; each `step`
  // runs on to a moment just after strokes land, so their particles are in the air: work-1 9.85 s in (the axe's chips 0.15 s
  // after a chop, the pickaxe's stone 0.28 s after its blow, the picked petals just off), work-2 4.55 s in (the hammer's dust
  // 0.06 s and the crafter's 0.26 s after theirs). They are seen from the south-east, so the strokes and the tools show side
  // on; work-2 stands at the pond's edge, so the line shows.
  { name: 'work-1', search: '&lineup=chop,mine,dig,gather,pick&held=axe,pickaxe,,,', step: 6.5667, camera: { from: [3.5, 2.0, 5] } },
  { name: 'work-2', search: '&lineup=fish,cook,craft,build,idle&held=fishing_rod,,,,&at=pond', step: 1.2667, camera: { from: [5, 2.6, 7.5] } },
  { name: 'held-tools', search: '&lineup=idle&held=axe,pickaxe,fishing_rod,stick,fish', camera: { from: [3.5, 1.6, 4.5] } },
  // Task 5.7 (fix round 1): one falling, halfway down (it drops dead on the play's last frame, which the picture reaches
  // 0.33 s on; 0.42 s into its 0.6 s topple), one knocked down and one dead, on the three spots where a body lies straight,
  // seen from the south-west, so the fall shows side on.
  { name: 'falls', search: '&lineup=fall,knocked,dead,idle,idle', step: 0.75, camera: { at: [-2.6, 28.4], from: [-2.6, 4.6, 3.6] } },
  // Task 5.7 (fix round 1): the swing with a stick (a slash) and with nothing in hand (a punch), two frames after the hit.
  { name: 'attack-stick', search: '&scene=attack&held=stick', step: 0.3 },
  { name: 'attack-fist', search: '&scene=attack&held=', step: 0.3 },
  // The zombie's hit under reduced motion: no lunge, no flinch; the red flash still shows.
  { name: 'attack-zombie-hits-reduced', search: '&scene=attack-zombie-hits', reducedMotion: true },
  // The red flash at night and at noon, on the zombie (the agent's hit) and on the agent (the zombie's).
  { name: 'attack-night', search: '&scene=attack', camera: { hour: 22, phase: 'night' } },
  { name: 'attack-noon', search: '&scene=attack', camera: { hour: 12, phase: 'day' } },
  { name: 'attack-zombie-hits-night', search: '&scene=attack-zombie-hits', camera: { hour: 22, phase: 'night' } },
  { name: 'attack-zombie-hits-noon', search: '&scene=attack-zombie-hits', camera: { hour: 12, phase: 'day' } },
  // Task 5.8: home 1 while the camera follows agent 1 at its table, from 16 m, and the Full island's village from 40 m at
  // 15:00, every roof on. Fix round 1 (review Important 1): house-follow looks down 41°, under the 45° at which looking
  // down cuts a roof by itself, so only the follow can open home 1 there.
  { name: 'house-follow', search: '&scene=house-inside', camera: { from: [6.5, 10.5, 10] }, play: "view.follow('agent-1')", step: 0.6 },
  { name: 'village-roofs', search: '&scene=port', camera: { at: [3.5, 15], from: [16, 26, 26], hour: 15, phase: 'day' } },
  // Task 5.10: home 1 from outside at 22:00, its windows glowing warm; the roof stays on (a low, level look).
  { name: 'house-night', search: '&scene=house-outside', camera: { hour: 22, phase: 'night' } },
  // Task 5.12 (from Task 5.8's review): home 1's roof half faded. The camera starts low and level (the roof on), then moves
  // to house-inside's steep look and the picture is taken one frame of 26 ms on, 0.13 of the way through the 0.2 s fade,
  // which the strong ease-out brings to half.
  {
    name: 'house-fade-half', search: '&scene=house-inside', camera: { from: [-6, 1.5, -9] },
    play: 'const t = view.controls.target; view.camera.position.set(t.x - 2, t.y + 6.5, t.z - 3.5); view.controls.update();',
    step: 0.026, fps: 1 / 0.026,
  },
  // Task 5.11: the onsen at 22:00, its stone lanterns lit (big-town is a scene of its own, in SCENES); and the market from
  // its front, low, where the path comes in: the sign under the awning's low edge and the goods under it, which the
  // scene's own camera (behind the stall, over its high back edge) can't see.
  { name: 'onsen-night', search: '&scene=onsen', camera: { hour: 22, phase: 'night' } },
  { name: 'market-front', search: '&scene=market', camera: { from: [-6.5, 1.4, 2.5] } },
  // The town's doors all face the square, away from big-town's camera: the shop's sign from the square; the square from its
  // south side, the library's board on the left, the police station's lamp on the right, the hall's cupola ahead; and the
  // police station's door at night, its lamp lit.
  { name: 'big-town-shop', search: '&scene=big-town', camera: { at: [28, 34], from: [-2.5, 2.2, -7] } },
  { name: 'big-town-square', search: '&scene=big-town', camera: { at: [28, 20], from: [0, 7, 15] } },
  { name: 'big-town-police-night', search: '&scene=big-town', camera: { at: [43, 21.5], from: [-5.5, 1.6, 2.5], hour: 22, phase: 'night' } },
];
/**
 * Which roofs are cut once a picture has settled (Task 5.8): home 1's (its door is door#5 on the Big island, after the town
 * hall's, the police station's, the library's and the shop's) where the camera follows someone in or looks down at it from
 * close by; none where it looks at a house from outside, or at the village from afar. A later task whose picture is not
 * taken yet lists it in PENDING; any other name here with no picture fails.
 */
const HOME_1_CUT = [{ id: 'door#5', fade: 1 }];
const ROOF_CUTS: Record<string, { id: string; fade: number }[]> = {
  'house-inside': HOME_1_CUT, 'house-follow': HOME_1_CUT, bed: HOME_1_CUT, 'bed-partners': HOME_1_CUT,
  'house-outside': [], 'house-night': [], door: [], 'village-roofs': [], 'village-night': [], 'big-town': [],
  'village-crowd': HOME_1_CUT,                                      // Task 5.12: the roof cut over two sleepers
};
/** The pictures of a roof part way through its fade (Task 5.12): which, and the fade's bounds. */
const HALF_FADES: Record<string, { id: string; min: number; max: number }> = { 'house-fade-half': { id: 'door#5', min: 0.4, max: 0.6 } };
/** The roof checks whose pictures a later task adds (fix round 1, review minor 3): none now (5.10 took house-night). */
const PENDING: string[] = [];
/** The pictures taken while the camera follows someone (fix round 1, review Important 1): the view must really follow. */
const FOLLOWING = new Set(['house-follow']);
/**
 * The pictures where a drop aimed at the middle of the view goes through a cut roof (fix round 1, review minor 2): it lands
 * on the floor under the roof, where the line from the camera through the point it looks at meets the floor.
 */
const DROPS_THROUGH = new Set(['house-inside']);
/** Parts some agents draw when a picture is taken (Task 5.6): the tool in the chopper's and the miner's hand, the fisher's line. */
const PARTS_AFTER: Record<string, Record<string, string[]>> = {
  'work-1': { 'agent-1': ['held.right'], 'agent-2': ['held.right'] },
  'attack-stick': { 'agent-1': ['held.right'] },
  'work-2': { 'agent-1': ['held.right', 'fishing.line', 'fishing.bobber'] },
  'held-tools': Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`agent-${n}`, ['held.right']])),
};
/** The effects a scene's play has played by the time its picture is taken (Task 5.3: the attack's strike reaches the island). */
const ONE_STRIKE = { strike: 1, gesture: 0, bolt: 0, lift: 0 };
const FX_AFTER: Record<string, { strike: number; gesture: number; bolt: number; lift: number }> = Object.fromEntries([
  'attack', 'attack-zombie-hits', 'attack-stick', 'attack-fist', 'attack-zombie-hits-reduced', 'attack-night', 'attack-noon',
  'attack-zombie-hits-night', 'attack-zombie-hits-noon',
].map((name) => [name, ONE_STRIKE]));

/**
 * A drop at the middle of the canvas (Task 5.8 fix round 1): where it lands, and where the line from the camera through the
 * point it looks at meets the floor there.
 */
async function dropAtMiddle(page: Page): Promise<{ drop: { x: number; y: number } | null; floor: { x: number; y: number } }> {
  await page.evaluate(() => {
    const g = globalThis as unknown as DemoGlobals;
    g.__aislandDrop = null;
    g.__aislandWorldView!.setPickMode((p) => { g.__aislandDrop = p; });
  });
  const box = (await page.locator('canvas').boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  return page.evaluate(() => {
    const g = globalThis as unknown as DemoGlobals;
    const view = g.__aislandWorldView! as unknown as { setPickMode(cb: null): void; controls: { target: { x: number; y: number; z: number } }; camera: { position: { x: number; y: number; z: number } } };
    view.setPickMode(null);
    const t = view.controls.target, c = view.camera.position;
    const k = (t.y - g.__aislandStandH!(t.x, t.z)) / (c.y - t.y);
    return { drop: g.__aislandDrop ?? null, floor: { x: t.x - (c.x - t.x) * k, y: t.z - (c.z - t.z) * k } };
  });
}

async function openDemo(page: Page, search: string): Promise<void> {
  const want = `?view=world-demo${search}`;
  await page.evaluate((s) => { (globalThis as unknown as DemoGlobals).location.search = s; }, want);
  await page.waitForURL((u) => u.search === want);                  // the new page, not the island before it
  await page.waitForFunction(() => (globalThis as unknown as DemoGlobals).__aislandWorldReady === true, null, { timeout: 90_000 });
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

/** Sets the hour and aims the camera at the scene's spot (map metres), standing at its offset from there. */
async function aim(page: Page, camera?: Partial<Camera>): Promise<void> {
  await page.evaluate((over) => {
    const g = globalThis as unknown as DemoGlobals;
    const view = g.__aislandWorldView!;
    const c = { ...g.__aislandScene!.camera, ...over };
    const lookH = g.__aislandStandH!(c.at[0], c.at[1]) + 0.8;
    view.setClock(c.hour, c.phase);
    view.controls.target.set(c.at[0], lookH, c.at[1]);
    view.camera.position.set(c.at[0] + c.from[0], lookH + c.from[1], c.at[1] + c.from[2]);
    view.controls.update();
  }, camera ?? {});
}

test('every roof check has its picture, or is waiting for the task that adds it', () => {
  const names = new Set(SHOTS.map((s) => s.name));
  for (const name of Object.keys(ROOF_CUTS)) expect(names.has(name) || PENDING.includes(name), `a picture for ${name}`).toBe(true);
  for (const name of PENDING) expect(names.has(name), `${name} is taken now: take it off PENDING`).toBe(false);
  for (const name of Object.keys(HALF_FADES)) expect(names.has(name), `a picture for ${name}`).toBe(true);
});

test('the Stage 5 pictures', async () => {
  test.setTimeout(480_000);
  const { app, page } = await launchApp();                          // one launch; each scene loads once
  // STAGE5_SHOTS=a,b takes only those pictures (while working on them); every check still runs on each.
  const only = process.env.STAGE5_SHOTS?.split(',');
  try {
    mkdirSync('test-results', { recursive: true });
    for (const shot of SHOTS.filter((s) => !only || only.includes(s.name))) {
      await page.emulateMedia({ reducedMotion: shot.reducedMotion ? 'reduce' : 'no-preference' });
      await openDemo(page, shot.search);
      await aim(page, shot.camera);
      await page.waitForTimeout(1500);
      const played = await page.evaluate(({ script, step, fps }) => {
        const g = globalThis as unknown as DemoGlobals;
        const scene = g.__aislandScene!;
        const hasPlay = !!scene.play || !!script;
        if (!hasPlay) return false;
        scene.play?.();
        if (script) new Function('view', script)(g.__aislandWorldView);
        g.__aislandWorldView!.stepFor(step ?? scene.step, fps ?? undefined);   // the loop stops: the picture is the same every time
        return true;
      }, { script: shot.play ?? null, step: shot.step ?? null, fps: shot.fps ?? null });
      const png = await page.locator('canvas').screenshot();
      writeFileSync(`test-results/stage5-${shot.name}.png`, png);
      expect(coloursIn(png), `${shot.name} (played: ${played})`).toBeGreaterThanOrEqual(3);
      const fx = FX_AFTER[shot.name];
      if (fx) expect(await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.fxPlayed), `${shot.name} effects`).toEqual(fx);
      const cuts = ROOF_CUTS[shot.name];
      if (cuts) expect(await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.roofCuts), `${shot.name} roofs cut`).toEqual(cuts);
      const half = HALF_FADES[shot.name];
      if (half) {
        const now = await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.roofCuts);
        expect(now.map((c) => c.id), `${shot.name} roofs fading`).toEqual([half.id]);
        expect(now[0].fade, `${shot.name}: half faded`).toBeGreaterThan(half.min);
        expect(now[0].fade, `${shot.name}: half faded`).toBeLessThan(half.max);
      }
      if (FOLLOWING.has(shot.name)) {
        expect(await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.followDistance), `${shot.name} follows`).not.toBeNull();
      }
      if (DROPS_THROUGH.has(shot.name)) {
        const { drop, floor } = await dropAtMiddle(page);
        expect(drop, `${shot.name}: a drop lands`).not.toBeNull();
        expect(Math.hypot(drop!.x - floor.x, drop!.y - floor.y), `${shot.name}: the drop lands on the floor, not the cut roof`).toBeLessThan(0.4);
      }
      for (const [id, parts] of Object.entries(PARTS_AFTER[shot.name] ?? {})) {
        const drawn = await page.evaluate((a) => (globalThis as unknown as DemoGlobals).__aislandWorldView!.agentParts(a), id);
        for (const part of parts) expect(drawn, `${shot.name}: ${id} draws ${part}`).toContain(part);
      }
      if (played) await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.resumeLoop());
    }
  } finally {
    await app.close();
  }
});

test("a home that changes hands has its shutters painted in its new owner's colour (Task 5.10 fix round 1)", async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  try {
    // house-outside: the Big island, home 1 (its door is door#5) Red's. A run's delta gives it to Blue.
    await openDemo(page, '&scene=house-outside');
    const shutters = (): Promise<number[]> => page.evaluate(() => [...new Set((globalThis as unknown as DemoGlobals).__aislandWorldView!
      .buildingPieces('door#5').filter((p) => p.kind === 'shutter').map((p) => p.colour))]);
    expect(await shutters()).toEqual([AGENT_COLOURS.red]);
    await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.applyDelta({
      blocks: [], itemsAdded: [], itemsRemoved: [], objectsRemoved: [], fires: { started: [], ended: [] },
      objectsChanged: [{
        id: 'home#1', kind: 'home', name: 'home 1', pos: { x: 1.5, y: 49.5, h: 1 }, radius: 3.5,
        state: { slot: 1, owner: 'agent-2', area: { x0: -2, x1: 5, y0: 46, y1: 53 } },
      }],
    }));
    expect(await shutters()).toEqual([AGENT_COLOURS.blue]);
  } finally {
    await app.close();
  }
});

test('the same picture twice after a frozen run: stepFor is repeatable', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp();
  try {
    await openDemo(page, '&scene=house-outside');
    await aim(page);
    await page.waitForTimeout(1500);
    const take = async (): Promise<Buffer> => {
      await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.stepFor(0.25));
      return page.locator('canvas').screenshot();
    };
    const a = await take();
    // A second run on a fresh page lands on the same clock, so the water and the breeze stand at the same point.
    await openDemo(page, '&scene=house-outside');
    await aim(page);
    await page.waitForTimeout(3000);                                // a different real time before the freeze
    const b = await take();
    // The same to the eye: a handful of pixels may differ (the real time before the freeze moves a speck or two).
    const [pa, pb] = [PNG.sync.read(a), PNG.sync.read(b)];
    let different = 0;
    for (let i = 0; i < pa.data.length; i += 4) {
      if (pa.data[i] !== pb.data[i] || pa.data[i + 1] !== pb.data[i + 1] || pa.data[i + 2] !== pb.data[i + 2]) different++;
    }
    expect(different).toBeLessThan(200);                            // of 1.2 million; a run showed 15
  } finally {
    await app.close();
  }
});

type Stats = { fps: number; tickMs: number; drawCalls: number; triangles: number };
/** village-five's draw calls before Stage 5: Task 5.1's 376, the same in all five runs of Task 5.12's before build (7d1b240). */
const BEFORE_FIVE_DRAW_CALLS = 376;
const median = (xs: number[]): number => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const medianOf = (runs: Stats[]): Stats => ({
  fps: median(runs.map((r) => r.fps)), tickMs: median(runs.map((r) => r.tickMs)),
  drawCalls: median(runs.map((r) => r.drawCalls)), triangles: median(runs.map((r) => r.triangles)),
});

/**
 * One frame-time probe of a scene with the real loop running: its camera, 5 s to settle, then the median of three samples a
 * second apart. Ruling LK: the gate compares the medians of five such runs, as single runs vary by about 2 ms.
 */
async function probe(page: Page, scene: string): Promise<Stats> {
  await openDemo(page, `&scene=${scene}`);
  await aim(page);
  await page.waitForTimeout(5000);
  const samples: Stats[] = [];
  for (let i = 0; i < 3; i++) {
    samples.push(await page.evaluate(() => ({ ...(globalThis as unknown as DemoGlobals).__aislandWorldView!.frameStats })));
    await page.waitForTimeout(1000);
  }
  return medianOf(samples);
}

test('frame time on the village at night: ten agents, and the crowd of Review Focus 3 (medians of five runs)', async () => {
  test.setTimeout(600_000);
  const { app, page } = await launchApp();
  try {
    mkdirSync('test-results', { recursive: true });
    // village-five is Task 5.1's scene (five agents and homes), as the before build can draw it: the gate's like for like.
    const scenes = [['village-night', 'stage5-perf.json'], ['village-crowd', 'stage5-perf-crowd.json'], ['village-five', 'stage5-perf-five.json']] as const;
    for (const [scene, file] of scenes) {
      const runs: Stats[] = [];
      for (let n = 0; n < 5; n++) runs.push(await probe(page, scene));
      const result = { ...medianOf(runs), runs };
      writeFileSync(`test-results/${file}`, JSON.stringify(result, null, 2));
      expect(result.fps, scene).toBeGreaterThan(0);
      // The gate's draw calls, like for like (fix round 1): the same in every run, unlike fps (at the 60 cap) and tickMs.
      if (scene === 'village-five') expect(result.drawCalls, 'village-five: no more than 80 draw calls over before').toBeLessThanOrEqual(BEFORE_FIVE_DRAW_CALLS + 80);
    }
  } finally {
    await app.close();
  }
});

test('a rescue lift is drawn at once where it lands, never gliding through the rock between (Task 5.12)', async () => {
  test.setTimeout(120_000);
  const { app, page } = await launchApp();
  try {
    await openDemo(page, '&scene=house-outside');
    await aim(page);
    const seen = await page.evaluate(() => {
      const g = globalThis as unknown as DemoGlobals;
      const view = g.__aislandWorldView!;
      const spot = (x: number, y: number): P3 => ({ x, y, h: g.__aislandStandH!(x, y) });
      // On the lane north of home 1: the frame after the lift has agent 1 2.5 m east of where it stood.
      const [from, to] = [spot(4, 43), spot(6.5, 43)];
      const frame = (t: number, p: P3, fx?: unknown[]) => ({ t, items: [], zombies: [], agents: [['agent-1', p.x, p.y, p.h, 90, 'idle']], ...(fx ? { fx } : {}) });
      view.pushFrame(frame(1, from));
      view.stepFor(1);
      view.pushFrame(frame(1.5, to, [{ t: 1, kind: 'lift', agentId: 'agent-1' }]));
      const drawn: P3[] = [];
      for (let k = 0; k < 150; k++) {
        view.stepFor(1 / 60);
        drawn.push(view.drawnPosition('agent-1')!);
      }
      return { from, to, drawn, lifts: view.fxPlayed.lift };
    });
    const near = (a: P3, b: P3): boolean => Math.hypot(a.x - b.x, a.y - b.y) < 0.05;
    const between = seen.drawn.filter((p) => !near(p, seen.from) && !near(p, seen.to));
    expect(between, 'drawn neither where it stood nor where it landed').toEqual([]);
    expect(near(seen.drawn[0], seen.from)).toBe(true);
    expect(near(seen.drawn.at(-1)!, seen.to)).toBe(true);
    expect(seen.lifts).toBe(1);
  } finally {
    await app.close();
  }
});

test('a burning roof cut away for the camera takes its flames with it; they come back with the roof (Task 5.12)', async () => {
  test.setTimeout(120_000);
  // Home 1's roof on the Big island (house-inside: the camera looks down steeply, so it is cut): its top block over the
  // middle of the house, found on the same island here.
  const big = generateWorld(bigWorld(1));
  const home = big.objects.find((o) => o.kind === 'home' && o.state.slot === 1)!;
  const [i, j] = big.grid.cellOf(home.pos.x, home.pos.y, 0);
  let k = big.grid.dims.nh - 1;
  while (k > 0 && big.grid.get(i, j, k) !== B.Roof) k--;
  const roofCell = big.grid.index(i, j, k);
  const { app, page } = await launchApp();
  try {
    await openDemo(page, '&scene=house-inside');
    await aim(page);
    await page.waitForTimeout(1500);
    const cut = await page.evaluate((cell) => {
      const view = (globalThis as unknown as DemoGlobals).__aislandWorldView!;
      view.applyDelta({ blocks: [], itemsAdded: [], itemsRemoved: [], objectsChanged: [], objectsRemoved: [], fires: { started: [cell], ended: [] } });
      view.stepFor(0.1);
      return { cuts: view.roofCuts, burning: view.fireCount, drawn: view.firesDrawn };
    }, roofCell);
    expect(cut).toEqual({ cuts: [{ id: 'door#5', fade: 1 }], burning: 1, drawn: 0 });
    await aim(page, { from: [5, 4, -9] });                         // house-outside's low, level look: the roof comes back
    const back = await page.evaluate(() => {
      const view = (globalThis as unknown as DemoGlobals).__aislandWorldView!;
      view.stepFor(1);
      return { cuts: view.roofCuts, burning: view.fireCount, drawn: view.firesDrawn };
    });
    expect(back).toEqual({ cuts: [], burning: 1, drawn: 1 });
  } finally {
    await app.close();
  }
});

test("the props follow the island's edits: the hall's cupola goes with its ridge and comes back when it is mended; a block built into the market's awning is drawn (Task 5.12)", async () => {
  test.setTimeout(180_000);
  // The Big town hall's ridge block under the middle of its cupola (as placeProps.test's unit test finds it).
  const big = generateWorld({ ...bigWorld(1), homes: 10 });
  const square = big.places.find((p) => p.name === 'town hall')!.center;
  const hall = buildingsOf(big.objects).find((b) => square.x > b.area.x0 && square.x < b.area.x1 && square.y > b.area.y0 && square.y < b.area.y1)!;
  const [cx, cz] = [(hall.area.x0 + hall.area.x1) / 2, (hall.area.y0 + hall.area.y1) / 2];
  const [i, j] = big.grid.cellOf(cx, cz, 0);
  const ridge = big.grid.index(i, j, Math.round((big.grid.surfaceH(cx, cz) - big.grid.dims.h0) / 0.25) - 1);
  expect(big.grid.data[ridge]).toBe(B.Roof);
  const { app, page } = await launchApp();
  try {
    await openDemo(page, '&scene=big-town');
    const cupola = (block?: number): Promise<number> => page.evaluate(([cell, b]) => {
      const view = (globalThis as unknown as DemoGlobals).__aislandWorldView!;
      if (b !== null) {
        view.applyDelta({ blocks: [[cell, b]], itemsAdded: [], itemsRemoved: [], objectsChanged: [], objectsRemoved: [], fires: { started: [], ended: [] } });
        view.stepFor(0.05);                                        // the props are worked out again once a frame
      }
      return view.propPieces.filter((p) => p.kind === 'cupola' || p.kind === 'bell').length;
    }, [ridge, block ?? null] as const);
    const whole = await cupola();
    expect(whole).toBeGreaterThan(6);
    expect(await cupola(B.Planks)).toBe(0);                        // the ridge under it swapped: no roof, no cupola
    expect(await cupola(B.Roof)).toBe(whole);                      // mended: it comes back
    // Fix round 1 (review minor 5): a run loaded with the ridge already swapped in its edits (a replay, a resumed run) has
    // no cupola; mending it brings the cupola back, as the island was made with one (the props from before the edits).
    const loaded = await page.evaluate(async ([cell, b, world]) => {
      const view = (globalThis as unknown as DemoGlobals).__aislandWorldView! as unknown as { load(s: unknown): Promise<void> };
      await view.load({ config: { world, agents: [], dayLengthMinutes: 30 }, edits: [[cell, b]], items: [], objects: [], frame: { t: 0, agents: [], items: [] } });
      return (globalThis as unknown as DemoGlobals).__aislandWorldView!.propPieces.filter((p) => p.kind === 'cupola' || p.kind === 'bell').length;
    }, [ridge, B.Planks, { ...bigWorld(1), homes: 10 }] as const);
    expect(loaded, 'loaded with the ridge swapped').toBe(0);
    expect(await cupola(B.Roof), 'the loaded run\'s ridge mended').toBe(whole);
    // The Full island's market: its flat awning's cells are hidden at load (the sloped one is drawn instead); a block built
    // into one of them is drawn, so that cell is hidden no longer.
    await openDemo(page, '&scene=market');
    const hidden = await page.evaluate(() => (globalThis as unknown as DemoGlobals).__aislandWorldView!.propHiddenCells);
    expect(hidden.length).toBeGreaterThan(100);
    const after = await page.evaluate(([cell, b]) => {
      const view = (globalThis as unknown as DemoGlobals).__aislandWorldView!;
      view.applyDelta({ blocks: [[cell, b]], itemsAdded: [], itemsRemoved: [], objectsChanged: [], objectsRemoved: [], fires: { started: [], ended: [] } });
      view.stepFor(0.05);
      return view.propHiddenCells;
    }, [hidden[0], B.Planks] as const);
    expect(after).toEqual(hidden.slice(1));
  } finally {
    await app.close();
  }
});

test("a Demo run's replay plays the strikes, gestures and lifts saved in each window it plays, shows what is held, and logs no error (Task 5.12)", async () => {
  test.setTimeout(600_000);
  type Counts = Record<WorldFx['kind'], number>;
  type Span = { t0: number; t1: number; skipped: boolean; events: RunEvent[] };
  type ReplayGlobals = {
    __aislandReplayView?: { fxPlayed: Counts; heldShown(id: string): string[] };
    __aislandReplayData?: {
      t0: number; t1: number; events: RunEvent[]; nightSkips?: { from: number; to: number }[];
      frames: Frame[]; held?: Partial<Record<string, { id: string; kind: string }[]>>;
    };
  };
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  try {
    // The Full island with zombies, three agents of the Demo's Fake society, 30-minute days: run to the first night.
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await page.getByRole('radio', { name: /^Custom/ }).check();
    await page.getByRole('checkbox', { name: /^Zombies at night/ }).check();
    await chooseDemo(page, /Fake society/);
    for (let i = 1; i < 3; i++) await page.getByRole('button', { name: 'Add agent' }).click();
    await page.getByLabel('Day length').selectOption({ label: '30 minutes' });
    await pressStart(page);
    await expect(page.getByText('Zombies are out')).toBeVisible({ timeout: 240_000 });
    await page.waitForTimeout(5000);
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 30_000 });
    // Every highlight's window is read (its saved strikes, gestures, shots and lifts); the first and each window holding a
    // strike or a gesture (up to three) is then played through whole (fix round 1: its 40 island seconds, one a second, so
    // the highlight's own moment is played too), and what played is set against what was saved.
    await showAllHighlights(report);                                   // the list opens on the top eight (U-I2)
    const replays = report.getByRole('button', { name: /^Replay/ });
    const total = await replays.count();
    expect(total).toBeGreaterThan(0);
    const count = (fx: WorldFx[]): Counts => {
      const c: Counts = { strike: 0, gesture: 0, bolt: 0, lift: 0 };
      for (const f of fx) c[f.kind]++;
      return c;
    };
    const dialog = page.getByRole('dialog');
    const open = async (k: number): Promise<Span> => {
      await replays.nth(k).click();
      await expect(dialog.getByRole('button', { name: 'Play' })).toBeEnabled({ timeout: 20_000 });
      return page.evaluate((types) => {
        const d = (globalThis as unknown as ReplayGlobals).__aislandReplayData!;
        const skipped = (d.nightSkips ?? []).some((s) => s.to > d.t0 && s.from < d.t1);
        return { t0: d.t0, t1: d.t1, skipped, events: d.events.filter((e) => types.includes(e.type) && e.t > d.t0 && e.t <= d.t1) };
      }, [...FX_EVENTS]);
    };
    const close = async (): Promise<void> => {
      await expect(dialog.getByRole('alert')).toHaveCount(0);
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();
    };
    const scan: { k: number; t0: number; t1: number; skipped: boolean; saved: Counts }[] = [];
    for (let k = 0; k < Math.min(total, 40); k++) {
      const span = await open(k);
      scan.push({ k, t0: span.t0, t1: span.t1, skipped: span.skipped, saved: count(fxFrom(span.events)) });
      await close();
    }
    // Final review (ui M4): windows with no skipped night first, as only those must play every effect saved.
    const fights = scan.filter((s) => s.saved.strike + s.saved.gesture > 0).sort((a, b) => Number(a.skipped) - Number(b.skipped)).map((s) => s.k);
    expect(fights.length, 'a highlight of the run is a fight or a gesture').toBeGreaterThan(0);
    // The earliest window (the list no longer opens in time order: the top highlights, then each agent's first times, U-I2).
    const earliest = scan.reduce((m, s) => (s.t0 < m.t0 ? s : m)).k;
    const toPlay = [...new Set([earliest, ...fights.slice(0, 3)])];
    const seen: {
      k: number; span: Omit<Span, 'events'>; saved: Counts; savedBeforeEnd: Counts; played: Counts;
      held: Record<string, string[]>; savedHeld: Record<string, string[]>;
    }[] = [];
    for (const k of toPlay) {
      const span = await open(k);
      await dialog.getByRole('button', { name: 'Play' }).click();
      await expect(dialog.getByRole('button', { name: 'Pause' })).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Play' })).toBeVisible({ timeout: 90_000 });   // stopped at the window's end
      await page.waitForTimeout(2000);                              // the picture catches up with the last frame
      const got = await page.evaluate(() => {
        const g = globalThis as unknown as ReplayGlobals;
        const view = g.__aislandReplayView!, d = g.__aislandReplayData!;
        // What the saved frames say each holds at the window's end: what each held at its start, then each change in turn.
        const lists: Record<string, string[]> = Object.fromEntries(Object.entries(d.held ?? {}).map(([id, items]) => [id, (items ?? []).map((h) => h.kind)]));
        for (const f of d.frames) if (f.t <= d.t1) for (const [id, items] of f.held ?? []) lists[id] = items.map(([, kind]) => kind);
        const ids = ['agent-1', 'agent-2', 'agent-3'];
        return {
          played: view.fxPlayed, held: Object.fromEntries(ids.map((id) => [id, view.heldShown(id)])),
          savedHeld: Object.fromEntries(ids.map((id) => [id, lists[id] ?? []])),
        };
      });
      // An effect in the window's last half second may come after its last frame, where the picture stops: it may not play.
      const { events, ...rest } = span;
      seen.push({ k, span: rest, saved: count(fxFrom(events)), savedBeforeEnd: count(fxFrom(events.filter((e) => e.t <= span.t1 - 0.5))), ...got });
      await close();
    }
    mkdirSync('test-results', { recursive: true });
    writeFileSync('test-results/stage5-replay.json', JSON.stringify({ highlights: total, scan, fights, seen }, null, 2));
    for (const s of seen) {
      for (const kind of ['strike', 'gesture', 'bolt', 'lift'] as const) {
        // A skipped night in the window jumps the picture: effects over a second behind it are dropped, never played late.
        if (!s.span.skipped) expect(s.played[kind], `replay ${s.k}: ${kind}s played`).toBeGreaterThanOrEqual(s.savedBeforeEnd[kind]);
        expect(s.played[kind], `replay ${s.k}: ${kind}s played`).toBeLessThanOrEqual(s.saved[kind]);
      }
      expect(s.held, `replay ${s.k}: what each holds is drawn as its saved frames say`).toEqual(s.savedHeld);
    }
    // So the lower bound above is never skipped for every window: one played window with no skipped night holds a fight.
    expect(
      seen.some((s) => !s.span.skipped && s.savedBeforeEnd.strike + s.savedBeforeEnd.gesture > 0),
      'a fight or a gesture is played in a window with no skipped night',
    ).toBe(true);
    // So the held-items check above is never vacuous: someone is drawn holding something (since walks stop at an empty
    // neighbour's door, the Demo's agent-1 no longer carries anything in these windows; agents 2 and 3 do).
    expect(seen.some((s) => Object.values(s.held).some((h) => h.length > 0)), 'an agent is drawn holding something').toBe(true);
    expect(errors, 'no error line').toEqual([]);
  } finally {
    await app.close();
  }
});
