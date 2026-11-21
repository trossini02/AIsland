import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgentReport } from '../../shared/report';
import { TimelineTables } from './components/TimelineTables';

/** An agent's report with `spans` activity spans and `moods` mood points, all else empty. */
const agentWith = (spans: number, moods: number): AgentReport => ({
  activity: Array.from({ length: spans }, (_, i) => ({ t0: i * 10, t1: i * 10 + 10, category: 'exploring' as const })),
  moods: Array.from({ length: moods }, (_, i) => ({ t: i * 10, word: 'calm', pleasant: 1, strength: 1 })),
} as unknown as AgentReport);

const html = (spans: number, moods: number): string => renderToStaticMarkup(
  createElement(TimelineTables, { agent: agentWith(spans, moods), askMood: true, drops: [], nameOf: (id: string) => id }),
);

describe('"See it as a table" says where it stops (renderer M4)', () => {
  it('shows the first 200 rows of a long run, and says how many there are', () => {
    const long = html(450, 300);
    expect(long.match(/<tr>/g)?.length).toBe(2 + 200 + 200);                  // two header rows, 200 spans, 200 moods
    expect(long).toContain('Showing the first 200 of 450.');
    expect(long).toContain('Showing the first 200 of 300.');
  });

  it('says nothing more when every row fits', () => {
    expect(html(12, 5)).not.toContain('Showing the first');
  });
});
