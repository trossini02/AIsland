import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { estimateRun } from '../../../agents/pricing';
import type { PricePerM } from '../../../shared/agentTypes';
import type { RunConfig } from '../../../shared/config';
import { addAgent, initialSetup, setAgentModel, setAgentName, setAgentProvider } from '../screens/setupModel';
import { EstimateBody } from './EstimatePanel';

// The cost panel before a model is picked (Bug check 2026-11-14 M4): it asks for a model, it doesn't say "price unknown".

const PRICE: PricePerM = { input: 1, output: 2, cacheRead: null, reasoning: null };
const text = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ').trim();
const body = (c: RunConfig, prices: Parameters<typeof estimateRun>[1]): string => {
  const nameOf = (id: string): string => c.agents.find((a) => a.id === id)?.name ?? id;
  return text(renderToStaticMarkup(createElement(EstimateBody, { est: estimateRun(c, prices), nameOf, config: c })));
};

describe('the cost panel', () => {
  it('on a fresh New run asks for a model, and says "price unknown" nowhere', () => {
    const c = { ...initialSetup(), interview: { ...initialSetup().interview, atEnd: true } };
    const words = body(c, {});
    // Audit P2-1: no figure yet is a dash, with what to do as help under it.
    expect(words.startsWith('— Pick a model for each agent to see the cost, interview and memory extras.')).toBe(true);
    // Audit P16: said once, under the dash, not again on each part's line.
    expect(words).not.toContain('pick a model first');
    expect(words).not.toContain('price unknown');
  });

  it("with one agent's model picked and another's not, names the one still to pick, and prices the other", () => {
    const c = setAgentModel(addAgent(initialSetup()), 'agent-2', 'x/y');
    const words = body(c, { 'agent-2': PRICE });
    expect(words).toMatch(/^about \$/);                                // Blue's part
    expect(words).toMatch(/Red pick a model Blue about \$/);
    expect(words).not.toContain('price unknown');
  });

  it('still says "price unknown" for a model that is picked but has no known price', () => {
    const c = setAgentModel(initialSetup(), 'agent-1', 'x/y');
    expect(body(c, {})).toContain('price unknown');
  });

  it('says Free once for a run that is all on this computer, and "free" on each row (audit P2-2)', () => {
    let c = setAgentModel(setAgentProvider(addAgent(initialSetup()), 'agent-1', 'ollama'), 'agent-1', 'llama3');
    c = setAgentModel(setAgentProvider(c, 'agent-2', 'ollama'), 'agent-2', 'llama3');
    const words = body({ ...c, interview: { ...c.interview, atEnd: true } }, {});
    expect(words.startsWith('Free Every model runs on this computer.')).toBe(true);
    expect(words).toContain('Interview at the end: free');
    expect(words).toMatch(/Red free Blue free/);
    expect(words.match(/runs on this computer/g)).toHaveLength(1);
  });

  it('names an agent whose name box is empty as the cards do, never a blank row (audit P2-2)', () => {
    const c = setAgentName(setAgentModel(addAgent(initialSetup()), 'agent-2', 'x/y'), 'agent-2', '');
    expect(body(c, { 'agent-2': PRICE })).toMatch(/The blue agent about \$/);
  });
});
