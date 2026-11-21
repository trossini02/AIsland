import { describe, expect, it } from 'vitest';
import type { VoteEntry } from '../../shared/report';
import { ballotsText, voteResult } from './votes';

const names: Record<string, string> = { 'agent-1': 'Red', 'agent-2': 'Blue' };
const nameOf = (id: string): string => names[id] ?? id;
const vote = (more: Partial<VoteEntry> = {}): VoteEntry => ({
  t: 10, voteId: 'vote#1', caller: 'agent-1', question: 'Bridge?', options: ['Yes', 'No', 'Later'], counts: { Yes: 1, No: 1 }, closed: true,
  ballots: [{ agentId: 'agent-2', option: 'No' }, { agentId: 'agent-1', option: 'Yes' }], ...more,
});

describe('the report\'s votes (Task 7.4, Ruling GR)', () => {
  it('gives each option its count, in the vote\'s order, 0 for none', () => {
    expect(voteResult(vote())).toBe('Yes 1, No 1, Later 0');
  });

  it('says who voted for what, in the order they voted', () => {
    expect(ballotsText(vote(), nameOf)).toBe('Blue: No; Red: Yes');
    expect(ballotsText(vote({ ballots: [] }), nameOf)).toBe('Nobody voted.');
  });
});
