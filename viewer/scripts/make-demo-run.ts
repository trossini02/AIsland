/**
 * Records a stand-in demo run for the web viewer with the app's own scripted Demo models: no env file, no network, no
 * cost. It is only a placeholder until a real run is recorded; then pack that one instead (npm run viewer:pack).
 *
 *   npx tsx viewer/scripts/make-demo-run.ts <runs-folder> [island-hours]
 *
 * Prints the new run's folder.
 */
import fs from 'node:fs';
import path from 'node:path';
import { FakeProvider } from '../../src/agents/providers/fake';
import { FastDriver } from '../../src/run/controller';
import { RunManager } from '../../src/main/runs';
import { DEFAULT_SETTINGS } from '../../src/shared/ipc';
import { defaultAgent, defaultRunConfig, fullWorld, type RunConfig } from '../../src/shared/config';

const [root, hoursArg] = process.argv.slice(2);
if (!root) { console.error('Usage: tsx viewer/scripts/make-demo-run.ts <runs-folder> [island-hours]'); process.exit(1); }
const hours = Number(hoursArg ?? 3);
fs.mkdirSync(root, { recursive: true });

const MODELS = ['fake-society', 'fake-market', 'fake-builder', 'fake-villager'] as const;
const base = defaultRunConfig(fullWorld(7));
const cfg: RunConfig = {
  ...base,
  name: 'Demo island (scripted stand-in agents)',
  agents: MODELS.map((m, i) => defaultAgent(i as 0 | 1 | 2 | 3, 'fake', m)),
  spendingLimitUsd: null,
};

const m = new RunManager({
  root, keys: { get: () => null }, settings: () => DEFAULT_SETTINGS, push: () => {},
  driverFactory: () => new FastDriver(), providerFactory: () => new FakeProvider(), allowFake: true,
});
const r = m.start(cfg);
if (!r.ok || !r.runId) { console.error('Could not start:', r.errors); process.exit(1); }
const id = r.runId;
const until = hours * 3600;
for (;;) {
  await new Promise((res) => setTimeout(res, 200));
  const s = m.sync(id);
  if (s.meta.status !== 'running' || s.live.simSeconds >= until) break;
}
m.stop(id);
// The memory check's answers come from the same Demo models; wait until the run is no longer being interviewed.
for (let i = 0; i < 600 && m.report(id).interviewOngoing === true; i++) await new Promise((res) => setTimeout(res, 200));
await m.stopAll();
console.log(path.join(root, id));
