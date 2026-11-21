// The secret and personal-data check for the public repository.
//
//   node scripts/check-public.mjs [folder]     scans a folder (default: the current one); exit 1 on any hit
//
// publish-public.mjs also imports scanFiles() and runs it on the files it is about to publish, before anything is written.
// It looks for API keys (OpenAI, OpenRouter, Anthropic, Bearer tokens, AWS, GitHub, Google, Slack, Stripe, private keys)
// and for the owner's personal data (Windows user name, home paths, personal email, surname). It never prints a secret:
// a hit shows the file, the line and the rule, and at most the first 4 characters of what matched.
// It never opens a .env file: finding one at all is a hit.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

/** Folders that are never part of the published tree (git-ignored build output, deps, git itself). */
const SKIP_DIRS = new Set(['.git', 'node_modules', 'out', 'dist', 'test-results', 'playwright-report', '.aisland-dev']);

/** Placeholder user names that may appear in example paths (C:/Users/you/..., file:///C:/Users/me/...). */
const PLACEHOLDER_USERS = new Set(['you', 'me', 'user', 'username', '<you>', '<user>', '<username>', '%username%', 'public', 'default', 'runneradmin', 'name', 'somebody', 'other']);

const KEY_RULES = [
  { rule: 'openai/openrouter/anthropic key (sk-)', re: /(?<![A-Za-z0-9_-])sk-(?:or-v1-|or-|ant-(?:api\d\d-)?|proj-)?[A-Za-z0-9_-]{16,}/g },
  { rule: 'bearer token', re: /Bearer\s+[A-Za-z0-9._~+/=-]{20,}/g },
  { rule: 'aws access key id', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { rule: 'aws secret key assignment', re: /aws_secret_access_key\s*[:=]\s*['"]?[A-Za-z0-9/+=]{30,}/gi },
  { rule: 'github token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b/g },
  { rule: 'google api key', re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { rule: 'slack token', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { rule: 'stripe live key', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}/g },
  { rule: 'private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
];

const PERSONAL_RULES = [
  { rule: 'personal email (gmail)', re: /@gmail\.com/gi },
  { rule: 'windows home path', re: /[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)([^\\/\s'"`),\]]+)/g, user: 1 },
  { rule: 'unix home path', re: /(?<![A-Za-z]:)\/(?:Users|home)\/([^/\s'"`),\]]+)/g, user: 1 },
];

/**
 * The owner's personal words (Windows user name, surname, personal email handle), kept here only as SHA-256 hashes of
 * the lower-cased word, with its length, so this public file doesn't publish them. Every stretch of that length inside
 * every word of a file is hashed and compared, so the words are found inside longer ones too ("SurnameName", "xNAME1").
 * The public GitHub handle (trossini02) is blanked out first, since it is meant to be public.
 */
const PERSONAL_TERMS = [                              // longest first, so a hit is named by the longest term
  { len: 11, hash: '7318500e0ccedf37d660fc83e3a674e0707e5c33d1bc73715955c7a965b5d851', rule: 'personal email handle' },
  { len: 7, hash: '74144be88f1a92ad1a0cec4c972b282e2f0c389bb8c5c1d967bbc34f2e78b27f', rule: 'surname' },
  { len: 5, hash: 'c43c9fbc8a283bcb706a2a48f6c5e562cd5df411de79fde10118039b48ef0f58', rule: 'windows user name' },
];
const PUBLIC_HANDLE = /trossini02/g;
const WORD = /[A-Za-z0-9]+(?:\.[A-Za-z0-9]+)*/g;
const wordRules = new Map();                          // lower-cased word -> rule or null, shared by every file
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/**
 * Fake keys that tests use on purpose (to prove keys are never written or shown). Allowed only inside test files
 * (*.test.ts, e2e/*.spec.ts), and only when their SHA-256 is in this list (so this file holds no key-shaped text
 * itself) or they carry an obvious fake marker. The four below are the patterned keys in callDetail.test.ts.
 */
const KNOWN_FAKE_HASHES = new Set([
  '886a3324cdea754f29c3b9b4341e8106e9f9b8edc274d4eaea3e4d0260e80c0b',
  '7fd12ac3af97dc786d3cc3b770aa1a442758e50382b434b92fb6d657e456ac23',
  '168be40c90c844bb6ff09f8a4985335de4849d758f83c5a1034c0ff67b3418c8',
  'da363c36e991a7ad5d99a41e209d99cbaefb5842813c2d0ed050681db10e3ab8',
]);
const FAKE_MARKER = /FAKE|SENTINEL|OWNKEY|EXAMPLE|DUMMY|test|secret|xxxxxx|abcdef|123456789/i;
const isTestFile = (file) => /\.test\.tsx?$/.test(file) || /^e2e\/.*\.spec\.ts$/.test(file);

const redact = (s) => `${s.slice(0, 4)}…(${s.length} chars)`;

/**
 * Scans [relativePath, Buffer] pairs. Returns { hits, allowed }: hits fail the check; allowed are fake keys in tests.
 * relativePath uses forward slashes.
 */
export function scanFiles(entries) {
  const hits = [];
  const allowed = [];
  for (const [rawFile, buf] of entries) {
    const file = rawFile.replace(/\\/g, '/');
    const base = path.posix.basename(file);
    if (base === '.env' || base.startsWith('.env.')) {
      hits.push({ file, line: 0, rule: '.env file present (not opened)' });
      continue;
    }
    const text = buf.toString('latin1');           // binaries too: a path or key can hide in image metadata
    const lineOf = (index) => text.slice(0, index).split('\n').length;
    for (const { rule, re } of KEY_RULES) {
      for (const m of text.matchAll(re)) {
        const value = m[0];
        if (isTestFile(file) && (KNOWN_FAKE_HASHES.has(sha256(value)) || FAKE_MARKER.test(value))) {
          allowed.push({ file, line: lineOf(m.index), rule });
          continue;
        }
        hits.push({ file, line: lineOf(m.index), rule, preview: redact(value) });
      }
    }
    for (const { rule, re, user } of PERSONAL_RULES) {
      for (const m of text.matchAll(re)) {
        if (user && PLACEHOLDER_USERS.has(m[user].toLowerCase())) continue;
        hits.push({ file, line: lineOf(m.index), rule });
      }
    }
    for (const m of text.matchAll(WORD)) {
      if (m[0].length < 5) continue;
      const word = m[0].toLowerCase();
      let rule = wordRules.get(word);
      if (rule === undefined) {
        rule = null;
        const w = word.replace(PUBLIC_HANDLE, '#'.repeat(10));
        for (const t of PERSONAL_TERMS) {
          for (let i = 0; i + t.len <= w.length && !rule; i++) if (sha256(w.slice(i, i + t.len)) === t.hash) rule = t.rule;
          if (rule) break;
        }
        wordRules.set(word, rule);
      }
      if (rule) hits.push({ file, line: lineOf(m.index), rule });
    }
  }
  return { hits, allowed };
}

/** Every file under root (relative, forward slashes), skipping SKIP_DIRS. Doesn't read anything. */
export function listFiles(root) {
  const out = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(path.join(dir, e.name));
      } else if (e.isFile()) {
        out.push(path.relative(root, path.join(dir, e.name)).replace(/\\/g, '/'));
      }
    }
  };
  walk(root);
  return out;
}

/** Scans a folder on disk. .env files are listed as hits by name and never read. */
export function scanFolder(root) {
  const entries = listFiles(root).map((f) => {
    const base = path.posix.basename(f);
    const isEnv = base === '.env' || base.startsWith('.env.');
    return [f, isEnv ? Buffer.alloc(0) : fs.readFileSync(path.join(root, f))];
  });
  return { files: entries.length, ...scanFiles(entries) };
}

export function printResult({ hits, allowed, files }) {
  if (files !== undefined) console.log(`check-public: scanned ${files} files.`);
  if (allowed.length) console.log(`check-public: ${allowed.length} fake key(s) inside test files allowed on purpose.`);
  for (const h of hits) console.log(`  HIT  ${h.file}:${h.line}  ${h.rule}${h.preview ? `  [${h.preview}]` : ''}`);
  console.log(hits.length ? `check-public: FAILED, ${hits.length} hit(s).` : 'check-public: clean.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(process.argv[2] ?? '.');
  const result = scanFolder(root);
  printResult(result);
  process.exit(result.hits.length ? 1 : 0);
}
