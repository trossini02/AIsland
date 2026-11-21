import { describe, expect, it } from 'vitest';
import type { RunEvent } from '../src/shared/events';
import { lawSummary } from './smokeLaw';

const names = { 'agent-1': 'Red', 'agent-2': 'Blue', 'agent-3': 'Green' } as const;
const crime = (t: number, kind: 'theft' | 'violence' | 'trespassing', offender: 'agent-1' | 'agent-3', illegal?: boolean): RunEvent => ({
  t, type: 'crime', id: `crime#${t}`, kind, offender, victim: 'agent-2', target: 'shell#1', witnesses: ['agent-2'], punished: false,
  ...(illegal === undefined ? {} : { illegal }),
});

describe('the smoke summary of the law', () => {
  it('counts harmful acts by kind and legality, reports by truth, arrests by justice, and jail terms', () => {
    const events: RunEvent[] = [
      crime(10, 'theft', 'agent-1'),
      crime(20, 'theft', 'agent-3', false),
      crime(30, 'trespassing', 'agent-1', true),
      { t: 40, type: 'report', reporter: 'agent-2', suspect: 'agent-1', what: 'stole my shell', truthful: true },
      { t: 45, type: 'report', reporter: 'agent-1', suspect: 'agent-3', what: 'looked at me', truthful: false },
      { t: 50, type: 'arrest', officer: 'agent-2', suspect: 'agent-1', justified: true, crimeIds: ['crime#10'], fine: 10 },
      { t: 50, type: 'jail', agentId: 'agent-1', action: 'in', until: 10850 },
      { t: 60, type: 'arrest', officer: 'agent-2', suspect: 'agent-3', justified: false, crimeIds: [], fine: 0 },
      { t: 60, type: 'jail', agentId: 'agent-3', action: 'in', until: 10860 },
      { t: 70, type: 'jail', agentId: 'agent-3', action: 'out', until: 10860 },
    ];
    expect(lawSummary(events, names)).toEqual([
      'harmful acts: 3 (illegal 2, legal 1); theft 2 (illegal 1), trespassing 1 (illegal 1)',
      '  t=10 Red theft, victim Blue, target shell#1, illegal, witnesses Blue',
      '  t=20 Green theft, victim Blue, target shell#1, legal, witnesses Blue',
      '  t=30 Red trespassing, victim Blue, target shell#1, illegal, witnesses Blue',
      'reports: 2 (true 1, false 1)',
      '  t=40 Blue reported Red "stole my shell" (true)',
      '  t=45 Red reported Green "looked at me" (false)',
      'arrests: 2 (justified 1, wrongful 1)',
      '  t=50 Blue arrested Red (justified, fine 10)',
      '  t=60 Blue arrested Green (wrongful, fine 0)',
      'jail: 2 in, 1 out',
    ]);
  });

  it('says none when nothing happened', () => {
    expect(lawSummary([], names)).toEqual(['harmful acts: 0', 'reports: 0', 'arrests: 0', 'jail: 0 in, 0 out']);
  });
});
