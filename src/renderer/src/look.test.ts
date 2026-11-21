import { describe, expect, it } from 'vitest';

// Task 8.3, the aesthetic pass: the almanac's printed voice (a book face shipped with the app, never fetched), a type scale
// whose heading steps can be told apart, and the colour pairs the pass adds, read from the design tokens themselves.

type Fs = { readFileSync(file: string, encoding: 'utf8'): string; existsSync(file: string): boolean };
const fs = (globalThis as unknown as { process: { getBuiltinModule(id: 'node:fs'): Fs } }).process.getBuiltinModule('node:fs');
const STYLES = 'src/renderer/src/styles';
const tokens = fs.readFileSync(`${STYLES}/tokens.css`, 'utf8');
const app = fs.readFileSync(`${STYLES}/app.css`, 'utf8');

/** WCAG 2 contrast of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string): number => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const s = parseInt(hex.slice(i, i + 2), 16) / 255;
      return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** A token's value in the light block (before the dark media query) or the dark block. */
function token(name: string, mode: 'light' | 'dark'): string | undefined {
  const dark = tokens.indexOf('@media (prefers-color-scheme: dark)');
  const block = mode === 'light' ? tokens.slice(0, dark) : tokens.slice(dark);
  return new RegExp(`--${name}:\\s*([^;]+);`).exec(block)?.[1].trim();
}

/** A size token in rem (light block; sizes don't change by theme). */
function rem(name: string): number {
  const v = token(name, 'light');
  expect(v, `--${name}`).toMatch(/^[\d.]+rem$/);
  return parseFloat(v!);
}

describe('Task 8.3: the book face', () => {
  it('is the display family, declared from a file that ships with the app (never a web address), with its licence beside it', () => {
    expect(token('font-display', 'light')).toMatch(/^'Source Serif 4',/);
    const faces = [...tokens.matchAll(/@font-face\s*{([^}]*)}/g)].map((m) => m[1]);
    const ours = faces.filter((f) => /font-family:\s*'Source Serif 4'/.test(f));
    expect(ours.length, 'an @font-face for Source Serif 4').toBeGreaterThan(0);
    for (const face of ours) {
      const url = /src:\s*url\('([^']+)'\)/.exec(face)?.[1];
      expect(url, 'a local url()').toBeDefined();
      expect(fs.existsSync(`${STYLES}/${url}`), `${url} is in the repo`).toBe(true);
    }
    // Nothing in the styles is fetched from outside: the app works offline and its CSP loads only its own files.
    for (const css of [tokens, app]) expect(css).not.toMatch(/url\(\s*['"]?(https?:)?\/\//);
    expect(fs.existsSync(`${STYLES}/../assets/fonts/OFL.txt`)).toBe(true);
  });

  it('ships its licence in the installer beside the app (the OFL asks every copy of the font to carry it)', () => {
    const builder = fs.readFileSync('electron-builder.yml', 'utf8');
    expect(builder).toMatch(/^\s*- src\/renderer\/src\/assets\/fonts\/OFL\.txt\s*$/m);
  });
});

describe('Task 8.3: the type scale', () => {
  it('steps from body to section title to page title by 1.25 or more each (impeccable: a flat hierarchy is under 1.25)', () => {
    const body = rem('text-md'), section = rem('text-section'), page = rem('text-page');
    expect(section / body).toBeGreaterThanOrEqual(1.25);
    expect(page / section).toBeGreaterThanOrEqual(1.25);
  });
});

describe('Task 8.3 colour pairs (WCAG AA, light and dark)', () => {
  it('an off button\'s words on its fill, and the edge of what floats over the island, reach their minimums', () => {
    for (const mode of ['light', 'dark'] as const) {
      const t = (name: string): string => token(name, mode) ?? name;
      const pairs: [string, string, string, number][] = [
        ['an off button\'s words on its fill', t('off-ink'), t('off-fill'), 4.5],
        ['the edge of a floating surface on its own field', t('float-edge'), t('field'), 3],
      ];
      for (const [what, fg, bg, min] of pairs) {
        expect(fg, `${mode}: ${what}`).toMatch(/^#[0-9a-f]{6}$/i);
        expect(contrast(fg, bg), `${mode}: ${what}`).toBeGreaterThanOrEqual(min);
      }
      expect(token('shadow-float', mode), `${mode}: the floating layer's shadow`).toMatch(/\d+px/);
    }
  });
});

// Task 8.3 review, fix round 1: the rules the pass set must be the ones that apply.
describe('Task 8.3 review: the type and the off state as they apply', () => {
  /** Every rule in app.css whose selector list names `selector` (comments dropped; media queries' own braces skipped). */
  const css = app.replace(/\/\*[\s\S]*?\*\//g, '');
  const rulesFor = (selector: string): string[] =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => m[1].split(',').some((s) => s.trim() === selector))
      .map((m) => m[2]);

  it('the Goal section\'s title outranks the sentence under it', () => {
    const size = (selector: string): number => {
      const v = rulesFor(selector).map((b) => /font-size:\s*var\(--([\w-]+)\)/.exec(b)?.[1]).filter(Boolean).pop();
      expect(v, `${selector} font-size`).toBeDefined();
      return rem(v!);
    };
    expect(size('.goal-result__rate')).toBeLessThan(size('.section-title'));
  });

  it('sets the figure style of the welcome\'s numbers and the estimate\'s total in one place only', () => {
    for (const selector of ['.welcome__num', '.estimate__total']) {
      const setting = rulesFor(selector).filter((b) => /font-variant-numeric/.test(b));
      expect(setting.length, `${selector}: rules that set font-variant-numeric`).toBe(1);
    }
  });

  it('an off button never shrinks when pressed, whether it is disabled or aria-disabled', () => {
    const presses = [...css.matchAll(/([^{}]*\.btn:active[^{}]*)\{[^}]*scale\(0\.97\)/g)].map((m) => m[1].trim());
    expect(presses.length).toBeGreaterThan(0);
    for (const p of presses) expect(p).toMatch(/:not\(:disabled\):not\(\[aria-disabled='true'\]\)/);
  });
});

// Task 8.5, the lab pass (Rulings KQ, KR, KU): Taste's type rules, the island's ring at night, and the report's own notice.
describe('Task 8.5: the lab pass', () => {
  const css = app.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1].split(',').map((s) => s.trim()), body: m[2] }));

  it('the book face has its own weight, 500, and no rule that sets the book face also makes it semibold or bold (Taste: size carries a headline)', () => {
    expect(token('weight-display', 'light')).toBe('500');
    const display = new Set(blocks.filter((b) => /font-family:\s*var\(--font-display\)/.test(b.body)).flatMap((b) => b.selectors));
    expect(display.size).toBeGreaterThan(5);
    const heavy = blocks.filter((b) => b.selectors.some((s) => display.has(s)) && /font-weight:\s*var\(--weight-(semibold|bold)\)/.test(b.body));
    expect(heavy.map((b) => b.selectors.join(', '))).toEqual([]);
  });

  it('prose keeps to a measure of about 62 characters (Taste), one token for every note, help line and lead', () => {
    const measure = token('measure', 'light');
    expect(measure).toMatch(/^\d+ch$/);
    expect(parseInt(measure!, 10)).toBeLessThanOrEqual(52);           // Segoe UI sets about 1.2 characters to the ch
    for (const selector of ['.help', '.chart-note', '.highlight__detail', '.models__intro', '.page-lead', '.compare-goal__words']) {
      const widths = blocks.filter((b) => b.selectors.includes(selector)).map((b) => /max-width:\s*([^;]+);?/.exec(b.body)?.[1].trim()).filter(Boolean);
      expect(widths.pop(), `${selector} max-width`).toBe('var(--measure)');
    }
  });

  it('Ruling KU: by night the island\'s ring stands at 3.2:1 or more against the brightest sea the e2e has measured, and by day too', () => {
    const brightSea = '#527e9c';                                       // 82,126,156: the sea at the island's edge in the before run
    for (const mode of ['light', 'dark'] as const) {
      const inner = token('island-ring-inner', mode)!, outer = token('island-ring-outer', mode)!;
      expect(contrast(inner, brightSea), `${mode}: the inner band on the sea`).toBeGreaterThanOrEqual(3.2);
      expect(contrast(inner, outer), `${mode}: the two bands apart`).toBeGreaterThanOrEqual(3);
    }
  });

  it('the report\'s "still answering" notice (bug check F2) sits in the report\'s column, not indented like the Live banner', () => {
    const own = blocks.filter((b) => b.selectors.includes('.report .interview-banner'));
    expect(own.length).toBe(1);
    expect(own[0].body).toMatch(/margin:\s*0 0 var\(--space-\d\)/);
  });
});

// Task 8.5 fix round 1 (review I2 and minors 4b, 5, 6; Ruling KX).
describe('Task 8.5 fix round 1', () => {
  const css = app.replace(/\/\*[\s\S]*?\*\//g, '');
  const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selectors: m[1].split(',').map((s) => s.trim()), body: m[2] }));
  const bodies = (selector: string): string[] => blocks.filter((b) => b.selectors.includes(selector)).map((b) => b.body);

  it('the wordmark\'s "AI" is set in the book face\'s one weight too, set apart by its colour, not by bold', () => {
    for (const body of bodies('.wordmark__ai')) expect(body).not.toMatch(/font-weight:\s*var\(--weight-(semibold|bold)\)/);
  });

  it('a paper\'s table is one shared class: heavy rules over the head and under the last row, none between the rows', () => {
    expect(bodies('.paper-table').join(';')).toMatch(/border-top:\s*2px solid var\(--ink\)/);
    expect(bodies('.paper-table').join(';')).toMatch(/border-bottom:\s*2px solid var\(--ink\)/);
    expect(bodies('.paper-table tbody > tr > *').join(';')).toMatch(/border-bottom-color:\s*transparent/);
    expect(bodies('.models__table').join(';')).not.toMatch(/border-top:\s*2px/);               // Models uses the shared class
  });

  it('a long thought in the inspector scrolls inside its own height, so the tabs keep their room', () => {
    const quote = bodies('.decision__quote').join(';');
    expect(quote).toMatch(/max-height:\s*\d+lh/);
    expect(quote).toMatch(/overflow-y:\s*auto/);
  });

  it('the chance verdict\'s rules end with the goal rows: both sit in one block as wide as its content (fix round 2)', () => {
    expect(bodies('.compare-goal__block').join(';')).toMatch(/width:\s*fit-content/);
    const width = (s: string): string | undefined => bodies(s).map((b) => /max-width:\s*([^;]+)/.exec(b)?.[1].trim()).filter(Boolean).pop();
    expect(width('.compare-verdict')).toBe('none');
  });
});
