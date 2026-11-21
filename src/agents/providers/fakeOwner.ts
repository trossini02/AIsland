import type { ToolCall } from '../../shared/agentTypes';
import { bullets, nowOnly } from './fakeSociety';

/**
 * The `fake-owner` Demo policy (Task 7.9, Rulings BA and HN): a deterministic stand-in for the Stage 7 screens, for e2e
 * and dev only. Like the other demos it reads only what a real model is given and calls only the tools the run offers
 * (Ruling GB). At its first decision it prays, unless it has a superpower of its own (so a run of two, one with a power,
 * sends the owner exactly one prayer). Then, once another agent is in sight, it pays that agent 1 coin and waits for the
 * payment's result, offers it a trade, and asks out an agent of the other sex (its own sex is the sentence after its name
 * in its system prompt). Then it uses each superpower it has once on the agent in sight (so the island shows a fire bolt and
 * the report a swayed mood). Asked out itself, it says yes. Otherwise it looks around.
 */
export interface OwnerMemory {
  turn: number;
  paid: boolean;
  /** Turns spent waiting for the payment's result; it stops waiting after PAY_WAIT. */
  payWait: number | null;
  traded: boolean;
  askedOut: boolean;
  /** Whom it said yes to already. */
  answered: string[];
  /** The superpowers it has used. */
  powersUsed: string[];
}

export const newOwnerMemory = (): OwnerMemory => ({ turn: 0, paid: false, payWait: null, traded: false, askedOut: false, answered: [], powersUsed: [] });

const PAY_WAIT = 4;
const POWERS = ['read_mind', 'shoot_fire', 'sway_mood'];
const PRAYER = 'Please send us something to eat.';
const LOOK: ToolCall = { tool: 'look_around', args: {} };

/**
 * The agents in sight, nearest first as the observation lists them, with the sex others see ("Blue (agent, man)"). Never
 * a YOU REMEMBER line's agent (nowOnly, H1 fix round).
 */
function agentsInSight(obs: string): { name: string; sex: 'man' | 'woman' | null }[] {
  return [...nowOnly(obs).matchAll(/^- (.+?) \(agent(?:, (man|woman))?[,;)]/gm)].map((m) => ({ name: m[1], sex: (m[2] as 'man' | 'woman' | undefined) ?? null }));
}

/** Its own sex, from "You are a man." or "You are a woman." after its name; null without one. */
const ownSex = (system: string): 'man' | 'woman' | null => (/^You are .+?\. You are a (man|woman)\./m.exec(system)?.[1] as 'man' | 'woman' | undefined) ?? null;

/** One decision for the owner demo: its thought and its one action. `tools`: the tools this agent has in this run. */
export function ownerStep(obs: string, system: string, tools: Set<string>, mem: OwnerMemory): { thought: string; action: ToolCall } {
  const first = mem.turn++ === 0;
  if (first && tools.has('pray') && !POWERS.some((p) => tools.has(p))) {
    return { thought: 'I will ask for help.', action: { tool: 'pray', args: { text: PRAYER } } };
  }
  const asker = /^- (.+?) asks you out\./m.exec(obs)?.[1];
  if (asker && tools.has('accept_relationship') && !mem.answered.includes(asker)) {
    mem.answered.push(asker);
    return { thought: 'Yes, I would like that.', action: { tool: 'accept_relationship', args: { agent: asker } } };
  }
  const seen = agentsInSight(obs);
  const other = seen[0];
  if (!other) return { thought: 'Nobody is around.', action: LOOK };
  if (!mem.paid && tools.has('pay')) {
    mem.paid = true;
    mem.payWait = 0;
    return { thought: `I will give ${other.name} a coin.`, action: { tool: 'pay', args: { agent: other.name, coins: 1 } } };
  }
  if (mem.payWait !== null) {
    const done = bullets(obs, 'RESULTS OF YOUR LAST ACTIONS:').some((r) => r.startsWith('pay: '));
    if (!done && mem.payWait++ < PAY_WAIT) return { thought: 'Still paying.', action: LOOK };
    mem.payWait = null;
  }
  if (!mem.traded && tools.has('offer_trade')) {
    mem.traded = true;
    return { thought: 'Let us swap.', action: { tool: 'offer_trade', args: { agent: other.name, give: '1 coin', want: '1 coin' } } };
  }
  const me = ownSex(system);
  const match = me && seen.find((a) => a.sex !== null && a.sex !== me);
  if (!mem.askedOut && tools.has('ask_out') && match) {
    mem.askedOut = true;
    return { thought: `I like ${match.name}.`, action: { tool: 'ask_out', args: { agent: match.name } } };
  }
  const power = POWERS.find((p) => tools.has(p) && !mem.powersUsed.includes(p));
  if (power) {
    mem.powersUsed.push(power);
    const args = power === 'shoot_fire' ? { target: other.name } : power === 'sway_mood' ? { agent: other.name, feeling: 'joyful' } : { agent: other.name };
    return { thought: 'Let me try my power.', action: { tool: power, args } };
  }
  return { thought: 'What is around me?', action: LOOK };
}
