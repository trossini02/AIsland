import type { AgentId } from '../shared/config';
import type { RunEvent } from '../shared/events';

/** How many failures of one tool for one reason, in a row, earn the plain notice. */
export const FAIL_STREAK = 3;

/** What a failure says, without the parts that change from call to call: the first line, numbers and `kind#n` ids as `#`. */
export function reasonKey(message: string): string {
  return (message.split('\n')[0] ?? '').replace(/[a-z_]+#\d+/gi, '#').replace(/\d+(?:\.\d+)*/g, '#');
}

type Streak = { key: string; count: number; message: string; fresh: boolean };

/**
 * Notices an agent that keeps failing the same way (Task 1.4). One streak per (agent, tool): the same reason adds one, a
 * different reason restarts at 1, a success ends it, and other tools' calls leave it alone. Not saved in snapshots.
 */
export class FailStreaks {
  private readonly streaks = new Map<AgentId, Map<string, Streak>>();

  note(e: Extract<RunEvent, { type: 'action' }>): void {
    let tools = this.streaks.get(e.agentId);
    if (e.ok) { tools?.delete(e.tool); return; }
    if (!tools) this.streaks.set(e.agentId, (tools = new Map()));
    const key = reasonKey(e.message);
    const s = tools.get(e.tool);
    if (s && s.key === key) { s.count++; s.message = e.message; s.fresh = true; }
    else tools.set(e.tool, { key, count: 1, message: e.message, fresh: true });
  }

  /** One line for each tool whose streak is long enough and grew since the last take. */
  take(id: AgentId): string[] {
    const out: string[] = [];
    for (const [tool, s] of this.streaks.get(id) ?? []) {
      if (!s.fresh || s.count < FAIL_STREAK) continue;
      s.fresh = false;
      const reason = s.message.split('\n')[0] ?? '';
      out.push(`${tool} has failed ${s.count} times: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`);
    }
    return out;
  }

  clear(id?: AgentId): void {
    if (id === undefined) this.streaks.clear();
    else this.streaks.delete(id);
  }
}
