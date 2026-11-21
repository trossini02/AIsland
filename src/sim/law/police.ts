import { JAIL, type AgentId, type RunConfig } from '../../shared/config';
import type { AgentBody } from '../../shared/entities';
import type { RunEventBody } from '../../shared/events';
import { dist2, type XY } from '../../shared/geometry';
import { endKnockDown } from '../actionQueue';
import { THROW } from '../physics';
import { sightOf } from '../sight';
import type { Sightings } from '../sightings';
import type { ToolResult } from '../tools/registry';
import type { World } from '../world';
import { BIG } from '../worldgen/bigLayout';
import type { Rect } from '../worldgen/terrain';
import type { CrimeBook } from './crimes';
import { inRect } from './homes';

/** A jail term, in island-clock hours (ruling I), and the most coins an arrest fines (spec §11.3); kept in shared code so the setup screen can say it. */
export { JAIL };
export const ONLY_OFFICER = 'Only the police officer can do that.';

/** One report as the police desk keeps it: `t` is when it was made; `truthful` is never shown to the officer. */
export interface Report { t: number; reporter: AgentId; suspect: AgentId; what: string; truthful: boolean }

/** One prisoner: when its term ends (island seconds) and the cell it is kept in. */
interface Term { agentId: AgentId; until: number; cell: Rect }

/** What a snapshot keeps (Snapshot.extra.police). */
interface PoliceState { reports: Report[]; jailed: Term[] }

const EPS = 1e-6;
/** How far from the cell's middle the other prisoners stand, each way across (metres). */
const SPOT_OFFSET = 0.75;
/** A spot this near another prisoner is taken. */
const TAKEN = 0.5;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const coins = (n: number): string => `${n} ${n === 1 ? 'coin' : 'coins'}`;

/**
 * A police run with more than one agent, its officer among them: exactly when every agent is told who the officer is
 * (`lawFor`). The police tools exist then, the same for every agent, and only then (Ruling AF).
 */
export function policeRun(run: RunConfig): boolean {
  const { enforcement, officer } = run.world.law;
  return run.agents.length > 1 && enforcement === 'police' && run.agents.some((a) => a.id === officer);
}

/**
 * The rectangle of the island's jail cell, walls included: its object's `state.area` (Task 4.6), or BIG.police.cell
 * for a Big island saved before the cell carried it. Null on an island without one.
 */
export function jailCell(w: World): Rect | null {
  for (const o of w.objects.values()) {
    if (o.kind !== 'jail_cell') continue;
    const a = o.state.area as Partial<Rect> | undefined;
    if (a && [a.x0, a.x1, a.y0, a.y1].every((v) => typeof v === 'number')) return a as Rect;
    if (w.cfg.island === 'big') return BIG.police.cell;
  }
  return null;
}

/** "You're in jail until Day 2, 03:00." */
export const inJail = (w: World, until: number): string => `You're in jail until ${w.clock.label(until)}.`;

/** A report in the officer's words: "Green says Red stole my shell." */
export const reportWords = (reporter: string, suspect: string, what: string): string =>
  `${reporter} says ${suspect} ${what}${/[.!?]$/.test(what) ? '' : '.'}`;

/**
 * The island's police (spec §11.3, Task 4.6): the officer, the reports made at the police desk, and who is in jail
 * until when. An arrest is justified when the suspect has open crimes (illegal and unpunished, Task 4.4a), which it
 * marks punished; with none it is a wrongful arrest, allowed and logged. A prisoner is kept in the jail cell for
 * JAIL.hours island hours: its walks stay inside (the tools ask `cellOf`), and `step` puts it back if anything moves it
 * out. Stepped by the run; saved in `Snapshot.extra.police`. A reset frees everyone, and a new island also clears the
 * reports (Ruling DW).
 */
export class Police {
  private kept: Report[] = [];
  private terms = new Map<AgentId, Term>();

  /** `sightings`: where the officer hears of reports and the agents involved hear of arrests and releases. */
  constructor(readonly officer: AgentId, private readonly sightings?: Sightings) {}

  /** Every report so far, oldest first. */
  reports(): Report[] { return this.kept.map((r) => ({ ...r })); }

  isJailed(id: AgentId): boolean { return this.terms.has(id); }

  /** When the agent's term ends (island seconds); null when it isn't in jail. */
  jailedUntil(id: AgentId): number | null { return this.terms.get(id)?.until ?? null; }

  /** The cell a prisoner is kept in, which its walks keep to; null when it isn't in jail. */
  cellOf(id: AgentId): Rect | null { return this.terms.get(id)?.cell ?? null; }

  /**
   * `reporter` tells the police desk that `suspect` did `what`. It is truthful when the suspect has an open crime now.
   * Logged as a `report` event; the officer reads it in its next observation (unless it made the report itself).
   */
  report(w: World, reporter: AgentBody, suspect: AgentBody, what: string, crimes: CrimeBook, emit: (e: RunEventBody) => void): Report {
    const r: Report = { t: w.t, reporter: reporter.id, suspect: suspect.id, what, truthful: crimes.open(suspect.id).length > 0 };
    this.kept.push(r);
    emit({ type: 'report', reporter: r.reporter, suspect: r.suspect, what, truthful: r.truthful });
    if (reporter.id !== this.officer) this.sightings?.tell(this.officer, `New report: ${reportWords(reporter.name, suspect.name, what)}`);
    return { ...r };
  }

  /** Why `officer` can't arrest `suspect` (wherever they stand), or null when it can. */
  refusal(w: World, officer: AgentBody, suspect: AgentBody): string | null {
    if (officer.id !== this.officer) return ONLY_OFFICER;
    if (suspect.id === officer.id) return "You can't arrest yourself.";
    if (this.isJailed(suspect.id)) return `${suspect.name} is already in jail.`;
    if (!suspect.alive) return `${suspect.name} isn't alive.`;
    if (!jailCell(w)) return 'There is no jail cell on this island.';
    return null;
  }

  /**
   * The officer arrests the suspect (the caller has checked it is within reach). Its open crimes are marked punished,
   * it pays min(JAIL.fine, its coins) when the world has Money on (none with it off, Ruling DM), wakes if asleep and goes into the jail cell until JAIL.hours island hours from
   * now. Everyone else in sight of the officer sees it; the suspect is told its fine (none: no fine sentence, Ruling DR)
   * and when it gets out. The officer is not told whether the arrest was justified.
   */
  arrest(w: World, officer: AgentBody, suspect: AgentBody, crimes: CrimeBook, emit: (e: RunEventBody) => void): ToolResult {
    const no = this.refusal(w, officer, suspect);
    if (no) return { ok: false, message: no };
    const open = crimes.open(suspect.id);
    if (open.length) crimes.markPunished(suspect.id);
    const fine = w.cfg.money ? Math.min(JAIL.fine, Math.max(0, suspect.coins)) : 0;
    suspect.coins -= fine;
    const until = w.t + (JAIL.hours / 24) * w.clock.dayLengthSec;
    const [o, n] = [officer.name, suspect.name];
    for (const a of w.agents.values()) {              // each onlooker as far as it sees, as a crime's witnesses (sim M4)
      if (a.id === officer.id || a.id === suspect.id || !a.alive || a.sleep || dist2(a.pos, officer.pos) > sightOf(w, a)) continue;
      this.sightings?.tell(a.id, `${o} arrested ${n}.`);
    }
    [suspect.sleep, suspect.wakeReason] = [null, null];
    endKnockDown(suspect);
    this.terms.set(suspect.id, { agentId: suspect.id, until, cell: jailCell(w)! });
    this.lockUp(w, suspect);
    emit({ type: 'arrest', officer: officer.id, suspect: suspect.id, justified: open.length > 0, crimeIds: open.map((c) => c.id), fine });
    emit({ type: 'jail', agentId: suspect.id, action: 'in', until });
    this.sightings?.tell(suspect.id, `You were arrested by ${o}${fine > 0 ? ` and fined ${coins(fine)}` : ''}. ${inJail(w, until)}`);
    const paid = fine > 0 ? ` They paid a fine of ${coins(fine)}.` : '';
    return { ok: true, message: `You arrested ${n}. They are in jail until ${w.clock.label(until)}.${paid}` };
  }

  /** The officer lets a prisoner out early, from anywhere (Ruling DV); it stays where it stands and may leave. */
  release(w: World, officer: AgentBody, prisoner: AgentBody, emit: (e: RunEventBody) => void): ToolResult {
    if (officer.id !== this.officer) return { ok: false, message: ONLY_OFFICER };
    if (!this.isJailed(prisoner.id)) return { ok: false, message: `${prisoner.name} isn't in jail.` };
    this.free(prisoner.id, emit);
    this.sightings?.tell(prisoner.id, `${officer.name} released you from jail. You can leave.`);
    return { ok: true, message: `You released ${prisoner.name} from jail.` };
  }

  /** A reset frees everyone (Ruling DU); each gets a jail `out` event. */
  releaseAll(emit: (e: RunEventBody) => void): void {
    for (const id of [...this.terms.keys()]) this.free(id, emit);
  }

  /**
   * A reset's other half (Ruling DW, as the notice board does it): the reports stay only if the island does. Who is in
   * jail is `releaseAll`'s (performReset).
   */
  newLife(keepReports: boolean): void {
    if (!keepReports) this.kept = [];
  }

  /**
   * Once a tick, after the clock moved: a prisoner whose term is over is let out (and told, if alive); a dead one's term
   * ends when the dead stay out until a reset (Ruling DU); a living one found outside its cell (pushed, or come back to
   * life) is put back in.
   */
  step(w: World, emit: (e: RunEventBody) => void): void {
    for (const term of [...this.terms.values()]) {
      const a = w.agents.get(term.agentId);
      if (w.t >= term.until - EPS) {
        this.free(term.agentId, emit);
        if (a?.alive) this.sightings?.tell(term.agentId, 'Your time in jail is over. You can leave.');
      } else if (a && !a.alive) {
        if (w.cfg.death === 'out_until_reset') this.free(term.agentId, emit);
      } else if (a && !inRect(a.pos, term.cell)) this.lockUp(w, a);
    }
  }

  /**
   * Puts a prisoner on its own spot in its cell (the middle, or one of four round it that no other prisoner is on),
   * standing still, with what it holds. Nothing for an agent not in jail.
   */
  lockUp(w: World, a: AgentBody): void {
    const term = this.terms.get(a.id);
    if (!term) return;
    const s = this.spotFor(w, a.id, term.cell);
    a.pos = { x: s.x, y: s.y, h: w.grid.standH(s.x, s.y) };
    a.vel = { x: 0, y: 0, h: 0 };
    a.upIn = null;                                                // out of any tree (Task 7.3)
    if (a.alive && !a.sleep) a.anim = 'idle';                  // a sleeper put back sleeps on
    for (const id of a.inventory) {
      const it = w.items.get(id);
      if (it) it.pos = { x: a.pos.x, y: a.pos.y, h: a.pos.h + THROW.handHeight };
    }
  }

  serialize(): PoliceState {
    return clone({ reports: this.kept, jailed: [...this.terms.values()] });
  }

  /** Puts back a saved state; anything else (a snapshot from before the police) leaves no reports and nobody in jail. */
  restore(s: unknown): void {
    const st = (s ?? {}) as Partial<PoliceState>;
    this.kept = Array.isArray(st.reports) ? clone(st.reports) : [];
    this.terms = new Map((Array.isArray(st.jailed) ? clone(st.jailed) : []).map((t) => [t.agentId, t]));
  }

  /** Ends a term; `until` on the `out` event is when it was due to end. */
  private free(id: AgentId, emit: (e: RunEventBody) => void): void {
    const term = this.terms.get(id);
    if (!term) return;
    this.terms.delete(id);
    emit({ type: 'jail', agentId: id, action: 'out', until: term.until });
  }

  private spotFor(w: World, id: AgentId, cell: Rect): XY {
    const c = { x: (cell.x0 + cell.x1) / 2, y: (cell.y0 + cell.y1) / 2 };
    const d = SPOT_OFFSET;
    const spots: XY[] = [c, { x: c.x - d, y: c.y - d }, { x: c.x + d, y: c.y - d }, { x: c.x - d, y: c.y + d }, { x: c.x + d, y: c.y + d }];
    const others = [...this.terms.keys()].filter((k) => k !== id).map((k) => w.agents.get(k)).filter((b): b is AgentBody => !!b?.alive);
    return spots.find((s) => others.every((o) => dist2(o.pos, s) > TAKEN)) ?? c;
  }
}
