import { test, expect, type Page } from '@playwright/test';
import { launchApp } from './helpers';

// Bug check 2026-11-14 M1 and M2, checked with the keyboard in the app: focus never falls to the page.

/** The bits of the page's elements these checks read (the e2e code has no DOM types). */
type El = {
  tagName: string; id: string; tabIndex: number; disabled?: boolean; getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void; getClientRects(): { length: number }; closest(selector: string): unknown;
};
type Doc = { activeElement: El | null; body: El; querySelectorAll(selector: string): ArrayLike<El> };

/** What has focus: its tag and its accessible-ish name, or "BODY" when it fell to the page. */
const focused = (page: Page) => page.evaluate(() => {
  const doc = (globalThis as unknown as { document: Doc }).document;
  const el = doc.activeElement;
  if (!el || el === doc.body) return 'BODY';
  return `${el.tagName} ${el.getAttribute('aria-label') ?? el.id}`;
});

test('M1: Tab from the Model field, with its list open and scrolling, goes on to the next control', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByLabel('Provider').selectOption({ label: 'Demo' });
    // The Demo list is short: a lower list makes it scroll, as OpenRouter's long one does (a test-only style, not the app's).
    await page.addStyleTag({ content: '.picker__list { max-height: 60px !important; }' });
    const field = page.getByRole('combobox', { name: 'Model' });
    await field.focus();
    const list = page.getByRole('listbox', { name: 'Model' });
    await expect(list).toBeVisible();
    expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    // A press on the list's scroll bar keeps focus in the field, so the list stays open.
    const box = (await list.boundingBox())!;
    await page.mouse.click(box.x + box.width - 3, box.y + box.height / 2);
    await expect(field).toBeFocused();
    await expect(list).toBeVisible();
    // The control after the field in the tab order, the list left out (it is never a Tab stop).
    const next = await field.evaluate((input) => {
      const doc = (globalThis as unknown as { document: Doc }).document;
      const all = Array.from(doc.querySelectorAll('a[href], button, input, select, textarea, [tabindex]'))
        .filter((el) => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length > 0 && !el.closest('[role="listbox"]'));
      const after = all[all.indexOf(input as unknown as El) + 1];
      after.setAttribute('data-next', '');
      return `${after.tagName} ${after.getAttribute('aria-label') ?? after.id}`;
    });
    await page.keyboard.press('Tab');
    await expect.poll(() => focused(page)).toBe(next);
    await expect(page.locator('[data-next]')).toBeFocused();
    await expect(list).toHaveCount(0);                                  // the list closed as focus left the field
  } finally {
    await app.close();
  }
});

test('M2: after a keyboard Remove agent, or Keep in its dialog, focus is on a control, not the page', async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    const add = page.getByRole('button', { name: 'Add agent' });
    await add.click();
    await add.click();                                                  // Red, Blue and Green

    // Remove Red from the keyboard: focus goes to the next agent's name.
    await page.getByRole('button', { name: /^Remove Red/ }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: /^Remove Red/ })).toHaveCount(0);
    await expect.poll(() => focused(page)).not.toBe('BODY');
    await expect(page.locator('.agent-list > li').first().locator('input').first()).toBeFocused();

    // Remove the last agent: focus goes to Add agent.
    await page.locator('.agent-list > li').last().getByRole('button', { name: /^Remove / }).focus();
    await page.keyboard.press('Enter');
    await expect(add).toBeFocused();

    // An agent with a prompt of its own asks first; Keep gives focus back to its Remove. Blue is the one left.
    await page.getByRole('textbox', { name: 'Personal prompt' }).fill('A careful builder.');
    await add.click();
    const remove = page.getByRole('button', { name: /^Remove Blue/ });
    await remove.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Keep' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(remove).toBeFocused();
  } finally {
    await app.close();
  }
});

test("M2: after a keyboard Remove in Settings' price table, focus is on the next row's Remove", async () => {
  const { app, page } = await launchApp();
  try {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Settings' }).click();
    await page.getByText('Edit the price table').click();
    const rows = page.locator('.prices__table tbody tr');
    expect(await rows.count()).toBeGreaterThan(1);
    const second = await rows.nth(1).getByRole('button', { name: /^Remove / }).getAttribute('aria-label');
    await rows.first().getByRole('button', { name: /^Remove / }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: second!, exact: true })).toBeFocused();

    // The last row's Remove gives focus to Add a model.
    await rows.last().getByRole('button', { name: /^Remove / }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Add a model' })).toBeFocused();
  } finally {
    await app.close();
  }
});
