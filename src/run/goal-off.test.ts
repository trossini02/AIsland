import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decisionSchema } from '../agents/decision';
import { TOOLS_HEADING, systemPromptFor } from '../agents/prompt';
import { FakeProvider } from '../agents/providers/fake';
import { SMARTER_OFF, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { POLICE_TEXT, lawsText, officerRoleText } from '../sim/law/laws';
import { toolsFor } from '../sim/tools';
import { RunController, runFor, type Driver } from './controller';
import { SMARTER_ON_PROMPTS, SMARTER_ON_RUN } from './offPins';
import { RunStore } from './store';

// Ruling IN (Task 8.0i): with no goal, every prompt, schema and observation deep-equals what it was before the task. Task
// 8.0h's pin (smarter-off.test.ts) covers Smarter agents off; this one covers it on, every part ticked. The hashes were
// taken on ce5e7a6, before any of the goal code.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-goal-off-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
const manualDriver = (): Driver => ({ start() {}, stop() {} });
const SLOTS = [0, 1, 2, 3, 4] as const;
const SMARTER_ON = { ...SMARTER_OFF, on: true };

/** Task 8.0h's three setups, with Smarter agents on: a 2-agent Full run, a lone Classic one, and a 3-agent Big police run. */
function smarterSetups(): RunConfig[] {
  const on = (w: RunConfig['world']): RunConfig['world'] => ({ ...w, smarter: { ...SMARTER_ON } });
  const full = { ...defaultRunConfig(on(fullWorld(1))), agents: SLOTS.slice(0, 2).map((i) => defaultAgent(i, 'fake', 'fake')) };
  const classic = { ...defaultRunConfig(on(classicWorld(1))), agents: [defaultAgent(0, 'fake', 'fake')], askMood: false };
  const w = bigWorld(1);
  const big: RunConfig = {
    ...defaultRunConfig(on({ ...w, law: { ...w.law, enforcement: 'police', officer: 'agent-2' }, events: { ...w.events, zombies: true }, prayers: true, relationships: true })),
    agents: SLOTS.slice(0, 3).map((i) => defaultAgent(i, 'fake', 'fake')),
  };
  big.agents[0] = { ...big.agents[0], sex: 'female', powers: ['read_mind', 'shoot_fire', 'sway_mood'] };
  big.agents[1] = { ...big.agents[1], sex: 'male' };
  return [full, classic, big];
}

// The pins (Smarter agents on, no goal) live in offPins.ts with the others: SMARTER_ON_PROMPTS and SMARTER_ON_RUN.
const PROMPTS = SMARTER_ON_PROMPTS;
const RUN = SMARTER_ON_RUN;

describe('no goal is the app as it was (Ruling IN), with Smarter agents on too', () => {
  it('gives every agent exactly the system prompt and decision schema it had before', () => {
    const got = smarterSetups().map((cfg) => cfg.agents.map((a): [string, string] => {
      const tools = toolsFor(cfg, a.id);
      return [sha(systemPromptFor(cfg, a, tools)), sha(JSON.stringify(decisionSchema(tools, cfg.askMood)))];
    }));
    expect(got).toEqual(PROMPTS);
  });

  it('a Demo run past island midnight with Smarter agents on: the same observations and messages', { timeout: 60_000 }, async () => {
    const w = fullWorld(1);
    const cfg: RunConfig = {
      ...defaultRunConfig({ ...w, vitals: { ...w.vitals, sleep: false }, smarter: { ...SMARTER_ON } }),
      agents: SLOTS.slice(0, 2).map((i) => defaultAgent(i, 'fake', 'fake')),
      dayLengthMinutes: 30, paceSeconds: 10, spendingLimitUsd: null, interview: { atEnd: false, custom: [] },
    };
    const store = RunStore.create(root, cfg);
    const provider = new FakeProvider();
    const c = new RunController(cfg, { store, driver: manualDriver(), sleep: async () => {}, providerFor: () => provider });
    c.start();
    await runFor(c, 1306, 60_000);
    store.flush();
    const decisions = store.readEvents().filter((e): e is Extract<RunEvent, { type: 'decision' }> => e.type === 'decision');
    const sent = provider.calls.map((x) => [x.agentId, x.system, x.messages, sha(JSON.stringify(x.schema))]);
    expect(decisions.length).toBeGreaterThan(200);
    expect({ decisions: decisions.length, observations: sha(JSON.stringify(decisions.map((d) => [d.agentId, d.t, d.observation]))), sent: sha(JSON.stringify(sent)) })
      .toEqual(RUN);
  });
});

// ---- the goal paragraph (Ruling IN) ----

const SURVIVE = { id: 'survive' as const, n: null, place: null, text: null };
/** Task 8.0h's three setups with Smarter agents off, and with it on. */
const everySetup = (): RunConfig[] => [
  ...smarterSetups().map((c) => ({ ...c, world: { ...c.world, smarter: { ...SMARTER_OFF } } })),
  ...smarterSetups(),
];
const promptOf = (cfg: RunConfig, i: number): string => systemPromptFor(cfg, cfg.agents[i], toolsFor(cfg, cfg.agents[i].id));
const paragraphs = (s: string): string[] => s.split('\n\n');

describe('the goal paragraph is the same for every agent, in the same place (Ruling IN)', () => {
  it('a goal adds one paragraph, the same for every agent, after the law and before the reply format; nothing else changes', () => {
    for (const base of everySetup()) {
      for (const resetEveryHours of [null, 2]) {
        const cfg: RunConfig = { ...base, resetEveryHours, goal: SURVIVE };
        const said = resetEveryHours === null
          ? 'Your shared goal: everyone survives. You are all working on it together.'
          // Ruling NT (Task 4.12): on the island clock, as the lives paragraph says it (2 hours of a 60-minute day: 2 island days).
          : 'Your shared goal: everyone survives. You are all working on it together. The island starts again every 2 island days, and the goal starts again with it.';
        cfg.agents.forEach((_, i) => {
          // Ruling JP: with a goal, the second paragraph no longer says nobody gives them goals; nothing else changes.
          const without = paragraphs(promptOf({ ...cfg, goal: null }, i)).map((p) => p.replace(/^Nobody gives you tasks or goals\. /, 'Nobody gives you tasks. '));
          const got = paragraphs(promptOf(cfg, i));
          expect(got[1]).toMatch(/^Nobody gives you tasks\. Time passes whether or not you act\. /);
          expect(got.join('\n')).not.toContain('tasks or goals');
          expect(paragraphs(promptOf({ ...cfg, goal: null }, i))[1]).toMatch(/^Nobody gives you tasks or goals\. /);
          const at = got.indexOf(said);
          expect(at).toBeGreaterThan(0);
          expect(got.filter((p) => p.startsWith('Your shared goal:'))).toEqual([said]);
          expect([...got.slice(0, at), ...got.slice(at + 1)]).toEqual(without);
          expect(got[at + 1]).toMatch(/^Reply with only a JSON object/);
          expect(got.slice(0, at).some((p) => p.startsWith(`${TOOLS_HEADING}\n`))).toBe(true);
          // One unit for the period: the lives paragraph says it the same way (Ruling NT).
          if (resetEveryHours !== null) expect(got.some((p) => p.startsWith('The island starts again every 2 island days, and everyone begins a new life.'))).toBe(true);
        });
      }
    }
  });

  it('comes right after the laws (and the officer\'s role) when there are any', () => {
    const big = { ...smarterSetups()[2], goal: SURVIVE };
    const officer = paragraphs(promptOf(big, 1));                    // Blue is the officer
    const at = officer.findIndex((p) => p.startsWith('Your shared goal:'));
    expect(officer.slice(at - 3, at)).toEqual([lawsText(big.world.law.illegal), POLICE_TEXT('Blue', true, true), officerRoleText(true, true)]);
  });

  it('with no goal, a config saved before goals gives the very same prompt', () => {
    for (const cfg of everySetup()) {
      const old = { ...cfg } as Partial<RunConfig>;
      delete old.goal;
      cfg.agents.forEach((_, i) => expect(promptOf(old as RunConfig, i)).toBe(promptOf({ ...cfg, goal: null }, i)));
    }
  });
});
