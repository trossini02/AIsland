import { describe, expect, it } from 'vitest';
import { stackTags } from './tagStack';

const tag = (id: string, x: number, y: number, w = 60, h = 20) => ({ id, x, y, w, h });

describe('stackTags', () => {
  it('leaves tags that do not touch where they are', () => {
    const out = stackTags([tag('agent-1', 100, 200), tag('agent-2', 300, 200), tag('agent-3', 100, 100)]);
    expect(Object.fromEntries(out)).toEqual({ 'agent-1': 200, 'agent-2': 200, 'agent-3': 100 });
  });

  it('stacks the tags of agents standing together, so every name can be read', () => {
    const out = stackTags([tag('agent-2', 105, 198), tag('agent-1', 100, 200), tag('agent-3', 98, 201)]);
    expect(out.get('agent-1')).toBe(200);                  // the first agent keeps its place
    expect(out.get('agent-2')).toBe(200 - 20 - 2);         // the next sits just above it
    expect(out.get('agent-3')).toBe(200 - 2 * (20 + 2));   // and the next above that
  });

  it('keeps the same order frame after frame, whoever is a pixel lower', () => {
    const a = stackTags([tag('agent-1', 100, 200), tag('agent-2', 102, 201)]);
    const b = stackTags([tag('agent-1', 100, 201), tag('agent-2', 102, 200)]);
    expect(a.get('agent-1')).toBe(200);
    expect(b.get('agent-1')).toBe(201);
    expect(a.get('agent-2')! < 200 && b.get('agent-2')! < 201).toBe(true);
  });

  it('a tall speech bubble pushes the tag above it higher', () => {
    const out = stackTags([tag('agent-1', 100, 200, 200, 80), tag('agent-2', 150, 190)]);
    expect(out.get('agent-2')).toBe(200 - 80 - 2);
  });
});
