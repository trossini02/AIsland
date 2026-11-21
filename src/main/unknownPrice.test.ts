import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import type { PricePerM } from '../shared/agentTypes';
import { OPENROUTER_PRICES_UNREAD, UNKNOWN_PRICE, UNKNOWN_PRICE_RESUME, classicWorld, defaultAgent, defaultRunConfig, type ProviderId, type RunConfig } from '../shared/config';
import { DEFAULT_SETTINGS } from '../shared/ipc';
import { runFor, type Driver } from '../run/controller';
import { PRICE_UNKNOWN_NOT_ASKED } from '../run/interview';
import { createDispatch, type DispatchDeps } from './ipc';
import { RunManager } from './runs';

/**
 * Final review C1 (Ruling KK item 1): a spending limit can only protect the owner when every paid model's price is known.
 * A run with a limit and a paid model of unknown price doesn't start or resume; a paid reply with no cost is priced from
 * the model's known price. Ollama and the Demo models are free and never blocked.
 */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-price-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

// Most tests here start a run (an island built, files written): under half a second alone, but beside a second full suite
// one took over 5 s, so each test here has 30 s (H1: load flakes).
vi.setConfig({ testTimeout: 30_000 });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const setup = (provider: ProviderId, model: string, limit: number | null): RunConfig => ({
  ...defaultRunConfig(classicWorld(1)), agents: [defaultAgent(0, provider, model)], spendingLimitUsd: limit, interview: { atEnd: false, custom: [] },
});

/** OpenRouter's model list: one priced model, one free one and one with no price. */
const LIST = {
  data: [
    { id: 'maker/priced', pricing: { prompt: '0.000001', completion: '0.000002' } },
    { id: 'maker/free', pricing: { prompt: '0', completion: '0' } },
    { id: 'maker/unpriced', pricing: {} },
  ],
};
const listFetch = () => vi.fn(async () => new Response(JSON.stringify(LIST), { status: 200 })) as unknown as typeof fetch;

function manager(o: { prices?: Record<string, PricePerM>; fetchFn?: typeof fetch; keys?: boolean; provider?: () => FakeProvider; now?: () => number } = {}) {
  const prices = o.prices ?? {};
  return new RunManager({
    root, keys: { get: () => (o.keys === false ? null : 'k') }, settings: () => DEFAULT_SETTINGS, push: () => {},
    driverFactory: manualDriver, allowFake: true, fetchFn: o.fetchFn, openaiPrices: () => prices, now: o.now,
    ...(o.keys === false ? {} : { providerFactory: o.provider ?? (() => new FakeProvider()) }),
  });
}

const GPT: Record<string, PricePerM> = { 'gpt-known': { input: 1, output: 2, cacheRead: null, reasoning: null } };

describe('a spending limit needs every paid model’s price (final review C1)', () => {
  it('refuses to start, naming the model, when a paid model’s price is unknown and a limit is set', () => {
    expect(manager().start(setup('openai', 'gpt-new', 5))).toEqual({ ok: false, errors: [UNKNOWN_PRICE('gpt-new')] });
    expect(manager().start(setup('anthropic', 'claude-not-in-the-table', 5))).toEqual({ ok: false, errors: [UNKNOWN_PRICE('claude-not-in-the-table')] });
    expect(UNKNOWN_PRICE('gpt-new')).toBe("We don't know what gpt-new costs, so the spending limit can't protect you. Pick a model with a known price.");
  });

  it('starts it with no limit, or with a known price', () => {
    expect(manager().start(setup('openai', 'gpt-new', null)).ok).toBe(true);
    expect(manager({ prices: GPT }).start(setup('openai', 'gpt-known', 5)).ok).toBe(true);
  });

  it('never blocks a free model: Ollama and the Demo models', () => {
    expect(manager().start(setup('ollama', 'llama3', 5)).ok).toBe(true);
    fs.rmSync(root, { recursive: true, force: true });
    expect(manager().start(setup('fake', 'fake', 5)).ok).toBe(true);
  });

  it('OpenRouter: reads the price list first; a priced or free model starts, an unpriced one or an unread list is refused', async () => {
    const m = manager({ fetchFn: listFetch() });
    // The list not read yet (offline, or OpenRouter down): said as that, not as a model with no price.
    expect(m.start(setup('openrouter', 'maker/priced', 5))).toEqual({ ok: false, errors: [OPENROUTER_PRICES_UNREAD] });
    await m.loadPrices(setup('openrouter', 'maker/priced', 5));
    expect(m.start(setup('openrouter', 'maker/unpriced', 5))).toEqual({ ok: false, errors: [UNKNOWN_PRICE('maker/unpriced')] });
    expect(m.start(setup('openrouter', 'maker/priced', 5)).ok).toBe(true);
    const free = manager({ fetchFn: listFetch() });
    await free.loadPrices(setup('openrouter', 'maker/free', 5));
    fs.rmSync(root, { recursive: true, force: true });
    expect(free.start(setup('openrouter', 'maker/free', 5)).ok).toBe(true);
  });

  it('when OpenRouter’s price list can’t be read, says so in plain words', async () => {
    const down = vi.fn(async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch;
    const m = manager({ fetchFn: down });
    await m.loadPrices(setup('openrouter', 'maker/priced', 5));
    expect(m.start(setup('openrouter', 'maker/priced', 5))).toEqual({ ok: false, errors: [OPENROUTER_PRICES_UNREAD] });
    expect(OPENROUTER_PRICES_UNREAD).toBe("AIsland couldn't read OpenRouter's prices, so the spending limit can't protect you. Check your internet connection, then try again.");
    expect(m.start(setup('openrouter', 'maker/priced', null)).ok).toBe(true);     // with no limit there is nothing to protect
    // The estimate New run shows says the same: the list wasn't read, rather than the model has no price.
    expect((await m.estimate(setup('openrouter', 'maker/priced', 5))).pricesUnread).toBe(true);
    expect((await manager({ fetchFn: listFetch() }).estimate(setup('openrouter', 'maker/priced', 5))).pricesUnread).toBeUndefined();
  });

  it('says first that a key is missing, and then reads no price list', async () => {
    const fetchFn = listFetch();
    const m = manager({ keys: false, fetchFn });
    await m.loadPrices(setup('openrouter', 'maker/unpriced', 5));
    expect(fetchFn).not.toHaveBeenCalled();
    expect(m.start(setup('openrouter', 'maker/unpriced', 5))).toEqual({ ok: false, errors: ['Add your OpenRouter key in Settings first.'] });
  });

  it('refuses to resume while the limit is set and the price is unknown, whether the run is open or the app restarted', () => {
    const prices = { ...GPT };
    const m = manager({ prices });
    const id = m.start(setup('openai', 'gpt-known', 5)).runId!;
    m.pause(id);
    delete prices['gpt-known'];                       // the owner took the price out of the table
    // A run under way can't pick another model: the owner adds the price in Settings, or stops (Ruling KM).
    expect(() => m.resume(id)).toThrow(UNKNOWN_PRICE_RESUME('gpt-known'));
    expect(UNKNOWN_PRICE_RESUME('gpt-known')).toBe("We don't know what gpt-known costs, so the spending limit can't protect you. Add its price in Settings, or stop the run.");
    const after = manager({ prices });
    expect(() => after.resume(id)).toThrow(UNKNOWN_PRICE_RESUME('gpt-known'));
    after.setLimit(id, null);                         // with no limit there is nothing to protect
    expect(() => after.resume(id)).not.toThrow();
  });

  it('prices a paid reply that came back with no cost from the model’s known price; with no price it is marked unknown', async () => {
    const m = manager({ fetchFn: listFetch(), provider: () => new FakeProvider({ costUsd: null }) });
    await m.loadPrices(setup('openrouter', 'maker/priced', 5));
    const id = m.start(setup('openrouter', 'maker/priced', 5)).runId!;
    await runFor(m.activeController()!, 40);
    m.pause(id);
    const meta = m.list().find((r) => r.id === id)!;
    // The Demo reply's usage: 1,000 in (800 cached, no cache price), 100 out, at $1 and $2 per million.
    expect(meta.costUsd).toBeCloseTo(m.report(id).agents[0].stats.decisions * (1000 * 1 + 100 * 2) / 1e6, 12);
    expect(meta.costUnknown).toBeUndefined();

    const n = manager({ fetchFn: listFetch(), provider: () => new FakeProvider({ costUsd: null }) });
    await n.loadPrices(setup('openrouter', 'maker/unpriced', null));
    fs.rmSync(path.join(root, id), { recursive: true, force: true });
    const free = n.start(setup('openrouter', 'maker/unpriced', null)).runId!;
    await runFor(n.activeController()!, 40);
    n.pause(free);
    expect(n.list().find((r) => r.id === free)!.costUnknown).toEqual(['agent-1']);
  });

  it('the app reads the price list before it starts or resumes a run', async () => {
    const calls: string[] = [];
    const runs = {
      loadPrices: async () => { calls.push('loadPrices'); }, loadPricesOf: async () => { calls.push('loadPricesOf'); },
      start: () => { calls.push('start'); return { ok: true }; }, resume: () => { calls.push('resume'); },
      stop: () => { calls.push('stop'); return { interviewing: false }; },
    } as unknown as RunManager;
    const dispatch = createDispatch({ runs } as unknown as DispatchDeps);
    await dispatch('runs.start', setup('openrouter', 'maker/priced', 5));
    await dispatch('runs.resume', 'some-run');
    await dispatch('runs.stop', 'some-run');
    expect(calls).toEqual(['loadPrices', 'start', 'loadPricesOf', 'resume', 'loadPricesOf', 'stop']);
  });
});

describe('Stop reads the price list only when it needs it (final re-review 2, M1)', () => {
  it('never for the open run, nor for a run with no limit; still for a paused run with a limit after a restart', async () => {
    const fetchFn = listFetch();
    let now = 0;
    const m = manager({ fetchFn, now: () => now });
    const limited = setup('openrouter', 'maker/priced', 5);
    await m.loadPrices(limited);
    const id = m.start(limited).runId!;
    expect(fetchFn).toHaveBeenCalledTimes(1);
    now += 2 * 60 * 60 * 1000;                         // the list read at the start is over an hour old
    await m.loadPricesOf(id, 'stop');                  // the open run: its cached list serves
    expect(fetchFn).toHaveBeenCalledTimes(1);
    m.pause(id);

    const later = manager({ fetchFn, now: () => now });   // the app restarted: the run is not open
    later.setLimit(id, null);
    await later.loadPricesOf(id, 'stop');              // no limit: no price is needed to stop
    expect(fetchFn).toHaveBeenCalledTimes(1);
    later.setLimit(id, 5);
    await later.loadPricesOf(id, 'stop');              // a limit, and no list read yet: read it
    expect(fetchFn).toHaveBeenCalledTimes(2);
    now += 2 * 60 * 60 * 1000;
    await later.loadPricesOf(id);                      // a resume still refreshes an old list
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });
});

describe('Stop never pays an unknown price under a limit (review N2, Ruling KM)', () => {
  it('a paused run stopped after a restart, whose model lost its price, skips the memory check and says why', async () => {
    const prices = { ...GPT };
    const asked: FakeProvider[] = [];
    const make = () => manager({ prices, provider: () => { const p = new FakeProvider(); asked.push(p); return p; } });
    const m = make();
    const id = m.start({ ...setup('openai', 'gpt-known', 5), interview: { atEnd: true, custom: [] } }).runId!;
    await runFor(m.activeController()!, 12);
    m.pause(id);
    delete prices['gpt-known'];
    asked.length = 0;
    const later = make();                             // the app restarted: the run is not open
    later.stop(id);
    await vi.waitFor(() => expect(fs.existsSync(path.join(root, id, 'summary.json'))).toBe(true));
    expect(asked.flatMap((p) => p.calls)).toHaveLength(0);
    const events = fs.readFileSync(path.join(root, id, 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { type: string; error?: string });
    expect(events.filter((e) => e.type === 'interview').map((e) => e.error)).toEqual([PRICE_UNKNOWN_NOT_ASKED, PRICE_UNKNOWN_NOT_ASKED, PRICE_UNKNOWN_NOT_ASKED]);
  });
});
