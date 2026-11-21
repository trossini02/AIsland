/** Hides anything that looks like a key or a token, so an error can be logged. */
export const redact = (text: string): string => text
  .replace(/Bearer\s+\S+/gi, 'Bearer [hidden]')
  .replace(/\b(?:sk|pk|key|or)-[\w-]{8,}/gi, '[hidden]')
  .replace(/\b[\w-]{32,}\b/g, '[hidden]');

/** An error's message (or the thing thrown, as text), redacted for a log line. */
export const redactedError = (e: unknown): string => redact(e instanceof Error ? e.message : String(e));
