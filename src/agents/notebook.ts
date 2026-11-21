import { tidyText } from '../shared/text';

export const NOTEBOOK_MAX = 6000;
/** The Thoughts page holds at most this many characters (Task 8.0h): the oldest thoughts go first. Apart from NOTEBOOK_MAX. */
export const THOUGHTS_MAX = 2000;
/** What heads the Thoughts page where the agent reads its notebook. */
export const THOUGHTS_HEAD = 'THOUGHTS (a private page of your notebook, from thinking back at night):';

export interface NotebookResult { ok: boolean; message: string }

/**
 * An agent's private notebook. Nothing outside its owner's prompt and the report ever reads it. With Smarter agents'
 * thinking back (Task 8.0h) it has a private Thoughts page too, which only thinking back writes: the agent's own writing
 * can't replace it, and it doesn't count towards NOTEBOOK_MAX.
 */
export class Notebook {
  text: string;
  /** The Thoughts page: one line per insight, oldest first. */
  thoughts: string[];

  constructor(text = '', thoughts: string[] = []) {
    this.text = text;
    this.thoughts = [...thoughts];
  }

  /** Adds lines to the Thoughts page, each on one line; the oldest go once it holds more than THOUGHTS_MAX characters. */
  addThoughts(lines: readonly string[]): void {
    this.thoughts.push(...lines.map(tidyText).filter((l) => l !== ''));                // the shared cleaner (review M4's rule)
    while (this.thoughts.length > 1 && this.thoughts.join('\n').length > THOUGHTS_MAX) this.thoughts.shift();
  }

  /** What the agent reads of its notebook: its text, then its Thoughts page when it has one. Without thoughts, just its text. */
  shown(): string {
    if (this.thoughts.length === 0) return this.text;
    return `${this.text || '(empty)'}\n\n${THOUGHTS_HEAD}\n${this.thoughts.map((l) => `- ${l}`).join('\n')}`;
  }

  append(entry: string): NotebookResult {
    if (!entry.trim()) return { ok: false, message: 'Write something first.' };
    return this.store(this.text ? `${this.text}\n${entry}` : entry);
  }

  replace(text: string): NotebookResult {
    if (!text.trim()) return { ok: false, message: 'Write something first.' };
    return this.store(text);
  }

  private store(next: string): NotebookResult {
    if (next.length > NOTEBOOK_MAX) {
      return { ok: false, message: `Your notebook is full (${NOTEBOOK_MAX} characters). Rewrite it shorter with mode "replace".` };
    }
    this.text = next;
    return { ok: true, message: `Written in your notebook (${next.length}/${NOTEBOOK_MAX} characters).` };
  }
}
