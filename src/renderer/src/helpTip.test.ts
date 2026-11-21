import { describe, expect, it } from 'vitest';
import { HELP, helpTipController, sentenceCount, tipGroup } from './helpTip';

describe('help tips (Task 8.1)', () => {
  it('says how many agents a run can have: ten (Task 3.11)', () => {
    expect(HELP.agents).toBe('Each agent is one AI model living on the island, in its own colour. A run can have up to ten.');
  });

  it('says the run length\'s range, 1 hour to 1 week, and that Until stopped is a tick box (Task RL)', () => {
    expect(HELP.runLength).toBe('How long the run lasts, from 1 hour to 1 week of the run. Tick Until stopped to go on until you press Stop.');
  });

  it('opens on a press (click, Enter or Space on its button) and closes on another press, Escape or a press outside it', () => {
    const shown: boolean[] = [];
    const tip = helpTipController((on) => shown.push(on), tipGroup());
    tip.press();
    expect(tip.open).toBe(true);
    tip.press();
    expect(tip.open).toBe(false);
    tip.press();
    tip.escape(true);
    expect(tip.open).toBe(false);
    tip.press();
    tip.outside();
    expect(tip.open).toBe(false);
    expect(shown).toEqual([true, false, true, false, true, false]);
  });

  it('says whether Escape closed it, so focus goes back to its button only then, and a closed tip ignores Escape and outside presses', () => {
    const shown: boolean[] = [];
    const tip = helpTipController((on) => shown.push(on), tipGroup());
    expect(tip.escape(true)).toBe(false);
    tip.outside();
    expect(shown).toEqual([]);
    tip.press();
    expect(tip.escape(true)).toBe(true);
  });

  it('acts on Escape only while focus is inside it: elsewhere, Escape is the other control\'s (fix round 1, Ruling KH)', () => {
    const tip = helpTipController(() => undefined, tipGroup());
    tip.press();
    expect(tip.escape(false)).toBe(false);                      // focus is in, say, the model field: its own Escape runs
    expect(tip.open).toBe(true);
    expect(tip.escape(true)).toBe(true);
    expect(tip.open).toBe(false);
  });

  it('closes when focus leaves it (fix round 1, Ruling KH)', () => {
    const tip = helpTipController(() => undefined, tipGroup());
    tip.press();
    tip.focusLeft();
    expect(tip.open).toBe(false);
  });

  it('keeps one tip open at a time: opening one closes the one that was open (fix round 1, Ruling KH)', () => {
    const group = tipGroup();
    const a = helpTipController(() => undefined, group);
    const b = helpTipController(() => undefined, group);
    a.press();
    b.press();
    expect([a.open, b.open]).toEqual([false, true]);
    a.press();
    expect([a.open, b.open]).toEqual([true, false]);
    a.press();                                                  // closing one leaves the other closed, and opening it works
    b.press();
    expect([a.open, b.open]).toEqual([false, true]);
  });

  // Final review (ui I1): every island has a house for each agent now (Task 3.4), so a couple can live together on any
  // island; and Company and fun, in the Vitals group, is a need of its own that stays on when the four vitals are off.
  it('says what each island has and what switching the Vitals off does, as the rules now are (final review)', () => {
    expect(HELP.island).toBe('Classic is small and plain. Full has places to visit, and Big adds a village square, a town hall, a police station, a library and a shop.');
    expect(HELP.vitals).toBe('Each one gives the agents a need to look after. With all of them off (Company and fun too), the agents never need anything.');
  });

  it('has the brief\'s exact words for Money, Relationships, the inbox, the law, powers and tools', () => {
    expect(HELP.money).toBe('Agents start with 20 coins. They can pay each other, trade, and buy and sell at the market.');
    expect(HELP.relationships).toBe('A man and a woman can date, become partners and live together. Nothing explicit.');
    expect(HELP.prayers).toBe("Agents can send you words with pray. You'll see them in the inbox on the Live screen.");
    // Ruling KH: the caption under the checks already says the brief's sentence, so the tip says something more.
    expect(HELP.against).not.toContain('Anything switched off is allowed');
    expect(HELP.powers).toBe('Read minds, shoot fire or sway moods. Only this agent gets them, and the report flags it.');
    expect(HELP.tools).toBe('Switch tools off to take them away from every agent in this run.');
  });

  it('keeps every tip to at most two short sentences', () => {
    expect(sentenceCount('One. Two? Three!')).toBe(3);
    expect(sentenceCount('Agents can send you words with pray. You\'ll see them in the inbox on the Live screen.')).toBe(2);
    expect(sentenceCount('About 3.5 m tall, e.g. a tree.')).toBe(1);
    for (const [key, text] of Object.entries(HELP)) {
      expect(sentenceCount(text), key).toBeGreaterThanOrEqual(1);
      expect(sentenceCount(text), key).toBeLessThanOrEqual(2);
      expect(text.length, key).toBeLessThanOrEqual(140);
    }
  });
});

/** WCAG 2 contrast of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** The sea as the island draws it by day (measured on a screenshot of the Full island; the review's 1.12:1 was against it). */
const DAY_SEA = '#3a6985';

describe('Task 8.1 colour pairs (WCAG AA, light and dark; fix round 1)', () => {
  it('the help tips, the welcome, the camera hint and the island\'s focus ring reach their minimums in both modes', () => {
    type Fs = { readFileSync(file: string, encoding: 'utf8'): string };
    const fs = (globalThis as unknown as { process: { getBuiltinModule(id: 'node:fs'): Fs } }).process.getBuiltinModule('node:fs');
    const css = fs.readFileSync('src/renderer/src/styles/tokens.css', 'utf8');
    const dark = css.indexOf('@media (prefers-color-scheme: dark)');
    const token = (block: string, name: string) => new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(block)?.[1];
    for (const [mode, block] of [['light', css.slice(0, dark)], ['dark', css.slice(dark)]] as const) {
      const t = (name: string) => token(block, name) ?? name;
      const pairs: [string, string, string, number][] = [
        ['the "?" (teal) on the field', t('action'), t('field'), 3],
        ['the "?" (teal) on the page', t('action'), t('ground'), 3],
        ['a hovered "?" on its tint', t('action-hover'), t('row-hover'), 3],
        ['the bubble\'s edge on the field', t('rule-strong'), t('field'), 3],
        ['the bubble\'s and the welcome\'s words (ink) on the field', t('ink'), t('field'), 4.5],
        ['the camera hint (muted ink) on the field', t('ink-muted'), t('field'), 4.5],
        // The island's keyboard ring (Ruling KH): the band next to the picture against the day sea, and the two bands apart.
        ['the island ring\'s inner band on the sea', t('island-ring-inner'), DAY_SEA, 3],
        ['the island ring\'s two bands', t('island-ring-inner'), t('island-ring-outer'), 3],
      ];
      for (const [what, fg, bg, min] of pairs) {
        expect(fg, `${mode}: ${what}`).toMatch(/^#[0-9a-f]{6}$/i);
        expect(contrast(fg, bg), `${mode}: ${what}`).toBeGreaterThanOrEqual(min);
      }
    }
  });
});
