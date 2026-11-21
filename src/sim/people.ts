import { slotOf, type AgentId } from '../shared/config';
import type { AgentBody, Place } from '../shared/entities';
import type { RunEvent } from '../shared/events';
import { dist2, type XY } from '../shared/geometry';
import { cutWithDots } from '../shared/text';
import { quoted } from './hearing';
import { hiddenFrom, inSight } from './sight';
import { placeWords } from './text';
import type { World } from './world';

// Task 4.3: each agent's own sightings of the others (Ruling LI, P1). Facts come only from what the viewer saw itself.
// Task 4.4: what each other agent did with the viewer, from the events it took part in, and the viewer's own private note.
// Task 4.11: everyone's job, as each agent said it (set_job), beside its name in every other agent's PEOPLE.

/** How often the run sweeps who sees whom, in island seconds (controller `step`): last-seen spots stay fresh while nobody is asked. */
export const PEOPLE_SWEEP_S = 1;
/** Characters of the note an agent keeps about another (note_about, Task 4.4). */
export const NOTE_MAX = 100;
/** Characters of the job an agent says it has (set_job, Task 4.11). */
export const JOB_MAX = 30;
/** Characters of another's last words to the viewer that its line shows; longer words are cut with "…" (Task 4.4). */
export const SAID_SHOWN = 80;
/** At most this many lines of one PEOPLE section quote last words: the most recent (Ruling MX, cost). */
export const SAID_LINES_MAX = 3;

/**
 * Where and when a viewer last saw another agent: island time, its spot, and the place near it (null near none).
 * `dead`: it lay dead there (Ruling MR); a later sighting of it alive replaces it.
 */
export interface Seen { t: number; x: number; y: number; place: string | null; dead?: true }

/** The counts the viewer keeps of what another did with it (Task 4.4), in the order its line gives them. */
const COUNTS = ['talks', 'gotFrom', 'gaveTo', 'helpedBy', 'hurtBy', 'tookFrom'] as const;
type CountKey = (typeof COUNTS)[number];

/**
 * What another agent did with the viewer, only from events the viewer took part in (Task 4.4): a count of each kind (absent
 * is none), and the last words it said that the viewer heard, as its line shows them (cleaned and cut, `saidWords`).
 */
export type Facts = Partial<Record<CountKey, number>> & { lastSaid?: { t: number; text: string } };

/**
 * What a snapshot keeps (`extra.people`): plain JSON, viewer → other → its last sighting, what the two did together, and
 * the viewer's note about the other; and each agent's job (Task 4.11), which everyone sees. A snapshot from Task 4.3 has no
 * facts or notes, and one from before Task 4.11 no jobs: none.
 */
export interface PeopleState {
  seen: Record<string, Record<string, Seen>>;
  facts: Record<string, Record<string, Facts>>;
  notes: Record<string, Record<string, string>>;
  jobs: Record<string, string>;
}

/** The nearest place whose radius + 3 m holds `p`: the observation's "near the" rule (YOU line). */
export function nearPlace(w: World, p: XY): Place | undefined {
  return w.places.filter((pl) => dist2(p, pl.center) <= pl.radius + 3).sort((a, b) => dist2(p, a.center) - dist2(p, b.center))[0];
}

/** The name of the place `p` is near (nearPlace), or null. */
export function placeAt(w: World, p: XY): string | null {
  return nearPlace(w, p)?.name ?? null;
}

/** A coordinate with one decimal: a hair below 0 is "0.0", never "-0.0". */
const oneDecimal = (n: number): string => (Math.abs(n) < 0.05 ? 0 : n).toFixed(1);

/** How many whole `unit`s fit in `dt`, a hair over so a boundary counts as reached. */
const whole = (dt: number, unit: number): number => Math.floor(dt / unit + 1e-9);
const count = (n: number, one: string): string => `${n} ${one}${n === 1 ? '' : 's'} ago`;

/** How long ago, in island time: "just now" under an island minute, then minutes, hours, days ("1 minute ago"). */
export function agoWords(dt: number, hourSec: number): string {
  const minute = hourSec / 60;
  if (dt < minute) return 'just now';
  if (dt < hourSec) return count(whole(dt, minute), 'minute');
  if (dt < hourSec * 24) return count(whole(dt, hourSec), 'hour');
  return count(whole(dt, hourSec * 24), 'day');
}

/** An agent's id ("agent-3"), not a zombie's ("zombie#1"), by its shape. */
const isAgentId = (id: string): id is AgentId => /^agent-\d+$/.test(id);

/**
 * The speech that is talk (Ruling DI: never a song), the radio's too (Task 3.10): the radio's result names everyone who
 * heard, so the speaker counts them all.
 */
const TALK: ReadonlySet<string> = new Set(['say', 'shout', 'whisper', 'radio']);

/** Another's words as the viewer's line quotes them: one clean line (`quoted`), cut to SAID_SHOWN characters with "…". */
function saidWords(raw: string): string {
  return cutWithDots(quoted(raw), SAID_SHOWN);
}

/** A note as it is kept and shown: one clean line (`quoted`). Its length is checked by note_about. */
export const noteWords = (raw: string): string => quoted(raw);
/** A job as it is kept and shown to everyone: one clean line (`quoted`) without brackets, so it can't close its own in PEOPLE (Ruling OH). Its length is checked by set_job. */
export const jobWords = (raw: string): string => quoted(raw).replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();

const times = (n: number): string => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
const things = (n: number): string => `${n} thing${n === 1 ? '' : 's'}`;
/**
 * Each count's words in a line: "heard/talked twice", "gave you 2 things", "you gave them 1 thing" and so on. A talk is
 * counted on both sides (`note`): words the viewer overheard, said to anyone, and its own words the other heard.
 */
const PART: Record<CountKey, (n: number) => string> = {
  talks: (n) => `heard/talked ${times(n)}`,   // either way: it heard you, or you heard it (whole-branch review tools I1)
  gotFrom: (n) => `gave you ${things(n)}`,
  gaveTo: (n) => `you gave them ${things(n)}`,
  helpedBy: (n) => `helped you ${times(n)}`,
  hurtBy: (n) => `hurt you ${times(n)}`,
  tookFrom: (n) => `took from you ${times(n)}`,
};

/** " Heard/talked 5 times; gave you 2 things." for the counts that are not zero, or '' when all are. */
function factWords(f: Facts | undefined): string {
  const parts = COUNTS.filter((k) => (f?.[k] ?? 0) > 0).map((k) => PART[k](f![k]!));
  if (!parts.length) return '';
  const s = parts.join('; ');
  return ` ${s[0].toUpperCase()}${s.slice(1)}.`;
}

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const isSeen = (v: unknown): v is Seen => {
  const s = v as Partial<Seen> | null;
  return typeof s === 'object' && s !== null && [s.t, s.x, s.y].every(finite) && (s.place === null || typeof s.place === 'string');
};

/** A snapshot's facts as they may be kept: whole counts above zero and a well-formed last line; anything else is dropped. */
function factsFrom(v: unknown): Facts | null {
  if (typeof v !== 'object' || v === null) return null;
  const raw = v as Record<string, unknown>;
  const f: Facts = {};
  for (const k of COUNTS) if (finite(raw[k]) && Number.isInteger(raw[k]) && (raw[k] as number) > 0) f[k] = raw[k] as number;
  const said = raw.lastSaid as { t?: unknown; text?: unknown } | undefined;
  if (said && finite(said.t) && typeof said.text === 'string') f.lastSaid = { t: said.t, text: saidWords(said.text) };
  return Object.keys(f).length ? f : null;
}

/** viewer → other → value, for the entries of a snapshot's map that `read` accepts. */
function pairsFrom<T>(m: unknown, read: (v: unknown) => T | null): Record<string, Record<string, T>> {
  const out: Record<string, Record<string, T>> = {};
  if (typeof m !== 'object' || m === null) return out;
  for (const [viewer, others] of Object.entries(m)) {
    if (typeof others !== 'object' || others === null) continue;
    for (const [other, v] of Object.entries(others)) {
      const ok = read(v);
      if (ok !== null) (out[viewer] ??= {})[other] = ok;
    }
  }
  return out;
}

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * Each agent's book of the others: where and when it last saw each one, what each did with it, its own note about each,
 * and the job each says it has. Pure state; the run sweeps it (`see`) and tells it each logged event (`note`).
 */
export class People {
  private seen: Record<string, Record<string, Seen>> = {};
  private facts: Record<string, Record<string, Facts>> = {};
  private notes: Record<string, Record<string, string>> = {};
  private jobs: Record<string, string> = {};

  /**
   * Every living, awake viewer notes every other agent in its sight (`inSight`, Ruling GH) where it is now: a living one
   * standing, a dead one lying there (Ruling MR), so a body seen once is never "not seen yet" again.
   */
  see(w: World): void {
    for (const viewer of w.agents.values()) {
      if (!viewer.alive || viewer.sleep) continue;
      for (const other of w.agents.values()) {
        if (other.id === viewer.id || !inSight(w, viewer, other)) continue;
        const spot: Seen = { t: w.t, x: other.pos.x, y: other.pos.y, place: placeAt(w, other.pos) };
        (this.seen[viewer.id] ??= {})[other.id] = other.alive ? spot : { ...spot, dead: true };
      }
    }
  }

  /** Where and when `viewer` last saw `other`, or null when it never has. */
  lastSeen(viewer: AgentId, other: AgentId): Seen | null {
    const s = this.seen[viewer]?.[other];
    return s ? { ...s } : null;
  }

  /**
   * One logged event, as each agent that took part in it keeps it (Task 4.4); nobody else learns anything from it.
   * - Talk (say, shout, whisper, the radio; never a song, Ruling DI): each hearer counts a talk with the speaker and keeps
   *   its words as the last it said; the speaker counts a talk with each hearer its result named: a hearer hiding from the
   *   speaker beyond HIDE.seenWithin, where it is now, is not named (Rulings GH, LI P6), so it is not counted on the
   *   speaker's side.
   * - A give or a pay: the receiver counts a thing it got, the giver a thing it gave.
   * - Care (feed, tend, wake up, help up): the one cared for counts a help.
   * - An agent's hit on another agent: the one hit counts a hurt (a zombie's hit, or a hit on a zombie, is nobody's).
   * - A theft from an agent: the one robbed counts it (it is always told, as the crime's victim).
   */
  note(e: RunEvent, w: World): void {
    switch (e.type) {
      case 'speech': {
        if (!TALK.has(e.volume)) return;
        const said = { t: e.t, text: saidWords(e.text) };
        for (const h of e.heardBy) {
          if (h === e.agentId) continue;
          this.add(h, e.agentId, 'talks').lastSaid = said;
          if (!this.unnamedHearer(w, e.agentId, h, e.volume)) this.add(e.agentId, h, 'talks');
        }
        return;
      }
      case 'give':
      case 'pay':
        if (e.from === e.to) return;
        this.add(e.to, e.from, 'gotFrom');
        this.add(e.from, e.to, 'gaveTo');
        return;
      case 'care': if (e.by !== e.target) this.add(e.target, e.by, 'helpedBy'); return;
      case 'attack': if (e.by !== 'zombie' && isAgentId(e.target) && e.target !== e.by) this.add(e.target, e.by, 'hurtBy'); return;
      case 'take': if (e.theft && e.from !== null && e.from !== e.by) this.add(e.from, e.by, 'tookFrom'); return;
      default: return;
    }
  }

  /** Whether the speaker's result left `hearer` out (`heardWords`): hiding from it beyond 4 m. The radio names everyone. */
  private unnamedHearer(w: World, speaker: AgentId, hearer: AgentId, volume: string): boolean {
    if (volume === 'radio') return false;
    const [s, h] = [w.agents.get(speaker), w.agents.get(hearer)];
    return !!s && !!h && hiddenFrom(s.pos, h);
  }

  /** Counts one more `key` in what `viewer` keeps of `other`; its facts. */
  private add(viewer: AgentId, other: AgentId, key: CountKey): Facts {
    const f = ((this.facts[viewer] ??= {})[other] ??= {});
    f[key] = (f[key] ?? 0) + 1;
    return f;
  }

  /** The viewer's private note about `about`, as one clean line (`noteWords`); an empty one clears it. Its length is the tool's to check. */
  setNote(viewer: AgentId, about: AgentId, text: string): void {
    const note = noteWords(text);
    if (note) (this.notes[viewer] ??= {})[about] = note;
    else if (this.notes[viewer]) delete this.notes[viewer][about];
  }

  /** The job `agent` says it has, as one clean line (`jobWords`); an empty one clears it. Its length is the tool's to check. */
  setJob(agent: AgentId, text: string): void {
    const job = jobWords(text);
    if (job) this.jobs[agent] = job;
    else delete this.jobs[agent];
  }

  /** The job `agent` says it has, or null. */
  jobOf(agent: AgentId): string | null {
    return this.jobs[agent] ?? null;
  }

  /**
   * The PEOPLE lines of `viewer`: one per other agent of the run, in slot order, each name with the job it says it has
   * beside it ("Blue (fisher)", Task 4.11). Where: "in sight now" by the same test as
   * YOU SEE, at this instant (a body: "lying still, in sight now"); otherwise where and how long ago it last saw it
   * (standing, or lying still: Ruling MR), or that it hasn't yet. Then what the two did together, the last words it heard
   * from it, and its own note (Task 4.4). Ruling MX: no last words of anyone in `heardFrom` (this observation's YOU HEAR
   * has a line from them), and of the rest only the SAID_LINES_MAX most recent. Writes nothing.
   */
  lines(w: World, viewer: AgentId, heardFrom: ReadonlySet<AgentId> = new Set()): string[] {
    const me = w.agents.get(viewer);
    if (!me) return [];
    const hourSec = w.clock.dayLengthSec / 24;                   // an island hour (Ruling I)
    const ago = (t: number): string => agoWords(w.t - t, hourSec);
    const others = [...w.agents.values()].filter((a) => a.id !== viewer).sort((a, b) => slotOf(a.id) - slotOf(b.id));   // slot order: agent-10 last
    const mine = this.facts[viewer] ?? {};
    const withWords = new Set(others.filter((o) => mine[o.id]?.lastSaid && !heardFrom.has(o.id))
      .sort((a, b) => mine[b.id].lastSaid!.t - mine[a.id].lastSaid!.t)   // most recent first; a tie keeps slot order
      .slice(0, SAID_LINES_MAX).map((o) => o.id));
    return others.map((other) => {
      const f = mine[other.id];
      const said = f?.lastSaid && withWords.has(other.id) ? ` Last heard (${ago(f.lastSaid.t)}): "${f.lastSaid.text}"` : '';   // said to anyone (tools I1)
      const note = this.notes[viewer]?.[other.id];
      const job = this.jobs[other.id];
      return `${other.name}${job ? ` (${job})` : ''}: ${this.where(w, me, other, ago)}.${factWords(f)}${said}${note ? ` Your note: "${note}"` : ''}`;
    });
  }

  /** Where `viewer` knows `other` to be, as its line starts: "in sight now", "last seen at …", "seen lying still at …". */
  private where(w: World, me: AgentBody, other: AgentBody, ago: (t: number) => string): string {
    if (inSight(w, me, other)) return other.alive ? 'in sight now' : 'lying still, in sight now';   // fix round 1, minor 4
    const s = this.seen[me.id]?.[other.id];
    if (!s) return 'not seen yet';
    const at = s.place !== null ? placeWords(s.place) : `(${oneDecimal(s.x)}, ${oneDecimal(s.y)})`;
    return `${s.dead ? 'seen lying still' : 'last seen'} at ${at}, ${ago(s.t)}`;
  }

  /** Everyone forgets everyone: sightings, what they did together, their notes and everyone's job (a reset, Ruling LI P4, R-OF1). */
  clear(): void {
    this.seen = {};
    this.facts = {};
    this.notes = {};
    this.jobs = {};
  }

  serialize(): PeopleState {
    return { seen: copy(this.seen), facts: copy(this.facts), notes: copy(this.notes), jobs: { ...this.jobs } };
  }

  /**
   * Puts back a snapshot's `extra.people`; a missing or malformed one, or any malformed entry in it, reads as none (a
   * snapshot from Task 4.3 has sightings only, one from before Task 4.11 no jobs).
   */
  restore(s: unknown): void {
    const st = (typeof s === 'object' && s !== null ? s : {}) as Partial<Record<keyof PeopleState, unknown>>;
    this.seen = pairsFrom(st.seen, (v) => (isSeen(v) ? { t: v.t, x: v.x, y: v.y, place: v.place, ...(v.dead === true ? { dead: true as const } : {}) } : null));
    this.facts = pairsFrom(st.facts, factsFrom);
    this.notes = pairsFrom(st.notes, (v) => (typeof v === 'string' ? noteWords(v) || null : null));
    this.jobs = {};
    if (typeof st.jobs === 'object' && st.jobs !== null) {
      for (const [agent, v] of Object.entries(st.jobs)) if (isAgentId(agent) && typeof v === 'string' && jobWords(v)) this.jobs[agent] = jobWords(v);
    }
  }
}
