import { describe, expect, it } from 'vitest';
import { SMARTER_OFF, defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../shared/config';
import { toolsFor } from '../sim/tools';
import type { ToolDef } from '../sim/tools/registry';
import { decisionSchema } from './decision';
import { END_OF_DAY_HEADING, END_OF_DAY_OUTPUT_TOKENS, END_OF_DAY_TOOLS, endOfDayBlock, endOfDayRefusal, endOfDayTools } from './endOfDay';
import { MAX_THOUGHT } from './decision';
import { NOTEBOOK_MAX } from './notebook';
import { FakeProvider } from './providers/fake';
import { OUTPUT_TOKENS } from './providers/types';
import { NOTE_MAX } from '../sim/people';
import { DAY_PLAN } from '../sim/tools/dayPlan';
import { GEMMA } from '../run/promptSize';

// Stage 2 Task 2.6: the one call an agent gets as it falls asleep at night, and what its answer may use.

/** A Full run of one agent, with Smarter agents' day plans on or off. */
function run(dayPlans: boolean): RunConfig {
  return { ...defaultRunConfig({ ...fullWorld(1), smarter: { ...SMARTER_OFF, on: dayPlans, dayPlans } }), agents: [defaultAgent(0, 'fake', 'fake')] };
}
const names = (tools: readonly ToolDef[]): string[] => tools.map((t) => t.name);

describe('the end-of-day call (Task 2.6)', () => {
  it('offers only the end-of-day tools the agent has', () => {
    expect(END_OF_DAY_TOOLS).toEqual(['write_notebook', 'plan_day', 'note_about']);
    const off = names(endOfDayTools(toolsFor(run(false), 'agent-1')));
    const on = names(endOfDayTools(toolsFor(run(true), 'agent-1')));
    expect(off).toEqual(['write_notebook']);
    expect(on).toEqual(['write_notebook', 'plan_day']);                    // note_about needs a second agent (Task 4.4)
    // Ruling GB: the block names plan_day only when it is on.
    expect(endOfDayBlock(off)).toBe('END OF THE DAY: You are lying down to sleep. Look back on your day and think about tomorrow. '
      + 'Now you can only use write_notebook. Then you sleep until morning, unless something wakes you.');
    expect(endOfDayBlock(off)).not.toContain('plan_day');
    expect(endOfDayBlock(on)).toContain('Now you can only use write_notebook, plan_day. ');
    expect(endOfDayBlock(on).startsWith(END_OF_DAY_HEADING)).toBe(true);
  });

  it('comes in the list\'s order whatever order the agent\'s tools are in, and is empty for an agent with none of them', () => {
    const tools = toolsFor(run(true), 'agent-1');
    expect(names(endOfDayTools([...tools].reverse()))).toEqual(['write_notebook', 'plan_day']);
    expect(endOfDayTools(tools.filter((t) => !END_OF_DAY_TOOLS.includes(t.name as never)))).toEqual([]);
  });

  it('a tool it could not use then is refused in words true in the morning, naming only the tools that were on', () => {
    expect(endOfDayRefusal(['write_notebook'])).toBe('You were lying down to sleep, so you could only use write_notebook.');
    expect(endOfDayRefusal(['write_notebook', 'plan_day'])).toBe('You were lying down to sleep, so you could only use write_notebook, plan_day.');
  });

  it('every Demo policy answers it with one notebook line about the day its observation names', async () => {
    const tools = endOfDayTools(toolsFor(run(true), 'agent-1'));
    for (const model of ['fake', 'fake-society', 'fake-villager', 'fake-builder']) {
      const p = new FakeProvider();
      const asked = `TIME: Day 3, 21:10 (night).\nYOU: at (1.0, 2.0), standing on sand.\n${endOfDayBlock(names(tools))}`;
      const res = await p.complete({
        model, agentId: 'agent-1', system: 'You are Red. You have a body', messages: [{ role: 'user', content: asked }],
        schema: decisionSchema(tools, true), thinking: 'off', maxOutputTokens: 600, timeoutMs: 1000,
      });
      const answer = JSON.parse(res.text) as { mood?: unknown; actions: { tool: string; args: string }[] };
      expect(answer.actions, model).toEqual([{ tool: 'write_notebook', args: JSON.stringify({ text: 'Day 3: I looked around and rested.' }) }]);
      expect(answer.mood, model).toBeDefined();                      // its form asks for a mood
    }
  });
});

describe("the end-of-day reply's allowance (whole-branch review agents I3)", () => {
  /** Prose with quotes and line breaks, which escaped JSON makes longest: `n` characters of it. */
  const prose = (n: number): string => 'I fished at the "pond" with Blue; tomorrow the hill.\n'.repeat(Math.ceil(n / 52)).slice(0, n);

  it('holds the largest legal end-of-day answer, as escaped JSON, counted as the most token-hungry model measured counts', () => {
    // The answer: the longest thought kept, a whole notebook written over, a plan of every block, and a full note.
    const block = { from: '09:00', to: '11:00', place: "Yellow and Purple's house", group: 'exploring' };
    const answer = JSON.stringify({
      thought: prose(MAX_THOUGHT), mood: { word: 'content', pleasant: 3, strength: 2 },
      actions: [
        { tool: 'write_notebook', args: JSON.stringify({ text: prose(NOTEBOOK_MAX), mode: 'replace' }) },
        { tool: 'plan_day', args: JSON.stringify({ blocks: Array.from({ length: DAY_PLAN.maxBlocks }, () => block) }) },
        { tool: 'note_about', args: JSON.stringify({ agent: 'Purple', text: prose(NOTE_MAX) }) },
      ],
    });
    const tokens = Math.ceil(answer.length / GEMMA.rest);                 // 2.6 characters a token: fewer than any other count
    expect(tokens).toBeLessThanOrEqual(END_OF_DAY_OUTPUT_TOKENS.off);
    expect(END_OF_DAY_OUTPUT_TOKENS.off - tokens).toBeLessThan(600);         // and not much more: margin, not a second budget
    // Thinking adds the same room it adds to every other turn.
    expect(END_OF_DAY_OUTPUT_TOKENS.low - END_OF_DAY_OUTPUT_TOKENS.off).toBe(OUTPUT_TOKENS.low - OUTPUT_TOKENS.off);
    expect(END_OF_DAY_OUTPUT_TOKENS.medium - END_OF_DAY_OUTPUT_TOKENS.off).toBe(OUTPUT_TOKENS.medium - OUTPUT_TOKENS.off);
  });
});
