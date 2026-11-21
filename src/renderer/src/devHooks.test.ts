import { describe, expect, it } from 'vitest';
import { dropHooks } from './devHooks';

describe('dev hooks of a closed 3D view (renderer M9)', () => {
  it('are removed when they still point at the view that closed', () => {
    const view = {};
    const hook: Record<string, unknown> = { __aislandWorldView: view, __aislandWorldReady: true, __aislandFps: 60, other: 1 };
    dropHooks(hook, '__aislandWorldView', view, ['__aislandWorldReady', '__aislandFps']);
    expect(hook).toEqual({ other: 1 });
  });

  it('are left alone when a newer view has taken them over', () => {
    const hook: Record<string, unknown> = { __aislandWorldView: { newer: true }, __aislandWorldReady: true };
    dropHooks(hook, '__aislandWorldView', {}, ['__aislandWorldReady']);
    expect(hook).toEqual({ __aislandWorldView: { newer: true }, __aislandWorldReady: true });
  });
});
