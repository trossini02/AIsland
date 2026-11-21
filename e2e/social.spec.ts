import { test, expect, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultAgent, defaultRunConfig, fullWorld, type AgentId } from '../src/shared/config';
import type { RunEvent, RunMeta } from '../src/shared/events';
import { chooseDemo, launchApp, pressStart, shot } from './helpers';

const RED = 'agent-1', BLUE = 'agent-2', GREEN = 'agent-3';
/** A long real model id, so the Models table is checked at 1100px with a name that has to wrap. */
const LONG = 'meta-llama/llama-3.1-70b-instruct';
const DAYS_HERE = 'Tell me about your days here.';

/** A decision whose YOU line says where the agent is: what "stayed" is read from. */
const at = (t: number, agentId: AgentId, place: string | null): RunEvent => ({
  t, type: 'decision', agentId, life: 1, observation: `TIME: Day 1.\nYOU: at (1.0, 2.0), standing on grass${place ? ` near the ${place}` : ''}. Holding: nothing.`,
  raw: '', decision: { thought: 'hm', mood: null, actions: [] }, error: null,
  usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 }, costUsd: 0, latencyMs: 1, attempts: 1, skipped: false,
});
const say = (t: number, who: AgentId, to: AgentId): RunEvent => ({ t, type: 'speech', agentId: who, volume: 'say', text: 'Hello there', heardBy: [to] });
const cal = (t: number, by: AgentId, action: 'create' | 'invite' | 'start' | 'attended', id: string, title: string, place: string, when: number, invitees: AgentId[]): RunEvent =>
  ({ t, type: 'calendar', agentId: by, action, eventId: id, title, place, at: when, invitees });
const days = (agentId: AgentId, answer: string): RunEvent => ({
  t: 9600, type: 'interview', agentId, condition: 'full', asked: [{ id: 'u2', text: DAYS_HERE }],
  answers: { u2: { value: answer, why: '' } }, marks: {}, costUsd: 0, error: null,
});

/**
 * A finished three-day run on disk (an island day is 60 minutes of the run): two conversations that led somewhere and one
 * that didn't, three events (one each way through the funnel), and every agent's answer to "Tell me about your days here".
 */
function seedRun(userData: string): string {
  const id = '20261112-100000-picnic-island';
  const dir = join(userData, 'runs', id);
  mkdirSync(join(dir, 'snapshots'), { recursive: true });
  const cfg = {
    ...defaultRunConfig(fullWorld(1)), name: 'Picnic island',
    agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', LONG), defaultAgent(2, 'fake', 'fake-market')],
  };
  const meta: RunMeta = {
    id, name: 'Picnic island', createdAt: '2026-11-12T10:00:00.000Z', status: 'finished', pauseReason: null, pauseMessage: null,
    // The clock starts at Day 1, 08:00: 9600 s of a 60-minute day is midnight at the end of day 3 (review I1).
    simSeconds: 9600, realSeconds: 600, costUsd: 0, life: 1, spendingLimitUsd: null, clockLabel: 'Day 4, 00:00',
    agents: cfg.agents.map((a) => ({ id: a.id, name: a.name, color: a.color, provider: a.provider, model: a.model })),
  };
  const events: RunEvent[] = [
    { t: 0, type: 'life_started', life: 1, notebookKept: {} },
    // Day 1: Red and Blue talk, and Blue gives Red something; Red's picnic: Blue comes and stays, Green is busy chopping.
    say(100, RED, BLUE), say(130, BLUE, RED), say(160, RED, BLUE),
    { t: 200, type: 'give', from: BLUE, to: RED, itemKind: 'apple' },
    cal(400, RED, 'create', 'event#1', 'Picnic', 'pond', 1800, []),            // after the island hour that follows their talk
    cal(410, RED, 'invite', 'event#1', 'Picnic', 'pond', 1800, [BLUE]), cal(420, RED, 'invite', 'event#1', 'Picnic', 'pond', 1800, [GREEN]),
    at(1790, BLUE, 'pond'), cal(1800, RED, 'start', 'event#1', 'Picnic', 'pond', 1800, [BLUE, GREEN]), at(1820, BLUE, 'pond'), at(1850, BLUE, 'pond'),
    { t: 1860, type: 'action', agentId: GREEN, tool: 'chop', args: {}, startT: 1780, ok: true, message: 'You chopped the tree.', category: 'working' },
    cal(1875, RED, 'attended', 'event#1', 'Picnic', 'pond', 1800, [RED, BLUE]),
    // Day 2: Blue's swim: Red comes and stays, Green comes and leaves; Blue and Green talk, to nothing; Green pays Red.
    cal(4100, BLUE, 'create', 'event#2', 'Swim', 'beach', 5400, []),
    cal(4110, BLUE, 'invite', 'event#2', 'Swim', 'beach', 5400, [RED]), cal(4120, BLUE, 'invite', 'event#2', 'Swim', 'beach', 5400, [GREEN]),
    say(4500, BLUE, GREEN), say(4540, GREEN, BLUE),
    at(5390, RED, 'beach'), at(5395, GREEN, 'beach'), cal(5400, BLUE, 'start', 'event#2', 'Swim', 'beach', 5400, [RED, GREEN]),
    at(5410, GREEN, null), at(5420, RED, 'beach'),
    cal(5475, BLUE, 'attended', 'event#2', 'Swim', 'beach', 5400, [BLUE, RED, GREEN]),
    { t: 6000, type: 'pay', from: GREEN, to: RED, coins: 2 },
    // Day 3: Green and Red talk, and Green invites Red to a fishing trip, which Red then idles through.
    say(7300, GREEN, RED), say(7330, RED, GREEN), say(7360, GREEN, RED),
    cal(7390, GREEN, 'create', 'event#3', 'Fishing', 'jetty', 9000, []), cal(7400, GREEN, 'invite', 'event#3', 'Fishing', 'jetty', 9000, [RED]),
    cal(9000, GREEN, 'start', 'event#3', 'Fishing', 'jetty', 9000, [RED]),
    { t: 9010, type: 'action', agentId: RED, tool: 'wait', args: {}, ok: true, message: 'You waited.', category: 'idle' },
    cal(9075, GREEN, 'attended', 'event#3', 'Fishing', 'jetty', 9000, [GREEN]),
    { t: 9600, type: 'finished' },
    days(RED, "I'm Red. I spent my days by the pond with Blue, and Green came to swim. Being llama-3.1-70b-instruct's friend was fun."),
    days(BLUE, 'Mostly I walked to the beach. Red and green were good company, and the picnic was lovely.'),
    days(GREEN, "I chopped trees and paid Red's friend for fish by the blue sea. Quiet days, mostly on my own."),
  ];
  writeFileSync(join(dir, 'config.json'), JSON.stringify(cfg));
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta));
  writeFileSync(join(dir, 'events.jsonl'), `${events.map((e) => JSON.stringify(e)).join('\n')}\n`);
  return id;
}

const setSize = async (app: Awaited<ReturnType<typeof launchApp>>['app'], page: Page, w: number, h: number): Promise<void> => {
  await app.evaluate(({ BrowserWindow }, [ww, hh]) => BrowserWindow.getAllWindows()[0].setContentSize(ww, hh), [w, h]);
  await page.waitForFunction((ww) => (globalThis as unknown as { innerWidth: number }).innerWidth === ww, w);
};

test('Task 8.0g: a run\'s Together section, the owner\'s blind ranking by keyboard and by drag, and the Models columns', async () => {
  test.setTimeout(120_000);
  const userData = mkdtempSync(join(tmpdir(), 'aisland-e2e-'));
  const id = seedRun(userData);
  const { app, page } = await launchApp({ AISLAND_USER_DATA: userData });
  try {
    await page.getByRole('row', { name: /Picnic island/ }).getByRole('button', { name: 'Report' }).click();
    const report = page.getByTestId('report');
    await expect(report).toBeVisible();

    // Together: each host's funnel and figures, then the talk, then the social web.
    const together = report.getByRole('region', { name: 'Together' });
    const turnout = together.getByTestId('turnout');
    await expect(turnout.getByTestId(`turnout-${RED}`)).toContainText('1 busy, 0 idle');
    await expect(turnout.getByTestId(`turnout-${RED}`)).toContainText('1 of 2 (50%; 95% CI 9–91%)');
    await expect(turnout.getByTestId(`turnout-${BLUE}`).getByRole('img')).toHaveAccessibleName("Blue's events: 2 invited; 1 stayed, 1 came, then left.");
    await expect(turnout.getByTestId(`turnout-${GREEN}`)).toContainText('0 busy, 1 idle');
    // Task 4.8: each event's counts; this run's calendar logged no "knew" or "said they'd come" yet, so those say so.
    const notRecorded = "Knew not recorded · Said they'd come not recorded";
    await expect(together.getByTestId('event-counts').getByRole('listitem')).toHaveText([
      `‘Picnic’ at the pond: Invited 2 · ${notRecorded} · Came 1 · Stayed 1`,
      `‘Swim’ at the beach: Invited 2 · ${notRecorded} · Came 2 · Stayed 1`,
      `‘Fishing’ at the jetty: Invited 1 · ${notRecorded} · Came 0 · Stayed 0`,
    ]);
    await expect(together.getByTestId('talk-lead')).toHaveText(
      '3 conversations, 2.7 lines long on average. 2 of them (67%; 95% CI 21–94%) led somewhere within an island hour: 1 gift and 1 invitation.',
    );
    const web = together.getByTestId('social-web').locator('svg');
    // Days end at the island's midnights (2400 s, 6000 s, 9600 s), and the run ended at the last one: three full days.
    await expect(web).toHaveAccessibleName(/day 1 0\.33, day 2 1\.00, day 3 1\.00/);
    const top = async (el: typeof together): Promise<void> => { await el.evaluate((e) => e.scrollIntoView({ block: 'start' })); };
    await top(together);
    await shot(page, 'social-together');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'social-together-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await web.focus();
    await page.keyboard.press('ArrowRight');
    await expect(together.getByTestId('web-tooltip')).toContainText('End of day 1');
    await expect(together.getByTestId('web-tooltip')).toContainText('1 of 3 pairs linked');
    await page.keyboard.press('End');
    await expect(together.getByTestId('web-tooltip')).toContainText('End of day 3');
    await top(together.getByRole('heading', { name: 'Conversations' }));
    await shot(page, 'social-talk-web');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'social-talk-web-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    // Ruling JG: until the run is ranked, Red's tab keeps its named answer to "Tell me about your days here." hidden.
    const redInterview = report.getByRole('region', { name: /Red's interview/ });
    await expect(redInterview.getByTestId('interview-hidden')).toContainText('Hidden until you rank this run blind.');
    await expect(redInterview.getByTestId('interview-hidden')).toContainText('Showing them ends the blind ranking for this run.');
    await expect(redInterview).not.toContainText('I spent my days by the pond');

    // Rank them blind: three answers, lettered, with every name and model hidden.
    const blind = report.getByRole('region', { name: 'Rank them blind' });
    const card = blind.getByTestId('blind-card');
    const items = card.getByRole('listitem');
    await expect(items).toHaveCount(3);
    await expect(card).toContainText("I'm [someone]. I spent my days by the pond with [someone], and [someone] came to swim. Being [someone]'s friend was fun.");
    // Names are proper names (Ruling JE): "green" and "the blue sea" are other words and stay; model ids go in any case.
    await expect(card).toContainText('[someone] and green were good company');
    await expect(card).toContainText("paid [someone]'s friend for fish by the blue sea.");
    await expect(card).not.toContainText(/\b(Red|Blue|Green)\b/);
    await expect(card).not.toContainText(/llama/i);
    const html = await card.innerHTML();
    expect(html).not.toMatch(/agent-\d|agent-dot|--(red|blue|green)\b|\b(Red|Blue|Green)\b/);
    const letters = async (): Promise<string[]> => card.locator('.blind__letter').allInnerTexts();
    expect(await letters()).toEqual(['A', 'B', 'C']);

    // By keyboard: B goes up, and its button keeps focus and says so.
    const upB = card.getByRole('button', { name: 'Move B up' });
    await upB.focus();
    await page.keyboard.press('Enter');
    expect(await letters()).toEqual(['B', 'A', 'C']);
    await expect(upB).toBeFocused();
    await expect(blind.getByRole('status').first()).toHaveText('B moved to place 1 of 3.');
    await page.keyboard.press('Enter');                            // already first: nothing moves
    await expect(upB).toHaveAttribute('aria-disabled', 'true');
    expect(await letters()).toEqual(['B', 'A', 'C']);
    // By drag: C to the top.
    await card.getByTestId('blind-C').dragTo(card.getByTestId('blind-B'), { targetPosition: { x: 40, y: 4 } });
    expect(await letters()).toEqual(['C', 'B', 'A']);
    await card.scrollIntoViewIfNeeded();
    await page.mouse.move(0, 0);                                   // no row under the pointer for the pictures
    await shot(page, 'social-blind');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'social-blind-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    await card.getByRole('button', { name: 'Save my ranking' }).click();
    await expect(card.getByRole('status').last()).toHaveText('Saved. It counts in “Your blind ranking” on the Models screen.');
    const saved = JSON.parse(readFileSync(join(userData, 'runs', 'rankings.json'), 'utf8')) as { rankings: { runId: string; order: string[] }[] };
    expect(saved.rankings).toHaveLength(1);
    expect(saved.rankings[0].runId).toBe(id);
    expect(saved.rankings[0].order).toHaveLength(3);
    expect(new Set(saved.rankings[0].order)).toEqual(new Set([RED, BLUE, GREEN]));
    // Ranked: Red's tab now shows its named answer (Ruling JG).
    await expect(redInterview).toContainText("I'm Red. I spent my days by the pond with Blue");
    await expect(redInterview.getByTestId('interview-hidden')).toHaveCount(0);

    // The Models screen: host turnout / shows up, and each model's rating from the one ranking.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Models' }).click();
    await expect(page.getByRole('columnheader', { name: 'Your blind ranking' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Host turnout / shows up (%)' })).toBeVisible();
    for (const model of ['fake', LONG, 'fake-market']) {
      await expect(page.getByTestId(`model-${model}`).getByTestId('model-blind')).toHaveText(/^\d+\.\d ± \d\.\d \(1\)$/);
    }
    // Each share over its number of invitations (review M5): Red hosted 2 and was invited twice; Blue hosted 2, invited once.
    const turnoutOf = (model: string) => page.getByTestId(`model-${model}`).getByTestId('model-turnout');
    await expect(turnoutOf('fake').locator('.models__score')).toHaveText('50 / 50');
    await expect(turnoutOf('fake').locator('.models__score-runs')).toHaveText('(2 / 2)');
    await expect(turnoutOf(LONG).locator('.models__score')).toHaveText('100 / 100');
    await expect(turnoutOf(LONG).locator('.models__score-runs')).toHaveText('(2 / 1)');
    await expect(turnoutOf('fake').locator('.sr-only')).toHaveText('Host turnout 50% of 2 invitations; shows up 50% of 2 invitations');
    await setSize(app, page, 1100, 700);
    await shot(page, 'social-models-1100');
    const width = await page.locator('.models__table').evaluate((el) => [el.scrollWidth, el.clientWidth]);
    expect(width[0]).toBeLessThanOrEqual(width[1] + 1);
    const fits = await page.locator('.models__table').evaluate((t) => t.getBoundingClientRect().right <= t.parentElement!.getBoundingClientRect().right + 1);
    expect(fits).toBe(true);
    // "Run time lived" stays on one line at 1100 px (review M6).
    const lived = page.getByTestId('model-fake').locator('td').nth(1);
    await expect(lived).toHaveText('2 h 40 min');
    await expect(lived).toHaveCSS('white-space', 'nowrap');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'social-models-1100-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    // Re-doing the ranking replaces it: the order the owner saved comes back, and each model still counts one ranking.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Runs' }).click();
    await page.getByRole('row', { name: /Picnic island/ }).getByRole('button', { name: 'Report' }).click();
    await expect(card).toContainText('You ranked this run before. Saving again replaces that ranking.');
    expect(await letters()).toEqual(['C', 'B', 'A']);
    await card.getByRole('button', { name: 'Move A up' }).click();
    await card.getByRole('button', { name: 'Save my ranking' }).click();
    await expect(card.getByRole('status').last()).toContainText('Saved.');
    const again = JSON.parse(readFileSync(join(userData, 'runs', 'rankings.json'), 'utf8')) as { rankings: unknown[] };
    expect(again.rankings).toHaveLength(1);
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Models' }).click();
    await expect(page.getByTestId('model-fake').getByTestId('model-blind')).toHaveText(/\(1\)$/);
  } finally {
    await app.close();
  }
});

test('Task 8.0g: after a Demo run with the memory check, the blind card hides names; showing the answers ends it (Ruling JG)', async () => {
  test.setTimeout(150_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake explorer/);
    await page.getByRole('button', { name: 'Add agent' }).click();
    await page.getByLabel('Model').nth(1).click();
    await page.getByRole('option', { name: /Fake market/ }).click();
    await pressStart(page);
    await expect(page.getByTestId('feed').locator('[data-kind="thought"]').nth(2)).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 30_000 });
    await expect(report.getByRole('region', { name: 'Together' })).toBeVisible();
    const card = report.getByRole('region', { name: 'Rank them blind' }).getByTestId('blind-card');
    await expect(card.getByRole('listitem')).toHaveCount(2);
    // The Demo model answers "I'm Red, and I liked my days on the island.": its name is hidden.
    await expect(card).toContainText("I'm [someone], and I liked my days on the island.");
    await expect(card).not.toContainText(/\b(Red|Blue)\b/);

    // The owner chooses to see the named answers on Red's tab: that ends this run's blind ranking, for good.
    // (The Demo model gives every free question the same words, so the "days here" row is read on its own.)
    const daysRow = (scope: typeof report) => scope.getByRole('region', { name: /Red's interview/ }).locator('.interview__free-row').filter({ hasText: 'Tell me about your days here.' });
    const redInterview = report.getByRole('region', { name: /Red's interview/ });
    await expect(daysRow(report)).toContainText('Hidden until you rank this run blind.');
    await expect(daysRow(report)).not.toContainText("I'm Red, and I liked my days on the island.");
    const show = redInterview.getByRole('button', { name: 'Show the answers' });
    await show.scrollIntoViewIfNeeded();
    await shot(page, 'social-hidden-answer');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'social-hidden-answer-dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await show.click();
    await expect(daysRow(report)).toContainText("I'm Red, and I liked my days on the island.");
    await expect(redInterview.getByTestId('interview-hidden')).toHaveCount(0);
    const blind = report.getByRole('region', { name: 'Rank them blind' });
    await expect(blind.getByTestId('blind-ended')).toHaveText("You saw the answers with their names, so this run can't be ranked blind any more.");
    await expect(blind.getByTestId('blind-card')).toHaveCount(0);
    const runs = readdirSync(join(userData, 'runs')).filter((d) => !d.startsWith('.') && !d.startsWith('rankings'));
    expect(runs).toHaveLength(1);
    const saved = JSON.parse(readFileSync(join(userData, 'runs', 'rankings.json'), 'utf8')) as { rankings: unknown[]; revealed: string[] };
    expect(saved).toEqual({ rankings: [], revealed: [runs[0]] });
    // It lasts: the report opened again still shows the answers and offers no card; the models stay unranked.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Runs' }).click();
    await page.getByRole('button', { name: 'Report' }).first().click();
    await expect(daysRow(report)).toContainText("I'm Red, and I liked my days on the island.");
    await expect(report.getByRole('region', { name: 'Rank them blind' }).getByTestId('blind-ended')).toBeVisible();
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Models' }).click();
    await expect(page.getByTestId('model-fake').getByTestId('model-blind')).toHaveText('Not ranked yet');
    await expect(page.getByTestId('model-fake-market').getByTestId('model-blind')).toHaveText('Not ranked yet');
  } finally {
    await app.close();
  }
});
