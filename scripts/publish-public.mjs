// Mirrors the public part of this repository into a separate git repository (the public AIsland repo).
//
//   npm run publish:public                 dry run (the default): prints what would be added, changed and deleted
//   npm run publish:public -- --apply      writes the mirror, runs the secret check on it, and commits
//   npm run publish:public -- --push       the same, then pushes main, but only if the mirror has a remote named origin
//   ... -- --target=<folder>               mirror somewhere else (default: a folder named AIsland-public next to this repo)
//
// What is copied: files tracked by git at HEAD (so nothing git-ignored, and nothing uncommitted) that match
// scripts/public-allowlist.txt and not the DENY list below. Files in the mirror that are no longer allowed are deleted.
// Before writing, and again on the written folder, scripts/check-public.mjs looks for keys and personal data; any hit
// aborts. The mirror's commit message is the subject line of the source commit.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { printResult, scanFiles, scanFolder } from './check-public.mjs';

const PUBLIC_NAME = 'trossini02';
const PUBLIC_EMAIL = '270395391+trossini02@users.noreply.github.com';

/** Never published, whatever the allowlist says. */
const DENY = [
  'docs/superpowers/', '.superpowers/', 'documents/', '.impeccable/', 'test-results/', 'out/', 'dist/', 'node_modules/',
  'DESIGN.md', 'PRODUCT.md', 'INSPIRATIONS.md', 'CLAUDE.md',
];
const isEnv = (p) => /(^|\/)\.env(\..*)?$/.test(p);
const denied = (p) => isEnv(p) || p.includes('/.superpowers/') || DENY.some((d) => (d.endsWith('/') ? p.startsWith(d) : p === d));

const args = process.argv.slice(2);
const push = args.includes('--push');
const apply = push || args.includes('--apply');
const here = path.dirname(fileURLToPath(import.meta.url));

const git = (cwd, gitArgs, opts = {}) => execFileSync('git', gitArgs, { cwd, encoding: 'utf8', maxBuffer: 1 << 30, ...opts });
const root = git(here, ['rev-parse', '--show-toplevel']).trim();
const targetArg = args.find((a) => a.startsWith('--target='));
const target = path.resolve(targetArg ? targetArg.slice('--target='.length) : path.join(root, '..', 'AIsland-public'));

function fail(msg) {
  console.error(`publish-public: ${msg}`);
  process.exit(1);
}

if (path.resolve(target) === path.resolve(root)) fail('the target is this repository itself.');

// --- 1. The allowlist ---
const allow = fs.readFileSync(path.join(here, 'public-allowlist.txt'), 'utf8')
  .split(/\r?\n/)
  .map((l) => l.replace(/\s+#.*$/, '').trim())
  .filter((l) => l && !l.startsWith('#'));
const allowed = (p) => allow.some((a) => (a.endsWith('/') ? p.startsWith(a) : p === a));

// --- 2. What HEAD tracks, filtered ---
const tree = git(root, ['ls-tree', '-r', '-z', 'HEAD'])
  .split('\0')
  .filter(Boolean)
  .map((line) => {
    const [meta, file] = line.split('\t');
    const [mode, type, sha] = meta.split(' ');
    return { mode, type, sha, file };
  })
  .filter((e) => e.type === 'blob' && e.mode !== '120000' && allowed(e.file) && !denied(e.file));

// Belt and braces: a tracked file that matches .gitignore (force-added) is left out too.
const ignoredOut = spawnSync('git', ['check-ignore', '--no-index', '--stdin', '-z'], {
  cwd: root, input: tree.map((e) => e.file).join('\0'), encoding: 'utf8', maxBuffer: 1 << 30,
}).stdout ?? '';
const ignored = new Set(ignoredOut.split('\0').filter(Boolean));
const files = tree.filter((e) => !ignored.has(e.file));
if (ignored.size) console.log(`publish-public: left out ${ignored.size} tracked file(s) that .gitignore matches: ${[...ignored].join(', ')}`);

// --- 3. Their contents at HEAD, in one git process ---
function readBlobs(shas) {
  const out = execFileSync('git', ['cat-file', '--batch'], { cwd: root, input: shas.join('\n') + '\n', maxBuffer: 1 << 30 });
  const blobs = [];
  let pos = 0;
  for (const sha of shas) {
    const nl = out.indexOf(10, pos);
    const header = out.subarray(pos, nl).toString('utf8');
    const [gotSha, type, sizeStr] = header.split(' ');
    if (gotSha !== sha || type !== 'blob') fail(`unexpected git cat-file output for ${sha}: ${header}`);
    const size = Number(sizeStr);
    blobs.push(out.subarray(nl + 1, nl + 1 + size));
    pos = nl + 1 + size + 1;                       // the content is followed by a newline
  }
  return blobs;
}
const blobs = readBlobs(files.map((e) => e.sha));
const next = new Map(files.map((e, i) => [e.file, blobs[i]]));

// --- 4. The secret check on what is about to be published ---
const pre = scanFiles(next.entries());
if (pre.hits.length) {
  printResult(pre);
  fail('the secret / personal-data check found something in the files to publish. Nothing was written.');
}

// --- 5. What changes in the mirror ---
const mirrorIsRepo = fs.existsSync(path.join(target, '.git'));
let existing = [];
if (mirrorIsRepo) {
  const tracked = git(target, ['ls-files', '-z', '--cached']).split('\0').filter(Boolean);
  const untracked = fs.existsSync(path.join(target, '.gitignore'))
    ? git(target, ['ls-files', '-z', '--others', '--exclude-standard']).split('\0').filter(Boolean)
    : [];
  existing = [...new Set([...tracked, ...untracked])];
}
const added = [];
const changed = [];
for (const [file, buf] of next) {
  const abs = path.join(target, file);
  if (!fs.existsSync(abs)) added.push(file);
  else if (!fs.readFileSync(abs).equals(buf)) changed.push(file);
}
const deleted = existing.filter((f) => !next.has(f));

const subject = git(root, ['log', '-1', '--format=%s']).trim();
const sourceSha = git(root, ['rev-parse', '--short', 'HEAD']).trim();
const show = (label, list) => {
  console.log(`${label}: ${list.length}`);
  for (const f of list.slice(0, 50)) console.log(`  ${f}`);
  if (list.length > 50) console.log(`  ... and ${list.length - 50} more`);
};
console.log(`publish-public: ${next.size} public files from ${sourceSha} ("${subject}") -> ${target}`);
if (pre.allowed.length) console.log(`publish-public: ${pre.allowed.length} fake test key(s) allowed on purpose.`);
if (git(root, ['status', '--porcelain']).trim()) console.log('publish-public: note, this checkout has uncommitted changes; only what HEAD holds is published.');
show('Added', added);
show('Changed', changed);
show('Deleted', deleted);

if (!apply) {
  console.log('Dry run: nothing was written. Use --apply to write and commit, or --push to also push.');
  process.exit(0);
}

// --- 6. Write the mirror ---
fs.mkdirSync(target, { recursive: true });
if (!mirrorIsRepo) {
  git(target, ['init', '-b', 'main']);
  console.log(`publish-public: made a new git repository in ${target}`);
}
git(target, ['config', 'user.name', PUBLIC_NAME]);
git(target, ['config', 'user.email', PUBLIC_EMAIL]);
git(target, ['config', 'core.autocrlf', 'false']);   // a byte-exact mirror of the source's blobs

for (const file of deleted) {
  const abs = path.join(target, file);
  fs.rmSync(abs, { force: true });
  // remove folders left empty, up to the mirror's root
  for (let dir = path.dirname(abs); dir.startsWith(target) && dir !== target; dir = path.dirname(dir)) {
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    else break;
  }
}
for (const file of [...added, ...changed]) {
  const abs = path.join(target, file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, next.get(file));
}

// --- 7. The check again, on the folder as it now is ---
const post = scanFolder(target);
printResult(post);
if (post.hits.length) fail('the secret / personal-data check found something in the mirror folder. Nothing was committed; fix it and run again.');

git(target, ['add', '-A']);
const staged = spawnSync('git', ['diff', '--cached', '--quiet'], { cwd: target });
if (staged.status === 0) {
  console.log('publish-public: the mirror was already up to date; nothing to commit.');
} else {
  git(target, ['commit', '-q', '-F', '-'], { input: `${subject}\n` });
  console.log(`publish-public: committed "${subject}" in the mirror.`);
}

// --- 8. Push, only when asked and only to an existing origin ---
if (push) {
  const remote = spawnSync('git', ['remote', 'get-url', 'origin'], { cwd: target, encoding: 'utf8' });
  if (remote.status !== 0) {
    console.log('publish-public: the mirror has no remote named origin yet, so nothing was pushed.');
  } else {
    git(target, ['push', 'origin', 'main'], { stdio: 'inherit' });
    console.log('publish-public: pushed main to origin.');
  }
}
