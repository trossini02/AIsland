import fs from 'node:fs';

/**
 * How long to wait before each new try of a rename Windows refused (review M1): about 0.6 s in all, as graceful-fs does.
 * Antivirus, the search indexer or OneDrive can hold a file for a moment; the write would otherwise be lost.
 */
export const RENAME_WAITS_MS = [10, 20, 40, 80, 160, 300];
/** The refusals worth another try: the file is held for a moment, or read-only for a moment. */
const HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);

/** Waits without giving way, as a rename here is synchronous. */
const sleepSync = (ms: number): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

/**
 * Renames `from` over `to` (a file or a folder), trying again a few times while Windows refuses it for a moment. The
 * export for analysis renames its finished folder with it (R-I12).
 */
export function renameRetrying(from: string, to: string, wait: (ms: number) => void = sleepSync): void {
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (i >= RENAME_WAITS_MS.length || !code || !HELD.has(code)) throw e;
      wait(RENAME_WAITS_MS[i]);
    }
  }
}

/**
 * Writes a whole file, all or nothing (Line A1): to `file.tmp` first, then renamed over `file`, so a crash or a full disk
 * mid-write leaves the old file as it was, never half of the new one. `durable` also flushes it to the disk before the
 * rename, for the writes a power cut must not lose. A rename Windows refuses for a moment is tried again (review M1).
 * A failed write removes its temp file and throws its own error. `wait` is for tests.
 */
export function writeFileAtomic(file: string, text: string, opts: { durable?: boolean; wait?: (ms: number) => void } = {}): void {
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', flush: opts.durable === true });
    renameRetrying(tmp, file, opts.wait ?? sleepSync);
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch (rm) {
      console.error('Removing a temp file failed:', tmp, rm instanceof Error ? rm.message : rm);   // the write's own error is the one to throw
    }
    throw e;
  }
}
