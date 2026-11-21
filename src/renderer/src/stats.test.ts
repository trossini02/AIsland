import { describe, expect, it } from 'vitest';
import type { RunSetup } from '../../shared/behaviour';
import { ciText, comparisonsText, goalCiText, independentNote, MANY_COMPARISONS, perRunSpread, POOLED_NOTE, setupText, shareWithCi } from './stats';

// Line A2: the 95% intervals and the notes the report and the Models screen show beside their shares.

describe('the 95% interval of a share, in words', () => {
  it('"95% CI 21–57%", in whole per cents; none with nothing counted', () => {
    expect(ciText(9, 24)).toBe('95% CI 21–57%');
    expect(ciText(0, 10)).toBe('95% CI 0–28%');
    expect(ciText(10, 10)).toBe('95% CI 72–100%');
    // Review M1: a bound under 1% (or over 99%) keeps one decimal, so an interval never reads "0–0%".
    expect(ciText(0, 5081)).toBe('95% CI 0–0.1%');
    expect(ciText(5081, 5081)).toBe('95% CI 99.9–100%');
    expect(shareWithCi(1, 2000)).toBe('1 of 2000 (0.1%; 95% CI <0.1–0.3%)');
    expect(ciText(0, 0)).toBeNull();
  });

  it('a share with its count and interval: "2 of 3 (67%; 95% CI 21–94%)"; null with none', () => {
    expect(shareWithCi(2, 3)).toBe('2 of 3 (67%; 95% CI 21–94%)');
    expect(shareWithCi(0, 0)).toBeNull();
  });

  it('the goal\'s interval says what it is over: the lives, and on the Models screen the runs', () => {
    // R-C2: lives of one run share the island and (by default) the notebooks, so even one run's interval says so.
    expect(goalCiText({ reached: 9, counted: 24 })).toBe(
      '95% confidence interval (Wilson): 21–57%, from 24 lives. It treats every life as an independent try, which lives in one run are not, so the true range is likely wider.',
    );
    expect(goalCiText({ reached: 1, counted: 1 })).toBe(
      '95% confidence interval (Wilson): 21–100%, from 1 life. It treats every life as an independent try, which lives in one run are not, so the true range is likely wider.',
    );
    expect(goalCiText({ reached: 9, counted: 24, runs: 3 })).toBe(
      '95% confidence interval (Wilson): 21–57%, from 24 lives in 3 runs. It treats every life as an independent try, so the true range is likely wider.',
    );
    expect(goalCiText({ reached: 0, counted: 0 })).toBeNull();
  });

  it('says plainly beside one run\'s shares that its tries are not independent (R-C2)', () => {
    expect(independentNote('invitation')).toBe(
      'Each 95% interval treats every invitation as an independent try, which in one run they are not, so the true range is likely wider.',
    );
  });

  it('says beside pooled shares that decisions come from a few agents in a few runs (R-C2)', () => {
    expect(POOLED_NOTE).toBe(
      'Each 95% interval treats every decision or invitation as an independent try. They come from a few agents in a few runs, '
      + 'so with few runs the interval is too narrow; the spread between runs shows how much runs differ.',
    );
  });

  it('a share\'s spread between runs: none from one run, both values from two, lowest to highest from more (R-C2)', () => {
    expect(perRunSpread([])).toBeNull();
    expect(perRunSpread([{ x: 3, n: 100 }])).toBeNull();
    expect(perRunSpread([{ x: 3, n: 100 }, { x: 0, n: 0 }])).toBeNull();          // a run with nothing to count is left out
    // Review M2: each end says what it is of, so a run with 1 invitation can't pass for a measured 0% or 100%.
    expect(perRunSpread([{ x: 7, n: 100 }, { x: 3, n: 100 }])).toBe('per run: 3% (of 100) and 7% (of 100)');
    expect(perRunSpread([{ x: 1, n: 50 }, { x: 9, n: 100 }, { x: 2, n: 100 }, { x: 0, n: 0 }])).toBe('per run: 2% (of 50) to 9% (of 100) across 3 runs');
    expect(perRunSpread([{ x: 1, n: 3 }, { x: 1, n: 3 }])).toBe('per run: 33% (of 3) and 33% (of 3)');
    expect(perRunSpread([{ x: 0, n: 1 }, { x: 4, n: 45 }])).toBe('per run: 0% (of 1) and 9% (of 45)');
  });

  it('a note for wherever many numbers are set side by side (audit B13)', () => {
    expect(MANY_COMPARISONS).toBe('Many numbers are compared here, so expect some to look different by chance alone.');
    // Research audit N12: with how many, and that nothing adjusts for it.
    expect(comparisonsText(16)).toBe('16 rates are set side by side here, so expect some to look different by chance alone; nothing adjusts for that.');
    expect(comparisonsText(1)).toBe(MANY_COMPARISONS);
    // Review M4: in Compare, the comparisons are A against B, one per rate.
    expect(comparisonsText(4, 'between A and B')).toBe('4 rates are compared between A and B here, so expect some to look different by chance alone; nothing adjusts for that.');
  });
});

describe('a setup in words (audit A9)', () => {
  const s: RunSetup = { paceSeconds: 10, dayLengthMinutes: 20, agents: 3, island: 'full', resetEveryHours: 2, prompts: '1a2b3c4d', switches: '9f8e7d6c' };
  it('names each part, the fingerprints last', () => {
    expect(setupText(s)).toBe('10 s pace · 20 min days · 3 agents · Full island · reset every 2 h · prompts 1a2b3c4d · switches 9f8e7d6c');
    expect(setupText({ ...s, agents: 1, resetEveryHours: null, island: 'big', dayLengthMinutes: 60 }))
      .toBe('10 s pace · 60 min days · 1 agent · Big island · no resets · prompts 1a2b3c4d · switches 9f8e7d6c');
  });
});
