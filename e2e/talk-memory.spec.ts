import { test, expect } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chooseDemo, launchApp, pressStart, shot } from './helpers';

// Task 4.13, the Stage 4 check: three Demo agents (Fake villagers, who greet the agent nearest them) on the Full island at
// speed 50. A line's speaker is told who heard it (Task 4.2); a message to one agent that names only that agent warns
// before it goes (Task 4.5), and sent to everyone it stays in the agents' observations as a message from the sky; each
// live card shows Company and Fun (Task 4.10); the report builds with no error.

type RunEvent = { type: string; t: number; agentId?: string; tool?: string; message?: string; observation?: string };

const runDir = (userData: string): string => join(userData, 'runs', readdirSync(join(userData, 'runs'))[0]);
/**
 * The run's log, read while the app may still be writing it: every whole line (a line ends with a newline), so a last line
 * caught half-written is left for the next read.
 */
const runEvents = (userData: string): RunEvent[] => readFileSync(join(runDir(userData), 'events.jsonl'), 'utf8')
  .split('\n').slice(0, -1).filter(Boolean).map((l) => JSON.parse(l) as RunEvent);

const MESSAGE = 'I think Red likes you';

test("a Demo run: who heard, the owner's message and its warning, company and fun, and the report", async () => {
  test.setTimeout(180_000);
  const { app, page, userData } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await chooseDemo(page, /Fake villager/);
    const add = page.getByRole('button', { name: 'Add agent' });
    await add.click();
    await add.click();
    await expect(page.getByTestId(/^setup-agent-/)).toHaveCount(3);
    await page.getByLabel('Memory check at the end').uncheck();       // the report at once, with no interview to wait for
    await pressStart(page);

    // Company and Fun are on in the Full preset; with more than one agent every card has both bars.
    for (const id of ['agent-1', 'agent-2', 'agent-3']) {
      const card = page.getByTestId(`agent-card-${id}`);
      for (const name of ['Company', 'Fun']) await expect(card.getByRole('meter', { name }), `${id}'s ${name}`).toBeVisible();
    }

    // Who heard: a villager's greeting comes back with the names of those who heard it.
    const heard = (): string => runEvents(userData).find((e) => e.type === 'action' && e.tool === 'say' && /heard you\.|too far away to hear\./.test(e.message ?? ''))?.message ?? '';
    await expect.poll(heard, { timeout: 60_000 }).toMatch(/^You said: "Hello, (Red|Blue|Green)\." .*(heard you|too far away to hear)\./);

    // The owner's message: to Red, naming only Red, it warns; sent to everyone instead, it goes.
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Message' }).click();
    const composer = page.getByRole('dialog', { name: 'Message' });
    await composer.getByLabel('To').selectOption({ label: 'Red' });
    await composer.getByRole('textbox', { name: 'Message' }).fill(MESSAGE);
    const warning = composer.getByTestId('composer-name-warning');
    await expect(warning).toHaveText('This goes to Red, and the only agent it names is Red. Did you mean to send it to someone else?');
    await composer.getByLabel('To').selectOption('all');
    await expect(warning).toHaveCount(0);
    await composer.getByRole('button', { name: 'Send' }).click();
    await expect(composer.getByTestId('composer-result')).toHaveText('Sent to everyone.');
    await page.keyboard.press('Escape');
    await expect(composer).toBeHidden();
    await expect(page.getByTestId('feed').locator('[data-kind="owner"]').first()).toContainText(`You to everyone: "${MESSAGE}"`);

    // Read at a turn, the message then stays in that agent's later observations as a message from the sky (today).
    const sky = (): number => runEvents(userData).filter((e) => e.type === 'decision'
      && /^MESSAGES FROM THE SKY \(today\):\n- \d\d:\d\d .*I think Red likes you/m.test(e.observation ?? '')).length;
    await expect.poll(sky, { timeout: 60_000 }).toBeGreaterThan(0);
    await page.mouse.move(0, 0);
    await shot(page, 'talk-memory-live');

    // Stop: the report builds, with no error on the screen and no skipped turn.
    await expect(page.locator('.note--error')).toHaveCount(0);
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 60_000 });
    await expect(report.getByRole('tablist', { name: 'Agents' }).getByRole('tab')).toHaveCount(3);
    await expect(page.locator('.note--error')).toHaveCount(0);
    await expect(page.getByRole('alert').filter({ hasText: /\S/ })).toHaveCount(0);
    expect(runEvents(userData).filter((e) => e.type === 'decision' && (e as { skipped?: boolean }).skipped === true)).toEqual([]);
    await page.mouse.move(0, 0);
    await shot(page, 'talk-memory-report');
  } finally {
    await app.close();
  }
});
