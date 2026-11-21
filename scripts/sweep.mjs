// The full island sweep: Full (laws only, and police runs with the police post) and Classic over 500 seeds each, Full
// with the market, onsen and port over 300, Big over 30 with and without them; and world versions 2 (Task 3.3) and 3 (Task
// TR: no running track) with 1, 4, 5, 7 and 10 houses on Full 60, Full police runs 60, Classic 150 and Big 30. Takes an
// hour or more; run it before a release.
import { spawnSync } from 'node:child_process';

const r = spawnSync('npx vitest run src/sim/worldgen/sweep.test.ts', {
  stdio: 'inherit', shell: true, env: { ...process.env, SWEEP: 'full' },
});
process.exit(r.status ?? 1);
