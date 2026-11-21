import { test, expect, type Page } from '@playwright/test';
import { launchApp, openExtras, pressStart, shot } from './helpers';

type LiveGlobals = { __aislandWorldReady?: boolean };
type Api = { runs: { active(): Promise<string | null>; sync(id: string): Promise<{ config: { world: { toolsOff: string[] } } }> } };

/** Waits for the live view to finish loading the island. */
async function worldLoaded(page: Page): Promise<void> {
  await page.waitForFunction(() => (globalThis as unknown as LiveGlobals).__aislandWorldReady === true, null, { timeout: 30_000 });
}

/** Picks the Demo provider and the "Fake owner" model for one agent's card. */
async function chooseOwnerDemo(page: Page, agentId: string): Promise<void> {
  const card = page.getByTestId(`setup-agent-${agentId}`);
  await card.getByLabel('Provider').selectOption({ label: 'Demo' });
  await card.getByLabel('Model').click();
  await page.getByRole('option', { name: /Fake owner/ }).click();
}

test('Stage 7: the Tools step, sex and powers, a prayer in the inbox answered from the Live screen, and the report', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await openExtras(page);                                   // the rules fold under the agents (audit P1-1a)

    // 1. The Tools step lists every tool by group, with its real count. "kick" goes off; both new switches go on.
    const tools = page.getByRole('region', { name: /^Tools \(\d+\)$/ });
    await expect(tools).toBeVisible();
    const count = Number(/\((\d+)\)/.exec((await tools.getByRole('heading').first().innerText()))![1]);
    expect(count).toBeGreaterThanOrEqual(100);
    expect(await tools.getByTestId('tool-row').count()).toBe(count);
    await tools.getByRole('searchbox', { name: 'Find a tool' }).fill('kick');
    await expect(tools.getByTestId('tool-row').filter({ visible: true })).toHaveCount(1);
    const kick = tools.getByRole('switch', { name: 'kick' });
    await expect(kick).toBeChecked();
    await kick.uncheck();
    await expect(kick).not.toBeChecked();
    // Ruling HU: the owner's own switch outlives a visit to the Classic card, which switches the batch tools off by itself.
    await page.getByRole('radio', { name: /^Classic/ }).check();
    await page.getByRole('radio', { name: /^Full island/ }).check();
    await expect(kick).not.toBeChecked();
    await expect(tools.getByRole('switch', { name: 'kick' })).toHaveCount(1);
    await tools.getByRole('searchbox', { name: 'Find a tool' }).fill('juggle');
    await expect(tools.getByRole('switch', { name: 'juggle' })).toBeChecked();   // a batch tool the owner left alone is back on
    await tools.getByRole('searchbox', { name: 'Find a tool' }).fill('kick');
    await tools.getByRole('searchbox', { name: 'Find a tool' }).fill('');
    const play = tools.getByRole('button', { name: /^Play and sport/ });
    await play.click();
    await expect(play).toHaveAttribute('aria-expanded', 'true');
    await expect(tools.getByText('5 of 6 on')).toBeVisible();
    await expect(tools.getByText('Chosen for each agent on the Agents step.')).toBeAttached();
    await page.getByRole('checkbox', { name: /^Agents can talk to you:/ }).check();
    await page.getByRole('checkbox', { name: /^Relationships:/ }).check();
    // For the picture: the step's head, and its first group open (a locked tool, and one this island doesn't have).
    await tools.getByRole('button', { name: /^Look and learn/ }).click();
    await expect(tools.getByText('Always on').first()).toBeVisible();
    await tools.getByRole('heading').first().evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.mouse.move(0, 0);
    await shot(page, 'stage7-tools');

    // 2. Two Demo "Fake owner" agents: Red a woman, Blue a man who can read minds.
    await chooseOwnerDemo(page, 'agent-1');
    await page.getByRole('button', { name: 'Add agent' }).click();
    const red = page.getByTestId('setup-agent-agent-1');
    const blue = page.getByTestId('setup-agent-agent-2');
    await expect(blue.getByLabel('Model')).toHaveValue(/fake-owner|Fake owner/);
    await red.getByRole('radio', { name: 'Female' }).check();
    await blue.getByRole('radio', { name: 'Male', exact: true }).check();
    await blue.getByRole('checkbox', { name: 'Read minds' }).check();
    await expect(red.getByText('Male or Female adds one sentence to its prompt. None adds nothing.')).toBeVisible();

    // 3. Start: Red prays at its first decision, so the toast and the inbox badge show within 15 s.
    await pressStart(page);
    const toast = page.getByTestId('prayer-toast');
    await expect(toast).toContainText('Red prayed: "', { timeout: 15_000 });
    await expect(toast).toHaveAttribute('role', 'status');
    const inbox = page.getByRole('button', { name: /^Inbox/ });
    await expect(inbox.getByTestId('inbox-badge')).toHaveText('1', { timeout: 15_000 });
    await worldLoaded(page);

    await inbox.click();
    const panel = page.getByRole('dialog', { name: 'Inbox' });
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('listitem').first()).toContainText('Red');
    await expect(panel.getByRole('listitem').first()).toContainText('Please send us something to eat.');
    await expect(panel.getByRole('button', { name: 'Close' })).toBeFocused();
    // The picture once the dialog has faded in.
    await panel.evaluate((el) => Promise.all((el as unknown as { getAnimations(): { finished: Promise<unknown> }[] }).getAnimations().map((a) => a.finished)));
    await shot(page, 'stage7-live-inbox');
    await panel.getByRole('button', { name: 'Reply to Red' }).click();
    const composer = page.getByRole('dialog', { name: 'Message' });
    await expect(composer.getByLabel('To')).toHaveValue('agent-1');
    await composer.getByRole('textbox', { name: 'Message' }).fill('Hello Red');
    await expect(composer.getByText('9 / 300')).toBeVisible();
    await composer.getByRole('button', { name: 'Send' }).click();
    const answer = composer.getByTestId('composer-result');
    await expect(answer).toHaveText('Sent to Red.');
    await expect(answer).toHaveAttribute('role', 'status');
    await page.keyboard.press('Escape');
    await expect(composer).toBeHidden();
    await expect(inbox).toBeFocused();                                   // a reply's dialog gives focus back to the Inbox button
    await expect(page.getByTestId('feed').locator('[data-kind="owner"]').first()).toContainText('You to Red: "Hello Red"');
    await expect(inbox.getByTestId('inbox-badge')).toBeHidden();

    // 4. The run was started with kick switched off.
    const toolsOff = await page.evaluate(async () => {
      const api = (globalThis as unknown as { aisland: Api }).aisland;
      const id = await api.runs.active();
      return (await api.runs.sync(id!)).config.world.toolsOff;
    });
    expect(toolsOff).toContain('kick');

    // 6. The keyboard: the Message button opens the dialog, Esc closes it, and focus goes back to the button.
    const message = page.getByTestId('live-topbar').getByRole('button', { name: 'Message' });
    await message.focus();
    await page.keyboard.press('Enter');
    await expect(composer).toBeVisible();
    await expect(composer.getByLabel('To')).toHaveValue('all');
    await page.keyboard.press('Escape');
    await expect(composer).toBeHidden();
    await expect(message).toBeFocused();

    // 5. Stop. The report lists the prayer with the reply under it, and Blue's tab says it had powers.
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 15_000 });
    const yours = report.getByRole('region', { name: 'You and the island' });
    const prayed = yours.getByRole('listitem').filter({ hasText: 'Red prayed: "Please send us something to eat."' });
    await expect(prayed).toBeVisible();
    await expect(prayed.getByRole('list', { name: 'Your answers' })).toContainText('Hello Red');
    await expect(report.getByRole('tab', { name: /^Blue/ })).toContainText('Powers');
    await expect(report.getByRole('tab', { name: /^Blue/ })).toContainText('Man');
    await expect(report.getByRole('tab', { name: /^Red/ })).toContainText('Woman');

    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1424, 1120)).catch(() => {});
    await page.waitForFunction(() => (globalThis as unknown as { innerHeight: number }).innerHeight >= 1100, null, { timeout: 2_000 })
      .catch(() => { /* clamped: take the picture at the size it has */ });
    // For the pictures: the agents' tabs with the Powers and sex chips; then the pairs table and "You and the island".
    await report.getByRole('region', { name: 'The agents' }).evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await shot(page, 'stage7-report-tabs');
    await yours.evaluate((el) => el.scrollIntoView({ block: 'end' }));
    await shot(page, 'stage7-report');
  } finally {
    await app.close();
  }
});
