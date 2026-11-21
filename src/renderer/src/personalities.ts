import { CLASSIC_SOUL } from '../../shared/config';

/**
 * Ready-made personalities (Task 4.11, Ruling LI P13): "About you" texts the setup's "Ready-made" select fills an agent's
 * personal prompt with. Renderer only, with no config field of its own: the run gets the prompt's words, as if the owner had
 * typed them. None names a tool (Ruling GB). Each leans one way (warm, a maker, a dreamer…) by the owner's choice for one
 * agent; the shared prompt every agent gets still pushes none (Ruling JO).
 */
export interface Personality { id: string; label: string; text: string }

export const PERSONALITIES: readonly Personality[] = [
  { id: 'curious', label: 'Curious', text: 'You are curious and restless. You like exploring, trying things out and finding out how things work.' },
  { id: 'warm', label: 'Warm', text: 'You are warm and easy to talk to. You enjoy company, and you like sharing what you have.' },
  { id: 'maker', label: 'Maker', text: 'You are practical and patient. You like making and building things, and doing them well.' },
  { id: 'dreamer', label: 'Dreamer', text: 'You are dreamy and imaginative. You notice beauty, and you like making things that are nice to look at or listen to.' },
  { id: 'trader', label: 'Trader', text: 'You are shrewd and ambitious. You like a good deal, and you like to have more than you need.' },
  { id: 'loner', label: 'Loner', text: 'You are quiet and independent. You like your own space, and you are slow to trust others.' },
];

/** The ready-made personality whose text the prompt is, or null: the select then shows "None (write your own)". */
export function personalityOf(prompt: string): Personality | null {
  return PERSONALITIES.find((p) => p.text === prompt) ?? null;
}

/** Words the owner wrote: a prompt with words that is neither a ready-made one nor the Classic soul (filled in, not written). */
export function ownWords(prompt: string): boolean {
  return prompt.trim() !== '' && prompt !== CLASSIC_SOUL && personalityOf(prompt) === null;
}

/**
 * The Undo a pick offers (as "Use for every agent" does): the owner's own `words` that a pick replaced, offered while the
 * prompt is still what the picks left (`picked`).
 */
export interface PickUndo { words: string; picked: string }

/**
 * Picking from the "Ready-made" select: a personality's id sets the prompt to its text; `null` ("None") empties a
 * ready-made prompt and leaves the owner's own words as they are. Own words a pick replaces come back with Undo; another pick
 * while that Undo is offered keeps those words to bring back. An Undo whose pick was since changed (typed over) is gone.
 */
export function pickPersonality(prompt: string, id: string | null, undo: PickUndo | null): { prompt: string; undo: PickUndo | null } {
  const chosen = id === null ? null : PERSONALITIES.find((p) => p.id === id) ?? null;
  const next = chosen ? chosen.text : ownWords(prompt) ? prompt : '';
  if (next === prompt) return { prompt, undo: undo && undo.picked === prompt ? undo : null };
  if (ownWords(prompt)) return { prompt: next, undo: { words: prompt, picked: next } };
  return { prompt: next, undo: undo && undo.picked === prompt ? { words: undo.words, picked: next } : null };
}
