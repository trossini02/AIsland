import { runSeedOf, slotOf, type AgentId, type RunConfig } from './config';
import type { SamplingSettings } from './sampling';

/**
 * "Shuffle agent slots" (research audit R-I9). A slot is an agent's id, so its name and colour, its home and its start spot;
 * a model set up in one slot would always have them. With the switch on, each run moves the models between the slots in an
 * order drawn from its run seed (runSeedOf): only the provider, the model and the agent's own sampling settings move; the name,
 * prompt, powers, looks and every other setting stay with the slot. The order is drawn from the run seed (runSeedOf), so
 * replicates on one island can draw other slots. The run keeps where each model was set up (`research.slots`), so "Run
 * again" opens the setup as it was set up and shuffles it again from its own seed.
 */

/** A seeded order of 0..n-1 (Fisher-Yates over mulberry32), its own stream from the run seed. */
function seededOrder(n: number, seed: number): number[] {
  let a = (seed ^ 0x51075eed) >>> 0;
  const next = (): number => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** Moves each slot's model to the slot `to` names; `own` is each slot's own sampling, which moves with its model. */
function moved(cfg: RunConfig, to: ReadonlyMap<AgentId, AgentId>): RunConfig {
  const r = cfg.research!;
  const byId = new Map(cfg.agents.map((a) => [a.id, a]));
  const agents = cfg.agents.map((a) => {
    const from = byId.get(to.get(a.id) ?? a.id) ?? a;
    return { ...a, provider: from.provider, model: from.model };
  });
  const own: Partial<Record<AgentId, SamplingSettings>> = {};
  for (const a of cfg.agents) {
    const s = r.agents[to.get(a.id) ?? a.id];
    if (s) own[a.id] = s;
  }
  return { ...cfg, agents, research: { ...r, agents: own } };
}

/** The setup with its models shuffled between its slots (R-I9), when it asks for that and isn't shuffled yet. */
export function shuffledSlots(cfg: RunConfig): RunConfig {
  const r = cfg.research;
  if (!r?.shuffleSlots || r.slots) return cfg;
  const inSlots = [...cfg.agents].sort((a, b) => slotOf(a.id) - slotOf(b.id));
  const order = seededOrder(inSlots.length, runSeedOf(cfg));   // the run seed's draw (review I4): the island can stay
  // Slot i gets the model set up in slot order[i].
  const from = new Map(inSlots.map((a, i) => [a.id, inSlots[order[i]].id]));
  const out = moved(cfg, from);
  return { ...out, research: { ...out.research!, slots: Object.fromEntries(from) } };
}

/** The setup as it was set up, before its slots were shuffled (R-I9): what "Run again" opens. */
export function unshuffledSlots(cfg: RunConfig): RunConfig {
  const r = cfg.research;
  if (!r?.slots) return cfg;
  // Slot x got the model of slot slots[x]: that slot gets it back.
  const back = new Map(Object.entries(r.slots).map(([x, y]) => [y as AgentId, x as AgentId]));
  const out = moved(cfg, back);
  const { slots: _made, ...rest } = out.research!;
  return { ...out, research: rest };
}
