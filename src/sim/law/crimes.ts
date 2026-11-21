import { lawKindOf, type AgentId, type LawKind } from '../../shared/config';
import type { AgentBody } from '../../shared/entities';
import type { CrimeKind, RunEventBody } from '../../shared/events';
import { dist2 } from '../../shared/geometry';
import { sightOf } from '../sight';
import type { Sightings } from '../sightings';
import type { World } from '../world';
import { homeArea, inRect } from './homes';

/**
 * One harmful act as the law keeps it; `t` is the island time it happened. `illegal`: it was a crime under the run's
 * laws when it happened (spec §12.6); a legal one is only harm, and can never be punished. `forgiven`: its victim
 * forgave it (Task 7.4's forgive), so it is no longer open.
 */
export interface CrimeRecord {
  id: string; t: number; kind: CrimeKind; offender: AgentId; victim: AgentId | null; target: string; witnesses: AgentId[]; punished: boolean;
  illegal: boolean; forgiven: boolean;
  /**
   * False for a theft that didn't work (a take its holder held on to: a crime all the same), which never makes a later
   * taking of the thing the same theft (`stoleBefore`, H1). Left out when it worked, and in records from before.
   */
  worked?: false;
}

/** What one witness is told about a crime (the victim is a witness too). */
export type CrimeLine = (witness: AgentBody) => string;

/**
 * `islandFrom`: where this island's records begin (sim M2); a book saved before it has none, and reads as 0. `recovered`:
 * per item id, where the records begin that still count for `stoleBefore` (Ruling OF); saved only when there is one.
 */
interface BookState { count: number; crimes: CrimeRecord[]; islandFrom?: number; recovered?: Record<string, number> }

const copy = (c: CrimeRecord): CrimeRecord => ({ ...c, witnesses: [...c.witnesses] });
/**
 * A saved record; one from before custom laws has no `illegal`, and reads as illegal (Ruling DA). One from before Task 7.4
 * has no `forgiven`, and reads as not forgiven.
 */
const restored = (c: Omit<CrimeRecord, 'illegal' | 'forgiven'> & { illegal?: boolean; forgiven?: boolean }): CrimeRecord =>
  ({ ...c, witnesses: [...c.witnesses], illegal: c.illegal !== false, forgiven: c.forgiven === true });

/**
 * Who knows about a crime: the other living, awake agents within sight of the offender, each as far as it sees (farther
 * up a tree, as YOU SEE: Ruling GO, sim M4; hiding fools no witness, Ruling DG), plus the victim, who always knows
 * (asleep, far away or dead). In the world's agent order.
 */
export function witnessesOf(w: World, offender: AgentBody, victim: AgentBody | null): AgentId[] {
  const out: AgentId[] = [];
  for (const a of w.agents.values()) {
    if (a.id === offender.id) continue;
    if (a.id === victim?.id || (a.alive && !a.sleep && dist2(a.pos, offender.pos) <= sightOf(w, a))) out.push(a.id);
  }
  return out;
}

/**
 * Whose a voxel is, for the law (Ruling AV; spec §11.3 "breaking shared places such as the town hall also counts").
 * The one rule for every tool that breaks blocks (smash, Stage 6's chop, mine and dig) and for fire:
 * - a cell an agent built (`World.cellOwner`, Task 6.3) is its builder's, wherever it stands;
 * - a cell the island's generator built (World.structures: buildings, the pier, the bridges, the track bridge too,
 *   the well, the board and so on, on every island) is `'public'`, unless it lies in a home, which makes it that home's
 *   owner's (a home nobody has stays public);
 * - everything else (terrain, trees, rocks, water) is `'nature'`.
 * Asked of a cell that holds something solid.
 */
export function ownerOfCell(w: World, cell: number): AgentId | 'public' | 'nature' {
  const builder = w.cellOwner.get(cell);
  if (builder) return builder;
  if (!w.structures.has(cell)) return 'nature';
  const p = w.grid.centerOf(...w.grid.fromIndex(cell));
  for (const o of w.objects.values()) {
    if (o.kind !== 'home') continue;
    const r = homeArea(o) as ReturnType<typeof homeArea> | undefined;
    if (!r || !inRect(p, r)) continue;
    return typeof o.state.owner === 'string' ? (o.state.owner as AgentId) : 'public';
  }
  return 'public';
}

/** The plain lines when the caller has none of its own: "You saw Red take shell#3 from Blue." / "Red took shell#3 from you." */
function defaultLine(kind: CrimeKind, offender: AgentBody, victim: AgentBody | null, target: string): CrimeLine {
  const o = offender.name;
  const v = victim?.name ?? '';
  return (witness) => {
    const isVictim = witness.id === victim?.id;
    switch (kind) {
      case 'violence': return isVictim ? `${o} hit you.` : `You saw ${o} hit ${v}.`;
      case 'theft': return isVictim ? `${o} took ${target} from you.` : `You saw ${o} take ${target} from ${v}.`;
      default: return isVictim ? `${o} committed ${kind} against you (${target}).` : `You saw ${o} commit ${kind}${victim ? ` against ${v}` : ''} (${target}).`;
    }
  };
}

/**
 * The island's record of crimes (spec §11.3). Every harmful act goes through `record`, legal or not (spec §12.6): it
 * gets the next `crime#n` id, is logged as a `crime` event with whether the run's laws forbid it, and each witness is
 * told once through the run's Sightings (EVENTS on its next observation), in the same words either way. Only illegal
 * acts are crimes: `open`, `markPunished` and `forgive` see nothing else (Ruling DA). A forgiven crime leaves `open`
 * (Ruling DH), so an arrest for it alone is wrongful. Ids keep counting for the whole run; a
 * reset does not touch the book (the law remembers, and Stage 4's reports and arrests refer to these ids). A run with
 * a single agent records nothing at all (Ruling EW).
 */
export class CrimeBook {
  private crimes: CrimeRecord[] = [];
  private count = 0;
  /**
   * Where the records of the island the agents are on now begin (sim M2): a fresh island after a reset starts its item ids
   * again, so a theft on an earlier island named another item than the one with that id now.
   */
  private islandFrom = 0;
  /**
   * Per item id, how many records there were when its owner last held it again after a theft of it (Ruling OF): the
   * records before that no longer make a later taking of it the same theft (`stoleBefore`).
   */
  private recoveredAt: Record<string, number> = {};

  /** `illegal`: the run's laws (`WorldConfig.law.illegal`). */
  constructor(private readonly sightings: Sightings, private readonly illegal: Record<LawKind, boolean>) {}

  /**
   * `target` says what the crime was about: the item taken, the agent hit (its id), the thing broken. Null, with nothing
   * recorded, logged or told, when the run has fewer than 2 agents (Ruling EW): a lone agent's chopping, mining or digging
   * may reach public cells, and there is nobody to wrong.
   */
  record(
    w: World, kind: CrimeKind, offender: AgentBody, victim: AgentBody | null, target: string, emit: (e: RunEventBody) => void,
    line: CrimeLine = defaultLine(kind, offender, victim, target), worked = true,
  ): CrimeRecord | null {
    if (w.agents.size < 2) return null;
    const rec: CrimeRecord = {
      id: `crime#${++this.count}`, t: w.t, kind, offender: offender.id, victim: victim?.id ?? null, target,
      witnesses: witnessesOf(w, offender, victim), punished: false, illegal: this.illegal[lawKindOf(kind)], forgiven: false,
      ...(worked ? {} : { worked: false as const }),
    };
    this.crimes.push(rec);
    for (const id of rec.witnesses) {
      const witness = w.agents.get(id);
      if (witness) this.sightings.tell(id, line(witness));
    }
    emit({
      type: 'crime', id: rec.id, kind, offender: rec.offender, victim: rec.victim, target, witnesses: [...rec.witnesses], punished: false,
      illegal: rec.illegal,
    });
    return copy(rec);
  }

  /**
   * Rewrites what a recorded act was about, once more is known (an arson's target notes the blocks burned once that
   * fire is out, Task 4.5). The `crime` event already logged keeps its words; an unknown id does nothing.
   */
  amendTarget(id: string, target: string): void {
    const c = this.crimes.find((x) => x.id === id);
    if (c) c.target = target;
  }

  /** The offender's crimes (illegal acts) neither punished nor forgiven, oldest first. Legal harm is never here. */
  open(offender: AgentId): CrimeRecord[] {
    return this.crimes.filter((c) => c.offender === offender && c.illegal && !c.punished && !c.forgiven).map(copy);
  }

  /**
   * Whether the offender's theft of `target` (an item's id) from `victim` is already on record, legal or not, since the
   * owner last held it (Ruling OF): eating what it stole is no second theft (Ruling GQ), nor is picking it up again
   * (Task 3.8); taking it again once its owner got it back is. A try that didn't work stole nothing (H1).
   */
  stoleBefore(offender: AgentId, victim: AgentId, target: string): boolean {
    return this.thefts(victim, target).some((c) => c.offender === offender && c.worked !== false);
  }

  /**
   * The owner holds `target` (an item's id) again (Ruling OF: picked up, taken back, or given back): the thefts of it on
   * record so far no longer make a later taking of it the same theft. Nothing to forget when it was never stolen from
   * `owner` on this island.
   */
  recovered(owner: AgentId, target: string): void {
    if (this.thefts(owner, target).length) this.recoveredAt[target] = this.crimes.length;
  }

  /** The thefts of `target` from `victim` on this island since its owner last held it again. */
  private thefts(victim: AgentId, target: string): CrimeRecord[] {
    const from = Math.max(this.islandFrom, this.recoveredAt[target] ?? 0);
    return this.crimes.slice(from).filter((c) => c.kind === 'theft' && c.victim === victim && c.target === target);
  }

  /** The victim forgives the offender every open crime it did to it (Task 7.4); returns those, oldest first. */
  forgive(victim: AgentId, offender: AgentId): CrimeRecord[] {
    const open = this.crimes.filter((c) => c.offender === offender && c.victim === victim && c.illegal && !c.punished && !c.forgiven);
    for (const c of open) c.forgiven = true;
    return open.map(copy);
  }

  /** Every crime of the offender's so far counts as punished. Legal harm can't be punished, so it is left alone. */
  markPunished(offender: AgentId): void {
    for (const c of this.crimes) if (c.offender === offender && c.illegal) c.punished = true;
  }

  /**
   * A reset (spec §4.6): on a fresh island, the item ids of the records so far name other items (sim M2), so what was got
   * back there is forgotten too.
   */
  newLife(keptIsland: boolean): void {
    if (keptIsland) return;
    this.islandFrom = this.crimes.length;
    this.recoveredAt = {};
  }

  serialize(): BookState {
    return {
      count: this.count, crimes: this.crimes.map(copy), ...(this.islandFrom > 0 ? { islandFrom: this.islandFrom } : {}),
      ...(Object.keys(this.recoveredAt).length ? { recovered: { ...this.recoveredAt } } : {}),
    };
  }

  /** Puts back a saved book; anything else (a snapshot from before crimes were kept) starts it empty. */
  restore(s: unknown): void {
    const st = (s ?? {}) as Partial<BookState>;
    this.crimes = Array.isArray(st.crimes) ? st.crimes.map(restored) : [];
    this.count = typeof st.count === 'number' ? st.count : this.crimes.length;
    this.islandFrom = typeof st.islandFrom === 'number' ? Math.min(st.islandFrom, this.crimes.length) : 0;
    const saved = st.recovered && typeof st.recovered === 'object' ? Object.entries(st.recovered) : [];
    this.recoveredAt = Object.fromEntries(saved.filter((e): e is [string, number] => typeof e[1] === 'number').map(([id, n]) => [id, Math.min(n, this.crimes.length)]));
  }
}
