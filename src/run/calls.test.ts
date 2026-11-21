import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallLine } from '../shared/calls';
import { defaultAgent, defaultRunConfig, fullWorld } from '../shared/config';
import { readCalls } from './calls';
import { RunStore } from './store';

/**
 * Line A1: calls.jsonl, the run's append-only log of model calls. A long text (a system prompt, the notebook, an
 * observation that every later window repeats) is written once, as a blob by its sha256, and a call names it; reading
 * the log back gives every call exactly as it was recorded.
 */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-calls-')); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(root, { recursive: true, force: true }); });

const cfg = () => ({ ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'fake')] });
const SYSTEM = 'You are on an island. '.repeat(40);
const call = (t: number, observation: string): Extract<CallLine, { kind: 'call' }> => ({
  kind: 'call', t, agentId: 'agent-1', purpose: 'decision', life: 1,
  attempt: 1, repair: 0, retry: 0, startedAt: '2026-11-14T09:00:00.000Z', endedAt: '2026-11-14T09:00:01.000Z', latencyMs: 1000,
  provider: 'openrouter', model: 'm', servedModel: 'm-1', upstreamProvider: null, responseId: null, finishReason: 'stop',
  sampling: { temperature: 'provider default', topP: 'provider default', topK: 'provider default', seed: 'provider default', maxTokens: 600 },
  usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, reasoningTokens: 0 }, costUsd: 0.001, format: 'schema',
  text: '{"thought":"hi","actions":[]}', parseError: null, reasoning: null, refusal: null, error: null, errorKind: null, retryable: null,
  request: { model: 'm', messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: observation }] },
  requestForm: 'wire', httpRequests: 1, response: { choices: [] },
});
const lines = (dir: string): Record<string, unknown>[] =>
  fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);

describe('calls.jsonl', () => {
  it('gives back every call exactly as recorded', () => {
    const s = RunStore.create(root, cfg());
    const a = call(10, 'short');
    const b = call(20, 'x'.repeat(500));
    s.appendCall(a);
    s.appendCall(b);
    expect(readCalls(s.dir)).toEqual([a, b]);
  });

  it('writes a long text once, however many calls send it', () => {
    const s = RunStore.create(root, cfg());
    s.appendCall(call(10, 'a'));
    s.appendCall(call(20, 'b'));
    const written = lines(s.dir);
    expect(written.filter((l) => l.kind === 'blob' && 'text' in l)).toHaveLength(1);
    expect(written.filter((l) => l.kind === 'call')).toHaveLength(2);
    expect(fs.readFileSync(path.join(s.dir, 'calls.jsonl'), 'utf8').split(SYSTEM)).toHaveLength(2);
  });

  it('writes a large object made of short texts once too (an answer schema), and gives it back exactly', () => {
    const schema = { type: 'object', properties: Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`tool_${i}`, { const: `tool_${i}`, type: 'string' }])) };
    expect(JSON.stringify(schema).length).toBeGreaterThan(5000);
    const s = RunStore.create(root, cfg());
    const withSchema = (t: number) => ({ ...call(t, `obs ${t}`), request: { model: 'm', messages: [{ role: 'user', content: `obs ${t}` }], response_format: { schema } } });
    s.appendCall(withSchema(10));
    s.appendCall(withSchema(20));
    const text = fs.readFileSync(path.join(s.dir, 'calls.jsonl'), 'utf8');
    expect(text.split('"tool_199"')).toHaveLength(3);                 // once as a property name, once as its const
    expect(readCalls(s.dir)).toEqual([withSchema(10), withSchema(20)]);
    // Each call line itself is small: the schema is named, not repeated.
    for (const l of lines(s.dir).filter((x) => x.kind === 'call')) expect(JSON.stringify(l).length).toBeLessThan(3000);
  });

  it('only ever appends, and skips a line a crash cut off', () => {
    const s = RunStore.create(root, cfg());
    s.appendCall(call(10, 'a'));
    fs.appendFileSync(path.join(s.dir, 'calls.jsonl'), '{"kind":"call","t":15,"agen');
    const again = RunStore.open(s.dir);
    again.appendCall(call(20, 'b'));
    expect(readCalls(s.dir).map((c) => c.t)).toEqual([10, 20]);
  });

  it('never keeps a header or key field a request or reply might carry', () => {
    const s = RunStore.create(root, cfg());
    const c = call(10, 'a');
    s.appendCall({ ...c, request: { ...(c.request as object), headers: { Authorization: 'Bearer sk-1' }, api_key: 'sk-2' }, response: { 'x-api-key': 'sk-3', ok: 1 } });
    const [back] = readCalls(s.dir);
    expect(back.response).toEqual({ ok: 1 });
    expect(JSON.stringify(back.request)).not.toMatch(/sk-[123]/);
    expect(fs.readFileSync(path.join(s.dir, 'calls.jsonl'), 'utf8')).not.toMatch(/sk-[123]/);
  });

  it('a write that fails (a full disk, a file held by another program) loses no long text for the calls after it', () => {
    const s = RunStore.create(root, cfg());
    const append = fs.appendFileSync;
    vi.spyOn(fs, 'appendFileSync').mockImplementationOnce(() => { throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' }); });
    expect(() => s.appendCall(call(10, 'a'))).toThrow(/EBUSY/);
    vi.mocked(fs.appendFileSync).mockImplementation(append);
    const b = call(20, 'b');
    const c = call(30, 'c');
    s.appendCall(b);
    s.appendCall(c);
    expect(readCalls(s.dir)).toEqual([b, c]);
  });

  it('a write cut off halfway leaves the next one whole', () => {
    const s = RunStore.create(root, cfg());
    s.appendCall(call(10, 'a'));
    const append = fs.appendFileSync;
    vi.spyOn(fs, 'appendFileSync').mockImplementationOnce((file, text) => {
      append(file, String(text).slice(0, 40));               // part of the line reached the disk, then the disk filled up
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    });
    expect(() => s.appendCall(call(20, 'x'.repeat(300)))).toThrow(/ENOSPC/);
    vi.mocked(fs.appendFileSync).mockImplementation(append);
    const c = call(30, 'x'.repeat(300));
    s.appendCall(c);
    expect(readCalls(s.dir)).toEqual([call(10, 'a'), c]);
  });
});

describe('a request\'s messages (review I5): each written once, however many later requests send it again', () => {
  const said = (i: number, role: 'user' | 'assistant') => ({ role, content: `${role} turn ${i}: ${'words '.repeat(60)}` });
  /** The window after `n` turns: every turn so far, then the new observation, as a rolling window sends it. */
  const window = (n: number) => [{ role: 'system', content: SYSTEM }, ...Array.from({ length: n }, (_, i) => [said(i, 'user'), said(i, 'assistant')]).flat(), said(n, 'user')];
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');

  it('writes a growing window as what it adds, and gives every request back whole', () => {
    const s = RunStore.create(root, cfg());
    const sent = Array.from({ length: 16 }, (_, n) => ({ ...call(10 * n, ''), request: { model: 'm', messages: window(n) } }));
    for (const c of sent) s.appendCall(c);
    expect(readCalls(s.dir)).toEqual(sent);
    const text = fs.readFileSync(path.join(s.dir, 'calls.jsonl'), 'utf8');
    // The first turn is sent 15 times but named twice: its own blob line, and the one list line that adds it.
    expect(text.split(sha(said(0, 'user').content))).toHaveLength(3);
    for (const l of lines(s.dir).filter((x) => x.kind === 'call')) expect(JSON.stringify(l.request).length).toBeLessThan(200);
  });

  it('shares what a window keeps even when an earlier message changes shape (Anthropic moves its cache mark)', () => {
    const marked = (msgs: { role: string; content: string }[]) => msgs.map((m, i) => (i === msgs.length - 2 ? { role: m.role, content: [{ type: 'text', text: m.content, cache_control: { type: 'ephemeral' } }] } : m));
    const s = RunStore.create(root, cfg());
    const sent = Array.from({ length: 12 }, (_, n) => ({ ...call(10 * n, ''), provider: 'anthropic' as const, request: { model: 'm', system: [{ type: 'text', text: SYSTEM }], messages: marked(window(n).slice(1)) } }));
    for (const c of sent) s.appendCall(c);
    expect(readCalls(s.dir)).toEqual(sent);
    const listLines = lines(s.dir).filter((l) => l.kind === 'blob' && 'list' in l) as { list: { keep: number; add: unknown[] } }[];
    expect(listLines).toHaveLength(12);
    // Each adds the turn whose mark moved off it, the new turn, and the new observation: never the window again.
    expect(listLines.slice(2).map((l) => [l.list.keep > 0, l.list.add.length])).toEqual(Array(10).fill([true, 4]));
  });

  it('keeps each agent\'s window apart, and starts afresh after a reopen', () => {
    const s = RunStore.create(root, cfg());
    const of = (agentId: string, n: number) => ({ ...call(10 * n, ''), agentId, request: { model: 'm', messages: window(n) } });
    const sent = [of('agent-1', 0), of('agent-2', 0), of('agent-1', 1), of('agent-2', 1), of('agent-1', 2)];
    for (const c of sent) s.appendCall(c);
    const again = RunStore.open(s.dir);
    const more = [of('agent-1', 3), of('agent-2', 2)];
    for (const c of more) again.appendCall(c);
    expect(readCalls(s.dir)).toEqual([...sent, ...more]);
  });

  it('after a failed write, the next request is still written in full where it needs to be', () => {
    const s = RunStore.create(root, cfg());
    const sent = Array.from({ length: 5 }, (_, n) => ({ ...call(10 * n, ''), request: { model: 'm', messages: window(n) } }));
    s.appendCall(sent[0]);
    s.appendCall(sent[1]);
    const append = fs.appendFileSync;
    vi.spyOn(fs, 'appendFileSync').mockImplementationOnce(() => { throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); });
    expect(() => s.appendCall(sent[2])).toThrow();
    vi.mocked(fs.appendFileSync).mockImplementation(append);
    s.appendCall(sent[3]);
    s.appendCall(sent[4]);
    expect(readCalls(s.dir)).toEqual([sent[0], sent[1], sent[3], sent[4]]);
  });
});

describe('the blobs a session remembers (final review M4)', () => {
  it('are capped: the oldest is forgotten and written again when it comes back, and every call still reads back as recorded', async () => {
    const { CallPacker, CALLS_FILE } = await import('./calls');
    const packer = new CallPacker(4);
    const dir = fs.mkdtempSync(path.join(root, 'cap-'));
    const written: string[] = [];
    const send = (c: ReturnType<typeof call>) => {
      const { lines: out, commit } = packer.pack(c);
      written.push(...out);
      commit();
      return out.filter((l) => l.startsWith('{"kind":"blob"')).length;
    };
    const calls = [call(1, 'a'.repeat(500)), call(2, 'b'.repeat(500)), call(3, 'c'.repeat(500)), call(4, 'd'.repeat(500))];
    for (const c of calls) send(c);
    const again = call(5, 'a'.repeat(500));
    expect(send(again)).toBeGreaterThan(0);                 // its text was forgotten, so it is written again
    expect(send(call(6, 'a'.repeat(500)))).toBe(0);         // and remembered once more
    fs.writeFileSync(path.join(dir, CALLS_FILE), written.join('\n') + '\n');
    expect(readCalls(dir)).toEqual([...calls, again, call(6, 'a'.repeat(500))]);
  });
});
