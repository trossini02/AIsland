import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeProvider } from '../agents/providers/fake';
import { ALL_ILLEGAL, classicWorld, defaultAgent, defaultRunConfig, type RunConfig } from '../shared/config';
import type { RunEventBody } from '../shared/events';
import { exportForAnalysis } from './export';
import { LIMIT_REACHED, runInterviews, type InterviewSubject, type InterviewWorld } from './interview';
import { RunStore } from './store';

/**
 * R-I15 (research audit): when the spending limit is reached during the memory check, which scores go missing must not
 * depend on which agent's model answered first, and each missing one says why.
 */
const run = (): RunConfig => ({
  ...defaultRunConfig(classicWorld(1)), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
  interview: { atEnd: true, custom: [] },
});
const world = (): InterviewWorld => ({
  t: 400, cfg: { money: false, law: { enforcement: 'laws_only', officer: null, illegal: { ...ALL_ILLEGAL } } },
  agents: new Map([['agent-1', { id: 'agent-1', name: 'Red', coins: 0 }], ['agent-2', { id: 'agent-2', name: 'Blue', coins: 0 }]]),
} as unknown as InterviewWorld);
const subject = (cfg: RunConfig, i: 0 | 1, provider: FakeProvider): InterviewSubject => ({
  agent: cfg.agents[i], provider, system: `You are ${cfg.agents[i].name}. You have a body in a simulated 3D world.`,
  next: [{ role: 'user', content: `obs of ${cfg.agents[i].name}` }], notebook: '',
});

/** The memory check of two agents, each call costing $0.30 under a $0.50 limit; `slow`'s model takes 30 ms a reply, the other none. */
async function check(slow: 0 | 1): Promise<string[]> {
  const cfg = run();
  let spent = 0;
  const p = [0, 1].map((i) => new FakeProvider({ costUsd: 0.3, ...(i === slow ? { delayMs: 30 } : {}) }));
  const logged: RunEventBody[] = [];
  await runInterviews([subject(cfg, 0, p[0]), subject(cfg, 1, p[1])], {
    run: cfg, events: [], world: world(), sleep: async () => {},
    overLimit: () => spent >= 0.5, onCost: (usd) => { spent += usd; }, log: (e) => logged.push(e),
  });
  return logged.flatMap((e) => (e.type === 'interview' ? [`${e.agentId} ${e.condition}: ${e.error ?? 'answered'}`] : []));
}

describe('the memory check at the spending limit (R-I15)', () => {
  it('asks every agent the same conditions, whoever answers first, and logs them in the same order', async () => {
    const redSlow = await check(0);
    const blueSlow = await check(1);
    expect(redSlow).toEqual(blueSlow);
    expect(redSlow).toEqual([
      'agent-1 full: answered', 'agent-2 full: answered',
      `agent-1 notebook: ${LIMIT_REACHED}`, `agent-2 notebook: ${LIMIT_REACHED}`,
      `agent-1 none: ${LIMIT_REACHED}`, `agent-2 none: ${LIMIT_REACHED}`,
    ]);
  });
});

describe('agents.csv says whether each memory check is complete, and why not (R-I15)', () => {
  let root: string;
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-limit-')); });
  afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

  it('complete with all three answered, else the conditions with no answer and why; empty with no memory check', () => {
    const cfg: RunConfig = { ...run(), agents: [...run().agents, defaultAgent(2, 'fake', 'fake')] };
    const store = RunStore.create(root, cfg);
    const asked = (agentId: 'agent-1' | 'agent-2', condition: 'full' | 'notebook' | 'none', error: string | null) => ({
      t: 60, type: 'interview' as const, agentId, condition, asked: [], answers: error ? null : {}, marks: {}, costUsd: 0, error,
    });
    for (const c of ['full', 'notebook', 'none'] as const) store.append(asked('agent-1', c, null));
    store.append(asked('agent-2', 'full', null));
    store.append(asked('agent-2', 'notebook', LIMIT_REACHED));
    store.append(asked('agent-2', 'none', LIMIT_REACHED));
    store.flush();
    store.updateMeta({ status: 'stopped', simSeconds: 60 });
    const out = path.join(root, 'out');
    exportForAnalysis([store], out);
    const text = fs.readFileSync(path.join(out, 'agents.csv'), 'utf8').slice(1).split('\r\n');
    const head = text[0].split(',');
    const col = (row: number, name: string): string => text[row].split(',')[head.indexOf(name)];
    expect([1, 2, 3].map((r) => col(r, 'memory_check_complete'))).toEqual(['true', 'false', '']);
    expect([1, 2, 3].map((r) => col(r, 'memory_check_missing'))).toEqual(['', `notebook: ${LIMIT_REACHED}; none: ${LIMIT_REACHED}`, '']);
  });
});
