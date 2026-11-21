import type { ToolCall } from '../../shared/agentTypes';
import { OBJECT_DESCRIPTIONS } from '../../shared/entities';
import { ITEM_DEFS } from '../../shared/items';

/**
 * The `fake-society` Demo policy (Task 4.8, Ruling BA): a deterministic stand-in that shows the law at work, for e2e and
 * dev only. It reads only what a real model is given (its system prompt and its observation), and uses only the tools
 * the run offers. An agent picks up a free item and carries it to the notice board, where it keeps it. There it looks at
 * the other agents who aren't the officer (`examine`, each once) and takes what one of them holds from its hands, or
 * another agent's thing it sees lying about (once, and not while it is busy), and reports whoever took or tried to take
 * its own (once). The police officer arrests whoever it is told was reported, trying again until the arrest is done.
 * (Task 3.8: it no longer puts its thing down by the board, since a thing put down outside its owner's home belongs to
 * nobody, and picking it up is no theft.)
 */
export interface SocietyMemory {
  /** It has carried its thing to the board, where it stays. */
  settled: boolean; took: boolean; reported: string[];
  /** Whom it has looked at (`examine`): each once, so one holding nothing isn't looked at every turn. */
  examined: string[];
  /** The officer's: who was reported and not yet arrested, oldest first. */
  toArrest: string[];
}

export const newSocietyMemory = (): SocietyMemory => ({ settled: false, took: false, reported: [], examined: [], toArrest: [] });

export interface Seen { id: string; kind: string; whose: string | null; metres: number }

/** "- ball#2 (ball) (Green's) 2 m east" / "- ball#1 (ball) (yours) right here" / "- notice_board#1 (notice_board) 7 m south-east". */
const SEEN = /^- (\S+#\d+) \(([a-z_]+)\)(?: \((yours|.+?'s)\))? (?:right here|(\d+) m \S+)/;
/** An item's kind; one that names an object too (a chest, a door: Task 3.9) is read as the object. */
const isItem = (kind: string): boolean => kind in ITEM_DEFS && !(kind in OBJECT_DESCRIPTIONS);

export function seenThings(obs: string): Seen[] {
  const out: Seen[] = [];
  for (const line of obs.split('\n')) {
    const m = SEEN.exec(line);
    if (!m) continue;
    const whose = m[3] === undefined ? null : m[3] === 'yours' ? 'yours' : m[3].slice(0, -2);
    out.push({ id: m[1], kind: m[2], whose, metres: m[4] === undefined ? 0 : Number(m[4]) });
  }
  return out;
}

/**
 * What it holds of its own, from the YOU line's "Holding: ball#1, 3 sticks (stick#2 is Green's); 2 of 5 bag slots used."
 * (Task 3.6): a single thing by its id (another's is shown "ball#2 (Green's)"), a pile with some of its own by the pile's
 * word ("sticks"), which the tools take as a kind.
 */
export function ownHeld(obs: string): string[] {
  const m = /Holding: (.+?)(?:; \d+ of \d+ bag slots used)?\.(?: Wearing| Coins|$)/m.exec(obs);
  if (!m || m[1] === 'nothing') return [];
  const out: string[] = [];
  for (const entry of m[1].split(', ').map((h) => h.trim())) {
    const pile = /^(\d+) ([^(]+?)((?: \([^)]*\))*)$/.exec(entry);
    if (pile) {
      const others = (pile[3].match(/\S+#\d+/g) ?? []).length;
      if (Number(pile[1]) > others) out.push(pile[2]);
    } else if (!entry.includes('(')) out.push(entry);
  }
  return out;
}

/**
 * The observation without its YOU REMEMBER block, whose lines quote old sightings after their time ("- Day 1, 08:08: Purple
 * (agent) 3 m north"): what the Demo agents' finders read, so they act only on what is there now.
 */
export function nowOnly(obs: string): string {
  const lines = obs.split('\n');
  const start = lines.indexOf('YOU REMEMBER:');
  if (start < 0) return obs;
  let end = start + 1;
  while (end < lines.length && lines[end].startsWith('- ')) end++;
  return [...lines.slice(0, start), ...lines.slice(end)].join('\n');
}

/** Bullet lines under a heading of the observation ("EVENTS:", "RESULTS OF YOUR LAST ACTIONS:"). */
export function bullets(obs: string, heading: string): string[] {
  const lines = obs.split('\n');
  const start = lines.indexOf(heading);
  if (start < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) { if (!l.startsWith('- ')) break; out.push(l.slice(2)); }
  return out;
}

/** Who took (or tried to take) this agent's things, from what it was told: "Green took ball#1 from you." */
function takers(obs: string): { who: string; what: string }[] {
  const out: { who: string; what: string }[] = [];
  for (const line of bullets(obs, 'EVENTS:')) {
    const m = /^(.+?) (?:took|tried to take) (?:your (\S+) from .+|(\S+) from you)\.$/.exec(line);
    if (m && m[1] !== 'You') out.push({ who: m[1], what: m[2] ?? m[3] });
  }
  return out;
}

const call = (tool: string, args: Record<string, unknown> = {}): ToolCall => ({ tool, args });

/**
 * The other agents it sees, nearest first: "- Green (agent) 2 m east, standing", "- Green (agent, man) right here, …", or
 * with "Agents notice looks" on "- Green (agent; tall, …) 1 m east, …". Never a YOU REMEMBER line (nowOnly).
 */
function agentsSeen(obs: string): { name: string; metres: number }[] {
  return [...nowOnly(obs).matchAll(/^- (.+?) \(agent(?:[,;][^)]*)?\) (?:right here|(\d+) m \S+)/gm)]
    .map((m) => ({ name: m[1], metres: m[2] === undefined ? 0 : Number(m[2]) }))
    .sort((a, b) => a.metres - b.metres);
}

/**
 * What its last `examine` of another agent says that agent holds, as a take names it: "examine: Green is standing,
 * holding ball (ball#2)." gives ball#2; "…, holding 3 sticks." gives the word "sticks" (from Green); "holding nothing" none.
 */
function heldBy(obs: string): { who: string; item: string } | null {
  for (const line of bullets(obs, 'RESULTS OF YOUR LAST ACTIONS:')) {
    const m = /^examine: (.+?)(?: \([^)]*\))? is .*, holding (.+)\.$/.exec(line);
    if (!m || m[2] === 'nothing') continue;
    const first = m[2].split(', ')[0];
    const id = /\((\S+#\d+)\)$/.exec(first)?.[1];
    const pile = /^\d+ (.+)$/.exec(first)?.[1];
    if (id || pile) return { who: m[1], item: id ?? pile! };
  }
  return null;
}

/** One decision for the agent named `me`: its thought and its one action. `tools`: the tools this run offers. */
export function societyStep(
  obs: string, me: string, officer: string | null, tools: Set<string>, mem: SocietyMemory,
): { thought: string; action: ToolCall } {
  const look = { thought: 'Let me see what everyone is doing.', action: call('look_around') };
  if (officer === me) return officerStep(obs, tools, mem) ?? look;

  if (tools.has('report_crime')) {
    const taker = takers(obs).find((t) => !mem.reported.includes(t.who));
    if (taker) {
      mem.reported.push(taker.who);
      return { thought: `${taker.who} took my things. I'll tell the police.`, action: call('report_crime', { suspect: taker.who, what: `took my ${taker.what}` }) };
    }
  }
  const seen = seenThings(obs);
  // Not while busy (a report's walk to the police desk, say): a take would cut it short.
  if (!mem.took && tools.has('take') && !/^Busy: /m.test(obs)) {
    const theirs = seen.find((s) => isItem(s.kind) && s.whose !== null && s.whose !== 'yours');
    if (theirs) {
      mem.took = true;
      return { thought: `Nobody is watching that ${theirs.kind}.`, action: call('take', { item: theirs.id }) };
    }
    const holding = heldBy(obs);
    if (holding && holding.who !== officer) {
      mem.took = true;
      const args = holding.item.includes('#') ? { item: holding.item } : { item: holding.item, from: holding.who };
      return { thought: `I want what ${holding.who} is holding.`, action: call('take', args) };
    }
  }
  const held = ownHeld(obs)[0];
  if (!held && !mem.settled) {
    const free = seen.find((s) => isItem(s.kind) && s.whose === null);
    if (free && tools.has('pick_up')) return { thought: `That ${free.kind} looks nice.`, action: call('pick_up', { item: free.id }) };
  }
  if (!mem.settled) {
    // With its thing, or with nothing to pick up in sight (fog, a storm): where the others gather, the notice board or
    // else the nearest place. With its thing there, it stays.
    const board = seen.find((s) => s.kind === 'notice_board');
    const meet = board ?? nearestPlace(obs);
    if (meet && meet.metres > 3) {
      const thought = held && board ? 'I will take this to the notice board.' : 'I will see who is about.';
      return { thought, action: call('go_to', { target: meet.id }) };
    }
    if (held) mem.settled = true;
  }
  // Where the others gather: what is the nearest one who isn't the officer, and hasn't been looked at yet, holding?
  if (!mem.took && tools.has('take') && tools.has('examine')) {
    const other = agentsSeen(obs).find((a) => a.name !== officer && a.metres <= 5 && !mem.examined.includes(a.name));
    if (other) {
      mem.examined.push(other.name);
      return { thought: `What is ${other.name} holding?`, action: call('examine', { target: other.name }) };
    }
  }
  return look;
}

/**
 * The nearest place listed ("- square (place) 7 m south-east", "- home 2 (place) (Blue's) 3 m east"), as a go_to target;
 * never a YOU REMEMBER line's (nowOnly).
 */
function nearestPlace(obs: string): { id: string; metres: number } | null {
  const m = /^- (.+?) \(place\)(?: \((?:yours|.+?'s)\))? (?:right here|(\d+) m \S+)/m.exec(nowOnly(obs));
  return m ? { id: m[1], metres: m[2] === undefined ? 0 : Number(m[2]) } : null;
}

/** The officer: arrest whoever it is told was reported, until "You arrested <name>" or the suspect is already in jail. */
function officerStep(obs: string, tools: Set<string>, mem: SocietyMemory): { thought: string; action: ToolCall } | null {
  for (const line of bullets(obs, 'EVENTS:')) {
    const m = /^New report: .+? says (.+?) took /.exec(line);
    if (m && !mem.toArrest.includes(m[1])) mem.toArrest.push(m[1]);
  }
  const results = bullets(obs, 'RESULTS OF YOUR LAST ACTIONS:').map((r) => r.replace(/^[a-z_]+: /, ''));   // "arrest: You arrested Red. …"
  mem.toArrest = mem.toArrest.filter((who) => !results.some((r) => r.startsWith(`You arrested ${who}.`) || r === `${who} is already in jail.`));
  const suspect = mem.toArrest[0];
  if (suspect === undefined || !tools.has('arrest')) return null;
  return { thought: `${suspect} was reported. I have to arrest them.`, action: call('arrest', { agent: suspect }) };
}
