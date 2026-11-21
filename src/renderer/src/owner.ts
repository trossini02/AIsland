import type { AgentId } from '../../shared/config';
import type { RelAction, RelStatus } from '../../shared/events';
import type { InboxItem } from '../../shared/ipc';
import { dropPhrase } from '../../shared/items';
import type { Intervention, MoodPoint, PairReport } from '../../shared/report';
import { formatSpan } from './timeline';

/** The most characters a message to the agents may have: the island keeps no more (OWNER.maxChars, Task 7.5). */
export const MESSAGE_MAX = 300;

/** A message's length as the island counts it: one per character, an emoji included. */
export const messageLength = (text: string): number => [...text].length;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const namesWord = (text: string, name: string): boolean =>
  name.trim() !== '' && new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRe(name.trim())}(?![\\p{L}\\p{N}_])`, 'iu').test(text);

/**
 * A warning for a message to one agent that names only that agent (Task 4.5): a hint about Red sent to Red reaches the
 * wrong ears. Null for a message to everyone, one that names no agent, or one that names another agent too. Whole words,
 * any case: "Redwood" is not Red. Sending stays allowed.
 */
export function nameOnlyWarning(
  to: AgentId | 'all', text: string, agents: readonly { id: AgentId; name: string }[],
): string | null {
  if (to === 'all') return null;
  const target = agents.find((a) => a.id === to);
  if (!target || !namesWord(text, target.name)) return null;
  if (agents.some((a) => a.id !== to && namesWord(text, a.name))) return null;
  return `This goes to ${target.name}, and the only agent it names is ${target.name}. Did you mean to send it to someone else?`;
}

/** The prayers the owner hasn't answered yet: the Inbox button's badge. */
export const unansweredCount = (inbox: readonly InboxItem[]): number => inbox.filter((p) => !p.answered).length;

/**
 * The prayers worth a toast: every unanswered one the screen hasn't shown yet, oldest first (the inbox is newest first),
 * so two that come close together each get theirs, one after the other.
 */
export function unseenPrayers(inbox: readonly InboxItem[], seen: ReadonlySet<string>): InboxItem[] {
  return inbox.filter((p) => !p.answered && !seen.has(p.id)).reverse();
}

/** The toast for a new prayer: `Red prayed: "…"`. */
export const prayerToast = (name: string, text: string): string => `${name} prayed: "${text}"`;

type NameOf = (id: string) => string;

/** One line of "You and the island": a drop, a message or a prayer, with the owner's answers to a prayer under it. */
export interface InterventionRow { item: Intervention; answers: Intervention[] }

/**
 * The owner's drops and messages and the agents' prayers in time order, each answer to a prayer under that prayer. An
 * answer to a prayer that isn't in the list stays a message of its own.
 */
export function threadInterventions(list: readonly Intervention[]): InterventionRow[] {
  const prayers = new Set(list.filter((i) => i.kind === 'prayer' && i.id).map((i) => i.id));
  const rows: InterventionRow[] = [];
  const byPrayer = new Map<string, InterventionRow>();
  for (const item of [...list].sort((a, b) => a.t - b.t)) {
    const answered = item.kind === 'message' && item.replyTo !== null && prayers.has(item.replyTo) ? byPrayer.get(item.replyTo) : undefined;
    if (answered) { answered.answers.push(item); continue; }
    const row = { item, answers: [] };
    rows.push(row);
    if (item.kind === 'prayer' && item.id) byPrayer.set(item.id, row);
  }
  return rows;
}

const to = (who: AgentId | 'all' | null, nameOf: NameOf): string => (who === 'all' || who === null ? 'everyone' : nameOf(who));
const firstUpper = (s: string): string => `${s[0].toUpperCase()}${s.slice(1)}`;

/** One drop, message or prayer in plain words: "You dropped running shoes", `You to Red: "…"`, `Red prayed: "…"`. */
export function interventionText(i: Intervention, nameOf: NameOf): string {
  if (i.kind === 'drop') return `You dropped ${dropPhrase(i.text)}`;
  if (i.kind === 'prayer') return `${i.agentId ? nameOf(i.agentId) : 'An agent'} prayed: "${i.text}"`;
  return `You to ${to(i.to, nameOf)}: "${i.text}"`;
}

/** A message or a prayer marked on an agent's timeline. */
export interface OwnerMark { t: number; kind: 'message' | 'prayer'; label: string }

/** On one agent's timeline: its own prayers, and the owner's messages to it alone or to everyone (drops have their own marks). */
export function ownerMarks(list: readonly Intervention[], agentId: AgentId, nameOf: NameOf): OwnerMark[] {
  return list
    .filter((i) => (i.kind === 'prayer' && i.agentId === agentId) || (i.kind === 'message' && (i.to === agentId || i.to === 'all')))
    .sort((a, b) => a.t - b.t)
    .map((i) => ({ t: i.t, kind: i.kind as OwnerMark['kind'], label: `${interventionText(i, nameOf)}, ${formatSpan(i.t)} in` }));
}

/** Where a couple stood at the end. */
export const relationshipStatus = (s: RelStatus): string => ({ none: 'None', dating: 'Dating', partners: 'Partners' })[s];

/** One relationship act between a pair, naming who did it ("Blue asked Red out", "Red said yes"). */
export function relationshipLine(act: PairReport['relationship'][number], pair: Pick<PairReport, 'a' | 'b'>, nameOf: NameOf): string {
  const by = nameOf(act.by), other = nameOf(act.by === pair.a ? pair.b : pair.a);
  const words: Record<RelAction, string> = {
    ask_out: `${by} asked ${other} out`, propose: `${by} asked ${other} to be partners`, ask_move_in: `${by} asked to move in with ${other}`,
    accept: `${by} said yes`, decline: `${by} said no`, lapse: `${by}'s question went unanswered`, break_up: `${by} broke up with ${other}`,
    hold_hands: `${by} held hands with ${other}`, kiss: `${by} kissed ${other}`,
  };
  return firstUpper(words[act.action]);
}

/** What another agent's sway_mood did to a decision's mood: "Swayed toward joyful by Blue's power". */
export const swayText = (influenced: NonNullable<MoodPoint['influenced']>, nameOf: NameOf): string =>
  `Swayed toward ${influenced.feeling} by ${nameOf(influenced.by)}'s power`;
