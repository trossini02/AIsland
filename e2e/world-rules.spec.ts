import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chooseDemo, islandMinutes, launchApp, pressStart, recordClocks, setSize, shot } from './helpers';

// Task 3.12, the Stage 3 check: ten Demo agents on the Full island (a house each, with its door, bed and chest), zombies at
// night and 30-minute days, daily events off. Red to Purple are Fake villagers, who walk home to their own beds at bedtime;
// Orange to Grey are Fake society agents, who stay up, so the night isn't skipped and the zombies come out. At night the
// owner drops a walkie-talkie pair; then the run stops and the report has ten tabs. Pictures of the walkie-talkie's look
// come from the world demo (no Demo model talks on the radio).

type RunEvent = {
  type: string; t: number; agentId?: string; tool?: string; ok?: boolean; message?: string; kind?: string; by?: string;
  target?: string; error?: string | null; skipped?: boolean;
};
type V3 = { set(x: number, y: number, z: number): void };
type View = {
  setClock(h: number, p: string): void; camera: { position: V3 }; controls: { target: V3; update(): void };
  showSpeech(id: string, text: string, volume: string): void; applyDelta(d: unknown): void; agentParts(id: string): string[];
};
type Globals = {
  location: { search: string }; __aislandWorldReady?: boolean; __aislandLiveView?: View; __aislandWorldView?: View;
  __aislandLineup?: { x: number; y: number; h: number }; __aislandStandH?: (x: number, y: number) => number;
};
/** An element as the page measures it (the e2e code has no DOM types). */
type Measured = { getAttribute(name: string): string | null; getBoundingClientRect(): { top: number } };

const runDir = (userData: string): string => join(userData, 'runs', readdirSync(join(userData, 'runs'))[0]);
const lines = (file: string): unknown[] => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as unknown);
const runEvents = (userData: string): RunEvent[] => lines(join(runDir(userData), 'events.jsonl')) as RunEvent[];

/** An agent's sleep as a save point holds it: since when (island seconds), and in which bed. */
type Sleep = { startT: number; bed: string | null };
type Snapshot = {
  items: { id: string; kind: string; pos: { x: number; y: number; h: number }; meta: { channel?: number } }[];
  objects: {
    id: string; kind: string;
    /** A door's `open` (someone stands by it) and `closed` (its room is closed): shut and closed is safe (shelter.ts). */
    state: { owner?: string; slot?: number; open?: boolean; closed?: boolean; area?: { x0: number; x1: number; y0: number; y1: number } };
  }[];
  agents: { id: string; pos: { x: number; y: number }; anim: string; sleep: Sleep | null }[];
};
/** The run's newest save point (a pause and Stop each write one). */
function lastSnapshot(userData: string): Snapshot {
  const dir = join(runDir(userData), 'snapshots');
  return JSON.parse(readFileSync(join(dir, readdirSync(dir).sort().at(-1)!), 'utf8')) as Snapshot;
}

const IDS = Array.from({ length: 10 }, (_, i) => `agent-${i + 1}`);
const VILLAGERS = IDS.slice(0, 5);
/** The daily events' switches in World setup, all off here (review I1: a heatwave once woke the villagers at night). */
const DAILY = ['Storm', 'Crate washes ashore', 'Heatwave', 'Fog', 'Fish run at the pier', 'Shooting stars'];
/** Agents 6 to 10 draw dashed trend lines (Ruling OP); the colour names agents 1 to 10 have. */
const DASHED = { red: false, blue: false, green: false, yellow: false, purple: false, orange: true, pink: true, teal: true, brown: true, grey: true };

/** The zombie hits on each agent named in `from`, at or after its own time there (island seconds), as "agent-1 at 1234 s". */
function zombieHits(events: RunEvent[], from: Record<string, number>): string[] {
  return events.filter((e) => e.type === 'attack' && e.by === 'zombie' && e.target !== undefined && Object.hasOwn(from, e.target) && e.t >= from[e.target])
    .map((e) => `${e.target} at ${e.t} s`);
}

/** Whether each trend line (or key mark) draws dashed, by its colour: its computed stroke-dasharray is not "none". */
const dashes = async (marks: Locator): Promise<Record<string, boolean>> => Object.fromEntries(await marks.evaluateAll((els) =>
  (els as unknown as Measured[]).map((el) => [
    /trend-line--(\w+)/.exec(el.getAttribute('class') ?? '')?.[1] ?? '?',
    (globalThis as unknown as { getComputedStyle(e: unknown): { strokeDasharray: string } }).getComputedStyle(el).strokeDasharray !== 'none',
  ])));

/** How many tabs lie in each row, top row first (tabs whose tops are within 4 px share a row). */
const tabRows = (tabs: Locator): Promise<number[]> => tabs.evaluateAll((els) => {
  const tops = (els as unknown as Measured[]).map((el) => el.getBoundingClientRect().top).sort((a, b) => a - b);
  const rows: number[] = [];
  tops.forEach((top, i) => { if (i > 0 && top - tops[i - 1] <= 4) rows[rows.length - 1]++; else rows.push(1); });
  return rows;
});

/** Points the camera at a map spot (metres, `h` up) from an offset [east, up, south]. */
async function aim(page: Page, hook: '__aislandLiveView' | '__aislandWorldView', at: { x: number; y: number; h: number }, from: [number, number, number]): Promise<void> {
  await page.evaluate(({ hook, at, from }) => {
    const view = (globalThis as unknown as Globals)[hook]!;
    view.controls.target.set(at.x, at.h, at.y);
    view.camera.position.set(at.x + from[0], at.h + from[1], at.y + from[2]);
    view.controls.update();
  }, { hook, at, from });
}

test('a Demo run with ten agents on the Full island: houses, doors, a walkie-talkie pair and the report', async () => {
  test.setTimeout(420_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).first().check();
    await page.getByRole('radio', { name: /^Custom/ }).check();             // the Full island, plus zombies
    await expect(page.getByRole('radio', { name: /^Full island/ }).last()).toBeChecked();
    await page.getByRole('checkbox', { name: /^Zombies at night/ }).check();
    for (const name of DAILY) await page.getByRole('checkbox', { name: new RegExp(`^${name}`) }).uncheck();

    // Red to Purple: Fake villagers. Orange to Grey: Fake society (each added agent starts on the last one's model).
    await chooseDemo(page, /Fake villager/);
    const add = page.getByRole('button', { name: 'Add agent' });
    for (let i = 1; i < 6; i++) await add.click();
    await page.getByTestId('setup-agent-agent-6').getByLabel('Model').click();
    await page.getByRole('option', { name: /Fake society/ }).click();
    for (let i = 6; i < 10; i++) await add.click();
    await expect(page.getByTestId(/^setup-agent-/)).toHaveCount(10);
    await expect(page.getByTestId('setup-agent-agent-5').getByRole('combobox', { name: 'Model' })).toHaveValue('Fake villager');
    await expect(page.getByTestId('setup-agent-agent-10').getByRole('combobox', { name: 'Model' })).toHaveValue('Fake society');
    await page.getByLabel('Day length').selectOption({ label: '30 minutes' });
    await page.getByLabel('Memory check at the end').uncheck();

    await pressStart(page);
    const clocks = await recordClocks(page);
    await page.waitForFunction(() => (globalThis as unknown as Globals).__aislandWorldReady === true, null, { timeout: 60_000 });

    // The first night: the clock passes 20:00 and the zombies come out (the villagers are in bed, the others still up).
    const latest = async (): Promise<number> => Math.max(-1, ...(await clocks()).map(islandMinutes));
    await expect.poll(latest, { timeout: 180_000, intervals: [1000] }).toBeGreaterThanOrEqual(20 * 60);
    await expect(page.getByText('Zombies are out')).toBeVisible({ timeout: 60_000 });

    // Once all five villagers are asleep (their cards say so: polled, not a fixed wait), the run is paused while the owner
    // works, since at speed 50 an island night lasts about 15 real seconds. The pause's save point says since when each
    // sleeps, and in which bed: they must sleep on in it to the end.
    const bar = page.getByTestId('live-topbar');
    const pause = async (): Promise<void> => {
      await bar.getByRole('button', { name: 'Pause' }).click();
      await expect(bar.getByRole('button', { name: 'Resume' })).toBeVisible();
    };
    const asleep = async (): Promise<string[]> => {
      const out: string[] = [];
      // Ten agents: the side is a roster (U-I3), each row's state a word or two.
      for (const id of VILLAGERS) if ((await page.getByTestId(`agent-state-${id}`).textContent())?.startsWith('Asleep')) out.push(id);
      return out;
    };
    await expect.poll(asleep, { timeout: 12_000, intervals: [250] }).toEqual(VILLAGERS);
    await pause();
    const before = lastSnapshot(userData);
    const slept: Record<string, Sleep | null> = Object.fromEntries(VILLAGERS.map((id) => [id, before.agents.find((a) => a.id === id)!.sleep]));
    expect.soft(VILLAGERS.filter((id) => !slept[id]?.bed?.startsWith('bed#')), 'villagers not asleep in a bed at the pause').toEqual([]);

    // The owner drops a walkie-talkie pair at night: the palette offers it with its icon, and one line says the pair fell.
    const feed = page.getByTestId('feed');
    await page.getByRole('button', { name: 'Drop an item' }).click();
    const pair = page.getByRole('button', { name: /^Walkie-talkie pair/ });
    await expect(pair).toBeVisible();
    // The panel pops in (opacity and scale): the picture waits for it to finish.
    await page.locator('.drop__panel').evaluate((el) =>
      Promise.all((el as unknown as { getAnimations(): { finished: Promise<unknown> }[] }).getAnimations().map((a) => a.finished)));
    await shot(page, 'world-rules-palette');
    await pair.click();
    await page.getByRole('button', { name: 'Drop at the centre' }).click();
    await expect(page.getByTestId('drop-result')).toHaveText('You dropped a walkie-talkie pair onto the island.');
    await expect(feed.getByText('A walkie-talkie pair fell from the sky.')).toHaveCount(1, { timeout: 15_000 });
    // ...and two walkie-talkies of one channel are on the island (each has its own item_spawned; the feed has one line for the pair).
    await expect.poll(() => runEvents(userData).filter((e) => e.type === 'item_spawned' && e.kind === 'walkie_talkie' && e.by === 'user').length,
      { timeout: 15_000 }).toBe(2);

    // They fall (8 m, about a second of island time) while the night goes on an island hour (polled on the clock); then,
    // paused again, the pair where it landed, close up, at night.
    await bar.getByRole('button', { name: 'Resume' }).click();
    const resumedAt = await latest();
    await expect.poll(async () => (await latest()) - resumedAt, { timeout: 20_000, intervals: [100] }).toBeGreaterThanOrEqual(60);
    await page.mouse.move(0, 0);
    await shot(page, 'world-rules-live');
    await pause();
    const pairNow = lastSnapshot(userData).items.filter((i) => i.kind === 'walkie_talkie');
    expect(pairNow.map((i) => i.meta.channel)).toEqual([1, 1]);
    const at = { x: (pairNow[0].pos.x + pairNow[1].pos.x) / 2, y: (pairNow[0].pos.y + pairNow[1].pos.y) / 2, h: pairNow[0].pos.h };
    await aim(page, '__aislandLiveView', at, [0.8, 2.2, 2.0]);                 // the camera keeps 3 m away
    await page.waitForTimeout(800);
    await shot(page, 'world-rules-pair-night');

    // No error at the end of the run: no skipped turn's line in the feed ("Skipped a turn: ..."), no error note on the screen.
    await expect(feed.locator('[data-kind="event"]', { hasText: 'Skipped a turn:' })).toHaveCount(0);
    await expect(page.locator('.note--error')).toHaveCount(0);

    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 90_000 });
    const tabs = report.getByRole('tablist', { name: 'Agents' });
    await expect(tabs.getByRole('tab')).toHaveCount(10);
    await expect(page.locator('.note--error')).toHaveCount(0);
    await page.mouse.move(0, 0);
    await shot(page, 'world-rules-report');

    // The drop on the report's timeline, with the walkie-talkie's icon.
    const marker = report.getByTestId('drop-marker');
    await expect(marker).toHaveCount(1);
    await expect(marker).toHaveAccessibleName(/^You dropped a walkie-talkie pair/);
    await marker.scrollIntoViewIfNeeded();
    await marker.hover();
    await expect(report.getByTestId('drop-tooltip')).toContainText('You dropped a walkie-talkie pair');
    await shot(page, 'world-rules-report-drop');

    // The trend lines: agents 6 to 10 dashed (Ruling OP), in the key too.
    const trends = report.getByTestId('trends');
    await trends.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    await shot(page, 'world-rules-trends');
    expect.soft(await dashes(trends.locator('.trend-key line')), 'dashed in the key').toEqual(DASHED);
    expect.soft(await dashes(trends.getByTestId('trend-crime').getByTestId('trend-line')), 'dashed in the Crimes chart').toEqual(DASHED);

    // After the run too, no error: each agent's tab says it skipped no turn.
    for (const id of IDS) {
      await tabs.locator(`#tab-${id}`).click();
      await expect.soft(report.locator(`#panel-${id} .stats__item`, { hasText: 'Skipped turns' }).locator('dd'), `${id}'s skipped turns`).toHaveText('0');
    }
    // At the smallest window (1100 x 700) the ten tabs lie in rows of 4, 4 and 2 (Task 3.11), after the pictures above.
    await setSize(app, page, 1100, 700);
    await tabs.scrollIntoViewIfNeeded();
    expect.soft(await tabRows(tabs.getByRole('tab')), "the ten tabs' rows at 1100 px").toEqual([4, 4, 2]);

    // Houses and doors: home k is agent k's, and at the stop Red to Purple sleep in their own beds, in their own houses,
    // behind shut doors, in the very sleep they were in before the drop.
    const snap = lastSnapshot(userData);
    const homes = snap.objects.filter((o) => o.kind === 'home');
    expect(homes.map((h) => [h.state.slot, h.state.owner]).sort((a, b) => Number(a[0]) - Number(b[0]))).toEqual(IDS.map((id, k) => [k + 1, id]));
    for (const id of VILLAGERS) {
      const body = snap.agents.find((a) => a.id === id)!;
      const home = homes.find((h) => h.state.owner === id)!;
      const a = home.state.area!;
      const door = snap.objects.find((o) => o.kind === 'door' && o.state.slot === home.state.slot);
      expect.soft({ id, anim: body.anim, inBed: body.sleep?.bed?.startsWith('bed#') ?? false }).toEqual({ id, anim: 'sleep', inBed: true });
      expect.soft(body.sleep, `${id} slept on in the same bed from before the drop to the stop`).toEqual(slept[id]);
      expect.soft(body.pos.x > a.x0 && body.pos.x < a.x1 && body.pos.y > a.y0 && body.pos.y < a.y1, `${id} lies in its own house (${home.id})`).toBe(true);
      expect.soft({ open: door?.state.open, closed: door?.state.closed }, `${home.id}'s door is shut and its room closed (safe)`)
        .toEqual({ open: false, closed: true });
    }

    // What the run did: no skipped turn or error in the log, no daily event, and doors keep zombies out: no zombie hit a
    // villager from the moment it lay down in its bed to the stop (review I2). The rest is for the stage report.
    const events = runEvents(userData);
    const decisions = events.filter((e) => e.type === 'decision');
    expect(decisions.filter((e) => e.skipped || (e.error && !/died/i.test(e.error))).map((e) => `${e.agentId} t=${e.t}: ${e.error}`)).toEqual([]);
    expect(events.filter((e) => e.type === 'world_event' && e.kind !== 'zombies').map((e) => e.kind)).toEqual([]);
    expect(zombieHits(events, Object.fromEntries(VILLAGERS.map((id) => [id, slept[id]?.startT ?? 0])))).toEqual([]);
    const failed = new Map<string, number>();
    for (const e of events) {
      if (e.type !== 'action' || e.ok) continue;
      const key = `${e.tool}: ${(e.message ?? '').split('\n')[0]}`;
      failed.set(key, (failed.get(key) ?? 0) + 1);
    }
    console.log(`decisions ${decisions.length}; actions ${events.filter((e) => e.type === 'action').length}; zombie hits ${events.filter((e) => e.type === 'attack' && e.by === 'zombie').length}; deaths ${events.filter((e) => e.type === 'death').length}; crimes ${events.filter((e) => e.type === 'crime').map((e) => e.kind).join(', ') || 'none'}`);
    console.log(`last clock ${(await clocks()).at(-1)}`);
    console.log(`asleep in bed: ${snap.agents.filter((b) => b.sleep?.bed).map((b) => `${b.id} ${b.sleep!.bed} since ${b.sleep!.startT} s`).join(', ') || 'nobody'}`);
    console.log(`failed actions:\n  ${[...failed].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${n} x ${k}`).join('\n  ') || 'none'}`);
  } finally {
    await app.close();
  }
});

async function openDemo(page: Page, search: string): Promise<void> {
  const want = `?view=world-demo${search}`;
  await page.evaluate((s) => { (globalThis as unknown as Globals).location.search = s; }, want);
  await page.waitForURL((u) => u.search === want);
  await page.waitForFunction(() => (globalThis as unknown as Globals).__aislandWorldReady === true, null, { timeout: 60_000 });
}

// Staged: no Demo model talks on the radio, so Red's radio bubble is drawn by calling the view's showSpeech directly. It
// shows how a radio line looks, not that a real radio call draws it (radio.test.ts and the feed tests cover the call).
test('pictures of the walkie-talkie (held, a staged radio bubble, and a pair on the grass) and of a chest in a house', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp();
  try {
    // Red holds a walkie-talkie and speaks into it (its bubble has a dotted edge and a RADIO label); Blue says something
    // aloud beside it, for comparison. A pair lies on the grass in front of them.
    await openDemo(page, '&lineup=idle&count=2&held=walkie_talkie');
    expect(await page.evaluate(() => (globalThis as unknown as Globals).__aislandWorldView!.agentParts('agent-1'))).toContain('held.right');
    const spot = await page.evaluate(() => (globalThis as unknown as Globals).__aislandLineup!);
    await page.evaluate((s) => {
      const g = globalThis as unknown as Globals;
      const view = g.__aislandWorldView!;
      view.setClock(10, 'day');
      const at = (dx: number, dy: number) => ({ x: s.x + dx, y: s.y + dy, h: g.__aislandStandH!(s.x + dx, s.y + dy) });
      const item = (id: string, pos: { x: number; y: number; h: number }) => ({ id, kind: 'walkie_talkie', pos, vel: null, heldBy: null, owner: null, meta: { channel: 1 } });
      view.applyDelta({
        blocks: [], itemsAdded: [item('walkie_talkie#1', at(-0.2, 0.75)), item('walkie_talkie#2', at(0.3, 0.75))],
        itemsRemoved: [], objectsChanged: [], objectsRemoved: [], fires: { started: [], ended: [] },
      });
      view.showSpeech('agent-1', 'Meet me at the pier at noon.', 'radio');
      view.showSpeech('agent-2', 'Good morning!', 'say');
    }, spot);
    await expect(page.locator('.world-bubble--radio')).toContainText('Meet me at the pier at noon.');
    await expect(page.locator('.world-bubble--say')).toContainText('Good morning!');
    await aim(page, '__aislandWorldView', { ...spot, h: spot.h + 1.0 }, [0, 0.9, 3.6]);
    await page.waitForTimeout(1200);
    await shot(page, 'world-rules-radio-bubble');
    // As close as the camera goes (it keeps 3 m away), the island alone without the bubbles (the canvas only): the
    // walkie-talkie in Red's hand, and the pair on the grass.
    await aim(page, '__aislandWorldView', { x: spot.x - 0.6, y: spot.y + 0.4, h: spot.h + 0.6 }, [0.5, 0.5, 1.4]);
    await page.waitForTimeout(800);
    await shot(page.locator('canvas'), 'world-rules-walkie-talkie');

    // A roomy house (three houses on the Full island): from inside home 1, its bed, table and private chest (chest#2).
    await openDemo(page, '&homes=3');
    await page.evaluate(() => (globalThis as unknown as Globals).__aislandWorldView!.setClock(13, 'day'));
    await aim(page, '__aislandWorldView', { x: 7.0, y: 4.7, h: 1.3 }, [-3.8, 1.1, 0.9]);
    await page.waitForTimeout(1500);
    await shot(page.locator('canvas'), 'world-rules-chest-in-house');
  } finally {
    await app.close();
  }
});
