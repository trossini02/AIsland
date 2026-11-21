import type { ToolCall } from '../../shared/agentTypes';
import { bullets, nowOnly, ownHeld, seenThings } from './fakeSociety';

/**
 * The `fake-market` Demo policy (Task 5.4, Ruling BA): a deterministic stand-in that visits the island's places, for e2e
 * and dev only. Like the society demo it reads only what a real model is given (its observation) and uses only the tools
 * the run offers. In order: it buys a seed at the market, finds a shell on a beach, goes to the market and sells it,
 * soaks in the onsen, then sails from the port to the pier. Once, as soon as it sees another agent close by, it pays it a
 * coin (so a run of two shows coins paid between agents). Each step waits for its result line before the next; while it
 * waits it only looks around (an instant action), so a walk, a bath or a trip it started is never cut short.
 */
export interface MarketMemory {
  phase: Phase;
  /** The tool whose result it waits for, if any. */
  awaiting: string | null;
  /** The next beach to look for shells on (an index into BEACHES). */
  beach: number;
  /** It has walked to this phase's place already: the tool goes on from wherever that walk ended. */
  walked: boolean;
  /** It has paid its one coin. */
  paid: boolean;
}

type Phase = 'buy' | 'shell' | 'sell' | 'bathe' | 'sail' | 'done';

export const newMarketMemory = (): MarketMemory => ({ phase: 'buy', awaiting: null, beach: 0, walked: false, paid: false });

/** The beaches shells wash up on, in the order it tries them (the Full island's names; a missing one just fails). */
const BEACHES = ['east beach', 'south beach', 'north beach', 'west beach', 'tide pools'];
const call = (tool: string, args: Record<string, unknown> = {}): ToolCall => ({ tool, args });
const LOOK = call('look_around');

/** How near another agent must be for it to pay it its coin (it walks the last bit). */
const PAY_NEAR = 3;

/**
 * The other agents it sees, nearest first: "- Blue (agent) 1 m east, standing" / "- Blue (agent) right here, …", or with
 * "Agents notice looks" on (Task 8.0d) "- Blue (agent; tall, …) 1 m east, …". Never a YOU REMEMBER line (nowOnly).
 */
function agentsSeen(obs: string): { name: string; metres: number }[] {
  return [...nowOnly(obs).matchAll(/^- (.+?) \(agent(?:; [^)]*)?\) (?:right here|(\d+) m \S+)/gm)]
    .map((m) => ({ name: m[1], metres: m[2] === undefined ? 0 : Number(m[2]) }));
}

/** One of its own shells as ownHeld names it: by id (shell#3), or a pile of them by its word (Task 3.6: "2 shells"). */
const isShell = (held: string): boolean => /^shell#\d+$/.test(held) || held === 'shells';

/** The place the agent is near now, from "YOU: at (…), standing on sand near the market. Holding: …". */
function nearPlace(obs: string): string | null {
  return /^YOU: .*? near (?:the )?(.+?)(?: \((?:yours|.+?'s)\))?\. Holding:/m.exec(obs)?.[1] ?? null;   // a home has no "the" (tools M1)
}

/** One decision for the market demo: its thought and its one action. `tools`: the tools this run offers. */
export function marketStep(obs: string, tools: Set<string>, mem: MarketMemory): { thought: string; action: ToolCall } {
  if (mem.awaiting) {
    const done = bullets(obs, 'RESULTS OF YOUR LAST ACTIONS:').some((r) => r.startsWith(`${mem.awaiting}:`));
    if (!done) return { thought: 'Still on my way.', action: LOOK };
    mem.awaiting = null;
  }
  const start = (tool: string, args: Record<string, unknown>, thought: string): { thought: string; action: ToolCall } => {
    mem.awaiting = tool;
    return { thought, action: call(tool, args) };
  };
  const next = (phase: Phase): void => { mem.phase = phase; mem.walked = false; };
  /** Walks to `place` once per phase, unless it is near it already; null when it is time for the tool itself. */
  const walkTo = (place: string, thought: string): { thought: string; action: ToolCall } | null => {
    if (mem.walked || nearPlace(obs) === place) return null;
    mem.walked = true;
    return start('go_to', { target: place }, thought);
  };

  if (!mem.paid && tools.has('pay')) {
    const other = agentsSeen(obs).find((a) => a.metres <= PAY_NEAR);
    if (other) {
      mem.paid = true;
      return start('pay', { agent: other.name, coins: 1 }, `A coin for ${other.name}, for luck.`);
    }
  }

  for (;;) {
    switch (mem.phase) {
      case 'buy':
        next('shell');
        if (tools.has('buy')) return start('buy', { item_kind: 'seed' }, 'A seed for the garden would be nice.');
        continue;
      case 'shell': {
        if (!tools.has('sell')) { next('bathe'); continue; }
        if (ownHeld(obs).some(isShell)) { next('sell'); continue; }
        if (!tools.has('pick_up')) { next('bathe'); continue; }      // switched off (Task 7.1): no shell to be had
        const shell = seenThings(obs).find((s) => s.kind === 'shell' && (s.whose === null || s.whose === 'yours'));
        if (shell) return start('pick_up', { item: shell.id }, 'A shell. The market buys those.');
        const beach = BEACHES[mem.beach++ % BEACHES.length];
        return start('go_to', { target: beach }, 'Shells wash up on the beaches.');
      }
      case 'sell': {
        const shell = ownHeld(obs).find(isShell);
        if (!shell) { next('shell'); continue; }
        const walk = walkTo('market', 'Off to the market with my shell.');
        if (walk) return walk;
        next('bathe');
        return start('sell', { item: shell }, 'Let me sell this shell.');
      }
      case 'bathe':
        next('sail');
        if (tools.has('bathe')) return start('bathe', { minutes: 10 }, 'Time for a hot bath.');
        continue;
      case 'sail': {
        if (!tools.has('sail')) { next('done'); continue; }
        const walk = walkTo('port', 'I want to take a boat.');
        if (walk) return walk;
        next('done');
        return start('sail', { destination: 'pier' }, 'Round the island to the pier.');
      }
      case 'done':
        return { thought: 'What a day.', action: LOOK };
    }
  }
}
