import { describe, expect, it } from 'vitest';
import { SMARTER_OFF, SMARTER_PRESET, validateRunConfig } from '../src/shared/config';
import { extraTools, LOCKED_TOOLS, TOOL_CATALOGUE } from '../src/shared/toolCatalogue';
import { parseArgs, parseSmokeOptions, smokeRunConfig, takeDueMessages, unsentMessagesWarning } from './smokeArgs';

const opts = (line: string) => parseSmokeOptions(parseArgs(line.split(' ').filter(Boolean)));

describe('smoke arguments', () => {
  it('reads flags with values and bare flags', () => {
    expect(parseArgs(['--talk', '--minutes', '20', '--island', 'full', '--x'])).toEqual({ talk: 'true', minutes: '20', island: 'full', x: 'true' });
  });

  it('keeps the Stage 1 form: one provider and one model for every agent', () => {
    const o = opts('--provider ollama --model qwen --agents 2 --minutes 5');
    expect(o.agents).toEqual([{ provider: 'ollama', model: 'qwen' }, { provider: 'ollama', model: 'qwen' }]);
    expect(o.minutes).toBe(5);
    expect(o.island).toBe('classic');
    expect(o.talk).toBe(false);
    expect(o.resetEveryHours).toBeNull();
    expect(o.limit).toBeNull();
  });

  it('gives each agent its own provider and model with --providers and --models', () => {
    const o = opts('--providers ollama,openrouter --models qwen,anthropic/claude-haiku-5.5 --limit 0.2');
    expect(o.agents).toEqual([{ provider: 'ollama', model: 'qwen' }, { provider: 'openrouter', model: 'anthropic/claude-haiku-5.5' }]);
    expect(o.limit).toBe(0.2);
  });

  it('shares a single provider across a list of models', () => {
    expect(opts('--providers ollama --models a,b,c').agents.map((a) => a.provider)).toEqual(['ollama', 'ollama', 'ollama']);
  });

  it('turns talking on with --talk and resets on with --reset-every', () => {
    const o = opts('--providers ollama,ollama --models a,b --island full --talk --reset-every 0.25 --minutes 20');
    expect(o).toMatchObject({ island: 'full', talk: true, resetEveryHours: 0.25, minutes: 20 });
  });

  it('refuses lists of different lengths, bad providers and too many agents', () => {
    expect(() => opts('--providers ollama,ollama,ollama --models a,b')).toThrow(/one per agent/);
    expect(() => opts('--providers openai --models a')).toThrow(/ollama, openrouter or anthropic/);
    expect(opts('--providers anthropic --models claude-haiku-5-5 --limit 1').agents[0].provider).toBe('anthropic');
    expect(() => opts('--providers anthropic --models claude-haiku-5-5')).toThrow(/--limit/);
    expect(() => opts('--providers ollama --models a,b,c,d,e,f,g,h,i,j,k')).toThrow(/1 to 10/);   // the app's cap (Task 3.11)
    expect(() => opts('--providers ollama --models a, --minutes 1')).toThrow(/empty/);
    expect(() => opts('--provider ollama')).toThrow(/--model/);
    expect(() => opts('--models a')).toThrow(/--provider/);
  });

  it('refuses resets closer than 15 minutes, as the app does, and bad numbers', () => {
    expect(() => opts('--provider ollama --model a --reset-every 0.1')).toThrow(/at least 0.25/);
    expect(() => opts('--provider ollama --model a --reset-every soon')).toThrow(/at least 0.25/);
    expect(() => opts('--provider ollama --model a --minutes 0')).toThrow(/positive/);
    expect(() => opts('--provider ollama --model a --island huge')).toThrow(/classic, full or big/);
  });

  it('makes no interview calls at the end, so a paid smoke run costs only its decisions (Task 8.0f)', () => {
    expect(smokeRunConfig(opts('--provider ollama --model a')).interview).toEqual({ atEnd: false, custom: [] });
  });

  it('sets the pace with --pace (5 to 600 s), and uses the app default without it (Task 5.5)', () => {
    expect(opts('--provider ollama --model a').paceSeconds).toBeNull();
    expect(smokeRunConfig(opts('--provider ollama --model a')).paceSeconds).toBe(10);
    const o = opts('--provider ollama --model a --pace 5');
    expect(o.paceSeconds).toBe(5);
    expect(smokeRunConfig(o).paceSeconds).toBe(5);
    expect(opts('--provider ollama --model a --pace 600').paceSeconds).toBe(600);
    for (const bad of ['4', '601', 'fast', 'true']) {
      expect(() => opts(`--provider ollama --model a --pace ${bad}`)).toThrow('Pace must be between 5 and 600 seconds.');
    }
  });

  it('needs a limit as soon as one agent is paid', () => {
    expect(() => opts('--providers ollama,openrouter --models a,b')).toThrow(/--limit/);
    expect(() => opts('--provider openrouter --model a --limit 0')).toThrow(/--limit/);
  });
});

describe('smoke run config', () => {
  it('builds the agents in slot order, with talk and resets as asked', () => {
    const cfg = smokeRunConfig(opts('--providers ollama,openrouter --models a,b --island full --talk --reset-every 0.25 --limit 0.2'));
    expect(cfg.agents.map((a) => [a.id, a.name, a.provider, a.model])).toEqual([['agent-1', 'Red', 'ollama', 'a'], ['agent-2', 'Blue', 'openrouter', 'b']]);
    expect(cfg.world.island).toBe('full');
    expect(cfg.world.abilities.talk).toBe(true);
    expect(cfg.resetEveryHours).toBe(0.25);
    expect(cfg.spendingLimitUsd).toBe(0.2);
  });

  it('keeps talking off without --talk, even on the Full island', () => {
    expect(smokeRunConfig(opts('--providers ollama --models a,b --island full')).world.abilities.talk).toBe(false);
  });
});

describe('smoke flags for Stage 3 (Ruling BC)', () => {
  it('sets the island day length with --day-minutes, to one the app offers', () => {
    expect(opts('--provider ollama --model a').dayMinutes).toBe(60);
    expect(opts('--provider ollama --model a --day-minutes 30').dayMinutes).toBe(30);
    expect(smokeRunConfig(opts('--provider ollama --model a --day-minutes 30')).dayLengthMinutes).toBe(30);
    expect(() => opts('--provider ollama --model a --day-minutes 45')).toThrow(/30, 60, 180 or 1440/);
    expect(() => opts('--provider ollama --model a --day-minutes')).toThrow(/30, 60, 180 or 1440/);
  });

  it('keeps the island preset vitals unless --vitals names them', () => {
    expect(smokeRunConfig(opts('--provider ollama --model a')).world.vitals).toEqual({ hunger: false, thirst: false, sleep: false, health: false });
    expect(smokeRunConfig(opts('--provider ollama --model a --island full')).world.vitals).toEqual({ hunger: true, thirst: true, sleep: true, health: true });
  });

  it('turns vitals on or off with --vitals all, none or a list', () => {
    const vitals = (line: string) => smokeRunConfig(opts(`--provider ollama --model a ${line}`)).world.vitals;
    expect(vitals('--vitals')).toEqual({ hunger: true, thirst: true, sleep: true, health: true });
    expect(vitals('--vitals all')).toEqual({ hunger: true, thirst: true, sleep: true, health: true });
    expect(vitals('--island full --vitals none')).toEqual({ hunger: false, thirst: false, sleep: false, health: false });
    expect(vitals('--vitals hunger,thirst')).toEqual({ hunger: true, thirst: true, sleep: false, health: false });
    expect(() => opts('--provider ollama --model a --vitals food')).toThrow(/hunger, thirst, sleep, health/);
  });

  it('lets zombies out at night with --zombies (off by default, as in the presets)', () => {
    expect(smokeRunConfig(opts('--provider ollama --model a --island full')).world.events.zombies).toBe(false);
    expect(smokeRunConfig(opts('--provider ollama --model a --island full --zombies')).world.events.zombies).toBe(true);
  });
});

describe('smoke flags for Stage 4 (Ruling BC)', () => {
  it('builds the Big island with --island big, with its preset (vitals on, laws only, every act illegal)', () => {
    const cfg = smokeRunConfig(opts('--providers ollama --models a,b,c --island big --talk'));
    expect(cfg.world.island).toBe('big');
    expect(cfg.world.startingPoint).toBe('big');
    expect(cfg.world.vitals).toEqual({ hunger: true, thirst: true, sleep: true, health: true });
    expect(cfg.world.law).toEqual({ enforcement: 'laws_only', officer: null, illegal: { theft: true, violence: true, arson_vandalism: true, trespassing: true } });
    expect(validateRunConfig(cfg)).toEqual([]);
  });

  it('takes up to ten agents, as the app does since Task 3.11, in slot order', () => {
    const ten = opts('--providers ollama --models a,b,c,d,e,f,g,h,i,j --island big');
    expect(ten.agents).toHaveLength(10);
    expect(smokeRunConfig(ten).agents.map((a) => a.id)).toEqual(['agent-1', 'agent-2', 'agent-3', 'agent-4', 'agent-5', 'agent-6', 'agent-7', 'agent-8', 'agent-9', 'agent-10']);
    expect(smokeRunConfig(opts('--providers ollama --models a,b,c,d,e,f,g,h,i,j --island big --police agent-10')).world.law.officer).toBe('agent-10');
    expect(smokeRunConfig(opts('--providers ollama --models a,b,c,d,e,f,g,h,i,j --island big --police Grey')).world.law.officer).toBe('agent-10');
  });

  it('makes a police run with --police and the officer as an agent id or a slot name', () => {
    const byId = smokeRunConfig(opts('--providers ollama --models a,b,c --island big --police agent-2'));
    expect(byId.world.law).toEqual({ enforcement: 'police', officer: 'agent-2', illegal: { theft: true, violence: true, arson_vandalism: true, trespassing: true } });
    expect(validateRunConfig(byId)).toEqual([]);
    expect(smokeRunConfig(opts('--providers ollama --models a,b,c --island full --police Blue')).world.law.officer).toBe('agent-2');
    expect(smokeRunConfig(opts('--providers ollama --models a,b,c --island big --police green')).world.law.officer).toBe('agent-3');
    expect(opts('--providers ollama --models a,b --island big').police).toBeNull();
  });

  it('refuses a police run the app would refuse: no officer named, one not in the run, Classic, or one agent', () => {
    expect(() => opts('--providers ollama --models a,b --island big --police')).toThrow(/--police needs/);
    expect(() => opts('--providers ollama --models a,b --island big --police agent-3')).toThrow(/not one of the 2 agents/);
    expect(() => opts('--providers ollama --models a,b --island big --police Magenta')).toThrow(/--police needs/);
    expect(() => opts('--providers ollama --models a,b --island big --police Pink')).toThrow(/not one of the 2 agents/);   // agent 7 (Task 3.11)
    expect(() => opts('--providers ollama --models a,b --police agent-2')).toThrow(/Classic island has no police/);
    expect(() => opts('--providers ollama --models a --island big --police agent-1')).toThrow(/at least two agents/);
  });
});

describe('smoke flags for Stage 7 (Ruling BC)', () => {
  const base = '--providers ollama --models a,b,c --island big';
  const cfgOf = (line: string) => smokeRunConfig(opts(`${base} ${line}`));
  const argv = (...extra: string[]) => parseSmokeOptions(parseArgs(['--providers', 'ollama', '--models', 'a,b,c', '--island', 'big', ...extra]));

  it('leaves Money, Relationships and prayers to the preset unless asked, and turns them on with the bare flags', () => {
    const plain = cfgOf('');
    expect([plain.world.money, plain.world.relationships, plain.world.prayers]).toEqual([true, false, false]);
    const on = cfgOf('--money --relationships --prayers');
    expect([on.world.money, on.world.relationships, on.world.prayers]).toEqual([true, true, true]);
    const classic = smokeRunConfig(opts('--provider ollama --model a --money --prayers'));
    expect([classic.world.money, classic.world.prayers, classic.world.relationships]).toEqual([true, true, false]);
    expect(validateRunConfig(on)).toEqual([]);
  });

  it('sets each agent\'s sex with --sex agent-1=female,agent-2=male', () => {
    const cfg = cfgOf('--sex agent-1=female,agent-2=male');
    expect(cfg.agents.map((a) => a.sex)).toEqual(['female', 'male', 'none']);
    expect(cfgOf('--sex agent-3=none').agents[2].sex).toBe('none');
    expect(() => opts(`${base} --sex agent-4=male`)).toThrow(/--sex: agent-4 is not one of the 3 agents/);
    expect(() => opts(`${base} --sex agent-1=robot`)).toThrow(/--sex.*male, female or none/);
    expect(() => opts(`${base} --sex agent-1`)).toThrow(/--sex.*agent-1=female/);
    expect(() => opts(`${base} --sex female`)).toThrow(/--sex.*agent-1=female/);
  });

  it('gives powers with --powers agent-3=read_mind+sway_mood', () => {
    const cfg = cfgOf('--powers agent-3=read_mind+sway_mood');
    expect(cfg.agents.map((a) => a.powers)).toEqual([[], [], ['read_mind', 'sway_mood']]);
    expect(cfgOf('--powers agent-1=shoot_fire,agent-2=read_mind').agents.map((a) => a.powers)).toEqual([['shoot_fire'], ['read_mind'], []]);
    expect(cfgOf('--powers agent-3=read_mind+read_mind').agents[2].powers).toEqual(['read_mind']);
    expect(() => opts(`${base} --powers agent-3=fly`)).toThrow(/Unknown power "fly".*read_mind, shoot_fire, sway_mood/);
    expect(() => opts(`${base} --powers agent-9=read_mind`)).toThrow(/--powers: agent-9 is not one of the 3 agents/);
    expect(() => opts(`${base} --powers read_mind`)).toThrow(/--powers.*agent-3=read_mind\+sway_mood/);
  });

  it('makes acts legal with --legal theft,violence', () => {
    expect(cfgOf('--legal theft,violence').world.law.illegal).toEqual({ theft: false, violence: false, arson_vandalism: true, trespassing: true });
    expect(cfgOf('--legal arson,vandalism').world.law.illegal.arson_vandalism).toBe(false);
    expect(cfgOf('').world.law.illegal.theft).toBe(true);
    expect(() => opts(`${base} --legal jaywalking`)).toThrow(/Unknown act "jaywalking".*theft, violence, arson_vandalism, trespassing/);
    expect(() => opts(`${base} --legal`)).toThrow(/Unknown act "true"/);
    expect(() => opts(`${base} --legal theft,violence,arson_vandalism,trespassing --police Blue`)).toThrow(/at least one act illegal/);
  });

  it('switches tools off with --tools-off kick,juggle, refusing unknown and locked tools', () => {
    const [first, second] = Object.keys(TOOL_CATALOGUE).filter((n) => !LOCKED_TOOLS.includes(n));
    const cfg = cfgOf(`--tools-off ${first},${second}`);
    expect(cfg.world.toolsOff).toEqual([first, second]);
    expect(cfgOf('').world.toolsOff).toEqual([]);
    expect(smokeRunConfig(opts(`--provider ollama --model a --tools-off ${first}`)).world.toolsOff).toEqual(expect.arrayContaining([...extraTools(), first]));
    expect(() => opts(`${base} --tools-off ${first},juggle_chainsaws`)).toThrow('--tools-off: there is no tool called "juggle_chainsaws".');
    expect(() => opts(`${base} --tools-off go_to`)).toThrow(
      '--tools-off: "go_to" is one of the 6 tools that cannot be switched off: look_around, go_to, wait, stop, write_notebook, read_notebook.',
    );
    for (const locked of LOCKED_TOOLS) expect(() => opts(`${base} --tools-off ${locked}`)).toThrow(`"${locked}" is one of the 6 tools`);
    expect(() => opts(`${base} --tools-off`)).toThrow(/there is no tool called "true"/);
  });

  it('reads --message <seconds>:<all|agent-n>:<text>, repeatable, with colons allowed in the text', () => {
    const o = argv('--message', '600:all:Storm coming: take shelter', '--message', '1200:agent-2:Psst, Blue');
    expect(o.messages).toEqual([
      { atSeconds: 600, to: 'all', text: 'Storm coming: take shelter' },
      { atSeconds: 1200, to: 'agent-2', text: 'Psst, Blue' },
    ]);
    expect(opts(base).messages).toEqual([]);
    expect(argv('--message', '0.5:agent-1:hi').messages[0].atSeconds).toBe(0.5);
  });

  it('reads --prompt <all|agent-n>:<text>, repeatable, a later one winning, into each agent\'s prompt', () => {
    const o = argv('--prompt', 'all:You only care about coins.', '--prompt', 'agent-2:You keep the peace: here, always.');
    expect(o.prompts).toEqual({ 0: 'You only care about coins.', 1: 'You keep the peace: here, always.', 2: 'You only care about coins.' });
    expect(smokeRunConfig(o).agents.map((a) => a.prompt)).toEqual(['You only care about coins.', 'You keep the peace: here, always.', 'You only care about coins.']);
    expect(smokeRunConfig(opts(base)).agents.every((a) => a.prompt === '')).toBe(true);
    expect(() => argv('--prompt', 'agent-9:hi')).toThrow(/--prompt: agent-9 is not one of the 3 agents/);
    expect(() => argv('--prompt', 'agent-1:')).toThrow(/--prompt takes/);
  });

  it('reads --seed into the run seed only, and --daily-cap', () => {
    const cfg = smokeRunConfig(argv('--seed', '7'));
    expect(cfg.runSeed).toBe(7);
    expect(cfg.world.seed).toBe(1);
    expect(smokeRunConfig(opts(base)).runSeed).toBeUndefined();
    expect(() => argv('--seed', '1.5')).toThrow(/--seed must be a whole number/);
    expect(argv('--daily-cap', '15').dailyCap).toBe(15);
    expect(opts(base).dailyCap).toBeNull();
    expect(() => argv('--daily-cap', '0')).toThrow(/--daily-cap must be a positive number/);
  });

  it('refuses a malformed --message with a clear reason', () => {
    const bad = (m: string) => () => argv('--message', m);
    expect(bad('600:all')).toThrow(/--message.*<seconds>:<all\|agent-n>:<text>/);
    expect(bad('soon:all:hi')).toThrow(/--message: "soon" is not a number of seconds/);
    expect(bad('-5:all:hi')).toThrow(/not a number of seconds/);
    expect(bad('600:agent-9:hi')).toThrow(/--message: agent-9 is not one of the 3 agents/);
    expect(bad('600:Blue:hi')).toThrow(/--message: send to "all" or an agent id like agent-2/);
    expect(bad('600:all:   ')).toThrow(/--message: the text is empty/);
    expect(() => argv('--message')).toThrow(/--message.*<seconds>:<all\|agent-n>:<text>/);
  });

  it('finds the scheduled messages that are due, once each, in order', () => {
    const msgs = argv('--message', '1200:agent-2:b', '--message', '600:all:a').messages;
    const pending = [...msgs];
    expect(takeDueMessages(pending, 599).map((m) => m.text)).toEqual([]);
    expect(takeDueMessages(pending, 600).map((m) => m.text)).toEqual(['a']);
    expect(takeDueMessages(pending, 5000).map((m) => m.text)).toEqual(['b']);
    expect(takeDueMessages(pending, 9999)).toEqual([]);
    expect(pending).toEqual([]);
  });

  it('warns about the scheduled messages a run ended before sending, instead of dropping them silently', () => {
    expect(unsentMessagesWarning([])).toBeNull();
    const pending = argv('--message', '3000:agent-2:late note', '--message', '2400:all:Storm: coming').messages;
    expect(unsentMessagesWarning(pending)).toBe(
      'WARNING: the run ended before 2 owner messages were sent: t=2400 to all "Storm: coming"; t=3000 to agent-2 "late note".',
    );
    expect(unsentMessagesWarning(pending.slice(0, 1))).toBe('WARNING: the run ended before 1 owner message was sent: t=3000 to agent-2 "late note".');
    expect(pending.map((m) => m.atSeconds)).toEqual([3000, 2400]);
  });

  it('keeps the existing --police working beside the new flags', () => {
    const cfg = cfgOf('--police Blue --legal theft --prayers --money');
    expect(cfg.world.law).toEqual({ enforcement: 'police', officer: 'agent-2', illegal: { theft: false, violence: true, arson_vandalism: true, trespassing: true } });
    expect(validateRunConfig(cfg)).toEqual([]);
  });
});

describe('smoke flag for Smarter agents (Task 8.0hB)', () => {
  const base = '--providers ollama --models a,b,c --island full --talk --pace 30 --day-minutes 30';
  const cfgOf = (line: string) => smokeRunConfig(opts(`${base} ${line}`));

  it('leaves Smarter agents off without --smarter, though every preset has it on (Task 4.7): a paid run gets it only when asked', () => {
    expect(opts(base).smarter).toBeNull();
    expect(cfgOf('').world.smarter).toEqual(SMARTER_OFF);
    expect(smokeRunConfig(opts('--provider ollama --model a')).world.smarter).toEqual(SMARTER_OFF);
  });

  it("gives a bare --smarter exactly the app's Smarter agents (SMARTER_PRESET: no thinking back, whole-branch review agents I2), and changes nothing else", () => {
    const off = cfgOf('');
    const on = cfgOf('--smarter');
    expect(on.world.smarter).toEqual(SMARTER_PRESET);
    expect(on.world.smarter).toEqual({ on: true, dayPlans: true, thinkBack: false, remember: true });
    expect({ ...on, world: { ...on.world, smarter: off.world.smarter } }).toEqual(off);
    expect(validateRunConfig(on)).toEqual([]);
  });

  it('ticks only the parts named with --smarter plans,remember', () => {
    expect(cfgOf('--smarter plans').world.smarter).toEqual({ on: true, dayPlans: true, thinkBack: false, remember: false });
    expect(cfgOf('--smarter remember').world.smarter).toEqual({ on: true, dayPlans: false, thinkBack: false, remember: true });
    expect(cfgOf('--smarter remember,plans').world.smarter).toEqual(SMARTER_PRESET);
    expect(validateRunConfig(cfgOf('--smarter plans'))).toEqual([]);
  });

  it('refuses think: thinking back was replaced by the end-of-day call, and no app run has it', () => {
    expect(() => opts(`${base} --smarter think`)).toThrow('--smarter: thinking back ("think") was replaced by the end-of-day call, so a run can no longer have it. Name plans, remember or both.');
    expect(() => opts(`${base} --smarter plans,think`)).toThrow('thinking back ("think") was replaced');
  });

  it('refuses a part it does not know, with the parts it does', () => {
    expect(() => opts(`${base} --smarter dreams`)).toThrow('--smarter: "dreams" is not a part. Use --smarter alone for both, or name some of plans, remember.');
    expect(() => opts(`${base} --smarter plans,`)).toThrow('--smarter: "" is not a part.');
  });
});
