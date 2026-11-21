import { describe, expect, it } from 'vitest';
import { buildCommit } from './buildCommit';

/** Line A1: the git commit a build is made from, baked into the app; "unknown" when git can't say. */
describe('buildCommit', () => {
  it('is the checked-out commit', () => {
    expect(buildCommit((cmd) => (cmd.startsWith('git rev-parse') ? 'abc123\n' : ''))).toBe('abc123');
  });
  it('says when the build had uncommitted changes', () => {
    expect(buildCommit((cmd) => (cmd.startsWith('git rev-parse') ? 'abc123\n' : ' M src/x.ts\n'))).toBe('abc123-dirty');
  });
  // electron-vite writes its bundled config beside electron.vite.config.ts while it loads it (and deletes it after), so
  // every build saw that one untracked file and said "-dirty" even from a clean checkout.
  it('ignores the config file electron-vite writes while it loads it, and nothing else', () => {
    const temp = '?? electron.vite.config.ts.1763712345678-9f3c2a1b4d.mjs\n';
    expect(buildCommit((cmd) => (cmd.startsWith('git rev-parse') ? 'abc123\n' : temp))).toBe('abc123');
    expect(buildCommit((cmd) => (cmd.startsWith('git rev-parse') ? 'abc123\n' : `${temp} M src/x.ts\n`))).toBe('abc123-dirty');
    expect(buildCommit((cmd) => (cmd.startsWith('git rev-parse') ? 'abc123\n' : '?? src/new.ts\n'))).toBe('abc123-dirty');
    expect(buildCommit((cmd) => (cmd.startsWith('git rev-parse') ? 'abc123\n' : '?? src/electron.vite.config.ts.1-a.mjs\n'))).toBe('abc123-dirty');
  });
  it('is "unknown" outside a git checkout', () => {
    expect(buildCommit(() => { throw new Error('not a git repository'); })).toBe('unknown');
  });
});
