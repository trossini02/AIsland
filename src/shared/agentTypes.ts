export interface Mood { word: string; pleasant: number; strength: number }
/**
 * One action of a decision. `argsText` (Ruling LN): the args as the model wrote them when they held no JSON object; `args`
 * is then empty. `outsideArgs` (Ruling LS): the keys the model wrote on the action itself, beside its args (like "hours").
 * Either way the call is refused, saying so.
 */
export interface ToolCall { tool: string; args: Record<string, unknown>; argsText?: string; outsideArgs?: string[] }
export interface Decision { thought: string; mood: Mood | null; actions: ToolCall[] }
export interface Usage { inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningTokens: number }
export interface PricePerM { input: number; output: number; cacheRead: number | null; reasoning: number | null }
export interface ModelInfo { id: string; name: string; price: PricePerM | null; contextLength: number | null }
/** How a reply was held to the decision schema: enforced by it, plain JSON mode, or the prompt alone. */
export type AnswerFormat = 'schema' | 'json' | 'none';
