/** Pure model facts that the renderer may use too (no SDK import here). */
const baseId = (model: string): string => model.replace(/-\d{4}-\d{2}-\d{2}$/, '');

/** GPT-6 and later (review I2): reasoning models whose API refuses effort "none"; their lowest effort is "low". */
const LATER_GPT = /^gpt-([6-9]|\d{2,})/;

/** o-series, gpt-5 and later models think before answering; the others take no reasoning setting. */
export function isOpenAIReasoningModel(model: string): boolean {
  return (/^(o\d|gpt-5)/.test(model) || LATER_GPT.test(model)) && !/-chat/.test(model);
}

/**
 * True for models that cannot switch thinking off: the o-series, -pro models and GPT-6 and later run at their lowest level
 * ('low') instead.
 */
export function openaiThinkingCannotBeOff(model: string): boolean {
  return /^o\d/.test(model) || /^gpt-5.*-pro/.test(model) || (LATER_GPT.test(model) && !/-chat/.test(model));
}

/** The reasoning_effort to send, or null when the model takes none. */
export function openaiReasoningEffort(model: string, level: 'off' | 'low' | 'medium'): 'none' | 'minimal' | 'low' | 'medium' | null {
  if (!isOpenAIReasoningModel(model)) return null;
  if (level !== 'off') return level;
  if (openaiThinkingCannotBeOff(model)) return 'low'; // the o-series rejects 'minimal'
  return /^gpt-5\.\d/.test(baseId(model)) ? 'none' : 'minimal'; // gpt-5.1 and later reject 'minimal'; gpt-5 takes it
}
