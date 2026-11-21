import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { CallLine } from '../shared/calls';
import { exportForAnalysis } from './export';
import { PROVENANCE_FILE } from './provenance';
import { RunStore } from './store';

/**
 * Review I5: a run made before the sampling records (app 0.1.0: no `sampling` in its provenance.json) gets the new columns
 * from what its calls really sent, where calls.jsonl has them, and empty otherwise; never today's rules.
 */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-oldrun-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const call = (maxTokens: number): Extract<CallLine, { kind: 'call' }> => ({
  kind: 'call', t: 10, agentId: 'agent-1', purpose: 'decision', life: 1, attempt: 1, repair: 0, retry: 0,
  startedAt: '2026-11-19T10:00:00.000Z', endedAt: '2026-11-19T10:00:01.000Z', latencyMs: 1000, provider: 'openrouter', model: 'anthropic/claude-opus-5.5',
  servedModel: null, upstreamProvider: null, responseId: null, finishReason: 'stop',
  sampling: { temperature: 'provider default', topP: 'provider default', topK: 'provider default', seed: 'provider default', maxTokens },
  usage: null, costUsd: null, format: 'schema', text: '{}', parseError: null, reasoning: null, refusal: null, error: null, errorKind: null, retryable: null,
  request: {}, requestForm: 'wire', httpRequests: 1, response: null,
});

/** A run as app 0.1.0 left it: provenance.json without its sampling records, and calls.jsonl with what it sent (if any). */
function oldRun(name: string, calls: number[]): RunStore {
  const cfg: RunConfig = { ...defaultRunConfig(fullWorld(1)), name, agents: [defaultAgent(0, 'openrouter', 'anthropic/claude-opus-5.5')] };
  const store = RunStore.create(root, cfg);
  const file = path.join(store.dir, PROVENANCE_FILE);
  const { sampling: _new, runSeed: _seed, ...was } = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify(was));
  for (const m of calls) store.appendCall(call(m));
  store.updateMeta({ status: 'stopped', simSeconds: 60 });
  return store;
}

const rowOf = (file: string): Record<string, string> => {
  const [head, row] = fs.readFileSync(file, 'utf8').slice(1).split('\r\n');
  const cells = row.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"'));
  return Object.fromEntries(head.split(',').map((h, i) => [h, cells[i]]));
};

describe('the new columns of a run made before them (review I5)', () => {
  it('come from its calls: the reply limit and settings it really sent; what its calls can\'t say is empty', () => {
    const out = path.join(root, 'out');
    exportForAnalysis([oldRun('Old with calls', [600, 600])], out);
    const agent = rowOf(path.join(out, 'agents.csv'));
    expect(agent).toMatchObject({ max_output_tokens: '600', sampling_sent: '{}', sampling_notes: '', thinking_effective: '', thinking_note: '' });
    // Housekeeping N2: app 0.1.0 always ran the answer-format trial (it couldn't be switched off), so its runs say so.
    expect(rowOf(path.join(out, 'runs.csv')).format_trial).toBe('true');
  });

  it('are empty without calls (a run from before format 2)', () => {
    const out = path.join(root, 'out2');
    exportForAnalysis([oldRun('Old without calls', [])], out);
    expect(rowOf(path.join(out, 'agents.csv'))).toMatchObject({ max_output_tokens: '', sampling_sent: '', thinking_effective: '' });
  });

  it('format_trial is empty for a run with no provenance at all (format 1: it may predate the trial)', () => {
    const store = oldRun('Format 1', []);
    fs.rmSync(path.join(store.dir, PROVENANCE_FILE));
    const out = path.join(root, 'out4');
    exportForAnalysis([RunStore.open(store.dir)], out);
    expect(rowOf(path.join(out, 'runs.csv')).format_trial).toBe('');
  });

  it('a run made now says what it planned, and that a model that can\'t switch thinking off ran at its lowest (review I2)', () => {
    const cfg: RunConfig = { ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'openrouter', 'anthropic/claude-opus-5.5')] };
    const store = RunStore.create(root, cfg);
    store.updateMeta({ status: 'stopped', simSeconds: 60 });
    const out = path.join(root, 'out3');
    exportForAnalysis([store], out);
    // Housekeeping N3: the level and the reason in two columns, so a filter on thinking_effective == 'low' finds it.
    expect(rowOf(path.join(out, 'agents.csv'))).toMatchObject({ max_output_tokens: '1624', thinking_effective: 'low', thinking_note: 'off not supported' });
    expect(rowOf(path.join(out, 'runs.csv')).format_trial).toBe('true');
  });
});

// Group 1 housekeeping N5: Ollama reports no thinking tokens, but its reply's thinking text is kept (calls.csv
// reasoning), so with thinking off an Ollama agent's thought_while_off says whether any decision call came with some.
describe('thought_while_off for an Ollama agent', () => {
  const ollamaRun = (name: string, reasoning: (string | null)[], text = '{}'): RunStore => {
    const cfg: RunConfig = { ...defaultRunConfig(fullWorld(1)), name, agents: [defaultAgent(0, 'ollama', 'qwen3:8b')] };
    const store = RunStore.create(root, cfg);
    for (const r of reasoning) store.appendCall({ ...call(600), provider: 'ollama', model: 'qwen3:8b', reasoning: r, text });
    store.updateMeta({ status: 'stopped', simSeconds: 60 });
    return store;
  };
  const thoughtWhileOffOf = (out: string): string[] => {
    const lines = fs.readFileSync(path.join(out, 'agents.csv'), 'utf8').slice(1).split('\r\n').filter(Boolean);
    const cells = (l: string) => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, ''));
    const col = cells(lines[0]).indexOf('thought_while_off');
    return lines.slice(1).map((l) => cells(l)[col]);
  };
  it('is true when a decision call came back with thinking text, false when none did, empty with no calls', () => {
    const out = path.join(root, 'ollama');
    exportForAnalysis([ollamaRun('Thought', [null, 'Let me think.']), ollamaRun('Quiet', [null, '']), ollamaRun('None', [])], out);
    expect(thoughtWhileOffOf(out)).toEqual(['true', 'false', '']);
  });

  // Re-check R2: a model that takes no think setting may write its thinking inside the reply as <think>...</think>
  // (the decision reader strips it, decision.ts); calls.csv text keeps it, so that counts too. An empty block, as some
  // models write with thinking off, is no thinking; an unclosed one runs to the end, as the decision reader reads it.
  it('also counts a <think> block with something in it inside the reply text, not an empty one', () => {
    const out = path.join(root, 'ollama-think');
    exportForAnalysis([
      ollamaRun('Inline', [null], '<think>\nThe well is closer.\n</think>\n{"action":"go_to"}'),
      ollamaRun('Unclosed', [null], '<THINK>I should eat first'),
      ollamaRun('Empty block', [null, ''], '<think>\n\n</think>\n\n{"action":"go_to"}'),
    ], out);
    expect(thoughtWhileOffOf(out)).toEqual(['true', 'true', 'false']);
  });
});
