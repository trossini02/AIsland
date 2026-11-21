import { execSync } from 'node:child_process';

const git = (cmd: string): string => execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/**
 * The bundled config electron-vite writes beside electron.vite.config.ts while it loads it, and deletes after
 * (`${fileName}.${Date.now()}-${random hex}.mjs`): it is there whenever this runs, so it is never a change of the checkout.
 */
const CONFIG_TEMP = /^\?\? electron\.vite\.config\.[cm]?[jt]s\.\d+-[0-9a-f]+\.mjs$/;

/**
 * The git commit a build is made from (Line A1), for electron.vite.config.ts to bake into the app: the commit's hash, with
 * "-dirty" when the checkout had uncommitted changes, or "unknown" when git can't say (no git, not a checkout).
 */
export function buildCommit(run: (cmd: string) => string = git): string {
  try {
    const sha = run('git rev-parse HEAD').trim();
    if (!sha) return 'unknown';
    const changes = run('git status --porcelain').split(/\r?\n/).filter((l) => l.trim() !== '' && !CONFIG_TEMP.test(l));
    return changes.length > 0 ? `${sha}-dirty` : sha;
  } catch {
    return 'unknown';
  }
}
