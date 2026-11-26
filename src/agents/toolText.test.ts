import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { allOnConfig, toolText } from '../run/promptSize';
import { FORMER_TOOLS } from '../shared/toolCatalogue';
import { ALL_TOOLS, toolsFor } from '../sim/tools';
import { TOOLS_HEADING, paramText, systemPromptFor, toolManualLines } from './prompt';

/**
 * Task 4.12: shorter tool text, the same tools. The manual lines of Task 4.1's baseline tools are at most 72% of what they
 * were (70% before Stage 3's facts joined them, Ruling OL), no tool changed shape, a parameter is text unless its manual line marks it, and the relationship tools say exactly
 * what they do (spec 4.9).
 */
interface BaselineTool { name: string; kind: string; params: string[]; required: string[] }
const BASELINE = JSON.parse(fs.readFileSync(new URL('../run/promptSize.baseline.json', import.meta.url), 'utf8')) as {
  allOn: { manualChars: number; tools: BaselineTool[] };
};
/** A baseline tool's name today: Stage 3 renamed take_out to take_from (Task 3.7, FORMER_TOOLS). */
const nowName = (name: string): string => FORMER_TOOLS[name]?.renamedTo ?? name;

/**
 * Stage 3's planned shape changes (Ruling OK, at the lane merge), each named: take_out became take_from, put_in's
 * `container` became `chest` (Task 3.7), and pick_up, drop, give, put_in and take_from gained an optional `count`
 * (Tasks 3.6, 3.7); and go_to gained an optional `enter` (the owner, 2026-11-26: no trespassing by mistake, going in on
 * purpose). Anything else that changes shape fails.
 */
const STAGE3_SHAPES: Record<string, BaselineTool> = {
  pick_up: { name: 'pick_up', kind: 'activity', params: ['item', 'count'], required: ['item'] },
  drop: { name: 'drop', kind: 'instant', params: ['item', 'count'], required: [] },
  give: { name: 'give', kind: 'activity', params: ['item', 'to', 'count'], required: ['item', 'to'] },
  put_in: { name: 'put_in', kind: 'activity', params: ['chest', 'item', 'count'], required: ['chest', 'item'] },
  take_out: { name: 'take_from', kind: 'activity', params: ['chest', 'item', 'count'], required: ['chest', 'item'] },
  go_to: { name: 'go_to', kind: 'activity', params: ['target', 'run', 'enter'], required: ['target'] },
};

describe('tool text (Task 4.12)', () => {
  it("the manual of the baseline's tools is at most 72% of its length before (Ruling OL)", () => {
    const cfg = allOnConfig();
    // Lines from the agent's whole list (a describe(has) reads the list), then only the baseline's tools, joined as the manual is.
    const tools = toolsFor(cfg, 'agent-1');
    const lines = toolManualLines(tools);
    const names = new Set(BASELINE.allOn.tools.map((t) => nowName(t.name)));   // take_from's line in take_out's place
    const kept = lines.filter((_, i) => names.has(tools[i].name));
    expect(kept).toHaveLength(names.size);
    // The heading counted on both sides (Ruling OL): Task 4.1's manual opened with "TOOLS:" (its manualChars has only the
    // lines), this one with TOOLS_HEADING, whose longer words pay for the ": string" no text param carries.
    const before = 'TOOLS:\n'.length + BASELINE.allOn.manualChars;
    const chars = `${TOOLS_HEADING}\n`.length + kept.join('\n').length;
    console.log(`Manual of the ${names.size} baseline tools with its heading: ${chars} characters, was ${before} `
      + `(${Math.round((chars / before) * 1000) / 10}%).`);
    // Ruling OL: no fact is dropped to fit. At the lane merge (M2) Stage 3's lines (the bag's slots and counts, chests, the
    // owner's trespass rule, the wooden pickaxe, doors and chests to set down) took Task 4.12's shortening and keep every
    // fact (the count says it counts things of the item's kind); the controller accepts up to 72% rather than lose one.
    // The margin was 2 characters after H1 (19,285 of 26,788: arrange's line says a thing laid in a home is its owner's,
    // Ruling CH, paid for in part by "ahead of you"), and again after housekeeping part 2 (x,y's floor under a roof above you
    // in build, dig and mine, and "(yours where you live)" in arrange's, paid for by shorter words that keep every fact).
    // Since Task TR the all-on run is on a version-3 island, whose build and smash lines name no running track: 19,244
    // (71.8%; 19,285 with the track words of a version 1 or 2 run), against a bound of 19,287.36, so 43 characters to spare.
    // No trespassing by mistake (2026-11-26): go_to's `enter` ("Go in though nobody who lives there is in: trespassing.") is
    // paid for by "Faster." for "Run, not walk: faster." and "You swim and climb" for "You swim through water and climb":
    // 19,286, 1 character to spare.
    expect(chars).toBeLessThanOrEqual(0.72 * before);
  });

  // Task 4.12's review: a tool that refuses unless something is near says what must be near; sleep walks to the bed, and
  // with no target the hand-action sentence doesn't say so; and the lines it found unclear read as the code works.
  it('keeps the facts the shorter copy had lost, and says them plainly', () => {
    const cfg = allOnConfig();
    const tools = toolsFor(cfg, 'agent-1');
    const lines = Object.fromEntries(toolManualLines(tools).map((l, i) => [tools[i].name, l]));
    expect(lines.make_soup).toContain('. You must be within 2 m of a lit campfire or fireplace and 6 m of fresh water.');
    expect(lines.offer_trade).toMatch(/^offer_trade\(agent, [^\n]*\): They must be within 15 m\. /);
    expect(lines.follow).toBe('follow(agent, seconds?: number 10-300 [Default 120.]): Keep a couple of steps behind them for a while. '
      + 'They must be in sight.');
    expect(lines.sleep).toMatch(/^sleep\(\): Go to your bed and sleep; with no bed free, where you are/);
    expect(lines.chop).toContain('): A felled tree gives 3 logs and 2 sticks; ');
    for (const n of ['chop', 'mine', 'dig']) expect(lines[n], n).toContain(" If the block is someone else's or a building's, its owner ");
    expect(lines.build).toContain(': a plank makes planks, a stone block or a block makes stone brick, ');
    expect(lines.sail).toContain(" from the stop you're at to another, ");
    expect(lines.pay).toContain('coins: number 1+ [');
    expect(lines.done_todo).toContain('n: number 1+ [');
  });

  // Housekeeping part 2 (H1 item 44): x,y with no height means the floor under a roof over the one at work, and the lines
  // say so: build's "on top" says it, dig and mine name the floor (a body's floor at x,y, its top outdoors).
  it('build, dig and mine say that x,y with no height is the floor under a roof above you', () => {
    const tools = toolsFor(allOnConfig(), 'agent-1');
    const lines = Object.fromEntries(toolManualLines(tools).map((l, i) => [tools[i].name, l]));
    expect(lines.build).toContain('. It goes on top (under a roof above you, on its floor), or at the height you give when ');
    expect(lines.build).toContain('height?: number [Metres (the h of x,y,h).]');
    expect(lines.dig).toContain('): Dig up the floor block of grass, dirt or sand: ');
    expect(lines.mine).toContain(': at x,y,h, the floor at x,y or the nearest bare block beside it, ');
  });

  it("no tool was removed or changed shape, but for Stage 3's named changes (Ruling OK)", () => {
    const now = new Map(toolText(allOnConfig(), 'agent-1').tools.map((t) => [t.name, t]));
    for (const b of BASELINE.allOn.tools) {
      const want = STAGE3_SHAPES[b.name];
      if (want) {
        // Each named change keeps the baseline's kind, and its required params as a set, renamed where Stage 3 renamed them
        // (container: chest).
        expect(want.kind, b.name).toBe(b.kind);
        expect(new Set(want.required), b.name).toEqual(new Set(b.required.map((p) => (p === 'container' ? 'chest' : p))));
      }
      expect(now.get(nowName(b.name)), b.name).toEqual(want ?? b);
    }
  });

  it('a parameter is text unless marked', () => {
    expect(paramText('agent', { type: 'string', required: true, description: '' })).toBe('agent');
    expect(paramText('target', { type: 'string', description: 'What to use it on.' })).toBe('target? [What to use it on.]');
    expect(paramText('item', { type: 'string', required: true, description: 'An id or kind.' })).toBe('item [An id or kind.]');
    // A number with only a lower end shows it too (Task 4.12's review: pay's coins, done_todo's n).
    expect(paramText('coins', { type: 'number', required: true, min: 1, description: 'Whole coins.' })).toBe('coins: number 1+ [Whole coins.]');
    expect(paramText('height', { type: 'number', description: 'Metres.' })).toBe('height?: number [Metres.]');
    // A number with both ends shows its range (Task 1.13's review: the range reached no model but in the refusal).
    expect(paramText('seconds', { type: 'number', required: true, min: 1, max: 120, description: '' })).toBe('seconds: number 1-120');
    expect(paramText('strength', { type: 'number', min: 0, max: 1, description: 'Default 0.5.' })).toBe('strength?: number 0-1 [Default 0.5.]');
    expect(paramText('run', { type: 'boolean', description: 'Run, faster.' })).toBe('run?: boolean [Run, faster.]');
    // An enum's values in full are its mark (Ruling LR).
    expect(paramText('kind', { type: 'string', required: true, enum: ['drum', 'flute'], description: '' })).toBe('kind: drum|flute');
    expect(paramText('mode', { type: 'string', enum: ['append', 'replace'], description: 'append adds.' })).toBe('mode?: append|replace [append adds.]');
    // A list names its fields, each one marked the same way.
    expect(paramText('blocks', {
      type: 'array', required: true, description: 'Up to 8.',
      items: { from: { type: 'string', required: true, description: 'Like 09:00.' }, n: { type: 'number', description: '' } },
    })).toBe('blocks: list of {from [Like 09:00.], n?: number} [Up to 8.]');
  });

  it('the manual says, once, that a parameter is text unless marked', () => {
    expect(TOOLS_HEADING).toBe('TOOLS (parameters are text unless marked number, boolean or list):');
    const cfg = allOnConfig();
    const a = cfg.agents[0];
    const prompt = systemPromptFor(cfg, a, toolsFor(cfg, a.id));
    expect(prompt.split(`${TOOLS_HEADING}\n`)).toHaveLength(2);
    expect(prompt).not.toContain(': string');
  });

  it('the relationship tools say exactly what they do', () => {
    const LOVE = ['ask_out', 'propose_partnership', 'accept_relationship', 'decline_relationship', 'break_up', 'hold_hands', 'kiss', 'move_in'];
    expect(Object.fromEntries(ALL_TOOLS.filter((t) => LOVE.includes(t.name)).map((t) => [t.name, t.description]))).toEqual({
      ask_out: 'Ask someone of the other sex, within 15 m, to date you. They have an island hour to answer yes or no.',
      propose_partnership: "Ask the one you're dating, within 15 m, to become partners. They have an island hour to answer.",
      accept_relationship: "Say yes to this agent's question: to date you, to be partners, or to move into your home. Only for those questions.",
      decline_relationship: "Say no to this agent's question: to date you, to be partners, or to move into your home.",
      break_up: 'End your relationship with this agent, from anywhere.',
      hold_hands: "Hold hands with the one you're dating or your partner.",
      kiss: "Kiss the one you're dating or your partner.",
      move_in: 'Ask your partner if you can move into their home. They have an island hour to answer.',
    });
  });
});
