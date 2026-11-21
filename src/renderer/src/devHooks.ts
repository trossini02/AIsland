/**
 * Removes a closed 3D view's dev and e2e hooks from the window (renderer M9): `ownerKey` and `keys`, but only while
 * `ownerKey` still points at that view, so a newer view's hooks are never taken away. Dev and e2e builds only.
 */
export function dropHooks(hook: Record<string, unknown>, ownerKey: string, owner: unknown, keys: readonly string[]): void {
  if (hook[ownerKey] !== owner) return;
  for (const k of [ownerKey, ...keys]) delete hook[k];
}
