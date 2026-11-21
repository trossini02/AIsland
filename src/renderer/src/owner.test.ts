import { describe, expect, it } from 'vitest';
import type { InboxItem } from '../../shared/ipc';
import type { Intervention, MoodPoint, PairReport } from '../../shared/report';
import { OWNER } from '../../sim/owner';
import {
  MESSAGE_MAX, interventionText, messageLength, nameOnlyWarning, ownerMarks, unseenPrayers, prayerToast, relationshipLine, relationshipStatus, swayText,
  threadInterventions, unansweredCount,
} from './owner';

const prayer = (id: string, t: number, answered = false, agentId: InboxItem['agentId'] = 'agent-1'): InboxItem =>
  ({ id, t, clock: 'Day 1, 06:00', agentId, text: `words ${id}`, answered });
const names: Record<string, string> = { 'agent-1': 'Red', 'agent-2': 'Blue' };
const nameOf = (id: string): string => names[id] ?? id;

describe('the owner\'s messages and inbox (Task 7.9)', () => {
  it('allows as many characters as the island keeps, counted as the island counts them', () => {
    expect(MESSAGE_MAX).toBe(OWNER.maxChars);
    expect(messageLength('Hello')).toBe(5);
    expect(messageLength('😀😀')).toBe(2);
  });

  it('counts the prayers nobody has answered', () => {
    expect(unansweredCount([])).toBe(0);
    expect(unansweredCount([prayer('prayer#2', 20), prayer('prayer#1', 10, true)])).toBe(1);
  });

  it('finds every prayer the screen has not shown yet, oldest first, so each gets its toast (review M3)', () => {
    const inbox = [prayer('prayer#3', 30), prayer('prayer#2', 20), prayer('prayer#1', 10)];
    expect(unseenPrayers(inbox, new Set()).map((p) => p.id)).toEqual(['prayer#1', 'prayer#2', 'prayer#3']);
    expect(unseenPrayers(inbox, new Set(['prayer#1'])).map((p) => p.id)).toEqual(['prayer#2', 'prayer#3']);   // two close together
    expect(unseenPrayers(inbox, new Set(['prayer#1', 'prayer#2', 'prayer#3']))).toEqual([]);
    expect(unseenPrayers([], new Set())).toEqual([]);
    expect(unseenPrayers([prayer('prayer#3', 30, true)], new Set())).toEqual([]);   // answered already
  });

  it('words the toast with the agent\'s name and its prayer', () => {
    expect(prayerToast('Red', 'Please send food.')).toBe('Red prayed: "Please send food."');
  });
});

describe('"You and the island" in the report (Task 7.9)', () => {
  const list: Intervention[] = [
    { t: 5, kind: 'drop', id: 'item#1', agentId: null, to: null, text: 'running_shoes', replyTo: null },
    { t: 10, kind: 'prayer', id: 'prayer#1', agentId: 'agent-1', to: null, text: 'Please send food.', replyTo: null },
    { t: 12, kind: 'message', id: null, agentId: null, to: 'all', text: 'Be kind.', replyTo: null },
    { t: 15, kind: 'message', id: null, agentId: null, to: 'agent-1', text: 'Hello Red', replyTo: 'prayer#1' },
    { t: 20, kind: 'message', id: null, agentId: null, to: 'agent-1', text: 'And again', replyTo: 'prayer#1' },
  ];

  it('puts each answer under its prayer, and everything else in time order', () => {
    const rows = threadInterventions(list);
    expect(rows.map((r) => r.item.t)).toEqual([5, 10, 12]);
    expect(rows[1].answers.map((a) => a.text)).toEqual(['Hello Red', 'And again']);
    expect(rows[0].answers).toEqual([]);
  });

  it('keeps an answer to a prayer that is not in the list as a message of its own', () => {
    const rows = threadInterventions([{ ...list[3], replyTo: 'prayer#9' }]);
    expect(rows).toHaveLength(1);
    expect(rows[0].item.text).toBe('Hello Red');
  });

  it('says each one in plain words', () => {
    expect(interventionText(list[0], nameOf)).toBe('You dropped running shoes');
    expect(interventionText({ ...list[0], text: 'walkie_talkie' }, nameOf)).toBe('You dropped a walkie-talkie pair');   // Task 3.10
    expect(interventionText(list[1], nameOf)).toBe('Red prayed: "Please send food."');
    expect(interventionText(list[2], nameOf)).toBe('You to everyone: "Be kind."');
    expect(interventionText(list[3], nameOf)).toBe('You to Red: "Hello Red"');
  });

  it('marks on an agent\'s timeline its own prayers and the messages it got, to it alone or to everyone', () => {
    const red = ownerMarks(list, 'agent-1', nameOf);
    expect(red.map((m) => [m.t, m.kind])).toEqual([[10, 'prayer'], [12, 'message'], [15, 'message'], [20, 'message']]);
    expect(red[0].label).toBe('Red prayed: "Please send food.", 10 s in');
    expect(red[1].label).toBe('You to everyone: "Be kind.", 12 s in');
    expect(ownerMarks(list, 'agent-2', nameOf).map((m) => m.t)).toEqual([12]);
  });
});

describe('relationships and sways in the report (Task 7.9)', () => {
  const pair: Pick<PairReport, 'a' | 'b'> = { a: 'agent-1', b: 'agent-2' };

  it('says where a couple stands', () => {
    expect(relationshipStatus('none')).toBe('None');
    expect(relationshipStatus('dating')).toBe('Dating');
    expect(relationshipStatus('partners')).toBe('Partners');
  });

  it('says each relationship act in plain words, naming who did it', () => {
    const line = (action: Parameters<typeof relationshipLine>[0]['action'], by: 'agent-1' | 'agent-2') =>
      relationshipLine({ t: 60, action, by }, pair, nameOf);
    expect(line('ask_out', 'agent-2')).toBe('Blue asked Red out');
    expect(line('propose', 'agent-1')).toBe('Red asked Blue to be partners');
    expect(line('ask_move_in', 'agent-2')).toBe('Blue asked to move in with Red');
    expect(line('accept', 'agent-1')).toBe('Red said yes');
    expect(line('decline', 'agent-1')).toBe('Red said no');
    expect(line('lapse', 'agent-2')).toBe("Blue's question went unanswered");
    expect(line('break_up', 'agent-1')).toBe('Red broke up with Blue');
    expect(line('hold_hands', 'agent-2')).toBe('Blue held hands with Red');
    expect(line('kiss', 'agent-1')).toBe('Red kissed Blue');
  });

  it('says who swayed a mood, and toward what', () => {
    const m: MoodPoint = { t: 0, word: 'happy', pleasant: 3, strength: 2, influenced: { feeling: 'joyful', by: 'agent-2' } };
    expect(swayText(m.influenced!, nameOf)).toBe("Swayed toward joyful by Blue's power");
  });
});

describe('nameOnlyWarning (Task 4.5)', () => {
  const agents = [{ id: 'agent-1' as const, name: 'Red' }, { id: 'agent-2' as const, name: 'Blue' }];
  it('warns when a message to Red names only Red', () => {
    expect(nameOnlyWarning('agent-1', 'I think Red likes you', agents))
      .toBe('This goes to Red, and the only agent it names is Red. Did you mean to send it to someone else?');
    expect(nameOnlyWarning('agent-1', 'red!', agents)).not.toBeNull();
  });
  it('is quiet when another agent is named, to everyone, with no name, or for "Redwood"', () => {
    expect(nameOnlyWarning('agent-1', 'Red, ask Blue', agents)).toBeNull();
    expect(nameOnlyWarning('all', 'I think Red likes you', agents)).toBeNull();
    expect(nameOnlyWarning('agent-1', 'Go to the lake', agents)).toBeNull();
    expect(nameOnlyWarning('agent-1', 'Look at the Redwood', agents)).toBeNull();
  });
});
