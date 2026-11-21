import type { AgentId } from './config';
import type { RunEvent } from './events';
import type { FeedGestureKind } from './live';

/**
 * One-off effects the island draws (Task 5.3): a strike, a gesture, a shot of fire. They come from the saved events
 * alone (`fxFrom`), so the live view (in its pushed frames) and a replay (from the log, old runs' too) draw the same.
 */
export type WorldFx =
  /** `by`: an agent id, a zombie id, or 'zombie' (a zombie's hit in a log from before zombies were named). `ranged`: a shot's hit. */
  | { t: number; kind: 'strike'; by: string; target: string; ranged?: true }
  /** `with`: the other one, for a gesture at someone, holding hands or a kiss. */
  | { t: number; kind: 'gesture'; agentId: AgentId; gesture: FeedGestureKind; with: AgentId | null }
  /** `target`: as the power event's target (an agent's, a zombie's, an object's or an item's id, or the spot "x,y[,h]"). */
  | { t: number; kind: 'bolt'; by: AgentId; target: string }
  /**
   * A rescue lift (Task 1.3) moved this agent far in one step, through rock: it is drawn at once where it lands, never
   * gliding there (Task 5.12). Not played at its moment like the others: the view marks the body's frames when it hears of it.
   */
  | { t: number; kind: 'lift'; agentId: AgentId };

/** The events effects come from. */
export const FX_EVENTS: ReadonlySet<RunEvent['type']> = new Set<RunEvent['type']>(['attack', 'gesture', 'relationship', 'power', 'rescue']);

/**
 * The effects of `events`, in event order: each hit a strike; each gesture one gesture; holding hands or a kiss a gesture on
 * both bodies; each shot of fire a bolt, which also marks its hit (the `attack` logged just before it, at the same moment,
 * by the same shooter on the same target) as ranged; each rescue a lift (Task 5.12). Every other event gives nothing.
 */
export function fxFrom(events: readonly RunEvent[]): WorldFx[] {
  const out: WorldFx[] = [];
  for (const e of events) {
    if (e.type === 'attack') {
      out.push({ t: e.t, kind: 'strike', by: e.by === 'zombie' ? (e.zombie ?? 'zombie') : e.by, target: e.target });
    } else if (e.type === 'gesture') {
      out.push({ t: e.t, kind: 'gesture', agentId: e.agentId, gesture: e.kind, with: e.target });
    } else if (e.type === 'relationship' && (e.action === 'hold_hands' || e.action === 'kiss')) {
      out.push({ t: e.t, kind: 'gesture', agentId: e.from, gesture: e.action, with: e.to });
      out.push({ t: e.t, kind: 'gesture', agentId: e.to, gesture: e.action, with: e.from });
    } else if (e.type === 'power' && e.power === 'shoot_fire') {
      const hit = out.findLast((f) => f.kind === 'strike' && f.by === e.agentId && f.target === e.target && f.t === e.t);
      if (hit?.kind === 'strike') hit.ranged = true;
      out.push({ t: e.t, kind: 'bolt', by: e.agentId, target: e.target });
    } else if (e.type === 'rescue') {
      out.push({ t: e.t, kind: 'lift', agentId: e.agentId });
    }
  }
  return out;
}
