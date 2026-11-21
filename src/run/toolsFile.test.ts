import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decisionSchema } from '../agents/decision';
import { FakeProvider } from '../agents/providers/fake';
import { systemPromptFor } from '../agents/prompt';
import { bigWorld, defaultAgent, defaultRunConfig, type RunConfig } from '../shared/config';
import { toolsFor } from '../sim/tools';
import { RunController, type Driver } from './controller';
import { readProvenance } from './provenance';
import { RunStore } from './store';
import { TOOLS_FILE, type ToolsFile } from './toolsFile';

/**
 * Line A1: tools.json keeps, for each agent, the tools exactly as its model is given them: each tool's line of the
 * manual in its system prompt (its name, arguments and description), its arguments as the answer schema holds them, and
 * the whole answer schema. AIsland sends no API tools: the manual and the schema are what the model gets.
 */
let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-tools-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const manualDriver = (): Driver => ({ start() {}, stop() {} });
function config(): RunConfig {
  const cfg: RunConfig = { ...defaultRunConfig(bigWorld(1)), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')], spendingLimitUsd: null };
  cfg.agents[0] = { ...cfg.agents[0], powers: ['read_mind'] };          // the agents' tools differ
  return cfg;
}
const start = (cfg: RunConfig, store: RunStore, snapshot = null as ReturnType<RunStore['latestSnapshot']>) => {
  const c = new RunController(cfg, { store, snapshot, driver: manualDriver(), sleep: async () => {}, providerFor: () => new FakeProvider() });
  c.start();
  return c;
};
const read = (dir: string): ToolsFile => JSON.parse(fs.readFileSync(path.join(dir, TOOLS_FILE), 'utf8')) as ToolsFile;

describe('tools.json', () => {
  it('holds each agent\'s tools as its prompt describes them, and its answer schema', { timeout: 60_000 }, () => {
    const cfg = config();
    const store = RunStore.create(root, cfg);
    start(cfg, store);
    const file = read(store.dir);
    expect(file.versions).toHaveLength(1);
    const agents = file.versions[0].agents;
    for (const a of cfg.agents) {
      const tools = toolsFor(cfg, a.id);
      const prompt = systemPromptFor(cfg, a, tools);
      expect(agents[a.id].tools.map((t) => t.name)).toEqual(tools.map((t) => t.name));
      for (const t of agents[a.id].tools) expect(prompt).toContain(t.manualLine);
      expect(agents[a.id].answerSchema).toEqual(decisionSchema(tools, cfg.askMood));
    }
    expect(agents['agent-1'].tools.some((t) => t.name === 'read_mind')).toBe(true);
    expect(agents['agent-2'].tools.some((t) => t.name === 'read_mind')).toBe(false);
  });

  it('is kept as it was on a resume with the same tools, and the start and the resume are noted in provenance.json', { timeout: 60_000 }, () => {
    const cfg = config();
    const store = RunStore.create(root, cfg);
    start(cfg, store).pause('user');
    const again = RunStore.open(store.dir);
    start(again.config, again, again.latestSnapshot());
    expect(read(store.dir).versions).toHaveLength(1);
    expect(readProvenance(store.dir)!.sessions.map((s) => s.kind)).toEqual(['start', 'resume']);
  });
});
