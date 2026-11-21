import { describe, expect, it } from 'vitest';
import type { AgentId } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { FAIL_STREAK, FailStreaks, reasonKey } from './failStreaks';

type ActionEvent = Extract<RunEvent, { type: 'action' }>;
const act = (agentId: AgentId, tool: string, ok: boolean, message: string): ActionEvent =>
  ({ t: 0, type: 'action', agentId, tool, args: {}, ok, message, category: 'idle' });
const fail = (agentId: AgentId, tool: string, message: string) => act(agentId, tool, false, message);

describe('reasonKey', () => {
  it('keeps the first line and hides numbers and ids', () => {
    expect(reasonKey('Stopped 34.5 m away from tree#12.\nMore words')).toBe('Stopped # m away from #.');
    expect(reasonKey('Stopped 12 m away from tree#7.')).toBe(reasonKey('Stopped 34.5 m away from tree#12.'));
  });
});

describe('FailStreaks', () => {
  it('says so after the same failure 3 times in a row', () => {
    expect(FAIL_STREAK).toBe(3);
    const f = new FailStreaks();
    for (let i = 0; i < 3; i++) f.note(fail('agent-2', 'pick_flowers', 'There are no flowers within 2 m.'));
    expect(f.take('agent-2')).toEqual(['pick_flowers has failed 3 times: there are no flowers within 2 m.']);
    expect(f.take('agent-2')).toEqual([]);
    f.note(fail('agent-2', 'pick_flowers', 'There are no flowers within 2 m.'));
    expect(f.take('agent-2')).toEqual(['pick_flowers has failed 4 times: there are no flowers within 2 m.']);
  });

  it('says nothing before the third failure', () => {
    const f = new FailStreaks();
    f.note(fail('agent-1', 'eat', 'You hold no berries.'));
    f.note(fail('agent-1', 'eat', 'You hold no berries.'));
    expect(f.take('agent-1')).toEqual([]);
  });

  it('treats messages that differ only by numbers or ids as the same reason', () => {
    const f = new FailStreaks();
    f.note(fail('agent-1', 'walk_to', 'You stopped 34 m away from tree#3.'));
    f.note(fail('agent-1', 'walk_to', 'You stopped 12 m away from tree#9.'));
    f.note(fail('agent-1', 'walk_to', 'You stopped 5.5 m away from tree#10.'));
    expect(f.take('agent-1')).toEqual(['walk_to has failed 3 times: you stopped 5.5 m away from tree#10.']);
  });

  it('restarts on a different reason or a success, and ignores other tools in between', () => {
    const f = new FailStreaks();
    f.note(fail('agent-1', 'eat', 'No berries.'));
    f.note(fail('agent-1', 'eat', 'No berries.'));
    f.note(fail('agent-1', 'look_around', 'Something else.'));
    f.note(act('agent-1', 'say', true, 'ok'));
    f.note(fail('agent-1', 'eat', 'No berries.'));
    expect(f.take('agent-1')).toHaveLength(1);
    f.note(fail('agent-1', 'eat', 'Not hungry.'));
    expect(f.take('agent-1')).toEqual([]);
    f.note(fail('agent-1', 'eat', 'Not hungry.'));
    f.note(act('agent-1', 'eat', true, 'Ate.'));
    f.note(fail('agent-1', 'eat', 'Not hungry.'));
    expect(f.take('agent-1')).toEqual([]);
  });

  it('keeps agents apart and clears one or all', () => {
    const f = new FailStreaks();
    for (let i = 0; i < 3; i++) { f.note(fail('agent-1', 'eat', 'x')); f.note(fail('agent-2', 'eat', 'x')); }
    f.clear('agent-1');
    expect(f.take('agent-1')).toEqual([]);
    expect(f.take('agent-2')).toHaveLength(1);
    for (let i = 0; i < 3; i++) f.note(fail('agent-2', 'eat', 'x'));
    f.clear();
    expect(f.take('agent-2')).toEqual([]);
  });
});
