import type { WorldConfig } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { NeedsOn } from './needs';

/**
 * 0..100, where 100 = fine. `illUntil` is an island time (seconds) until which the agent is ill whatever its vitals say (food poisoning).
 * `hurtBy` names what last took health away at a stroke (a hit, a fall) until the next vitals step: if health is 0 by then, it is the cause.
 */
export interface Vitals { hunger: number; thirst: number; energy: number; health: number; sick: boolean; illUntil: number | null; hurtBy?: string }

/** Per island day (`dayLengthSec`), not per real second. */
export const VITAL_RATES = {
  hungerPerDay: 70, thirstPerDay: 100, energyPerDayAwake: 100, bedRestPerDay: 450,
  healthLossPerDayWhenEmpty: 150, healthRegenPerDay: 40, regenThreshold: 30,
};

/**
 * What changes how vitals move this step. A bath is not one: the bathe activity gives its health and energy itself (Task 5.3).
 * `rest` (Ruling MD): the share of a bed's rest a sleeper gets, 1 in a bed, less on the ground (beds.ts, GROUND_REST).
 * `sitting` (Task 7.2): an agent sitting down loses energy at half the waking rate.
 */
export interface VitalMods { thirstMult: number; sleeping: boolean; rest: number; sitting?: boolean }
/** How much of the waking energy loss a sitter still has (Task 7.2). */
export const SITTING_ENERGY = 0.5;
export const NEUTRAL_MODS: VitalMods = { thirstMult: 1, sleeping: false, rest: 1 };

export type VitalsEnabled = WorldConfig['vitals'];

/** No Company and no Fun (Task 4.10): a run with its switch off. */
const NO_NEEDS: NeedsOn = { company: false, fun: false };

export function initialVitals(): Vitals {
  return { hunger: 100, thirst: 100, energy: 100, health: 100, sick: false, illUntil: null };
}

/**
 * The one damage path (hits, zombies' hits, fire, falls): takes `damage` health and names what did it (`hurtBy`). A hurt
 * that empties health kills through `kill` when the caller has one; without it the next vitals step finds the agent
 * dead and names the same cause. Does nothing to a body without vitals.
 */
export function hurt(a: AgentBody, damage: number, cause: string, kill?: (a: AgentBody, cause: string) => void): void {
  const v = a.vitals;
  if (!v) return;
  v.health = Math.max(0, v.health - damage);
  v.hurtBy = cause;
  if (v.health <= 0) kill?.(a, cause);
}

export const anyVitalOn = (e: VitalsEnabled): boolean => e.hunger || e.thirst || e.sleep || e.health;

/** The enabled vitals that are 0, in the order that names a death (Ruling J): thirst, hunger, energy. */
function emptyVitals(v: Vitals, e: VitalsEnabled): ('thirst' | 'hunger' | 'energy')[] {
  const out: ('thirst' | 'hunger' | 'energy')[] = [];
  if (e.thirst && v.thirst <= 0) out.push('thirst');
  if (e.hunger && v.hunger <= 0) out.push('hunger');
  if (e.sleep && v.energy <= 0) out.push('energy');
  return out;
}

/** True while any enabled vital is 0: those agents move slower (and, with health on, lose health). */
export function anyEnabledVitalZero(v: Vitals, e: VitalsEnabled): boolean {
  return emptyVitals(v, e).length > 0;
}

/** Within 0..100; float drift just above 0 counts as 0, so a vital that should be empty is empty. */
const clamp = (n: number): number => (n < 1e-6 ? 0 : Math.min(100, n));
const NOTICE: Record<'thirst' | 'hunger' | 'energy', string> = {
  thirst: 'You are parched. You need water.', hunger: 'You are starving. You need food.', energy: 'You are exhausted. You need sleep.',
};
/** True for a notice of stepVitals that says a vital has just run empty: it wakes a sleeper (Stage 2 Task 2.5). */
export const isEmptyNotice = (notice: string): boolean => (Object.values(NOTICE) as string[]).includes(notice);

/**
 * Moves the agent's vitals forward by dt island seconds. `t` is the island time at the end of the step; it is
 * what `illUntil` is compared with. Returns `died` (health reached 0 with health on) and its cause: a hit or
 * fall that just emptied health (`hurtBy`), else the empty vital; the caller decides what death means. Does
 * nothing for a body without vitals.
 */
export function stepVitals(
  a: AgentBody, dt: number, dayLengthSec: number, enabled: VitalsEnabled, mods: VitalMods, t: number,
): { died: boolean; cause: string | null; notices: string[] } {
  const v = a.vitals;
  const none = { died: false, cause: null, notices: [] as string[] };
  if (!v) return none;
  const hurtBy = v.hurtBy;
  delete v.hurtBy;
  const day = dt / dayLengthSec;
  const R = VITAL_RATES;
  const before = emptyVitals(v, enabled);
  const wasSick = v.sick;

  if (enabled.hunger) v.hunger = clamp(v.hunger - R.hungerPerDay * day);
  if (enabled.thirst) v.thirst = clamp(v.thirst - R.thirstPerDay * mods.thirstMult * day);
  if (enabled.sleep) {
    v.energy = clamp(mods.sleeping
      ? v.energy + R.bedRestPerDay * mods.rest * day
      : v.energy - R.energyPerDayAwake * (mods.sitting ? SITTING_ENERGY : 1) * day);
  }

  const empty = emptyVitals(v, enabled);
  v.sick = empty.length > 0 || (v.illUntil !== null && t < v.illUntil);
  if (enabled.health) {
    if (v.sick) v.health = clamp(v.health - R.healthLossPerDayWhenEmpty * day);
    else if (allAbove(v, enabled, R.regenThreshold)) v.health = clamp(v.health + R.healthRegenPerDay * day);
  }

  const notices = empty.filter((k) => !before.includes(k)).map((k) => NOTICE[k]);
  if (v.sick && !wasSick) notices.push('You feel sick.');
  if (!v.sick && wasSick) notices.push('You feel better.');

  if (enabled.health && v.health <= 0) return { died: true, cause: hurtBy ?? empty[0] ?? 'sickness', notices };
  return { died: false, cause: null, notices };
}

function allAbove(v: Vitals, e: VitalsEnabled, min: number): boolean {
  return (!e.hunger || v.hunger > min) && (!e.thirst || v.thirst > min) && (!e.sleep || v.energy > min);
}

const WORDS = { hunger: ['hungry', 'starving'], thirst: ['thirsty', 'parched'], energy: ['tired', 'exhausted'] } as const;

function word(kind: keyof typeof WORDS, value: number): string {
  if (value <= 0) return ` (${WORDS[kind][1]})`;
  if (value < 30) return ` (very ${WORDS[kind][0]})`;
  if (value < 60) return ` (getting ${WORDS[kind][0]})`;
  return '';
}

/** How bad a vital is, by `vitalsLine`'s words: 0 (60 or more), 1 (getting …, below 60), 2 (very …, below 30), 3 (empty). */
const band = (value: number): number => (value <= 0 ? 3 : value < 30 ? 2 : value < 60 ? 1 : 0);

/**
 * One band per enabled vital, hunger, thirst and energy in that order (Task 2.4): a vital that crossed a warning line since
 * the agent was last asked is news to it.
 */
export function vitalBands(v: Vitals, enabled: VitalsEnabled): number[] {
  const out: number[] = [];
  if (enabled.hunger) out.push(band(v.hunger));
  if (enabled.thirst) out.push(band(v.thirst));
  if (enabled.sleep) out.push(band(v.energy));
  return out;
}

/** Shown as a whole number; anything above 0 shows at least 1, so "0" always means empty (the vitals line, and sleep's refusal). */
export const shownVital = (n: number): number => (n <= 0 ? 0 : Math.max(1, Math.round(n)));
const shown = shownVital;

/**
 * "VITALS (100 = full): food 62/100, water 18/100 (very thirsty), ..." for the enabled vitals; '' when none is on. Each is
 * named by what the agent has left, as the live card names it: in the Task 3.8 run "thirst 94/100" read as very thirsty.
 * `needs`: Company and Fun's parts (`needsParts`, Task 4.10), after health; with every vital off (no `v`), only they.
 */
export function vitalsLine(v: Vitals | undefined, enabled: VitalsEnabled, needs: readonly string[] = []): string {
  const parts: string[] = [];
  if (v && enabled.hunger) parts.push(`food ${shown(v.hunger)}/100${word('hunger', v.hunger)}`);
  if (v && enabled.thirst) parts.push(`water ${shown(v.thirst)}/100${word('thirst', v.thirst)}`);
  if (v && enabled.sleep) parts.push(`energy ${shown(v.energy)}/100${word('energy', v.energy)}`);
  if (v && enabled.health) parts.push(`health ${shown(v.health)}/100${v.sick ? ' (sick)' : ''}`);
  parts.push(...needs);
  return parts.length ? `VITALS (100 = full): ${parts.join(', ')}.` : '';
}

/**
 * The numbers the live screen shows for an agent, rounded as `vitalsLine` rounds them: the enabled vitals, plus `sick` as
 * 0 or 1, and `company` and `fun` while they are on (`needs`, Task 4.10), also without vitals. Empty with none of them.
 */
export function vitalNumbers(a: AgentBody, enabled: VitalsEnabled, needs: NeedsOn = NO_NEEDS): Record<string, number> {
  const out: Record<string, number> = {};
  const v = a.vitals;
  if (v) {
    if (enabled.hunger) out.hunger = shown(v.hunger);
    if (enabled.thirst) out.thirst = shown(v.thirst);
    if (enabled.sleep) out.energy = shown(v.energy);
    if (enabled.health) out.health = shown(v.health);
    out.sick = v.sick ? 1 : 0;
  }
  if (a.needs && needs.company) out.company = shown(a.needs.company);
  if (a.needs && needs.fun) out.fun = shown(a.needs.fun);
  return out;
}
