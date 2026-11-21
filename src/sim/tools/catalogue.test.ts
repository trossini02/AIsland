import { describe, expect, it } from 'vitest';
import { decisionSchema } from '../../agents/decision';
import { cachedInputPerDecision } from '../../agents/pricing';
import { lawFor, paramText, systemPrompt, systemPromptFor } from '../../agents/prompt';
import { B } from '../../shared/blocks';
import { SMARTER_OFF, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, normalizeRunConfig, type RunConfig, type WorldConfig } from '../../shared/config';
import { LOCKED_TOOLS, TOOL_CATALOGUE, TOOL_GROUPS, extraTools, type ToolGroup } from '../../shared/toolCatalogue';
import { makeWorld } from '../testing';
import { ALL_TOOLS, toolInfos, toolsFor } from './index';
import { executeCall, type ParamSpec } from './registry';
import { makeRig } from './testkit';

// Task 7.1: the tool catalogue and the per-run tool switches (spec §12.3, Stage 7 Review Focus 1 and 4).

const SLOTS = [0, 1, 2, 3, 4] as const;
const runOf = (w: WorldConfig, agents: number): RunConfig =>
  ({ ...defaultRunConfig(w), agents: SLOTS.slice(0, agents).map((i) => defaultAgent(i, 'fake', 'm')) });
const names = (r: RunConfig): string[] => toolsFor(r).map((t) => t.name);
const withOff = (r: RunConfig, toolsOff: string[]): RunConfig => ({ ...r, world: { ...r.world, toolsOff } });

/**
 * Every setting that makes a tool exist switched on: the Big island, a police run, zombies, prayers, two agents,
 * Relationships with Red a woman and Blue a man (Task 7.7), and Smarter agents with day plans (Task 8.0h).
 */
function everythingOn(agents = 2): RunConfig {
  const w = bigWorld(1);
  const cfg = runOf({
    ...w, law: { ...w.law, enforcement: 'police', officer: 'agent-1' }, events: { ...w.events, zombies: true }, prayers: true, relationships: true,
    smarter: { on: true, dayPlans: true, thinkBack: true, remember: true },
  }, agents);
  return { ...cfg, agents: cfg.agents.map((a, i) => (i < 2 ? { ...a, sex: i === 0 ? 'female' : 'male' } : a)) };
}
/** The superpowers (Task 7.6): chosen per agent. */
const POWERS = ['read_mind', 'shoot_fire', 'sway_mood'] as const;
/** The relationship tools (Task 7.7): only a man's and a woman's, in a run where they can date. */
const LOVE = ['ask_out', 'propose_partnership', 'accept_relationship', 'decline_relationship', 'break_up', 'hold_hands', 'kiss', 'move_in'] as const;
/** The tools only some agents get: the superpowers and the relationship tools. */
const PER_AGENT: readonly string[] = [...POWERS, ...LOVE];
/** The same, with Red holding every superpower. */
const withPowers = (cfg: RunConfig): RunConfig => ({ ...cfg, agents: cfg.agents.map((a) => (a.id === 'agent-1' ? { ...a, powers: [...POWERS] } : a)) });

/**
 * Spec §12.3's groups for the tools that exist after Stage 6 (Task 6.5 added stop, Ruling FX), batches A, B and C (Tasks
 * 7.2-7.4) and pray (Task 7.5).
 */
const GROUPS: Partial<Record<ToolGroup, string[]>> = {
  look: ['look_around', 'examine', 'check_map', 'read_book', 'listen'],
  move: ['go_to', 'jump', 'wait', 'stop', 'sit', 'follow', 'hide', 'dive', 'climb_tree'],
  hands: ['pick_up', 'drop', 'throw', 'place_block', 'use'],
  notebook: ['write_notebook', 'read_notebook', 'add_todo', 'done_todo', 'list_todos', 'plan_day', 'note_about'],
  writing: ['write_sign', 'write_in_sand', 'name_place'],
  talk: ['say', 'shout', 'whisper', 'sing', 'radio'],   // Task 3.10: the radio
  together: ['give', 'gesture', 'create_event', 'invite', 'join_event', 'look_at', 'point_at', 'lend'],
  community: ['post_notice', 'read_board', 'react', 'call_vote', 'cast_vote', 'form_group', 'join_group', 'leave_group', 'set_job'],
  food: ['eat', 'drink', 'sleep', 'pick', 'fish', 'plant', 'cook', 'light_fire', 'forage', 'make_soup', 'squeeze_juice'],
  care: ['feed', 'tend', 'wake_up', 'help_up'],
  nature: ['pick_flowers', 'plant_tree'],
  play: ['tag', 'kick', 'juggle', 'skip_stone', 'roll_dice', 'build_sandcastle'],
  art: ['arrange', 'make_instrument', 'play_music', 'build_pattern'],
  money: ['sell', 'buy', 'pay', 'offer_trade', 'accept_trade', 'decline_trade'],
  places: ['bathe', 'sail'],
  homes: ['invite_home', 'uninvite_home', 'put_in', 'take_from'],
  harm: ['attack', 'take', 'smash'],
  fire: ['light_torch', 'set_fire', 'put_out_fire'],
  law: ['report_crime', 'check_reports', 'arrest', 'release', 'forgive'],
  building: ['chop', 'mine', 'dig', 'craft', 'build'],
  love: [...LOVE],
  powers: [...POWERS],
  owner: ['pray'],
};

/** Task 7.2's batch A: body, expression and play. */
const BATCH_A = ['sit', 'follow', 'hide', 'look_at', 'point_at', 'whisper', 'sing', 'tag', 'kick', 'juggle', 'skip_stone', 'roll_dice'];
/** Task 7.3's batch B: care, food and nature. */
const BATCH_B = ['feed', 'tend', 'wake_up', 'help_up', 'forage', 'make_soup', 'squeeze_juice', 'pick_flowers', 'plant_tree', 'dive', 'climb_tree', 'listen'];
/** Task 7.4's batch C: art, community and property. */
const BATCH_C = ['arrange', 'build_sandcastle', 'make_instrument', 'play_music', 'name_place', 'call_vote', 'cast_vote', 'form_group', 'join_group',
  'leave_group', 'forgive', 'lend'];
/**
 * Batch tools added since (owner-feedback Task 4.9's build_pattern): off in the Classic preset, as the batches are. Stage 3's
 * new tool, the radio, is no batch tool (talk rules it); its count is below and its plain words are in toolWords.
 */
const LATER_EXTRAS = ['build_pattern'];

describe('the tool catalogue', () => {
  // The plan counted before stop (Task 6.5, Ruling FX): 100 after Task 7.4, pray makes 101, the three powers 104, the
  // eight relationship tools 112 (Ruling GT), plan_day 113 (Task 8.0h), note_about 114 (owner-feedback Task 4.4), join_event 115 (4.8),
  // build_pattern 116 (4.9), set_job 117 (4.11) and the radio 118 (owner-feedback Task 3.10; take_from took take_out's place, Task 3.7).
  it('has exactly one entry per tool: 118 tools (43 before Task 4.5, 16 from Tasks 4.5-6.3, 4 from 5.2a, stop from 6.5, 12 each from 7.2, 7.3 and 7.4, pray from 7.5, 3 powers from 7.6, 8 from 7.7, plan_day from 8.0h, note_about from owner-feedback 4.4, join_event from 4.8, build_pattern from 4.9, set_job from 4.11, radio from 3.10)', () => {
    const tools = ALL_TOOLS.map((t) => t.name);
    expect(new Set(tools).size).toBe(tools.length);
    expect(Object.keys(TOOL_CATALOGUE).sort()).toEqual([...tools].sort());
    expect(tools).toHaveLength(118);
  });

  it("gives each tool the rules it came with, as its ToolDef does (Ruling MY), so a report knows an old run never had it", () => {
    for (const t of ALL_TOOLS) expect(TOOL_CATALOGUE[t.name].sinceRules, t.name).toBe(t.sinceRules);
    expect(ALL_TOOLS.find((t) => t.name === 'radio')!.sinceRules).toBe(3);                   // Stage 3's rules (Task 3.10)
    expect(ALL_TOOLS.find((t) => t.name === 'take_from')!.sinceRules).toBeUndefined();       // FORMER_TOOLS names take_out instead (Task 3.7)
  });

  it('has at least one tool in every group of the Tools step', () => {
    const used = new Set(Object.values(TOOL_CATALOGUE).map((e) => e.group));
    for (const g of TOOL_GROUPS) expect(used.has(g.id), g.id).toBe(true);
  });

  it('puts the relationship tools among "Relationships": not batch tools, each with a switch, there only when relationships are possible (Task 7.7)', () => {
    for (const n of LOVE) {
      expect(TOOL_CATALOGUE[n], n).toEqual({
        group: 'love', summary: TOOL_CATALOGUE[n].summary, needs: 'Needs Relationships switched on and both a male and a female agent.', extra: false,
      });
    }
    // Their copy (Task 4.12, spec 4.9) is pinned word for word once, in toolText.test.ts ("the relationship tools say exactly
    // what they do").
    const kinds = Object.fromEntries(ALL_TOOLS.filter((t) => (LOVE as readonly string[]).includes(t.name)).map((t) => [t.name, [t.kind, t.category, t.stage]]));
    expect(kinds).toEqual({
      ask_out: ['instant', 'talking', 7], propose_partnership: ['instant', 'talking', 7], accept_relationship: ['instant', 'talking', 7],
      decline_relationship: ['instant', 'talking', 7], break_up: ['instant', 'talking', 7], hold_hands: ['activity', 'talking', 7],
      kiss: ['activity', 'talking', 7], move_in: ['instant', 'talking', 7],
    });
    // Off in a run without them (Relationships off), and switchable: a switched-off one is gone for the lovers too.
    expect(toolsFor(everythingOn(), 'agent-1').map((t) => t.name)).toEqual(expect.arrayContaining([...LOVE]));
    expect(toolsFor(withOff(everythingOn(), ['kiss']), 'agent-1').map((t) => t.name)).not.toContain('kiss');
    const off = { ...everythingOn(), world: { ...everythingOn().world, relationships: false } };
    expect(toolsFor(off, 'agent-1').map((t) => t.name).filter((n) => (LOVE as readonly string[]).includes(n))).toEqual([]);
  });

  it('puts pray among "Talking to you": not a batch tool, there only with "Agents can talk to you" on (Task 7.5)', () => {
    expect(TOOL_CATALOGUE.pray).toEqual({
      group: 'owner', summary: TOOL_CATALOGUE.pray.summary, needs: 'Needs "Agents can talk to you" switched on.', extra: false,
    });
    expect(names(runOf(fullWorld(1), 3))).not.toContain('pray');
    expect(names(runOf({ ...classicWorld(1), prayers: true }, 1))).toContain('pray');
    expect(names(withOff(runOf({ ...fullWorld(1), prayers: true }, 2), ['pray']))).not.toContain('pray');   // it can be switched off
    const pray = ALL_TOOLS.find((t) => t.name === 'pray')!;
    expect(pray.stage).toBe(7);
    expect(ALL_TOOLS.map((t) => t.name).filter((n) => n !== 'pray' && new RegExp(`\\b${n}\\b`, 'i').test(pray.description))).toEqual([]);
  });

  it('keeps the Tools step groups, in order, each with its own label', () => {
    expect(TOOL_GROUPS).toEqual([
      { id: 'look', label: 'Look and learn' }, { id: 'move', label: 'Move and explore' }, { id: 'hands', label: 'Hands and things' },
      { id: 'notebook', label: 'Notebook and plans' }, { id: 'writing', label: 'Signs and names' }, { id: 'talk', label: 'Talking' },
      { id: 'together', label: 'Together' }, { id: 'community', label: 'Community' }, { id: 'food', label: 'Food and survival' },
      { id: 'care', label: 'Caring for others' }, { id: 'nature', label: 'Nature' }, { id: 'play', label: 'Play and sport' },
      { id: 'art', label: 'Art and music' }, { id: 'money', label: 'Money and trade' }, { id: 'places', label: 'Places' },
      { id: 'homes', label: 'Homes' }, { id: 'harm', label: 'Harm' }, { id: 'fire', label: 'Fire' },
      { id: 'law', label: 'Law and police' }, { id: 'building', label: 'Building and craft' }, { id: 'love', label: 'Relationships' },
      { id: 'powers', label: 'Superpowers' }, { id: 'owner', label: 'Talking to you' },
    ]);
    expect(new Set(TOOL_GROUPS.map((g) => g.label)).size).toBe(TOOL_GROUPS.length);
    expect(new Set(TOOL_GROUPS.map((g) => g.id)).size).toBe(TOOL_GROUPS.length);
  });

  it('puts every tool in its spec §12.3 group, with a plain-words summary of 1-80 characters ending in a full stop', () => {
    const ids = TOOL_GROUPS.map((g) => g.id);
    for (const [name, e] of Object.entries(TOOL_CATALOGUE)) {
      expect(ids, name).toContain(e.group);
      expect(e.summary.length, name).toBeGreaterThanOrEqual(1);
      expect(e.summary.length, `${name}: ${e.summary}`).toBeLessThanOrEqual(80);
      expect(e.summary, name).toMatch(/\.$/);
      if (e.needs !== null) expect(e.needs, name).toMatch(/^Needs .+\.$/);
    }
    const byGroup: Partial<Record<ToolGroup, string[]>> = {};
    for (const [name, e] of Object.entries(TOOL_CATALOGUE)) (byGroup[e.group] ??= []).push(name);
    for (const g of Object.keys(byGroup) as ToolGroup[]) byGroup[g]!.sort();
    expect(byGroup).toEqual(Object.fromEntries(Object.entries(GROUPS).map(([g, n]) => [g, [...n].sort()])));
    expect(TOOL_CATALOGUE.go_to.summary).toBe('Walk or run to a place, a thing or another agent.');
    expect(TOOL_CATALOGUE.stop.summary).toBe("Stop what you're doing and stand still.");
  });

  it('has batches A, B and C and the later extras as its only batch tools so far; the superpowers are chosen per agent, and they and the relationship tools differ per agent', () => {
    expect(extraTools()).toEqual([...BATCH_A, ...BATCH_B, ...BATCH_C, ...LATER_EXTRAS].sort());
    expect(Object.keys(TOOL_CATALOGUE).filter((n) => TOOL_CATALOGUE[n].perAgent).sort()).toEqual([...POWERS]);
    for (const n of POWERS) expect(TOOL_CATALOGUE[n], n).toEqual({ group: 'powers', summary: TOOL_CATALOGUE[n].summary, needs: null, extra: false, perAgent: true });
    for (const n of PER_AGENT) expect(ALL_TOOLS.find((t) => t.name === n)!.forAgent, n).toBeDefined();
    expect(ALL_TOOLS.filter((t) => t.forAgent).map((t) => t.name).sort()).toEqual([...PER_AGENT].sort());
  });

  it('gives the exact reasons a tool can be unavailable', () => {
    const needs = (n: string) => TOOL_CATALOGUE[n].needs;
    for (const n of ['say', 'shout']) expect(needs(n)).toBe('Needs talking switched on and more than one agent.');
    for (const n of ['sell', 'buy']) expect(needs(n)).toBe('Needs the market.');
    for (const n of ['pay', 'offer_trade', 'accept_trade', 'decline_trade']) expect(needs(n)).toBe('Needs money and more than one agent.');
    expect(needs('read_book')).toBe('Needs the Big island.');
    expect(needs('eat')).toBe('Needs at least one vital (hunger, thirst, sleep or health).');
    for (const n of ['chop', 'mine', 'dig', 'craft', 'build']) expect(needs(n)).toBe('Needs building and crafting switched on.');
    for (const n of ['report_crime', 'check_reports', 'arrest', 'release']) expect(needs(n)).toBe('Needs a police run.');
    expect(needs('bathe')).toBe('Needs the onsen.');
    expect(needs('sail')).toBe('Needs the port.');
  });

  it('names a reason exactly for the tools a Classic run with one agent lacks, and every tool exists with everything on', () => {
    // Whether a tool exists in a setup, apart from the switches (Classic switches batch tools off, Task 7.1; Smarter agents,
    // on in every preset since Task 4.7, is a switch too: off here, so plan_day's reason is named).
    const lone = runOf({ ...classicWorld(1), smarter: { ...SMARTER_OFF } }, 1);
    const classic = new Set(ALL_TOOLS.filter((t) => t.available(lone)).map((t) => t.name));
    for (const [name, e] of Object.entries(TOOL_CATALOGUE)) expect(e.needs === null, name).toBe(classic.has(name));
    // The shared list has every tool but the superpowers and the relationship tools, which only some agents get (Tasks 7.6, 7.7).
    expect(names(everythingOn())).toEqual(ALL_TOOLS.map((t) => t.name).filter((n) => !PER_AGENT.includes(n)).sort());
    expect(toolsFor(withPowers(everythingOn()), 'agent-1').map((t) => t.name)).toEqual(ALL_TOOLS.map((t) => t.name).sort());
  });

  it('keeps every tool that can harm, take or damage what is another agent\'s out of a lone run (Rulings DH and EW)', () => {
    const harmful = (['harm', 'fire', 'law'] as const).flatMap((g) => GROUPS[g]!);
    for (const w of [classicWorld(1), fullWorld(1), bigWorld(1)]) {
      const lone = { ...w, law: { ...w.law, enforcement: 'police' as const, officer: 'agent-1' as const } };
      expect(names(runOf(lone, 1)).filter((n) => harmful.includes(n)), w.island).toEqual([]);
      // With zombies at night a lone agent can hit them, and only them: there is nobody else.
      const zombies = { ...lone, events: { ...lone.events, zombies: true } };
      expect(names(runOf(zombies, 1)).filter((n) => harmful.includes(n)), w.island).toEqual(['attack']);
    }
  });
});

describe('tool batch A: body, expression and play (Task 7.2)', () => {
  it('is twelve batch tools: off in the Classic preset, on in a 2-agent Full run', () => {
    expect(BATCH_A).toHaveLength(12);
    for (const n of BATCH_A) expect(TOOL_CATALOGUE[n].extra, n).toBe(true);
    expect(classicWorld(1).toolsOff).toEqual(expect.arrayContaining(BATCH_A));
    expect(names(runOf(fullWorld(1), 2))).toEqual(expect.arrayContaining(BATCH_A));
    expect(names(runOf(classicWorld(1), 1)).filter((n) => BATCH_A.includes(n))).toEqual([]);
  });

  it('gives the exact reasons they can be unavailable; follow, whisper and tag need another agent', () => {
    for (const n of ['follow', 'tag']) expect(TOOL_CATALOGUE[n].needs, n).toBe('Needs more than one agent.');
    expect(TOOL_CATALOGUE.whisper.needs).toBe('Needs talking switched on and more than one agent.');
    expect(TOOL_CATALOGUE.sing.needs).toBe('Needs talking switched on.');
    for (const n of ['sit', 'hide', 'look_at', 'point_at', 'kick', 'juggle', 'skip_stone', 'roll_dice']) expect(TOOL_CATALOGUE[n].needs, n).toBeNull();
    const lone = names(runOf(fullWorld(1), 1));
    expect(BATCH_A.filter((n) => !lone.includes(n)).sort()).toEqual(['follow', 'tag', 'whisper']);
  });

  it('names no other tool in its manual lines (Ruling GB)', () => {
    const others = ALL_TOOLS.map((t) => t.name);
    for (const t of ALL_TOOLS.filter((d) => BATCH_A.includes(d.name))) {
      expect(t.describe, t.name).toBeUndefined();
      expect(t.stage, t.name).toBe(7);
      const named = others.filter((n) => n !== t.name && new RegExp(`\\b${n}\\b`, 'i').test(t.description));
      expect(named, `${t.name}: ${t.description}`).toEqual([]);
    }
  });
});

describe('tool batch B: care, food and nature (Task 7.3)', () => {
  it('is twelve batch tools: off in the Classic preset, on in a 2-agent Full run', () => {
    expect(BATCH_B).toHaveLength(12);
    for (const n of BATCH_B) expect(TOOL_CATALOGUE[n].extra, n).toBe(true);
    expect(classicWorld(1).toolsOff).toEqual(expect.arrayContaining(BATCH_B));
    expect(names(runOf(fullWorld(1), 2))).toEqual(expect.arrayContaining(BATCH_B));
    expect(names(runOf(classicWorld(1), 1)).filter((n) => BATCH_B.includes(n))).toEqual([]);
  });

  it('gives the exact reasons they can be unavailable: the care tools need another agent, soup hunger and juice thirst', () => {
    const needs = (n: string) => TOOL_CATALOGUE[n].needs;
    expect(needs('feed')).toBe('Needs hunger or thirst switched on and more than one agent.');
    expect(needs('tend')).toBe('Needs health switched on and more than one agent.');
    expect(needs('wake_up')).toBe('Needs sleep switched on and more than one agent.');
    expect(needs('help_up')).toBe('Needs more than one agent.');
    expect(needs('make_soup')).toBe('Needs hunger switched on.');
    expect(needs('squeeze_juice')).toBe('Needs thirst switched on.');
    for (const n of ['forage', 'pick_flowers', 'plant_tree', 'dive', 'climb_tree', 'listen']) expect(needs(n), n).toBeNull();
    const lone = names(runOf(fullWorld(1), 1));
    expect(BATCH_B.filter((n) => !lone.includes(n)).sort()).toEqual(['feed', 'help_up', 'tend', 'wake_up']);
    const w = fullWorld(1);
    const only = (v: Partial<WorldConfig['vitals']>) => names(runOf({ ...w, vitals: { hunger: false, thirst: false, sleep: false, health: false, ...v } }, 2));
    expect(BATCH_B.filter((n) => only({}).includes(n)).sort()).toEqual(['climb_tree', 'dive', 'forage', 'help_up', 'listen', 'pick_flowers', 'plant_tree']);
    expect(only({ thirst: true })).toEqual(expect.arrayContaining(['feed', 'squeeze_juice']));
    expect(only({ thirst: true })).not.toContain('make_soup');
    expect(only({ hunger: true })).toEqual(expect.arrayContaining(['feed', 'make_soup']));
    expect(only({ health: true })).toContain('tend');
    expect(only({ sleep: true })).toContain('wake_up');
  });

  it('names no other tool in its manual lines (Ruling GB), "fish" the food apart', () => {
    const others = ALL_TOOLS.map((t) => t.name).filter((n) => n !== 'fish');
    for (const t of ALL_TOOLS.filter((d) => BATCH_B.includes(d.name))) {
      expect(t.describe, t.name).toBeUndefined();
      expect(t.stage, t.name).toBe(7);
      const named = others.filter((n) => n !== t.name && new RegExp(`\\b${n}\\b`, 'i').test(t.description));
      expect(named, `${t.name}: ${t.description}`).toEqual([]);
    }
  });
});

describe('tool batch C: art, community and property (Task 7.4)', () => {
  it('is twelve batch tools: off in the Classic preset, on in a 2-agent Full run', () => {
    expect(BATCH_C).toHaveLength(12);
    for (const n of BATCH_C) expect(TOOL_CATALOGUE[n].extra, n).toBe(true);
    expect(classicWorld(1).toolsOff).toEqual(expect.arrayContaining(BATCH_C));
    expect(names(runOf(fullWorld(1), 2))).toEqual(expect.arrayContaining(BATCH_C));
    expect(names(runOf(classicWorld(1), 1)).filter((n) => BATCH_C.includes(n))).toEqual([]);
  });

  it('gives the exact reasons they can be unavailable: votes need the board, the rest of community and property another agent', () => {
    const needs = (n: string) => TOOL_CATALOGUE[n].needs;
    for (const n of ['call_vote', 'cast_vote']) expect(needs(n), n).toBe('Needs the Full or Big island and more than one agent.');
    for (const n of ['form_group', 'join_group', 'leave_group', 'forgive', 'lend']) expect(needs(n), n).toBe('Needs more than one agent.');
    for (const n of ['arrange', 'build_sandcastle', 'make_instrument', 'play_music', 'name_place']) expect(needs(n), n).toBeNull();
    const lone = names(runOf(fullWorld(1), 1));
    expect(BATCH_C.filter((n) => !lone.includes(n)).sort()).toEqual(['call_vote', 'cast_vote', 'forgive', 'form_group', 'join_group', 'leave_group', 'lend']);
    const classic2 = names({ ...runOf(classicWorld(1), 2), world: { ...classicWorld(1), toolsOff: [] } });
    expect(BATCH_C.filter((n) => !classic2.includes(n)).sort()).toEqual(['call_vote', 'cast_vote']);
  });

  it('names no other tool in its manual lines (Ruling GB)', () => {
    const others = ALL_TOOLS.map((t) => t.name);
    for (const t of ALL_TOOLS.filter((d) => BATCH_C.includes(d.name))) {
      expect(t.describe, t.name).toBeUndefined();
      expect(t.stage, t.name).toBe(7);
      const named = others.filter((n) => n !== t.name && new RegExp(`\\b${n}\\b`, 'i').test(t.description));
      expect(named, `${t.name}: ${t.description}`).toEqual([]);
    }
  });

  it('listen now hears music too', () => {
    expect(TOOL_CATALOGUE.listen.summary).toBe('Listen for voices, music, fire, zombies, boats, waves and running water nearby.');
    expect(ALL_TOOLS.find((t) => t.name === 'listen')!.description).toContain('voices, music, fire');
  });
});

describe('the per-run tool switches', () => {
  const full3 = runOf({ ...fullWorld(1), smarter: { ...SMARTER_OFF } }, 3);   // Smarter agents off: the tools before it (Task 4.7)

  it('with the batch tools switched off, a 3-agent Full run has exactly the tools it had before them', () => {
    // Task 3.4: and the invitations, as every island now has a house per agent. Task 3.7: and the chests (put_in, take_from).
    // Task 3.10: and the radio (talk is on, with three agents).
    expect(names(withOff(full3, extraTools()))).toEqual([
      'accept_trade', 'add_todo', 'attack', 'bathe', 'build', 'buy', 'check_map', 'chop', 'cook', 'craft', 'create_event', 'decline_trade',
      'dig', 'done_todo', 'drink', 'drop', 'eat', 'examine', 'fish', 'gesture', 'give', 'go_to', 'invite', 'invite_home', 'join_event', 'jump',
      'light_fire', 'light_torch', 'list_todos', 'look_around', 'mine', 'note_about', 'offer_trade', 'pay', 'pick', 'pick_up', 'place_block', 'plant',
      'post_notice', 'put_in', 'put_out_fire', 'radio', 'react', 'read_board', 'read_notebook', 'sail', 'say', 'sell', 'set_fire', 'set_job', 'shout',
      'sleep', 'smash', 'stop', 'take', 'take_from', 'throw', 'uninvite_home', 'use', 'wait', 'write_in_sand', 'write_notebook', 'write_sign',
    ]);
  });

  it('a run saved before the switches resumes with the tools it had (normalizeRunConfig)', () => {
    for (const cfg of [runOf(classicWorld(1), 1), full3, everythingOn(3)]) {
      const saved = JSON.parse(JSON.stringify(cfg)) as RunConfig;
      delete (saved.world as Partial<WorldConfig>).toolsOff;
      expect(names(normalizeRunConfig(saved)), cfg.world.island).toEqual(names(withOff(cfg, extraTools())));
    }
  });

  it('a switched-off tool is gone for every agent: its manual line, its name in the schema and the call itself', () => {
    const cfg = withOff(full3, ['attack', 'smash']);
    const tools = toolsFor(cfg);
    expect(tools.map((t) => t.name)).toEqual(names(full3).filter((n) => n !== 'attack' && n !== 'smash'));
    const named = (decisionSchema(tools, true) as { properties: { actions: { items: { properties: { tool: { enum: string[] } } } } } })
      .properties.actions.items.properties.tool.enum;
    expect(named).toEqual(tools.map((t) => t.name));
    for (const a of cfg.agents) {
      const prompt = systemPrompt({ name: a.name, tools, askMood: true, personalPrompt: '', island: 'full', paceSeconds: 10, law: lawFor(cfg, a.id), home: null });
      expect(prompt).not.toMatch(/^(attack|smash)\(/m);
      expect(prompt).toMatch(/^take\(/m);
    }
    const rig = makeRig();
    expect(executeCall(rig.ctx, { tool: 'smash', args: { target: 'sign' } }, tools)).toEqual({ ok: false, message: 'There is no tool called "smash".' });
  });

  it('the locked tools can\'t be switched off', () => {
    expect(LOCKED_TOOLS).toEqual(['look_around', 'go_to', 'wait', 'stop', 'write_notebook', 'read_notebook']);
    expect(names(withOff(full3, ['go_to']))).toContain('go_to');
    expect(names(withOff(full3, [...LOCKED_TOOLS]))).toEqual(names(full3));
    for (const cfg of [runOf(classicWorld(1), 1), full3, everythingOn(5)]) {
      for (const n of LOCKED_TOOLS) expect(names(cfg), n).toContain(n);
    }
  });

  it('`use` is no way round a switched-off tool: a pickaxe does not mine and a seed is not planted', () => {
    const r = makeRig(makeWorld('flat'));
    const { world, agent } = r.ctx;
    const [i, j] = world.grid.cellOf(agent.pos.x + 1, agent.pos.y, 0);
    world.grid.set(i, j, 15, B.Stone);
    const pick = world.addItem('pickaxe', { ...agent.pos });
    pick.heldBy = agent.id;
    agent.inventory.push(pick.id);
    const at = `${agent.pos.x + 1},${agent.pos.y}`;
    r.ctx.run = withOff(r.ctx.run, ['mine']);
    expect(executeCall(r.ctx, { tool: 'use', args: { item: 'pickaxe', target: at } }, ALL_TOOLS))
      .toEqual({ ok: false, message: "You can't chip rock on this island." });
    expect(world.grid.get(i, j, 15)).toBe(B.Stone);
    r.ctx.run = withOff(r.ctx.run, []);
    expect(executeCall(r.ctx, { tool: 'use', args: { item: 'pickaxe', target: at } }, ALL_TOOLS).activity).toBeDefined();   // mining, as before

    const s = makeRig(makeWorld('full'));
    const seed = s.ctx.world.addItem('seed', { ...s.ctx.agent.pos });
    seed.heldBy = s.ctx.agent.id;
    s.ctx.agent.inventory.push(seed.id);
    s.ctx.run = withOff(s.ctx.run, ['plant']);
    expect(executeCall(s.ctx, { tool: 'use', args: { item: 'seed' } }, ALL_TOOLS)).toEqual({ ok: true, message: 'Nothing special happens.' });
    s.ctx.run = withOff(s.ctx.run, []);
    expect(executeCall(s.ctx, { tool: 'use', args: { item: 'seed' } }, ALL_TOOLS).activity?.kind).toBe('walk');   // to a garden plot, as before
  });

  it('a pickaxe on rock says why it does not chip: mine switched off with building on, or building off (either way)', () => {
    const r = makeRig(makeWorld('flat'));
    const { world, agent } = r.ctx;
    const [i, j] = world.grid.cellOf(agent.pos.x + 1, agent.pos.y, 0);
    world.grid.set(i, j, 15, B.Stone);
    const pick = world.addItem('pickaxe', { ...agent.pos });
    pick.heldBy = agent.id;
    agent.inventory.push(pick.id);
    const use = () => executeCall(r.ctx, { tool: 'use', args: { item: 'pickaxe', target: `${agent.pos.x + 1},${agent.pos.y}` } }, ALL_TOOLS);
    const set = (buildCraft: boolean, toolsOff: string[]) => {
      r.ctx.run = { ...r.ctx.run, world: { ...r.ctx.run.world, abilities: { ...r.ctx.run.world.abilities, buildCraft }, toolsOff } };
    };
    set(true, ['mine']);
    expect(use()).toEqual({ ok: false, message: "You can't chip rock on this island." });
    set(false, ['mine']);
    expect(use()).toEqual({ ok: false, message: 'Chipping rock needs building abilities.' });
    set(false, []);
    expect(use()).toEqual({ ok: false, message: 'Chipping rock needs building abilities.' });
    expect(world.grid.get(i, j, 15)).toBe(B.Stone);
  });
});

describe('text names a tool only while the run has it (Ruling GB)', () => {
  const full2 = runOf(fullWorld(1), 2);
  const manual = (cfg: RunConfig) => {
    const a = cfg.agents[0];
    return systemPrompt({ name: a.name, tools: toolsFor(cfg), askMood: true, personalPrompt: '', island: cfg.world.island, paceSeconds: 10, law: lawFor(cfg, a.id), home: null });
  };

  it('a description that names another tool reads the same as before with every tool on', () => {
    const all = () => true;
    for (const t of ALL_TOOLS) if (t.describe) expect(t.describe(all), t.name).toBe(t.description);
    expect(ALL_TOOLS.filter((t) => t.describe).map((t) => t.name).sort()).toEqual(['craft', 'create_event', 'place_block', 'plan_day']);
  });

  it('the manual leaves out check_map from craft and inviting from create_event when those are off', () => {
    // Task 4.12's shorter copy.
    expect(manual(full2)).toContain('check_map lists each recipe with what it needs.');
    expect(manual(full2)).toContain('Put an event on the island calendar. Invitees are told when it starts.');
    const off = manual(withOff(full2, ['check_map', 'invite']));
    expect(off).not.toMatch(/check_map|\binvite\b/);
    // Each param's own words are in brackets (Ruling LR); a text param is unmarked (Task 4.12).
    expect(off).toMatch(/^craft\(recipe \[[^\]]*\]\): From materials .*a campfire or fireplace\. 5 to 15 s\./m);
    expect(off).toMatch(/^create_event\(title \[[^\]]*\], place \[[^\]]*\], time \[[^\]]*\]\): Put an event on the island calendar\.$/m);
  });

  it('the police paragraphs speak of arresting and check_reports only while the run has them', () => {
    const w = fullWorld(1);
    const police = runOf({ ...w, law: { ...w.law, enforcement: 'police', officer: 'agent-1' } }, 2);
    expect(manual(police)).toContain('You can arrest people who break the law and send them to jail. Use check_reports to read crimes reported at the police station.');
    const off = manual(withOff(police, ['arrest', 'check_reports']));
    expect(off).not.toMatch(/arrest|check_reports/);
    expect(off).toContain("Red is the island's police officer.\n\nYou are the island's police officer.\n\nReply with only");
    expect(manual(withOff(police, ['check_reports']))).toContain("You are the island's police officer. You can arrest people who break the law and send them to jail.\n\n");
  });

  it('examining a bush or a ripe plot says "pick" only while the run has pick; a fishing rod says "fish" only with fish', () => {
    const r = makeRig(makeWorld('full'));
    const bush = [...r.ctx.world.objects.values()].find((o) => o.kind === 'bush')!;
    const plot = [...r.ctx.world.objects.values()].find((o) => o.kind === 'garden_plot')!;
    plot.state = { ...plot.state, crop: 'vegetable', plantedT: -1e9 };          // planted long ago: ripe
    const look = (o: typeof bush) => {
      r.ctx.agent.pos = { ...o.pos };
      return executeCall(r.ctx, { tool: 'examine', args: { target: o.id } }, ALL_TOOLS).message;
    };
    expect(look(bush)).toMatch(/It has \d+ berries you could pick\.$/);
    expect(look(plot)).toMatch(/A vegetable is ripe and ready to pick\.$/);
    r.ctx.run = withOff(r.ctx.run, ['pick']);
    expect(look(bush)).toMatch(/It has \d+ berries on it\.$/);
    expect(look(plot)).toMatch(/A vegetable is ripe\.$/);
    const rod = r.ctx.world.addItem('fishing_rod', { ...r.ctx.agent.pos });
    rod.heldBy = r.ctx.agent.id;
    r.ctx.agent.inventory.push(rod.id);
    const use = () => executeCall(r.ctx, { tool: 'use', args: { item: 'fishing_rod' } }, ALL_TOOLS).message;
    expect(use()).toBe('Hold it while you fish.');
    r.ctx.run = withOff(r.ctx.run, ['fish']);
    expect(use()).toBe('Nothing special happens.');
  });
});

describe('the Tools step list (tools.list)', () => {
  it('lists every tool by group order, then name, with whether it exists, why not, and whether it is on', () => {
    const cfg = withOff(runOf(classicWorld(1), 1), ['attack', 'jump']);
    const list = toolInfos(cfg);
    expect(list).toHaveLength(ALL_TOOLS.length);
    const order = TOOL_GROUPS.map((g) => g.id);
    const key = (t: { group: ToolGroup; name: string }) => [order.indexOf(t.group), t.name] as const;
    const sorted = [...list].sort((a, b) => key(a)[0] - key(b)[0] || (key(a)[1] < key(b)[1] ? -1 : 1));
    expect(list.map((t) => t.name)).toEqual(sorted.map((t) => t.name));
    const by = (n: string) => list.find((t) => t.name === n)!;
    expect(by('say')).toEqual({
      name: 'say', group: 'talk', summary: TOOL_CATALOGUE.say.summary,
      available: false, reason: 'Needs talking switched on and more than one agent.', on: true, locked: false, perAgent: false,
    });
    expect(by('go_to')).toMatchObject({ available: true, reason: null, on: true, locked: true });
    expect(by('jump')).toMatchObject({ available: true, reason: null, on: false, locked: false });
    expect(by('attack')).toMatchObject({ available: false, reason: 'Needs more than one agent, or zombies.', on: false });
    // The superpowers are marked as chosen per agent (Task 7.6); every other tool is not, the relationship tools neither.
    expect(list.filter((t) => t.perAgent).map((t) => t.name)).toEqual([...POWERS]);
    expect(by('kiss')).toEqual({
      name: 'kiss', group: 'love', summary: TOOL_CATALOGUE.kiss.summary,
      available: false, reason: 'Needs Relationships switched on and both a male and a female agent.', on: true, locked: false, perAgent: false,
    });
    expect(by('read_mind')).toEqual({
      name: 'read_mind', group: 'powers', summary: TOOL_CATALOGUE.read_mind.summary, available: true, reason: null, on: true, locked: false, perAgent: true,
    });
  });
});

describe("every param's own words reach every model, on its tool's manual line (Ruling LR)", () => {
  it("in a run with every tool on, each param's words, its values in full and each list field's words are on its tool's line", () => {
    const cfg = withPowers(everythingOn());
    const red = cfg.agents[0];
    const tools = toolsFor(cfg, red.id);
    expect(tools.map((t) => t.name).sort()).toEqual(ALL_TOOLS.map((t) => t.name).sort());   // every tool there is
    const lines = systemPromptFor(cfg, red, tools).split('\n');
    for (const t of ALL_TOOLS) {
      const line = lines.find((l) => l.startsWith(`${t.name}(`));
      expect(line, t.name).toBeDefined();
      for (const [n, spec] of Object.entries(t.params)) {
        expect(line, `${t.name}.${n}`).toContain(paramText(n, spec));   // its name, mark, range and words, list fields too (Task 4.12)
        const all: [string, ParamSpec][] = [[n, spec], ...Object.entries(spec.items ?? {}).map(([f, x]): [string, ParamSpec] => [`${n}.${f}`, x])];
        for (const [what, s] of all) {
          // Task 4.12: a param whose name says it all (an `agent`, a list field the line's example shows) has no words, so no brackets.
          if (s.description) expect(line, `${t.name}.${what}`).toContain(` [${s.description}]`);
          if (s.enum) expect(line, `${t.name}.${what}`).toContain(`: ${s.enum.join('|')}`);
          if (s.type === 'number' && s.min !== undefined && s.max !== undefined) expect(line, `${t.name}.${what}`).toContain(`: number ${s.min}-${s.max}`);
        }
      }
    }
  });
});

describe('prompt size with every tool on (Stage 7 Review Focus 1)', () => {
  /** Red's system prompt and the decision schema for a run, with their sizes (tokens are characters / 4). */
  function measure(label: string, cfg: RunConfig): number {
    const tools = toolsFor(cfg, cfg.agents[0].id);
    const a = cfg.agents[0];
    const prompt = systemPromptFor(cfg, a, tools);
    const schema = JSON.stringify(decisionSchema(tools, cfg.askMood)).length;
    console.log(`Prompt size, ${label}: ${tools.length} tools, ${prompt.length} characters, `
      + `about ${Math.ceil(prompt.length / 4)} tokens; decision schema ${schema} characters.`);
    return prompt.length;
  }

  it('measures the system prompt of a 2-agent Full run (and, beside it, of a run with every tool there is)', () => {
    const full = measure('2-agent Full run, every tool on', runOf(fullWorld(1), 2));
    const most = measure('2-agent Big police run with zombies and relationships (Red a woman), every tool on', everythingOn());
    const powered = measure('the same with Red holding every superpower', withPowers(everythingOn()));
    expect(powered).toBeGreaterThan(most);
    // Task 7.1's rule (proposed Ruling CP), applied since Task 7.3 took the largest prompt past 16,000 characters: the
    // estimate's cached input per decision is max(5000, ceil(chars / 4) + 1000), from each agent's own prompt. Since
    // Task 7.4 a 2-agent Full run is past it too (17,330 characters then; the Big police run 19,194).
    expect(most).toBeGreaterThan(16_000);
    expect(full).toBeGreaterThan(16_000);
    expect(cachedInputPerDecision(runOf(fullWorld(1), 2), 'agent-1')).toBeGreaterThan(5000);
    // Each agent's own prompt, superpowers, relationship tools and the sex sentence included (Tasks 7.6, 7.7).
    for (const cfg of [runOf(fullWorld(1), 2), everythingOn(), withPowers(everythingOn())]) {
      for (const a of cfg.agents) {
        const chars = systemPromptFor(cfg, a, toolsFor(cfg, a.id)).length;
        expect(cachedInputPerDecision(cfg, a.id), `${cfg.world.island} ${a.name}`).toBe(Math.max(5000, Math.ceil(chars / 4) + 1000));
      }
    }
    expect(cachedInputPerDecision(everythingOn(), 'agent-1')).toBeGreaterThan(5000);
  });
});
