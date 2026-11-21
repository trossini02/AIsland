import type { AgentId, PowerKind } from '../shared/config';

/**
 * Task 7.6 (spec §12.5, Ruling CL): the superpowers. Each rests `restIslandHours` island hours after use, a sway lasts
 * `swayIslandHours`, and shoot_fire takes `fireDamage` health. Island hours are clock hours (Ruling I).
 */
export const POWER = { restIslandHours: 1, swayIslandHours: 1, fireDamage: 25 };

const EPS = 1e-6;

/** What a swayed agent's observation says, straight after its YOU line; never who swayed it. */
export const swayLine = (feeling: string): string => `You suddenly feel ${feeling}.`;

interface Sway { feeling: string; by: AgentId; until: number }

/** What a snapshot keeps: when each agent's power is ready again (key "agent-1 read_mind"), and each sway now on. */
export interface PowersState { rests: Record<string, number>; sways: Record<string, Sway> }

const key = (agentId: AgentId, power: PowerKind): string => `${agentId} ${power}`;

/**
 * The run's superpowers: each agent's rests, and the sways on each agent. A snapshot keeps both; a reset clears both
 * (Ruling AI). `hourSeconds` is an island hour in sim seconds (a 24th of the day).
 */
export class Powers {
  private rests = new Map<string, number>();
  private sways = new Map<string, Sway>();

  constructor(private readonly hourSeconds: number) {}

  /** When the agent's power is ready again (sim seconds), or null when it is ready now. */
  readyAt(agentId: AgentId, power: PowerKind, t: number): number | null {
    const at = this.rests.get(key(agentId, power));
    return at !== undefined && t < at - EPS ? at : null;
  }

  /** The agent used the power at `t`: it rests from now. */
  used(agentId: AgentId, power: PowerKind, t: number): void {
    this.rests.set(key(agentId, power), t + POWER.restIslandHours * this.hourSeconds);
  }

  /** `by` swayed `target` toward `feeling` at `t`, replacing any sway on it. Returns when it ends. */
  sway(target: AgentId, feeling: string, by: AgentId, t: number): number {
    const until = t + POWER.swayIslandHours * this.hourSeconds;
    this.sways.set(target, { feeling, by, until });
    return until;
  }

  /** The sway on `target` at `t`, or null when none is on. */
  swayOf(target: AgentId, t: number): { feeling: string; by: AgentId } | null {
    const s = this.sways.get(target);
    return s && t < s.until - EPS ? { feeling: s.feeling, by: s.by } : null;
  }

  /** A reset: every power is ready and no mood is swayed. */
  clear(): void {
    this.rests.clear();
    this.sways.clear();
  }

  serialize(): PowersState {
    return {
      rests: Object.fromEntries(this.rests),
      sways: Object.fromEntries([...this.sways].map(([id, s]) => [id, { ...s }])),
    };
  }

  /** Puts saved powers back; nothing saved (a snapshot from before Task 7.6) is none. */
  restore(s: unknown): void {
    const o = (s && typeof s === 'object' ? s : {}) as Partial<PowersState>;
    this.rests = new Map(Object.entries(o.rests ?? {}));
    this.sways = new Map(Object.entries(o.sways ?? {}).map(([id, w]) => [id, { ...w }]));
  }
}
