import { describe, expect, it } from 'vitest';
import { MADE_UP_TOOLS, type ToolUse, type ToolUseReport } from '../../shared/report';
import { TOOL_CATALOGUE } from '../../shared/toolCatalogue';
import { DEFAULT_TOOL_SORT, agentToolUses, madeUpText, nextToolSort, refusedText, sortToolUses, toolSummary } from './toolUses';

const use = (tool: string, red: [number, number], blue: [number, number]): ToolUse => ({
  tool,
  byAgent: { 'agent-1': { uses: red[0], refused: red[1] }, 'agent-2': { uses: blue[0], refused: blue[1] } },
  all: { uses: red[0] + blue[0], refused: red[1] + blue[1] },
});
// As the report sends them: most used first (all agents), ties by name.
const TOOLS: ToolUse[] = [use('say', [1, 0], [5, 1]), use('go_to', [4, 2], [0, 0]), use('wave', [0, 0], [4, 0]), use('eat', [2, 0], [0, 0])];
const names = (tools: ToolUse[]) => tools.map((t) => t.tool);
/** The "Made-up tools" row (Ruling KE): Red called fly twice; Blue called fly once and teleport three times; all refused. */
const MADE_UP: ToolUse = {
  ...use(MADE_UP_TOOLS, [2, 2], [4, 4]),
  madeUp: [{ name: 'fly', byAgent: { 'agent-1': 2, 'agent-2': 1 }, all: 3 }, { name: 'teleport', byAgent: { 'agent-1': 0, 'agent-2': 3 }, all: 3 }],
};

describe('the Tools used table\'s sort (Task 8.0k)', () => {
  it('starts with the most used (all agents) first', () => {
    expect(DEFAULT_TOOL_SORT).toEqual({ key: 'all', dir: 'descending' });
    expect(names(sortToolUses(TOOLS, DEFAULT_TOOL_SORT))).toEqual(['say', 'go_to', 'wave', 'eat']);
  });

  it("sorts by one agent's uses, most first, ties by name", () => {
    expect(names(sortToolUses(TOOLS, { key: 'agent-1', dir: 'descending' }))).toEqual(['go_to', 'eat', 'say', 'wave']);
    expect(names(sortToolUses(TOOLS, { key: 'agent-2', dir: 'descending' }))).toEqual(['say', 'wave', 'eat', 'go_to']);
    expect(names(sortToolUses(TOOLS, { key: 'agent-2', dir: 'ascending' }))).toEqual(['eat', 'go_to', 'wave', 'say']);
  });

  it('sorts by name, A to Z or Z to A', () => {
    expect(names(sortToolUses(TOOLS, { key: 'tool', dir: 'ascending' }))).toEqual(['eat', 'go_to', 'say', 'wave']);
    expect(names(sortToolUses(TOOLS, { key: 'tool', dir: 'descending' }))).toEqual(['wave', 'say', 'go_to', 'eat']);
  });

  it('keeps the "Made-up tools" row last, whatever the order (it is no tool)', () => {
    const tools = [...TOOLS.slice(0, 2), MADE_UP, ...TOOLS.slice(2)];
    for (const sort of [DEFAULT_TOOL_SORT, { key: 'tool', dir: 'ascending' }, { key: 'tool', dir: 'descending' }, { key: 'agent-2', dir: 'descending' },
      { key: 'all', dir: 'ascending' }] as const) {
      expect(names(sortToolUses(tools, sort)).at(-1)).toBe(MADE_UP_TOOLS);
    }
    expect(names(sortToolUses(tools, DEFAULT_TOOL_SORT))).toEqual(['say', 'go_to', 'wave', 'eat', MADE_UP_TOOLS]);
  });

  it('never changes the list it was given', () => {
    const before = names(TOOLS);
    sortToolUses(TOOLS, { key: 'tool', dir: 'ascending' });
    expect(names(TOOLS)).toEqual(before);
  });

  it('pressing a new header sorts by it (names A to Z, counts most first); pressing it again turns the order round', () => {
    expect(nextToolSort(DEFAULT_TOOL_SORT, 'tool')).toEqual({ key: 'tool', dir: 'ascending' });
    expect(nextToolSort({ key: 'tool', dir: 'ascending' }, 'tool')).toEqual({ key: 'tool', dir: 'descending' });
    expect(nextToolSort({ key: 'tool', dir: 'descending' }, 'agent-2')).toEqual({ key: 'agent-2', dir: 'descending' });
    expect(nextToolSort({ key: 'agent-2', dir: 'descending' }, 'agent-2')).toEqual({ key: 'agent-2', dir: 'ascending' });
    expect(nextToolSort(DEFAULT_TOOL_SORT, 'all')).toEqual({ key: 'all', dir: 'ascending' });
  });
});

describe('a count in words (Ruling KC)', () => {
  it('follows a count with "(3 refused)" when some of its uses were refused or failed, so it reads "12 (3 refused)"; nothing otherwise', () => {
    expect(refusedText({ uses: 12, refused: 3 })).toBe('(3 refused)');
    expect(refusedText({ uses: 12, refused: 0 })).toBeNull();
    expect(refusedText(undefined)).toBeNull();
  });
});

describe("one agent's own tool uses, for its tab", () => {
  const report: ToolUseReport = { tools: TOOLS, neverUsed: ['look_around'] };

  it('lists only the tools it used, most used first, ties by name, with the same numbers as the table', () => {
    expect(agentToolUses(report, 'agent-1')).toEqual([
      { tool: 'go_to', count: { uses: 4, refused: 2 } }, { tool: 'eat', count: { uses: 2, refused: 0 } }, { tool: 'say', count: { uses: 1, refused: 0 } },
    ]);
    expect(agentToolUses(report, 'agent-2').map((u) => u.tool)).toEqual(['say', 'wave']);
    expect(agentToolUses(report, 'agent-3')).toEqual([]);
  });

  it('ends with its own made-up calls, when it made some', () => {
    const withMadeUp: ToolUseReport = { tools: [...TOOLS, MADE_UP], neverUsed: [] };
    expect(agentToolUses(withMadeUp, 'agent-2').map((u) => [u.tool, u.count.uses])).toEqual([['say', 5], ['wave', 4], [MADE_UP_TOOLS, 4]]);
    expect(agentToolUses(withMadeUp, 'agent-2').at(-1)!.madeUp).toBe(MADE_UP.madeUp);
  });
});

describe("the 'Made-up tools' row's tooltip (Ruling KE)", () => {
  it("lists every name with how many times it was called, most first; on an agent's tab only that agent's own", () => {
    expect(madeUpText(MADE_UP.madeUp!)).toBe("Names that aren't tools, so each call was refused: fly (3), teleport (3).");
    expect(madeUpText(MADE_UP.madeUp!, 'agent-2')).toBe("Names that aren't tools, so each call was refused: teleport (3), fly (1).");
    expect(madeUpText(MADE_UP.madeUp!, 'agent-1')).toBe("Names that aren't tools, so each call was refused: fly (2).");
  });

  it('cuts a long name to 40 characters and lists the 8 most called, then how many more (review M4)', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({ name: i === 0 ? 'x'.repeat(60) : `name${i}`, byAgent: { 'agent-1': 10 - i }, all: 10 - i }));
    expect(madeUpText(many)).toBe(
      `Names that aren't tools, so each call was refused: ${'x'.repeat(39)}… (10), name1 (9), name2 (8), name3 (7), name4 (6), name5 (5), `
      + 'name6 (4), name7 (3), and 2 more.',
    );
  });
});

describe("a tool's plain summary, for its tooltip", () => {
  it("is the catalogue's own words", () => {
    expect(toolSummary('look_around')).toBe(TOOL_CATALOGUE.look_around.summary);
  });

  it("knows an old run's tool that has another name now (Task 3.7: take_out became take_from)", () => {
    expect(toolSummary('take_out')).toBe('Take an item out of a chest.');
    expect(toolSummary('take_from')).toBe(TOOL_CATALOGUE.take_from.summary);
  });

  it('says so, plainly, for a name the catalogue has no entry for (an old log, or a made-up tool the app refused)', () => {
    expect(toolSummary('fly')).toBe("Not in the app's list of tools.");
    expect(toolSummary('constructor')).toBe("Not in the app's list of tools.");
  });
});
