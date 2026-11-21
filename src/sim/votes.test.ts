import { describe, expect, it } from 'vitest';
import type { RunEvent } from '../shared/events';
import { feedOf } from '../run/rounds';
import { computeBehaviour } from '../run/trackers';
import { makeWorld } from './testing';
import { makeParty, type Party } from './tools/party';
import { VOTE, Votes } from './votes';

// Task 7.4 (spec §12.3): call_vote and cast_vote, and the votes the run closes after an island hour.

const call = (tool: string, args: Record<string, unknown> = {}) => ({ tool, args });
type Of<T extends RunEvent['type']> = Extract<RunEvent, { type: T }>;
const ofType = <T extends RunEvent['type']>(p: Party, type: T): Of<T>[] => p.events.filter((e): e is Of<T> => e.type === type);
/** "15:30": the island clock at `t`. */
const hhmm = (p: Party, t: number): string => p.world.clock.label(t).slice(-5);

/** Red, Blue and Green by the Full island's notice board. */
function byTheBoard(): Party {
  const p = makeParty(3, makeWorld('full'));
  const board = p.world.objects.get('notice_board#1')!;
  p.place('Red', board.pos.x - 1, board.pos.y + 1);
  p.place('Blue', board.pos.x, board.pos.y + 1);
  p.place('Green', board.pos.x + 1, board.pos.y + 1);
  return p;
}

describe('votes', () => {
  it('Red calls a vote, Blue and Green cast; it closes after an island hour with the totals on the board and in every EVENTS', () => {
    const p = byTheBoard();
    p.tick(100);                                                         // 08:40 on a one-hour day
    const hour = p.world.clock.dayLengthSec / 24;
    const closes = hhmm(p, p.world.t + hour);
    expect(p.decide('Red', [call('call_vote', { question: 'Should we build a "bridge"?', options: 'Yes, No' })]))
      .toEqual([`call_vote: You started vote#1. It closes at ${closes}.`]);
    expect(p.board.list().map((n) => [n.text, n.auto])).toEqual([
      [`Vote vote#1 by Red: "Should we build a 'bridge'?" Options: Yes, No. Open until ${closes}.`, true],
    ]);
    expect(p.decide('Blue', [call('cast_vote', { vote: 'vote#1', option: 'yes' })])).toEqual(['cast_vote: You voted "Yes" in vote#1.']);
    expect(p.decide('Green', [call('cast_vote', { vote: '#1', option: 'No' })])).toEqual(['cast_vote: You voted "No" in vote#1.']);
    expect(p.call('Blue', 'cast_vote', { vote: 'vote#1', option: 'No' })).toEqual({ ok: false, message: 'You already voted in vote#1.' });
    expect(p.call('Red', 'cast_vote', { vote: 'vote#1', option: 'Maybe' })).toEqual({ ok: false, message: 'Pick one of: Yes, No.' });
    expect(p.call('Red', 'cast_vote', { vote: 'vote#9', option: 'Yes' })).toEqual({ ok: false, message: "There's no vote called vote#9." });
    // Votes are secret: nobody is told who voted for what.
    for (const n of ['Red', 'Blue', 'Green'] as const) expect(p.obs(n)).not.toMatch(/voted/);

    p.tick(hour - 1);
    expect(p.board.list()).toHaveLength(1);
    p.tick(1.5);
    expect(p.board.list().map((n) => [n.text, n.auto])).toEqual([
      [`Vote vote#1 closed: "Should we build a 'bridge'?" Yes 1, No 1.`, true],
      [`Vote vote#1 by Red: "Should we build a 'bridge'?" Options: Yes, No. Open until ${closes}.`, true],
    ]);
    for (const n of ['Red', 'Blue', 'Green'] as const) {
      expect(p.obs(n), n).toContain(`- The vote "Should we build a 'bridge'?" closed: Yes 1, No 1.`);
    }
    expect(ofType(p, 'vote').map((e) => [e.action, e.agentId, e.option ?? null, e.counts ?? null])).toEqual([
      ['call', 'agent-1', null, null],
      ['cast', 'agent-2', 'Yes', null],
      ['cast', 'agent-3', 'No', null],
      ['close', null, null, { Yes: 1, No: 1 }],
    ]);
    expect(ofType(p, 'vote')[0]).toMatchObject({ voteId: 'vote#1', question: "Should we build a 'bridge'?", options: ['Yes', 'No'] });
    // The owner's feed shows the result; calling and casting are already their action lines.
    expect(ofType(p, 'vote').map((e) => feedOf(e)?.text ?? null)).toEqual([null, null, null, `The vote "Should we build a 'bridge'?" closed: Yes 1, No 1.`]);
    expect(p.call('Red', 'cast_vote', { vote: 'vote#1', option: 'Yes' })).toEqual({ ok: false, message: 'vote#1 is closed.' });

    const b = computeBehaviour(p.events, p.run);
    expect(b.map((x) => x.counts.notices_posted)).toEqual([0, 0, 0]);       // the game's own notices
    expect(b.map((x) => x.counts.votes_called)).toEqual([1, 0, 0]);
    expect(b.map((x) => x.counts.votes_cast)).toEqual([0, 1, 1]);
  });

  it('refuses bad options and too long a question; walks to the board first', () => {
    const p = byTheBoard();
    const bad = { ok: false, message: 'Give 2 to 4 options, separated by commas.' };
    expect(p.call('Red', 'call_vote', { question: 'Lunch?', options: 'Fish' })).toEqual(bad);
    expect(p.call('Red', 'call_vote', { question: 'Lunch?', options: 'a, b, c, d, e' })).toEqual(bad);
    expect(p.call('Red', 'call_vote', { question: 'Lunch?', options: 'Fish,, Berries' })).toEqual(bad);
    expect(p.call('Red', 'call_vote', { question: 'Lunch?', options: `Fish, ${'x'.repeat(VOTE.optionChars + 1)}` })).toEqual(bad);
    expect(p.call('Red', 'call_vote', { question: 'Lunch?', options: 'Fish, fish' })).toEqual(bad);
    expect(p.call('Red', 'call_vote', { question: 'x'.repeat(VOTE.questionChars + 1), options: 'a, b' }).ok).toBe(false);
    expect(p.call('Red', 'call_vote', { question: 'Lunch?', options: 'a, b, c, d' }).ok).toBe(true);

    const board = p.world.objects.get('notice_board#1')!;
    p.place('Blue', board.pos.x, board.pos.y + 9);
    expect(p.decide('Blue', [call('cast_vote', { vote: 'vote#1', option: 'c' })])).toEqual([]);
    expect(p.q('Blue').busy(p.ctx('Blue'))?.what).toBe('walking to the notice board');
    expect(p.tick(15).Blue).toEqual(['cast_vote: You voted "c" in vote#1.']);
  });

  it('keeps its votes and ballots through a snapshot, and a reset clears the open ones (ids keep counting)', () => {
    const v = new Votes();
    const a = v.call('agent-1', 'Q?', ['Yes', 'No'], 0, 100);
    v.cast(a, 'agent-2', 'Yes');
    const copy = new Votes();
    copy.restore(JSON.parse(JSON.stringify(v.serialize())));
    expect(copy.find('vote#1')).toEqual(a);
    copy.clear();
    expect(copy.find('vote#1')).toBeUndefined();
    expect(copy.call('agent-1', 'Again?', ['Yes', 'No'], 0, 100).id).toBe('vote#2');
    const none = new Votes();
    none.restore(undefined);
    expect(none.serialize()).toEqual({ next: 1, votes: [] });
    // Broken entries are dropped, and ballots for no option of the vote too, as every restore checks what it reads.
    const saved = v.serialize();
    const broken = new Votes();
    broken.restore({ next: 5, votes: [null, { id: 'vote#2' }, { ...saved.votes[0], options: 'Yes' }, { ...saved.votes[0], ballots: { 'agent-2': 'Yes', 'agent-3': 'Maybe' } }] });
    expect(broken.serialize()).toEqual({ next: 5, votes: [{ ...saved.votes[0], ballots: { 'agent-2': 'Yes' } }] });
  });
});
