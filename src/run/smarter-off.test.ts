import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BASELINE_PROMPTS, BASELINE_RUN, baselineDemoRun, baselineSetups, promptHashes } from './offPins';

// Ruling IL (Task 8.0h): with Smarter agents off, every agent's prompt, schema and observation deep-equal what they were
// before the task, and a whole Demo run makes no extra call. The hashes were taken on 775e3eb, before any of its code; the
// setups, the run and the pins are shared with looks-off.test.ts (offPins.ts).

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'aisland-smarter-off-')); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

describe('Smarter agents off is the app as it was (Ruling IL)', () => {
  it('gives every agent exactly the system prompt and decision schema it had before', () => {
    expect(promptHashes(baselineSetups())).toEqual(BASELINE_PROMPTS);
  });

  it('a whole Demo run past island midnight: the same observations and messages, no plan_day, no YOU REMEMBER, no extra call', { timeout: 60_000 }, async () => {
    const { decisions, provider, pins } = await baselineDemoRun(root);
    expect(decisions.length).toBeGreaterThan(200);
    // No call but the decisions. (Stage 3 Task 3.2: on world version 2's island both agents are still busy with their last
    // turns' actions at the end, so the turn at 1,305 s is not asked; before, it was asked and not yet applied, one call more.
    // Task 3.5: with fewer far things in YOU SEE, Blue is free again at the end: its turn is asked and not yet applied.)
    expect(provider.calls).toHaveLength(decisions.length + 1);
    for (const d of decisions) expect(d.observation).not.toMatch(/YOU REMEMBER|\(your plan\)/);
    for (const x of provider.calls) expect(x.system).not.toContain('plan_day');
    expect(pins).toEqual(BASELINE_RUN);
  });
});
