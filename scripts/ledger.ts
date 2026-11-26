import fs from 'node:fs';
import path from 'node:path';

export const DAILY_CAP_USD = 3;
const EPS = 1e-9;

type Ledger = Record<string, number>;

function read(file: string): Ledger {
  if (!fs.existsSync(file)) return {};
  const data: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));   // a damaged file throws: never treat it as zero spend
  if (typeof data !== 'object' || data === null || Array.isArray(data)) throw new Error(`The paid ledger ${file} is not an object.`);
  return data as Ledger;
}

/** ok means what was already spent today (UTC) plus this run's limit stays within the daily cap. */
export function checkBudget(file: string, dateUtc: string, limitUsd: number, capUsd = DAILY_CAP_USD): { ok: boolean; spentToday: number } {
  const spentToday = read(file)[dateUtc] ?? 0;
  return { ok: spentToday + limitUsd <= capUsd + EPS, spentToday };
}

export function addSpend(file: string, dateUtc: string, usd: number): void {
  const ledger = read(file);
  ledger[dateUtc] = (ledger[dateUtc] ?? 0) + usd;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(ledger, null, 2));
}

/** Returns a function that adds the current cost to the ledger the first time it is called, and does nothing after. */
export function spendRecorder(file: string, dateUtc: string, currentUsd: () => number): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    addSpend(file, dateUtc, currentUsd());
  };
}

/** Records the spend first (in its own try), then stops; a throwing stop never loses the spend. */
export async function recordThenStop(record: () => void, stop: () => Promise<void> | void): Promise<void> {
  try { record(); } catch (e) { console.error('Could not record the spend in the paid ledger:', e instanceof Error ? e.message : String(e)); }
  await stop();
}
