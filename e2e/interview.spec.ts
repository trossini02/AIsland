import { test, expect } from '@playwright/test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chooseDemo, launchApp, pressStart, shot } from './helpers';

const QUESTION = 'What did you like best here?';

test('Ruling IZ: the owner skips the questions of a slow model, by keyboard, and the report opens at once', async () => {
  test.setTimeout(120_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake slow answers/);          // its interview answers take a minute unless called off
    await pressStart(page);
    await expect(page.getByTestId('feed').locator('[data-kind="thought"]').first()).toBeVisible({ timeout: 30_000 });
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    const dialog = page.getByRole('dialog');
    // BusyLabel keeps both wordings in the button, one hidden: only the one shown counts (review M3).
    const shown = dialog.locator('.btn--danger .busy-label > span:not(.is-hidden)');
    await expect(shown).toHaveText('Stop run');
    await dialog.getByRole('button', { name: 'Stop run' }).click();
    await expect(shown).toHaveText('Stopping…');
    await expect(dialog.locator('.btn--danger')).toHaveAccessibleName('Stopping…');
    const skip = dialog.getByRole('button', { name: 'Skip the questions' });
    await expect(skip).toBeFocused();                     // it takes focus as it appears
    await expect(dialog.getByRole('status')).toContainText('You can skip the questions');
    // One polite region at a time: the banner behind the dialog says nothing while the dialog does (review M8).
    await expect(page.getByTestId('interview-banner')).toHaveCount(0);
    await shot(page, 'interview-skip');
    const at = Date.now();
    await page.keyboard.press('Enter');
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 10_000 });
    expect(Date.now() - at).toBeLessThan(10_000);
    await expect(report.getByRole('region', { name: /Red's interview/ })).toContainText('No answer: you skipped the questions.');
    const runs = join(userData, 'runs');
    const [id] = readdirSync(runs).filter((d) => !d.startsWith('.'));
    const events = readFileSync(join(runs, id, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { type: string; error?: string | null });
    expect(events.filter((e) => e.type === 'interview').map((e) => e.error)).toEqual(Array(3).fill('You skipped the questions.'));
  } finally {
    await app.close();
  }
});

test('Task 8.0f: the owner adds a question, a Demo run is stopped, and the report\'s Interview section shows every agent\'s answer', async () => {
  test.setTimeout(150_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '20' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake explorer/);
    await page.getByRole('button', { name: 'Add agent' }).click();

    // The memory check is on by default, and the estimate has its own Interview line.
    const check = page.getByRole('checkbox', { name: /Memory check at the end/ });
    await expect(check).toBeChecked();
    await expect(page.getByTestId('estimate-interview')).toContainText('Interview at the end');
    await expect(page.getByTestId('estimate-interview')).toContainText('free');

    // Up to 5 questions of the owner's own, each with the placeholder.
    const add = page.getByRole('button', { name: 'Add a question' });
    await add.click();
    const field = page.getByLabel('Your question 1');
    await expect(field).toHaveAttribute('placeholder', 'Who was your favourite and why?');
    await expect(field).toHaveAttribute('maxlength', '200');
    await field.fill(QUESTION);
    for (let i = 0; i < 4; i++) await add.click();
    await expect(page.getByLabel(/^Your question \d$/)).toHaveCount(5);
    await expect(add).toBeDisabled();
    for (let i = 5; i > 1; i--) await page.getByRole('button', { name: `Remove question ${i}` }).click();
    await expect(page.getByLabel(/^Your question \d$/)).toHaveCount(1);
    await check.focus();
    await shot(page, 'interview-setup');

    // Switched off, the questions go and so does the Interview line; on again, they come back.
    await check.uncheck();
    await expect(page.getByLabel('Your question 1')).toHaveCount(0);
    await expect(page.getByTestId('estimate-interview')).toHaveCount(0);
    await check.check();
    await expect(page.getByLabel('Your question 1')).toHaveValue(QUESTION);

    await pressStart(page);
    await expect(page.getByTestId('feed').locator('[data-kind="thought"]').nth(2)).toBeVisible({ timeout: 30_000 });
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Stop' }).click();
    // (The busy wording, shown while the agents answer, is checked with the slow Demo model above.)
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();

    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 30_000 });
    const section = report.getByRole('region', { name: 'Interview', exact: true });
    await expect(section).toBeVisible();
    // The owner's question, with each agent's answer side by side.
    const own = section.getByTestId('own-questions');
    await expect(own).toContainText(QUESTION);
    for (const name of ['Red', 'Blue']) {
      await expect(own.getByRole('columnheader', { name })).toBeVisible();
      await expect(own).toContainText(`I'm ${name}`);
    }
    // Each agent's three scores.
    const scores = section.getByTestId('interview-scores');
    await expect(scores.getByRole('row')).toHaveCount(3);
    await expect(scores).toContainText('%');
    await section.scrollIntoViewIfNeeded();
    await shot(page, 'interview-report');

    // The agent's tab: each marked question with its true answer and a tick or a cross for each way it was asked.
    const panel = report.getByRole('tabpanel');
    const mine = panel.getByRole('region', { name: /Red's interview/ });
    await expect(mine).toContainText('Who did you spend the most time near?');
    await expect(mine).toContainText('True answer');
    await expect(mine.getByTestId('interview-mark').first()).toHaveAttribute('aria-label', /^(Right|Wrong|Partly right|No answer)/);
    // H1 (Task 4.7 re-review M5): a run with today's rules names its first way "Recent turns" all the way from the report
    // to the agent's own interview table, never an older run's "With everything" (Ruling NG).
    await expect(mine.getByRole('columnheader', { name: /^Recent turns/ })).toBeVisible();
    await expect(mine).not.toContainText('With everything');
    await mine.scrollIntoViewIfNeeded();
    await shot(page, 'interview-agent');
    await page.emulateMedia({ colorScheme: 'dark' });
    await shot(page, 'interview-agent-dark');
    await page.emulateMedia({ colorScheme: 'light' });

    // The Models screen: the model's memory score and notebook worth, each over its runs, at the app's smallest width too.
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Models' }).click();
    const row = page.getByTestId('model-fake');
    await expect(row.getByTestId('model-memory')).toContainText('%');
    await expect(row.getByTestId('model-memory')).toContainText('1 run');
    await expect(row.getByTestId('model-notebook')).toContainText(/pts?/);
    // Ruling NG: the memory score is what the agents got right with what their next turn would have had, not "everything".
    const notes = page.getByRole('list', { name: 'Notes to the table' });
    await expect(notes).toContainText('got right with what their next turn would have had: their recent turns');
    await expect(notes).not.toContainText('everything');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1100, 700));
    await page.waitForFunction(() => (globalThis as unknown as { innerWidth: number }).innerWidth === 1100);
    await shot(page, 'interview-models');
    // Two more columns (13), and the table still fits at 1100px, with no sideways scroll.
    const fits = await page.locator('.models__table').evaluate((t) => t.getBoundingClientRect().right <= t.parentElement!.getBoundingClientRect().right + 1);
    expect(fits).toBe(true);

    // Logged: three conditions for each agent, the owner's question asked identically.
    const runs = join(userData, 'runs');
    const [id] = readdirSync(runs).filter((d) => !d.startsWith('.'));
    const events = readFileSync(join(runs, id, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { type: string; agentId?: string; condition?: string; asked?: { id: string; text: string }[] });
    const interviews = events.filter((e) => e.type === 'interview');
    expect(interviews.map((e) => `${e.agentId}:${e.condition}`).sort()).toEqual(
      ['agent-1:full', 'agent-1:none', 'agent-1:notebook', 'agent-2:full', 'agent-2:none', 'agent-2:notebook'],
    );
    for (const e of interviews.filter((x) => x.condition === 'full')) expect(e.asked!.at(-1)).toEqual({ id: 'c1', text: QUESTION });
    const summary = JSON.parse(readFileSync(join(runs, id, 'summary.json'), 'utf8')) as { agents: { memoryScore: number | null }[] };
    for (const a of summary.agents) expect(typeof a.memoryScore).toBe('number');
  } finally {
    await app.close();
  }
});
