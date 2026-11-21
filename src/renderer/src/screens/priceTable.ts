import type { PricePerM } from '../../../shared/agentTypes';

/** One editable row of the OpenAI price table: the prices as typed. `reasoning` isn't shown and is kept as it was. */
export interface PriceRow { model: string; input: string; output: string; cacheRead: string; reasoning: number | null }

export function toRows(table: Record<string, PricePerM>): PriceRow[] {
  return Object.entries(table).map(([model, p]) => ({
    model, input: String(p.input), output: String(p.output), cacheRead: p.cacheRead === null ? '' : String(p.cacheRead), reasoning: p.reasoning,
  }));
}

/**
 * A price as typed, or null when it isn't a number of 0 or more. One decimal comma reads as a point, as the spending limit
 * box reads it ("1,25" is 1.25; Bug check 2026-11-14 M5); the table and its row marks share this.
 */
export function readPrice(s: string): number | null {
  const t = s.trim();
  const dotted = /^[^,.]*,[^,.]*$/.test(t) ? t.replace(',', '.') : t;
  const n = t === '' ? NaN : Number(dotted);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** The rows as a table, or the plain-words problems that stop them being saved (the same words the app uses when it checks). */
export function fromRows(rows: PriceRow[]): { ok: true; table: Record<string, PricePerM> } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const table: Record<string, PricePerM> = {};
  const seen = new Set<string>();
  for (const r of rows) {
    const model = r.model.trim();
    if (!model) { if (!problems.includes('Every row needs a model name.')) problems.push('Every row needs a model name.'); continue; }
    if (seen.has(model)) { problems.push(`${model} is in the table twice.`); continue; }
    seen.add(model);
    const input = readPrice(r.input), output = readPrice(r.output);
    const cacheRead = r.cacheRead.trim() === '' ? null : readPrice(r.cacheRead);
    if (input === null || output === null || (r.cacheRead.trim() !== '' && cacheRead === null)) {
      problems.push(`The prices for ${model} must be numbers that are 0 or more.`);
      continue;
    }
    // defineProperty, so a row named like a built-in ("__proto__") is just a row.
    Object.defineProperty(table, model, { value: { input, output, cacheRead, reasoning: r.reasoning }, enumerable: true, writable: true, configurable: true });
  }
  return problems.length ? { ok: false, problems } : { ok: true, table };
}
