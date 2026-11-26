import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DAILY_CAP_USD, addSpend, checkBudget, recordThenStop, spendRecorder } from './ledger';

let dir: string;
let file: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-ledger-')); file = path.join(dir, 'paid-ledger.json'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('paid ledger', () => {
  it('has a daily cap of 3 dollars', () => { expect(DAILY_CAP_USD).toBe(3); });

  it('refuses a run that would pass the cap', () => {
    addSpend(file, '2026-11-09', 2.9);
    expect(checkBudget(file, '2026-11-09', 0.25)).toEqual({ ok: false, spentToday: 2.9 });
  });

  it('takes a higher cap for one batch when given one', () => {
    addSpend(file, '2026-11-09', 2.9);
    expect(checkBudget(file, '2026-11-09', 2, 15)).toEqual({ ok: true, spentToday: 2.9 });
    expect(checkBudget(file, '2026-11-09', 12.2, 15).ok).toBe(false);
  });

  it('allows a run that fits under the cap', () => {
    addSpend(file, '2026-11-09', 2.7);
    expect(checkBudget(file, '2026-11-09', 0.25).ok).toBe(true);
    expect(checkBudget(file, '2026-11-09', 0.3).ok).toBe(true);
  });

  it('accumulates per date and starts empty', () => {
    expect(checkBudget(file, '2026-11-09', 0.1)).toEqual({ ok: true, spentToday: 0 });
    addSpend(file, '2026-11-09', 0.1);
    addSpend(file, '2026-11-09', 0.2);
    addSpend(file, '2026-11-10', 1);
    expect(checkBudget(file, '2026-11-09', 0).spentToday).toBeCloseTo(0.3, 10);
    expect(checkBudget(file, '2026-11-10', 0).spentToday).toBe(1);
  });

  it('treats a damaged file as an error instead of as zero spend', () => {
    fs.writeFileSync(file, '{nope');
    expect(() => checkBudget(file, '2026-11-09', 0.1)).toThrow();
  });

  it('records the spend once, even when called twice', () => {
    let cost = 0.02;
    const record = spendRecorder(file, '2026-11-09', () => cost);
    record(); cost = 0.5; record();
    expect(checkBudget(file, '2026-11-09', 0).spentToday).toBeCloseTo(0.02, 10);
  });

  it('records the spend even when stopping throws', async () => {
    const record = spendRecorder(file, '2026-11-09', () => 0.07);
    await expect(recordThenStop(record, () => { throw new Error('stop failed'); })).rejects.toThrow('stop failed');
    expect(checkBudget(file, '2026-11-09', 0).spentToday).toBeCloseTo(0.07, 10);
  });
});
