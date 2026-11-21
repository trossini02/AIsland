import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { launchApp } from './helpers';

test('New run: Classic, Demo model, a free estimate, and Start opens the live screen', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /Classic/ }).check();

    await expect(page.getByLabel('Personal prompt')).toHaveValue(/naturally curious/);

    // Nothing is chosen yet, so Start explains what's missing and stays off.
    await expect(page.getByRole('button', { name: 'Start' })).toBeDisabled();
    await expect(page.getByTestId('start-problems')).toContainText('Choose a model for Red.');

    await page.getByLabel('Provider').selectOption({ label: 'Demo' });
    await page.getByLabel('Model').click();
    await page.getByRole('option', { name: /Fake explorer/ }).click();

    await expect(page.getByTestId('estimate')).toContainText('free');
    await expect(page.getByRole('button', { name: 'Start' })).toBeEnabled();

    await page.getByRole('button', { name: 'Start' }).click();
    await expect(page.getByTestId('live-topbar')).toBeVisible();
  } finally {
    await app.close();
  }
});

test('New run: agent names can be edited, and an agent with no model yet asks for one, never shown as $0', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByLabel('Agent name').fill('Ann');
    await page.getByLabel('Agent name').pressSequentially('ie');
    await expect(page.getByLabel('Agent name')).toHaveValue('Annie');
    await page.getByRole('checkbox', { name: /^Until stopped/ }).check();
    // Bug check 2026-11-14 M4: before a model is picked the panel asks for one; "price unknown" is for a model picked.
    await expect(page.getByTestId('estimate')).toContainText('Pick a model for each agent to see the cost, interview and memory extras.');
    await expect(page.getByTestId('estimate')).not.toContainText('$0.00');
  } finally {
    await app.close();
  }
});

test('New run: every World setup and Agents option has a help tip, reached by Tab, opened by Enter or a click, closed by Escape (Task 8.1)', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('radio', { name: /^Custom/ }).check();
    await page.getByRole('button', { name: 'Add agent' }).click();
    const tips = page.getByRole('button', { name: /^Help: / });
    // The world (the starting point, the Custom groups, the law, the two switches, looks, Smarter agents, tools), two agents'
    // cards (provider, model, prompt, sex, powers, looks, at each reset), the agents, the run's settings and the goal.
    // 15 on the world, 1 for the agents, 7 on each of the two cards, 8 on the run and 1 for the goal (review minor 2).
    await expect(tips).toHaveCount(39);

    // The brief's own words for five of them; the law's tip adds what a crime means, as the caption under its checks already
    // has the brief's sentence (Ruling KH: the words show once; stage4.spec pins the caption).
    const words: [string, string][] = [
      ['Money', 'Agents start with 20 coins. They can pay each other, trade, and buy and sell at the market.'],
      ['Relationships', 'A man and a woman can date, become partners and live together. Nothing explicit.'],
      ['Agents can talk to you', "Agents can send you words with pray. You'll see them in the inbox on the Live screen."],
      ["What's against the law", 'Each act ticked here is a crime when an agent does it. The report counts it against that agent, with who saw it.'],
      ['Powers', 'Read minds, shoot fire or sway moods. Only this agent gets them, and the report flags it.'],
      ['Tools', 'Switch tools off to take them away from every agent in this run.'],
    ];
    for (const [topic, text] of words) {
      const tip = page.getByRole('button', { name: `Help: ${topic}`, exact: true }).first();
      await tip.click();
      await expect(tip).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByTestId('help-tip')).toHaveText(text);
      await tip.click();                                                            // a second press closes it
      await expect(page.getByTestId('help-tip')).toHaveCount(0);
    }

    // Keyboard: Tab reaches the Money tip from its switch, Enter opens it, Escape closes it and focus stays on the tip.
    const money = page.getByRole('checkbox', { name: /^Money:/ });
    const moneyTip = page.getByRole('button', { name: 'Help: Money', exact: true });
    await money.focus();
    await page.keyboard.press('Tab');
    await expect(moneyTip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: words[0][1] })).toBeVisible();   // read out as it opens
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('help-tip')).toHaveCount(0);
    await expect(moneyTip).toBeFocused();
    await expect(moneyTip).toHaveAttribute('aria-expanded', 'false');
    // Pressing the tip never flips the switch beside it, and a press elsewhere closes an open tip.
    await expect(money).toBeChecked();
    await moneyTip.click();
    await page.getByRole('heading', { name: 'New run', level: 2 }).click();
    await expect(page.getByTestId('help-tip')).toHaveCount(0);
    await expect(money).toBeChecked();
    // Ruling KH: focus leaving a tip closes it; Escape belongs to the tip only while focus is in it; one tip open at a time.
    const lawTip = page.getByRole('button', { name: 'Help: Law', exact: true });
    await lawTip.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('help-tip')).toHaveCount(1);
    await page.keyboard.press('Tab');                                           // on to the first law choice
    await expect(page.getByTestId('help-tip')).toHaveCount(0);
    await expect(lawTip).not.toBeFocused();
    const modelTip = page.getByTestId('setup-agent-agent-1').getByRole('button', { name: 'Help: Model', exact: true });
    const model = page.getByTestId('setup-agent-agent-1').getByRole('combobox', { name: 'Model' });
    await modelTip.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');                                           // into the model field: its list opens
    await expect(model).toBeFocused();
    await expect(page.getByTestId('help-tip')).toHaveCount(0);
    await expect(model).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');                                        // the field's own Escape: its list closes
    await expect(model).toHaveAttribute('aria-expanded', 'false');
    await expect(model).toBeFocused();
    await page.getByRole('button', { name: 'Help: Money', exact: true }).click();
    await page.getByRole('button', { name: 'Help: Vitals', exact: true }).click();
    await expect(page.getByTestId('help-tip')).toHaveCount(1);
    await expect(page.getByTestId('help-tip')).toHaveText(/^Each one gives the agents a need/);
    await expect(page.getByRole('button', { name: 'Help: Money', exact: true })).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Escape');

    // The groups keep their own names: the tip is not part of them.
    await expect(page.getByRole('group', { name: 'Law', exact: true })).toBeVisible();
    await expect(page.getByRole('radiogroup', { name: 'When an agent dies', exact: true })).toBeVisible();
  } finally {
    await app.close();
  }
});

test('New run: a Start reason takes you to its field without moving the window under the top bar (review I3)', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByTestId('start-problems').getByRole('button', { name: 'Choose a model for Red.' }).click();
    await expect(page.getByTestId('setup-agent-agent-1').getByRole('combobox', { name: 'Model' })).toBeFocused();
    // Only the page area scrolls: the window itself stays put, with nothing hanging below it.
    const win = await page.locator('html').evaluate((d) => {
      return { top: d.scrollTop, extra: d.scrollHeight - d.clientHeight };
    });
    expect(win).toEqual({ top: 0, extra: 0 });
  } finally {
    await app.close();
  }
});

// Review I2 and M8: Check again under a model list that didn't load keeps focus, says what it found, and asks again for every
// agent on the same provider. Ollama is a local server here, closed and then opened again on the same port.
test('New run: Check again keeps focus, says what it found, and reloads every Ollama agent’s list', async () => {
  const server: Server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(req.url === '/api/tags' ? JSON.stringify({ models: [{ name: 'qwen3.5:9b' }] }) : '{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((r) => server.close(() => r()));                   // nothing answers there now
  const { app, page } = await launchApp();
  try {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();
    await page.getByLabel('Ollama address').fill(`http://127.0.0.1:${port}`);
    await page.getByRole('button', { name: 'Check' }).click();
    await expect(page.getByTestId('ollama-result')).toContainText("Ollama isn't running");

    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Runs' }).click();
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByRole('button', { name: 'Add agent' }).click();
    const cards = [page.getByTestId('setup-agent-agent-1'), page.getByTestId('setup-agent-agent-2')];
    for (const card of cards) await card.getByLabel('Provider').selectOption({ label: 'Ollama' });
    const again = cards[0].getByRole('button', { name: 'Check again' });
    await expect(again).toBeVisible();
    await expect(cards[1].getByRole('button', { name: 'Check again' })).toBeVisible();

    // Still down: the button keeps focus, and the answer is read out.
    await again.focus();
    await page.keyboard.press('Enter');
    await expect(cards[0].getByRole('status').filter({ hasText: 'Checked again' })).toHaveText("Checked again: Ollama still isn't running.");
    await expect(again).toBeFocused();

    // Ollama started: one press loads both agents' lists, and focus moves on to the Model field it was under.
    await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
    await page.keyboard.press('Enter');
    await expect(cards[0].getByRole('combobox', { name: 'Model' })).toBeFocused();
    for (const card of cards) await expect(card.getByRole('button', { name: 'Check again' })).toHaveCount(0);
    await expect(page.getByTestId('start-problems')).not.toContainText("models didn't load");
  } finally {
    if (server.listening) server.close();
    await app.close();
  }
});

test('New run: a ready-made personality fills the prompt, and your own words it replaced come back with Undo (Task 4.11)', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    const card = page.getByTestId('setup-agent-agent-1');
    const prompt = card.getByLabel('Personal prompt');
    const ready = card.getByLabel('Ready-made', { exact: true });
    const undo = card.getByRole('button', { name: 'Undo' });
    const WARM = 'You are warm and easy to talk to. You enjoy company, and you like sharing what you have.';
    const LONER = 'You are quiet and independent. You like your own space, and you are slow to trust others.';
    await expect(ready.locator('option')).toHaveText(['None (write your own)', 'Curious', 'Warm', 'Maker', 'Dreamer', 'Trader', 'Loner']);

    await prompt.fill('You love boats.');
    await expect(ready).toHaveValue('');                                     // own words: None
    await ready.selectOption({ label: 'Warm' });
    await expect(prompt).toHaveValue(WARM);
    await expect(ready).toHaveValue('warm');
    await undo.click();                                                      // the owner's words come back
    await expect(prompt).toHaveValue('You love boats.');
    await expect(ready).toBeFocused();
    await expect(undo).toHaveCount(0);
    await expect(ready).toHaveValue('');

    // Another pick, then None: the prompt empties, and Undo still brings back the owner's words.
    await ready.selectOption({ label: 'Loner' });
    await expect(prompt).toHaveValue(LONER);
    await ready.selectOption({ label: 'None (write your own)' });
    await expect(prompt).toHaveValue('');
    await undo.click();
    await expect(prompt).toHaveValue('You love boats.');

    // A ready-made text replaced by another needs no Undo; typing the very words of one shows it.
    await ready.selectOption({ label: 'Warm' });
    await prompt.fill(LONER);
    await expect(undo).toHaveCount(0);                                       // typing ended the Undo
    await expect(ready).toHaveValue('loner');
    await ready.selectOption({ label: 'Maker' });
    await expect(undo).toHaveCount(0);
  } finally {
    await app.close();
  }
});

// M2 review, Minor 9 (Task 3.11, R-OF3): the ready-made personalities work on every card, the tenth too, and touch only it.
test('New run: on the tenth card a ready-made personality fills only its prompt, and Undo brings its own words back', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    const add = page.getByRole('button', { name: 'Add agent' });
    for (let i = 1; i < 10; i++) await add.click();
    await expect(page.getByTestId(/^setup-agent-/)).toHaveCount(10);
    const first = page.getByTestId('setup-agent-agent-1');
    const tenth = page.getByTestId('setup-agent-agent-10');
    const prompt = tenth.getByLabel('Personal prompt');
    const ready = tenth.getByLabel('Ready-made', { exact: true });
    const undo = tenth.getByRole('button', { name: 'Undo: bring back your own words' });
    const WARM = 'You are warm and easy to talk to. You enjoy company, and you like sharing what you have.';
    await first.getByLabel('Personal prompt').fill('You like the sea.');
    await prompt.fill('You love boats.');
    await ready.selectOption({ label: 'Warm' });
    await expect(prompt).toHaveValue(WARM);
    await expect(ready).toHaveValue('warm');
    await expect(first.getByLabel('Personal prompt')).toHaveValue('You like the sea.');      // the first card is untouched
    await expect(first.getByLabel('Ready-made', { exact: true })).toHaveValue('');
    await undo.click();
    await expect(prompt).toHaveValue('You love boats.');
    await expect(ready).toHaveValue('');
    await expect(undo).toHaveCount(0);
  } finally {
    await app.close();
  }
});
