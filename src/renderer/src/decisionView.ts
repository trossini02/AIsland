import type { AnswerFormat } from '../../shared/agentTypes';
import type { DecisionView } from '../../run/inspect';
import { PRICE_UNKNOWN } from './format';

const count = (n: number): string => Math.max(0, Math.round(n)).toLocaleString('en-US');

/** A decision's cost to the cent's hundredth, since one decision costs fractions of a cent; a real cost never reads as nothing. */
function cost(usd: number): string {
  if (usd <= 0) return '$0.00';
  if (usd < 0.0001) return 'under $0.0001';
  return usd < 1 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

/**
 * The inspector's footer: "1,000 tokens read (800 reused) · 100 written · 20 thinking · $0.0012 · 3.4 s · 2 tries". The input
 * a provider reports holds the cached part, and the output holds the thinking (as the OpenAI-style providers count it),
 * so each part is shown once.
 */
export function usageLine(v: Pick<DecisionView, 'usage' | 'costUsd' | 'latencyMs' | 'attempts'> & { costUnknown?: boolean }): string {
  const { inputTokens, cachedInputTokens, outputTokens, reasoningTokens } = v.usage;
  const thinking = Math.max(0, reasoningTokens);
  return [
    // Plain words (audit P2-18): what the model read, with the part it had read before and could reuse, then what it wrote.
    `${count(Math.max(inputTokens, cachedInputTokens))} tokens read (${count(cachedInputTokens)} reused)`,
    `${count(outputTokens - Math.min(thinking, outputTokens))} written`,
    `${count(thinking)} thinking`,
    // Final review C1, Ruling KM: never $0.00 for a cost not counted; the part that is known stays in sight.
    v.costUnknown ? (v.costUsd > 0 ? `${cost(v.costUsd)} + ${PRICE_UNKNOWN}` : PRICE_UNKNOWN) : cost(v.costUsd),
    `${(Math.max(0, v.latencyMs) / 1000).toFixed(1)} s`,
    `${v.attempts} ${v.attempts === 1 ? 'try' : 'tries'}`,
  ].join(' · ');
}

/**
 * An action's arguments as the inspector's "Read as" shows them: the JSON given, or the text as the model wrote it when it
 * held no object (Ruling LN), and a plain note when the call was refused for it or for names written outside its args
 * (Ruling LS).
 */
export function actionArgs(a: DecisionView['actions'][number]): { code: string | null; note: string | null } {
  const given = Object.keys(a.args).length > 0 ? JSON.stringify(a.args) : null;
  if (a.outsideArgs?.length) return { code: given, note: `${a.outsideArgs.join(', ')} written outside its args, so it was refused` };
  if (a.argsText !== undefined) return { code: a.argsText, note: 'not a JSON object, so it was refused' };
  return { code: given, note: given === null ? 'no arguments' : null };
}

/** Repaired / skipped replies per 100 decisions, one decimal each ("2.0 / 5.0"); "none" when there were no decisions. */
export function per100Text(p: { repaired: number; skipped: number } | null): string {
  return p === null ? 'none' : `${p.repaired.toFixed(1)} / ${p.skipped.toFixed(1)}`;
}

const FORMAT_WORDS: Record<AnswerFormat, string> = {
  schema: 'Held to the answer form',
  json: 'JSON only, without the answer form (the model refused it)',
  none: 'Plain text, without the answer form (the model refused it)',
};

/** How the reply was held to the answer form, in plain words; "No reply came" when the model never answered. */
export const formatWords = (format: AnswerFormat | null): string => (format === null ? 'No reply came' : FORMAT_WORDS[format]);

/**
 * The rest of what the model got with this turn's observation (AgentMind.decide), which the log doesn't keep again: from
 * rules version 4 (Task 4.6) its earlier turns, each in its short form; before, its recent turns whole, the first of each
 * stretch starting with its notebook as it was then. In a later life (Task 4.7) its earlier turns are this life's, the
 * first of which began with its notebook from past lives (or the news that it was empty) until the oldest were dropped;
 * on that life's first answered turn that opening came just before the observation.
 */
export function alsoShown(v: Pick<DecisionView, 'shortHistory' | 'newLife'>): string {
  if (!v.shortHistory) return 'The model also had its own recent turns, and its notebook as it was when they began.';
  const turns = 'each kept short: where it was, what it heard, its results and events.';
  if (!v.newLife) return `The model also had its own earlier turns, ${turns}`;
  const opening = v.newLife.opening === 'notebook' ? 'its notebook from past lives' : 'the news that its notebook was empty';
  if (v.newLife.first) return `This turn began a new life: the model had no earlier turns, and ${opening} came just before this observation.`;
  return `The model also had its own earlier turns of this life, ${turns} The first of them began with ${opening}, unless the oldest turns had been dropped by then.`;
}
