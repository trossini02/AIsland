import type { Decision, Mood, ToolCall } from '../shared/agentTypes';
import { MAX_ACTIONS } from '../sim/actionQueue';
import type { ParamSpec, ToolDef } from '../sim/tools/registry';

export type { Decision, Mood, ToolCall };

export const MAX_THOUGHT = 600;

/**
 * The reply's free-text field as the model sees it. Claude models get "plan": asked for a "thought" every turn, Haiku 5.5
 * on the Anthropic API was refused with reasoning_extraction on 60-90% of turns once its history grew (2026-11-25, the
 * police study); renaming the field let 15 of 15 refused requests through. Every other model keeps "thought". The
 * decision keeps it as `thought` either way.
 */
export const noteKey = (model: string): 'thought' | 'plan' => (/claude/i.test(model) ? 'plan' : 'thought');
const MAX_MOOD_WORD = 30;

/**
 * One tool's args as the app checks them (validateArgs): its own params, typed from their ParamSpecs, the required ones
 * required, no others. tools.json records it beside each tool; the answer itself carries args as JSON text (Ruling LN).
 */
export function toolArgsSchema(t: ToolDef): Record<string, unknown> {
  return objectSchema(t.params);
}

/** A closed object of these params (a tool's args, or one item of a list param), its required ones required. */
function objectSchema(params: Record<string, ParamSpec>): Record<string, unknown> {
  const properties: Record<string, Record<string, unknown>> = {};
  for (const [name, spec] of Object.entries(params)) properties[name] = paramSchema(spec);
  const required = Object.entries(params).filter(([, s]) => s.required).map(([n]) => n);
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false };
}

/** One param's schema: a list (Task 8.0h) holds closed objects of its `items`. */
function paramSchema(spec: ParamSpec): Record<string, unknown> {
  if (spec.type === 'array') {
    return { type: 'array', description: spec.description, ...(spec.maxItems ? { maxItems: spec.maxItems } : {}), items: objectSchema(spec.items ?? {}) };
  }
  return { type: spec.type, description: spec.description, ...(spec.enum ? { enum: [...spec.enum] } : {}) };
}

/**
 * The answer's schema (Ruling LN): plain JSON Schema (no $ref, no oneOf) that OpenRouter's json_schema format, Anthropic's
 * and Ollama's accept, the same for every model, and small whatever the tools: Anthropic allows 24 optional params and
 * 16 unions per request, and refuses a grammar too big to compile. Each action is one of this call's tool names and its
 * args as JSON text (an object with no listed properties could only come back as {}). parseDecision reads the text and
 * validateArgs checks it; anything wrong is that action's result line, never a default.
 */
export function decisionSchema(tools: ToolDef[], askMood: boolean, note: 'thought' | 'plan' = 'thought'): Record<string, unknown> {
  const properties: Record<string, unknown> = {
    [note]: { type: 'string' },
    actions: {
      type: 'array',
      maxItems: MAX_ACTIONS,
      items: {
        type: 'object',
        properties: { tool: { type: 'string', enum: tools.map((t) => t.name) }, args: { type: 'string' } },
        required: ['tool', 'args'],
        additionalProperties: false,
      },
    },
  };
  const required = [note, 'actions'];
  if (askMood) {
    properties.mood = {
      type: 'object',
      properties: {
        word: { type: 'string' },
        pleasant: { type: 'integer', minimum: -5, maximum: 5 },
        strength: { type: 'integer', minimum: 1, maximum: 5 },
      },
      required: ['word', 'pleasant', 'strength'],
    };
    required.splice(1, 0, 'mood');
  }
  return { type: 'object', properties, required };
}

export type ParseResult = { ok: true; decision: Decision; warnings: string[] } | { ok: false; error: string };

/** The first balanced {...} in the text (string-aware), or null. */
function firstObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function clampInt(v: unknown, lo: number, hi: number): number | null {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}

function parseMood(v: unknown): Mood | null {
  if (!isRecord(v) || typeof v.word !== 'string') return null;
  const word = v.word.trim().slice(0, MAX_MOOD_WORD);
  const pleasant = clampInt(v.pleasant, -5, 5);
  const strength = clampInt(v.strength, 1, 5);
  if (word === '' || pleasant === null || strength === null) return null;
  return { word, pleasant, strength };
}

/**
 * The first JSON object in a model's reply, once any thinking and code fences are taken out, or why there is none. The
 * one way a reply is read, for decisions and for the interview (Task 8.0f).
 */
export function readJsonObject(raw: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'No JSON object found.' };
  const text = raw.replace(/<think>[\s\S]*?(<\/think>|$)/gi, '').replace(/```(?:json)?/gi, '');
  const body = firstObject(text);
  if (body === null) return { ok: false, error: 'No JSON object found.' };
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (e) {
    return { ok: false, error: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (!isRecord(value)) return { ok: false, error: 'No JSON object found.' };
  return { ok: true, value };
}

/**
 * An action's args as given (Ruling LN): the schema asks for JSON text ("{\"text\":\"hi\"}"), read as the object it holds;
 * an object is taken as it is (a model held to no schema may write one). Missing, null or blank args are no args. Anything
 * else is kept as written, so the call is refused saying so, never run with {}. The same for every model.
 */
function argsOf(given: unknown): { args: Record<string, unknown>; text?: string } {
  if (given === undefined || given === null || (typeof given === 'string' && given.trim() === '')) return { args: {} };
  if (isRecord(given)) return { args: given };
  if (typeof given !== 'string') return { args: {}, text: JSON.stringify(given) };
  try {
    const value: unknown = JSON.parse(given);
    if (isRecord(value)) return { args: value };
  } catch {
    // not JSON: kept as written
  }
  return { args: {}, text: given };
}

/** The keys an action may have (Ruling LS): its tool's name and its args, each under any of their names. */
const ACTION_KEYS = new Set(['tool', 'name', 'args', 'arguments', 'input', 'parameters']);

export function parseDecision(raw: string, askMood: boolean): ParseResult {
  const read = readJsonObject(raw);
  if (!read.ok) return read;
  const value = read.value;

  const warnings: string[] = [];
  const rawActions = value.actions ?? [];
  if (!Array.isArray(rawActions)) return { ok: false, error: 'actions must be a list.' };
  if (rawActions.length > MAX_ACTIONS) warnings.push(`Only the first ${MAX_ACTIONS} actions were used.`);
  const actions: ToolCall[] = [];
  for (const a of rawActions.slice(0, MAX_ACTIONS)) {
    if (!isRecord(a)) {
      warnings.push('An action was not an object and was ignored.');
      continue;
    }
    const tool = a.tool ?? a.name;
    if (typeof tool !== 'string') {
      warnings.push('An action had no tool name and was ignored.');
      continue;
    }
    const { args, text } = argsOf(a.args ?? a.arguments ?? a.input ?? a.parameters);
    const call: ToolCall = { tool, args };
    if (text !== undefined) call.argsText = text;
    const outside = Object.keys(a).filter((k) => !ACTION_KEYS.has(k));      // params written beside args (Ruling LS)
    if (outside.length > 0) call.outsideArgs = outside;
    actions.push(call);
  }

  const note = typeof value.thought === 'string' ? value.thought : value.plan;
  const thought = typeof note === 'string' ? note.slice(0, MAX_THOUGHT) : '';
  let mood: Mood | null = null;
  if (askMood) {
    mood = parseMood(value.mood);
    if (mood === null) warnings.push('No usable mood given.');
  }
  return { ok: true, decision: { thought, mood, actions }, warnings };
}
