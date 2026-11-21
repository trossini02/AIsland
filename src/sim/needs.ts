import type { AgentId, RunConfig } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import { dist2 } from '../shared/geometry';
import { shownVital } from './vitals';
import type { World } from './world';

/**
 * Company and Fun (Task 4.10, Ruling LI P8): two needs that move by these fixed rates and this fixed table of acts, the
 * same for every model. Per island day (`dayLengthSec`), like the vitals: about −5 company and −4 fun an island hour.
 * `nearM`: another living, awake agent this close is company. `warn` and `low`: where the words start ("a bit lonely",
 * "lonely"); the notice comes below `low`, and again only after the need has risen above `warn`.
 */
export const NEEDS = {
  companyFallPerDay: 120, companyRisePerDay: 360, nearM: 10, talkBump: 2, touchBump: 5,
  funFallPerDay: 96, funBump: 15, musicRisePerDay: 240, eventRisePerDay: 240, warn: 60, low: 30,
};

/**
 * The acts that are fun when they succeed, by the words the needs paragraph says them in (prompt.ts, whole-branch review
 * tools M5): play, music and art. A dance is fun too (`gesture` with kind "dance", `isFunAct`), and so is being at an event.
 */
export const FUN_ACTS = {
  play: ['tag', 'kick', 'juggle', 'skip_stone', 'roll_dice', 'build_sandcastle'],
  music: ['play_music', 'sing', 'make_instrument'],
  art: ['arrange', 'build_pattern'],
} as const satisfies Record<string, readonly string[]>;

/** The acts that are fun when they succeed: FUN_ACTS' play, music and art. */
export const FUN_TOOLS: ReadonlySet<string> = new Set<string>([...FUN_ACTS.play, ...FUN_ACTS.music, ...FUN_ACTS.art]);

/** Which of the two needs a run has: fun with the switch on, company with it on and more than one agent. */
export interface NeedsOn { company: boolean; fun: boolean }

/** The notices, which join the agent's results (never told lines, never news: they ask nobody and wake nobody). */
export const LONELY = 'You feel lonely.';
export const BORED = "You're bored.";

/** `socialNeeds && agents > 1` for company, and `socialNeeds` for fun. */
export function needsOn(run: RunConfig): NeedsOn {
  const on = run.world.socialNeeds === true;
  return { company: on && run.agents.length > 1, fun: on };
}

/** What a body starts each life with, and comes back from death with: full, its notices ready. */
export const fullNeeds = (): NonNullable<AgentBody['needs']> => ({ company: 100, fun: 100 });

/** Within 0..100; float drift just above 0 counts as 0, as the vitals' does. */
const clamp = (n: number): number => (n < 1e-6 ? 0 : Math.min(100, n));

/** Another living, awake agent within NEEDS.nearM of `a`: company. */
export function nearOthers(w: World, a: AgentBody): boolean {
  for (const o of w.agents.values()) if (o.id !== a.id && o.alive && !o.sleep && dist2(o.pos, a.pos) <= NEEDS.nearM) return true;
  return false;
}

/**
 * Moves the needs on by dt island seconds: company rises near others and falls alone; fun rises while the agent hears
 * music or is at an event under way (the one rise, also with both), else falls. Nothing changes while it sleeps or is
 * dead. Returns the notices: "You feel lonely." as company falls below 30, "You're bored." as fun does, each again only
 * after the need has risen above 60. A body without needs is left alone.
 */
export function stepNeeds(
  a: AgentBody, dt: number, dayLengthSec: number, s: NeedsOn & { nearOthers: boolean; music: boolean; atEvent: boolean },
): string[] {
  const n = a.needs;
  if (!n || !a.alive || a.sleep) return [];
  const day = dt / dayLengthSec;
  const out: string[] = [];
  if (s.company) {
    n.company = clamp(n.company + (s.nearOthers ? NEEDS.companyRisePerDay : -NEEDS.companyFallPerDay) * day);
    if (latch(n, 'company', 'lonelyTold')) out.push(LONELY);
  }
  if (s.fun) {
    const rise = Math.max(s.music ? NEEDS.musicRisePerDay : 0, s.atEvent ? NEEDS.eventRisePerDay : 0);
    n.fun = clamp(n.fun + (rise > 0 ? rise : -NEEDS.funFallPerDay) * day);
    if (latch(n, 'fun', 'boredTold')) out.push(BORED);
  }
  return out;
}

/** Whether the need's notice is due now: below `low` and not told yet. Rising above `warn` makes it ready to come again. */
function latch(n: NonNullable<AgentBody['needs']>, kind: 'company' | 'fun', told: 'lonelyTold' | 'boredTold'): boolean {
  if (n[kind] > NEEDS.warn) delete n[told];
  if (n[kind] >= NEEDS.low || n[told]) return false;
  n[told] = true;
  return true;
}

/** A dance, or an act of FUN_TOOLS. */
const isFunAct = (e: Extract<RunEvent, { type: 'action' }>): boolean =>
  FUN_TOOLS.has(e.tool) || (e.tool === 'gesture' && e.args.kind === 'dance');

/**
 * What one logged event does to the needs: a speech heard by someone (not a song) lifts the speaker's company and each
 * hearer's by NEEDS.talkBump; a hug or a high five lifts both by NEEDS.touchBump; an act that is fun and succeeded lifts
 * the actor's fun by NEEDS.funBump. A sleeper's or a dead agent's needs never change.
 */
export function noteNeeds(w: World, e: RunEvent): void {
  const lift = (id: AgentId, kind: 'company' | 'fun', by: number): void => {
    const a = w.agents.get(id);
    if (!a?.needs || !a.alive || a.sleep) return;
    a.needs[kind] = clamp(a.needs[kind] + by);
  };
  if (e.type === 'speech' && e.volume !== 'sing' && e.heardBy.length > 0) {
    for (const id of [e.agentId, ...e.heardBy]) lift(id, 'company', NEEDS.talkBump);
  } else if (e.type === 'gesture' && (e.kind === 'hug' || e.kind === 'high_five') && e.target) {
    for (const id of [e.agentId, e.target]) lift(id, 'company', NEEDS.touchBump);
  } else if (e.type === 'action' && e.ok && isFunAct(e)) {
    lift(e.agentId, 'fun', NEEDS.funBump);
  }
}

const WORDS = { company: ['a bit lonely', 'lonely', 'very lonely'], fun: ['a bit bored', 'bored', 'very bored'] } as const;

/** " (a bit lonely)" below 60, " (lonely)" below 30, " (very lonely)" at 0; nothing from 60. */
function word(kind: keyof typeof WORDS, value: number): string {
  if (value <= 0) return ` (${WORDS[kind][2]})`;
  if (value < NEEDS.low) return ` (${WORDS[kind][1]})`;
  if (value < NEEDS.warn) return ` (${WORDS[kind][0]})`;
  return '';
}

/**
 * The needs' parts of the VITALS line (`vitalsLine`), those that are on: "company 45/100 (a bit lonely)", "fun 80/100".
 * Rounded as the vitals are, so 0 always means empty. None for a body without needs.
 */
export function needsParts(a: AgentBody, on: NeedsOn): string[] {
  const n = a.needs;
  if (!n) return [];
  const parts: string[] = [];
  if (on.company) parts.push(`company ${shownVital(n.company)}/100${word('company', n.company)}`);
  if (on.fun) parts.push(`fun ${shownVital(n.fun)}/100${word('fun', n.fun)}`);
  return parts;
}
