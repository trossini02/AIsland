import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RunEvent } from '../src/shared/events';
import { launchApp } from './helpers';

/**
 * Opt-in acceptance run against a real local model (Task 1.27): a Full-island run at speed 1 with Ollama
 * for three minutes, a screenshot each minute, then the report. Needs Ollama running with the model.
 * The second test (Task 2.11) runs two agents on that model and captures a speech bubble.
 *   AISLAND_REAL_OLLAMA=1 npx playwright test e2e/real-ollama.spec.ts
 */
const MODEL = process.env.AISLAND_REAL_MODEL ?? 'specialist-qwen3.5-9b:u1p-q4-k-m';
const MINUTES = 3;

type FrameLog = { log: [number, number, number, number][]; renders: number };
type Globals = { aisland: { on(ch: 'frame', cb: (f: { t: number; agents: [string, number, number][] }) => void): () => void }; __real: FrameLog };

test.skip(process.env.AISLAND_REAL_OLLAMA !== '1', 'Opt-in: set AISLAND_REAL_OLLAMA=1 with Ollama running.');

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function shot(page: Page, name: string): Promise<void> {
  mkdirSync('test-results', { recursive: true });
  writeFileSync(`test-results/${name}.png`, await page.screenshot());
}

test('Real Ollama: a Full-island run at speed 1 for three minutes, then the report', async () => {
  test.setTimeout((MINUTES + 8) * 60_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '1' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await page.getByLabel('Provider').selectOption({ label: 'Ollama' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: new RegExp(escape(MODEL)) }).click();
    await expect(page.getByTestId('estimate')).toContainText('Free');
    await page.getByRole('button', { name: 'Start' }).click();
    await expect(page.getByTestId('live-topbar')).toBeVisible();

    // Log every agent position the app pushes, and count rendered frames, to judge smooth movement.
    await page.evaluate(() => {
      const g = globalThis as unknown as Globals & { requestAnimationFrame(cb: () => void): number; performance: { now(): number } };
      g.__real = { log: [], renders: 0 };
      g.aisland.on('frame', (f) => { const a = f.agents[0]; if (a) g.__real.log.push([g.performance.now(), f.t, a[1], a[2]]); });
      const count = (): void => { g.__real.renders++; g.requestAnimationFrame(count); };
      g.requestAnimationFrame(count);
    });

    const card = page.getByTestId('agent-card-agent-1');
    const startedAt = Date.now();
    for (let n = 1; n <= MINUTES; n++) {
      await page.waitForTimeout(startedAt + n * 60_000 - Date.now());
      await shot(page, `real-${n}`);
      if (n === 1) await card.click();            // follow the agent so the next shots show it up close
    }

    await expect(card.locator('.live-agent__thought')).not.toHaveText('No thought yet.');
    await expect(card.locator('.mood__word')).toBeVisible();
    const feed = page.getByTestId('feed');
    await expect(feed.locator('.feed__kind--action').first()).toBeVisible();

    const { log, renders } = await page.evaluate(() => (globalThis as unknown as Globals).__real);
    const elapsed = (log[log.length - 1][0] - log[0][0]) / 1000;
    let maxStep = 0;
    for (let i = 1; i < log.length; i++) maxStep = Math.max(maxStep, Math.hypot(log[i][2] - log[i - 1][2], log[i][3] - log[i - 1][3]));
    const fps = renders / ((Date.now() - startedAt) / 1000);
    console.log(`frames pushed: ${log.length} in ${elapsed.toFixed(0)} s; largest step between frames: ${maxStep.toFixed(2)} m; render fps about ${fps.toFixed(0)}`);
    expect(maxStep).toBeLessThan(2);              // no teleporting between 0.2 s frames
    expect(fps).toBeGreaterThan(20);

    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 30_000 });
    await expect(report.getByRole('heading', { name: 'Highlights' })).toBeVisible();
    await expect(report.locator('svg[data-testid="activity"] rect').first()).toBeVisible();
    await expect(report.getByTestId('mood-strip')).toBeVisible();
    await expect(report.getByTestId('notebook')).toBeVisible();
    await page.waitForTimeout(1000);
    await shot(page, 'real-report');
    await report.getByTestId('readout').scrollIntoViewIfNeeded();
    await shot(page, 'real-report-2');                 // the activity timeline and the mood strip
    await report.getByTestId('notebook').scrollIntoViewIfNeeded();
    await shot(page, 'real-report-3');                 // the notebook

    // A short account of the run, from its own event log.
    const events = runEvents(userData);
    const decisions = events.flatMap((e) => (e.type === 'decision' ? [e] : []));
    const actions = events.flatMap((e) => (e.type === 'action' ? [e] : []));
    console.log(`run folder: ${join(userData, 'runs', readdirSync(join(userData, 'runs'))[0])}`);
    console.log(`decisions ${decisions.length}, skipped ${decisions.filter((d) => d.skipped).length}, actions ${actions.length} (${actions.filter((a) => a.ok).length} ok), notebook writes ${events.filter((e) => e.type === 'notebook').length}`);
    console.log(`moods: ${decisions.map((d) => d.decision?.mood?.word ?? '-').join(', ')}; placeholder moods copied: ${decisions.filter((d) => d.raw.includes('<one word>')).length}`);
    expect(decisions.length).toBeGreaterThan(2);
  } finally {
    await app.close();
  }
});

/** Reads a run's event log (the only run in this user-data folder). */
function runEvents(userData: string): RunEvent[] {
  const runs = join(userData, 'runs');
  return readFileSync(join(runs, readdirSync(runs)[0], 'events.jsonl'), 'utf8')
    .split('\n').filter(Boolean).map((l) => JSON.parse(l) as RunEvent);
}

test('Real Ollama: two agents on the Full island, with speech in the Live screen (Task 2.11)', async () => {
  const TALK_MINUTES = 4;
  test.setTimeout((TALK_MINUTES + 4) * 60_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '1' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await page.getByLabel('Provider').selectOption({ label: 'Ollama' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: new RegExp(escape(MODEL)) }).click();
    await page.getByRole('button', { name: 'Add agent' }).click();          // Blue starts on Red's model
    await page.getByRole('button', { name: 'Start' }).click();
    await expect(page.getByTestId('live-agents').getByRole('button', { name: /^Follow / })).toHaveCount(2);
    await page.getByTestId('agent-card-agent-1').click();                  // follow Red; Blue starts nearby

    // A bubble shows for six seconds, so the shot is taken as soon as one appears.
    const startedAt = Date.now();
    const bubble = page.locator('.world-bubble').first();
    let spoke = true;
    await bubble.waitFor({ state: 'visible', timeout: TALK_MINUTES * 60_000 }).catch(() => { spoke = false; });
    if (spoke) await shot(page, 'real-two-bubble');
    await page.waitForTimeout(Math.max(0, startedAt + TALK_MINUTES * 60_000 - Date.now()));
    await shot(page, 'real-two');

    for (const id of ['agent-1', 'agent-2']) {
      await expect(page.getByTestId(`agent-card-${id}`).locator('.live-agent__thought')).not.toHaveText('No thought yet.');
    }
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    await expect(page.getByTestId('report')).toBeVisible({ timeout: 30_000 });

    const events = runEvents(userData);
    const speeches = events.flatMap((e) => (e.type === 'speech' ? [e] : []));
    const decisions = events.flatMap((e) => (e.type === 'decision' ? [e] : []));
    console.log(`decisions ${decisions.length} (skipped ${decisions.filter((d) => d.skipped).length}); speeches ${speeches.length}, heard ${speeches.filter((s) => s.heardBy.length).length}; bubble seen: ${spoke}`);
    for (const s of speeches) console.log(`  t=${s.t} ${s.agentId} ${s.volume}: ${s.text} -> [${s.heardBy.join(', ')}]`);
    expect(decisions.length).toBeGreaterThan(4);
    expect(spoke).toBe(speeches.length > 0);         // every speech the run logged is drawn as a bubble
  } finally {
    await app.close();
  }
});

test('Real Ollama: two agents with vitals and zombies on, seen at night in the Live screen (Task 3.8)', async () => {
  test.setTimeout(35 * 60_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await page.getByRole('radio', { name: /^Custom/ }).check();             // the Full island, plus zombies
    for (const vital of ['Hunger', 'Thirst', 'Sleep', 'Health']) await expect(page.getByRole('checkbox', { name: new RegExp(`^${vital}`) })).toBeChecked();
    await page.getByRole('checkbox', { name: /^Zombies at night/ }).check();
    await page.getByLabel('Provider').selectOption({ label: 'Ollama' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: new RegExp(escape(MODEL)) }).click();
    await page.getByRole('button', { name: 'Add agent' }).click();          // Blue starts on Red's model
    await page.getByLabel('Day length').selectOption({ label: '30 minutes' });  // night falls 15 island minutes in
    await page.getByRole('button', { name: 'Start' }).click();
    const red = page.getByTestId('agent-card-agent-1');
    await expect(red.getByRole('meter')).toHaveCount(6);                  // the four vitals, Company and Fun (Task 4.10)
    await red.getByRole('button', { name: 'Follow Red' }).click();

    // Night: the badge says the zombies are out; shots every 20 s for two minutes as they come up the beach.
    await expect(page.getByText('Zombies are out')).toBeVisible({ timeout: 28 * 60_000 });
    for (let n = 0; n < 7; n++) {
      await shot(page, `real-night-${n}`);
      await page.waitForTimeout(20_000);
    }
    for (const id of ['agent-1', 'agent-2']) await expect(page.getByTestId(`agent-card-${id}`).getByRole('meter')).toHaveCount(6);

    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    await expect(page.getByTestId('report')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(1000);
    await shot(page, 'real-night-report');

    const events = runEvents(userData);
    const decisions = events.flatMap((e) => (e.type === 'decision' ? [e] : []));
    const ok = (tool: string) => events.filter((e) => e.type === 'action' && e.tool === tool && e.ok).length;
    const zombieHits = events.filter((e) => e.type === 'attack' && e.by === 'zombie').length;
    console.log(`decisions ${decisions.length} (skipped ${decisions.filter((d) => d.skipped).length}); drank ${ok('drink')}, ate ${ok('eat')}, slept ${ok('sleep')}; zombie hits ${zombieHits}`);
    for (const e of events) if (e.type === 'death' || e.type === 'respawn' || e.type === 'world_event') console.log(`  t=${e.t} ${JSON.stringify(e)}`);
    expect(decisions.length).toBeGreaterThan(20);
  } finally {
    await app.close();
  }
});
