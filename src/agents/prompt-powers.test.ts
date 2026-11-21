import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RunController, runFor, type Driver } from '../run/controller';
import { RunStore } from '../run/store';
import { SMARTER_OFF, defaultAgent, defaultRunConfig, fullWorld, normalizeRunConfig, type AgentId, type PowerKind, type RunConfig } from '../shared/config';
import { toolsFor } from '../sim/tools';
import { decisionSchema } from './decision';
import { cachedInputPerDecision } from './pricing';
import { needsOn } from '../sim/needs';
import { NEEDS_TEXT, POWERS_TEXT, homeFor, lawFor, systemPrompt, systemPromptFor } from './prompt';
import { FakeProvider } from './providers/fake';
import type { CompletionRequest } from './providers/types';

// Task 7.6: superpowers make each agent's tools, schema and system prompt its own (Stage 7 Review Focus 3).

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-prompt-powers-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const POWERS: PowerKind[] = ['read_mind', 'shoot_fire', 'sway_mood'];

/**
 * A 2-agent Full run (the law paragraphs apply); `powers` per agent. Smarter agents off (on in every preset since Task 4.7):
 * with it on, plan_day's own activity list names Superpowers for an agent with powers, a line these tests don't strip.
 */
function config(powers: Partial<Record<AgentId, PowerKind[]>> = {}, toolsOff: string[] = []): RunConfig {
  return {
    ...defaultRunConfig({ ...fullWorld(1), toolsOff, smarter: { ...SMARTER_OFF } }),
    agents: ([0, 1] as const).map((i) => { const a = defaultAgent(i, 'fake', 'fake'); return { ...a, powers: powers[a.id] ?? [] }; }),
    spendingLimitUsd: null,
  };
}
const names = (cfg: RunConfig, id?: AgentId): string[] => toolsFor(cfg, id).map((t) => t.name);
/** The prompt the run gives the agent, built the old way from a tool list (what it was before Task 7.6). */
const promptWith = (cfg: RunConfig, id: AgentId, tools = toolsFor(cfg)): string => {
  const a = cfg.agents.find((x) => x.id === id)!;
  return systemPrompt({
    name: a.name, tools, askMood: cfg.askMood, personalPrompt: a.prompt, island: cfg.world.island, paceSeconds: cfg.paceSeconds, law: lawFor(cfg, a.id), home: homeFor(cfg, a.id),
    needs: needsOn(cfg),                                    // the run's Company and Fun paragraph (Task 4.10), as the run sends it
  });
};
const own = (cfg: RunConfig, id: AgentId): string => systemPromptFor(cfg, cfg.agents.find((a) => a.id === id)!, toolsFor(cfg, id));

describe('per-agent tool lists', () => {
  it('Blue with read_mind has it; Red and the shared list do not', () => {
    const cfg = config({ 'agent-2': ['read_mind'] });
    expect(names(cfg, 'agent-2')).toContain('read_mind');
    expect(names(cfg, 'agent-1')).not.toContain('read_mind');
    expect(names(cfg)).not.toContain('read_mind');
    expect(names(cfg, 'agent-2')).toEqual([...names(cfg), 'read_mind'].sort());
    expect(names(cfg, 'agent-1')).toEqual(names(cfg));
  });

  it('a power switched off for the run is gone even for an agent that has it (Ruling HB)', () => {
    const cfg = config({ 'agent-2': POWERS }, ['read_mind']);
    expect(names(cfg, 'agent-2').filter((n) => POWERS.includes(n as PowerKind))).toEqual(['shoot_fire', 'sway_mood']);
    const allOff = config({ 'agent-2': POWERS }, [...POWERS]);
    expect(names(allOff, 'agent-2')).toEqual(names(allOff));
    expect(own(allOff, 'agent-2')).toBe(promptWith(config({}, [...POWERS]), 'agent-2'));
    expect(own(allOff, 'agent-2')).not.toContain(POWERS_TEXT);
  });
});

describe('the system prompt with powers', () => {
  it('Red, without powers, gets exactly the prompt and schema of the same run with no powers at all; it never reads "power"', () => {
    const cfg = config({ 'agent-2': POWERS });
    const none = config();
    expect(own(cfg, 'agent-1')).toBe(promptWith(none, 'agent-1'));
    expect(decisionSchema(toolsFor(cfg, 'agent-1'), cfg.askMood)).toEqual(decisionSchema(toolsFor(none), none.askMood));
    expect(own(cfg, 'agent-1')).not.toMatch(/power/i);
  });

  it('Blue gets POWERS_TEXT as its own paragraph after the actions paragraph (and the run\'s Company and Fun one) and before the laws, and read_mind\'s manual line', () => {
    expect(POWERS_TEXT).toBe("You have special powers that the others don't know about. After you use one, it needs 1 island hour of rest before you can use it again.");
    const cfg = config({ 'agent-2': ['read_mind'] });
    const blue = own(cfg, 'agent-2');
    const paragraphs = blue.split('\n\n');
    const at = paragraphs.indexOf(POWERS_TEXT);
    expect(paragraphs[at - 1]).toBe(NEEDS_TEXT.both);         // Task 4.10: the paragraph every agent of the run shares comes first
    expect(paragraphs[at - 2]).toMatch(/^You can do up to 5 actions per turn/);
    expect(paragraphs[at + 1]).toMatch(/^The island has laws\./);
    // Task 4.12: a text param is unmarked, and `agent` says it all (no words of its own).
    expect(blue).toMatch(/^read_mind\(agent\): Hear what another agent in sight is thinking: /m);
    expect(blue).not.toMatch(/^(shoot_fire|sway_mood)\(/m);
    // Apart from its manual line, its name among the instant actions and that paragraph, it is the prompt without powers.
    const line = blue.split('\n').find((l) => l.startsWith('read_mind('))!;
    expect(blue).toContain('read_board, read_mind, read_notebook');
    expect(blue.replace(`\n\n${POWERS_TEXT}`, '').replace(`\n${line}`, '').replace('read_mind, ', '')).toBe(promptWith(cfg, 'agent-2'));
  });

  it('two agents with the same powers get the same prompt but for the name and the home (Task 3.4), and the same schema', () => {
    const cfg = config({ 'agent-1': POWERS, 'agent-2': POWERS });
    expect(own(cfg, 'agent-2').replace(/^You are Blue\./, 'You are Red.').replace('Your home is home 2,', 'Your home is home 1,')).toBe(own(cfg, 'agent-1'));
    expect(decisionSchema(toolsFor(cfg, 'agent-1'), true)).toEqual(decisionSchema(toolsFor(cfg, 'agent-2'), true));
  });

  it('the power manual lines name no other tool and say nothing of the law (Rulings GB, DO)', () => {
    const cfg = config({ 'agent-1': POWERS });
    const all = toolsFor(cfg, 'agent-1');
    for (const t of all.filter((d) => POWERS.includes(d.name as PowerKind))) {
      expect(t.stage).toBe(7);
      expect(t.describe).toBeUndefined();
      const named = all.map((d) => d.name).filter((n) => n !== t.name && new RegExp(`\\b${n}\\b`, 'i').test(t.description));
      expect(named, t.name).toEqual([]);
      expect(t.description, t.name).not.toMatch(/\b(law|legal|illegal|crime)\b/i);
    }
  });

  it('a config saved before powers reads as one with none (normalizeRunConfig)', () => {
    const cfg = config();
    const old = JSON.parse(JSON.stringify(cfg)) as RunConfig;
    for (const a of old.agents) delete (a as Partial<typeof a>).powers;
    const norm = normalizeRunConfig(old);
    expect(norm.agents.map((a) => a.powers)).toEqual([[], []]);
    expect(own(norm, 'agent-1')).toBe(own(cfg, 'agent-1'));
    const junk = JSON.parse(JSON.stringify(config({ 'agent-1': ['read_mind'] }))) as RunConfig;
    (junk.agents[0] as { powers: unknown }).powers = ['read_mind', 'fly', 'read_mind', 7];
    expect(normalizeRunConfig(junk).agents[0].powers).toEqual(['read_mind']);
  });

  it('the cost estimate reads each agent\'s own prompt (Task 7.3 note)', () => {
    const cfg = config({ 'agent-2': POWERS });
    for (const a of cfg.agents) expect(cachedInputPerDecision(cfg, a.id), a.name).toBe(Math.max(5000, Math.ceil(own(cfg, a.id).length / 4) + 1000));
    expect(cachedInputPerDecision(cfg, 'agent-2')).toBeGreaterThan(cachedInputPerDecision(cfg, 'agent-1'));
  });
});

describe('in a run', { timeout: 60_000 }, () => {
  it('each model gets its agent\'s own prompt and schema, and a call outside them is no tool', async () => {
    const cfg = config({ 'agent-2': ['read_mind'] });
    const store = RunStore.create(root, cfg);
    const providers = new Map<AgentId, FakeProvider>();
    const red = JSON.stringify({ thought: 'try', mood: { word: 'calm', pleasant: 1, strength: 1 }, actions: [{ tool: 'read_mind', args: { agent: 'Blue' } }] });
    const c = new RunController(cfg, {
      store, driver: { start() {}, stop() {} } as Driver, sleep: async () => {},
      providerFor: (a) => { const p = new FakeProvider({ script: [red] }); providers.set(a.id, p); return p; },
    });
    c.start();
    await runFor(c, 6);
    const first = (id: AgentId): CompletionRequest => providers.get(id)!.calls[0];
    expect(first('agent-1').system).toBe(promptWith(config(), 'agent-1'));
    expect(first('agent-1').schema).toEqual(decisionSchema(toolsFor(config()), cfg.askMood));
    expect(first('agent-2').system).toBe(own(cfg, 'agent-2'));
    expect(first('agent-2').schema).toEqual(decisionSchema(toolsFor(cfg, 'agent-2'), cfg.askMood));
    store.flush();
    const tried = store.readEvents().find((e) => e.type === 'action' && e.agentId === 'agent-1' && e.tool === 'read_mind');
    expect(tried).toMatchObject({ ok: false, message: 'There is no tool called "read_mind".' });
  });
});
