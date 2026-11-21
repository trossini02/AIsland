import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultAppearance, randomAppearance } from '../shared/appearance';
import type { AgentConfig } from '../shared/config';
import type { RunEvent } from '../shared/events';
import { Rng } from '../sim/rng';
import { BASELINE_PROMPTS, BASELINE_RUN, baselineDemoRun, baselineSetups, promptHashes, type AgentChange } from './offPins';

// Ruling IU (Task 8.0c): an agent's looks live only in its config and the renderer. They never reach the sim, the events,
// the prompts or the observations. The pins are the hashes Task 8.0h took for its own off-switch (offPins.ts, shared with
// smarter-off.test.ts), checked again on 163e8fa before any of the looks code: with looks unset (a run saved before them)
// and with looks the slot defaults never give, every agent gets exactly the prompt, schema and observations it got before.

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-looks-off-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

/** The agent with no looks at all, as a config saved before Task 8.0c reads. */
const unset: AgentChange = (a) => { const copy: Partial<AgentConfig> = { ...a }; delete copy.appearance; return copy as AgentConfig; };
/** A look of its own for each slot: random, from a seed per slot, never its slot default (checked below). */
const ownLook = (slot: number) => randomAppearance(new Rng(1000 + slot));
const dressed: AgentChange = (a, slot) => ({ ...a, appearance: ownLook(slot) });

/**
 * A log as the sim made it: the setup in `run_started` without the looks (the setup is the one place they are kept), and a
 * decision's wall-clock latency left out (real time, not the island's).
 */
function simOnly(events: RunEvent[]): unknown[] {
  return events.map((e) => {
    if (e.type === 'run_started') return { ...e, config: { ...e.config, agents: e.config.agents.map((a) => unset(a, 0)) } };
    if (e.type === 'decision') return { ...e, latencyMs: 0 };
    return e;
  });
}

describe('looks never reach the sim, the prompts or the observations (Ruling IU)', () => {
  it('the own looks used here are none of the slot defaults (review minor 7)', () => {
    for (const slot of [0, 1, 2]) expect(ownLook(slot), String(slot)).not.toEqual(defaultAppearance(slot));
  });

  it('gives every agent exactly the system prompt and decision schema it had before, with looks unset or its own', () => {
    expect(promptHashes(baselineSetups(unset))).toEqual(BASELINE_PROMPTS);
    expect(promptHashes(baselineSetups(dressed))).toEqual(BASELINE_PROMPTS);
  });

  it('the same Demo run with two different looks: the same observations and messages as before, and the very same events', { timeout: 120_000 }, async () => {
    const a = await baselineDemoRun(path.join(root, 'unset'), unset);
    const b = await baselineDemoRun(path.join(root, 'dressed'), dressed);
    expect(a.pins).toEqual(BASELINE_RUN);
    expect(b.pins).toEqual(BASELINE_RUN);
    expect(b.events.length).toBe(a.events.length);
    expect(simOnly(b.events)).toEqual(simOnly(a.events));
    // The setup is kept as it was given: looks and all.
    const started = b.events.find((e): e is Extract<RunEvent, { type: 'run_started' }> => e.type === 'run_started')!;
    expect(started.config.agents.map((g) => g.appearance)).toEqual([ownLook(0), ownLook(1)]);
  });
});
