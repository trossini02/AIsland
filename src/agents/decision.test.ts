import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ALL_TOOLS } from '../sim/tools';
import { makeRig, type Rig } from '../sim/tools/testkit';
import { decisionSchema, noteKey, parseDecision } from './decision';
import { systemPromptFor } from './prompt';
import { defaultAgent, defaultRunConfig, fullWorld } from '../shared/config';
import { toolsFor } from '../sim/tools';

const tools = ALL_TOOLS;

describe('parseDecision', () => {
  it('strips code fences', () => {
    expect(parseDecision('```json\n{"thought":"hi","actions":[]}\n```', false)).toMatchObject({ ok: true, decision: { thought: 'hi', mood: null, actions: [] } });
  });
  it('strips think tags and defaults args', () => {
    expect(parseDecision('<think>blah {x}</think>{"thought":"a","actions":[{"tool":"jump"}]}', false)).toMatchObject({ ok: true, decision: { actions: [{ tool: 'jump', args: {} }] } });
  });
  it('reads args written as JSON text, as the schema asks (Ruling LN), adding no words of its own', () => {
    const raw = JSON.stringify({ thought: 'hi', actions: [{ tool: 'say', args: JSON.stringify({ text: 'hello' }) }, { tool: 'jump', arguments: '{"a":2}' }] });
    expect(parseDecision(raw, false)).toEqual({ ok: true, decision: { thought: 'hi', mood: null, actions: [{ tool: 'say', args: { text: 'hello' } }, { tool: 'jump', args: { a: 2 } }] }, warnings: [] });
    expect(parseDecision('{"actions":[{"tool":"go_to","args":"{\\"target\\":\\"lake\\"}"}]}', false))
      .toMatchObject({ ok: true, decision: { actions: [{ tool: 'go_to', args: { target: 'lake' } }] }, warnings: [] });
  });
  it('accepts args as an object too (a model answering with no schema held to it)', () => {
    const r = parseDecision('{"actions":[{"tool":"go_to","args":{"target":"lake"}}]}', false);
    expect(r).toEqual({ ok: true, decision: { thought: '', mood: null, actions: [{ tool: 'go_to', args: { target: 'lake' } }] }, warnings: [] });
  });
  it('keeps args that hold no JSON object as they were written, so the call is refused saying so, never run with {} (Ruling LN)', () => {
    for (const args of ['hello', '[1]', '{bad', '"x"', 'target: lake']) {
      expect(parseDecision(JSON.stringify({ actions: [{ tool: 'say', args }] }), false), args)
        .toEqual({ ok: true, decision: { thought: '', mood: null, actions: [{ tool: 'say', args: {}, argsText: args }] }, warnings: [] });
    }
    // A value that is neither text nor an object is kept as its JSON.
    expect(parseDecision('{"actions":[{"tool":"sleep","args":8},{"tool":"jump","args":[1]},{"tool":"jump","args":true}]}', false))
      .toMatchObject({ ok: true, decision: { actions: [{ tool: 'sleep', args: {}, argsText: '8' }, { tool: 'jump', args: {}, argsText: '[1]' }, { tool: 'jump', args: {}, argsText: 'true' }] } });
  });
  it('takes input and parameters as other names for args (Ruling LS), the same for every model', () => {
    const r = parseDecision('{"actions":[{"name":"sleep","input":{"hours":8}},{"tool":"drink","parameters":{"source":"well"}},'
      + '{"tool":"say","input":"{\\"text\\":\\"hi\\"}"}]}', false) as any;
    expect(r.decision.actions).toEqual([{ tool: 'sleep', args: { hours: 8 } }, { tool: 'drink', args: { source: 'well' } }, { tool: 'say', args: { text: 'hi' } }]);
  });
  it('keeps the names of params written beside args, on the action itself, so the call is refused saying so (Ruling LS)', () => {
    const r = parseDecision('{"actions":[{"tool":"sleep","hours":8},{"tool":"go_to","args":"{}","target":"lake","speed":"fast"},{"tool":"jump","args":"{}"}]}', false) as any;
    expect(r.decision.actions).toEqual([
      { tool: 'sleep', args: {}, outsideArgs: ['hours'] },
      { tool: 'go_to', args: {}, outsideArgs: ['target', 'speed'] },
      { tool: 'jump', args: {} },
    ]);
    expect(r.warnings).toEqual([]);
  });
  it('missing, null or empty args are no args: the tool then says what it needs', () => {
    const r = parseDecision('{"actions":[{"tool":"jump"},{"tool":"jump","args":null},{"tool":"jump","args":""},{"tool":"jump","args":"  "}]}', false) as any;
    expect(r.decision.actions).toEqual([{ tool: 'jump', args: {} }, { tool: 'jump', args: {} }, { tool: 'jump', args: {} }, { tool: 'jump', args: {} }]);
  });

  it('accepts name/arguments aliases', () => {
    expect(parseDecision('{"actions":[{"name":"jump","arguments":{"a":1}}]}', false)).toMatchObject({ ok: true, decision: { thought: '', actions: [{ tool: 'jump', args: { a: 1 } }] } });
  });
  it('keeps only 5 actions', () => {
    const seven = JSON.stringify({ thought: '', actions: Array(7).fill({ tool: 'jump', args: {} }) });
    const r7 = parseDecision(seven, false) as any;
    expect(r7.decision.actions).toHaveLength(5);
    expect(r7.warnings).toContain('Only the first 5 actions were used.');
  });
  it('cuts thought to 600 characters', () => {
    const r = parseDecision(JSON.stringify({ thought: 'x'.repeat(900), actions: [] }), false) as any;
    expect(r.decision.thought).toHaveLength(600);
  });
  it('clamps mood', () => {
    expect((parseDecision('{"thought":"","mood":{"word":"calm","pleasant":9,"strength":0},"actions":[]}', true) as any).decision.mood).toEqual({ word: 'calm', pleasant: 5, strength: 1 });
    expect((parseDecision('{"mood":{"word":"  ' + 'a'.repeat(40) + '","pleasant":-2.6,"strength":9},"actions":[]}', true) as any).decision.mood).toEqual({ word: 'a'.repeat(30), pleasant: -3, strength: 5 });
  });
  it('warns on missing mood', () => {
    const nm = parseDecision('{"thought":"","actions":[]}', true) as any;
    expect(nm.decision.mood).toBeNull();
    expect(nm.warnings).toContain('No usable mood given.');
  });
  it('ignores mood when off', () => {
    const r = parseDecision('{"mood":{"word":"x","pleasant":1,"strength":1},"actions":[]}', false) as any;
    expect(r.decision.mood).toBeNull();
    expect(r.warnings).not.toContain('No usable mood given.');
  });
  it('survives non-string input and unterminated think', () => {
    expect(parseDecision(null as any, false)).toEqual({ ok: false, error: 'No JSON object found.' });
    expect(parseDecision(undefined as any, false)).toEqual({ ok: false, error: 'No JSON object found.' });
    expect(parseDecision('<think>plan: {"a":1}', false)).toEqual({ ok: false, error: 'No JSON object found.' });
    expect(parseDecision('<think>{"a":1}</think>{"thought":"ok","actions":[]}', false)).toMatchObject({ ok: true, decision: { thought: 'ok' } });
  });
  it('reports errors', () => {
    expect(parseDecision('I refuse to do this.', true)).toEqual({ ok: false, error: 'No JSON object found.' });
    expect(parseDecision('{"thought":"x","actions":"jump"}', false)).toEqual({ ok: false, error: 'actions must be a list.' });
    expect(parseDecision('{"thought":"x",,}', false)).toMatchObject({ ok: false, error: expect.stringMatching(/^Invalid JSON: /) });
  });
  it('takes the first balanced object, ignoring braces in strings', () => {
    const r = parseDecision('Sure! {"thought":"a } b","actions":[]} trailing {"x":1}', false) as any;
    expect(r.decision.thought).toBe('a } b');
  });
});

describe('decisionSchema (Ruling LN: one small answer shape for every model)', () => {
  const names = tools.map((t) => t.name);

  it("has one action shape: the tool, one of this call's tool names, and its args as JSON text", () => {
    expect(decisionSchema(tools, true)).toEqual({
      type: 'object',
      properties: {
        thought: { type: 'string' },
        actions: {
          type: 'array',
          maxItems: 5,
          items: {
            type: 'object',
            properties: { tool: { type: 'string', enum: names }, args: { type: 'string' } },
            required: ['tool', 'args'],
            additionalProperties: false,
          },
        },
        mood: {
          type: 'object',
          properties: {
            word: { type: 'string' },
            pleasant: { type: 'integer', minimum: -5, maximum: 5 },
            strength: { type: 'integer', minimum: 1, maximum: 5 },
          },
          required: ['word', 'pleasant', 'strength'],
        },
      },
      required: ['thought', 'mood', 'actions'],
    });
  });

  it("without mood it has no mood; its tools are the call's own, in their order", () => {
    const s = decisionSchema(tools, false) as any;
    expect(s.required).toEqual(['thought', 'actions']);
    expect(s.properties.mood).toBeUndefined();
    const some = tools.filter((t) => ['say', 'go_to', 'look_around'].includes(t.name));
    expect((decisionSchema(some, false) as any).properties.actions.items.properties.tool.enum).toEqual(some.map((t) => t.name));
  });

  it('stays small whatever the tools: under 4 kB with every tool there is', () => {
    expect(JSON.stringify(decisionSchema(tools, true)).length).toBeLessThan(4000);
  });
});

describe("a decision's actions on the island (Ruling LN: wrong args are reported, never silently defaulted)", () => {
  let rig: Rig;
  beforeAll(() => { rig = makeRig(); });
  beforeEach(() => rig.reset());
  const run = (raw: string): string[] => {
    const r = parseDecision(raw, false);
    if (!r.ok) throw new Error(r.error);
    return rig.q.accept(rig.ctx, r.decision.actions, tools);
  };

  it('runs a call whose args are JSON text', () => {
    run('{"thought":"","actions":[{"tool":"go_to","args":"{\\"target\\":\\"big rock\\"}"}]}');
    expect(rig.q.current?.kind).toBe('walk');
  });

  it('reports an unknown parameter and does not run that call; the others still run', () => {
    const lines = run('{"thought":"","actions":[{"tool":"go_to","args":"{\\"place\\":\\"big rock\\"}"},{"tool":"look_around","args":"{}"}]}');
    expect(lines[0]).toBe('go_to: unknown parameter "place" (it takes: target, run?, enter?).');
    expect(lines[1]).toMatch(/^look_around: /);
    expect(rig.q.current).toBeNull();
    expect(run('{"thought":"","actions":[{"tool":"drink","args":"{\\"sourc\\":\\"well\\"}"}]}')).toEqual(['drink: unknown parameter "sourc" (it takes: source?).']);
    expect(rig.q.current).toBeNull();
  });

  it('reports args that are not a JSON object and does not run that call; the others still run', () => {
    const lines = run('{"thought":"","actions":[{"tool":"go_to","args":"big rock"},{"tool":"look_around","args":"{}"}]}');
    expect(lines[0]).toBe('go_to: its args must be a JSON object, like {"target": "..."} (it takes: target, run?, enter?).');
    expect(lines[1]).toMatch(/^look_around: /);
    expect(rig.q.current).toBeNull();
    expect(rig.events.find((e) => e.type === 'action' && e.tool === 'go_to'))
      .toMatchObject({ ok: false, message: 'its args must be a JSON object, like {"target": "..."} (it takes: target, run?, enter?).' });
  });

  it('refuses a call whose params were written beside args, saying where they go; the others still run (Ruling LS)', () => {
    const lines = run('{"thought":"","actions":[{"tool":"wait","seconds":8},{"tool":"go_to","target":"big rock"},{"tool":"look_around","args":"{}"}]}');
    expect(lines[0]).toBe('wait: put its parameters inside "args", like {"tool": "wait", "args": "{\\"seconds\\": <number>}"} (found: seconds).');
    expect(lines[1]).toBe('go_to: put its parameters inside "args", like {"tool": "go_to", "args": "{\\"target\\": \\"...\\"}"} (found: target).');
    expect(lines[2]).toMatch(/^look_around: /);
    expect(rig.q.current).toBeNull();
  });

  it('runs a call whose args came under another name (Ruling LS)', () => {
    run('{"thought":"","actions":[{"name":"go_to","input":{"target":"big rock"}}]}');
    expect(rig.q.current?.kind).toBe('walk');
    rig.reset();
    run('{"thought":"","actions":[{"tool":"go_to","parameters":"{\\"target\\":\\"big rock\\"}"}]}');
    expect(rig.q.current?.kind).toBe('walk');
  });

  it('runs a call whose args came as an object', () => {
    run('{"thought":"","actions":[{"tool":"go_to","args":{"target":"big rock"}}]}');
    expect(rig.q.current?.kind).toBe('walk');
  });
});

describe('the reply\'s free-text field: "plan" for Claude models (reasoning_extraction refusals, 2026-11-25)', () => {
  it('names it plan for Claude models on any provider, thought for every other model', () => {
    expect(noteKey('claude-haiku-5-5')).toBe('plan');
    expect(noteKey('anthropic/claude-haiku-5.5')).toBe('plan');
    expect(noteKey('deepseek/deepseek-v4.1-flash')).toBe('thought');
    expect(noteKey('qwen3.5:9b')).toBe('thought');
  });

  it('asks Claude for a plan in the schema and the prompt, and reads either word into the decision thought', () => {
    const schema = decisionSchema(ALL_TOOLS, false, 'plan') as { properties: Record<string, unknown>; required: string[] };
    expect(Object.keys(schema.properties)).toContain('plan');
    expect(Object.keys(schema.properties)).not.toContain('thought');
    expect(schema.required).toEqual(['plan', 'actions']);
    expect((decisionSchema(ALL_TOOLS, false) as { required: string[] }).required).toEqual(['thought', 'actions']);
    const run = defaultRunConfig(fullWorld(1));
    const claude = { ...defaultAgent(0, 'anthropic', 'claude-haiku-5-5') };
    const other = { ...defaultAgent(1, 'openrouter', 'deepseek/deepseek-v4.1-flash') };
    expect(systemPromptFor(run, claude, toolsFor(run, claude.id))).toContain('{"plan": "..."');
    expect(systemPromptFor(run, claude, toolsFor(run, claude.id))).not.toContain('"thought"');
    expect(systemPromptFor(run, other, toolsFor(run, other.id))).toContain('{"thought": "..."');
    expect(parseDecision('{"plan":"go fish","actions":[]}', false)).toMatchObject({ ok: true, decision: { thought: 'go fish' } });
    expect(parseDecision('{"thought":"go fish","actions":[]}', false)).toMatchObject({ ok: true, decision: { thought: 'go fish' } });
  });
});
