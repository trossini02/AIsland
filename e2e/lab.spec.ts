import { test, expect, type Locator, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chooseDemo, clipped, launchApp, openExtras, pressStart, setSize, sideways } from './helpers';

// Task 8.5, the lab pass (Rulings KQ, KR): the styling problems the bug check found (W\styling-from-bugcheck.md), each at
// the size it was found at, and the order of the findings on the Compare screen. Pictures go to test-results/screens/, next
// to screens.spec's, so a before and an after can be laid side by side.

const DIR = 'test-results/screens';
const LONG_NAME = 'W'.repeat(24);
const QUESTION = 'Who was your favourite and why?';

type Rect = { left: number; right: number; top: number; bottom: number; width: number; height: number };
type Node = {
  children: ArrayLike<Node>; scrollWidth: number; clientWidth: number; className: string; textContent: string | null;
  getBoundingClientRect(): Rect; querySelectorAll(s: string): ArrayLike<Node>;
};

/** The light and dark pictures of the state on screen, at the window's current size. */
async function snap(page: Page, name: string): Promise<void> {
  mkdirSync(DIR, { recursive: true });
  const { w, h } = await page.evaluate(() => {
    const g = globalThis as unknown as { innerWidth: number; innerHeight: number };
    return { w: g.innerWidth, h: g.innerHeight };
  });
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    writeFileSync(`${DIR}/${name}-${theme}-${w}x${h}.png`, await page.screenshot());
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** How many of `items` inside `container` are wholly in its visible box. */
const wholeIn = (container: Locator, items: string): Promise<number> => container.evaluate((box, sel) => {
  const outer = box.getBoundingClientRect();
  return [...(box as unknown as Node).querySelectorAll(sel) as unknown as Node[]].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.height > 0 && r.top >= outer.top - 0.5 && r.bottom <= outer.bottom + 0.5;
  }).length;
}, items);


test('Task 8.5: five agents at the smallest window, a 24-letter name in the estimate, the report\'s tabs and the owner\'s questions', async () => {
  test.setTimeout(360_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    await chooseDemo(page, /Fake society/);
    await page.getByTestId('setup-agent-agent-1').getByLabel('Agent name').fill(LONG_NAME);
    for (let i = 1; i < 5; i++) await page.getByRole('button', { name: 'Add agent' }).click();
    await page.getByRole('button', { name: 'Add a question' }).click();
    await page.getByLabel('Your question 1').fill(QUESTION);

    // Bug check item 3: at 1100 px a long name without spaces kept its price whole and pushed the page sideways by 11 px.
    await setSize(app, page, 1100, 700);
    const estimate = page.getByTestId('estimate');
    await expect(estimate.locator('.estimate__agents li')).toHaveCount(5);
    await expect(estimate.locator('.estimate__agents li').first()).toContainText('free');
    await estimate.scrollIntoViewIfNeeded();
    await page.waitForTimeout(300);
    expect.soft(await sideways(page), 'New run at 1100 px scrolls sideways').toBeLessThanOrEqual(0);
    const priceOut = await estimate.locator('.estimate__agents li').evaluateAll((rows) => rows.filter((li) => {
      const row = li.getBoundingClientRect();
      return [...li.children].some((c) => c.getBoundingClientRect().right > row.right + 0.5);
    }).length);
    expect.soft(priceOut, 'an agent\'s price reaches past its row in "What it will cost"').toBe(0);
    await snap(page, 'lab-new-run-long-name');

    await pressStart(page);
    await expect(page.getByTestId('feed').locator('[data-kind="thought"]').nth(4)).toBeVisible({ timeout: 60_000 });
    await setSize(app, page, 1280, 800);
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    const report = page.getByTestId('report');
    await expect(report).toBeVisible({ timeout: 90_000 });
    const own = report.getByTestId('own-questions');
    await expect(own).toContainText(QUESTION, { timeout: 30_000 });

    // Findings first: "Run again" and "Compare with…" come after what the agents did, not between the findings.
    const after = await report.getByRole('region', { name: 'Experiments' }).evaluate((ex, agents) => {
      const doc = (ex as unknown as { ownerDocument: { getElementById(id: string): unknown } }).ownerDocument;
      const at = doc.getElementById(agents) as { compareDocumentPosition(o: unknown): number } | null;
      return at !== null && (at.compareDocumentPosition(ex) & 4) !== 0;                     // DOCUMENT_POSITION_FOLLOWING
    }, 'agents-title');
    expect.soft(after, 'Experiments comes after the agents').toBe(true);

    // Fix round 1 (review I2): findings first, then evidence. The measures across agents (Behaviour, Between agents, the
    // interview's scores) come before each agent's own tab, and each is a paper's table followed by its notes.
    const before = await report.getByRole('region', { name: 'Behaviour' }).evaluate((b, agents) => {
      const doc = (b as unknown as { ownerDocument: { getElementById(id: string): unknown } }).ownerDocument;
      const at = doc.getElementById(agents) as { compareDocumentPosition(o: unknown): number } | null;
      return at !== null && (at.compareDocumentPosition(b) & 2) !== 0;                      // DOCUMENT_POSITION_PRECEDING
    }, 'agents-title');
    expect.soft(before, 'Behaviour comes before the agents\' tabs').toBe(true);
    for (const table of [report.getByTestId('behaviour-grid'), report.locator('table.pairs'), report.getByTestId('interview-scores')]) {
      await expect.soft(table).toHaveClass(/\bpaper-table\b/);
      expect.soft(await table.evaluate((t) => t.nextElementSibling?.matches('ul.table-notes') ?? false), 'notes follow the table').toBe(true);
    }

    // Bug check items 2 and 1: with five agents every tab's words were cut off, even at 1920; and a 24-letter name ran
    // out of its column into the next head in "Your questions".
    const tabs = report.getByRole('tablist', { name: 'Agents' });
    for (const [w, h] of [[1100, 700], [1280, 800], [1920, 1080]] as const) {
      await setSize(app, page, w, h);
      await tabs.scrollIntoViewIfNeeded();
      expect.soft(await clipped(tabs), `the agents' tabs at ${w} x ${h}`).toEqual([]);
      // Ruling OQ: five agents keep their tabs on one row, as before the ten-agent change (more than five may take more rows).
      const tops = await tabs.getByRole('tab').evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
      expect.soft(new Set(tops).size, `the five tabs share one row at ${w} x ${h}: tops ${tops.join(', ')}`).toBe(1);
      if (w !== 1280) await snap(page, 'lab-report-tabs');
      await own.scrollIntoViewIfNeeded();
      const heads = await own.locator('thead th').evaluateAll((ths) => ths.filter((th) => {
        const cell = th.getBoundingClientRect();
        return [...th.querySelectorAll('*')].some((c) => c.getBoundingClientRect().right > cell.right + 0.5);
      }).map((th) => (th.textContent ?? '').trim()));
      expect.soft(heads, `a head in "Your questions" runs out of its column at ${w} x ${h}`).toEqual([]);
      if (w !== 1280) await snap(page, 'lab-report-questions');
    }
  } finally {
    await app.close();
  }
});

// Bug check item 4: five agents at 1100 x 700 showed two cards and about two lines of the log beside the island.
test('Task 8.5: five agents beside the island at the smallest window show three whole notes and three whole lines of the log', async () => {
  test.setTimeout(180_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  try {
    await page.getByRole('button', { name: 'New run' }).first().click();
    // The shipped default (H1, after Tasks 4.7 and 4.10): Smarter agents on, so each note has its Plan line, and Company
    // and fun on, so each note has six vitals.
    await chooseDemo(page, /Fake society/);
    for (let i = 1; i < 5; i++) await page.getByRole('button', { name: 'Add agent' }).click();
    await page.getByLabel('Memory check at the end').uncheck();
    await openExtras(page);
    await expect(page.getByTestId('smarter-panel').getByRole('checkbox', { name: /^Smarter agents:/ })).toBeChecked();
    await pressStart(page);
    await page.waitForFunction(() => (globalThis as unknown as { __aislandWorldReady?: boolean }).__aislandWorldReady === true, null, { timeout: 30_000 });
    await expect(page.getByTestId('feed').locator('li').nth(11)).toBeVisible({ timeout: 60_000 });
    const bar = page.getByTestId('live-topbar');
    await bar.getByRole('button', { name: 'Pause' }).click();
    await expect(bar.getByRole('button', { name: 'Resume' })).toBeVisible();
    await setSize(app, page, 1100, 700);
    await page.waitForTimeout(800);
    const cards = await wholeIn(page.getByTestId('live-agents'), ':scope > li');
    await expect(page.getByTestId('live-agents').locator('.live-agent__plan').first()).toBeVisible();
    await expect(page.getByTestId('live-agents').locator(':scope > li').first().getByRole('meter')).toHaveCount(6);
    const lines = await wholeIn(page.locator('.live__pane').first(), '.feed__item');
    expect.soft(cards, 'whole agent notes beside the island at 1100 x 700').toBeGreaterThanOrEqual(3);
    expect.soft(lines, 'whole lines of the log beside the island at 1100 x 700').toBeGreaterThanOrEqual(3);
    // The picture shows the notes as the run drew them, before anything below changes the page.
    await snap(page, 'lab-live-five');
    // Fix round 1 (review I1): what each agent is doing is never cut off to make the notes fit.
    for (const doing of await page.getByTestId('live-agents').locator('.live-agent__doing').all()) {
      expect.soft(await clipped(doing), 'what an agent is doing, in a dense note').toEqual([]);
    }
    // The longest state line a note can show (agentStatus.ts), put in the first note as the app draws it: a state that is
    // down carries `live-agent__doing--down`, whose label is semibold (fix round 2, re-review N4).
    const first = page.getByTestId('live-agents').locator('.live-agent__doing').first();
    const drawn = await first.evaluate((el) => {
      const e = el as unknown as { innerHTML: string; className: string };
      const was = { html: e.innerHTML, cls: e.className };
      e.className += ' live-agent__doing--down';
      e.innerHTML = '<span class="live-agent__label">Dead</span><span class="live-agent__sep"> · </span>out for the rest of the run';
      return was;
    });
    expect.soft(await clipped(first), 'the longest state line, in a dense note').toEqual([]);
    await first.evaluate((el, was) => { Object.assign(el as unknown as object, { className: was.cls, innerHTML: was.html }); }, drawn);
    // H1 fix round (review half 2, Minors 4 and 5): an awake agent's long state beside "thinking…" (which keeps its room) is
    // never cut either; the plan is drawn after it on that row in a short window, and is first in the page's order.
    const status = page.getByTestId('agent-status-agent-1');
    const awake = await status.evaluate((el) => {
      type E = { innerHTML: string; textContent: string | null; querySelector(s: string): E };
      const row = el as unknown as E;
      const [doing, thinking] = [row.querySelector('.live-agent__doing'), row.querySelector('.live-agent__thinking')];
      const was = { doing: doing.innerHTML, thinking: thinking.textContent };
      doing.innerHTML = '<span class="live-agent__label">Doing</span> walking to the north beach';   // a long one the sim says
      thinking.textContent = 'thinking…';
      return was;
    });
    expect.soft(await clipped(status.locator('.live-agent__doing')), 'a long awake state beside "thinking…", in a dense note').toEqual([]);
    const order = await status.evaluate((el) => {
      type R = { left: number; top: number };
      type E = { children: { className: string }[]; querySelector(s: string): { getBoundingClientRect(): R } };
      const row = el as unknown as E;
      const [plan, doing] = [row.querySelector('.live-agent__plan').getBoundingClientRect(), row.querySelector('.live-agent__doing').getBoundingClientRect()];
      return { firstInPage: row.children[0].className, planRightOfDoing: plan.left > doing.left, sameRow: Math.abs(plan.top - doing.top) < 4 };
    });
    expect.soft(order).toEqual({ firstInPage: 'live-agent__plan', planRightOfDoing: true, sameRow: true });
    await status.evaluate((el, was) => {
      type E = { innerHTML: string; textContent: string | null; querySelector(s: string): E };
      const row = el as unknown as E;
      row.querySelector('.live-agent__doing').innerHTML = was.doing;
      row.querySelector('.live-agent__thinking').textContent = was.thinking;
    }, awake);
    // Fix round 2 (re-review N3): the Follow cover lies over the model's id, so it carries the whole id as its title too.
    await expect.soft(page.getByTestId('agent-card-agent-1').locator('.live-agent__hit')).toHaveAttribute('title', 'Model: fake-society');
    // Review minors 1 and 3, fix round 2 (re-review N5): the log is named as it is titled; a line reached by the keyboard
    // shows its Inspect with room made for it, so none of its words are covered, and Enter inspects it.
    await expect.soft(page.getByRole('region', { name: 'Observation log' })).toBeVisible();
    const line = page.locator('.feed__item').filter({ has: page.locator('.feed__inspect') }).first();
    await line.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');                                          // reached by the keyboard: :focus-visible
    await page.mouse.move(0, 0);
    await expect(line).toBeFocused();
    await expect.soft(line.locator('.feed__inspect')).toHaveCSS('opacity', '1');
    const overlap = await line.evaluate((li) => {
      const text = li.querySelector('.feed__text')!.getBoundingClientRect(), button = li.querySelector('.feed__inspect')!.getBoundingClientRect();
      return Math.max(0, text.right - button.left);
    });
    expect.soft(overlap, 'how far the line\'s words run under its Inspect').toBeLessThanOrEqual(0);
    await page.keyboard.press('Enter');
    await expect.soft(page.getByRole('dialog', { name: /’s decision$/ })).toBeVisible();
    await page.keyboard.press('Escape');
    // H1 fix round (review half 2, Minor 5): with room to spare (over 820 px high), the plan is on a line of its own over
    // what the agent is doing, drawn in the order it is read.
    await setSize(app, page, 1280, 900);
    await page.waitForTimeout(500);
    const tall = await page.getByTestId('agent-status-agent-1').evaluate((el) => {
      type E = { children: { className: string }[]; querySelector(s: string): { getBoundingClientRect(): { top: number; bottom: number } } };
      const row = el as unknown as E;
      const [plan, doing] = [row.querySelector('.live-agent__plan').getBoundingClientRect(), row.querySelector('.live-agent__doing').getBoundingClientRect()];
      return { firstInPage: row.children[0].className, planAbove: plan.bottom <= doing.top + 1 };
    });
    expect.soft(tall).toEqual({ firstInPage: 'live-agent__plan', planAbove: true });
  } finally {
    await app.close();
  }
});

test('Task 8.5: Compare leads with the goal and whether the difference could be chance, and says what changed after', async () => {
  test.setTimeout(300_000);
  const { app, page } = await launchApp({ AISLAND_SIM_SPEED: '50' });
  const stop = async (): Promise<void> => {
    await expect(page.getByTestId('life')).toContainText('Life 2', { timeout: 60_000 });
    await page.getByTestId('live-topbar').getByRole('button', { name: 'Stop' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Stop run' }).click();
    await expect(page.getByTestId('report')).toBeVisible({ timeout: 60_000 });
  };
  try {
    // A Demo run with a goal and a life every 15 minutes of the run, then the same again, unchanged.
    await page.getByRole('button', { name: 'New run' }).first().click();
    await page.getByLabel('Run name').fill('Kind island');
    await chooseDemo(page, /Fake explorer/);
    await page.getByLabel('Resets', { exact: true }).selectOption({ label: 'Every few hours' });
    await page.getByLabel('Hours between resets').fill('0.25');
    await page.getByLabel('Memory check at the end').uncheck();
    const goal = page.getByTestId('goal-section');
    await goal.getByRole('radio', { name: /^Everyone together at a place/ }).check();
    await goal.getByLabel('Where they meet').selectOption('meadow');
    await pressStart(page);
    await stop();
    await page.getByTestId('report').getByRole('region', { name: 'Experiments' }).getByRole('button', { name: 'Run again unchanged' }).click();
    await page.getByRole('dialog', { name: 'Run it again unchanged?' }).getByRole('button', { name: 'Start' }).click();
    await expect(page.getByTestId('live-topbar')).toBeVisible({ timeout: 15_000 });
    await stop();

    await page.getByRole('button', { name: 'Back to runs' }).click();
    const boxes = page.getByRole('checkbox', { name: /^Compare Kind island/ });
    await expect(boxes).toHaveCount(2);
    for (const box of await boxes.all()) await box.check();
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    const screen = page.getByTestId('compare-screen');
    const chance = screen.getByTestId('chance');
    await expect(chance).toContainText(/chance( alone)? \(p [=<] [\d.]+\)/);
    await expect(chance.getByRole('heading', { name: 'Could it be chance?' })).toBeVisible();      // the test ran: the result has its head
    const first = await chance.evaluate((c, sel) => {
      const diffs = (c as unknown as { ownerDocument: { querySelector(s: string): unknown } }).ownerDocument.querySelector(sel) as
        { compareDocumentPosition(o: unknown): number } | null;
      return diffs !== null && (diffs.compareDocumentPosition(c) & 2) !== 0;                // DOCUMENT_POSITION_PRECEDING
    }, '[data-testid="compare-screen"] [data-testid="differences"], [data-testid="compare-screen"] [data-testid="differences-none"]');
    expect.soft(first, 'the chance verdict comes before "What changed"').toBe(true);
    await setSize(app, page, 1280, 800);
    // Fix round 2 (re-review nit 1): the verdict's rules end with the words of the goal rows and of the verdict itself.
    const ends = await chance.evaluate((c) => {
      type Box = { right: number };
      type T = { nodeType: number; childNodes: ArrayLike<T> };
      type N = T & { querySelectorAll(s: string): ArrayLike<N>; ownerDocument: { createRange(): { selectNodeContents(n: T): void; getClientRects(): ArrayLike<Box> } } };
      const block = (c as unknown as { parentElement: N }).parentElement;
      const texts = (n: T): T[] => (n.nodeType === 3 ? [n] : Array.from(n.childNodes).flatMap(texts));
      // Where the words themselves end: the right of each line box of their text nodes, not of the boxes that hold them.
      const words = (sel: string): number => Math.max(...Array.from(block.querySelectorAll(sel)).flatMap(texts).flatMap((t) => {
        const r = block.ownerDocument.createRange();
        r.selectNodeContents(t);
        return Array.from(r.getClientRects()).map((b) => b.right);
      }));
      return { rule: (c as unknown as { getBoundingClientRect(): Box }).getBoundingClientRect().right, words: Math.max(words('.compare-goal__text'), words('.compare-verdict__text')) };
    });
    // The verdict's own lines are ragged, so its rules may end a few pixels past the longest line.
    expect.soft(ends.rule - ends.words, `the verdict's rules end at ${ends.rule}, the words at ${ends.words}`).toBeLessThanOrEqual(12);
    await snap(page, 'compare-goal');
  } finally {
    await app.close();
  }
});

// Fix round 1 (review minor 8; Ruling KX): Runs on first launch, with the welcome and the empty list, fits a 1280 x 800
// window without scrolling; and New run says what it sets up, as an experiment, without changing any label.
test('Task 8.5: Runs fits the window on first launch, and New run says it sets up an experiment', async () => {
  const { app, page } = await launchApp();
  try {
    await setSize(app, page, 1280, 800);
    await expect(page.getByRole('region', { name: 'Your first run in three steps' })).toBeVisible();
    await page.evaluate(() => (globalThis as unknown as { document: { fonts: { ready: Promise<unknown> } } }).document.fonts.ready.then(() => undefined));
    const over = await page.locator('.app__scroll').evaluate((s) => s.scrollHeight - s.clientHeight);
    expect.soft(over, 'Runs scrolls on first launch at 1280 x 800 by').toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: 'New run' }).first().click();
    await expect(page.getByRole('heading', { name: 'New run', level: 2 })).toBeVisible();
    await expect.soft(page.locator('.page-lead')).toHaveText(/^Set up the experiment: /);
  } finally {
    await app.close();
  }
});
