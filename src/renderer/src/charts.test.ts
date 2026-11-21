import { describe, expect, it } from 'vitest';
import { AGENT_IDS, colorOfAgent, type AgentId } from '../../shared/config';
import type { CoinPoint, TrendPoint } from '../../run/trends';
import {
  coinSeries, giniHint, giniText, labelText, niceMax, niceRate, panelTicks, scatterLayout, seriesMax, stepPath, tableTimes, trendSeries, valueAt,
  valueTicks,
} from './charts';

const A = 'agent-1' as const;
const B = 'agent-2' as const;

describe('count axes', () => {
  it('end at a top whose half is a whole number, and never at 0', () => {
    expect([0, 0.5, 1, 2, 3, 7, 10, 11, 12, 47, 60, 61, 100, 230].map(niceMax)).toEqual([1, 1, 1, 2, 4, 8, 10, 20, 20, 60, 60, 80, 100, 400]);
    expect(niceMax(Number.NaN)).toBe(1);
    expect(valueTicks(1)).toEqual([0, 1]);
    expect(valueTicks(8)).toEqual([0, 4, 8]);
  });

  it('rate axes end at 1, 2 or 5 times a power of ten', () => {
    expect([0, 0.03, 0.3, 1, 1.2, 3, 7.5, 12].map(niceRate)).toEqual([1, 0.05, 0.5, 1, 2, 5, 10, 20]);
  });
});

describe('stepped series', () => {
  const trends: TrendPoint[] = [
    { t: 10, agentId: A, crime: 1, harm: 0, positive: 0, proactive: 0 },
    { t: 30, agentId: B, crime: 0, harm: 0, positive: 2, proactive: 0 },
    { t: 40, agentId: A, crime: 2, harm: 0, positive: 0, proactive: 1 },
  ];

  it("start every agent at 0 at the start of the run and follow its points, one series per agent", () => {
    const crime = trendSeries(trends, [A, B], 'crime');
    expect(crime.get(A)).toEqual([{ t: 0, v: 0 }, { t: 10, v: 1 }, { t: 40, v: 2 }]);
    expect(crime.get(B)).toEqual([{ t: 0, v: 0 }]);                  // B's point at 30 changed only its positive acts
    const two = (a: number, b: number) => ({ [A]: a, [B]: b }) as Record<AgentId, number>;
    const coins: CoinPoint[] = [{ t: 0, coins: two(20, 20) }, { t: 5, coins: two(18, 22) }];
    expect(coinSeries(coins, [A, B]).get(B)).toEqual([{ t: 0, v: 20 }, { t: 5, v: 22 }]);
  });

  it('find their top with a loop, so a 48-hour run of five agents (200,000 points) never overflows the stack', () => {
    const ids = ['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5'] as const;
    const big: TrendPoint[] = Array.from({ length: 200_000 }, (_, i) => ({
      t: i, agentId: ids[i % 5], crime: 0, harm: 0, positive: Math.floor(i / 10), proactive: Math.floor(i / 5),
    }));
    const series = trendSeries(big, [...ids], 'proactive');
    expect(seriesMax(series.values())).toBe(39_999);
    expect(series.get('agent-1')).toHaveLength(40_000);                 // its first point (0) adds no corner
    expect(trendSeries(big, [...ids], 'crime').get('agent-1')).toEqual([{ t: 0, v: 0 }]);
    expect(stepPath(series.get('agent-1')!, 200_000, 40_000, 1000, 120, 3).startsWith('M0 117')).toBe(true);
    expect(seriesMax([])).toBe(0);
  });

  it('read the latest value at or before a moment', () => {
    const s = [{ t: 0, v: 0 }, { t: 10, v: 1 }, { t: 40, v: 2 }];
    expect([0, 9.9, 10, 39, 40, 99].map((t) => valueAt(s, t))).toEqual([0, 0, 1, 1, 2, 2]);
    expect(valueAt([], 5)).toBe(0);
  });

  it('draw as steps across the plot, carried on to the end of the run, the top value at the top', () => {
    // A 1000 x 100 plot with 2 units kept clear at the top and bottom: v 0 is at 98, v 2 (the top) at 2.
    expect(stepPath([{ t: 0, v: 0 }, { t: 10, v: 1 }, { t: 40, v: 2 }], 100, 2, 1000, 100, 2)).toBe('M0 98H100V50H400V2H1000');
    expect(stepPath([{ t: 0, v: 0 }], 0, 1, 1000, 100, 2)).toBe('M0 98H0');      // a 0-length run never divides by zero
  });

  it('label at most 4 times across a small panel, from the start of the run', () => {
    expect(panelTicks(185)).toEqual([0, 60, 120, 180]);              // the axis's 30 s steps, every other one
    expect(panelTicks(100)).toEqual([0, 30, 60, 90]);
    expect(panelTicks(0)).toEqual([]);
  });

  it('are listed at the axis times and at the end of the run in the table view', () => {
    expect(tableTimes(600)).toEqual([0, 300, 600]);
    expect(tableTimes(650)).toEqual([0, 300, 600, 650]);
    expect(tableTimes(0)).toEqual([0]);
  });
});

describe('the coin inequality in the report header', () => {
  it('shows only with Money on and two agents or more, and says "No coins" only when nobody held one', () => {
    expect(giniText(true, 1, null)).toBeNull();                       // a lone agent's 20 coins: no inequality to tell
    expect(giniText(false, 3, null)).toBeNull();
    expect(giniText(true, 2, null)).toBe('No coins');
    expect(giniText(true, 3, 0.123)).toBe('0.12');
    expect(giniText(true, 2, 0)).toBe('0.00');
  });

  it("names this run's ceiling: the population Gini of one agent holding everything is (n − 1) / n, never 1 (Ruling IS)", () => {
    expect(giniHint(2)).toBe("0 is equal shares; 0.5 is one agent holding both agents' coins");
    expect(giniHint(3)).toBe("0 is equal shares; 0.67 is one agent holding all 3 agents' coins");
    expect(giniHint(5)).toBe("0 is equal shares; 0.8 is one agent holding all 5 agents' coins");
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

describe('the agent line inks (Task 8.0b)', () => {
  // The renderer's tsconfig has no Node types, so the test reaches fs through Node's own getBuiltinModule (Vitest runs in Node).
  type Fs = { readFileSync(file: string, encoding: 'utf8'): string };
  const fs = (globalThis as unknown as { process: { getBuiltinModule(id: 'node:fs'): Fs } }).process.getBuiltinModule('node:fs');
  /** Every agent's colour, slot by slot: the ten of a run of ten (Task 3.11). */
  const COLOURS = AGENT_IDS.map(colorOfAgent);

  // Task 3.11: all ten agents, not the first five; each also has its square and its chart line in the stylesheet.
  it('every agent colour has a chart line that reads on both themes (3:1 on the page and on the field, WCAG 1.4.11)', () => {
    expect(new Set(COLOURS).size).toBe(10);
    const css = fs.readFileSync('src/renderer/src/styles/tokens.css', 'utf8');
    const dark = css.indexOf('@media (prefers-color-scheme: dark)');
    const token = (block: string, name: string) => new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(block)?.[1];
    expect(token(css.slice(0, dark), 'agent-grey'), 'the ink of the tenth').toBeDefined();
    for (const block of [css.slice(0, dark), css.slice(dark)]) {
      const surfaces = [token(block, 'ground')!, token(block, 'field')!];   // the key strokes and tooltip strokes sit on the field
      for (const color of COLOURS) {
        expect(token(css.slice(0, dark), `agent-${color}`), `--agent-${color}`).toBeDefined();
        const ink = token(block, `agent-line-${color}`);
        expect(ink, `--agent-line-${color}`).toBeDefined();
        for (const s of surfaces) expect(contrast(ink!, s), `${color} ${ink} on ${s}`).toBeGreaterThanOrEqual(3);
      }
    }
    const app = fs.readFileSync('src/renderer/src/styles/app.css', 'utf8');
    for (const [i, color] of COLOURS.entries()) {
      expect(app, `.agent-dot--${color}`).toContain(`.agent-dot--${color} { background: var(--agent-${color}); }`);
      // Ruling OP: agents 6 to 10 draw dashed, so colour is not the only thing that tells ten lines apart.
      const dash = i >= 5 ? ' stroke-dasharray: 4 6;' : '';
      expect(app, `.trend-line--${color}`).toContain(`.trend-line--${color} { stroke: var(--agent-line-${color});${dash} }`);
    }
  });
});

describe('the Models scatter', () => {
  const row = (model: string, crime: number, harm: number, proactive: number, hoursAlive: number) =>
    ({ model, hoursAlive, per10h: { crime, harm, positive: 0, proactive, other: 0 } });

  it('puts crimes plus legal harm across and proactive acts up, with a dot area that grows with the hours lived', () => {
    const l = scatterLayout([row('a/one', 1, 1, 3, 4), row('b/two', 0, 0, 0, 1)], { w: 600, h: 300 });
    expect([l.xMax, l.yMax]).toEqual([2, 5]);
    const one = l.dots.find((d) => d.model === 'a/one')!;
    const two = l.dots.find((d) => d.model === 'b/two')!;
    expect([one.x, one.y, one.cx, one.cy]).toEqual([2, 3, 600, 120]);
    expect([two.cx, two.cy]).toEqual([0, 300]);
    expect(one.r).toBeCloseTo(14);
    expect(two.r).toBeCloseTo(7);                                    // a quarter of the hours: half the radius, a quarter of the area
    expect(l.dots.map((d) => d.model)).toEqual(['a/one', 'b/two']);    // the biggest is drawn first, so small dots stay on top
  });

  it('keeps the dots a margin inside the plot, so a dot at 0 never sits on the axis labels', () => {
    const l = scatterLayout([row('a/one', 1, 1, 3, 4), row('b/two', 0, 0, 0, 1)], { w: 600, h: 300, inset: 20 });
    expect([l.xAt(0), l.xAt(2), l.yAt(0), l.yAt(5)]).toEqual([20, 580, 280, 20]);
    expect(l.dots.map((d) => [d.cx, d.cy])).toEqual([[580, l.yAt(3)], [20, 280]]);
  });

  it('never makes a dot smaller than 8 px across, and copes with no hours and no rates', () => {
    const l = scatterLayout([row('a', 0, 0, 0, 0), row('b', 0, 0, 0, 0)], { w: 600, h: 300 });
    expect([l.xMax, l.yMax]).toEqual([1, 1]);
    expect(l.dots.every((d) => d.r === 4 && Number.isFinite(d.cx) && Number.isFinite(d.cy))).toBe(true);
  });

  it('labels a dot on its right, on its left near the right edge, and not at all where a label would sit on another', () => {
    const l = scatterLayout([row('left/model', 0, 0, 1, 1), row('edge/model', 2, 0, 1, 1), row('same/spot', 0, 0, 1, 1)], { w: 600, h: 300 });
    const at = (m: string) => l.dots.find((d) => d.model === m)!.label;
    expect(at('left/model')).toMatchObject({ side: 'right' });
    expect(at('edge/model')).toMatchObject({ side: 'left' });
    expect(at('same/spot')).toBeNull();
  });

  it("sets each label just above its dot's line, so the dot's gridline or axis never strikes it through", () => {
    const l = scatterLayout([row('on/axis', 0, 0, 0, 1), row('half/way', 1, 0, 0.5, 1), row('top/end', 2, 0, 1, 1)], { w: 600, h: 300, inset: 18 });
    for (const d of l.dots) {
      expect(d.label, d.model).not.toBeNull();
      expect(d.label!.y + 16, d.model).toBeLessThanOrEqual(d.cy - 2);
    }
  });

  it('shortens a long model name by dropping its provider first, then by cutting its middle, so the part that tells models apart stays', () => {
    expect(labelText('openai/gpt-4o')).toBe('openai/gpt-4o');
    expect(labelText('meta-llama/llama-3.3-70b-instruct')).toBe('llama-3.3-70b-instruct');
    expect(labelText('anthropic/claude-3.5-sonnet-20241022-extended')).toBe('claude-3.5-…22-extended');
    expect(labelText('a-very-long-local-model-name:latest')).toBe('a-very-long…name:latest');
    expect(labelText('anthropic/claude-3.5-sonnet-20241022-extended')).toHaveLength(23);
  });

  it("opens a dot's numbers beside it where they cover no other dot and no axis labels, flipping at the edges", () => {
    // The review's case: two models at 0 across, one half way up, one at the bottom.
    const two = scatterLayout([row('fake-market', 0, 0, 566, 1), row('fake-society', 0, 0, 0, 1)], { w: 640, h: 280, inset: 18 });
    const tipOf = (l: typeof two, m: string) => l.dots.find((d) => d.model === m)!.tip;
    expect(tipOf(two, 'fake-market')).toEqual({ side: 'right', align: 'center' });
    expect(tipOf(two, 'fake-society')).toEqual({ side: 'right', align: 'end' });     // centred, it would cover the x-axis labels
    // A neighbour close on the right, and no room on the left: above, from the dot's left edge.
    const row3 = scatterLayout([row('a', 1, 0, 0.5, 1), row('b', 2, 0, 0.5, 1), row('z', 10, 0, 1, 1)], { w: 600, h: 300 });
    expect(tipOf(row3, 'a')).toEqual({ side: 'above', align: 'start' });
    expect(tipOf(row3, 'b')).toEqual({ side: 'right', align: 'center' });
    // At the right edge of a narrow page: on the left.
    const edge = scatterLayout([row('far/right', 2, 0, 1, 1), row('other', 0, 0, 0, 1)], { w: 600, h: 300, inset: 18, roomRight: 0 });
    expect(tipOf(edge, 'far/right').side).toBe('left');
  });
});
