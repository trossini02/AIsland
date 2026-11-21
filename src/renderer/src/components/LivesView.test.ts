import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgentReport, LifeReport } from '../../../shared/report';
import { LivesView } from './LivesView';

const agents = [{ agentId: 'agent-1', name: 'Red', color: 'red' }, { agentId: 'agent-2', name: 'Blue', color: 'blue' }] as AgentReport[];
const life = (notebooks: Record<string, string>): LifeReport => ({ life: 1, t0: 0, t1: 600, summary: ['a', 'b'], notebooks });
const html = (l: LifeReport) => renderToStaticMarkup(createElement(LivesView, { lives: [l], agents }));

describe('the Lives view: notebooks at the end of a life (audit P2-15)', () => {
  it('says it once when no agent wrote in its notebook, not once per agent', () => {
    const h = html(life({}));
    expect(h).toContain('No agent wrote in its notebook in Life 1.');
    expect(h).not.toContain('notebook was empty');
  });

  it("still names each one that is empty beside one that isn't", () => {
    const h = html(life({ 'agent-1': 'I found a shell.' }));
    expect(h).toContain('Red&#x27;s notebook at the end of Life 1');
    expect(h).toContain('Blue&#x27;s notebook was empty at the end of Life 1.');
  });
});
