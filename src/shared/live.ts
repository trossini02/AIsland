import type { Mood } from './agentTypes';
import type { AgentColor, AgentId, DailyEventKind } from './config';
import type { GestureKind, PauseReason, RunMeta, SpeechVolume } from './events';
import type { Pos } from './geometry';

/** What an agent's body is doing, for its live card. Asleep, knocked down or dead, it is not asked to decide. */
export type LiveBodyState = 'awake' | 'asleep' | 'knocked_down' | 'dead';

/**
 * One agent as the live screen shows it. `extra` holds its enabled vitals (0..100, rounded as the agent reads them), `sick`
 * (0 or 1) with vitals, and `company` and `fun` while they are on (Task 4.10).
 */
export interface LiveAgent {
  id: AgentId; name: string; color: AgentColor; model: string; alive: boolean; mood: Mood | null;
  thought: string; doing: string; waiting: boolean; extra: Record<string, number>;
  state: LiveBodyState;
  /** While dead with the world's `respawn` setting: island seconds until it comes back. Null otherwise (out until a reset). */
  respawnIn: number | null;
  /** The kinds of what it wears (running shoes), so the island can draw them on it. */
  wearing: string[];
  /**
   * What it holds in its hands, oldest first (Task 8.1, a deferred minor from Tasks 1.22 and 1.27), so the island draws the
   * newest two in its hands and no longer where they were picked up. Absent in older pushes.
   */
  carrying?: { id: string; kind: string }[];
  /** It is the run's police officer (a police run only, Task 4.8). */
  officer: boolean;
  /** While in jail: the island clock when its term ends ("Day 1, 14:00"); null otherwise. */
  jailedUntil: string | null;
  /** Its coins while the world has Money (Task 5.4); null without Money. */
  coins: number | null;
  /** The instrument it is playing (Task 7.4), so the island can draw notes over it; null when it plays none. */
  music: 'drum' | 'flute' | null;
  /**
   * The one it is dating or partners with (Task 7.7), for its card's relationship chip (Task 7.9); `together` while they
   * live in one home. Null when it is with nobody.
   */
  partner: { id: AgentId; status: 'dating' | 'partners'; together: boolean } | null;
  /**
   * With Smarter agents' day plans (spec §15.3, Task 8.0h): the block of its plan that is on now, in words
   * ("09:00–11:00, Food and survival, at the pier"), or null; absent in a run without day plans.
   */
  plan?: string | null;
  /**
   * True while its end-of-day call is out (Stage 2 Task 2.6): it lay down to sleep at night and looks back on its day (its
   * card says so); absent otherwise. Before Task 2.6 it meant Smarter agents' thinking back.
   */
  thinkingBack?: boolean;
  /**
   * Whose hand it is holding (Task 7.7), for exactly as long as its hold lasts; absent otherwise. The island draws both bodies
   * holding hands while it is there, so the pose ends when the sim's hold ends (Task 8.0c, Ruling IT).
   */
  holding?: AgentId;
}

/** Everything the live screen's top bar and agent cards need, pushed by the run controller. */
export interface LiveState {
  runId: string; name: string; status: RunMeta['status']; pauseReason: PauseReason | null; pauseMessage: string | null;
  simSeconds: number; realSeconds: number; clockLabel: string; islandDay: number; phase: 'night' | 'dawn' | 'day' | 'dusk';
  life: number; resets: number;
  /** The daily events that are on right now (storm, fog, heatwave, fish run, shooting stars), for badges and the sky. */
  events: DailyEventKind[];
  /** The island clock when the next reset comes ("Day 1, 14:00"); null without resets, or when none is left before the end. */
  nextReset: string | null;
  costUsd: number; estimateMidUsd: number | null; spendingLimitUsd: number | null; agents: LiveAgent[];
  /** The agents with an answer whose cost is unknown (final review C1): the cost shows as "price unknown", never $0. */
  costUnknown: AgentId[];
  /** The run has ended and its agents are being asked the memory check's questions (Task 8.0f); the report waits for it. */
  interviewing?: boolean;
  /** Every living agent sleeps, so the island skips ahead to the morning (Task 2.7): the banner and the light's sweep show it. */
  nightPassing: boolean;
  /**
   * The last skipped night (Task 2.8, Ruling NF), kept in every later push so the screen can't miss a night that began and
   * ended between two throttled pushes: `seq` counts the nights skipped (a new one is a new night), `from` and `to` are its
   * island seconds, `fromHour` the clock's hour it began at. Absent until the first night is skipped.
   */
  lastNightSkip?: { seq: number; from: number; to: number; fromHour: number };
  /**
   * The shared goal (Task 8.0i), in the words every agent got, whether the app checks it (`auto`; "Your own goal" is ticked
   * in the report), whether it is decided as the life ends (`atEnd`: everyone survives, a life without crime), whether this
   * life has reached it, and whether it has already missed it (`missed`: someone died, or broke the law). Absent with no goal.
   */
  goal?: { text: string; auto: boolean; atEnd: boolean; reached: boolean; missed: boolean };
}

/**
 * One line of the live feed. Gesture, notice, crime, harm and life lines read on from the agent's name ("waved at Blue.",
 * "was hit by a zombie."), so the feed shows no kind word for them. Harm lines are harmful acts the run's laws allow
 * (spec §12.6). Life lines say what happened to an agent's body: a zombie's hit, a death, a return, a release from jail.
 * Owner lines are the owner's own messages (`You to Red: "…"`, no agent); prayer lines read on from the agent's name
 * (`prayed: "…"`, Task 7.5). A goal line says a life reached the shared goal (Task 8.0i: "Goal reached: …"), no agent.
 */
export interface FeedItem {
  t: number; agentId: AgentId | null;
  kind: 'thought' | 'action' | 'speech' | 'event' | 'notebook' | 'outcome' | 'gesture' | 'notice' | 'crime' | 'harm' | 'life' | 'owner' | 'prayer'
    | 'goal';
  text: string;
  /** Only on speech items. */
  volume?: SpeechVolume;
  /** Only on a whisper: whom it was for. The owner reads its words (`Red whispers to Blue: "…"`, Ruling HO). */
  to?: AgentId;
  /** Only on gesture items: the body shows a short animation (holding hands or a kiss, Task 7.7: both bodies, `gestureBodies`). */
  gesture?: { kind: FeedGestureKind; target: AgentId | null };
  /** Only on a shoot_fire line that worked (Task 7.9): where the fire went (metres), so the island can draw the bolt. */
  bolt?: Pos;
  /**
   * On a line that comes from a decision (Task 8.0a, Ruling IE): a thought, a skipped turn, or an action one of its calls
   * did. The island time of that decision as logged (its turn's time), which the inspector opens. A line's own `t` won't
   * do: a thought shows when its turn is applied, by which time the agent's next turn may have begun, and an action can
   * end turns later (a walk, a walk-first hand action). Lines not from a decision have none.
   */
  decisionT?: number;
}

/** What a feed gesture can be: an agent's own gesture, or holding hands or a kiss (Task 7.7). */
export type FeedGestureKind = GestureKind | 'hold_hands' | 'kiss';

/** How long holding hands lasts, in seconds (Task 7.7): the sim's hold, and how long the island shows it. */
export const HOLD_SECONDS = 30;

/**
 * The bodies a feed gesture plays on: the agent's own, and for holding hands or a kiss the other one's too (Ruling HF);
 * none for an item without a gesture.
 */
export function gestureBodies(item: FeedItem): AgentId[] {
  if (!item.gesture || !item.agentId) return [];
  const both = (item.gesture.kind === 'hold_hands' || item.gesture.kind === 'kiss') && item.gesture.target;
  return both ? [item.agentId, item.gesture.target!] : [item.agentId];
}

/** One notice on the island's board, as the owner reads it (read-only, newest first). */
export interface LiveNotice {
  id: string; author: AgentId; text: string; reactions: { agentId: AgentId; word: string }[];
  /** The island clock when it was pinned, e.g. "Day 1, 09:30". */
  when: string;
  /** Written by the island itself (an event listing), not by an agent. */
  auto: boolean;
}
