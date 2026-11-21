import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../../../shared/config';
import { GoalSection } from './GoalSection';

// Task 4.12 (Ruling NT): the Goal section shows the very paragraph the run will tell every agent. A run is made with this
// app's rules (withCurrentVersions), so a setup copied from an older run ("Run again") shows the island-clock words too.
describe('the Goal section', () => {
  const setup = (rulesVersion: number): RunConfig => ({
    ...defaultRunConfig(fullWorld(1)), agents: [defaultAgent(0, 'fake', 'fake'), defaultAgent(1, 'fake', 'fake')],
    goal: { id: 'survive', n: null, place: null, text: null }, resetEveryHours: 0.25, dayLengthMinutes: 60, rulesVersion,
  });
  const paragraphOf = (cfg: RunConfig): string =>
    /data-testid="goal-paragraph">“(.*?)”<\/p>/.exec(renderToStaticMarkup(createElement(GoalSection, { config: cfg, onChange: () => {} })))![1];

  it('says the reset period on the island clock, also for a setup copied from a run made with older rules', () => {
    const said = 'Your shared goal: everyone survives. You are all working on it together. The island starts again every 6 island hours, '
      + 'and the goal starts again with it.';
    expect(paragraphOf(setup(4))).toBe(said);
    expect(paragraphOf(setup(1))).toBe(said);
  });

  // Task TR (fix round 1): the places offered are those of the island the new run is made on (this app's world version),
  // also for a setup copied from a run on world version 2, whose running track new islands don't have: it stays chosen,
  // marked "(not on this island)", until the owner picks another place.
  it('lists the places of the island the new run gets: an old run\'s running track shows as not on this island', () => {
    const old: RunConfig = {
      ...setup(4), world: { ...fullWorld(1), worldgenVersion: 2 }, goal: { id: 'together', n: null, place: 'running track', text: null },
    };
    const html = renderToStaticMarkup(createElement(GoalSection, { config: old, onChange: () => {} }));
    const options = [...html.matchAll(/<option value="([^"]*)"[^>]*>([^<]*)<\/option>/g)].map((m) => [m[1], m[2]]);
    expect(options).toContainEqual(['running track', 'running track (not on this island)']);
    expect(options.filter(([v]) => v === 'running track' || v === 'bridge')).toHaveLength(1);
    expect(options.map(([v]) => v)).toContain('well');
  });
});
