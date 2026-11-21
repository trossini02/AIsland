import fs from 'node:fs';
import path from 'node:path';
import type { PricePerM } from '../shared/agentTypes';
import defaults from '../agents/providers/openai-prices.default.json';

const FILE = 'openai-prices.json';
const isPrice = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isOptPrice = (v: unknown): boolean => v === null || isPrice(v);

/** Throws a plain-words error unless the table is { modelId: PricePerM } with every number finite and at least 0. */
export function validatePrices(table: unknown): Record<string, PricePerM> {
  if (!table || typeof table !== 'object' || Array.isArray(table)) throw new Error('The price table must be a list of models.');
  const out: Record<string, PricePerM> = Object.create(null);
  for (const [id, p] of Object.entries(table as Record<string, unknown>)) {
    const x = p as Partial<Record<keyof PricePerM, unknown>> | null;
    if (!id.trim()) throw new Error('Every price needs a model name.');
    if (!x || typeof x !== 'object' || !isPrice(x.input) || !isPrice(x.output) || !isOptPrice(x.cacheRead) || !isOptPrice(x.reasoning)) {
      throw new Error(`The prices for ${id} must be numbers that are 0 or more.`);
    }
    Object.defineProperty(out, id, { enumerable: true, writable: true, configurable: true, value: { input: x.input, output: x.output, cacheRead: x.cacheRead as number | null, reasoning: x.reasoning as number | null } });
  }
  return out;
}

function write(file: string, table: Record<string, PricePerM>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(table, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

const bundled = (): Record<string, PricePerM> => validatePrices(defaults);

/** The owner's OpenAI price table. The first call copies the bundled default into the data folder; a damaged file falls back to the default. */
export function loadOpenAIPrices(userData: string): Record<string, PricePerM> {
  const file = path.join(userData, FILE);
  if (!fs.existsSync(file)) {
    const table = bundled();
    try { write(file, table); } catch { /* read-only folder: the default still works */ }
    return table;
  }
  try {
    return validatePrices(JSON.parse(fs.readFileSync(file, 'utf8')));
  } catch {
    return bundled();
  }
}

/** Saves the table after checking every number. Throws (and keeps the old file) if anything is wrong. */
export function saveOpenAIPrices(userData: string, table: Record<string, PricePerM>): void {
  write(path.join(userData, FILE), validatePrices(table));
}
