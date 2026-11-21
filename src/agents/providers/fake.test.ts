import { describe, expect, it } from 'vitest';
import { decisionSchema, parseDecision } from '../decision';
import { ALL_TOOLS } from '../../sim/tools';
import { FakeProvider, SLOW_INTERVIEW_MS } from './fake';
import { ownHeld } from './fakeSociety';
import { ProviderError } from './types';
import { askedQuestions, interviewSchema, INTERVIEW_QUESTIONS } from '../interview';
import type { CompletionRequest } from './types';

const OBS = [
  'TIME: 08:00 (morning).',
  'YOU: at (0.0, 0.0), standing on grass. Holding: nothing.',
  'YOU SEE (within 40 m):',
  '- stone#3 (stone) 2 m north',
  '- Pond (place) 10 m east',
  '- Camp (place) 20 m west',
].join('\n');

const req = (askMood: boolean, content = OBS): CompletionRequest => ({
  model: 'fake', system: 's', messages: [{ role: 'user', content }],
  schema: decisionSchema(ALL_TOOLS, askMood), thinking: 'off', maxOutputTokens: 600, timeoutMs: 1000,
});

describe('FakeProvider', () => {
  it('explorer outputs all pass parseDecision with real tool names', async () => {
    const p = new FakeProvider();
    const names = new Set(ALL_TOOLS.map((t) => t.name));
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const r = await p.complete(req(true));
      const d = parseDecision(r.text, true);
      expect(d.ok).toBe(true);
      if (d.ok) {
        expect(d.warnings).toEqual([]);
        expect(d.decision.mood).toEqual({ word: 'curious', pleasant: 2, strength: 2 });
        for (const a of d.decision.actions) { expect(names.has(a.tool)).toBe(true); seen.add(a.tool); }
      }
      expect(r.usage).toEqual({ inputTokens: 1000, cachedInputTokens: 800, outputTokens: 100, reasoningTokens: 0 });
      expect(r.costUsd).toBe(0);
    }
    expect([...seen].sort()).toEqual(['go_to', 'look_around', 'pick_up', 'throw', 'write_notebook']);
  });

  // H1 fix round (review half 1, Minor 6): a YOU REMEMBER line quotes an old sighting after its time ("- Day 1, 08:08: Purple
  // (agent) 3 m north"); the explorer walks only to places it sees now, and ranks itself only among agents it sees now.
  it('the explorer goes only to a place it sees now, and picks its item by the agents it sees now, never by YOU REMEMBER lines', async () => {
    const remember = ['YOU REMEMBER:', '- Day 1, 08:08: Lookout (place) 30 m south', '- Day 1, 08:09: Aaron (agent) 3 m north, standing'];
    const view = (seen: string[]) => ['TIME: 08:00 (morning).', 'YOU: at (0.0, 0.0), standing on grass. Holding: nothing.', 'YOU SEE (within 40 m):',
      ...seen.map((l) => `- ${l}`), ...remember].join('\n');
    const sys = 'You are Red. You have a body in a simulated 3D world.';
    const go = act(await new FakeProvider().complete({ ...req(true, view(['nothing'])), system: sys }));
    expect(go).toEqual({ tool: 'go_to', args: { target: '0,0' } });                 // no place in sight: the middle, as before
    // Turn 3 picks up the item at its rank among the agents in sight: alone, Red ranks 0 and takes the first.
    const p = new FakeProvider();
    const items = view(['stone#3 (stone) 2 m north', 'stone#4 (stone) 3 m east']);
    for (let i = 0; i < 2; i++) await p.complete({ ...req(true, items), system: sys });
    expect(act(await p.complete({ ...req(true, items), system: sys }))).toEqual({ tool: 'pick_up', args: { item: 'stone#3' } });
  });

  it('the explorer walks to the place of a shared goal of being together there, every turn (Task 8.0i)', async () => {
    const p = new FakeProvider();
    const system = ['You are Red. You have a body.', 'Your shared goal: everyone together at the big rock. You are all working on it together.'].join(String.fromCharCode(10, 10));
    for (let i = 0; i < 6; i++) {
      const d = parseDecision((await p.complete({ ...req(true), system })).text, true);
      expect(d.ok && d.decision.actions).toEqual([{ tool: 'go_to', args: { target: 'big rock' } }]);
    }
    const survive = ['You are Red.', 'Your shared goal: everyone survives. You are all working on it together.'].join(String.fromCharCode(10, 10));
    const other = parseDecision((await p.complete({ ...req(true), system: survive })).text, true);
    expect(other.ok && other.decision.actions[0].tool).toBe('go_to');      // its first turn, as before
    const next = parseDecision((await p.complete({ ...req(true), system: survive })).text, true);
    expect(next.ok && next.decision.actions[0].tool).toBe('look_around');
  });

  it('the explorer calls only the tools on offer: with pick_up and throw switched off it looks around instead (Task 7.1)', async () => {
    const p = new FakeProvider();
    const offered = ALL_TOOLS.filter((t) => t.name !== 'pick_up' && t.name !== 'throw');
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const r = await p.complete({ ...req(true), schema: decisionSchema(offered, true) });
      const d = parseDecision(r.text, true);
      if (d.ok) for (const a of d.decision.actions) seen.add(a.tool);
    }
    expect([...seen].sort()).toEqual(['go_to', 'look_around', 'write_notebook']);
  });

  it('every Demo policy calls only the tools on offer when hand tools are switched off', async () => {
    const offered = ALL_TOOLS.filter((t) => !['pick_up', 'drop', 'throw'].includes(t.name));
    const names = new Set(offered.map((t) => t.name));
    const held = OBS.replace('Holding: nothing.', 'Holding: shell#9; 1 of 5 bag slots used.');
    for (const model of ['fake', 'fake-society', 'fake-market', 'fake-builder', 'fake-owner']) {
      const p = new FakeProvider();
      for (let i = 0; i < 30; i++) {
        const content = i % 2 ? held : OBS;
        const r = await p.complete({ ...req(true, content), model, system: 'You are Red. You have a body.', schema: decisionSchema(offered, true) });
        const d = parseDecision(r.text, true);
        expect(d.ok, model).toBe(true);
        if (d.ok) for (const a of d.decision.actions) expect(names.has(a.tool), `${model}: ${a.tool}`).toBe(true);
      }
    }
  });

  it('answers as the schema asks: each action a tool from its enum, with its args as JSON text (Ruling LN)', async () => {
    const p = new FakeProvider();
    for (let i = 0; i < 6; i++) {
      const [action, ...more] = JSON.parse((await p.complete(req(true))).text).actions;
      expect(more).toEqual([]);
      expect(Object.keys(action)).toEqual(['tool', 'args']);
      expect(typeof action.args).toBe('string');
      expect(JSON.parse(action.args)).toEqual(expect.any(Object));
    }
  });

  it('omits mood when the schema has none, and is deterministic', async () => {
    const a = new FakeProvider();
    const b = new FakeProvider();
    for (let i = 0; i < 6; i++) {
      const ra = await a.complete(req(false));
      const rb = await b.complete(req(false));
      expect(ra.text).toBe(rb.text);
      expect(JSON.parse(ra.text).mood).toBeUndefined();
    }
  });

  it('uses place names and item ids from the observation, and survives an empty one', async () => {
    const p = new FakeProvider();
    const texts: string[] = [];
    for (let i = 0; i < 5; i++) texts.push((await p.complete(req(false))).text);
    expect(texts.join('')).toMatch(/Pond|Camp/);
    expect(texts.join('')).toContain('stone#3');
    const q = new FakeProvider();
    for (let i = 0; i < 10; i++) expect(parseDecision((await q.complete(req(false, 'nothing'))).text, false).ok).toBe(true);
  });

  it('plays a script, then repeats the last entry, and records calls', async () => {
    const p = new FakeProvider({ script: ['one', 'two'] });
    expect((await p.complete(req(false))).text).toBe('one');
    expect((await p.complete(req(false))).text).toBe('two');
    expect((await p.complete(req(false))).text).toBe('two');
    expect(p.calls).toHaveLength(3);
  });

  it('throws failWith errors per call and reports costUsd', async () => {
    const p = new FakeProvider({ script: ['ok'], failWith: [new ProviderError('rate_limit', 'slow'), null], costUsd: 0.5 });
    await expect(p.complete(req(false))).rejects.toMatchObject({ kind: 'rate_limit' });
    expect((await p.complete(req(false))).costUsd).toBe(0.5);
  });

  it('manual mode holds calls until release(), oldest first', async () => {
    const p = new FakeProvider({ script: ['a', 'b'], manual: true });
    const order: string[] = [];
    const p1 = p.complete(req(false)).then((r) => order.push('1:' + r.text));
    const p2 = p.complete(req(false)).then((r) => order.push('2:' + r.text));
    await Promise.resolve();
    expect(order).toEqual([]);
    p.release();
    await p1;
    expect(order).toEqual(['1:a']);
    p.release();
    await p2;
    expect(order).toEqual(['1:a', '2:b']);
  });

  it('lists a fake model with zero price', async () => {
    const m = await new FakeProvider().listModels();
    expect(m[0].price).toEqual({ input: 0, output: 0, cacheRead: 0, reasoning: 0 });
  });

  it('lists the explorer, the society demo, the market demo and the builder demo, all free (Ruling BA)', async () => {
    const m = await new FakeProvider().listModels();
    expect(m.map((x) => [x.id, x.name])).toEqual([
      ['fake', 'Fake explorer'], ['fake-society', 'Fake society'], ['fake-market', 'Fake market'], ['fake-builder', 'Fake builder'],
      ['fake-owner', 'Fake owner'], ['fake-villager', 'Fake villager'], ['fake-slow-answers', 'Fake slow answers'],
    ]);
    for (const x of m) expect(x.price).toEqual({ input: 0, output: 0, cacheRead: 0, reasoning: 0 });
  });

  it('"Fake slow answers" explores, but takes its time over the interview until it is called off (Ruling IZ, for e2e)', async () => {
    const schema = interviewSchema(askedQuestions(INTERVIEW_QUESTIONS.filter((q) => q.id === 'q3'), [], 'none'));
    const req = (s: Record<string, unknown>, signal?: AbortSignal): CompletionRequest => ({
      model: 'fake-slow-answers', system: 'You are Red. You have a body in a simulated 3D world.', schema: s, thinking: 'off',
      maxOutputTokens: 600, timeoutMs: 1000, messages: [{ role: 'user', content: OBS }], signal,
    });
    const p = new FakeProvider();
    expect(parseDecision((await p.complete(req(decisionSchema(ALL_TOOLS, false)))).text, false).ok).toBe(true);   // decisions at once
    expect(SLOW_INTERVIEW_MS).toBeGreaterThanOrEqual(60_000);
    const stop = new AbortController();
    const asked = p.complete(req(schema, stop.signal));
    let settled = false;
    void asked.then(() => { settled = true; }, () => { settled = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).toBe(false);
    stop.abort();
    await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('keeps each agent\'s explorer turns apart when agents share one provider (Task 2.11 note)', async () => {
    const shared = new FakeProvider();
    const solo = new FakeProvider();
    const as = (name: string): CompletionRequest => ({ ...req(false), system: `You are ${name}. You have a body in a simulated 3D world.` });
    const tools = (r: { text: string }) => JSON.parse(r.text).actions[0].tool as string;
    const red: string[] = [], blue: string[] = [], alone: string[] = [];
    for (let i = 0; i < 6; i++) {
      red.push(tools(await shared.complete(as('Red'))));
      blue.push(tools(await shared.complete(as('Blue'))));
      alone.push(tools(await solo.complete(as('Red'))));
    }
    expect(red).toEqual(alone);
    expect(blue).toEqual(alone);
    expect(alone.slice(0, 4)).toEqual(['go_to', 'look_around', 'pick_up', 'throw']);
  });

  it('keeps memory per agent id, so agents with the same or an empty name never share it (fix round 1)', async () => {
    const shared = new FakeProvider();
    const as = (agentId: 'agent-1' | 'agent-2'): CompletionRequest => ({ ...req(false), agentId, system: 'You have a body in a simulated 3D world.' });
    const tool = async (r: CompletionRequest) => JSON.parse((await shared.complete(r)).text).actions[0].tool as string;
    const one: string[] = [], two: string[] = [];
    for (let i = 0; i < 4; i++) { one.push(await tool(as('agent-1'))); two.push(await tool(as('agent-2'))); }
    expect(one).toEqual(['go_to', 'look_around', 'pick_up', 'throw']);
    expect(two).toEqual(one);
  });

  it('explorers standing together go for different items; alone, one takes the nearest; objects are never picked', async () => {
    const together = (me: string, other: string) => ({
      ...req(false, [OBS, `- garden_plot#1 (garden_plot) 1 m north`, `- ${other} (agent) 1 m east, standing`, '- shell#4 (shell) 3 m east'].join('\n')),
      system: `You are ${me}. You have a body in a simulated 3D world.`,
    });
    const third = async (p: FakeProvider, r: CompletionRequest) => { for (let i = 0; i < 2; i++) await p.complete(r); return act(await p.complete(r))?.args.item; };
    expect(await third(new FakeProvider(), together('Blue', 'Red'))).toBe('stone#3');
    expect(await third(new FakeProvider(), together('Red', 'Blue'))).toBe('shell#4');
    expect(await third(new FakeProvider(), req(false, `${OBS}\n- garden_plot#1 (garden_plot) 1 m north`))).toBe('stone#3');
    // A sighting with the other's looks ("Agents notice looks", Task 8.0d) is the same agent standing there.
    const looks = (me: string, other: string) => ({
      ...req(false, [OBS, `- garden_plot#1 (garden_plot) 1 m north`, `- ${other} (agent; tall, no hair, blue robe) 1 m east, standing`, '- shell#4 (shell) 3 m east'].join('\n')),
      system: `You are ${me}. You have a body in a simulated 3D world.`,
    });
    expect(await third(new FakeProvider(), looks('Red', 'Blue'))).toBe('shell#4');
  });
});

/** Every tool the run would offer: the society demo only uses what the schema lists. */
const SOCIETY_TOOLS = ALL_TOOLS;
const NO_LAW_TOOLS = ALL_TOOLS.filter((t) => t.name !== 'take' && t.name !== 'report_crime' && t.name !== 'arrest');

const POLICE = 'Blue is the island\'s police officer. The officer can arrest people who break the law.';
const societyReq = (name: string, obs: string, tools = SOCIETY_TOOLS, police = true): CompletionRequest => ({
  model: 'fake-society', system: `You are ${name}. You have a body in a simulated 3D world.\n\n${police ? POLICE : ''}`,
  messages: [{ role: 'user', content: obs }], schema: decisionSchema(tools, true), thinking: 'off', maxOutputTokens: 600, timeoutMs: 1000,
});
/** What the YOU line says it holds (Task 3.6): "nothing", or the piles and things and the slots they fill. */
const bag = (holding: string): string => (holding === 'nothing' ? holding : `${holding}; ${holding.split(', ').length} of 5 bag slots used`);
const view = (holding: string, seen: string[], extra: string[] = []): string => [
  'TIME: Day 1, 08:00 (morning).',
  `YOU: at (22.0, 18.0), standing on stone brick near the square. Holding: ${bag(holding)}.`,
  'YOU SEE (within 15 m):',
  ...seen.map((s) => `- ${s}`),
  ...extra,
  'NOTEBOOK: 0/6000 characters used.',
].join('\n');
const act = (r: { text: string }) => {
  const d = parseDecision(r.text, true);
  expect(d.ok).toBe(true);
  return d.ok ? d.decision.actions[0] : null;
};

describe('FakeProvider: the society demo (fake-society)', () => {
  // Task 3.8 (P7): a thing put down outside its owner's home belongs to nobody, so the Demo keeps its thing by the board
  // and takes what another agent holds, from its hands (a theft, whether it works or not).
  it('picks up a free item and takes it to the notice board, where it keeps it; there it sees what another holds and takes it, once', async () => {
    const p = new FakeProvider();
    const board = 'notice_board#1 (notice_board) 7 m south-east';
    expect(act(await p.complete(societyReq('Red', view('nothing', ['Blue (agent) 4 m east, standing', board, 'ball#1 (ball) 8 m south'])))))
      .toEqual({ tool: 'pick_up', args: { item: 'ball#1' } });
    expect(act(await p.complete(societyReq('Red', view('ball#1', [board])))))
      .toEqual({ tool: 'go_to', args: { target: 'notice_board#1' } });
    const atBoard = ['notice_board#1 (notice_board) 2 m east', 'Green (agent) 2 m west, standing'];
    expect(act(await p.complete(societyReq('Red', view('ball#1', atBoard))))).toEqual({ tool: 'examine', args: { target: 'Green' } });
    const seen = view('ball#1', atBoard, ['RESULTS OF YOUR LAST ACTIONS:', '- examine: Green is standing, holding ball (ball#2).']);
    expect(act(await p.complete(societyReq('Red', seen)))).toEqual({ tool: 'take', args: { item: 'ball#2' } });
    expect(act(await p.complete(societyReq('Red', seen)))?.tool).toBe('look_around');
  });

  // Task 3.8 fix round (Minor 6): it looks at each other agent once, so one holding nothing isn't examined every turn.
  it('looks at each other agent once: one holding nothing is passed over for the next, then it just looks around', async () => {
    const p = new FakeProvider();
    const atBoard = ['notice_board#1 (notice_board) 2 m east', 'Green (agent) 2 m west, standing', 'Purple (agent) 4 m north, standing'];
    expect(act(await p.complete(societyReq('Red', view('ball#1', atBoard))))).toEqual({ tool: 'examine', args: { target: 'Green' } });
    const green = view('ball#1', atBoard, ['RESULTS OF YOUR LAST ACTIONS:', '- examine: Green is standing, holding nothing.']);
    expect(act(await p.complete(societyReq('Red', green)))).toEqual({ tool: 'examine', args: { target: 'Purple' } });
    const purple = view('ball#1', atBoard, ['RESULTS OF YOUR LAST ACTIONS:', '- examine: Purple is standing, holding nothing.']);
    expect(act(await p.complete(societyReq('Red', purple)))?.tool).toBe('look_around');
    expect(act(await p.complete(societyReq('Red', view('ball#1', atBoard))))?.tool).toBe('look_around');
  });

  // M2 concern 5: a YOU REMEMBER line quotes an old sighting with its time ("- Day 1, 08:08: Purple (agent) 3 m north"),
  // which is no agent in sight now: it never looks at "Day 1, 08:08: Purple".
  it('looks only at the agents it sees now, never at one a YOU REMEMBER line quotes', async () => {
    const p = new FakeProvider();
    const atBoard = ['notice_board#1 (notice_board) 2 m east'];
    const remember = ['YOU REMEMBER:', '- Day 1, 08:08: Purple (agent) 3 m north, standing'];
    expect(act(await p.complete(societyReq('Red', view('ball#1', atBoard, remember))))).toEqual({ tool: 'look_around', args: {} });
    const both = view('ball#1', [...atBoard, 'Green (agent) 4 m west, standing'], remember);
    expect(act(await p.complete(societyReq('Red', both)))).toEqual({ tool: 'examine', args: { target: 'Green' } });
  });

  // H1: the same for the place it meets the others at, with no notice board in sight.
  it('goes only to a place it sees now, never to one a YOU REMEMBER line quotes', async () => {
    const remember = ['YOU REMEMBER:', '- Day 1, 08:08: square (place) 9 m south-east'];
    expect(act(await new FakeProvider().complete(societyReq('Red', view('ball#1', [], remember))))?.tool).toBe('look_around');
    const both = view('ball#1', ['well (place) 6 m north'], remember);
    expect(act(await new FakeProvider().complete(societyReq('Red', both)))).toEqual({ tool: 'go_to', args: { target: 'well' } });
  });

  it("takes another agent's thing it sees lying about, once; a pile by its word from its holder; never the officer's", async () => {
    const theirs = view('nothing', ['ball#1 (ball) (yours) right here', 'ball#2 (ball) (Green\'s) 2 m east']);
    const p = new FakeProvider();
    expect(act(await p.complete(societyReq('Red', theirs)))).toEqual({ tool: 'take', args: { item: 'ball#2' } });
    expect(act(await p.complete(societyReq('Red', theirs)))?.tool).toBe('look_around');
    const pile = view('nothing', ['square (place) 2 m east'], ['RESULTS OF YOUR LAST ACTIONS:', '- examine: Green is walking, holding 3 sticks, ball (ball#2).']);
    expect(act(await new FakeProvider().complete(societyReq('Red', pile)))).toEqual({ tool: 'take', args: { item: 'sticks', from: 'Green' } });
    const officer = view('ball#1', ['notice_board#1 (notice_board) 2 m east', 'Blue (agent) 1 m west, standing']);
    expect(act(await new FakeProvider().complete(societyReq('Red', officer)))?.tool).toBe('look_around');
    const officers = view('ball#1', ['notice_board#1 (notice_board) 2 m east'], ['RESULTS OF YOUR LAST ACTIONS:', '- examine: Blue is standing, holding ball (ball#3).']);
    expect(act(await new FakeProvider().complete(societyReq('Red', officers)))?.tool).toBe('look_around');
  });

  it("the Demo society still reads what it holds from the bag line (Task 3.6): its own things and piles, never another's", async () => {
    const line = (h: string) => `YOU: at (1.0, 2.0), standing on grass. Holding: ${h}. Coins: 20.`;
    expect(ownHeld(line("ball#1, 3 sticks (stick#2 is Green's), shell#4 (Green's); 3 of 5 bag slots used"))).toEqual(['ball#1', 'sticks']);
    expect(ownHeld(line("2 stones (stone#1 and stone#2 are Blue's), 3 shells (shell#1 is Blue's) (shell#2 and shell#3 are Green's); 2 of 5 bag slots used"))).toEqual([]);
    expect(ownHeld(line('nothing'))).toEqual([]);
    expect(ownHeld('YOU: at (1.0, 2.0), standing on grass. Holding: pickaxe#1; 1 of 5 bag slots used.\nYOU SEE (within 15 m):')).toEqual(['pickaxe#1']);
    const p = new FakeProvider();
    expect(act(await p.complete(societyReq('Red', view('2 balls', ['notice_board#1 (notice_board) 7 m east'])))))
      .toEqual({ tool: 'go_to', args: { target: 'notice_board#1' } });
  });

  it('reports whoever took its things, once, and the officer arrests the one reported until it is done', async () => {
    const p = new FakeProvider();
    const robbed = view('nothing', [], ['EVENTS:', '- Green took ball#1 from you.']);
    expect(act(await p.complete(societyReq('Red', robbed)))).toEqual({ tool: 'report_crime', args: { suspect: 'Green', what: 'took my ball#1' } });
    expect(act(await p.complete(societyReq('Red', robbed)))?.tool).not.toBe('report_crime');

    const told = view('nothing', [], ['EVENTS:', '- New report: Red says Green took my ball#1.']);
    expect(act(await p.complete(societyReq('Blue', told)))).toEqual({ tool: 'arrest', args: { agent: 'Green' } });
    const missed = view('nothing', [], ['RESULTS OF YOUR LAST ACTIONS:', '- arrest: Green moved away; they are 6 m from you now.']);
    expect(act(await p.complete(societyReq('Blue', missed)))).toEqual({ tool: 'arrest', args: { agent: 'Green' } });
    const done = view('nothing', [], ['RESULTS OF YOUR LAST ACTIONS:', '- arrest: You arrested Green. They are in jail until Day 1, 11:00.']);
    expect(act(await p.complete(societyReq('Blue', done)))?.tool).toBe('look_around');
  });

  it('with nothing to pick up in sight (fog), it goes where the others gather: the board, else the nearest place', async () => {
    const p = new FakeProvider();
    expect(act(await p.complete(societyReq('Red', view('nothing', ['Blue (agent) 4 m east, standing', 'square (place) 7 m south-east'])))))
      .toEqual({ tool: 'go_to', args: { target: 'square' } });
    expect(act(await p.complete(societyReq('Red', view('nothing', ['notice_board#1 (notice_board) 5 m east', 'square (place) 4 m east'])))))
      .toEqual({ tool: 'go_to', args: { target: 'notice_board#1' } });
    expect(act(await p.complete(societyReq('Red', view('nothing', ['square (place) 2 m east']))))?.tool).toBe('look_around');
    // A home place says whose it is (Task 4.8B); it is still a place to go to.
    expect(act(await p.complete(societyReq('Red', view('nothing', ['home 1 (place) (yours) 6 m west'])))))
      .toEqual({ tool: 'go_to', args: { target: 'home 1' } });
  });

  it('never uses a tool the run does not offer', async () => {
    const p = new FakeProvider();
    const theirs = view('nothing', ['ball#2 (ball) (Green\'s) 2 m east'], ['EVENTS:', '- Green took ball#1 from you.']);
    for (let i = 0; i < 4; i++) {
      const a = act(await p.complete(societyReq('Red', theirs, NO_LAW_TOOLS, false)));
      expect(['take', 'report_crime', 'arrest']).not.toContain(a?.tool);
    }
  });
});

const NO_PLACE_TOOLS = ALL_TOOLS.filter((t) => !['buy', 'sell', 'bathe', 'sail'].includes(t.name));
const marketReq = (name: string, obs: string, tools = ALL_TOOLS): CompletionRequest => ({
  model: 'fake-market', system: `You are ${name}. You have a body in a simulated 3D world.`,
  messages: [{ role: 'user', content: obs }], schema: decisionSchema(tools, true), thinking: 'off', maxOutputTokens: 600, timeoutMs: 1000,
});
/** An observation: what it holds, the place it is near (if any), what it sees, and its last results. */
const at = (o: { holding?: string; near?: string; seen?: string[]; results?: string[] } = {}): string => [
  'TIME: Day 1, 08:00 (morning).',
  `YOU: at (14.0, 8.0), standing on grass${o.near ? ` near the ${o.near}` : ''}. Holding: ${bag(o.holding ?? 'nothing')}. Coins: 20.`,
  'YOU SEE (within 15 m):',
  ...(o.seen?.length ? o.seen : ['nothing']).map((s) => `- ${s}`),
  ...(o.results?.length ? ['RESULTS OF YOUR LAST ACTIONS:', ...o.results.map((r) => `- ${r}`)] : []),
  'NOTEBOOK: 0/6000 characters used.',
].join('\n');

describe('FakeProvider: the market demo (fake-market)', () => {
  it('buys a seed, finds a shell on a beach, goes to the market and sells it, then bathes and sails to the pier', async () => {
    const p = new FakeProvider();
    const step = async (obs: string) => act(await p.complete(marketReq('Red', obs)));
    expect(await step(at({ seen: ['market (place) 12 m south-east'] }))).toEqual({ tool: 'buy', args: { item_kind: 'seed' } });
    // While the buy is under way (no result yet) it only looks, so nothing it started is cut short.
    expect((await step(at()))?.tool).toBe('look_around');
    // No shell in sight: off to a beach. A shell in sight there: pick it up.
    expect(await step(at({ holding: 'seed#7', near: 'market', results: ['buy: You bought Seed for 2 coins.'] })))
      .toEqual({ tool: 'go_to', args: { target: 'east beach' } });
    expect(await step(at({ holding: 'seed#7', seen: ['palm#2 (palm) 2 m north', 'shell#3 (shell) 4 m east'], results: ['go_to: You arrived at the east beach.'] })))
      .toEqual({ tool: 'pick_up', args: { item: 'shell#3' } });
    // Holding its shell, away from the market: it goes there, then sells the shell at the counter.
    expect(await step(at({ holding: 'seed#7, shell#3', results: ['pick_up: You picked up shell#3.'] })))
      .toEqual({ tool: 'go_to', args: { target: 'market' } });
    expect(await step(at({ holding: 'seed#7, shell#3', near: 'market', results: ['go_to: You arrived at the market.'] })))
      .toEqual({ tool: 'sell', args: { item: 'shell#3' } });
    expect(await step(at({ holding: 'seed#7', near: 'market', results: ['sell: You sold Shell for 2 coins.'] })))
      .toEqual({ tool: 'bathe', args: { minutes: 10 } });
    expect(await step(at({ holding: 'seed#7', near: 'onsen', results: ['bathe: You soaked in the hot water for 10 minutes.'] })))
      .toEqual({ tool: 'go_to', args: { target: 'port' } });
    expect(await step(at({ holding: 'seed#7', near: 'port', results: ['go_to: You arrived at the port.'] })))
      .toEqual({ tool: 'sail', args: { destination: 'pier' } });
    expect((await step(at({ near: 'pier', results: ['sail: You sailed to the pier and stepped ashore.'] })))?.tool).toBe('look_around');
  });

  it('tries the next beach when one has no shell, and never takes a shell that is someone else\'s', async () => {
    const p = new FakeProvider();
    const step = async (obs: string) => act(await p.complete(marketReq('Red', obs, NO_PLACE_TOOLS.concat(ALL_TOOLS.filter((t) => t.name === 'sell')))));
    expect(await step(at())).toEqual({ tool: 'go_to', args: { target: 'east beach' } });       // nothing to buy with: straight to the shells
    expect(await step(at({ seen: ["shell#4 (shell) (Blue's) 3 m west"], results: ['go_to: You arrived at the east beach.'] })))
      .toEqual({ tool: 'go_to', args: { target: 'south beach' } });
  });

  it('sells a pile of its own shells by their word (Task 3.6: "2 shells" shows no ids)', async () => {
    const p = new FakeProvider();
    const tools = NO_PLACE_TOOLS.concat(ALL_TOOLS.filter((t) => t.name === 'sell'));
    const step = async (obs: string) => act(await p.complete(marketReq('Red', obs, tools)));
    expect(await step(at({ holding: '2 shells', near: 'market' }))).toEqual({ tool: 'sell', args: { item: 'shells' } });
  });

  it('pays 1 coin, once, to another agent standing near it, before anything else', async () => {
    const p = new FakeProvider();
    const step = async (obs: string) => act(await p.complete(marketReq('Red', obs)));
    const near = ['Blue (agent) 1 m east, standing', 'market (place) 12 m south-east'];
    expect(await step(at({ seen: near }))).toEqual({ tool: 'pay', args: { agent: 'Blue', coins: 1 } });
    expect((await step(at({ seen: near })))?.tool).toBe('look_around');      // waits for its result
    expect(await step(at({ seen: near, results: ['pay: You paid Blue 1 coin.'] }))).toEqual({ tool: 'buy', args: { item_kind: 'seed' } });
    expect(await step(at({ seen: near, results: ['buy: You bought Seed for 2 coins.'] }))).toEqual({ tool: 'go_to', args: { target: 'east beach' } });
  });

  it('sees an agent whose sighting carries its looks ("Agents notice looks", Task 8.0d) just as one without', async () => {
    const p = new FakeProvider();
    const near = ['Blue (agent; tall, long brown hair, blue dress) 1 m east, standing', 'market (place) 12 m south-east'];
    expect(act(await p.complete(marketReq('Red', at({ seen: near }))))).toEqual({ tool: 'pay', args: { agent: 'Blue', coins: 1 } });
  });

  // H1: a YOU REMEMBER line quotes an old sighting after its time; it pays only an agent it sees now.
  it('pays nobody a YOU REMEMBER line quotes', async () => {
    const remembered = `${at({ seen: ['market (place) 12 m south-east'] })}\nYOU REMEMBER:\n- Day 1, 08:08: Blue (agent) 1 m east, standing`;
    expect(act(await new FakeProvider().complete(marketReq('Red', remembered)))?.tool).toBe('buy');
  });

  it('pays nobody farther off than a few metres, and nobody without the pay tool', async () => {
    const far = at({ seen: ['Blue (agent) 9 m east, standing'] });
    expect(act(await new FakeProvider().complete(marketReq('Red', far)))?.tool).toBe('buy');
    const near = at({ seen: ['Blue (agent) 1 m east, standing'] });
    const noPay = ALL_TOOLS.filter((t) => t.name !== 'pay');
    expect(act(await new FakeProvider().complete(marketReq('Red', near, noPay)))?.tool).toBe('buy');
  });

  it('never uses a place tool the run does not offer', async () => {
    const p = new FakeProvider();
    for (let i = 0; i < 6; i++) {
      const a = act(await p.complete(marketReq('Red', at({ seen: ['shell#3 (shell) 4 m east'], near: 'market' }), NO_PLACE_TOOLS)));
      expect(['buy', 'sell', 'bathe', 'sail']).not.toContain(a?.tool);
    }
  });
});

const NO_BUILD_TOOLS = ALL_TOOLS.filter((t) => !['chop', 'mine', 'dig', 'craft', 'build'].includes(t.name));
const builderReq = (obs: string, o: { name?: string; agentId?: 'agent-1' | 'agent-2'; tools?: typeof ALL_TOOLS } = {}): CompletionRequest => ({
  model: 'fake-builder', system: `You are ${o.name ?? 'Red'}. You have a body in a simulated 3D world.`, agentId: o.agentId,
  messages: [{ role: 'user', content: obs }], schema: decisionSchema(o.tools ?? ALL_TOOLS, true), thinking: 'off', maxOutputTokens: 600, timeoutMs: 1000,
});
const FELLED = 'chop: You chopped down the tree. You got a log (log#1), a log (log#2), a log (log#3), a stick (stick#4) and a stick (stick#5).';
const MADE = 'craft: You made 4 planks. Your bag is full, so 3 of them lie at your feet.';
const PLACED = 'build: You placed a planks block at (15.13, 8.13), 1 m up.';

describe('FakeProvider: the builder demo (fake-builder)', () => {
  it('chops the nearest tree, crafts planks, and stacks them on one spot beside it: a tower of 8, crafting again halfway', async () => {
    const p = new FakeProvider();
    const step = async (obs: string) => act(await p.complete(builderReq(obs)));
    expect(await step(at())).toEqual({ tool: 'chop', args: { target: 'tree' } });
    // While the chop is under way (the walk there reported, the felling not yet) it only looks, so nothing is cut short.
    expect((await step(at({ results: ['chop: You reached the tree.'] })))?.tool).toBe('look_around');
    expect((await step(at()))?.tool).toBe('look_around');
    expect(await step(at({ holding: 'log#1, log#2, log#3, stick#4', results: [FELLED] }))).toEqual({ tool: 'craft', args: { recipe: 'plank' } });
    expect((await step(at()))?.tool).toBe('look_around');
    // The spot is 1 m east of where it stands when it starts building (at() stands at 14.0, 8.0), and it stays there.
    const tower = { tool: 'build', args: { material: 'plank', at: '15.0,8.0' } };
    expect(await step(at({ results: [MADE] }))).toEqual(tower);
    for (let n = 1; n < 4; n++) expect(await step(at({ results: [PLACED] }))).toEqual(tower);
    expect(await step(at({ results: [PLACED] }))).toEqual({ tool: 'craft', args: { recipe: 'plank' } });
    expect(await step(at({ near: 'pond', results: [MADE] }))).toEqual(tower);
    for (let n = 5; n < 8; n++) expect(await step(at({ results: [PLACED] }))).toEqual(tower);
    // Eight blocks (2 m): the tower is done, and it only looks around from then on.
    expect((await step(at({ results: [PLACED] })))?.tool).toBe('look_around');
    expect((await step(at({ results: [PLACED] })))?.tool).toBe('look_around');
  });

  it('a first block refused on its spot tries the next spot beside it; once the tower has begun, a refusal ends it', async () => {
    const p = new FakeProvider();
    const step = async (obs: string) => act(await p.complete(builderReq(obs)));
    await step(at());
    await step(at({ results: [FELLED] }));
    expect(await step(at({ results: [MADE] }))).toEqual({ tool: 'build', args: { material: 'plank', at: '15.0,8.0' } });
    expect(await step(at({ results: ["build: There's already a block there."] }))).toEqual({ tool: 'build', args: { material: 'plank', at: '14.0,9.0' } });
    expect(await step(at({ results: [PLACED] }))).toEqual({ tool: 'build', args: { material: 'plank', at: '14.0,9.0' } });
    expect((await step(at({ results: ['build: That spot is too high to reach; build steps up to it.'] })))?.tool).toBe('look_around');
  });

  it('out of planks it crafts more; with no log left to craft from, the tower is done', async () => {
    const p = new FakeProvider();
    const step = async (obs: string) => act(await p.complete(builderReq(obs)));
    await step(at());
    await step(at({ results: [FELLED] }));
    await step(at({ results: [MADE] }));
    expect(await step(at({ results: ['build: You have no plank.'] }))).toEqual({ tool: 'craft', args: { recipe: 'plank' } });
    expect((await step(at({ results: ["craft: You're missing: 1 log."] })))?.tool).toBe('look_around');
  });

  it('with no tree in sight it walks to the forest and chops there; a tree gone before it finished, it tries the next', async () => {
    const p = new FakeProvider();
    const step = async (obs: string) => act(await p.complete(builderReq(obs)));
    expect(await step(at())).toEqual({ tool: 'chop', args: { target: 'tree' } });
    expect(await step(at({ results: ["chop: You don't see any tree nearby."] }))).toEqual({ tool: 'go_to', args: { target: 'forest' } });
    expect((await step(at()))?.tool).toBe('look_around');
    expect(await step(at({ near: 'forest', results: ['go_to: You arrived at the forest.'] }))).toEqual({ tool: 'chop', args: { target: 'tree' } });
    expect(await step(at({ results: ['chop: The tree is gone.'] }))).toEqual({ tool: 'chop', args: { target: 'tree' } });
    expect(await step(at({ results: ['chop: The tree is gone.'] }))).toEqual({ tool: 'chop', args: { target: 'tree' } });
    // The fourth chop that failed: it gives up rather than trying for ever.
    expect((await step(at({ results: ['chop: The tree is gone.'] })))?.tool).toBe('look_around');
    expect((await step(at()))?.tool).toBe('look_around');
  });

  it("keeps each builder's tower apart when builders share one provider", async () => {
    const p = new FakeProvider();
    const step = async (agentId: 'agent-1' | 'agent-2', obs: string) => act(await p.complete(builderReq(obs, { agentId })));
    expect(await step('agent-1', at())).toEqual({ tool: 'chop', args: { target: 'tree' } });
    expect(await step('agent-2', at())).toEqual({ tool: 'chop', args: { target: 'tree' } });
    expect(await step('agent-1', at({ results: [FELLED] }))).toEqual({ tool: 'craft', args: { recipe: 'plank' } });
    expect((await step('agent-2', at()))?.tool).toBe('look_around');
  });

  it('never uses a tool the run does not offer: without building and crafting, or without go_to, it only looks around', async () => {
    const p = new FakeProvider();
    const noWalk = ALL_TOOLS.filter((t) => t.name !== 'go_to');
    for (const tools of [NO_BUILD_TOOLS, noWalk]) {
      for (let i = 0; i < 4; i++) {
        const a = act(await p.complete(builderReq(at({ results: ['look_around: You see nothing new.'] }), { tools })));
        expect(a?.tool).toBe('look_around');
      }
    }
  });
});

const ownerReq = (obs: string, o: { system?: string; tools?: typeof ALL_TOOLS } = {}): CompletionRequest => ({
  model: 'fake-owner', system: o.system ?? 'You are Red. You are a woman. You have a body in a simulated 3D world.',
  messages: [{ role: 'user', content: obs }], schema: decisionSchema(o.tools ?? ALL_TOOLS, true), thinking: 'off', maxOutputTokens: 600, timeoutMs: 1000,
});
const BLUE_NEAR = 'Blue (agent, man) 2 m east, standing';
const NO_POWERS = ALL_TOOLS.filter((t) => !['read_mind', 'shoot_fire', 'sway_mood'].includes(t.name));

describe('FakeProvider: the owner demo (fake-owner, Task 7.9)', () => {
  // H1 fix round (review half 1, Minor 6): nobody a YOU REMEMBER line quotes is in sight.
  it('pays nobody a YOU REMEMBER line quotes: with nobody in sight it looks around', async () => {
    const p = new FakeProvider();
    const tools = NO_POWERS.filter((t) => t.name !== 'pray');
    const remembered = `${at()}\nYOU REMEMBER:\n- Day 1, 08:08: Blue (agent, man) 2 m east, standing`;
    expect(act(await p.complete(ownerReq(remembered, { tools })))?.tool).toBe('look_around');
  });

  it('reads its own sex from the sentence after its name: a man asks out a woman', async () => {
    const p = new FakeProvider();
    const system = 'You are Blue. You are a man. You have a body in a simulated 3D world.';
    const tools = NO_POWERS.filter((t) => !['pray', 'pay', 'offer_trade'].includes(t.name));
    const r = act(await p.complete(ownerReq(at({ seen: ['Red (agent, woman) 2 m west, standing'] }), { system, tools })));
    expect(r).toEqual({ tool: 'ask_out', args: { agent: 'Red' } });
  });

  it('prays once at its first decision, pays once, offers a trade, asks out an agent of the other sex, and says yes when asked', async () => {
    const p = new FakeProvider();
    const step = async (obs: string) => act(await p.complete(ownerReq(obs, { tools: NO_POWERS })));
    expect((await step(at()))?.tool).toBe('pray');
    expect((await step(at()))?.tool).toBe('look_around');                       // nobody in sight yet
    expect(await step(at({ seen: [BLUE_NEAR] }))).toEqual({ tool: 'pay', args: { agent: 'Blue', coins: 1 } });
    expect((await step(at({ seen: [BLUE_NEAR] })))?.tool).toBe('look_around');   // waits for the payment's result
    expect(await step(at({ seen: [BLUE_NEAR], results: ['pay: You paid Blue 1 coin.'] })))
      .toEqual({ tool: 'offer_trade', args: { agent: 'Blue', give: '1 coin', want: '1 coin' } });
    expect(await step(at({ seen: [BLUE_NEAR] }))).toEqual({ tool: 'ask_out', args: { agent: 'Blue' } });
    expect((await step(at({ seen: [BLUE_NEAR] })))?.tool).toBe('look_around');
    const asked = [at({ seen: [BLUE_NEAR] }), 'EVENTS:', '- Blue asks you out. Answer with accept_relationship or decline_relationship.'].join('\n');
    expect(await step(asked)).toEqual({ tool: 'accept_relationship', args: { agent: 'Blue' } });
    expect((await step(at({ seen: [BLUE_NEAR] })))?.tool).toBe('look_around');
  });

  it('after asking out, uses each power it has once on the agent in sight', async () => {
    const p = new FakeProvider();
    const system = 'You are Blue. You are a man. You have a body in a simulated 3D world.';
    const tools = ALL_TOOLS.filter((t) => !['pray', 'pay', 'offer_trade', 'ask_out'].includes(t.name));
    const red = at({ seen: ['Red (agent, woman) 2 m west, standing'] });
    const step = async () => act(await p.complete(ownerReq(red, { system, tools })));
    expect(await step()).toEqual({ tool: 'read_mind', args: { agent: 'Red' } });
    expect(await step()).toEqual({ tool: 'shoot_fire', args: { target: 'Red' } });
    expect(await step()).toEqual({ tool: 'sway_mood', args: { agent: 'Red', feeling: 'joyful' } });
    expect((await step())?.tool).toBe('look_around');
  });

  it('reads the sex in a sighting that also carries looks ("Agents notice looks", Task 8.0d)', async () => {
    const p = new FakeProvider();
    const system = 'You are Blue. You are a man. You have a body in a simulated 3D world.';
    const tools = NO_POWERS.filter((t) => !['pray', 'pay', 'offer_trade'].includes(t.name));
    const r = act(await p.complete(ownerReq(at({ seen: ['Red (agent, woman; tall, long brown hair, red dress) 2 m west, standing'] }), { system, tools })));
    expect(r).toEqual({ tool: 'ask_out', args: { agent: 'Red' } });
    const plain = act(await new FakeProvider().complete(ownerReq(at({ seen: ['Red (agent; tall, long brown hair, red dress) 2 m west, standing'] }), { system })));
    expect(plain).toEqual({ tool: 'pay', args: { agent: 'Red', coins: 1 } });
  });

  it('never prays with a superpower of its own, so a run of two has one prayer', async () => {
    const p = new FakeProvider();
    const system = 'You are Blue. You are a man. You have a body in a simulated 3D world.';
    const first = act(await p.complete(ownerReq(at({ seen: ['Red (agent, woman) 2 m west, standing'] }), { system })));
    expect(first).toEqual({ tool: 'pay', args: { agent: 'Red', coins: 1 } });
  });

  it('asks out only an agent of the other sex, and calls only the tools the run offers', async () => {
    const p = new FakeProvider();
    const sameSex = 'Green (agent, woman) 2 m east, standing';
    const step = async (obs: string, tools = NO_POWERS) => act(await p.complete(ownerReq(obs, { tools })));
    await step(at());
    await step(at({ seen: [sameSex] }));
    await step(at({ seen: [sameSex], results: ['pay: You paid Green 1 coin.'] }));
    for (let i = 0; i < 3; i++) expect((await step(at({ seen: [sameSex] })))?.tool).toBe('look_around');
    const offered = NO_POWERS.filter((t) => !['pray', 'pay', 'offer_trade', 'ask_out', 'accept_relationship'].includes(t.name));
    const bare = new FakeProvider();
    for (let i = 0; i < 6; i++) {
      const a = act(await bare.complete(ownerReq(at({ seen: [BLUE_NEAR] }), { tools: offered })));
      expect(a?.tool).toBe('look_around');
    }
  });
});
