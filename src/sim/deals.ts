import type { AgentId } from '../shared/config';
import type { ItemKind } from '../shared/entities';
import type { RunEventBody } from '../shared/events';
import { ITEM_DEFS, itemPhrase, matchesKind } from '../shared/items';
import { coinsText } from './economy';
import type { Sightings } from './sightings';

/** Trade offers between agents (spec §12.1): open offers per agent, how long one lasts (island hours), hearing range, items per side. */
export const DEAL = { maxOpen: 3, lastsIslandHours: 1, offerRange: 15, maxItems: 4 };

/** One side of a trade. `items`: ids (shell#3) or kinds (fish), as the agent wrote them; a kind is any one of that kind. */
export interface DealSide { items: string[]; coins: number }
/** An open offer: `from` gives `give` for `want` from `to`, if `to` accepts before `until` (island seconds). */
export interface Offer { id: string; from: AgentId; to: AgentId; give: DealSide; want: DealSide; until: number }

const EPS = 1e-6;
const ODD_COINS = 'Coins come in whole numbers, said once, like "2 coins".';
const KINDS = Object.keys(ITEM_DEFS) as ItemKind[];
/** Lower case, with underscores and runs of spaces as one space. */
const norm = (s: string): string => s.trim().toLowerCase().replace(/[_\s]+/g, ' ');
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** The item kind a word names, by its key or its name ("running_shoes", "running shoes"); null for any other. */
function kindNamed(word: string): ItemKind | null {
  const key = norm(word);
  return KINDS.find((k) => norm(k) === key || norm(ITEM_DEFS[k].name) === key) ?? KINDS.find((k) => matchesKind(k, word)) ?? null;
}

/**
 * One side of a trade as an agent wrote it: up to DEAL.maxItems items (ids or kinds, a kind with "a" or a count) and/or
 * "N coins", separated by commas or "and". "shell#3, 2 coins" → { items: ['shell#3'], coins: 2 }. Empty text is an empty side.
 */
export function parseSide(text: string): DealSide | { error: string } {
  const parts = text.split(/,|\band\b/i).map((p) => p.trim()).filter((p) => p !== '');
  const side: DealSide = { items: [], coins: 0 };
  let coinsSaid = false;
  for (const part of parts) {
    if (/coins?$/i.test(part)) {
      const m = /^(\d+)\s*coins?$/i.exec(part);
      if (!m || coinsSaid) return { error: ODD_COINS };
      [side.coins, coinsSaid] = [Number(m[1]), true];
      continue;
    }
    const word = part.replace(/^(a|an)\s+/i, '');
    const counted = /^(\d+)\s+(.+)$/.exec(word);              // "4 planks": that many of a kind (never of an id)
    const id = counted ? null : /^([a-z_]+)#(\d+)$/i.exec(word);
    const kind = counted ? (counted[2].includes('#') ? null : kindNamed(counted[2])) : id ? kindNamed(id[1]) : kindNamed(word);
    const n = counted ? Number(counted[1]) : 1;
    if (!kind || n < 1) return { error: `"${part}" isn't an item or coins. Name items by id (shell#3) or kind (shell), and coins like "2 coins".` };
    if (side.items.length + n > DEAL.maxItems) return { error: `At most ${DEAL.maxItems} items on each side.` };
    for (let i = 0; i < n; i++) side.items.push(id ? word.toLowerCase() : kind);
  }
  if (side.items.length > DEAL.maxItems) return { error: `At most ${DEAL.maxItems} items on each side.` };
  return side;
}

/** True when the side holds nothing at all. */
export const sideEmpty = (s: DealSide): boolean => s.items.length === 0 && s.coins === 0;

/** One item as a sentence names it: an id as written, a kind with "a" ("a fish"). */
export const itemText = (item: string): string => (item.includes('#') ? item : itemPhrase(item));

/** "shell#3 and 2 coins", "a fish", "shell#3, an axe and 5 coins". */
export function sideText(s: DealSide): string {
  const parts = [...s.items.map(itemText), ...(s.coins > 0 ? [coinsText(s.coins)] : [])];
  return parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** The side with its items as kinds (an id's kind is the part before its #), for the event log. */
export const sideKinds = (s: DealSide): DealSide => ({ items: s.items.map((i) => i.split('#')[0]), coins: s.coins });

/** What a snapshot keeps (Snapshot.extra.deals). */
interface DealsState { offers: Offer[]; next: number }

/**
 * The open trade offers between agents (Task 5.2a). Ids count up for the whole run (offer#1, offer#2, …), so an old id
 * never names a new offer. Stepped by the run: an offer still open at its `until` lapses, and both agents are told.
 * Saved in Snapshot.extra.deals; a reset clears the offers (Ruling AI).
 */
export class Deals {
  private offers: Offer[] = [];
  private next = 1;

  /** `nameOf`: an agent's name, for the lines that tell agents of a lapse. */
  constructor(private readonly nameOf: (id: AgentId) => string) {}

  offer(o: Omit<Offer, 'id'>): Offer {
    const made: Offer = { id: `offer#${this.next++}`, ...clone(o) };
    this.offers.push(made);
    return clone(made);
  }

  /** The open offers `a` has made, oldest first. */
  openFrom(a: AgentId): Offer[] { return this.offers.filter((o) => o.from === a).map(clone); }

  /** The open offers made to `a`, oldest first. */
  openTo(a: AgentId): Offer[] { return this.offers.filter((o) => o.to === a).map(clone); }

  get(id: string): Offer | undefined {
    const o = this.offers.find((x) => x.id === id);
    return o ? clone(o) : undefined;
  }

  close(id: string): void { this.offers = this.offers.filter((o) => o.id !== id); }

  /** Once a tick: each offer whose time is up lapses. Both agents are told, and a `deal` event with action `lapse` is logged. */
  step(t: number, sightings: Sightings, emit: (e: RunEventBody) => void): void {
    for (const o of this.offers.filter((x) => t >= x.until - EPS)) {
      this.close(o.id);
      sightings.tell(o.from, `Your offer to ${this.nameOf(o.to)} (${o.id}) lapsed.`);
      sightings.tell(o.to, `${this.nameOf(o.from)}'s offer (${o.id}) lapsed.`);
      emit({ type: 'deal', id: o.id, action: 'lapse', from: o.from, to: o.to, give: sideKinds(o.give), want: sideKinds(o.want) });
    }
  }

  /** A reset withdraws every open offer (Ruling AI); ids keep counting. */
  clear(): void { this.offers = []; }

  serialize(): DealsState { return clone({ offers: this.offers, next: this.next }); }

  /** Puts back a saved state; anything else (a snapshot from before money) leaves no offers. */
  restore(s: unknown): void {
    const st = (s ?? {}) as Partial<DealsState>;
    this.offers = Array.isArray(st.offers) ? clone(st.offers) : [];
    this.next = typeof st.next === 'number' ? st.next : 1;
  }
}
