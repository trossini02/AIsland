import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import type { CompletionRequest, CompletionResult, Provider } from '../agents/providers/types';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { PROVIDER_DEFAULTS } from '../shared/sampling';
import { RunController, runFor, type Driver } from './controller';
import { readProvenance } from './provenance';
import { RunStore } from './store';
import { refusalText } from './samplingRecord';
import { THINK_NONE, THINK_REFUSED } from '../agents/providers/ollama';

/**
 * Review I3 (research audit R-C1): a setting a provider refuses during the run is said where the run's settings are read,
 * not only on its calls: one `sampling_refused` event (when, which agent, which setting, the provider's words), and the
 * run's provenance.json.
 */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-refused-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const WORDS = "Refused by the provider: Unsupported value: 'temperature' does not support 0.4 with this model.";

/** A stand-in OpenAI model that answers as the Demo explorer and, from its third call, says temperature was refused. */
function refusing(): Provider {
  const inner = new FakeProvider();
  let n = 0;
  return {
    id: 'openai', listModels: async () => [],
    async complete(req: CompletionRequest): Promise<CompletionResult> {
      const r = await inner.complete(req);
      const late = ++n >= 3;
      const sampling = { temperature: late ? 'provider default' as const : 0.4, topP: 'provider default' as const, topK: 'provider default' as const, seed: 'provider default' as const, maxTokens: 600 };
      return {
        ...r, call: {
          request: {}, response: null, httpRequests: 1, servedModel: null, upstreamProvider: null, responseId: null, finishReason: 'stop', reasoning: null,
          refusal: null, sampling, ...(late ? { notes: [{ setting: 'temperature', asked: 0.4, applied: false, reason: WORDS, refused: true }] } : {}),
        },
      };
    },
  };
}

describe('a setting refused during the run (review I3)', () => {
  it('is one sampling_refused event per agent and setting, and is kept in provenance.json', { timeout: 60_000 }, async () => {
    const w = fullWorld(1);
    const cfg: RunConfig = {
      ...defaultRunConfig({ ...w, vitals: { ...w.vitals, sleep: false } }), agents: [defaultAgent(0, 'openai', 'gpt-4.1')],
      spendingLimitUsd: null, interview: { atEnd: false, custom: [] },
      research: { sampling: { ...PROVIDER_DEFAULTS, temperature: 0.4 }, agents: {}, shuffleSlots: false, formatTrial: true },
    };
    const store = RunStore.create(root, cfg);
    const c = new RunController(store.config, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => refusing() });
    c.start();
    await runFor(c, 60, 60_000);
    await c.stop();
    const refused = store.readEvents().filter((e): e is Extract<RunEvent, { type: 'sampling_refused' }> => e.type === 'sampling_refused');
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ agentId: 'agent-1', setting: 'temperature', asked: 0.4, reason: WORDS });
    expect(readProvenance(store.dir)?.sampling?.['agent-1'].refused).toEqual([{ setting: 'temperature', asked: 0.4, reason: WORDS, t: refused[0].t }]);
  });
});

describe('agents.csv and the report say it too (review I3)', () => {
  it('sampling_sent leaves the refused setting out, sampling_notes and the report say from when and why', async () => {
    const { exportForAnalysis } = await import('./export');
    const { computeReport } = await import('./report');
    const cfg: RunConfig = {
      ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'openai', 'gpt-4.1')], dayLengthMinutes: 60,
      research: { sampling: { ...PROVIDER_DEFAULTS, temperature: 0.4, seed: 3 }, agents: {}, shuffleSlots: false, formatTrial: true },
    };
    const store = RunStore.create(root, cfg);
    store.append({ t: 720, type: 'sampling_refused', agentId: 'agent-1', setting: 'temperature', asked: 0.4, reason: WORDS });
    store.flush();
    store.updateMeta({ status: 'stopped', simSeconds: 900 });
    const out = path.join(root, 'out');
    exportForAnalysis([store], out);
    const text = fs.readFileSync(path.join(out, 'agents.csv'), 'utf8');
    expect(text).toContain('"{""seed"":3}"');
    expect(text).toMatch(/temperature 0\.4 refused from Day 1, \d\d:\d\d: Refused by the provider: Unsupported value/);
    const note = computeReport(store.meta, cfg, store.readEvents()).agents[0].researchNote;
    expect(note).toMatch(/temperature 0\.4 refused from Day 1, \d\d:\d\d: Refused by the provider/);
  });
});

// Group 1 housekeeping N1: an Ollama model that takes no think setting, in a run with thinking off, never "refused" to stop
// thinking: it just has no such setting (most such models don't think). Its line says so, not "thinking off refused".
describe('a model that takes no think setting, with thinking off', () => {
  it('reads "no think setting", never "thinking off refused"', () => {
    const r = { setting: 'thinking' as const, asked: 'off', reason: THINK_NONE, t: 0 };
    expect(refusalText(r, 30)).toBe(`no think setting from Day 1, 08:00: ${THINK_NONE}`);
    expect(refusalText({ ...r, asked: 'low', reason: THINK_REFUSED }, 30)).toBe(`thinking low refused from Day 1, 08:00: ${THINK_REFUSED}`);
  });
});
