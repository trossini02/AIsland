import type { AgentId, WorldConfig } from '../shared/config';
import type { AgentBody } from '../shared/entities';
import type { RunEventBody } from '../shared/events';
import type { ActionQueue } from './actionQueue';
import type { Homes } from './law/homes';
import { letGo } from './law/ownership';
import { THROW } from './physics';
import { fullNeeds } from './needs';
import { comebackPlace } from './shelter';
import { anyVitalOn, initialVitals } from './vitals';
import type { World } from './world';

/** Island seconds between a death and the respawn (world setting `respawn`). */
export const RESPAWN_DELAY = 180;
/** Vitals of an agent that just came back (enabled vitals only; the others do not exist). */
export const RESPAWN_VITALS = 70;
const EPS = 1e-6;

/**
 * The agent dies where it stands: it stops whatever it was doing, lets go of what it held where it lies (`letGo`, Task
 * 3.8: its own is nobody's outside its home, a borrowed thing stays its lender's; `homes` for Ruling NW; a flight in
 * progress is not touched and lands normally) and is marked dead. Does nothing for an agent that is already dead, so
 * callers may report the same death every tick.
 */
export function killAgent(w: World, a: AgentBody, cause: string, queue: ActionQueue, emit: (e: RunEventBody) => void, homes?: Homes): void {
  if (!a.alive) return;
  a.alive = false;
  a.anim = 'dead';
  a.sleep = null;
  a.wakeReason = null;
  a.vel = { x: 0, y: 0, h: 0 };
  if (a.upIn) {                                                   // up a tree (Task 7.3), the body comes down to the ground
    a.upIn = null;
    a.pos.h = w.grid.standH(a.pos.x, a.pos.y);
  }
  queue.clear();
  for (const id of [...a.inventory]) {
    const it = w.items.get(id);
    if (it) letGo(w, a, it, homes);
  }
  a.inventory = [];
  emit({ type: 'death', agentId: a.id, cause });
}

/**
 * Brings back every agent that has been dead for RESPAWN_DELAY (death setting `respawn`). With
 * `out_until_reset` nobody returns here: a reset revives everyone. Returns the ids respawned.
 */
export function stepDeaths(w: World, cfg: WorldConfig, deadSince: Map<AgentId, number>, emit: (e: RunEventBody) => void): AgentId[] {
  const back: AgentId[] = [];
  if (cfg.death !== 'respawn') return back;
  const order = [...w.agents.keys()];
  for (const [id, since] of [...deadSince]) {
    const a = w.agents.get(id);
    if (!a || a.alive) { deadSince.delete(id); continue; }
    if (w.t < since + RESPAWN_DELAY - EPS) continue;
    respawn(w, a, order.indexOf(id), RESPAWN_VITALS, true);
    deadSince.delete(id);
    emit({ type: 'respawn', agentId: id });
    back.push(id);
  }
  return back;
}

/**
 * Back at the agent's spawn point, alive and still; held items go to its hand. Vitals are set to `vitalsAt` (full by
 * default), and Company and Fun to 100 and 100 (Task 4.10; a reset respawns everyone, so a new life starts full too).
 * `indoors` (coming back from death, or a new life after a reset, Ruling MV): where `comebackPlace` says instead (its own
 * home, on every island, Task 3.4), so a zombie waiting at the door can't kill it again before it has had a turn (Task 3.8
 * run); its spawn spot without one.
 */
export function respawn(w: World, body: AgentBody, index: number, vitalsAt = 100, indoors = false): void {
  const spawn = w.spawns[index % w.spawns.length];
  const s = (indoors ? comebackPlace(w, body.id)?.spot() : null) ?? spawn;
  body.pos = { x: s.x, y: s.y, h: s.h };
  body.vel = { x: 0, y: 0, h: 0 };
  body.facing = 0;
  body.alive = true;
  body.anim = 'idle';
  body.sleep = null;
  body.wakeReason = null;
  body.stunnedUntil = null;
  body.upIn = null;
  if (anyVitalOn(w.cfg.vitals)) {
    const e = w.cfg.vitals, v = initialVitals();           // a vital that is switched off stays at 100
    body.vitals = { ...v, hunger: e.hunger ? vitalsAt : 100, thirst: e.thirst ? vitalsAt : 100, energy: e.sleep ? vitalsAt : 100, health: e.health ? vitalsAt : 100 };
  }
  if (w.cfg.socialNeeds) body.needs = fullNeeds();        // Company and Fun come back full, their notices ready (Task 4.10)
  for (const id of body.inventory) {
    const it = w.items.get(id);
    if (it) it.pos = { x: s.x, y: s.y, h: s.h + THROW.handHeight };
  }
}
