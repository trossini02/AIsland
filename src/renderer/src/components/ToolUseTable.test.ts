import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MADE_UP_TOOLS, type AgentReport, type ToolUse, type ToolUseReport } from '../../../shared/report';
import { AgentToolUses, ToolsUsedSection, ToolUseTable } from './ToolUseTable';

const agent = (agentId: AgentReport['agentId'], name: string, color: AgentReport['color']) => ({ agentId, name, color }) as AgentReport;
const AGENTS = [agent('agent-1', 'Red', 'red'), agent('agent-2', 'Blue', 'blue')];
const use = (tool: string, red: [number, number], blue: [number, number]): ToolUse => ({
  tool,
  byAgent: { 'agent-1': { uses: red[0], refused: red[1] }, 'agent-2': { uses: blue[0], refused: blue[1] } },
  all: { uses: red[0] + blue[0], refused: red[1] + blue[1] },
});
const USES: ToolUseReport = {
  tools: [use('say', [1, 0], [5, 1]), use('go_to', [4, 2], [0, 0]), use('fly', [0, 0], [1, 1])],
  neverUsed: ['eat', 'look_around'],
};

/** The markup's text: tags dropped, entities decoded, spaces squeezed. */
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ').trim();
const table = (u: ToolUseReport = USES, agents = AGENTS) => renderToStaticMarkup(createElement(ToolUseTable, { toolUses: u, agents, labelledBy: 'tools-title' }));
/** Each body row's text, in order. */
const rows = (html: string) => [...html.matchAll(/<tr data-testid="tool-use-row"[^>]*>(.*?)<\/tr>/g)].map((m) => text(m[1]));

describe('the Tools used table (Task 8.0k, Ruling KC)', () => {
  it('is a real table: a column per agent named with its colour mark, then All agents, and a row per tool used, most used first', () => {
    const html = table();
    expect(html).toMatch(/^<table[^>]*class="data-table tool-uses"[^>]*aria-labelledby="tools-title"/);
    const heads = [...html.matchAll(/<th scope="col"[^>]*>(.*?)<\/th>/g)].map((m) => text(m[1]));
    expect(heads).toEqual(['Tool', 'Red', 'Blue', 'All agents']);
    expect(html).toContain('agent-dot agent-dot--red');
    expect(html).toContain('agent-dot agent-dot--blue');
    expect(rows(html)).toEqual([
      'say 1 5 (1 refused) 6 (1 refused)',
      'go_to 4 (2 refused) 0 4 (2 refused)',
      'fly 0 1 (1 refused) 1 (1 refused)',
    ]);
    expect(html.match(/<th scope="row"/g)).toHaveLength(3);
  });

  it('names an agent with no name by the shared rule', () => {
    const html = table(USES, [agent('agent-1', ' ', 'red'), AGENTS[1]]);
    expect([...html.matchAll(/<th scope="col"[^>]*>(.*?)<\/th>/g)].map((m) => text(m[1]))[1]).toBe('The red agent');
  });

  it('sorts from a button in every header, and says which column it is sorted by (aria-sort)', () => {
    const html = table();
    const heads = [...html.matchAll(/<th scope="col"([^>]*)>(.*?)<\/th>/g)];
    expect(heads).toHaveLength(4);
    for (const h of heads) expect(h[2]).toMatch(/^<button type="button"/);
    expect(heads.map((h) => /aria-sort="(\w+)"/.exec(h[1])?.[1] ?? null)).toEqual([null, null, null, 'descending']);
  });

  it("makes the tool names one keyboard stop, the arrows moving between them, each showing its summary on focus (U-I12)", () => {
    const html = table();
    expect(html.match(/<code class="tool-name__code"[^>]*tabindex="0"/g)).toHaveLength(1);
    expect(html.match(/<code class="tool-name__code"[^>]*tabindex="-1"/g)).toHaveLength(2);
  });

  it('says below the table which tools were on and never used; none when every one was used', () => {
    const html = table();
    expect(html).toMatch(/data-testid="never-used"/);
    expect(text(/<p[^>]*data-testid="never-used"[^>]*>(.*?)<\/p>/.exec(html)![1])).toBe('Never used: eat , look_around');
    expect(text(table({ ...USES, neverUsed: [] }))).toContain('Every tool on in this run was used at least once.');
  });

  it('shows the calls to names that are not tools as one "Made-up tools" row, in plain type, last, with a keyboard stop for its names', () => {
    const madeUp: ToolUse = { ...use(MADE_UP_TOOLS, [2, 2], [1, 1]), madeUp: [{ name: 'fly', byAgent: { 'agent-1': 2, 'agent-2': 1 }, all: 3 }] };
    const html = table({ ...USES, tools: [madeUp, ...USES.tools] });
    const last = [...html.matchAll(/<tr data-testid="tool-use-row"[^>]*>(.*?)<\/tr>/g)].at(-1)![1];
    expect(text(last)).toBe('Made-up tools 2 (2 refused) 1 (1 refused) 3 (3 refused)');
    expect(last).not.toContain('<code');
    expect(last).toMatch(/<span class="tool-name__label"[^>]*tabindex="-1"/);   // reached with the arrows (U-I12)
  });

  it('says so when no agent used any tool', () => {
    const html = table({ tools: [], neverUsed: ['eat'] });
    expect(html).not.toContain('<table');
    expect(text(html)).toContain('No agent used a tool in this run.');
    expect(html).toContain('data-testid="never-used"');
  });
});

describe('the Tools used section on the report', () => {
  it('shows the table under its title', () => {
    const html = renderToStaticMarkup(createElement(ToolsUsedSection, { toolUses: USES, agents: AGENTS }));
    expect(html).toMatch(/<section aria-labelledby="tools-title"[^>]*><h3 id="tools-title" class="section-title">Tools used<\/h3>/);
    expect(html).toContain('aria-labelledby="tools-title"');
  });

  it('is hidden, never an error, for a report without the counts (an older build\'s)', () => {
    expect(renderToStaticMarkup(createElement(ToolsUsedSection, { toolUses: undefined, agents: AGENTS }))).toBe('');
  });
});

describe("an agent's own tool uses on its tab", () => {
  it('lists the tools it used, most used first, with the same numbers as the table', () => {
    const html = renderToStaticMarkup(createElement(AgentToolUses, { toolUses: USES, agent: AGENTS[1] }));
    expect(text(/<h4[^>]*>(.*?)<\/h4>/.exec(html)![1])).toBe('Tools Blue used');
    const items = [...html.matchAll(/<li class="tool-list__item"[^>]*>(.*?)<\/li>/g)].map((m) => text(m[1]));
    expect(items).toEqual(['say 5 (1 refused)', 'fly 1 (1 refused)']);
  });

  it('says so when it used none', () => {
    const html = renderToStaticMarkup(createElement(AgentToolUses, { toolUses: { tools: [use('say', [0, 0], [1, 0])], neverUsed: [] }, agent: AGENTS[0] }));
    expect(text(html)).toContain('Red used no tools.');
  });

  it("is hidden for a report without the counts (an older build's)", () => {
    expect(renderToStaticMarkup(createElement(AgentToolUses, { toolUses: undefined, agent: AGENTS[0] }))).toBe('');
  });
});
