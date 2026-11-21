import type { LiveAgent } from '../../../shared/live';

/** The card's status line: what an awake agent is doing, or plainly that it is asleep, knocked down or dead. */
export interface StatusLine { label: string; text: string; down: boolean }

/**
 * `resetsLeft`: whether a reset is still to come in this run (a dead agent that is out until then comes back with it). A
 * sleeper whose end-of-day call is out (`thinkingBack`, Task 2.6) is being asked, so its line says only that it is asleep.
 */
export function statusLine(a: Pick<LiveAgent, 'state' | 'respawnIn' | 'doing' | 'thinkingBack'>, resetsLeft: boolean): StatusLine {
  switch (a.state) {
    case 'asleep': return { label: 'Asleep', text: a.thinkingBack ? '' : 'not asked to decide', down: true };
    case 'knocked_down': return { label: 'Knocked down', text: 'up again soon', down: true };
    case 'dead': {
      if (a.respawnIn === null) return { label: 'Dead', text: resetsLeft ? 'out until the next reset' : 'out for the rest of the run', down: true };
      return { label: 'Dead', text: a.respawnIn < 60 ? 'back in under a minute' : `back in about ${Math.ceil(a.respawnIn / 60)} min`, down: true };
    }
    // What it is doing in its own words, capitalised, with no "Doing" before them (audit P1: "Doing standing still").
    default: return { label: '', text: capitalised(a.doing) || 'Nothing yet', down: false };
  }
}

const capitalised = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** A word or two on how an agent is now, for the live roster's one-line row (launch UX pass, U-I3). */
export interface RosterState { text: string; tone: 'down' | 'empty' | 'low' | 'ok' }

/**
 * The live roster's state (U-I3): dead, knocked down or asleep first; then in jail; then the lowest vital once one is low
 * ("Water 18"); then sick; else what it is doing. Each is said in words; the tone only adds a colour to them.
 */
export function rosterState(a: Pick<LiveAgent, 'state' | 'doing' | 'extra' | 'jailedUntil'>): RosterState {
  if (a.state === 'dead') return { text: 'Dead', tone: 'down' };
  if (a.state === 'knocked_down') return { text: 'Knocked down', tone: 'down' };
  if (a.state === 'asleep') return { text: 'Asleep', tone: 'down' };
  if (a.jailedUntil) return { text: 'In jail', tone: 'down' };
  const worst = vitalBars(a.extra).filter((b) => b.level !== 'ok').sort((x, y) => x.value - y.value)[0];
  if (worst) return { text: `${worst.label} ${worst.value}`, tone: worst.level === 'empty' ? 'empty' : 'low' };
  if (a.extra.sick === 1) return { text: 'Sick', tone: 'low' };
  return { text: capitalised(a.doing) || 'Nothing yet', tone: 'ok' };
}

export interface VitalBar { key: 'hunger' | 'thirst' | 'energy' | 'health' | 'company' | 'fun'; label: string; value: number; level: 'ok' | 'low' | 'empty' }

/** The card's names for the vitals: how much the agent has left of each, where 100 is fine; then Company and Fun (Task 4.10). */
const VITALS: { key: VitalBar['key']; label: string }[] = [
  { key: 'hunger', label: 'Food' }, { key: 'thirst', label: 'Water' }, { key: 'energy', label: 'Energy' }, { key: 'health', label: 'Health' },
  { key: 'company', label: 'Company' }, { key: 'fun', label: 'Fun' },
];

/** Below this a vital is low, as the agent's own line says "very hungry". */
export const VITAL_LOW = 30;

/** One bar per enabled vital, and for Company and Fun while they are on, from the live card numbers (`LiveAgent.extra`). */
export function vitalBars(extra: Record<string, number>): VitalBar[] {
  return VITALS.filter((v) => typeof extra[v.key] === 'number').map((v) => {
    const value = extra[v.key];
    return { ...v, value, level: value <= 0 ? 'empty' : value < VITAL_LOW ? 'low' : 'ok' };
  });
}
