import { describe, expect, it } from 'vitest';
import type { AgentId } from '../../shared/config';
import type { Highlight, HighlightKind } from '../../shared/report';
import { arrangeHighlights, TOP_HIGHLIGHTS, topHighlights } from './highlightOrder';

const h = (t: number, kind: HighlightKind, who: string[] = [], score = 1): Highlight => ({
  t, kind, agentIds: who as AgentId[], title: `${kind} at ${t}`, detail: '', score,
});

describe('the report highlights (audit U-I2; launch, 2026-11-21: the best moments first, spread over the run)', () => {
  it('shows the best-scored ones, in time order, and every one but the first times under "Show all"', () => {
    // Scores as a report from before the launch's story moments has them: one per kind.
    const list = [
      h(10, 'notebook', [], 50), h(2000, 'drop', [], 40), h(3000, 'event', [], 40), h(4000, 'record', [], 70), h(5000, 'cooperation', [], 60),
      h(6000, 'conflict', [], 90), h(7000, 'death', [], 100), h(8000, 'notebook', [], 50), h(9000, 'record', [], 70), h(5, 'first', ['agent-1'], 30),
    ];
    const { top, all } = arrangeHighlights(list, [], 4);
    expect(top.map((x) => [x.t, x.kind])).toEqual([[4000, 'record'], [6000, 'conflict'], [7000, 'death'], [9000, 'record']]);
    expect(all.map((x) => x.t)).toEqual([10, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000]);   // everything but the firsts
  });

  it('puts rare story moments before a pile of greetings at the start (the demo run: 8 greetings in its first 2 minutes)', () => {
    const greetings = Array.from({ length: 12 }, (_, i) => h(2 + i * 8, 'cooperation', ['agent-1', 'agent-2'], 12));
    const story = [h(523, 'conflict', [], 69), h(4017, 'cooperation', [], 80), h(4222, 'romance', [], 85), h(5317, 'art', [], 75), h(7050, 'community', [], 65)];
    const top = topHighlights([...greetings, ...story]);
    expect(top).toHaveLength(TOP_HIGHLIGHTS);
    expect(top.filter((x) => x.score > 12).map((x) => x.t)).toEqual([523, 4017, 4222, 5317, 7050]);
    expect(top.filter((x) => x.score === 12).length).toBe(3);           // the rest of the eight: greetings, not all from the start
  });

  it('spreads equal ones over the run: of ten in the first minute and five later, the later ones get in', () => {
    const early = Array.from({ length: 10 }, (_, i) => h(i * 6, 'cooperation', [], 50));
    const later = [1000, 2000, 3000, 4000, 5000].map((t) => h(t, 'cooperation', [], 45));
    const top = topHighlights([...early, ...later]);
    expect(top.filter((x) => x.t >= 1000).map((x) => x.t)).toEqual([1000, 2000, 3000, 4000, 5000]);
    expect(top.filter((x) => x.t < 60)).toHaveLength(3);
  });

  it("doesn't let one kind fill the eight when others come close", () => {
    const thefts = Array.from({ length: 10 }, (_, i) => h(600 * (i + 1), 'conflict', [], 70));
    const others = [h(300, 'romance', [], 64), h(3300, 'art', [], 64), h(5100, 'trade', [], 64)];
    const top = topHighlights([...thefts, ...others]);
    expect(top.map((x) => x.kind).filter((k) => k !== 'conflict')).toEqual(['romance', 'art', 'trade']);
    // Nine deaths far apart: most of the eight are deaths (each one more of a kind costs TOP_SPREAD.sameKind), and every
    // death is still in "Show all".
    const deaths = Array.from({ length: 9 }, (_, i) => h(1000 * i, 'death', [], 100));
    expect(topHighlights([...deaths, ...others]).filter((x) => x.kind === 'death')).toHaveLength(6);
  });

  it('is the same pick whatever order the highlights come in, the best first and the earliest on a tie', () => {
    const list = [h(30, 'record', [], 2), h(10, 'record', [], 5), h(20, 'record', [], 5), h(40, 'record', [], 1), h(500, 'record', [], 5)];
    const one = topHighlights(list, 2);
    expect(one.map((x) => x.t)).toEqual([10, 500]);                     // 10 and 20 tie, 10 is earlier; 500 is far from it
    expect(topHighlights([...list].reverse(), 2)).toEqual(one);
    expect(topHighlights([], 2)).toEqual([]);
  });

  it('folds the first times by agent, in the agents order, each in time order, and drops nothing', () => {
    const list = [
      h(50, 'first', ['agent-2']), h(10, 'first', ['agent-1']), h(30, 'first', ['agent-2']), h(20, 'first', []), h(40, 'death', ['agent-1']),
    ];
    const { top, all, firsts } = arrangeHighlights(list, ['agent-1', 'agent-2'] as AgentId[]);
    expect(top.map((x) => x.t)).toEqual([40]);
    expect(firsts.map((f) => [f.agentId, f.items.map((x) => x.t)])).toEqual([['agent-1', [10]], ['agent-2', [30, 50]], [null, [20]]]);
    expect(all.length + firsts.reduce((n, f) => n + f.items.length, 0)).toBe(list.length);
  });

  it('shows eight by default', () => {
    const list = Array.from({ length: 20 }, (_, i) => h(i, 'conflict'));
    expect(arrangeHighlights(list).top).toHaveLength(TOP_HIGHLIGHTS);
    expect(TOP_HIGHLIGHTS).toBe(8);
  });
});
