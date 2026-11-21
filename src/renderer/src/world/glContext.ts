/** The part of three's renderer these read. */
interface ContextOwner { dispose(): void; forceContextLoss(): void }

/**
 * A view's end (renderer M8): its renderer is let go, and its WebGL context with it once the canvas has left the page (a
 * screen or replay closed), so none is left behind until the browser tidies up. A canvas still on the page may carry the
 * next view (React keeps the element), whose context must stay.
 */
export function releaseContext(renderer: ContextOwner, canvas: { readonly isConnected: boolean }): void {
  renderer.dispose();
  if (!canvas.isConnected) renderer.forceContextLoss();
}

/**
 * Calls `restored` each time the canvas's lost WebGL context comes back (renderer M10: after a graphics driver reset,
 * three rebuilds its textures, and the view's shadows, drawn only when asked, must be asked for). Returns the call that
 * stops listening.
 */
export function watchContextRestore(canvas: EventTarget, restored: () => void): () => void {
  const fn = (): void => restored();
  canvas.addEventListener('webglcontextrestored', fn);
  return () => canvas.removeEventListener('webglcontextrestored', fn);
}
