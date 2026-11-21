/** The files `npm run viewer:pack` writes under viewer/public/demo/, which the viewer's stand-in API reads. */
import type { RunMeta } from '../../src/shared/events';
import type { DecisionView } from '../../src/run/inspect';
import type { ReplayData } from '../../src/shared/report';

/** A replay window without its base snapshot, which sits in snapshots/<baseT>.json (shared by the windows that start there). */
export type PackedReplay = Omit<ReplayData, 'base'> & { baseT: number };

/** One agent's decisions for the inspector, oldest first; each view names its system prompt by its index in `prompts`. */
export interface InspectFile { prompts: string[]; views: (Omit<DecisionView, 'systemPrompt'> & { systemPrompt: number })[] }

export interface DemoManifest {
  version: 1;
  runId: string;
  /** The run as the run list shows it. */
  meta: RunMeta;
  report: string;
  sync: string;
  /** Each highlight's replay window, by replayKey(t0, t1), to its file. */
  replays: Record<string, string>;
  /** The whole run, from its earliest save point; null when it has none. */
  full: { file: string; t0: number; t1: number } | null;
  /** Each agent's inspector file, by agent id. */
  inspect: Record<string, string>;
}

/** The key of a replay window, the same in the packer and the viewer. */
export const replayKey = (t0: number, t1: number): string => `${t0.toFixed(1)}_${t1.toFixed(1)}`;
