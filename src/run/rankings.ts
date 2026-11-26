import fs from 'node:fs';
import path from 'node:path';
import type { BlindRanking } from '../shared/behaviour';
import type { AgentId } from '../shared/config';
import { redactedError } from '../shared/redact';
import { renameRetrying } from './atomic';

/**
 * The owner's blind rankings (spec §15.2): one file in the runs folder, `{ rankings, revealed }`. `rankings` holds one
 * ranking per run; `revealed` lists the runs whose named answers the owner chose to see before ranking, which ends their
 * blind ranking (Ruling JG). It is the owner's own input and can't be rebuilt from the events, so a file that can't be
 * read is never written over: it is logged and kept aside first (review M3).
 */
export const RANKINGS_FILE = 'rankings.json';

interface Saved { rankings: BlindRanking[]; revealed: string[] }

const isRanking = (v: unknown): v is BlindRanking => {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  return typeof r.runId === 'string' && Array.isArray(r.order) && r.order.every((id) => typeof id === 'string');
};

/** The file as saved, and whether any of it could not be read (then logged; whatever could be read is kept). */
function readFile(root: string): { saved: Saved; damaged: boolean } {
  const none: Saved = { rankings: [], revealed: [] };
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(root, RANKINGS_FILE), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { saved: none, damaged: false };   // none yet
    console.error('The blind rankings could not be read:', redactedError(e));
    return { saved: none, damaged: true };
  }
  try {
    const v = JSON.parse(raw) as { rankings?: unknown; revealed?: unknown } | null;
    const rankings = Array.isArray(v?.rankings) ? v.rankings : null;
    const revealed = v?.revealed === undefined ? [] : Array.isArray(v.revealed) ? v.revealed : null;
    const good = (rankings ?? []).filter(isRanking).map((r) => ({ runId: r.runId, order: [...r.order] as AgentId[] }));
    const shown = (revealed ?? []).filter((id): id is string => typeof id === 'string');
    const damaged = rankings === null || revealed === null || good.length !== rankings.length || shown.length !== revealed.length;
    if (damaged) console.error('The blind rankings could not be read:', 'some entries are damaged');
    return { saved: { rankings: good, revealed: shown }, damaged };
  } catch (e) {
    console.error('The blind rankings could not be read:', redactedError(e));
    return { saved: none, damaged: true };
  }
}

/**
 * Writes the file whole, then renames it into place. A damaged file is first kept aside as rankings.damaged-<time>.json
 * and that is logged, so nothing the owner ranked is lost without a trace.
 */
function writeFile(root: string, saved: Saved, damaged: boolean): void {
  const file = path.join(root, RANKINGS_FILE);
  fs.mkdirSync(root, { recursive: true });
  if (damaged && fs.existsSync(file)) {
    const kept = `rankings.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    fs.renameSync(file, path.join(root, kept));
    console.error('The damaged blind rankings were kept as:', kept);
  }
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(saved, null, 2), 'utf8');
  renameRetrying(`${file}.tmp`, file);
}

/** Every saved ranking; none when there is no file or it can't be read (logged). */
export function readRankings(root: string): BlindRanking[] {
  return readFile(root).saved.rankings;
}

/** One run's saved ranking and whether its named answers were shown before it was ranked (Ruling JG). */
export function blindStateOf(root: string, runId: string): { order: AgentId[] | null; revealed: boolean } {
  const { saved } = readFile(root);
  return { order: saved.rankings.find((r) => r.runId === runId)?.order ?? null, revealed: saved.revealed.includes(runId) };
}

/** Saves a run's ranking, replacing the one it had (Ruling IH). */
export function saveRanking(root: string, ranking: BlindRanking): void {
  const { saved, damaged } = readFile(root);
  const rankings = [...saved.rankings.filter((r) => r.runId !== ranking.runId), { runId: ranking.runId, order: [...ranking.order] }];
  writeFile(root, { ...saved, rankings }, damaged);
}

/** Records that the owner saw a run's named answers before ranking it: its blind ranking is over (Ruling JG). */
export function saveRevealed(root: string, runId: string): void {
  const { saved, damaged } = readFile(root);
  if (saved.revealed.includes(runId)) return;
  writeFile(root, { ...saved, revealed: [...saved.revealed, runId] }, damaged);
}
