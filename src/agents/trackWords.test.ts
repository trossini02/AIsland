import { describe, expect, it } from 'vitest';
import { allOnConfig } from '../run/promptSize';
import { agentTools } from '../run/toolsFile';
import { baselineSetups } from '../run/offPins';
import type { RunConfig, WorldConfig } from '../shared/config';
import { toolsFor } from '../sim/tools';
import { executeCall } from '../sim/tools/registry';
import { makeRig } from '../sim/tools/testkit';
import { World } from '../sim/world';
import { generateWorld } from '../sim/worldgen';
import { systemPromptFor, toolManualLines } from './prompt';

// Task TR (Ruling PF): a run on a version-3 island, which has no running track, is told of none: not in its tool lines
// (build, smash), its place list, check_map or anywhere else in its prompt. A run on an older island keeps its words.

const TRACK = /\btrack\b/i;
const withVersion = (run: RunConfig, worldgenVersion: number): RunConfig => ({ ...run, world: { ...run.world, worldgenVersion } });
/** The offPins setups (Full, Classic, Big police) and the all-on Big run, on the given world version. */
const setups = (worldgenVersion: number): RunConfig[] =>
  [...baselineSetups(), allOnConfig()].map((r) => withVersion(r, worldgenVersion));

describe('the running track in what agents are told (Task TR)', () => {
  it('a version-3 run names no track in any prompt, tool line or tools.json entry', () => {
    for (const run of setups(3)) {
      for (const a of run.agents) {
        const tools = toolsFor(run, a.id);
        const at = `${run.world.island} ${a.id}`;
        expect(systemPromptFor(run, a, tools), at).not.toMatch(TRACK);
        for (const line of toolManualLines(tools)) expect(line, at).not.toMatch(TRACK);
        for (const t of agentTools(tools, run.askMood).tools) expect(t.description, `${at} ${t.name}`).not.toMatch(TRACK);
      }
    }
  });

  it('check_map on a version-3 Full or Big island lists no running track', { timeout: 60_000 }, () => {
    for (const run of setups(3).filter((r) => r.world.island !== 'classic')) {
      const cfg: WorldConfig = run.world;
      const rig = makeRig(new World(cfg, generateWorld(cfg), 3600));
      const r = executeCall(rig.ctx, { tool: 'check_map', args: {} }, toolsFor(run, 'agent-1'));
      expect(r.ok).toBe(true);
      expect(r.message).toContain('Places:');
      expect(r.message, cfg.island).not.toMatch(TRACK);
    }
  });

  it("a version-1 or -2 run's build and smash lines keep their running-track words, as its prompts had them", () => {
    for (const version of [1, 2]) {
      const run = withVersion(allOnConfig(), version);
      const lines = Object.fromEntries(toolManualLines(toolsFor(run, 'agent-1')).map((l) => [l.slice(0, l.indexOf('(')), l]));
      expect(lines.build).toContain(" The block is yours. Not on the running track, in someone else's home or above 20 m.");
      expect(lines.smash).toContain(' Not trees, rocks, the ground or the running track. One thing per turn.');
    }
  });

  it("a version-3 run's build and smash lines say the rest of what they said", () => {
    const lines = Object.fromEntries(toolManualLines(toolsFor(withVersion(allOnConfig(), 3), 'agent-1')).map((l) => [l.slice(0, l.indexOf('(')), l]));
    expect(lines.build).toMatch(/ The block is yours\. Not in someone else's home or above 20 m\.$/);
    expect(lines.smash).toMatch(/ Not trees, rocks or the ground\. One thing per turn\.$/);
  });
});
