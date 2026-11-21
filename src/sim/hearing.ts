import type { AgentId } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { SpeechVolume } from '../shared/events';
import { describeOffset, dist2 } from '../shared/geometry';
import { tidyText } from '../shared/text';
import type { World } from './world';

/**
 * Metres each volume carries. A whisper reaches only the one it is for (Task 7.2), and only this close. The radio
 * carries anywhere, but only to the walkie-talkies of the speaker's channel (`Hearing.radio`, Task 3.10).
 */
export const HEARING: Record<SpeechVolume, number> = { say: 15, shout: 60, whisper: 2, sing: 30, radio: Infinity };
const VERB: Record<SpeechVolume, string> = { say: 'says', shout: 'shouts', whisper: 'whispers', sing: 'sings', radio: 'says' };

/**
 * Speech as untrusted text: one line with no control characters (agents-shared M7), inner double quotes turned to single
 * so it stays inside its quotes. The shared cleaner, as the owner's words get.
 */
export const quoted = (text: string): string => tidyText(text);

/**
 * The agent a YOU HEAR line is from, read off the line itself as `post` writes it (`Blue says: "…"`, any volume), or null
 * for any other line (music). PEOPLE leaves out the last words of whoever this observation's YOU HEAR has a line from
 * (Ruling MX): the lines are what is there, also when a resume gives them back.
 */
export function speakerOf(w: World, line: string): AgentId | null {
  for (const a of w.agents.values()) {
    if (Object.values(VERB).some((verb) => line.startsWith(`${a.name} ${verb}: "`))) return a.id;
  }
  return null;
}

/** Lines each agent has heard since its last observation, and when each last spoke out loud (Task 7.3's listen). */
export class Hearing {
  private heard: Record<string, string[]> = {};
  /** When each agent last said, shouted or sang something (island seconds). A whisper is too quiet to count. */
  private spoke: Record<string, number> = {};

  /**
   * Delivers the speech to every other living, awake agent in range, or only to `only` when it is given (a whisper's
   * target: nobody else hears its words); returns who heard.
   */
  post(w: World, from: AgentBody, text: string, volume: SpeechVolume, only?: AgentId): AgentId[] {
    if (volume !== 'whisper') this.spoke[from.id] = w.t;
    const heardBy: AgentId[] = [];
    for (const a of w.agents.values()) {
      if (a.id === from.id || (only !== undefined && a.id !== only) || !a.alive || a.sleep || dist2(a.pos, from.pos) > HEARING[volume]) continue;
      (this.heard[a.id] ??= []).push(`${from.name} ${VERB[volume]}: "${quoted(text)}" (${describeOffset(a.pos, from.pos)})`);
      heardBy.push(a.id);
    }
    return heardBy;
  }

  /**
   * Speech into a walkie-talkie (Task 3.10): only `to` hear it (the holders of the speaker's channel), wherever they are,
   * and only the living and awake (a sleeper hears nothing, then or later: Ruling BS). The speaker's voice is heard where
   * it stands (listen), but nobody near it hears the words (P11). Returns who heard.
   */
  radio(w: World, from: AgentBody, text: string, to: readonly AgentId[]): AgentId[] {
    this.spoke[from.id] = w.t;
    const heardBy: AgentId[] = [];
    for (const id of to) {
      const a = w.agents.get(id);
      if (!a || a.id === from.id || !a.alive || a.sleep) continue;
      (this.heard[a.id] ??= []).push(`${from.name} ${VERB.radio}: "${quoted(text)}" (on the radio)`);
      heardBy.push(a.id);
    }
    return heardBy;
  }

  /** The agent's pending lines, which are then cleared. */
  take(agentId: AgentId): string[] {
    const lines = this.heard[agentId] ?? [];
    delete this.heard[agentId];
    return lines;
  }

  /** Lines wait for the agent (Task 2.4: something happened to it), without taking them. */
  has(agentId: AgentId): boolean {
    return (this.heard[agentId]?.length ?? 0) > 0;
  }

  /** When the agent last spoke out loud (say, shout or sing), or null: listen hears its voice for a while after. */
  spokeAt(agentId: AgentId): number | null {
    return this.spoke[agentId] ?? null;
  }

  serialize(): Record<string, string[]> { return JSON.parse(JSON.stringify(this.heard)) as Record<string, string[]>; }

  restore(s: Record<string, string[]>): void { this.heard = JSON.parse(JSON.stringify(s)) as Record<string, string[]>; }

  /** Who last spoke when, as Snapshot.extra.spoke keeps it. */
  spokenState(): Record<string, number> { return { ...this.spoke }; }

  /** Puts back who last spoke when; anything else (a snapshot from before Task 7.3, or a reset's {}) forgets it all. */
  restoreSpoken(s: unknown): void {
    this.spoke = Object.fromEntries(Object.entries((s ?? {}) as Record<string, unknown>).filter((e): e is [string, number] => typeof e[1] === 'number'));
  }
}
