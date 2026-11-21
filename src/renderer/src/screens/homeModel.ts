import type { LiveState } from '../../../shared/live';

/**
 * The open run after a live push (review M1): the run that pushed while it runs or is paused; none once that run has stopped
 * or finished, so its row gets Rename and Delete without waiting for the list to be read again.
 */
export function activeAfter(active: string | null, push: Pick<LiveState, 'runId' | 'status'>): string | null {
  if (push.status === 'running' || push.status === 'paused') return push.runId;
  return active === push.runId ? null : active;
}

/** A control character the app refuses in a name: line breaks, tabs and the rest (as stripControlChars counts them). */
const isControl = (c: string): boolean => {
  const n = c.charCodeAt(0);
  return n < 32 || n === 127 || n === 0x85 || n === 0x2028 || n === 0x2029;
};

/**
 * A run name as typed or pasted into Rename (review M4): a tab or a line break (or a run of them) becomes one space, so a
 * pasted name never meets "Names can't contain line breaks.".
 */
export function typedName(s: string): string {
  let out = '';
  let gap = false;
  for (const c of s) {
    if (isControl(c)) { gap = true; continue; }
    if (gap) out += ' ';
    gap = false;
    out += c;
  }
  return gap ? `${out} ` : out;
}
