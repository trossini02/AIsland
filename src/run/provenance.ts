import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_VERSION, GIT_COMMIT } from '../shared/buildInfo';
import { RUN_FORMAT_VERSION } from '../shared/events';
import type { RunConfig } from '../shared/config';
import { samplingFor, samplingPlan, type SamplingNote, type SamplingPlan, type SamplingSettings } from '../shared/sampling';
import { decisionTokens } from '../agents/budget';
import { effectiveThinking } from '../shared/thinking';
import { writeFileAtomic } from './atomic';

/** Where a run was made and run (Line A1), beside its meta. Written whole at each change. */
export const PROVENANCE_FILE = 'provenance.json';

/** The app, the computer and the runtime a run ran on. */
export interface Environment {
  app: { name: 'AIsland'; version: string; commit: string };
  system: { platform: string; release: string; arch: string };
  runtime: { node: string; electron: string | null; chrome: string | null };
}

/**
 * A run's provenance (Line A1). `formatVersion`, `createdAt` (wall clock, ISO 8601 UTC), `worldSeed` and the environment
 * it was made on, once; then one session each time it starts or resumes, with the environment it ran on then, so a run
 * resumed by a newer app says so.
 */
export interface Provenance extends Environment {
  formatVersion: number; createdAt: string; worldSeed: number;
  /** The run seed (review I4): the order of turns, chance and the slot shuffle; the island seed when the setup set none. */
  runSeed?: number;
  sessions: ({ kind: 'start' | 'resume'; at: string } & Environment)[];
  /**
   * Each agent's sampling as the run was made (R-C1), by its id: what was asked, what its decisions send, each setting not
   * sent or not vouched for and why, and the reply limit its decisions send. Absent in runs made before it.
   */
  sampling?: Record<string, AgentSampling>;
}

/** One agent's sampling plan as its run was made (R-C1). A setting a provider refuses later is noted on its calls. */
export interface AgentSampling {
  asked: SamplingSettings; sent: SamplingPlan['send']; notes: SamplingNote[]; maxOutputTokens: number;
  /** Each setting its provider refused during the run (review I3): which, as asked, the provider's words, and when (run time). */
  refused?: { setting: SamplingNote['setting']; asked: number | string; reason: string; t: number }[];
}

/** Every agent's sampling plan for this setup, by the app's rules now (R-C1). */
export function samplingRecords(cfg: RunConfig): Record<string, AgentSampling> {
  return Object.fromEntries(cfg.agents.map((a) => {
    const asked = samplingFor(cfg, a.id);
    const plan = samplingPlan(a.provider, a.model, cfg.thinking, asked);
    return [a.id, { asked, sent: plan.send, notes: plan.notes, maxOutputTokens: decisionTokens(effectiveThinking(a.provider, a.model, cfg.thinking), asked.maxReplyTokens) }];
  }));
}

/** The app, the computer and the runtime this process is. */
export function environment(): Environment {
  return {
    app: { name: 'AIsland', version: APP_VERSION, commit: GIT_COMMIT },
    system: { platform: process.platform, release: os.release(), arch: process.arch },
    runtime: { node: process.versions.node, electron: process.versions.electron ?? null, chrome: process.versions.chrome ?? null },
  };
}

/** A new run's provenance, with no session yet. */
export function freshProvenance(createdAt: Date, worldSeed: number, sampling?: Record<string, AgentSampling>, runSeed?: number): Provenance {
  return {
    formatVersion: RUN_FORMAT_VERSION, createdAt: createdAt.toISOString(), worldSeed, ...(runSeed !== undefined ? { runSeed } : {}),
    ...environment(), sessions: [], ...(sampling ? { sampling } : {}),
  };
}

/** The run folder's provenance, or null (a run from before Line A1, or a damaged file). */
export function readProvenance(dir: string): Provenance | null {
  try {
    const v = JSON.parse(fs.readFileSync(path.join(dir, PROVENANCE_FILE), 'utf8')) as Provenance;
    return v && typeof v === 'object' && typeof v.formatVersion === 'number' && Array.isArray(v.sessions) ? v : null;
  } catch {
    return null;
  }
}

export function writeProvenance(dir: string, p: Provenance): void {
  writeFileAtomic(path.join(dir, PROVENANCE_FILE), JSON.stringify(p, null, 2), { durable: true });
}
