import { describe, expect, it } from 'vitest';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../../shared/config';
import type { RunMeta } from '../../shared/events';
import { EXAMPLE_GONE, EXAMPLE_RUN_ID } from '../../shared/example';
import { canCompare, firstRunGone, inOrder, keepFigures, pairsOf, startedLabel, startedLabels, tickHint, unchangedBlocked } from './experiments';

const run = (id: string, createdAt: string, extra: Partial<RunMeta> = {}): RunMeta => ({
  id, name: id, createdAt, status: 'stopped', pauseReason: null, pauseMessage: null, simSeconds: 60, realSeconds: 1, costUsd: 0, life: 1,
  spendingLimitUsd: null, clockLabel: 'Day 1, 08:01', agents: [], ...extra,
});

describe('experiment pairs in the run list (Task 8.0j)', () => {
  const first = run('a', '2026-11-13T10:00:00.000Z');
  const second = run('b', '2026-11-13T11:00:00.000Z', { parent: { runId: 'a', changed: true } });
  const third = run('c', '2026-11-13T12:00:00.000Z', { parent: { runId: 'a', changed: false } });
  const fourth = run('d', '2026-11-13T13:00:00.000Z', { parent: { runId: 'b', changed: true } });
  const list = [fourth, third, second, first];                       // newest first, as the run list has them

  it("lists a run's pairs: the one it was made from, then those made from it, oldest first; pairs chain", () => {
    expect(pairsOf(list, 'a').map((p) => [p.first.id, p.second.id, p.changed])).toEqual([['a', 'b', true], ['a', 'c', false]]);
    expect(pairsOf(list, 'b').map((p) => [p.first.id, p.second.id])).toEqual([['a', 'b'], ['b', 'd']]);
    expect(pairsOf(list, 'd').map((p) => [p.first.id, p.second.id])).toEqual([['b', 'd']]);
    expect(pairsOf(list, 'zzz')).toEqual([]);
  });

  it('leaves out a pair whose first run was deleted, and reads an old run without a link as having none', () => {
    const orphan = run('e', '2026-11-13T14:00:00.000Z', { parent: { runId: 'gone', changed: true } });
    expect(pairsOf([orphan, first], 'e')).toEqual([]);
    const old = { ...first } as Partial<RunMeta>;
    delete old.parent;
    expect(pairsOf([old as RunMeta], 'a')).toEqual([]);
  });

  it('pairs a run made from the example run only with the very example it was made from (review M6)', () => {
    const exampleA = run(EXAMPLE_RUN_ID, '2026-11-12T10:00:00.000Z', { contentId: `${EXAMPLE_RUN_ID}-aaaaaaaaaaaa` });
    const exampleB = run(EXAMPLE_RUN_ID, '2026-11-20T10:00:00.000Z', { contentId: `${EXAMPLE_RUN_ID}-bbbbbbbbbbbb` });
    const legacy = run(EXAMPLE_RUN_ID, '2026-11-11T10:00:00.000Z');   // packed before content ids
    const fromA = run('f', '2026-11-13T15:00:00.000Z', { parent: { runId: EXAMPLE_RUN_ID, changed: false, contentId: exampleA.contentId } });
    const fromLegacy = run('g', '2026-11-13T16:00:00.000Z', { parent: { runId: EXAMPLE_RUN_ID, changed: false } });
    const ids = (pairs: ReturnType<typeof pairsOf>): string[][] => pairs.map((p) => [p.first.contentId ?? p.first.id, p.second.id]);
    // With example A listed: f pairs with it, both ways; g, made from an example without an id, does not.
    expect(ids(pairsOf([fromA, fromLegacy, exampleA], 'f'))).toEqual([[exampleA.contentId, 'f']]);
    expect(ids(pairsOf([fromA, fromLegacy, exampleA], EXAMPLE_RUN_ID))).toEqual([[exampleA.contentId, 'f']]);
    expect(pairsOf([fromA, fromLegacy, exampleA], 'g')).toEqual([]);
    // A later example B: neither pairs, either way.
    expect(pairsOf([fromA, fromLegacy, exampleB], 'f')).toEqual([]);
    expect(pairsOf([fromA, fromLegacy, exampleB], EXAMPLE_RUN_ID)).toEqual([]);
    // An example packed before content ids still pairs with the runs made from it, as before; not with f.
    expect(ids(pairsOf([fromA, fromLegacy, legacy], EXAMPLE_RUN_ID))).toEqual([[EXAMPLE_RUN_ID, 'g']]);
    expect(pairsOf([fromA, fromLegacy, legacy], 'f')).toEqual([]);
    // Pairs of the owner's own runs are as they were.
    expect(pairsOf([...list, exampleA], 'a').map((p) => [p.first.id, p.second.id])).toEqual([['a', 'b'], ['a', 'c']]);
  });

  it('puts the older of two runs first, and only ended runs can be compared (Ruling IQ)', () => {
    expect(inOrder(second, first).map((r) => r.id)).toEqual(['a', 'b']);
    expect(inOrder(first, second).map((r) => r.id)).toEqual(['a', 'b']);
    expect(canCompare(first)).toBe(true);
    expect(canCompare({ ...first, status: 'finished' })).toBe(true);
    expect(canCompare({ ...first, status: 'paused' })).toBe(false);
    expect(canCompare({ ...first, status: 'running' })).toBe(false);
  });

  it('says what to tick until exactly two runs are ticked', () => {
    expect(tickHint(0)).toBe('Tick two finished or stopped runs to compare them.');
    expect(tickHint(1)).toBe('Tick one more run to compare.');
    expect(tickHint(2)).toBe('Two runs ticked.');
    expect(tickHint(3)).toBe('Tick only two runs to compare them.');
  });
});

describe('when each run started, told apart (review M3)', () => {
  it('in English, to the minute; with seconds only where two runs of one name started in the same minute', () => {
    const at = (h: number, m: number, s: number): string => new Date(2026, 10, 13, h, m, s).toISOString();
    expect(startedLabel(at(6, 57, 5))).toBe('Started 13 Nov, 06:57');
    expect(startedLabel(at(6, 57, 5), true)).toBe('Started 13 Nov, 06:57:05');
    expect(startedLabel('not a date')).toBe('');
    const labels = startedLabels([
      run('a', at(6, 57, 5), { name: 'Kind island' }), run('b', at(6, 57, 40), { name: 'Kind island' }),
      run('c', at(6, 57, 50), { name: 'Other island' }), run('d', at(7, 1, 0), { name: 'Kind island' }),
    ]);
    expect(Object.fromEntries(labels)).toEqual({
      a: 'Started 13 Nov, 06:57:05', b: 'Started 13 Nov, 06:57:40', c: 'Started 13 Nov, 06:57', d: 'Started 13 Nov, 07:01',
    });
  });
});

describe('a first run that is not in the list (review N5)', () => {
  it('is "can\u2019t be opened" when its folder is there but unreadable, else deleted', () => {
    expect(firstRunGone('a', ['a', 'z'])).toBe("The first run can't be opened.");
    expect(firstRunGone('a', [])).toBe('The first run was deleted.');
  });

  it('is an earlier example run when the run was made from the example run (review M6)', () => {
    expect(firstRunGone(EXAMPLE_RUN_ID, [])).toBe(EXAMPLE_GONE);
    expect(firstRunGone(EXAMPLE_RUN_ID, [EXAMPLE_RUN_ID])).toBe(EXAMPLE_GONE);
  });
});

describe('a chance verdict keeps its figure whole (Task 8.5, Taste: a number never breaks from its unit)', () => {
  it('cuts "p = 0.03" and "p < 0.001" out as pieces to keep whole, the words around them unchanged, so the text reads as before', () => {
    expect(keepFigures('This difference could easily be chance (p = 1). Run each a few more times to be surer.')).toEqual([
      { text: 'This difference could easily be chance (', whole: false }, { text: 'p = 1', whole: true },
      { text: '). Run each a few more times to be surer.', whole: false },
    ]);
    expect(keepFigures('This difference is unlikely to be chance (p < 0.001).')).toEqual([
      { text: 'This difference is unlikely to be chance (', whole: false }, { text: 'p < 0.001', whole: true }, { text: ').', whole: false },
    ]);
    const plain = "These runs had no goal, so there's no success rate to compare.";
    expect(keepFigures(plain)).toEqual([{ text: plain, whole: false }]);
    for (const s of ['(p = 1). Run', 'A (p < 0.001) B']) expect(keepFigures(s).map((p) => p.text).join('')).toBe(s);
  });
});

// Task TR (fix round 1): "Run again unchanged" of a run whose goal was to meet at a place new islands don't have (the
// running track, Full's track bridge) can't start unchanged: its dialog says so plainly and points to "Run again with a change".
describe('"Run again unchanged" of a run whose meeting place is gone', () => {
  const run = (worldgenVersion: number, goal: RunConfig['goal']): RunConfig => ({
    ...defaultRunConfig({ ...fullWorld(1), worldgenVersion }), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')], goal,
  });
  const together = (place: string): RunConfig['goal'] => ({ id: 'together', n: null, place, text: null });

  it('names the place and the way on; nothing for a place that is still there, another goal or none', () => {
    expect(unchangedBlocked(run(2, together('running track')))).toBe(
      'This run’s goal was to meet at the running track, which new islands don’t have. Use “Run again with a change” to pick another place.');
    expect(unchangedBlocked(run(2, together('bridge')))).toBe(
      'This run’s goal was to meet at the bridge, which new islands don’t have. Use “Run again with a change” to pick another place.');
    expect(unchangedBlocked(run(2, together('pier')))).toBeNull();
    expect(unchangedBlocked(run(2, { id: 'survive', n: null, place: null, text: null }))).toBeNull();
    expect(unchangedBlocked(run(2, null))).toBeNull();
  });
});
