import { describe, expect, it } from 'vitest';
import type { RunEvent } from './events';
import { FX_EVENTS, fxFrom } from './fx';

// Task 5.3: one mapper turns saved events into the island's one-off effects, for live frames and replays alike.

const attack = (by: string, target: string, t = 5, zombie?: string): RunEvent =>
  ({ t, type: 'attack', by, target, damage: 10, ...(zombie ? { zombie } : {}) }) as RunEvent;
const shot = (agentId: string, target: string, t = 5): RunEvent =>
  ({ t, type: 'power', agentId, power: 'shoot_fire', target, detail: 'hit', until: null }) as RunEvent;

describe('fxFrom (Task 5.3)', () => {
  it("an agent's hit on a zombie is a strike", () => {
    expect(fxFrom([attack('agent-1', 'z3')])).toEqual([{ t: 5, kind: 'strike', by: 'agent-1', target: 'z3' }]);
  });

  it("a zombie's hit names the zombie; an old one without its id says 'zombie'", () => {
    expect(fxFrom([attack('zombie', 'agent-1', 7, 'z2'), attack('zombie', 'agent-2', 8)])).toEqual([
      { t: 7, kind: 'strike', by: 'z2', target: 'agent-1' },
      { t: 8, kind: 'strike', by: 'zombie', target: 'agent-2' },
    ]);
  });

  it('a shot of fire is a bolt, and its hit a ranged strike', () => {
    expect(fxFrom([attack('agent-1', 'zombie#2'), shot('agent-1', 'zombie#2')])).toEqual([
      { t: 5, kind: 'strike', by: 'agent-1', target: 'zombie#2', ranged: true },
      { t: 5, kind: 'bolt', by: 'agent-1', target: 'zombie#2' },
    ]);
    // A shot at a spot hits nobody: a bolt alone, and an earlier punch at another moment stays a punch.
    expect(fxFrom([attack('agent-1', 'zombie#2', 3), shot('agent-1', '4,5')])).toEqual([
      { t: 3, kind: 'strike', by: 'agent-1', target: 'zombie#2' },
      { t: 5, kind: 'bolt', by: 'agent-1', target: '4,5' },
    ]);
  });

  it('a kiss plays on both bodies; a wave on one', () => {
    const kiss = { t: 9, type: 'relationship', from: 'agent-1', to: 'agent-2', action: 'kiss', status: 'dating', together: false } as RunEvent;
    expect(fxFrom([kiss])).toEqual([
      { t: 9, kind: 'gesture', agentId: 'agent-1', gesture: 'kiss', with: 'agent-2' },
      { t: 9, kind: 'gesture', agentId: 'agent-2', gesture: 'kiss', with: 'agent-1' },
    ]);
    const hands = { ...kiss, action: 'hold_hands' } as RunEvent;
    expect(fxFrom([hands]).map((f) => f.kind === 'gesture' && [f.agentId, f.gesture])).toEqual([['agent-1', 'hold_hands'], ['agent-2', 'hold_hands']]);
    const wave = { t: 2, type: 'gesture', agentId: 'agent-3', kind: 'wave', target: null } as RunEvent;
    expect(fxFrom([wave])).toEqual([{ t: 2, kind: 'gesture', agentId: 'agent-3', gesture: 'wave', with: null }]);
  });

  it('every other event gives nothing', () => {
    const others = [
      { t: 1, type: 'speech', agentId: 'agent-1', volume: 'say', text: 'hi', heardBy: [] },
      { t: 1, type: 'action', agentId: 'agent-1', tool: 'attack', args: {}, ok: true, message: 'You hit.', category: 'fighting' },
      { t: 1, type: 'death', agentId: 'agent-1', cause: 'a zombie' },
      { t: 1, type: 'block', cell: 3, b: 0 },
      { t: 1, type: 'relationship', from: 'agent-1', to: 'agent-2', action: 'ask_out', status: 'none', together: false },
      { t: 1, type: 'power', agentId: 'agent-1', power: 'read_mind', target: 'agent-2', detail: 'hm', until: null },
    ] as RunEvent[];
    expect(fxFrom(others)).toEqual([]);
    expect([...FX_EVENTS].sort()).toEqual(['attack', 'gesture', 'power', 'relationship', 'rescue']);
  });

  it('a rescue lift (Task 1.3) is a lift of the one lifted, so the island draws it at once where it lands (Task 5.12)', () => {
    const lift = { t: 12, type: 'rescue', agentId: 'agent-2', from: { x: 1, y: 2, h: 3 }, to: { x: 2, y: 3, h: 5 } } as RunEvent;
    expect(fxFrom([lift])).toEqual([{ t: 12, kind: 'lift', agentId: 'agent-2' }]);
  });
});
