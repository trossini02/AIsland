/**
 * The one cleaning of untrusted words (review M4): what the owner writes (messages, prayers' words, interview questions)
 * and what agents name. Pure, so the main process, the sim and the renderer share it.
 */

const isControl = (c: string): boolean => {
  const n = c.charCodeAt(0);
  return n < 32 || n === 127 || n === 0x85 || n === 0x2028 || n === 0x2029;
};

/** Text with its control characters (line breaks included) removed. */
export const stripControlChars = (s: string): string => [...s].filter((c) => !isControl(c)).join('');

/** Untrusted text on one line: every whitespace run (newlines too) becomes one space. */
export const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Untrusted words on one line, with no control characters: whitespace runs (line breaks too) become one space first, so
 * dropping the other control characters joins no words.
 */
export const cleanLine = (raw: string): string => oneLine(stripControlChars(oneLine(raw)));

/** Untrusted words, uncut: `cleanLine`, then double quotes become single ones, so the words can be quoted to anyone. */
export const tidyText = (raw: string): string => cleanLine(raw).replace(/"/g, "'");

/** Untrusted words as they may be quoted: tidied (`tidyText`), then cut to `maxChars` characters and trimmed. */
export function cleanText(raw: string, maxChars: number): string {
  return [...tidyText(raw)].slice(0, maxChars).join('').trimEnd();
}

/** `text` cut to `max` characters with "…" after, when longer: counted by character, so an emoji is never split. */
export function cutWithDots(text: string, max: number): string {
  const chars = [...text];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
}

/**
 * A length of island time in plain words, to the minute ("45 s", "12 min", "1 h 12 min"): the report's, and the run's own
 * lines' ("Goal reached: … (1 h 12 min into this life).", Task 8.0i).
 */
export function formatSpan(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const min = Math.round(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}
