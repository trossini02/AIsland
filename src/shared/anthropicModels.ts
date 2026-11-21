/** Pure model facts that the renderer may use too (no SDK import here). */
const baseId = (model: string): string => model.replace(/-\d{8}$/, '');

/** True for models where thinking cannot be switched off: they run at their lowest level instead. */
export function thinkingCannotBeOff(model: string): boolean {
  const id = baseId(model);
  return id === 'claude-opus-5-5' || /^claude-(fable|mythos)-/.test(id);
}
