import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { systemPromptFor } from '../agents/prompt';
import { appearanceSaved, describeLooks, randomAppearance } from '../shared/appearance';
import { normalizeRunConfig, slotOf, type AgentConfig, type RunConfig, type WorldConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { Rng } from '../sim/rng';
import { toolsFor } from '../sim/tools';
import { makeParty } from '../sim/tools/party';
import {
  BASELINE_PROMPTS, BASELINE_RUN, GOAL_PROMPTS, GOAL_RUN, PIN_GOAL, SMARTER_ON_PROMPTS, SMARTER_ON_RUN, baselineDemoRun, baselineSetups, promptHashes,
  smarterOn, type AgentChange, type WorldChange,
} from './offPins';

// Spec §14.2, Rulings FC and IV (Task 8.0d): "Agents notice looks", off by default. Off, every prompt, schema and
// observation is byte for byte what it was before the task (the pins of offPins.ts, with Smarter agents and a goal off
// and on). On, every agent's system prompt gains one paragraph with its own look, and every sighting of another agent
// carries that agent's look in the same parentheses after "; ", from one template, the same for every model.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-notice-looks-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

/** A look of its own for each slot (never its slot default), so a test can tell whose words are whose. */
const dressed: AgentChange = (a, slot) => ({ ...a, appearance: randomAppearance(new Rng(2000 + slot)) });
/** The agent with no looks at all, as a config saved before Task 8.0c reads. */
const unset: AgentChange = (a) => { const copy: Partial<AgentConfig> = { ...a }; delete copy.appearance; return copy as AgentConfig; };

const switchOff: WorldChange = (w) => ({ ...w, noticeLooks: false });
const switchOn: WorldChange = (w) => ({ ...w, noticeLooks: true });
/** A world saved before Task 8.0d: it has no such switch. */
const switchUnset: WorldChange = (w) => { const copy: Partial<WorldConfig> = { ...w }; delete copy.noticeLooks; return copy as WorldConfig; };
const both = (...changes: WorldChange[]): WorldChange => (w) => changes.reduce((x, c) => c(x), w);
const withGoal = (c: RunConfig): RunConfig => ({ ...c, goal: PIN_GOAL });

/** An agent's own look in words, as the template has it: its saved look, or its slot's default for a run without looks. */
const wordsOf = (a: AgentConfig): string => describeLooks(appearanceSaved(a.appearance, slotOf(a.id)), slotOf(a.id));
const promptOf = (cfg: RunConfig, a: AgentConfig): string => systemPromptFor(cfg, a, toolsFor(cfg, a.id));
const paragraphs = (s: string): string[] => s.split('\n\n');

describe('"Agents notice looks" off is the app as it was (Ruling IV)', () => {
  it('reads as off in a setup saved before it', () => {
    for (const cfg of baselineSetups(same, switchUnset)) expect(normalizeRunConfig(cfg).world.noticeLooks).toBe(false);
    for (const cfg of baselineSetups(same, switchOn)) expect(normalizeRunConfig(cfg).world.noticeLooks).toBe(true);
    for (const cfg of baselineSetups(same, (w) => ({ ...w, noticeLooks: 'yes' as unknown as boolean }))) expect(normalizeRunConfig(cfg).world.noticeLooks).toBe(false);
  });

  it('every preset starts with it off', () => {
    for (const cfg of baselineSetups()) expect(cfg.world.noticeLooks).toBe(false);
  });

  it('gives every agent the pinned system prompt and schema, with the switch off or left out, Smarter agents off and on, a goal or none', () => {
    for (const off of [switchOff, switchUnset]) {
      for (const change of [same, dressed, unset]) {
        expect(promptHashes(baselineSetups(change, off))).toEqual(BASELINE_PROMPTS);
        expect(promptHashes(baselineSetups(change, both(smarterOn, off)))).toEqual(SMARTER_ON_PROMPTS);
        expect(promptHashes(baselineSetups(change, off).map(withGoal))).toEqual(GOAL_PROMPTS.smarterOff);
        expect(promptHashes(baselineSetups(change, both(smarterOn, off)).map(withGoal))).toEqual(GOAL_PROMPTS.smarterOn);
      }
    }
  });

  it('whole Demo runs with the switch off: the pinned observations and messages, and no look in any prompt or observation', { timeout: 240_000 }, async () => {
    const runs: [string, (c: RunConfig) => RunConfig, typeof BASELINE_RUN, 'pins' | 'pinsInOrder'][] = [
      ['plain', (c) => ({ ...c, world: switchOff(c.world) }), BASELINE_RUN, 'pins'],
      ['smarter', (c) => ({ ...c, world: both(smarterOn, switchOff)(c.world) }), SMARTER_ON_RUN, 'pinsInOrder'],
      ['goal', (c) => withGoal({ ...c, world: switchUnset(c.world) }), GOAL_RUN.smarterOff, 'pinsInOrder'],
      ['goal-smarter', (c) => withGoal({ ...c, world: both(smarterOn, switchOff)(c.world) }), GOAL_RUN.smarterOn, 'pinsInOrder'],
    ];
    for (const [name, setup, pinned, which] of runs) {
      const run = await baselineDemoRun(path.join(root, name), dressed, setup);
      expect(run[which], name).toEqual(pinned);
      // The scan: no agent's look, nor the own-look line, anywhere an agent reads.
      const started = run.events.find((e): e is Extract<RunEvent, { type: 'run_started' }> => e.type === 'run_started')!;
      const words = started.config.agents.map(wordsOf);
      for (const call of run.provider.calls) {
        const text = [call.system, ...call.messages.map((m) => m.content)].join('\n');
        expect(text, name).not.toContain('You look like this');
        for (const w of words) expect(text, name).not.toContain(w);
      }
    }
  });
});

describe('"Agents notice looks" on: one line about its own look in every agent\'s prompt (spec §14.2)', () => {
  const settings: [string, WorldChange, (c: RunConfig) => RunConfig][] = [
    ['plain', switchOn, (c) => c], ['smarter', both(smarterOn, switchOn), (c) => c],
    ['goal', switchOn, withGoal], ['goal-smarter', both(smarterOn, switchOn), withGoal],
  ];

  it('adds one paragraph right after the first, "You look like this: <its look>."; nothing else changes', () => {
    for (const [name, on, goal] of settings) {
      for (const change of [same, dressed, unset]) {
        for (const cfg of baselineSetups(change, on).map(goal)) {
          const off = { ...cfg, world: { ...cfg.world, noticeLooks: false } };
          for (const a of cfg.agents) {
            const got = paragraphs(promptOf(cfg, a));
            const before = paragraphs(promptOf(off, a));
            expect(got[1], `${name}: ${a.name}`).toBe(`You look like this: ${wordsOf(a)}.`);
            expect([got[0], ...got.slice(2)], `${name}: ${a.name}`).toEqual(before);
            expect(got.filter((p) => p.startsWith('You look like this'))).toHaveLength(1);
          }
        }
      }
    }
  });

  it('the line names skin tone and build too (Ruling KB), in the editor\'s own words', () => {
    const [cfg] = baselineSetups(same, switchOn);
    expect(paragraphs(promptOf(cfg, cfg.agents[0]))[1]).toBe('You look like this: medium height, regular build, light skin, short dark brown hair, red shirt and trousers.');
    expect(paragraphs(promptOf(cfg, cfg.agents[1]))[1]).toBe('You look like this: tall, broad build, dark skin, curly black hair, blue overalls, cap.');
  });

  it('the line is the same template for every model and provider: the same look gives the very same line', () => {
    const [cfg] = baselineSetups(same, switchOn);
    const look = randomAppearance(new Rng(7));
    const lines = (['fake', 'openrouter', 'anthropic', 'openai', 'ollama'] as const).map((provider, i) => {
      const agent = { ...cfg.agents[0], provider, model: `model-${i}`, appearance: look };
      return paragraphs(promptOf({ ...cfg, agents: [agent, cfg.agents[1]] }, agent))[1];
    });
    expect(new Set(lines).size).toBe(1);
    expect(lines[0]).toBe(`You look like this: ${describeLooks(look)}.`);
  });

  it('an old run without looks is told its slot\'s default look, as it is drawn (Ruling IU)', () => {
    const [cfg] = baselineSetups(unset, switchOn);
    expect(paragraphs(promptOf(cfg, cfg.agents[1]))[1]).toBe(`You look like this: ${describeLooks(appearanceSaved(undefined, 1), 1)}.`);
  });
});

/** "- Blue (agent; tall, …) 3 m north, standing" and the like: each sighting of another agent in a YOU SEE block. */
function sightings(observation: string, names: string[]): { name: string; inside: string }[] {
  const out: { name: string; inside: string }[] = [];
  for (const line of observation.split('\n')) {
    for (const n of names) {
      const m = new RegExp(`^- ${n} \\((agent[^)]*)\\) (?:right here|\\d+ m )`).exec(line);
      if (m) out.push({ name: n, inside: m[1] });
    }
  }
  return out;
}

describe('"Agents notice looks" on: every sighting carries the agent\'s look (spec §14.2, Ruling IV)', () => {
  it('a Demo run with two models: every sighting has "; <its look>" in the parentheses, from one template; take the looks out and it is the run with the switch off', { timeout: 120_000 }, async () => {
    // Two different models on the same template: the explorer policy answers any model id it doesn't know.
    const models: AgentChange = (a, slot) => ({ ...dressed(a, slot), model: slot === 0 ? 'fake' : 'someone/else' });
    const on = await baselineDemoRun(path.join(root, 'on'), models, (c) => ({ ...c, world: switchOn(c.world) }));
    const off = await baselineDemoRun(path.join(root, 'off'), models, (c) => ({ ...c, world: switchOff(c.world) }));
    const started = on.events.find((e): e is Extract<RunEvent, { type: 'run_started' }> => e.type === 'run_started')!;
    const agents = started.config.agents;
    const words = new Map(agents.map((a) => [a.name, wordsOf(a)]));
    let seen = 0;
    for (const d of on.decisions) {
      for (const s of sightings(d.observation, agents.map((a) => a.name))) {
        expect(s.inside).toBe(`agent; ${words.get(s.name)}`);
        seen++;
      }
    }
    // Enough sightings to show it (19 since Task PV, whose paths and kept places send the Demo explorers to other places; 21+ before).
    expect(seen).toBeGreaterThan(15);
    // Ruling KB: a sighting names the other's build and skin tone too.
    for (const w of words.values()) expect(w).toMatch(/, (slim|regular|broad) build, (lightest|light|light medium|medium|dark|darkest) skin, /);
    for (const a of agents) expect(on.decisions.some((d) => d.agentId !== a.id && sightings(d.observation, [a.name]).length > 0), a.name).toBe(true);
    // look_around's list says the same words (Ruling IV: one phrase for YOU SEE, look_around and examine).
    expect(on.decisions.some((d) => [...words].some(([n, w]) => d.observation.includes(`- ${n} (`) && d.observation.includes(`; ${w}), `)))).toBe(true);
    // With every look taken out, the observations are the switch-off run's, word for word: the phrase is all that changed,
    // and the Demo agents did just the same.
    const strip = (text: string): string => [...words.values()].reduce((t, w) => t.split(`; ${w})`).join(')').split(` (${w}) is `).join(' is '), text);
    expect(on.decisions.map((d) => [d.agentId, d.t, strip(d.observation)])).toEqual(off.decisions.map((d) => [d.agentId, d.t, d.observation]));
  });
});

describe('look_around and examine say the same words (Ruling IV)', () => {
  /** Red and Blue 3 m apart, with Blue in a look of its own; the switch as given. */
  function pair(noticeLooks: boolean) {
    const p = makeParty(2);
    p.run.world.noticeLooks = noticeLooks;
    p.run.agents[1] = { ...p.run.agents[1], appearance: randomAppearance(new Rng(31)) };
    p.place('Red', 0, 0);
    p.place('Blue', 3, 0);
    return { p, words: describeLooks(p.run.agents[1].appearance, 1) };
  }

  it('on: look_around lists "Blue (standing; <its look>)", and examine says "Blue (<its look>) is standing, …"', () => {
    const { p, words } = pair(true);
    expect(p.call('Red', 'look_around').message).toContain(`- Blue (standing; ${words}), 3 m east`);
    expect(p.call('Red', 'examine', { target: 'Blue' }).message).toBe(`Blue (${words}) is standing, holding nothing.`);
  });

  it('off: no look anywhere, word for word as before', () => {
    const { p, words } = pair(false);
    const around = p.call('Red', 'look_around').message;
    expect(around).toContain('- Blue (standing), 3 m east');
    expect(around).not.toContain(words);
    expect(p.call('Red', 'examine', { target: 'Blue' }).message).toBe('Blue is standing, holding nothing.');
  });
});

function same(a: AgentConfig): AgentConfig { return a; }
