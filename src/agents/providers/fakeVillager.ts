import type { ToolCall } from '../../shared/agentTypes';
import { BEDTIME_HOUR, DAWN_HOUR } from '../../sim/clock';
import { bullets, nowOnly } from './fakeSociety';

/**
 * The `fake-villager` Demo policy (Task 2.1): a deterministic stand-in that walks, forages, waits and sleeps, so a run
 * shows how often agents are asked when they use `wait` and `sleep` the way the owner's models do. It reads only its
 * observation (the hour from the `TIME:` line) and the tools on offer. The first rule that applies wins:
 * 1. at bedtime, with `sleep` on offer: sleep (after a refused sleep: wait 60 s);
 * 2. a `Busy:` line: wait 30 s;
 * 3. a wait it set is not over yet (by the `TIME:` line): wait 10 s;
 * 4. otherwise a cycle: go to the farthest place, forage, wait 60 s, greet the nearest agent (or look around).
 */
export interface VillagerMemory {
  /** Where it is in the 4-step day cycle (0..3). */
  step: number;
  /** The island minute (day × 1440 + minute of the day) its last 60 s wait ends; null with none. */
  waitUntil: number | null;
}

export const newVillagerMemory = (): VillagerMemory => ({ step: 0, waitUntil: null });

/**
 * How many island minutes its 60 s wait lasts. It does not know the day's length, so this is fixed at what 60 s is on the
 * baseline run's 30-minute day: 60 s of 1800 s is 48 of 1440 minutes.
 */
const WAIT_MINUTES = 48;

const call = (tool: string, args: Record<string, unknown> = {}): ToolCall => ({ tool, args });

/** The island minute and the hour of the observation's "TIME: Day 1, 19:30 (night)."; null when it has none. */
function clockOf(obs: string): { minute: number; hour: number } | null {
  const m = /^TIME: Day (\d+), (\d+):(\d+)/m.exec(obs);
  return m ? { minute: (Number(m[1]) - 1) * 1440 + Number(m[2]) * 60 + Number(m[3]), hour: Number(m[2]) } : null;
}

/** The farthest "(place)" in YOU SEE, as a go_to target (never a YOU REMEMBER line's: nowOnly); null with none. */
function farthestPlace(obs: string): string | null {
  let best: { name: string; metres: number } | null = null;
  for (const m of nowOnly(obs).matchAll(/^- (.+?) \(place\)(?: \((?:yours|.+?'s)\))? (?:right here|(\d+) m \S+)/gm)) {
    const metres = m[2] === undefined ? 0 : Number(m[2]);
    if (!best || metres > best.metres) best = { name: m[1], metres };
  }
  return best?.name ?? null;
}

/** The nearest agent in YOU SEE (its looks may follow after "; "; never a YOU REMEMBER line's: nowOnly); null with none. */
function nearestAgent(obs: string): string | null {
  let best: { name: string; metres: number } | null = null;
  for (const m of nowOnly(obs).matchAll(/^- (.+?) \(agent(?:[,;][^)]*)?\) (?:right here|(\d+) m \S+)/gm)) {
    const metres = m[2] === undefined ? 0 : Number(m[2]);
    if (!best || metres < best.metres) best = { name: m[1], metres };
  }
  return best?.name ?? null;
}

/** One decision for a villager: its thought and its one action. `tools`: the tools this run offers. */
export function villagerStep(obs: string, _me: string, tools: Set<string>, mem: VillagerMemory): { thought: string; action: ToolCall } {
  /** The action if its tool is on offer, else a look around: it never names a tool that is off. */
  const act = (thought: string, a: ToolCall): { thought: string; action: ToolCall } =>
    tools.has(a.tool) ? { thought, action: a } : { thought: 'Let me look around.', action: call('look_around') };
  const clock = clockOf(obs);
  const bedtime = clock !== null && (clock.hour >= BEDTIME_HOUR || clock.hour < DAWN_HOUR);

  if (bedtime && tools.has('sleep')) {
    const refused = bullets(obs, 'RESULTS OF YOUR LAST ACTIONS:').some((r) => r.startsWith('sleep: ') && !/fall asleep|woke up|reached /.test(r));
    return refused ? act('I cannot sleep yet.', call('wait', { seconds: 60 })) : act('It is bedtime.', call('sleep'));
  }
  if (/^Busy:/m.test(obs)) return act('I will let this carry on.', call('wait', { seconds: 30 }));
  if (mem.waitUntil !== null && clock !== null && clock.minute < mem.waitUntil) return act('Still waiting.', call('wait', { seconds: 10 }));

  const step = mem.step;
  mem.step = (step + 1) % 4;
  if (step === 0) return act('I will walk somewhere new.', call('go_to', { target: farthestPlace(obs) ?? '0,0' }));
  if (step === 1) return act('Let me see what I can find.', call('forage'));
  if (step === 2) {
    mem.waitUntil = clock === null ? null : clock.minute + WAIT_MINUTES;
    return act('I will rest a moment.', call('wait', { seconds: 60 }));
  }
  const near = nearestAgent(obs);
  return near !== null && tools.has('say')
    ? act('A friendly word.', call('say', { text: `Hello, ${near}.` }))
    : act('Let me look around.', call('look_around'));
}
