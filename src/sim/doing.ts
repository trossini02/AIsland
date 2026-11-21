import { describeLooks } from '../shared/appearance';
import { slotOf, type AgentId, type RunConfig } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { AnimState } from '../shared/events';
import { isStunned } from './actionQueue';
import type { World } from './world';

/** What a body shows another agent, by its state. */
const DOING: Record<AnimState, string> = {
  idle: 'standing', walk: 'walking', run: 'running', swim: 'swimming', climb: 'climbing',
  jump: 'jumping', carry: 'carrying', sleep: 'sleeping', dead: 'dead', sit: 'sitting', crouch: 'hiding',
};

/**
 * What another agent is doing, as others see it: the one phrase for YOU SEE, look_around and examine (Ruling HY). Plainly
 * knocked down while a hit has it down; otherwise, while its body stands, the words of the timed activity it is in
 * (`activityOf`, from its action queue: "searching the ground", "playing the flute"), so nobody mid-activity reads as
 * "standing"; otherwise its body's state. A hider shows only "hiding", never what it hides behind.
 */
export function doingPhrase(world: World, a: AgentBody, activityOf?: (id: AgentId) => string | null): string {
  if (a.alive && isStunned(world, a)) return 'knocked down';
  const activity = a.anim === 'idle' ? (activityOf?.(a.id) ?? null) : null;
  return activity ?? DOING[a.anim];
}

/**
 * An agent's look in words as every agent is told it (spec §14.2, Task 8.0d, Ruling IV): `describeLooks` of its own look,
 * read by its slot (an old run's agent is its slot's default, as it is drawn), only with "Agents notice looks" on; null
 * with the switch off, or for an agent the run doesn't have. One template for every agent and model.
 */
export function looksOf(run: Pick<RunConfig, 'world' | 'agents'>, id: AgentId): string | null {
  if (run.world.noticeLooks !== true) return null;
  const a = run.agents.find((x) => x.id === id);
  return a ? describeLooks(a.appearance, slotOf(a.id)) : null;
}

/** Every agent's look in words, by id, as the others are told it (YOU SEE); empty with "Agents notice looks" off. */
export function looksSeen(run: Pick<RunConfig, 'world' | 'agents'>): Partial<Record<AgentId, string>> {
  if (run.world.noticeLooks !== true) return {};
  return Object.fromEntries(run.agents.map((a) => [a.id, looksOf(run, a.id)]));
}

/** What follows the other words in a sighting's parentheses (Ruling IV): "; <its look>", or nothing. */
export const looksAfter = (looks: string | null | undefined): string => (looks ? `; ${looks}` : '');
