import { describe, expect, it } from 'vitest';
import { releaseContext, watchContextRestore } from './glContext';

describe('the 3D view’s drawing context (renderer M8, M10)', () => {
  const renderer = () => {
    const calls: string[] = [];
    return { calls, r: { dispose: () => calls.push('dispose'), forceContextLoss: () => calls.push('lose') } };
  };

  it('gives its context back when its canvas has left the page, so each visit or replay leaves none behind', () => {
    const { calls, r } = renderer();
    releaseContext(r, { isConnected: false });
    expect(calls).toEqual(['dispose', 'lose']);
  });

  it('keeps it while the canvas is still on the page, for the next view on that same canvas', () => {
    const { calls, r } = renderer();
    releaseContext(r, { isConnected: true });
    expect(calls).toEqual(['dispose']);
  });

  it('asks for the shadows again when a lost context comes back (a graphics driver reset), until it stops listening', () => {
    const canvas = new EventTarget();
    let asked = 0;
    const stop = watchContextRestore(canvas, () => { asked++; });
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(asked).toBe(1);
    stop();
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(asked).toBe(1);
  });
});
