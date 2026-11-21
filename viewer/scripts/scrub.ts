/**
 * Scrubs what a packed run must never carry to a public page: local paths with a user's name in them, e-mail addresses and
 * anything shaped like an API key. Works on JSON text, where a backslash is written twice.
 */
import os from 'node:os';

const KEY = /\b(?:sk-(?:ant-|or-|proj-)?[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|gh[pousr]_[A-Za-z0-9]{30,})/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
/** A path separator as JSON text holds it: two backslashes, one, or a slash. */
const SEP = String.raw`(?:\\\\|\\|/)`;
/** C:\Users\name (any drive, any separator), and /Users/name, /home/name too */
const WIN_HOME = new RegExp(String.raw`[A-Za-z]:${SEP}(?:Users|Documents and Settings)${SEP}[^\\/"\s]+`, 'gi');
const NIX_HOME = /\/(?:Users|home)\/[^/"\s]+/g;
/** What a scrubbed home folder reads, as JSON text (C:\\Users\\you). */
const WIN_HOME_SCRUBBED = String.raw`C:\\Users\\you`;

function userNames(): string[] {
  const names = new Set<string>();
  try { names.add(os.userInfo().username); } catch { /* no user name: nothing to look for */ }
  for (const v of [process.env.USERNAME, process.env.USER]) if (v) names.add(v);
  return [...names].filter((n) => n.length >= 3);
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (n: string, flags: string): RegExp => new RegExp(String.raw`\b${escapeRe(n)}\b`, flags);

export function scrubText(text: string): string {
  let out = text
    .replace(KEY, '[key removed]')
    .replace(EMAIL, 'someone@example.com')
    .replace(WIN_HOME, () => WIN_HOME_SCRUBBED)
    .replace(NIX_HOME, '/home/you');
  for (const n of userNames()) out = out.replace(word(n, 'gi'), 'you');
  return out;
}

/** What is still there that shouldn't be, by kind; empty when the text is clean. */
export function findLeaks(text: string): string[] {
  const found: string[] = [];
  if (new RegExp(KEY.source).test(text)) found.push('an API key');
  if (/[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/.test(text)) found.push('an e-mail address');
  if (new RegExp(String.raw`[A-Za-z]:${SEP}Users${SEP}(?![\\/]*you\b)`, 'i').test(text) || /\/(?:Users|home)\/(?!you\b)/.test(text)) found.push('a local path');
  for (const n of userNames()) if (word(n, 'i').test(text)) found.push('the user name');
  return found;
}
