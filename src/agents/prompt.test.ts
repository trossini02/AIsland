import { describe, expect, it } from 'vitest';
import { ALL_ILLEGAL, CLASSIC_SOUL, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig, type Sex } from '../shared/config';
import { needsOn } from '../sim/needs';
import { FUN_ACTS, FUN_TOOLS } from '../sim/needs';
import { ALL_TOOLS, toolsFor } from '../sim/tools';
import { decisionSchema } from './decision';
import { NOTEBOOK_TEXT, livesParagraph } from './lifeText';
import {
  ENGLISH_TEXT, HISTORY_TEXT, MOOD_INSTRUCTION, NEEDS_TEXT, REPAIR_MESSAGE, SEX_LINE, TOOLS_HEADING, homeFor, lawFor, systemPrompt, systemPromptFor, toolManual,
} from './prompt';

const tools = ALL_TOOLS;
const args = { name: 'Red', tools, askMood: true, personalPrompt: '', island: 'classic' as const, paceSeconds: 30, law: { enabled: false, officerName: null, isOfficer: false, illegal: ALL_ILLEGAL, money: false }, home: null };

describe('systemPrompt', () => {
  it('asks every agent to write in English, once, as its own paragraph after the reply format (Task 7.8)', () => {
    expect(ENGLISH_TEXT).toBe('Always write in English.');
    for (const p of [systemPrompt(args), systemPrompt({ ...args, askMood: false }), systemPrompt({ ...args, personalPrompt: CLASSIC_SOUL }), systemPrompt({ ...args, sex: 'male' })]) {
      expect(p.split(ENGLISH_TEXT)).toHaveLength(2);
      expect(p.split('\n\n')).toContain(ENGLISH_TEXT);
      expect(p.indexOf(ENGLISH_TEXT)).toBeGreaterThan(p.indexOf('Reply with only a JSON object'));
    }
    const withBoth = systemPrompt({ ...args, personalPrompt: CLASSIC_SOUL });
    expect(withBoth.indexOf(ENGLISH_TEXT)).toBeLessThan(withBoth.indexOf(MOOD_INSTRUCTION));
    expect(withBoth.indexOf(MOOD_INSTRUCTION)).toBeLessThan(withBoth.indexOf('About you:'));
    expect(withBoth.indexOf(ENGLISH_TEXT)).toBeLessThan(withBoth.indexOf('About you:'));
    expect(systemPrompt({ ...args, askMood: false, personalPrompt: CLASSIC_SOUL }).indexOf(ENGLISH_TEXT)).toBeLessThan(
      systemPrompt({ ...args, askMood: false, personalPrompt: CLASSIC_SOUL }).indexOf('About you:'));
  });
  it('two agents with the same settings differ only in the name line (Task 7.8)', () => {
    expect(systemPrompt({ ...args, name: 'Blue', sex: 'female' }).replace('You are Blue.', 'You are Red.')).toBe(systemPrompt({ ...args, sex: 'female' }));
  });
  it('handles mood and personal prompt', () => {
    const p = systemPrompt(args);
    expect(p).toContain(MOOD_INSTRUCTION);
    expect(p).not.toContain('About you');
    expect(systemPrompt({ ...args, askMood: false })).not.toContain('"mood"');
    expect(systemPrompt({ ...args, personalPrompt: CLASSIC_SOUL })).toContain('About you:\n' + CLASSIC_SOUL);
  });
  it('is deterministic and names instant tools from the list', () => {
    expect(systemPrompt(args)).toBe(systemPrompt(args));
    // stop (Ruling FX) is instant, but it is the one that does stop what you're doing: it isn't in that list.
    const instant = tools.filter((t) => t.kind === 'instant' && t.name !== 'stop').map((t) => t.name).join(', ');
    expect(instant).not.toBe('');
    expect(systemPrompt(args)).toContain(
      `Instant actions (${instant}) don't stop what you're doing; a new lasting action replaces it; quick actions and wait don't. `);   // Ruling FW
    expect(systemPrompt(args)).not.toContain('any other action replaces it');
    expect(toolManual(tools).split('\n')).toContain("stop(): Stop what you're doing and stand still.");
    expect(systemPrompt(args)).toContain('You are Red.');
    expect(systemPrompt(args)).toContain('every 30 seconds');
  });
  it('asks for args as a JSON object written as text, in the same words for every model (Ruling LN)', () => {
    const reply = (askMood: boolean) => systemPrompt({ ...args, askMood }).split('\n\n').find((p) => p.startsWith('Reply with only'));
    const rest = '"actions": [{"tool": "tool_name", "args": "{\\"param_name\\": \\"value\\"}"}]}\n'
      + '"args" is a JSON object written as text: give each parameter of the tool by name, with its value; leave out only the parameters marked with a question mark. A tool with no parameters takes "{}".';
    expect(reply(false)).toBe(`Reply with only a JSON object and no other text, like this:\n{"thought": "...", ${rest}`);
    expect(reply(true)).toBe(
      `Reply with only a JSON object and no other text, like this:\n{"thought": "...", "mood": {"word": "<one word>", "pleasant": <-5 to 5>, "strength": <1 to 5>}, ${rest}`);
    // The example's args are JSON text that holds the object it shows.
    const example = JSON.parse(reply(false)!.split('\n')[1]);
    expect(JSON.parse(example.actions[0].args)).toEqual({ param_name: 'value' });
  });
  it('uses neutral mood placeholders', () => {
    const p = systemPrompt(args);
    expect(p).toContain('"word": "<one word>", "pleasant": <-5 to 5>, "strength": <1 to 5>');
    expect(p).not.toContain('calm');
  });
  it('names the Big island in one fixed sentence, the same for every agent (Ruling BH)', () => {
    const red = systemPrompt({ ...args, island: 'big' });
    expect(red).toContain(
      'You are Red. You have a body in a simulated 3D world: a big island with a village (homes, a police station, a library and a shop around a square), a beach, a forest, a mountain, a lake and more. Others may live here too.');
    expect(systemPrompt({ ...args, island: 'big', name: 'Blue' }).replace('You are Blue.', 'You are Red.')).toBe(red);
    // Task 3.4: every island has a house per agent.
    expect(systemPrompt({ ...args, island: 'full' })).toContain(
      'You have a body in a simulated 3D world: an island with a beach, a forest, a mountain, a pond, a village of small houses and more. Others may live here too.');
    expect(systemPrompt({ ...args, island: 'classic' })).toContain(
      'You have a body in a simulated 3D world: a small island with a ring of small houses. Others may live here too.');
  });
  it('an island from before houses (version 1 Full and Classic) keeps its old words (Task 3.4 review)', () => {
    expect(systemPrompt({ ...args, island: 'full', worldgenVersion: 1 })).toContain('a pond, a house and more. Others may live here too.');
    expect(systemPrompt({ ...args, island: 'classic', worldgenVersion: 1 })).toContain('world: a small, nearly empty island. Others may live here too.');
    expect(systemPrompt({ ...args, island: 'big', worldgenVersion: 1 })).toBe(systemPrompt({ ...args, island: 'big' }));
    const v1 = { ...defaultRunConfig({ ...fullWorld(1), worldgenVersion: 1 }), agents: [defaultAgent(0, 'fake', 'm')] };
    expect(systemPromptFor(v1, v1.agents[0], toolsFor(v1, 'agent-1'))).toContain('a pond, a house and more. Others may live here too.\n\n');
  });
  it('tells each agent its own home in its first paragraph, a world fact (Task 3.4, Ruling EG)', () => {
    const red = systemPrompt({ ...args, home: 'home 1' });
    expect(red.split('\n\n')[0]).toBe(
      'You are Red. You have a body in a simulated 3D world: a small island with a ring of small houses. Others may live here too. Your home is home 1, with your own bed and chest.');
    // Two agents' prompts differ only in the name line and the home line.
    const blue = systemPrompt({ ...args, name: 'Blue', home: 'home 2' });
    expect(blue.replace('You are Blue.', 'You are Red.').replace('Your home is home 2,', 'Your home is home 1,')).toBe(red);
    expect(systemPrompt(args)).not.toContain('Your home');
    // From a run: the k-th agent in slot order owns home k (P1), so Red and Green are told homes 1 and 2.
    const run = (world: ReturnType<typeof fullWorld>): RunConfig => ({ ...defaultRunConfig(world), agents: [defaultAgent(0, 'fake', 'm'), defaultAgent(2, 'fake', 'm')] });
    for (const world of [fullWorld(1), bigWorld(1), classicWorld(1)]) {
      const cfg = run(world);
      expect([homeFor(cfg, 'agent-1'), homeFor(cfg, 'agent-3'), homeFor(cfg, 'agent-2')], world.island).toEqual(['home 1', 'home 2', null]);
      const green = cfg.agents[1];
      expect(systemPromptFor(cfg, green, toolsFor(cfg, green.id)), world.island).toContain('Others may live here too. Your home is home 2, with your own bed and chest.');
    }
    // An island from before houses: version 1's Full and Classic islands have none, its Big island its five homes.
    expect(homeFor(run({ ...fullWorld(1), worldgenVersion: 1 }), 'agent-3')).toBeNull();
    expect(homeFor(run({ ...classicWorld(1), worldgenVersion: 1 }), 'agent-3')).toBeNull();
    expect(homeFor(run({ ...bigWorld(1), worldgenVersion: 1 }), 'agent-3')).toBe('home 2');
  });
  it("says in wait's own description, the same for every agent, that wait lets what it is busy with carry on (Ruling FT)", () => {
    // Task 4.12: "not asked again until something happens" is the pace paragraph's, said once; its range is on the line.
    expect(toolManual(tools).split('\n')).toContain(
      'wait(seconds: number 1-120): Stand still that many seconds; while you are busy with something, wait lets it carry on.');   // Task 2.4
    expect(systemPrompt(args)).toContain('while you are busy with something, wait lets it carry on.');
  });
  it('says, right after the pace, that a busy, waiting or sleeping agent is asked again only when something happens (Task 2.4)', () => {
    const pace = 'About every 30 seconds of island time you get a new observation and choose what to do.';
    expect(systemPrompt(args)).toContain(`${pace} While you walk, do something that takes time, wait or sleep, `
      + 'you are asked again only when it ends or something happens to you.\n\n');
    // Sleep is named only when its tool is on (Ruling GB): Classic, with its vitals off, has none.
    const classic = defaultRunConfig(classicWorld(1));
    const a = defaultAgent(0, 'fake', 'm');
    expect(toolsFor(classic, a.id).some((t) => t.name === 'sleep')).toBe(false);
    expect(systemPromptFor(classic, a, toolsFor(classic, a.id))).toContain(
      'choose what to do. While you walk, do something that takes time or wait, you are asked again only when it ends or something happens to you.\n\n');
  });
  it('says how earlier turns are shown, in a paragraph of its own straight after the pace one, the same for every agent (Task 4.6)', () => {
    expect(HISTORY_TEXT).toBe('Your earlier turns show only what happened then (where you were, what you heard, your results and events) '
      + 'and what you did; your newest observation shows everything you see now.');
    const paragraphs = systemPrompt(args).split('\n\n');
    const pace = paragraphs.findIndex((p) => p.includes('About every 30 seconds'));
    expect(paragraphs[pace + 1]).toBe(HISTORY_TEXT);
    expect(paragraphs.filter((p) => p.includes(HISTORY_TEXT))).toHaveLength(1);
    expect(systemPrompt({ ...args, name: 'Blue', askMood: false, island: 'big' })).toContain(`\n\n${HISTORY_TEXT}\n\n`);
  });
  // Task 4.12: a text param carries no mark (TOOLS_HEADING says it once), and a param whose name says it all has no words.
  it("gives each param its mark (values in full, number with its range, boolean) and its own words in brackets, on its tool's one line (Ruling LR)", () => {
    const lines = toolManual(tools).split('\n');
    expect(lines).toContain('gesture(kind: wave|hug|high_five|dance|bow|clap|laugh|cry, '
      + "target? [An agent's name: needed for hug and high_five, optional for wave and bow.]): Everyone nearby sees it.");
    expect(lines).toContain('write_notebook(text, mode?: append|replace [append adds a line at the end (default); '
      + 'replace overwrites it all.]): It holds up to 6000 characters.');
    expect(lines).toContain('follow(agent, seconds?: number 10-300 [Default 120.]): Keep a couple of steps behind them for a while. They must be in sight.');
    // The brackets are unambiguous: no param's own words hold one.
    for (const t of tools) {
      for (const [n, s] of Object.entries(t.params)) {
        for (const d of [s.description, ...Object.values(s.items ?? {}).map((f) => f.description)]) expect(d, `${t.name}.${n}`).not.toMatch(/[[\]]/);
      }
    }
  });
  it('lists tools and builds the repair message', () => {
    expect(toolManual(tools).split('\n')).toHaveLength(tools.length);
    expect(REPAIR_MESSAGE('x')).toBe('Your reply could not be used (x). Reply again with only the JSON object.');
  });
});

// Task 4.10 (Ruling LI P8): one world-rule paragraph says how Company and Fun move (Ruling GC), while either is on.
describe('Company and Fun (Task 4.10)', () => {
  const run = (agents: number, w = fullWorld(1)): RunConfig =>
    ({ ...defaultRunConfig(w), agents: Array.from({ length: agents }, (_, i) => defaultAgent(i as 0 | 1, 'fake', 'm')) });
  const promptOf = (cfg: RunConfig): string => systemPromptFor(cfg, cfg.agents[0], toolsFor(cfg, cfg.agents[0].id));

  it('NEEDS_TEXT in both forms, word for word', () => {
    expect(NEEDS_TEXT.both).toBe('You also need company and fun (shown with your vitals, 100 = full). Company falls while you are alone and rises '
      + 'while you are near others or talk with them. Fun falls slowly and rises when you play, make music, dance, make art or go to an event. '
      + 'Neither one ever harms your health.');
    // Ruling OB (Task 4.12): a lone agent has no gesture tool, so its form doesn't say "dance".
    expect(NEEDS_TEXT.funOnly).toBe('You also need fun (shown with your vitals, 100 = full). It falls slowly and rises when you play, make music '
      + 'or make art. It never harms your health.');
    expect(NEEDS_TEXT.funOnly).not.toMatch(/dance/);
  });

  it('is its own paragraph straight after the actions paragraph: both with others, fun only for a lone agent', () => {
    for (const [cfg, text] of [[run(2), NEEDS_TEXT.both], [run(1), NEEDS_TEXT.funOnly], [run(3, bigWorld(1)), NEEDS_TEXT.both]] as const) {
      const paragraphs = promptOf(cfg).split('\n\n');
      const actions = paragraphs.findIndex((p) => p.startsWith('You can do up to'));
      expect(paragraphs[actions + 1]).toBe(text);
      expect(paragraphs.filter((p) => p.includes('You also need'))).toHaveLength(1);
    }
    expect(systemPrompt({ ...args, needs: { company: true, fun: true } }).split('\n\n')).toContain(NEEDS_TEXT.both);
  });

  it("names only the fun the agent's tools offer, the way describe() does a tool's line (Ruling GB; whole-branch review tools M5)", () => {
    const cfg = run(2);
    const all = toolsFor(cfg, cfg.agents[0].id);
    const para = (off: readonly string[]): string | undefined =>
      systemPromptFor(cfg, cfg.agents[0], all.filter((t) => !off.includes(t.name))).split('\n\n').find((p) => p.startsWith('You also need'));
    const EVENTS = ['create_event', 'join_event'];
    expect(para([])).toBe(NEEDS_TEXT.both);                                       // every way on: word for word
    expect(para(['gesture'])).toContain(' Fun falls slowly and rises when you play, make music, make art or go to an event. ');
    expect(para(EVENTS)).toContain(' Fun falls slowly and rises when you play, make music, dance or make art. ');
    expect(para([...FUN_ACTS.play, ...FUN_ACTS.music, 'gesture', ...EVENTS])).toContain(' Fun falls slowly and rises when you make art. ');
    expect(para([...FUN_TOOLS, 'gesture', ...EVENTS])).toContain(' Fun falls slowly. Neither one ever harms your health.');
    expect(para([...FUN_TOOLS, 'gesture', ...EVENTS])).not.toMatch(/rises when you/);
  });

  it('is absent with the switch off (Classic, or a world saved without it)', () => {
    const off = (cfg: RunConfig): RunConfig => ({ ...cfg, world: { ...cfg.world, socialNeeds: false } });
    for (const cfg of [run(1, classicWorld(1)), off(run(2)), off(run(1))]) expect(promptOf(cfg)).not.toContain('You also need');
    expect(systemPrompt(args)).not.toContain('You also need');
    expect(systemPrompt({ ...args, needs: null })).toBe(systemPrompt(args));
    expect(systemPrompt({ ...args, needs: { company: false, fun: false } })).toBe(systemPrompt(args));
    // Only the paragraph differs: with it taken out, the prompt is the switch-off one.
    expect(promptOf(run(2)).replace(`\n\n${NEEDS_TEXT.both}`, '')).toBe(promptOf(off(run(2))));
  });
});

// Task 4.7 (R-OF1): agents are told the island can start again, which life this is, and that only the notebook carries over.
describe('lives and the notebook (Task 4.7, R-OF1)', () => {
  const full = (patch: Partial<RunConfig> = {}): RunConfig => ({ ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'm'), { ...defaultAgent(1, 'fake', 'm'), onReset: 'from_scratch' }], ...patch });
  const promptOf = (cfg: RunConfig, slot: number, life?: number): string => {
    const a = cfg.agents[slot];
    return systemPromptFor(cfg, a, toolsFor(cfg, a.id), life);
  };

  it('with resets every 4 hours a keep_notebook agent is told the island starts again, its life number and that only its notebook carries over', () => {
    const cfg = full({ resetEveryHours: 4, keepAcrossResets: { islandChanges: true, belongings: false } });
    const paragraphs = promptOf(cfg, 0, 3).split('\n\n');
    const at = paragraphs.indexOf(NOTEBOOK_TEXT);
    expect(at).toBeGreaterThan(paragraphs.indexOf(HISTORY_TEXT));
    expect(paragraphs[at + 1]).toBe(livesParagraph({ everyHours: 4, dayLengthMinutes: 60, life: 3, keepsNotebook: true, islandKept: true, belongingsKept: false }));
    expect(paragraphs[at + 1]).toContain('You are now in life 3.');
    expect(paragraphs[at + 1]).toContain('you forget everything except your notebook');
    expect(paragraphs[at + 2].startsWith(`${TOOLS_HEADING}\n`)).toBe(true);
    // A from_scratch agent is told that nothing carries over; a run with no life given is in life 1.
    expect(promptOf(cfg, 1)).toContain(livesParagraph({ everyHours: 4, dayLengthMinutes: 60, life: 1, keepsNotebook: false, islandKept: true, belongingsKept: false }));
    // The life number is the only change from one life to the next (one prompt per life).
    expect(promptOf(cfg, 0, 3).replace('life 3.', 'life 2.')).toBe(promptOf(cfg, 0, 2));
  });

  it('the reset period is told on the island clock, from the run\'s day length (Ruling NQ)', () => {
    const period = (resetEveryHours: number, dayLengthMinutes: RunConfig['dayLengthMinutes']): string =>
      promptOf(full({ resetEveryHours, dayLengthMinutes }), 0).match(/The island starts again every ([^,]+), and everyone begins a new life\./)![1];
    expect(period(4, 60)).toBe('4 island days');
    expect(period(1, 60)).toBe('island day');
    expect(period(0.25, 60)).toBe('6 island hours');
    expect(period(4, 1440)).toBe('4 island hours');
    expect(promptOf(full({ resetEveryHours: 4 }), 0)).not.toContain('hours of the run, and everyone');
  });

  it('without resets nothing is said about lives, and the notebook paragraph is NOTEBOOK_TEXT', () => {
    for (const life of [undefined, 1, 4]) {
      const p = promptOf(full(), 0, life);
      expect(p.split('\n\n')).toContain(NOTEBOOK_TEXT);
      expect(p).not.toMatch(/\blife\b/i);
      expect(p).not.toContain('starts again');
      expect(p).not.toContain('You have a notebook. It is private');
    }
    expect(systemPrompt(args).split('\n\n')).toContain(NOTEBOOK_TEXT);
    expect(systemPrompt({ ...args, lives: null })).toBe(systemPrompt(args));
  });
});

describe('the sex sentence (Task 7.7, spec §12.7, Rulings HG, HI and Review Focus 3)', () => {
  /** A Full (or Big) run with an agent per sex given, in slot order; Relationships on unless said. */
  const run = (sexes: Sex[], relationships = true, big = false): RunConfig => ({
    ...defaultRunConfig({ ...(big ? bigWorld(1) : fullWorld(1)), relationships }),
    agents: sexes.map((sex, i) => ({ ...defaultAgent(i as 0, 'fake', 'm'), sex })),
  });
  const own = (cfg: RunConfig, id: AgentId): string => systemPromptFor(cfg, cfg.agents.find((a) => a.id === id)!, toolsFor(cfg, id));
  const schema = (cfg: RunConfig, id?: AgentId) => decisionSchema(toolsFor(cfg, id), cfg.askMood);
  /** The prompt as it was built before Task 7.7: from the shared tool list, with no sex (the run's Company and Fun, Task 4.10, as they are). */
  const before = (cfg: RunConfig, id: AgentId): string => {
    const a = cfg.agents.find((x) => x.id === id)!;
    return systemPrompt({
      name: a.name, tools: toolsFor(cfg), askMood: cfg.askMood, personalPrompt: a.prompt, island: cfg.world.island, paceSeconds: cfg.paceSeconds, law: lawFor(cfg, a.id), home: homeFor(cfg, a.id),
      needs: needsOn(cfg),
    });
  };

  it('SEX_LINE has the exact sentences, and None has none', () => {
    expect(SEX_LINE).toEqual({ none: '', male: 'You are a man.', female: 'You are a woman.' });
  });

  it('a woman and a man are told so in the first paragraph; Green (None) gets exactly the prompt and schema it had before', () => {
    const cfg = run(['female', 'male', 'none']);
    expect(own(cfg, 'agent-1')).toContain('You are Red. You are a woman. You have a body in a simulated 3D world: ');
    expect(own(cfg, 'agent-2')).toContain('You are Blue. You are a man. You have a body in a simulated 3D world: ');
    expect(own(cfg, 'agent-3')).toBe(before(cfg, 'agent-3'));
    expect(own(cfg, 'agent-3')).not.toMatch(/a man\.|a woman\./);
    expect(schema(cfg, 'agent-3')).toEqual(schema(cfg));
    expect(own(cfg, 'agent-3')).toBe(before(run(['none', 'none', 'none'], false), 'agent-3'));
  });

  it('the sentence follows the sex setting alone: with Relationships off, Red (a woman) is still told so (Ruling HI)', () => {
    const off = run(['female', 'male', 'none'], false);
    expect(own(off, 'agent-1')).toContain('You are Red. You are a woman. You have a body in a simulated 3D world: ');
    expect(own(off, 'agent-2')).toContain('You are Blue. You are a man. You have a body in a simulated 3D world: ');
    expect(own(off, 'agent-3')).toBe(before(off, 'agent-3'));
  });

  it('with no relationships possible every agent has exactly the tools and schema it had before; its prompt differs only by its sex sentence (Rulings HG, HI)', () => {
    const names = (cfg: RunConfig, id?: AgentId) => toolsFor(cfg, id).map((t) => t.name);
    for (const cfg of [run(['female', 'male', 'none'], false), run(['female', 'female']), run(['male', 'none']), run(['female', 'male'], false, true)]) {
      const plain = run(cfg.agents.map(() => 'none'), false, cfg.world.island === 'big');
      for (const a of cfg.agents) {
        expect(names(cfg, a.id), a.name).toEqual(names(plain));
        expect(schema(cfg, a.id), a.name).toEqual(schema(plain));
        const old = before(plain, a.id);
        const sentence = SEX_LINE[a.sex];
        expect(own(cfg, a.id), a.name).toBe(sentence ? old.replace(`You are ${a.name}.`, `You are ${a.name}. ${sentence}`) : old);
      }
    }
  });

  it('two agents of the same sex get the same prompt but for the name and the home, and the same tools and schema', () => {
    const cfg = run(['female', 'male', 'none', 'male', 'female'], true, true);
    const names = (id: AgentId) => toolsFor(cfg, id).map((t) => t.name);
    // Task 3.4: they also differ in the home each one is told of.
    expect(own(cfg, 'agent-4').replace(/^You are Yellow\./, 'You are Blue.').replace('Your home is home 4,', 'Your home is home 2,')).toBe(own(cfg, 'agent-2'));
    expect(own(cfg, 'agent-5').replace(/^You are Purple\./, 'You are Red.').replace('Your home is home 5,', 'Your home is home 1,')).toBe(own(cfg, 'agent-1'));
    expect(names('agent-4')).toEqual(names('agent-2'));
    expect(names('agent-5')).toEqual(names('agent-1'));
    expect(names('agent-1')).toEqual(names('agent-2'));                 // a man and a woman have the same tools too
    expect(schema(cfg, 'agent-4')).toEqual(schema(cfg, 'agent-2'));
    expect(schema(cfg, 'agent-5')).toEqual(schema(cfg, 'agent-1'));
  });

  it('the relationship manual lines name no other tool ("Say yes" is no call to say) and say nothing of the law (Rulings GB, DO)', () => {
    const cfg = run(['female', 'male'], true, true);
    const all = toolsFor(cfg, 'agent-1');
    const love = all.filter((t) => ['ask_out', 'propose_partnership', 'accept_relationship', 'decline_relationship', 'break_up', 'hold_hands', 'kiss', 'move_in'].includes(t.name));
    expect(love).toHaveLength(8);
    for (const t of love) {
      expect(t.stage).toBe(7);
      expect(t.describe, t.name).toBeUndefined();
      const named = all.map((d) => d.name).filter((n) => n !== t.name && n !== 'say' && new RegExp(`\\b${n}\\b`, 'i').test(t.description));
      expect(named, t.name).toEqual([]);
      expect(t.description, t.name).not.toMatch(/\b(law|legal|illegal|crime)\b/i);
    }
  });
});
