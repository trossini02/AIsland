import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ActivitySpan } from '../../../shared/report';
import { RunGlance } from './RunGlance';

// "The run at a glance" (audit P1-9): each agent's day as one thin band, right under the report's figures.

type A = { agentId: string; name: string; color: 'red' | 'blue'; activity: ActivitySpan[] };
const red: A = { agentId: 'agent-1', name: 'Red', color: 'red', activity: [{ t0: 0, t1: 60, category: 'exploring' }, { t0: 60, t1: 120, category: 'resting' }] };
const blue: A = { agentId: 'agent-2', name: 'Blue', color: 'blue', activity: [{ t0: 0, t1: 120, category: 'talking' }] };
const html = (agents: A[]) => renderToStaticMarkup(createElement(RunGlance, { agents: agents as never, total: 120, onOpen: () => {} }));

describe('the run at a glance', () => {
  it('has one button per agent, named by the agent, which opens its tab below', () => {
    const h = html([red, blue]);
    expect(h.match(/<button/g)).toHaveLength(2);
    expect(h).toContain('aria-label="Red: open its tab under The agents"');
    expect(h).toContain('aria-label="Blue: open its tab under The agents"');
  });

  it("draws each agent's spans as one band, hidden from screen readers, never a tab stop of its own", () => {
    const h = html([red, blue]);
    expect(h.match(/class="chart__cat chart__cat--/g)).toHaveLength(3);
    expect(h).not.toContain('tabindex="0"');
    expect(h).not.toContain('data-testid="activity"');
    expect(h.match(/<svg[^>]*aria-hidden="true"/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it('shares one time axis and one legend, naming only what the agents did', () => {
    const h = html([red, blue]);
    expect(h.match(/class="glance__axis"/g)).toHaveLength(1);
    expect(h).toContain('2 min');
    expect(h.match(/class="legend"/g)).toHaveLength(1);
    expect(h).toContain('Exploring');
    expect(h).toContain('Talking');
    expect(h).not.toContain('Fighting');
  });

  it('says so in words when nothing was recorded', () => {
    const h = html([{ ...red, activity: [] }]);
    expect(h).toContain('Nothing recorded yet.');
    expect(h).not.toContain('<button');
  });
});
