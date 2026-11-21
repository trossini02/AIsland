import { describe, expect, it } from 'vitest';
import { systemPrompt, systemPromptFor, lawFor } from '../../agents/prompt';
import { decisionSchema, toolArgsSchema } from '../../agents/decision';
import { bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type RunConfig, type WorldConfig } from '../../shared/config';
import type { RunEvent } from '../../shared/events';
import { TOOL_CATALOGUE, TOOL_GROUPS } from '../../shared/toolCatalogue';
import { blockKept, planMeasures } from '../../run/smarterReport';
import { buildObservation } from '../observe';
import { makeWorld } from '../testing';
import { World } from '../world';
import { generateWorld } from '../worldgen';
import { DayPlans, planLine, type PlanBlock } from './dayPlan';
import { ALL_TOOLS, toolsFor } from './index';
import { executeCall } from './registry';
import { makeRig } from './testkit';

// Task 8.0h (spec §15.3): plan_day(blocks), the plan's line in the observation, plan kept % and re-plans after a surprise.

const ON = { on: true, dayPlans: true, thinkBack: true, remember: true };
const runWith = (w: WorldConfig, agents: number, smarter = ON): RunConfig =>
  ({ ...defaultRunConfig({ ...w, smarter }), agents: [0, 1, 2].slice(0, agents).map((i) => defaultAgent(i as 0, 'fake', 'fake')) });
const block = (from: string, to: string, place: string, group: string) => ({ from, to, place, group });

/** Red on the Full island at 08:00 of day 1 (an island hour is 150 s), with the run's day plans. */
function rig() {
  const r = makeRig(makeWorld('full'));
  const plans = new DayPlans();
  r.ctx.sys.dayPlans = plans;
  r.ctx.run = runWith(fullWorld(1), 2);
  const plan = (...blocks: unknown[]) => executeCall(r.ctx, { tool: 'plan_day', args: { blocks } }, toolsFor(r.ctx.run, 'agent-1'));
  return { r, plans, plan };
}

describe('plan_day: the tool and its switch (Ruling IL)', () => {
  it('is in the catalogue under "Notebook and plans", and in a run only with Smarter agents on and day plans ticked', () => {
    expect(TOOL_CATALOGUE.plan_day).toEqual({
      group: 'notebook', summary: 'Plan your day in blocks: a time, a place and an activity.', needs: 'Needs Smarter agents switched on, with day plans ticked.', extra: false,
    });
    const names = (cfg: RunConfig) => toolsFor(cfg).map((t) => t.name);
    expect(names(runWith(fullWorld(1), 2))).toContain('plan_day');
    expect(names(runWith(classicWorld(1), 1))).toContain('plan_day');
    expect(names(runWith(fullWorld(1), 2, { ...ON, on: false }))).not.toContain('plan_day');
    expect(names(runWith(fullWorld(1), 2, { ...ON, dayPlans: false }))).not.toContain('plan_day');
    const off = runWith(fullWorld(1), 2);
    expect(names({ ...off, world: { ...off.world, toolsOff: ['plan_day'] } })).not.toContain('plan_day');   // toolsOff can switch it off
    const def = ALL_TOOLS.find((t) => t.name === 'plan_day')!;
    expect([def.kind, def.category]).toEqual(['instant', 'writing']);
  });

  it('takes a list of blocks: its manual line, its args, and the activities the agent has', () => {
    const cfg = runWith(fullWorld(1), 2);
    const tools = toolsFor(cfg);
    const a = cfg.agents[0];
    const prompt = systemPrompt({ name: a.name, tools, askMood: true, personalPrompt: '', island: 'full', paceSeconds: 10, law: lawFor(cfg, a.id), home: null });
    const line = prompt.split('\n').find((l) => l.startsWith('plan_day('))!;
    // Task 4.12: the line's example shows each field, so the fields have no words of their own (each is text, unmarked).
    expect(line.startsWith('plan_day(blocks: list of {from, to, place, group} [Up to 8 blocks.]): A new plan replaces the old one. '
      + 'Each block is like {"from": "09:00", "to": "11:00", "place": "meadow", "group": "Food and survival"}: '
      + 'island clock times, a named place and an activity: ')).toBe(true);
    // Only the activities this run gives the agent tools for: no superpowers, no prayers, no relationships. Homes are
    // there: every island has a house per agent, and two agents can invite each other (Task 3.4).
    expect(line).toContain('an activity: Look and learn, Move and explore, Hands and things, Notebook and plans,');
    expect(line).toContain('Homes');
    expect(line).not.toMatch(/Superpowers|Talking to you|Relationships/);
    const all = ALL_TOOLS.find((t) => t.name === 'plan_day')!;
    expect(all.describe!(() => true)).toBe(all.description);
    for (const g of TOOL_GROUPS) expect(all.description, g.label).toContain(g.label);
    // Its name is one the answer may give (Ruling LN), and its args, written as JSON text there, are these (tools.json keeps them).
    expect((decisionSchema(tools, true) as any).properties.actions.items.properties.tool.enum).toContain('plan_day');
    const args = toolArgsSchema(tools.find((t) => t.name === 'plan_day')!) as any;
    expect(args).toMatchObject({
      type: 'object', required: ['blocks'], additionalProperties: false,
      properties: {
        blocks: {
          type: 'array', maxItems: 8,
          items: { type: 'object', required: ['from', 'to', 'place', 'group'], additionalProperties: false, properties: { from: { type: 'string' }, to: { type: 'string' }, place: { type: 'string' }, group: { type: 'string' } } },
        },
      },
    });
    expect(args.properties.blocks.items.properties.group.enum).toBeUndefined();   // no activity it lacks is named
  });
});

describe('plan_day\'s own example is never refused (Ruling JK)', () => {
  /** The example in the agent's manual line, as the model reads it. */
  const exampleOf = (cfg: RunConfig): Record<string, unknown> => {
    const a = cfg.agents[0];
    const line = systemPromptFor(cfg, a, toolsFor(cfg, a.id)).split('\n').find((l) => l.startsWith('plan_day('))!;
    return JSON.parse(/Each block is like (\{[^}]*\})/.exec(line)![1]) as Record<string, unknown>;
  };

  it('is built from the agent\'s own activities and a place every island has, and works as given on all three islands', { timeout: 60_000 }, () => {
    const w = fullWorld(1);
    const noFood = { ...w, toolsOff: Object.keys(TOOL_CATALOGUE).filter((n) => TOOL_CATALOGUE[n].group === 'food') };
    for (const world of [classicWorld(1), fullWorld(1), bigWorld(1), noFood]) {
      const cfg = runWith(world, 2);
      const example = exampleOf(cfg);
      const r = makeRig(new World(cfg.world, generateWorld(cfg.world), 3600));
      r.ctx.run = cfg;
      r.ctx.sys.dayPlans = new DayPlans();
      const res = executeCall(r.ctx, { tool: 'plan_day', args: { blocks: [example] } }, toolsFor(cfg, 'agent-1'));
      expect([world.island, world.toolsOff.length > 0, res.ok, res.message]).toEqual([world.island, world.toolsOff.length > 0, true, expect.stringMatching(/^Your day plan: 09:00–11:00, /)]);
    }
    // With food, the example plans food; on the Classic island (no vitals) or with every food tool off, an activity it has.
    expect(exampleOf(runWith(fullWorld(1), 2)).group).toBe('Food and survival');
    expect(exampleOf(runWith(classicWorld(1), 2)).group).toBe('Move and explore');
    expect(exampleOf(runWith(noFood, 2)).group).toBe('Move and explore');
  });
});

describe('plan_day: validation', () => {
  it('makes a plan of up to 8 blocks, logs it with island times, places and activities, and says it back', () => {
    const { r, plans, plan } = rig();
    const res = plan(block('09:00', '11:00', 'pier', 'Food and survival'), block('13:00', '14:30', 'the pond', 'play and sport'));
    expect(res).toEqual({ ok: true, message: 'Your day plan: 09:00–11:00, Food and survival, at the pier; 13:00–14:30, Play and sport, at the pond.' });
    const ev = r.events.filter((e): e is Extract<RunEvent, { type: 'day_plan' }> => e.type === 'day_plan');
    expect(ev).toHaveLength(1);
    expect(ev[0].blocks).toEqual([
      { from: '09:00', to: '11:00', place: 'pier', group: 'food', start: 150, end: 450, center: { x: 0, y: 55 }, within: 10 },
      { from: '13:00', to: '14:30', place: 'pond', group: 'play', start: 750, end: 975, center: { x: -7, y: 3 }, within: 7.5 },
    ]);
    expect(plans.of('agent-1')).toEqual(ev[0].blocks);
  });

  it('refuses what is not a plan, saying which block is wrong', () => {
    const { r, plans, plan } = rig();
    const many = Array.from({ length: 9 }, (_, i) => block(`${String(i + 9).padStart(2, '0')}:00`, `${String(i + 9).padStart(2, '0')}:30`, 'pond', 'Nature'));
    expect(executeCall(r.ctx, { tool: 'plan_day', args: { blocks: 'all day at the pond' } }, ALL_TOOLS)).toEqual({ ok: false, message: 'blocks must be a list.' });
    expect(plan()).toEqual({ ok: false, message: 'Plan at least one block.' });
    expect(plan(...many)).toEqual({ ok: false, message: 'A plan has at most 8 blocks.' });
    expect(plan('09:00 to 11:00')).toEqual({ ok: false, message: 'Block 1 needs from, to, place and group.' });
    expect(plan(block('9am', '11:00', 'pond', 'Nature'))).toEqual({ ok: false, message: 'Block 1: use times like 09:00 and 11:00.' });
    expect(plan(block('09:00', '24:00', 'pond', 'Nature'))).toEqual({ ok: false, message: 'Block 1: use times like 09:00 and 11:00.' });
    expect(plan(block('09:00', '09:00', 'pond', 'Nature'))).toEqual({ ok: false, message: 'Block 1 starts and ends at the same time.' });
    expect(plan(block('09:00', '10:00', 'pond', 'Nature'), block('10:00', '11:00', 'the moon', 'Nature')).message)
      .toMatch(/^Block 2: I don't know "the moon"\. Known places: house, garden, /);
    expect(plan(block('09:00', '10:00', 'pond', 'Dancing'))).toEqual({
      ok: false, message: expect.stringMatching(/^Block 1: "Dancing" is not an activity\. Use one of: Look and learn, Move and explore, /),
    });
    expect(plan(block('09:00', '10:00', 'pond', 'Superpowers')).ok).toBe(false);       // an activity it has no tool for
    expect(plan(block('09:00', '11:00', 'pond', 'Nature'), block('10:30', '12:00', 'pier', 'Nature'))).toEqual({ ok: false, message: 'Blocks 1 and 2 overlap.' });
    expect(plans.of('agent-1')).toEqual([]);
    expect(r.events.filter((e) => e.type === 'day_plan')).toEqual([]);
  });

  it('a new plan replaces the old one', () => {
    const { r, plans, plan } = rig();
    plan(block('09:00', '11:00', 'pier', 'Food and survival'));
    plan(block('12:00', '13:00', 'house', 'Notebook and plans'));
    expect(plans.of('agent-1').map((b) => [b.from, b.to, b.place, b.group])).toEqual([['12:00', '13:00', 'house', 'notebook']]);
    expect(r.events.filter((e) => e.type === 'day_plan')).toHaveLength(2);
  });

  it('reads each block as the next one the clock comes to: one on now stays today, one already over is tomorrow\'s, one past midnight ends tomorrow', () => {
    const { r, plans, plan } = rig();
    r.ctx.world.clock.t = 300;                                    // 10:00 of day 1
    plan(block('09:00', '11:00', 'pier', 'Nature'), block('08:00', '09:00', 'pond', 'Nature'), block('22:00', '02:00', 'house', 'Food and survival'));
    expect(plans.of('agent-1').map((b) => [b.from, b.start, b.end])).toEqual([['09:00', 150, 450], ['22:00', 2100, 2700], ['08:00', 3600, 3750]]);
  });
});

describe('the plan in the observation', () => {
  it('shows the block that is on now, under TO-DO, in the words of the spec; nothing between blocks or without a plan', () => {
    const { r, plans, plan } = rig();
    plan(block('09:00', '11:00', 'pier', 'Food and survival'), block('13:00', '14:00', 'pond', 'Nature'));
    expect(plans.now('agent-1', 100)).toBeNull();                 // 08:40: not on yet
    const now = plans.now('agent-1', 200)!;
    expect(planLine(now)).toBe('NOW (your plan): 09:00–11:00, Food and survival, at the pier');
    expect(plans.now('agent-1', 600)).toBeNull();                 // 12:00: between blocks
    expect(plans.now('agent-1', 800)!.from).toBe('13:00');
    expect(plans.now('agent-2', 200)).toBeNull();
    const obs = buildObservation({
      world: r.ctx.world, agent: r.ctx.agent, results: [], heard: [], events: [], nudge: false, notebookLength: 0, todos: ['find shells'], planNow: planLine(now),
    }).split('\n');
    expect(obs.slice(-4)).toEqual(['TO-DO:', '- 1. find shells', 'NOW (your plan): 09:00–11:00, Food and survival, at the pier', 'NOTEBOOK: 0/6000 characters used.']);
    const bare = buildObservation({ world: r.ctx.world, agent: r.ctx.agent, results: [], heard: [], events: [], nudge: false, notebookLength: 0 });
    expect(bare).not.toContain('your plan');
  });

  it('a snapshot keeps the plans; a reset clears them', () => {
    const { plans, plan } = rig();
    plan(block('09:00', '11:00', 'pier', 'Food and survival'));
    const back = new DayPlans();
    back.restore(JSON.parse(JSON.stringify(plans.serialize())));
    expect(back.of('agent-1')).toEqual(plans.of('agent-1'));
    back.clear();
    expect(back.of('agent-1')).toEqual([]);
  });
});

/** The pier block of the spec's example, 09:00–11:00 of day 1 with an hour of 150 s. */
const PIER: PlanBlock = { from: '09:00', to: '11:00', place: 'pier', group: 'food', start: 150, end: 450, center: { x: 0, y: 55 }, within: 10 };
const AT_PIER = { x: 1, y: 54 };
const AWAY = { x: 30, y: 0 };

describe('plan kept %: in the place for most of the block, using that group\'s tools (spec §15.3)', () => {
  const every10 = (from: number, to: number, at: (t: number) => { x: number; y: number } | null) =>
    Array.from({ length: (to - from) / 10 }, (_, i) => ({ t: from + i * 10, at: at(from + i * 10) }));

  it('kept: two thirds of the block at the pier, fishing', () => {
    const samples = every10(150, 450, (t) => (t < 350 ? AT_PIER : AWAY));
    expect(blockKept(PIER, samples, [{ t0: 200, t1: 260, tool: 'fish' }])).toBe(true);
  });

  it('not kept: at the pier but only looking around, or fishing while away most of it', () => {
    expect(blockKept(PIER, every10(150, 450, () => AT_PIER), [{ t0: 200, t1: 200, tool: 'look_around' }])).toBe(false);
    expect(blockKept(PIER, every10(150, 450, (t) => (t < 250 ? AT_PIER : AWAY)), [{ t0: 200, t1: 260, tool: 'fish' }])).toBe(false);
    expect(blockKept(PIER, every10(150, 450, () => AT_PIER), [{ t0: 100, t1: 140, tool: 'fish' }])).toBe(false);   // before it began
  });

  it('a place holds until the next decision: asleep at the pier through the whole block is kept (sleep is Food and survival)', () => {
    expect(blockKept(PIER, [{ t: 100, at: AT_PIER }], [{ t0: 120, t1: 500, tool: 'sleep' }])).toBe(true);
  });

  it('dead is nowhere: one who dies early in the block did not keep it', () => {
    expect(blockKept(PIER, [{ t: 150, at: AT_PIER }, { t: 200, at: null }], [{ t0: 160, t1: 170, tool: 'fish' }])).toBe(false);
  });
});

describe('plans made, kept and re-planned, from the events alone', () => {
  const HOUR = 150;
  const DAY = 3600;
  const plan = (t: number, agentId = 'agent-1', blocks: PlanBlock[] = []): RunEvent => ({ t, type: 'day_plan', agentId, blocks } as RunEvent);
  const decision = (t: number, at: { x: number; y: number }): RunEvent => ({
    t, type: 'decision', agentId: 'agent-1', life: 1, observation: `TIME: x\nYOU: at (${at.x.toFixed(1)}, ${at.y.toFixed(1)}), standing on sand. Holding: nothing.`,
    raw: '', decision: null, error: null, usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningTokens: 0 }, costUsd: 0, latencyMs: 0, attempts: 1, skipped: false,
  } as RunEvent);
  const action = (t: number, tool: string, startT = t): RunEvent =>
    ({ t, type: 'action', agentId: 'agent-1', tool, args: {}, startT, ok: true, message: '', category: 'working' } as RunEvent);

  it('judges only blocks that ended while their plan stood, before the run ended', () => {
    const second: PlanBlock = { ...PIER, from: '12:00', to: '13:00', start: 600, end: 750 };
    const late: PlanBlock = { ...PIER, from: '20:00', to: '21:00', start: 1800, end: 1950 };
    const events: RunEvent[] = [
      plan(0, 'agent-1', [PIER, second]),
      ...Array.from({ length: 30 }, (_, i) => decision(150 + i * 10, AT_PIER)), action(200, 'fish'),
      plan(700, 'agent-1', [late]),                                 // replaced while its second block was on: that one is not judged
    ];
    expect(planMeasures(events, 'agent-1', DAY, 1000)).toEqual({ plans: 2, blocks: 1, kept: 1, replans: 0 });
    expect(planMeasures(events, 'agent-1', DAY, 2000)).toEqual({ plans: 2, blocks: 2, kept: 1, replans: 0 });
    expect(planMeasures(events, 'agent-2', DAY, 2000)).toEqual({ plans: 0, blocks: 0, kept: 0, replans: 0 });
    expect(HOUR * 24).toBe(DAY);
  });

  it('a re-plan after a surprise is a new plan within 10 island minutes of a drop, crime, fire starting, death or owner message to it', () => {
    const tenMin = DAY / 144;                                     // 25 s
    const at = (t: number, e: Record<string, unknown>): RunEvent => ({ t, ...e } as RunEvent);
    const events: RunEvent[] = [
      plan(0),                                                    // a first plan is no re-plan
      at(100, { type: 'drop', itemId: 'item#1', kind: 'berry', pos: { x: 0, y: 0, h: 0 } }), plan(100 + tenMin),
      plan(1000),                                                 // no surprise before it
      at(2000, { type: 'owner_message', to: 'agent-2', text: 'hi', replyTo: null }), plan(2010),   // a message to another
      at(3000, { type: 'owner_message', to: 'all', text: 'hi', replyTo: null }), plan(3020),
      at(4000, { type: 'crime', id: 'crime#1', kind: 'theft', offender: 'agent-2', victim: null, target: 'x', witnesses: [], punished: false }), plan(4100),
      at(5000, { type: 'death', agentId: 'agent-2', cause: 'thirst' }), plan(5005),
      at(6000, { type: 'fire', action: 'ended', fire: 'fire#1', by: null, burned: 3, crimes: [] }), plan(6001),   // a fire ending is no surprise
      at(6100, { type: 'world_delta', itemsAdded: [], itemsRemoved: [], objectsChanged: [], objectsRemoved: [], fires: { started: [12], ended: [] } }), plan(6110),
      at(6900, { type: 'life_started', life: 2, notebookKept: {} }),
      at(6950, { type: 'drop', itemId: 'item#2', kind: 'berry', pos: { x: 0, y: 0, h: 0 } }), plan(6960),   // a first plan of a new life
    ];
    expect(planMeasures(events, 'agent-1', DAY, 7000).replans).toBe(4);
  });
});
