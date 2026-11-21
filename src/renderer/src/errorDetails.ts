/**
 * What the error panel offers to copy (final review M1, Ruling KK item 7): the screen, the error with its stack, and where
 * among the screen's parts it was thrown. The renderer never holds a key, so nothing secret can be in it.
 */
export function errorDetails(error: unknown, componentStack: string | null | undefined, screen: string): string {
  let head: string;
  if (error instanceof Error) {
    const first = `${error.name}: ${error.message}`;
    head = error.stack?.includes(error.message) ? error.stack : `${first}\n${error.stack ?? ''}`;
  } else {
    head = String(error);
  }
  return [`Screen: ${screen}`, '', head.trim(), ...(componentStack ? ['', `Component stack:${componentStack}`] : [])].join('\n');
}
