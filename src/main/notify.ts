import { OWNER } from '../sim/owner';

// Task 7.5 (spec §12.10): the gentle system notification for a prayer that comes while the window is hidden in the tray.
// Electron's parts (the window, Notification) are handed in, so this file stays testable without Electron.

/** True when no notification was shown yet, or OWNER.notifyEverySeconds of real time have passed since the last one. */
export function shouldNotify(lastMs: number | null, nowMs: number): boolean {
  return lastMs === null || nowMs - lastMs >= OWNER.notifyEverySeconds * 1000;
}

/** The part of a BrowserWindow the notifier reads. */
export interface WindowLike { isDestroyed(): boolean; isVisible(): boolean }
/** The part of Electron's Notification the notifier uses. */
export interface NotificationApi {
  isSupported(): boolean;
  new (options: { title: string; body: string }): { show(): void };
}

/**
 * What the run calls when an agent prays: "Red prayed to you." as a system notification, only while the window is hidden
 * (or gone) and the system supports notifications, at most once per minute. A prayer while the window shows is for the
 * Live screen's toast and badge (Task 7.9), and doesn't count toward the minute.
 */
export function prayerNotifier(window: () => WindowLike | null, Notification: NotificationApi, now: () => number = Date.now): (agentName: string) => void {
  let last: number | null = null;
  return (agentName) => {
    const w = window();
    if (w && !w.isDestroyed() && w.isVisible()) return;
    if (!Notification.isSupported() || !shouldNotify(last, now())) return;
    last = now();
    new Notification({ title: 'AIsland', body: `${agentName} prayed to you.` }).show();
  };
}
