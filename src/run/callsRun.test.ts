import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { SMARTER_OFF, defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { readCalls } from './calls';
import { RunController, runFor, type Driver } from './controller';
import { RunStore } from './store';

/** Line A1: a run writes every model call to calls.jsonl, each one joined to what it was for. */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-callsrun-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });

async function run(patch: Partial<RunConfig>, seconds: number) {
  const w = fullWorld(1);
  const cfg: RunConfig = {
    ...defaultRunConfig({ ...w, vitals: { ...w.vitals, sleep: false } }), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
    dayLengthMinutes: 30, spendingLimitUsd: null, interview: { atEnd: true, custom: [] }, ...patch,
  };
  const store = RunStore.create(root, cfg);
  const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider() });
  c.start();
  await runFor(c, seconds, 60_000);
  await c.stop();
  return { store, events: store.readEvents() };
}

describe('the run\'s call log', () => {
  it('has a call for each decision, at its round time, and the memory check\'s questions by condition', { timeout: 60_000 }, async () => {
    const { store, events } = await run({}, 60);
    const calls = readCalls(store.dir);
    const decisions = events.filter((e): e is Extract<RunEvent, { type: 'decision' }> => e.type === 'decision');
    const asked = calls.filter((c) => c.purpose === 'decision');
    expect(decisions.length).toBeGreaterThan(0);
    const lastT = Math.max(...decisions.map((d) => d.t));
    // Calls are filed as they settle and decisions as they are applied, so each in its own order.
    const key = (x: [string, number, string | null]): string => JSON.stringify(x);
    expect(asked.filter((c) => c.t <= lastT).map((c) => key([c.agentId, c.t, c.text])).sort())
      .toEqual(decisions.map((d) => key([d.agentId, d.t, d.raw])).sort());
    // The round the stop cut short was asked and paid for, but never applied: its calls are kept, with no decision event.
    expect(new Set(asked.filter((c) => c.t > lastT).map((c) => c.t)).size).toBeLessThanOrEqual(1);
    expect(asked.every((c) => c.life === 1 && c.provider === 'fake' && c.model === 'fake' && c.requestForm === 'app')).toBe(true);
    const interviews = calls.filter((c) => c.purpose === 'interview');
    expect(interviews.map((c) => `${c.agentId} ${c.condition}`).sort()).toEqual(
      ['agent-1 full', 'agent-1 none', 'agent-1 notebook', 'agent-2 full', 'agent-2 none', 'agent-2 notebook']);
  });

  it('has no thinking back\'s calls now, Smarter agents on and past midnight: only decisions (Stage 2 Task 2.6)', { timeout: 60_000 }, async () => {
    const smarter = { ...SMARTER_OFF, on: true, thinkBack: true };
    const { store, events } = await run({ world: { ...fullWorld(1), vitals: { ...fullWorld(1).vitals, sleep: false }, smarter }, interview: { atEnd: false, custom: [] } }, 1300);
    expect(events.filter((e) => e.type === 'think_back')).toEqual([]);
    expect(new Set(readCalls(store.dir).map((c) => c.purpose))).toEqual(new Set(['decision']));
  });
});

describe('keys in run files (Line A1)', () => {
  it('a real adapter\'s key never lands in any file of the run folder, its exports included', { timeout: 60_000 }, async () => {
    const KEY = 'sk-or-v1-SENTINEL-0123456789abcdef';
    const answer = JSON.stringify({ thought: 'hi', mood: { word: 'calm', pleasant: 1, strength: 1 }, actions: [] });
    let n = 0;
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      // Headers carry the key; a provider's reply may echo it back, in an error body or anywhere in a reply.
      expect(JSON.stringify(init?.headers)).toContain(KEY);
      const body = n++ % 3 === 0
        ? new Response(JSON.stringify({ error: { message: `upstream saw Bearer ${KEY}` } }), { status: 500 })
        : new Response(JSON.stringify({ id: `gen ${KEY}`, model: 'vendor/model', choices: [{ message: { content: answer }, finish_reason: 'stop' }], usage: { cost: 0 } }), { status: 200 });
      return body;
    }) as unknown as typeof fetch;
    const { OpenRouterProvider } = await import('../agents/providers/openrouter');
    const { exportCsv, exportForAnalysis, exportJson } = await import('./export');
    const provider = new OpenRouterProvider({ apiKey: KEY, fetchFn });
    const w = fullWorld(1);
    const cfg: RunConfig = {
      ...defaultRunConfig({ ...w, vitals: { ...w.vitals, sleep: false } }), agents: [defaultAgent(0, 'openrouter', 'vendor/model')],
      spendingLimitUsd: null, interview: { atEnd: true, custom: [] },
    };
    const store = RunStore.create(root, cfg);
    const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider });
    c.start();
    await runFor(c, 40, 60_000);
    await c.stop();
    exportJson(store, path.join(store.dir, 'export'));
    exportCsv(store, path.join(store.dir, 'export'));
    exportForAnalysis([store], path.join(store.dir, 'analysis'));      // Line A2: calls.csv holds each call's reply text
    expect(readCalls(store.dir).length).toBeGreaterThan(3);
    const files = fs.readdirSync(store.dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
    expect(files.map((f) => f.name)).toEqual(expect.arrayContaining(['calls.jsonl', 'events.jsonl', 'meta.json', 'config.json', 'run.json', 'calls.csv', 'events.csv']));
    expect(fs.readFileSync(path.join(store.dir, 'analysis', 'calls.csv'), 'utf8')).toContain('***');   // the echoed key, scrubbed
    for (const f of files) expect(fs.readFileSync(path.join(f.parentPath, f.name), 'utf8'), f.name).not.toContain(KEY);
  });
});

describe('every request rebuilt whole from calls.jsonl (review I5)', () => {
  /** The Demo model's reply to a request in another provider's own form. */
  const demoReply = async (fake: FakeProvider, agentId: string, system: string, messages: { role: 'user' | 'assistant'; content: string }[]) =>
    (await fake.complete({ model: 'fake', agentId: agentId as 'agent-1', system, messages, schema: {}, thinking: 'off', maxOutputTokens: 600, timeoutMs: 1000 })).text;
  const textOf = (c: unknown): string => (typeof c === 'string' ? c : (c as { text: string }[]).map((b) => b.text).join(''));

  async function recordedRun(form: 'app' | 'openrouter' | 'anthropic') {
    const { OpenRouterProvider } = await import('../agents/providers/openrouter');
    const { AnthropicProvider } = await import('../agents/providers/anthropic');
    const w = fullWorld(1);
    const provider = form === 'app' ? 'fake' : form;
    const cfg: RunConfig = {
      ...defaultRunConfig({ ...w, vitals: { ...w.vitals, sleep: false } }), agents: [defaultAgent(0, provider, 'm'), defaultAgent(1, provider, 'm')],
      spendingLimitUsd: null, interview: { atEnd: true, custom: [] },
    };
    const providerFor = (a: { id: string }) => {
      const fake = new FakeProvider();
      if (form === 'app') return fake;
      if (form === 'openrouter') {
        return new OpenRouterProvider({ apiKey: 'sk-or-v1-test', fetchFn: (async (_u: string, init: RequestInit) => {
          const [sys, ...messages] = JSON.parse(String(init.body)).messages;
          const content = await demoReply(fake, a.id, sys.content, messages);
          return new Response(JSON.stringify({ id: 'gen', model: 'm', choices: [{ message: { content }, finish_reason: 'stop' }], usage: { cost: 0 } }), { status: 200 });
        }) as unknown as typeof fetch });
      }
      const client = {
        messages: { create: async (body: any) => {
          const text = await demoReply(fake, a.id, body.system[0].text, body.messages.map((m: any) => ({ role: m.role, content: textOf(m.content) })));
          return { id: 'msg', model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 1, output_tokens: 1 } };
        } },
        models: { list: async () => (async function* () {})() },
      };
      return new AnthropicProvider({ apiKey: 'sk-ant-test', client });
    };
    const store = RunStore.create(root, cfg);
    const sent: unknown[] = [];
    const append = store.appendCall.bind(store);
    store.appendCall = (call) => { const copy = structuredClone(call); append(call); sent.push(copy); };   // only what reached the file
    // One write to calls.jsonl fails part way through the run (the call is lost, as it is in the app).
    const real = fs.appendFileSync;
    let n = 0;
    const spy = vi.spyOn(fs, 'appendFileSync').mockImplementation((file, ...rest) => {
      if (String(file).endsWith('calls.jsonl') && ++n === 7) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      return real(file, ...(rest as [string]));
    });
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor });
    c.start();
    await runFor(c, 300, 60_000);
    await c.stop();
    spy.mockRestore();
    quiet.mockRestore();
    // A later session (the app reopened) goes on writing to the same file.
    const again = RunStore.open(store.dir);
    for (const call of sent.slice(-3) as Parameters<RunStore['appendCall']>[0][]) { again.appendCall(call); sent.push(structuredClone(call)); }
    return { store, sent, n };
  }

  for (const form of ['app', 'openrouter', 'anthropic'] as const) {
    it(`${form}: the requests read back equal the ones recorded`, { timeout: 60_000 }, async () => {
      const { store, sent, n } = await recordedRun(form);
      expect(n).toBeGreaterThan(7);
      const back = readCalls(store.dir);
      expect(back.length).toBeGreaterThan(20);
      expect(back).toEqual(sent);
      expect(JSON.stringify(back)).not.toMatch(/"\$blob/);   // nothing named is left unresolved
    });
  }
});
