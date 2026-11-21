import type { AgentId } from '../../../shared/config';

/**
 * Which agent the camera follows. One asked for while the island is loading (an agent card clicked straight
 * after Start) is followed once its agents exist.
 */
export class FollowState {
  private current: AgentId | null = null;
  private loading = false;
  private asked: AgentId | null = null;

  get id(): AgentId | null { return this.current; }

  /** Asks to follow `id` (null: stop following). Returns the agent to move the camera to now, or null. */
  request(id: AgentId | null, known: (id: AgentId) => boolean): AgentId | null {
    if (this.loading) {                          // the old follow ends now; the new one starts once loaded
      this.current = null;
      this.asked = id;
      return null;
    }
    this.current = id && known(id) ? id : null;
    return this.current;
  }

  loadStarted(): void { this.loading = true; }

  /** Applies a follow asked for during the load; returns the agent to move the camera to, or null. */
  loadEnded(known: (id: AgentId) => boolean): AgentId | null {
    this.loading = false;
    const asked = this.asked;
    this.asked = null;
    return asked ? this.request(asked, known) : null;
  }
}
