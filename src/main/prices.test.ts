import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadOpenAIPrices, saveOpenAIPrices } from './prices';
import defaults from '../agents/providers/openai-prices.default.json';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-prices-')); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const file = (): string => path.join(dir, 'openai-prices.json');

describe('OpenAI price table', () => {
  it('the bundled default is a valid table', () => {
    for (const [id, p] of Object.entries(defaults as Record<string, any>)) {
      expect(id).toBeTruthy();
      expect(p.input).toBeGreaterThanOrEqual(0);
      expect(p.output).toBeGreaterThanOrEqual(0);
    }
    expect(Object.keys(defaults)).toContain('gpt-5-mini');
  });

  it('first load creates the user file from the default', () => {
    const t = loadOpenAIPrices(dir);
    expect(t).toEqual(defaults);
    expect(fs.existsSync(file())).toBe(true);
  });

  it('save then load round-trips', () => {
    const table = { 'my-model': { input: 1.5, output: 3, cacheRead: null, reasoning: null }, other: { input: 0, output: 0, cacheRead: 0.5, reasoning: 2 } };
    saveOpenAIPrices(dir, table);
    expect(loadOpenAIPrices(dir)).toEqual(table);
  });

  it('rejects negative, non-finite and badly shaped prices, and keeps the old file', () => {
    saveOpenAIPrices(dir, { a: { input: 1, output: 2, cacheRead: null, reasoning: null } });
    const bad: unknown[] = [
      { a: { input: -1, output: 2, cacheRead: null, reasoning: null } },
      { a: { input: 1, output: Number.NaN, cacheRead: null, reasoning: null } },
      { a: { input: 1, output: Infinity, cacheRead: null, reasoning: null } },
      { a: { input: 1, output: 2, cacheRead: -0.1, reasoning: null } },
      { a: { input: '1', output: 2, cacheRead: null, reasoning: null } },
      { a: { input: 1, output: 2 } },
      { a: null }, [], null, 'x', { '': { input: 1, output: 2, cacheRead: null, reasoning: null } },
    ];
    for (const b of bad) expect(() => saveOpenAIPrices(dir, b as never)).toThrow();
    expect(loadOpenAIPrices(dir)).toEqual({ a: { input: 1, output: 2, cacheRead: null, reasoning: null } });
  });

  it('inherited names are not models, and a model named __proto__ stays plain data', () => {
    saveOpenAIPrices(dir, JSON.parse('{"__proto__":{"input":1,"output":2,"cacheRead":null,"reasoning":null}}'));
    const t = loadOpenAIPrices(dir);
    expect(Object.hasOwn(t, '__proto__')).toBe(true);
    expect(Object.hasOwn(t, 'constructor')).toBe(false);
    expect(Object.getPrototypeOf(t)).toBeNull();
  });

  it('a corrupt or invalid user file falls back to the default without crashing', () => {
    fs.writeFileSync(file(), '{ not json', 'utf8');
    expect(loadOpenAIPrices(dir)).toEqual(defaults);
    fs.writeFileSync(file(), JSON.stringify({ a: { input: -5, output: 1, cacheRead: null, reasoning: null } }), 'utf8');
    expect(loadOpenAIPrices(dir)).toEqual(defaults);
  });
});
