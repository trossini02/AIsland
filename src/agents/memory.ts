import { oneLine } from '../shared/text';

/**
 * Smarter agents' memories (spec §15.3, Task 8.0h, Ruling FH). An agent's memories are its own observation lines (what it
 * saw happen, heard or did), one record per line, numbered from 1. Each has a fixed importance by its kind of line, the
 * same for every model (Smallville let the model score it, which would make it model-dependent). Before a decision, the
 * top RECALL_COUNT are recalled by recency + importance/10 + relevance, each 0–1, and recalling one refreshes it.
 */

export type MemoryKind = 'sighting' | 'routine' | 'talk' | 'gift' | 'arrest' | 'harm' | 'death' | 'other';

/**
 * Ruling FH: seeing someone move or idle 1; one's own routine action 2; a talk or notice 3; a gift, payment, trade or event
 * 5; an arrest or jail 7; being hit or robbed 8; a death 10; anything else 2.
 */
export const IMPORTANCE: Readonly<Record<MemoryKind, number>> = Object.freeze({
  sighting: 1, routine: 2, talk: 3, gift: 5, arrest: 7, harm: 8, death: 10, other: 2,
});

/** How many memories a decision is reminded of. */
export const RECALL_COUNT = 6;
/** Recency: this to the power of the island hours since a memory was last recalled. */
export const RECENCY_DECAY = 0.995;
/** The most memories an agent keeps (the newest); their numbers keep counting past it. Keeps the snapshot small. */
export const MEMORY_KEEP = 500;
/** A memory's words are cut to this many characters (a look around can list a whole beach). */
export const MEMORY_TEXT_MAX = 200;
/** A line that says what one of the agent's last this-many memories says, wherever it stood, isn't stored again (Smallville's retention). */
export const RETENTION = 8;

/** Where in the observation a line was: YOU SEE, FIRE, YOU HEAR, RESULTS OF YOUR LAST ACTIONS or EVENTS. */
export type MemorySection = 'see' | 'fire' | 'hear' | 'results' | 'events';
/**
 * One memory line of an observation. `failed`: a RESULTS line of an action that was refused or failed, as the run's own
 * result data says (its action event's `ok`, Ruling JN), never read from the words.
 */
export interface ObservedLine { section: MemorySection; text: string; failed?: boolean }

/** One memory: its number, the island time it was seen, its words, its importance and when it was last recalled. */
export interface MemoryRecord { n: number; t: number; text: string; importance: number; lastRecalled: number }

const HEADS: [RegExp, MemorySection | null][] = [
  [/^YOU SEE \(within/, 'see'], [/^YOU HEAR:$/, 'hear'], [/^RESULTS OF YOUR LAST ACTIONS:$/, 'results'], [/^EVENTS:$/, 'events'],
];

/**
 * The lines of an observation that are memories, in order. From YOU SEE only other agents and zombies (seeing someone
 * move or idle): places, objects and items are the map, not something that happened. Nothing else is: the time, the
 * agent's own state, YOU REMEMBER (what it was reminded of), its to-dos and plan, its notebook's size.
 */
export function observedLines(observation: string): ObservedLine[] {
  const out: ObservedLine[] = [];
  let section: MemorySection | null = null;
  for (const line of observation.split('\n')) {
    if (line.startsWith('- ')) {
      const text = line.slice(2);
      if (section !== null && (section !== 'see' || isSighting(text))) out.push({ section, text });
      continue;
    }
    if (line.startsWith('FIRE: ')) { out.push({ section: 'fire', text: line }); section = null; continue; }
    section = HEADS.find(([re]) => re.test(line))?.[1] ?? null;
  }
  return out;
}

/**
 * A YOU SEE line of another agent ("Blue (agent) 3 m north, standing", "Blue (agent, man; tall, curly black hair, …) …" with
 * "Agents notice looks" on, Task 8.0d) or a zombie ("zombie#2 (zombie) 9 m east, ...").
 */
const isSighting = (text: string): boolean => / \(agent([,;] [^)]*)?\) (\d+ m [a-z-]+|right here)/.test(text) || /^zombie#\d+ \(zombie\) /.test(text);

/** What the tool a RESULTS line names ("give: You gave ...") says about it. */
const TOOL_KINDS: Readonly<Record<string, MemoryKind>> = Object.freeze({
  say: 'talk', shout: 'talk', whisper: 'talk', sing: 'talk', post_notice: 'talk', react: 'talk', read_board: 'talk',
  give: 'gift', pay: 'gift', offer_trade: 'gift', accept_trade: 'gift', decline_trade: 'gift', buy: 'gift', sell: 'gift', lend: 'gift',
  feed: 'gift', create_event: 'gift', invite: 'gift', invite_home: 'gift', arrest: 'arrest', release: 'arrest',
});

/**
 * Tools whose result reads text back: what is in view (labels such as "jail cell" or "notice board"), the agent's own
 * notebook and to-dos, the board, a book, the police's reports. Their words are no one's news, and some are the model's
 * own, so their result weighs as its tool alone (Ruling FH).
 */
const READ_BACK: ReadonlySet<string> = new Set([
  'look_around', 'examine', 'check_map', 'read_notebook', 'list_todos', 'read_board', 'read_book', 'listen', 'check_reports',
]);

/** A RegExp-safe copy of a name. */
const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The app's own sentences that make a line weigh more than its tool or section does (Ruling JJ), each anchored to its
 * whole template. Their name slots hold only the run's agents' names (or "A zombie"), an item's id or a number, so
 * nothing an agent or the owner wrote (a name, a title, a group, a place, speech) can make a line match one. A title or a
 * place appears only after a template's own fixed lead words, where it can't change which template the line is.
 */
interface Templates { events: [MemoryKind, RegExp][]; results: [MemoryKind, RegExp][]; died: RegExp }

function templatesFor(names: readonly string[]): Templates {
  const N = names.length ? `(?:${[...names].sort((a, b) => b.length - a.length).map(escapeRe).join('|')})` : '(?!)';
  const ID = '[a-z_]+#\\d+';
  const re = (src: string): RegExp => new RegExp(src);
  return {
    events: [
      ['death', re(`^You died \\(`)],
      ['harm', re(`^(?:${N}|A zombie) hit you(?: \\(-\\d+ health\\))?\\.$`)],
      ['harm', re(`^(?:${N}|A zombie) knocked you down(?:; you dropped the [^;]+)?\\.$`)],
      ['harm', re(`^${N} shot fire at you(?: and knocked you down(?:; you dropped the [^;]+)?)?\\.$`)],
      ['harm', re(`^${N} took (?:${ID} from you|your ${ID} from ${N})\\.$`)],
      ['harm', re(`^${N} ate your ${ID}\\.$`)],
      ['arrest', re(`^You were arrested by ${N}(?: and fined |\\. )`)],
      ['arrest', re(`^You're in jail until `)],
      ['arrest', re(`^${N} arrested ${N}\\.$`)],
      ['arrest', re(`^${N} released you from jail\\. You can leave\\.$`)],
      ['arrest', re(`^Your time in jail is over\\. You can leave\\.$`)],
      ['gift', re(`^${N} invited you to '`)],
      ['gift', re(`^The '.*' event at the .* starts now\\.$`)],
      ['gift', re(`^${N} invited you into ${N}'s home \\(home \\d+\\) until midnight\\.$`)],
      ['gift', re(`^${N} paid you \\d+ coins?\\.$`)],
      ['gift', re(`^${N} fed you `)],
      ['gift', re(`^${N} lent you ${ID}\\. `)],
      ['gift', re(`^${N} offers you `)],
      ['gift', re(`^${N} accepted your offer \\(offer#\\d+\\): you gave `)],
      ['talk', re(`^A voice (?:only you can hear|from the sky) says: "`)],
      ['talk', re(`^The vote ".*" closed: `)],
    ],
    // A result's own message (after "tool: "), or a result line of no tool (why a sleeper woke).
    results: [
      ['arrest', re(`^You're in jail until `)],
      ['harm', re(`^${N} (?:hit you|shot fire at you) and you woke up\\.$`)],
    ],
    // attack's and shoot_fire's message when the hit killed: "... Blue died."
    died: re(` ${N} died\\.$`),
  };
}

/** The templates of a run's agents' names, worked out once per list of names. */
const templateCache = new Map<string, Templates>();
const templates = (names: readonly string[]): Templates => {
  const key = JSON.stringify(names);
  let t = templateCache.get(key);
  if (!t) templateCache.set(key, (t = templatesFor(names)));
  return t;
};

/** The tools whose hit can kill, so their message can end with the app's "... Blue died.". */
const HITS: ReadonlySet<string> = new Set(['attack', 'shoot_fire']);

/**
 * A line's kind, from where it comes from (Rulings FH, JJ), never from words anyone wrote: a sighting; a heard line is a
 * talk, whatever its words; a fire in sight is anything else. A result is its tool's kind (a routine action by default),
 * or a weightier one when its message is one of the app's own sentences ("You're in jail until ...", "... died." after a
 * hit, "Blue hit you and you woke up."); a result that reads text back (READ_BACK) is its tool's kind alone. An event is
 * the kind of the app's sentence it is, or anything else. `names`: the run's agents' names, which the sentences' name
 * slots hold. A result of an action that was refused or failed is a routine action, whatever its tool or sentence: the
 * table's higher weights are for what actually happened (Ruling JN).
 */
export function kindOf(line: ObservedLine, names: readonly string[] = []): MemoryKind {
  if (line.section === 'see') return 'sighting';
  if (line.section === 'hear') return 'talk';
  if (line.section === 'fire') return 'other';
  if (line.section === 'results' && line.failed) return 'routine';
  const t = templates(names);
  const kinds: MemoryKind[] = [];
  if (line.section === 'events') {
    kinds.push('other');
    for (const [kind, re] of t.events) if (re.test(line.text)) kinds.push(kind);
  } else {
    const tool = /^([a-z_]+): /.exec(line.text)?.[1];
    const message = tool ? line.text.slice(tool.length + 2) : line.text;
    kinds.push(tool ? TOOL_KINDS[tool] ?? 'routine' : 'other');
    if (tool && READ_BACK.has(tool)) return kinds[0];
    for (const [kind, re] of t.results) if (re.test(message)) kinds.push(kind);
    if (tool && HITS.has(tool) && t.died.test(message)) kinds.push('death');
  }
  return kinds.reduce((a, b) => (IMPORTANCE[b] > IMPORTANCE[a] ? b : a));
}

export const importanceOf = (line: ObservedLine, names: readonly string[] = []): number => IMPORTANCE[kindOf(line, names)];

/** Words left out of relevance: the commonest ones, so overlap means the same things, not the same grammar. */
const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'at', 'for', 'with', 'by', 'from', 'into', 'up', 'down', 'out', 'about',
  'is', 'are', 'was', 'were', 'be', 'been', 'it', 'its', 'this', 'that', 'these', 'those', 'you', 'your', 'yours', 'i', 'me', 'my',
  'we', 'us', 'our', 'he', 'she', 'they', 'them', 'his', 'her', 'their', 'as', 'so', 'not', 'no', 'do', 'does', 'did', 'has', 'have',
  'had', 'there', 'here', 'what', 'which', 'who', 'than', 'then', 'now', 'can', 'will', 'just', 'too', 'very', 'all', 'any', 'some',
]);

/** A text's words for relevance: lower-cased, stop-words, single letters and bare numbers left out. */
function wordsOf(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (w.length < 2 || STOP_WORDS.has(w) || /^\p{N}+$/u.test(w)) continue;
    out.add(w);
  }
  return out;
}

/** The Jaccard overlap of two sets of words, 0–1; 0 when neither has any. */
function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  const either = a.size + b.size - both;
  return either === 0 ? 0 : both / either;
}

/** Relevance: the Jaccard overlap of the two texts' words (wordsOf), 0–1. */
export const relevance = (text: string, observation: string): number => jaccard(wordsOf(text), wordsOf(observation));

/** Recency: RECENCY_DECAY to the power of the island hours since it was last recalled (`hourSec` island seconds an hour). */
export const recency = (r: MemoryRecord, t: number, hourSec: number): number => RECENCY_DECAY ** (Math.max(0, t - r.lastRecalled) / hourSec);

/**
 * The memories a decision at `t` on `observation` is reminded of: the top `k` by recency + importance/10 + relevance, the
 * best first, a tie going to the newest. Pure: refreshing what was recalled is AgentMemory.refresh's.
 */
export function recall(records: readonly MemoryRecord[], observation: string, t: number, hourSec: number, k = RECALL_COUNT): MemoryRecord[] {
  const now = wordsOf(observation);
  const scored = records.map((r) => ({ r, score: recency(r, t, hourSec) + r.importance / 10 + jaccard(wordsOf(r.text), now) }));
  return scored.sort((x, y) => y.score - x.score || y.r.n - x.r.n).slice(0, k).map((x) => x.r);
}

/** What a line says, wherever the agent stood: without how far and which way ("3 m north", "right here"). */
const gist = (text: string): string =>
  text.toLowerCase().replace(/\b\d+ m (north-east|north-west|south-east|south-west|north|south|east|west)\b|\bright here\b/g, '').replace(/\s+/g, ' ');

/** A line's words as a memory keeps them: on one line (the shared cleaner's rule), cut to MEMORY_TEXT_MAX with "…". */
const cut = (raw: string): string => {
  const text = oneLine(raw);
  const chars = [...text];
  return chars.length <= MEMORY_TEXT_MAX ? text : `${chars.slice(0, MEMORY_TEXT_MAX - 1).join('')}…`;
};

/** An agent's memories as a snapshot keeps them. */
export interface MemoryState { records: MemoryRecord[]; next: number }

/**
 * One agent's memories: private to it, as its notebook is. `names`: the run's agents' names, which the app's sentences
 * name (a line's kind is read from those sentences, Ruling JJ).
 */
export class AgentMemory {
  records: MemoryRecord[] = [];
  next = 1;
  /** The agents' names as the lines it reads write them: on one line, so "Big  Blue" matches "Big Blue hit you" (agents-shared M4). */
  private readonly names: readonly string[];

  constructor(names: readonly string[] = []) {
    this.names = names.map(oneLine);
  }

  static from(s: MemoryState, names: readonly string[] = []): AgentMemory {
    const m = new AgentMemory(names);
    m.records = s.records.map((r) => ({ ...r }));
    m.next = s.next;
    return m;
  }

  /**
   * Stores the memory lines of an observation the agent was given at `t`, and returns the new records. `failed`: the
   * result lines ("tool: message") of its actions that were refused or failed, as the run logged them; a RESULTS line
   * that shows one of them weighs as a routine action (Ruling JN).
   */
  add(observation: string, t: number, failed: readonly string[] = []): MemoryRecord[] {
    const added: MemoryRecord[] = [];
    const refused = new Set(failed.map(oneLine));                   // as the observation shows a result line
    for (const seen of observedLines(observation)) {
      const line = seen.section === 'results' && refused.has(seen.text) ? { ...seen, failed: true } : seen;
      const text = cut(line.text);
      const g = gist(text);
      if (this.records.slice(-RETENTION).some((r) => gist(r.text) === g)) continue;
      const r: MemoryRecord = { n: this.next++, t, text, importance: importanceOf(line, this.names), lastRecalled: t };
      this.records.push(r);
      added.push(r);
    }
    if (this.records.length > MEMORY_KEEP) this.records = this.records.slice(-MEMORY_KEEP);
    return added;
  }

  /** Recalled at `t`: these memories' recency starts again. */
  refresh(numbers: readonly number[], t: number): void {
    for (const r of this.records) if (numbers.includes(r.n)) r.lastRecalled = t;
  }

  /** The newest `n` memories, oldest first. */
  last(n: number): MemoryRecord[] { return this.records.slice(-n); }

  /** A wipe (every reset, R-OF1): nothing left, numbered from 1 again. */
  clear(): void {
    this.records = [];
    this.next = 1;
  }

  serialize(): MemoryState { return { records: this.records.map((r) => ({ ...r })), next: this.next }; }
}
