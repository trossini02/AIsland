import { describe, expect, it } from 'vitest';
import { fromRows, readPrice, toRows } from './priceTable';

const table = {
  'gpt-5': { input: 1.25, output: 10, cacheRead: 0.125, reasoning: null },
  o3: { input: 2, output: 8, cacheRead: null, reasoning: 3 },
};

describe('OpenAI price table editing', () => {
  it('turns the table into rows of text and back, keeping what the rows do not show', () => {
    const rows = toRows(table);
    expect(rows.map((r) => [r.model, r.input, r.output, r.cacheRead])).toEqual([['gpt-5', '1.25', '10', '0.125'], ['o3', '2', '8', '']]);
    expect(fromRows(rows)).toEqual({ ok: true, table });
  });

  it('an empty cached-input price means none is listed', () => {
    const rows = toRows(table);
    rows[0].cacheRead = '  ';
    const r = fromRows(rows);
    expect(r.ok && r.table['gpt-5'].cacheRead).toBeNull();
  });

  it('reads a decimal comma as the spending limit box does: "1,25" is 1.25 (Bug check 2026-11-14 M5)', () => {
    const rows = [{ model: 'gpt-9', input: '1,25', output: ' 10,5 ', cacheRead: '0,125', reasoning: null }];
    expect(fromRows(rows)).toEqual({ ok: true, table: { 'gpt-9': { input: 1.25, output: 10.5, cacheRead: 0.125, reasoning: null } } });
    for (const bad of ['1,2,5', '1,25.5', ',']) {
      expect(fromRows([{ ...rows[0], input: bad }]), bad).toEqual({ ok: false, problems: ['The prices for gpt-9 must be numbers that are 0 or more.'] });
    }
    expect(readPrice('1,25')).toBe(1.25);
    expect(readPrice('-1,5')).toBeNull();
  });

  it('trims model names and accepts a new row', () => {
    const rows = [...toRows(table), { model: ' gpt-9 ', input: '3', output: '12', cacheRead: '', reasoning: null }];
    const r = fromRows(rows);
    expect(r.ok && r.table['gpt-9']).toEqual({ input: 3, output: 12, cacheRead: null, reasoning: null });
  });

  it('refuses negative, empty or non-number prices, missing names and repeats, in plain words', () => {
    const rows = toRows(table);
    rows[0].input = '-1';
    rows[1].output = 'abc';
    expect(fromRows(rows)).toEqual({ ok: false, problems: ['The prices for gpt-5 must be numbers that are 0 or more.', 'The prices for o3 must be numbers that are 0 or more.'] });
    const empty = toRows(table);
    empty[1].input = '';
    expect(fromRows(empty)).toEqual({ ok: false, problems: ['The prices for o3 must be numbers that are 0 or more.'] });
    const unnamed = [...toRows(table), { model: '', input: '1', output: '1', cacheRead: '', reasoning: null }];
    expect(fromRows(unnamed)).toEqual({ ok: false, problems: ['Every row needs a model name.'] });
    const twice = [...toRows(table), { model: 'o3', input: '1', output: '1', cacheRead: '', reasoning: null }];
    expect(fromRows(twice)).toEqual({ ok: false, problems: ['o3 is in the table twice.'] });
  });
});
