import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as memory from '../agents/memory';
import { FakeProvider } from '../agents/providers/fake';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { RunController, runFor, type Driver } from './controller';
import { RunStore } from './store';

// H1 (Task 4.3's review): the query a turn's memories are recalled by is the observation without PEOPLE, which names every
// other agent each turn; the observation the agent is sent keeps PEOPLE.
vi.mock('../agents/memory', async (original) => {
  const real = await original<typeof memory>();
  return { ...real, recall: vi.fn(real.recall) };
});

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-recall-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
const LOOK = JSON.stringify({ thought: 't', actions: [{ tool: 'look_around', args: {} }] });

describe('the recall query (Task 4.3, H1)', () => {
  it('is the observation without its PEOPLE section, which the agent is still sent', async () => {
    const w = fullWorld(1);
    const cfg: RunConfig = {
      ...defaultRunConfig({ ...w, smarter: { on: true, dayPlans: false, thinkBack: false, remember: true } }),
      agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
      dayLengthMinutes: 30, paceSeconds: 10, spendingLimitUsd: null, interview: { atEnd: false, custom: [] },
    };
    const store = RunStore.create(root, cfg);
    const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider({ script: [LOOK] }) });
    const recall = vi.mocked(memory.recall);
    recall.mockClear();
    c.start();
    await runFor(c, 60);
    c.pause('user');
    store.flush();
    const sent = store.readEvents(['decision']).filter((e): e is Extract<RunEvent, { type: 'decision' }> => e.type === 'decision');
    expect(recall.mock.calls.length).toBeGreaterThan(2);
    for (const [, query] of recall.mock.calls) expect(query).not.toMatch(/^PEOPLE:$/m);
    const remembered = sent.filter((d) => d.observation.includes('\nYOU REMEMBER:\n'));
    expect(remembered.length).toBeGreaterThan(0);
    for (const d of remembered) expect(d.observation).toMatch(/^PEOPLE:$/m);
  });
});
