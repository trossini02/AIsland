/**
 * Quitting with a run going: stop it (so a snapshot is saved), then quit, but never wait longer than timeoutMs
 * and never get stuck on a failure. The returned function does its work once, however often it is called.
 */
export function gracefulQuit(stopAll: () => Promise<void>, quit: () => void, timeoutMs: number): () => Promise<void> {
  let started: Promise<void> | null = null;
  return () => {
    started ??= (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutMs); });
      try {
        await Promise.race([stopAll(), timeout]);
      } catch (error) {
        console.error('Stopping the run before quitting failed:', error);
      } finally {
        clearTimeout(timer);
        try { quit(); } catch (error) { console.error('Quitting failed:', error); }
      }
    })();
    return started;
  };
}
