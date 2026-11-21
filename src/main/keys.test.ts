import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KeyStore, openRouterCredit, testKey, type SafeStorageLike } from './keys';

let dir: string;
let file: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-keys-')); file = path.join(dir, 'keys.json'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

/** A pretend safe storage: "encrypts" by reversing the text. */
const reversing = (available = true): SafeStorageLike => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from([...s].reverse().join(''), 'utf8'),
  decryptString: (b) => [...b.toString('utf8')].reverse().join(''),
});

describe('KeyStore', () => {
  it('round-trips a key and keeps the plaintext out of the file', () => {
    const k = new KeyStore(file, reversing());
    expect(k.set('openrouter', 'sk-or-secret-123')).toEqual({ ok: true });
    expect(k.get('openrouter')).toBe('sk-or-secret-123');
    expect(fs.readFileSync(file, 'utf8')).not.toContain('sk-or-secret-123');
    expect(new KeyStore(file, reversing()).get('openrouter')).toBe('sk-or-secret-123');
  });

  it('reports booleans only', () => {
    const k = new KeyStore(file, reversing());
    k.set('openrouter', 'abc');
    expect(k.status().openrouter).toBe(true);
    expect(k.status().anthropic).toBe(false);
    expect(k.has('openrouter')).toBe(true);
    k.clear('openrouter');
    expect(k.has('openrouter')).toBe(false);
    expect(k.get('openrouter')).toBeNull();
  });

  it('refuses to save when secure storage is unavailable', () => {
    const k = new KeyStore(file, reversing(false));
    expect(k.set('openrouter', 'abc')).toEqual({
      ok: false, error: "This computer's secure storage isn't available, so AIsland can't save keys safely.",
    });
    expect(fs.existsSync(file)).toBe(false);
  });

  it('ignores a damaged file and empty keys', () => {
    fs.writeFileSync(file, '{not json');
    const k = new KeyStore(file, reversing());
    expect(k.status().openrouter).toBe(false);
    expect(k.set('openrouter', '   ').ok).toBe(false);
  });
});

describe('testKey', () => {
  const reply = (status: number, body: unknown): typeof fetch =>
    (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

  it('reports credit used and the limit, never the key', async () => {
    let seen = '';
    const f = (async (url: string, init: RequestInit) => {
      seen = `${url} ${(init.headers as Record<string, string>).Authorization}`;
      return new Response(JSON.stringify({ data: { usage: 1.5, limit: 10 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await testKey('openrouter', 'sk-secret', f);
    expect(seen).toBe('https://openrouter.ai/api/v1/key Bearer sk-secret');
    expect(r).toEqual({ ok: true, message: 'Key works. Credit used: $1.50 (limit: $10.00).' });
    expect(r.message).not.toContain('sk-secret');
  });

  it('says so when there is no limit', async () => {
    const r = await testKey('openrouter', 'k', reply(200, { data: { usage: 0, limit: null, limit_reset: null } }));
    expect(r.message).toBe('Key works. Credit used: $0.00. This key has no spending limit.');
  });

  // Follow-up F1: the owner's key, $3.56 used in all with a $5.00 limit that resets daily, read "Credit used: $3.56
  // (limit: $5.00)", as if it were nearly spent. A limit that resets is set against that period's use.
  it("sets a limit that resets daily against today's use, with what is left (F1)", async () => {
    const r = await testKey('openrouter', 'k', reply(200, {
      data: { usage: 3.56, usage_daily: 0, usage_weekly: 3.56, usage_monthly: 3.56, limit: 5, limit_remaining: 5, limit_reset: 'daily' },
    }));
    expect(r).toEqual({ ok: true, message: 'Key works. Today: $0.00 of $5.00 used, $5.00 left (resets daily).' });
    expect(r.message).not.toContain('3.56');
  });

  it('explains a rejected key and a network failure in plain words', async () => {
    const bad = await testKey('openrouter', 'sk-secret', reply(401, {}));
    expect(bad.ok).toBe(false);
    expect(bad.message).not.toContain('sk-secret');
    const down = await testKey('openrouter', 'sk-secret', (async () => { throw new Error('boom sk-secret'); }) as typeof fetch);
    expect(down.ok).toBe(false);
    expect(down.message).not.toContain('sk-secret');
  });

  it('has nothing to test for the providers that are not added yet', async () => {
    expect((await testKey('fake', 'k', reply(200, {}))).ok).toBe(false);
  });

  it('tests an OpenAI key against OpenAI only, never follows redirects, and never repeats it', async () => {
    let seen = '';
    let redirect: string | undefined;
    const f = (async (url: string, init: RequestInit) => {
      seen = `${url} ${(init.headers as Record<string, string>).Authorization}`;
      redirect = init.redirect;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const ok = await testKey('openai', 'sk-oa-secret', f);
    expect(seen).toBe('https://api.openai.com/v1/models Bearer sk-oa-secret');
    expect(redirect).toBe('error');
    expect(ok.ok).toBe(true);
    const bad = await testKey('openai', 'sk-oa-secret', reply(401, {}));
    expect(bad.ok).toBe(false);
    const down = await testKey('openai', 'sk-oa-secret', (async () => { throw new Error('boom sk-oa-secret'); }) as typeof fetch);
    expect(down.ok).toBe(false);
    for (const r of [ok, bad, down]) expect(r.message).not.toContain('sk-oa-secret');
  });

  it('tests an Anthropic key against Anthropic only, and never repeats it', async () => {
    let seen = '';
    let redirectSeen: string | undefined;
    const f = (async (url: string, init: RequestInit) => {
      redirectSeen = init.redirect;
      seen = `${url} ${(init.headers as Record<string, string>)['x-api-key']}`;
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    const ok = await testKey('anthropic', 'sk-ant-secret', f);
    expect(redirectSeen).toBe('error');
    expect(seen.startsWith('https://api.anthropic.com/')).toBe(true);
    expect(seen.endsWith(' sk-ant-secret')).toBe(true);
    expect(ok.ok).toBe(true);
    const bad = await testKey('anthropic', 'sk-ant-secret', reply(401, {}));
    expect(bad.ok).toBe(false);
    const down = await testKey('anthropic', 'sk-ant-secret', (async () => { throw new Error('boom sk-ant-secret'); }) as typeof fetch);
    expect(down.ok).toBe(false);
    for (const r of [ok, bad, down]) expect(r.message).not.toContain('sk-ant-secret');
  });
});

describe("openRouterCredit: Settings' words on an OpenRouter key's credit (F1)", () => {
  const all = { usage: 12.5, usage_daily: 0.25, usage_weekly: 1.75, usage_monthly: 6.4 };

  it("names each period's own use for a daily, weekly and monthly limit", () => {
    expect(openRouterCredit({ ...all, limit: 5, limit_remaining: 4.75, limit_reset: 'daily' }))
      .toBe('Today: $0.25 of $5.00 used, $4.75 left (resets daily).');
    expect(openRouterCredit({ ...all, limit: 10, limit_remaining: 8.25, limit_reset: 'weekly' }))
      .toBe('This week: $1.75 of $10.00 used, $8.25 left (resets weekly).');
    expect(openRouterCredit({ ...all, limit: 20, limit_remaining: 13.6, limit_reset: 'monthly' }))
      .toBe('This month: $6.40 of $20.00 used, $13.60 left (resets monthly).');
  });

  it('keeps the lifetime wording for a limit that never resets, and says when there is no limit', () => {
    expect(openRouterCredit({ ...all, limit: 25, limit_remaining: 12.5, limit_reset: null })).toBe('Credit used: $12.50 (limit: $25.00).');
    expect(openRouterCredit({ usage: 1.5, limit: 10 })).toBe('Credit used: $1.50 (limit: $10.00).');   // an answer without limit_reset
    expect(openRouterCredit({ ...all, limit: null, limit_remaining: null, limit_reset: null })).toBe('Credit used: $12.50. This key has no spending limit.');
    expect(openRouterCredit({})).toBe('This key has no spending limit.');
  });

  it("without the period's own use, takes the limit less what is left; without that either, names the lifetime use as such", () => {
    expect(openRouterCredit({ usage: 3.56, limit: 5, limit_remaining: 4.5, limit_reset: 'daily' }))
      .toBe('Today: $0.50 of $5.00 used, $4.50 left (resets daily).');
    expect(openRouterCredit({ usage: 3.56, limit: 5, limit_reset: 'daily' })).toBe('Credit used in all: $3.56 (limit: $5.00, resets daily).');
    expect(openRouterCredit({ limit: 5, limit_reset: 'daily' })).toBe('Limit: $5.00 (resets daily).');   // never "$0.00 used" it wasn't told
    expect(openRouterCredit({ limit: 5, limit_reset: null })).toBe('Limit: $5.00.');
  });

  it('reads a reset it does not know by the limit less what is left, never by a field named after it', () => {
    expect(openRouterCredit({ ...all, limit: 5, limit_remaining: 2, limit_reset: 'yearly' })).toBe('This period: $3.00 of $5.00 used, $2.00 left (it resets).');
    expect(openRouterCredit({ ...all, limit: 5, limit_remaining: 1, limit_reset: 'toString' }))
      .toBe('This period: $4.00 of $5.00 used, $1.00 left (it resets).');
    expect(openRouterCredit({ ...all, limit: 5, limit_reset: 'yearly' })).toBe('Credit used in all: $12.50 (limit: $5.00, it resets).');
  });

  it('never shows less than nothing left when the key has gone over its limit', () => {
    expect(openRouterCredit({ usage: 9, limit: 5, limit_remaining: -0.4, limit_reset: 'daily' })).toBe('Today: $5.40 of $5.00 used, $0.00 left (resets daily).');
    expect(openRouterCredit({ usage: 9, usage_daily: 5.4, limit: 5, limit_remaining: -0.4, limit_reset: 'daily' }))
      .toBe('Today: $5.40 of $5.00 used, $0.00 left (resets daily).');
  });
});
