/**
 * The keywords Anthropic's structured outputs refuse (documented limits: no numerical or string constraints, no array
 * constraints beyond minItems 0 or 1). The app enforces what they say on its own: MAX_ACTIONS in actionQueue.accept, the
 * mood ranges in parseDecision, numeric argument ranges in checkParam, and each other list's length where it is read
 * (plan_day, the interview, thinking back).
 */
const DROPPED = new Set([
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems', 'uniqueItems',
]);
/** Keywords whose value is one schema, a list of schemas, or a map of names to schemas. */
const ONE = new Set(['items', 'not', 'contains']);
const LIST = new Set(['anyOf', 'allOf', 'oneOf', 'prefixItems']);
const MAP = new Set(['properties', '$defs', 'definitions', 'patternProperties']);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function clean(node: unknown): unknown {
  if (!isRecord(node)) return structuredClone(node);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (DROPPED.has(k)) continue;
    if (ONE.has(k)) out[k] = Array.isArray(v) ? v.map(clean) : clean(v);
    else if (LIST.has(k) && Array.isArray(v)) out[k] = v.map(clean);
    else if (MAP.has(k) && isRecord(v)) out[k] = Object.fromEntries(Object.entries(v).map(([name, s]) => [name, clean(s)]));
    // Anything else (const, enum, required, description, type...) is a value, copied as it is.
    else out[k] = structuredClone(v);
  }
  const type = node.type;
  if (type === 'object' || (Array.isArray(type) && type.includes('object')) || 'properties' in node) out.additionalProperties = false;
  return out;
}

/**
 * The answer schema in the form Anthropic accepts, for its own API and for anthropic/ models on OpenRouter (transport
 * only: every model is asked for the same answer). A deep copy, walked by the schema's structure (a property named
 * "maximum" is a name, not a keyword), without the keywords above, and with every object closed (additionalProperties
 * false, which Anthropic requires).
 */
export function anthropicSchema(schema: Record<string, unknown>): Record<string, unknown> {
  return clean(schema) as Record<string, unknown>;
}
