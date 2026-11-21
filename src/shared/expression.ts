import type { Mood } from './agentTypes';
import type { LiveAgent } from './live';

/**
 * The faces an agent's head can show (spec §14.3, Task 8.0d). They come only from the agent's own latest mood report or its
 * body's state, never from anything seen from outside (Global Constraints, Ruling FC). The renderer's alone: a face never
 * reaches the sim, the prompts or the observations.
 */
export type Expression = 'neutral' | 'content' | 'happy' | 'excited' | 'calm' | 'sad' | 'upset' | 'angry' | 'scared' | 'surprised'
  | 'tired' | 'bored' | 'in_love' | 'asleep' | 'dizzy' | 'dead' | 'sick';

/** Every face, in the order the faces grid shows them. */
export const EXPRESSIONS: readonly Expression[] = [
  'neutral', 'content', 'happy', 'excited', 'calm', 'sad', 'upset', 'angry', 'scared', 'surprised', 'tired', 'bored', 'in_love',
  'asleep', 'dizzy', 'dead', 'sick',
];

/** Each face as the live card's icon names it (its text alternative, Ruling IW). */
export const EXPRESSION_NAMES: Record<Expression, string> = {
  neutral: 'Neutral', content: 'Content', happy: 'Happy', excited: 'Excited', calm: 'Calm', sad: 'Sad', upset: 'Upset', angry: 'Angry',
  scared: 'Scared', surprised: 'Surprised', tired: 'Tired', bored: 'Bored', in_love: 'In love', asleep: 'Asleep', dizzy: 'Dizzy',
  dead: 'Dead', sick: 'Sick',
};

/** The mood words that pick a face, by the face: the spec's ten word faces, each with a few plain synonyms. */
const WORDS: [Expression, string[]][] = [
  ['happy', ['happy', 'glad', 'joyful', 'joyous', 'cheerful', 'delighted', 'pleased', 'merry', 'jolly', 'upbeat']],
  ['excited', ['excited', 'thrilled', 'ecstatic', 'elated', 'enthusiastic', 'exhilarated', 'overjoyed', 'euphoric']],
  ['calm', ['calm', 'peaceful', 'relaxed', 'serene', 'tranquil', 'mellow', 'at ease', 'composed']],
  ['sad', ['sad', 'unhappy', 'sorrowful', 'gloomy', 'melancholy', 'melancholic', 'miserable', 'heartbroken', 'depressed', 'dejected', 'downcast', 'lonely', 'disappointed', 'glum', 'despondent']],
  ['angry', ['angry', 'furious', 'annoyed', 'irritated', 'mad', 'enraged', 'livid', 'irate', 'cross', 'frustrated', 'resentful', 'outraged', 'grumpy', 'indignant']],
  ['scared', ['scared', 'afraid', 'frightened', 'fearful', 'terrified', 'panicked', 'alarmed', 'petrified']],
  ['surprised', ['surprised', 'astonished', 'amazed', 'shocked', 'startled', 'astounded', 'dumbfounded']],
  ['tired', ['tired', 'sleepy', 'exhausted', 'weary', 'drowsy', 'fatigued', 'worn out', 'drained']],
  ['bored', ['bored', 'uninterested', 'listless', 'apathetic', 'indifferent']],
  ['in_love', ['in love', 'smitten', 'infatuated', 'lovestruck', 'love struck']],
];

/**
 * The fixed list (Ruling FC): a whole mood word, lower case, and the face it picks. Content, upset and neutral come only
 * from the numbers; the body's faces only from its state.
 */
export const MOOD_WORDS: Readonly<Record<string, Expression>> = Object.freeze(
  Object.fromEntries(WORDS.flatMap(([face, words]) => words.map((w) => [w, face]))),
);

/**
 * The agent's word as the list is looked up by: lower case, trimmed of what is round it (spaces, a full stop, quotes), and
 * a hyphen or several spaces inside read as one space ("In-love!" is "in love"). The whole word must match.
 */
const asListed = (word: string): string => word.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '').replace(/[\s_-]+/g, ' ');

/** The body's state a face can show, which wins over any mood: dead, then down (knocked down), then asleep, then sick. */
export interface FaceBody { alive: boolean; asleep: boolean; down: boolean; sick: boolean }

/**
 * The face for an agent (spec §14.3, Ruling FC). The body first: dead, then down (dizzy), then asleep, then sick. Then its
 * own mood word, if the word is on MOOD_WORDS. Then its own numbers: pleasant 4 or more with strength 4 or more is excited,
 * 2 or more happy, 1 or more content, -2 or less sad (-3 or less with strength 4 or more upset), and between them neutral; a
 * number between the whole ones falls in the band below it (1.5 is content, -1.5 neutral). No mood (mood off, or none yet)
 * is neutral.
 */
export function expressionOf(body: FaceBody, mood: Mood | null): Expression {
  if (!body.alive) return 'dead';
  if (body.down) return 'dizzy';
  if (body.asleep) return 'asleep';
  if (body.sick) return 'sick';
  if (mood === null) return 'neutral';
  const word = asListed(mood.word);
  if (Object.hasOwn(MOOD_WORDS, word)) return MOOD_WORDS[word];        // the word is free text: never a key of Object's own
  const { pleasant: p, strength: s } = mood;
  if (!Number.isFinite(p) || !Number.isFinite(s)) return 'neutral';
  if (p >= 4 && s >= 4) return 'excited';
  if (p >= 2) return 'happy';
  if (p >= 1) return 'content';
  if (p <= -3 && s >= 4) return 'upset';
  if (p <= -2) return 'sad';
  return 'neutral';
}

/**
 * The face of an agent as its live card has it (Ruling IW): its own latest mood report, its body's state and whether it is
 * sick (only with vitals on, as the sim knows sickness only then).
 */
export function liveExpression(a: Pick<LiveAgent, 'alive' | 'state' | 'mood' | 'extra'>): Expression {
  return expressionOf(
    { alive: a.alive && a.state !== 'dead', asleep: a.state === 'asleep', down: a.state === 'knocked_down', sick: a.extra.sick === 1 },
    a.mood,
  );
}
