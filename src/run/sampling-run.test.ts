import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import { PROVIDER_DEFAULTS } from '../shared/sampling';
import { readCalls } from './calls';
import { RunController, runFor, type Driver } from './controller';
import { exportForAnalysis } from './export';
import { readProvenance } from './provenance';
import { RunStore } from './store';

/**
 * R-C1 (research audit): a run's sampling settings reach every call that can take them, and the run says what was asked,
 * sent and not sent (and why) in its provenance, its calls and its tables.
 */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-sampling-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const research = {
  sampling: { ...PROVIDER_DEFAULTS, temperature: 0.2, seed: 99, maxReplyTokens: 800 }, agents: { 'agent-2': { ...PROVIDER_DEFAULTS, seed: 5 } },
  shuffleSlots: false, formatTrial: true,
};

async function run(patch: Partial<RunConfig>): Promise<RunStore> {
  const w = fullWorld(1);
  const cfg: RunConfig = {
    ...defaultRunConfig({ ...w, vitals: { ...w.vitals, sleep: false } }), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
    dayLengthMinutes: 30, spendingLimitUsd: null, interview: { atEnd: false, custom: [] }, ...patch,
  };
  const store = RunStore.create(root, cfg);
  const c = new RunController(store.config, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider() });
  c.start();
  await runFor(c, 30, 60_000);
  await c.stop();
  return store;
}

/** A CSV's rows, by header (no field of these has a comma, quote or line break but the JSON ones, which are quoted). */
function rows(file: string): Record<string, string>[] {
  const text = fs.readFileSync(file, 'utf8').slice(1);
  const parse = (line: string): string[] => {
    const out: string[] = [];
    let f = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"') { if (line[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ',') { out.push(f); f = ''; }
      else f += c;
    }
    out.push(f);
    return out;
  };
  const [head, ...body] = text.split('\r\n').filter((l) => l !== '').map(parse);
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

describe('a run with sampling settings (R-C1)', () => {
  it('sends each agent its own settings, and records what was sent and what was not, in every call', { timeout: 60_000 }, async () => {
    const store = await run({ research });
    const calls = readCalls(store.dir).filter((c) => c.purpose === 'decision');
    const of = (id: string) => calls.filter((c) => c.agentId === id);
    expect(of('agent-1').length).toBeGreaterThan(0);
    for (const c of of('agent-1')) {
      expect(c.sampling).toMatchObject({ seed: 99, temperature: 'provider default', maxTokens: 800 });
      expect(c.sampling.notes).toEqual([expect.objectContaining({ setting: 'temperature', asked: 0.2, applied: false })]);
    }
    for (const c of of('agent-2')) expect(c.sampling).toMatchObject({ seed: 5, maxTokens: 600 });
    expect(of('agent-2')[0].sampling.notes).toBeUndefined();
  });

  it('keeps the plan in provenance.json and in the tables: what was asked, what decisions send, and the notes', { timeout: 60_000 }, async () => {
    const store = await run({ research });
    expect(readProvenance(store.dir)?.sampling?.['agent-1']).toEqual({
      asked: research.sampling, sent: { seed: 99 }, maxOutputTokens: 800,
      notes: [expect.objectContaining({ setting: 'temperature', applied: false })],
    });
    const out = path.join(root, 'out');
    exportForAnalysis([store], out);
    const [r] = rows(path.join(out, 'runs.csv'));
    expect(r).toMatchObject({ temperature: '0.2', top_p: '', model_seed: '99', max_reply_tokens: '800' });
    const agents = rows(path.join(out, 'agents.csv'));
    expect(agents[0]).toMatchObject({ temperature: '0.2', model_seed: '99', max_output_tokens: '800', sampling_sent: '{"seed":99}' });
    expect(agents[0].sampling_notes).toMatch(/^temperature 0.2 not sent: The Demo model is scripted/);
    expect(agents[1]).toMatchObject({ temperature: '', model_seed: '5', max_output_tokens: '600', sampling_sent: '{"seed":5}', sampling_notes: '' });
    const calls = rows(path.join(out, 'calls.csv')).filter((c) => c.agent_id === 'agent-1');
    expect(calls[0]).toMatchObject({ seed: '99', temperature: 'provider default', max_tokens: '800' });
    expect(calls[0].sampling_notes).toMatch(/^temperature 0.2 not sent/);
  });

  it('a run without them sends nothing extra and says provider default, as before', { timeout: 60_000 }, async () => {
    const store = await run({});
    expect(store.config).not.toHaveProperty('research');
    for (const c of readCalls(store.dir)) expect(c.sampling).toEqual({ temperature: 'provider default', topP: 'provider default', topK: 'provider default', seed: 'provider default', maxTokens: c.sampling.maxTokens });
    const out = path.join(root, 'out');
    exportForAnalysis([store], out);
    expect(rows(path.join(out, 'runs.csv'))[0]).toMatchObject({ temperature: '', top_p: '', model_seed: '', max_reply_tokens: '' });
    expect(rows(path.join(out, 'agents.csv'))[0]).toMatchObject({ sampling_sent: '{}', sampling_notes: '', max_output_tokens: '600' });
  });
});

// R-I2 (research audit): the thinking each agent really ran at, and whether it thought though the run said off.
describe('agents.csv says how each agent thought (R-I2)', () => {
  it('thinking_effective is Low for a model that can\'t switch it off; thought_while_off flags thinking tokens under Off', () => {
    const w = fullWorld(1);
    const cfg: RunConfig = { ...defaultRunConfig(w), agents: [defaultAgent(0, 'anthropic', 'claude-opus-5-5'), defaultAgent(1, 'openrouter', 'qwen/qwen3-32b')] };
    const store = RunStore.create(root, cfg);
    const thought = (agentId: 'agent-1' | 'agent-2', reasoningTokens: number) => ({
      t: 10, type: 'decision' as const, agentId, life: 1, observation: '', raw: '', decision: { thought: 'hm', mood: null, actions: [] }, error: null,
      usage: { inputTokens: 1, cachedInputTokens: 0, outputTokens: 5, reasoningTokens }, costUsd: 0, latencyMs: 1, attempts: 1, skipped: false,
    });
    store.append(thought('agent-1', 0));
    store.append(thought('agent-2', 40));
    store.flush();
    store.updateMeta({ status: 'stopped', simSeconds: 60 });
    const out = path.join(root, 'out');
    exportForAnalysis([store], out);
    const agents = rows(path.join(out, 'agents.csv'));
    // Anthropic reports no thinking tokens, so its "false" would say nothing: empty (review).
    expect(agents.map((a) => [a.thinking_effective, a.thinking_note, a.thought_while_off, a.max_output_tokens])).toEqual([['low', 'off not supported', '', '1624'], ['off', '', 'true', '600']]);
    expect(agents[0].sampling_notes).toMatch(/^thinking off not applied: This model can't switch thinking off/);
  });
});

// R-I9 (research audit): the slot shuffle is recorded: runs.csv says the run shuffled, agents.csv where each model came from,
// and the report says it beside the agent.
describe('a shuffled run says so (R-I9)', () => {
  it('runs.csv slots_shuffled, agents.csv model_from_slot, and the report\'s note', async () => {
    const { shuffledSlots } = await import('../shared/slots');
    const { computeReport } = await import('./report');
    const base: RunConfig = {
      ...defaultRunConfig(fullWorld(9)), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake-villager'), defaultAgent(2, 'fake', 'fake-market')],
      research: { sampling: PROVIDER_DEFAULTS, agents: {}, shuffleSlots: true, formatTrial: true },
    };
    const cfg = shuffledSlots(base);
    const store = RunStore.create(root, cfg);
    store.updateMeta({ status: 'stopped', simSeconds: 10 });
    const out = path.join(root, 'out');
    exportForAnalysis([store], out);
    expect(rows(path.join(out, 'runs.csv'))[0].slots_shuffled).toBe('true');
    const agents = rows(path.join(out, 'agents.csv'));
    expect(agents.map((a) => a.model_from_slot)).toEqual(cfg.agents.map((a) => cfg.research!.slots![a.id]));
    const report = computeReport(store.meta, cfg, []);
    const moved = cfg.agents.findIndex((a) => cfg.research!.slots![a.id] !== a.id);
    expect(report.agents[moved].researchNote).toMatch(/Its model was set up in .+'s slot; the slots were shuffled from the run seed\./);
  });
});
