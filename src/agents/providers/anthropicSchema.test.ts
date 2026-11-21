import { describe, expect, it } from 'vitest';
import { decisionSchema } from '../decision';
import { interviewSchema } from '../interview';
import { thinkBackSchema } from '../thinkBack';
import { ALL_TOOLS } from '../../sim/tools/index';
import { anthropicSchema } from './anthropicSchema';

const DROPPED = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems', 'uniqueItems'];

/** Every schema node of `s`, found by the schema's structure (a property named like a keyword is a name, not a keyword). */
function nodes(s: unknown): Record<string, unknown>[] {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return [];
  const n = s as Record<string, unknown>;
  const out = [n];
  for (const v of Object.values((n.properties as Record<string, unknown>) ?? {})) out.push(...nodes(v));
  if (Array.isArray(n.items)) for (const v of n.items) out.push(...nodes(v));
  else out.push(...nodes(n.items));
  for (const k of ['anyOf', 'allOf', 'oneOf']) if (Array.isArray(n[k])) for (const v of n[k] as unknown[]) out.push(...nodes(v));
  return out;
}
const isObjectNode = (n: Record<string, unknown>): boolean => n.type === 'object';

describe('anthropicSchema', () => {
  it('cleans the decision schema to what Anthropic accepts', () => {
    const s = anthropicSchema(decisionSchema(ALL_TOOLS, true));
    const all = nodes(s);
    for (const n of all) for (const k of DROPPED) expect(n, `a node still has ${k}`).not.toHaveProperty(k);
    const objects = all.filter(isObjectNode);
    expect(objects).toHaveLength(3);                                     // the answer, its mood and one action (Ruling LN)
    for (const n of objects) expect(n.additionalProperties).toBe(false);
    const actions = (s.properties as any).actions;
    expect(actions.items.properties.tool.enum).toEqual(ALL_TOOLS.map((t) => t.name));
  });

  it('keeps everything else as it was: names, consts, enums, required lists and descriptions', () => {
    const before = decisionSchema(ALL_TOOLS, true);
    const after = anthropicSchema(before) as any;
    const b = before as any;
    expect(after.required).toEqual(b.required);
    expect(after.properties.mood.required).toEqual(['word', 'pleasant', 'strength']);
    expect(after.properties.mood.properties.pleasant).toEqual({ type: 'integer' });
    expect(after.properties.actions.items.properties).toEqual({ tool: { type: 'string', enum: ALL_TOOLS.map((t) => t.name) }, args: { type: 'string' } });
    // Apart from the dropped keywords and the closed objects, the two are the same.
    const strip = (x: unknown): unknown => JSON.parse(JSON.stringify(x, (k, v) => (DROPPED.includes(k) || k === 'additionalProperties' ? undefined : v)));
    expect(strip(after)).toEqual(strip(before));
  });

  it('is a copy: the schema it was given is unchanged', () => {
    const before = decisionSchema(ALL_TOOLS, true);
    const copy = JSON.parse(JSON.stringify(before));
    const after = anthropicSchema(before) as any;
    expect(before).toEqual(copy);
    after.properties.actions.items.properties.tool.enum.length = 0;
    expect(before).toEqual(copy);
  });

  it('drops a keyword only where it is a keyword, never a property that has its name', () => {
    const s = anthropicSchema({
      type: 'object',
      properties: {
        maximum: { type: 'integer', maximum: 9 },
        maxItems: { type: 'string', enum: ['minimum', 'maxLength'], maxLength: 4 },
        uniqueItems: { const: 'minItems' },
      },
      required: ['maximum', 'maxItems'],
    }) as any;
    expect(s).toEqual({
      type: 'object',
      properties: { maximum: { type: 'integer' }, maxItems: { type: 'string', enum: ['minimum', 'maxLength'] }, uniqueItems: { const: 'minItems' } },
      required: ['maximum', 'maxItems'],
      additionalProperties: false,
    });
  });

  it('closes every object, open ones included, through items, anyOf, allOf, oneOf and $defs', () => {
    const s = anthropicSchema({
      type: 'object',
      additionalProperties: true,
      properties: {
        list: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'object', properties: { a: { type: 'number', multipleOf: 2 } } } },
        either: { anyOf: [{ type: 'object', properties: {} }, { type: 'string', minLength: 1 }] },
        both: { allOf: [{ type: 'object', properties: { b: { type: 'integer', exclusiveMinimum: 0, exclusiveMaximum: 3 } } }] },
        one: { oneOf: [{ type: 'object', properties: {} }] },
      },
      $defs: { thing: { type: 'object', properties: { c: { type: 'string', maxLength: 2 } } } },
    }) as any;
    expect(s.additionalProperties).toBe(false);
    expect(s.properties.list).toEqual({ type: 'array', items: { type: 'object', properties: { a: { type: 'number' } }, additionalProperties: false } });
    expect(s.properties.either.anyOf).toEqual([{ type: 'object', properties: {}, additionalProperties: false }, { type: 'string' }]);
    expect(s.properties.both.allOf[0]).toEqual({ type: 'object', properties: { b: { type: 'integer' } }, additionalProperties: false });
    expect(s.properties.one.oneOf[0].additionalProperties).toBe(false);
    expect(s.$defs.thing).toEqual({ type: 'object', properties: { c: { type: 'string' } }, additionalProperties: false });
  });

  it("keeps the decision schema with every tool there is within Anthropic's documented limits (Ruling LN)", () => {
    // Documented per request (platform.claude.com, structured outputs, "Schema complexity limits"): at most 24 optional
    // parameters (each property not in its object's `required`) and 16 parameters with union types (`anyOf` or a list of
    // types), across all strict schemas; the compiled grammar has internal size limits too, so the schema is kept small.
    const s = anthropicSchema(decisionSchema(ALL_TOOLS, true));
    const all = nodes(s);
    const optional = all.reduce((n, x) => {
      const req = new Set((x.required as string[] | undefined) ?? []);
      return n + Object.keys((x.properties as Record<string, unknown>) ?? {}).filter((k) => !req.has(k)).length;
    }, 0);
    const unions = all.filter((x) => Array.isArray(x.anyOf) || Array.isArray(x.type)).length;
    expect(optional).toBeLessThanOrEqual(24);
    expect(unions).toBeLessThanOrEqual(16);
    expect(JSON.stringify(s).length).toBeLessThan(4000);
  });

  it('cleans the other answer forms too (the interview and thinking back)', () => {
    for (const schema of [thinkBackSchema(), interviewSchema([{ id: 'q3', text: 'Where?', form: 'places', hint: '' }])]) {
      const all = nodes(anthropicSchema(schema));
      for (const n of all) for (const k of DROPPED) expect(n).not.toHaveProperty(k);
      for (const n of all.filter(isObjectNode)) expect(n.additionalProperties).toBe(false);
    }
  });
});
