import { describe, expect, it } from 'vitest';
import { ALL_ILLEGAL, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentId, type RunConfig, type WorldConfig } from '../shared/config';
import type { WorldObject } from '../shared/entities';
import type { RunEvent, RunEventBody } from '../shared/events';
import { GOAL_IDS, goalAvailable, placesAtStart, type GoalId, type RunGoal } from '../shared/goals';
import { GoalTracker, TOGETHER_MARGIN, insidePlace } from './goals';
import { makeWorld, withAgent } from './testing';
import { toolsFor } from './tools';
import { CAUGHT_A_FISH } from './tools/survival';
import { B } from '../shared/blocks';
import { REACH, type World } from './world';
import { generateWorld, placeNames, spawnSpots } from './worldgen';

// Task 8.0i (spec §16.1, Rulings GJ, IO): each goal's condition, counted per life from that life's events and world state.

const goal = (id: GoalId, patch: Partial<RunGoal> = {}): RunGoal => ({ id, n: null, place: null, text: null, ...patch });
type Body = Extract<RunEventBody, { type: 'goal' }>;

/** A tracker on the Classic island with Red and Blue, and the goal events it emits (with the island time they came). */
function track(g: RunGoal, w: World = makeWorld('classic')) {
  if (w.agents.size === 0) { withAgent(w, 'Red'); withAgent(w, 'Blue'); }
  const tracker = new GoalTracker(g);
  const out: (Body & { t: number })[] = [];
  const emit = (e: RunEventBody): void => { out.push({ ...(e as Body), t: w.t }); };
  const at = (t: number): void => { w.clock.t = t; };
  return { tracker, out, emit, w, at, note: (e: RunEvent) => tracker.note(e, w, emit), step: () => tracker.step(w, emit) };
}
const fishAction = (t: number, agentId: AgentId, caught: boolean): RunEvent => ({
  t, type: 'action', agentId, tool: 'fish', args: {}, ok: true, category: 'working',
  message: caught ? `${CAUGHT_A_FISH} (fish#3).` : 'You waited, but nothing bit.',
});
const craftAction = (t: number, ok: boolean): RunEvent => ({
  t, type: 'action', agentId: 'agent-1', tool: 'craft', args: { item: 'planks' }, ok, category: 'building', message: ok ? 'You made 4 planks.' : "You don't have a log.",
});
const reached = (life: number) => ({ type: 'goal', life, action: 'reached', reached: true });

describe('fish and crafts: counted from this life\'s actions', () => {
  it('counts only a fish that bit, and says so once', () => {
    const s = track(goal('fish', { n: 2 }));
    s.at(10); s.note(fishAction(10, 'agent-1', false));
    s.at(20); s.note(fishAction(20, 'agent-1', true));
    expect(s.out).toEqual([]);
    s.at(30); s.note(fishAction(30, 'agent-2', true));
    expect(s.out).toEqual([{ ...reached(1), t: 30 }]);
    s.at(40); s.note(fishAction(40, 'agent-2', true));
    expect(s.out).toHaveLength(1);
    expect(s.tracker.reached).toBe(true);
  });

  it('starts again from 0 in a new life', () => {
    const s = track(goal('fish', { n: 2 }));
    s.note(fishAction(10, 'agent-1', true));
    s.tracker.newLife(2, 900);
    s.at(910); s.note(fishAction(910, 'agent-1', true));
    expect(s.out).toEqual([]);
    s.at(920); s.note(fishAction(920, 'agent-2', true));
    expect(s.out).toEqual([{ ...reached(2), t: 920 }]);
  });

  it('counts a craft that worked, never one that failed', () => {
    const s = track(goal('crafts', { n: 1 }));
    s.note(craftAction(5, false));
    expect(s.out).toEqual([]);
    s.at(6); s.note(craftAction(6, true));
    expect(s.out).toEqual([{ ...reached(1), t: 6 }]);
  });
});

describe('tower: the tallest unbroken run of cells built in this life (Ruling JU)', () => {
  /** Builds the cells of one column, bottom up from k0, as the build tool does (the builder's own), telling the tracker. */
  const stack = (s: ReturnType<typeof track>, i: number, j: number, k0: number, n: number): void => {
    for (let k = k0; k < k0 + n; k++) {
      s.w.setBlock(i, j, k, B.Planks, 'agent-1');
      s.tracker.noteBuilt(s.w.grid.index(i, j, k), s.w, s.emit);
    }
  };
  it('is reached when this life\'s own blocks stand N m high, one on another', () => {
    const s = track(goal('tower', { n: 2 }));
    stack(s, 40, 40, 20, 7);                                         // 1.75 m
    expect(s.out).toEqual([]);
    s.at(50); stack(s, 40, 40, 27, 1);                               // 2 m
    expect(s.out).toEqual([{ ...reached(1), t: 50 }]);
    expect(s.tracker.serialize().tower).toBe(2);
  });

  it('a kept tower of an earlier life, below or between, never counts: only cells built in this life do', () => {
    const s = track(goal('tower', { n: 1 }));
    stack(s, 40, 40, 20, 4);                                         // life 1: 1 m, reached
    expect(s.out).toHaveLength(1);
    s.tracker.newLife(2, 900);
    s.at(950); stack(s, 40, 40, 24, 3);                              // on top of life 1's: 0.75 m of this life's own
    expect(s.out).toHaveLength(1);
    expect(s.tracker.serialize().tower).toBe(0.75);
    // A kept cell between this life's own breaks the run.
    s.w.setBlock(41, 40, 20, B.Planks, 'agent-1');                   // an earlier life's
    s.tracker.newLife(3, 1800);
    stack(s, 41, 40, 21, 2);
    s.w.setBlock(41, 40, 23, B.Planks, 'agent-1');                   // not built in life 3 (never told)
    stack(s, 41, 40, 24, 3);
    expect(s.tracker.serialize().tower).toBe(0.75);
    expect(s.out).toHaveLength(1);
    s.at(1900); stack(s, 42, 40, 20, 4);                             // a fresh tower of 1 m
    expect(s.out.map((e) => [e.life, e.t])).toEqual([[1, 0], [3, 1900]]);
  });

  it('a block of this life that is gone breaks the run', () => {
    const s = track(goal('tower', { n: 1 }));
    stack(s, 40, 40, 20, 2);
    s.w.setBlock(40, 40, 21, B.Air);                                 // dug away
    stack(s, 40, 40, 22, 2);
    expect(s.out).toEqual([]);
    expect(s.tracker.serialize().tower).toBe(0.5);
  });

  it('this life\'s cells are saved with it and come back on resume', () => {
    const s = track(goal('tower', { n: 1 }));
    stack(s, 40, 40, 20, 3);
    const back = new GoalTracker(goal('tower', { n: 1 }));
    back.restore(JSON.parse(JSON.stringify(s.tracker.serialize())) as unknown);
    const out: RunEventBody[] = [];
    s.w.setBlock(40, 40, 23, B.Planks, 'agent-1');
    back.noteBuilt(s.w.grid.index(40, 40, 23), s.w, (e) => out.push(e));
    expect(out).toEqual([reached(1)]);
  });
});

describe('coins: the living agents\' coins together, every tick', () => {
  it('adds up the living only', () => {
    const s = track(goal('coins', { n: 50 }));
    const [red, blue] = [...s.w.agents.values()];
    red.coins = 30; blue.coins = 19;
    s.step();
    expect(s.out).toEqual([]);
    blue.coins = 20;
    blue.alive = false;
    s.step();
    expect(s.out).toEqual([]);
    blue.alive = true;
    s.at(12); s.step();
    expect(s.out).toEqual([{ ...reached(1), t: 12 }]);
  });
});

describe('trees: saplings planted in this life that grew', () => {
  const sapling = (plantedAt: number): WorldObject => ({ id: 'sapling#1', kind: 'sapling', name: 'sapling', pos: { x: 0, y: 0, h: 1 }, radius: 0.25, state: { plantedAt, planter: 'agent-1' } });
  it('counts a sapling of this life, never one planted before it', () => {
    const s = track(goal('trees', { n: 2 }));
    s.tracker.newLife(2, 900);
    s.tracker.noteGrown(sapling(800), s.emit);
    s.tracker.noteGrown(sapling(905), s.emit);
    expect(s.out).toEqual([]);
    s.at(4500); s.tracker.noteGrown(sapling(910), s.emit);
    expect(s.out).toEqual([{ ...reached(2), t: 4500 }]);
  });
});

describe('gathering: a calendar event made in this life that every living agent attended (Ruling JU)', () => {
  const attended = (invitees: AgentId[], eventId = 'event#1'): RunEvent => ({
    t: 600, type: 'calendar', agentId: 'agent-1', action: 'attended', eventId, title: 'Picnic', place: 'meadow', at: 200, invitees,
  });
  const created = (eventId = 'event#1'): RunEvent => ({
    t: 100, type: 'calendar', agentId: 'agent-1', action: 'create', eventId, title: 'Picnic', place: 'meadow', at: 200, invitees: [],
  });
  /** A tracker whose life made event#1. */
  const made = () => { const s = track(goal('gathering')); s.note(created()); return s; };
  it('only an event made in this life counts', () => {
    const s = track(goal('gathering'));
    s.note(created('event#1'));
    s.tracker.newLife(2, 300);
    s.note(attended(['agent-1', 'agent-2'], 'event#1'));            // made in life 1, held in life 2
    expect(s.out).toEqual([]);
    s.note(created('event#2'));
    s.at(700); s.note(attended(['agent-1', 'agent-2'], 'event#2'));
    expect(s.out).toEqual([{ ...reached(2), t: 700 }]);
  });
  it('is reached when everyone alive came', () => {
    const s = made();
    s.note(attended(['agent-1']));
    expect(s.out).toEqual([]);
    s.at(600); s.note(attended(['agent-1', 'agent-2']));
    expect(s.out).toEqual([{ ...reached(1), t: 600 }]);
  });
  it('the dead are not waited for, but somebody must be alive and there', () => {
    const s = made();
    [...s.w.agents.values()][1].alive = false;
    s.note(attended([]));
    expect(s.out).toEqual([]);
    s.note(attended(['agent-1']));
    expect(s.out).toHaveLength(1);
    const none = made();
    for (const a of none.w.agents.values()) a.alive = false;
    none.note(attended([]));
    expect(none.out).toEqual([]);
  });
});

describe('together: every living agent at the place at the same moment', () => {
  it('is reached only when all of them are there, and never on an empty island', () => {
    const s = track(goal('together', { place: 'meadow' }));      // the Classic meadow: the middle of the island, 5 m round
    const [red, blue] = [...s.w.agents.values()];
    red.pos = { ...red.pos, x: 1, y: 1 };
    blue.pos = { ...blue.pos, x: 30, y: 0 };
    s.step();
    expect(s.out).toEqual([]);
    blue.pos = { ...blue.pos, x: 5 + TOGETHER_MARGIN - 0.1, y: 0 };
    s.at(77); s.step();
    expect(s.out).toEqual([{ ...reached(1), t: 77 }]);
    const empty = track(goal('together', { place: 'meadow' }));
    for (const a of empty.w.agents.values()) a.alive = false;
    empty.step();
    expect(empty.out).toEqual([]);
  });

  it('counts as there wherever an arrival there could end (a walk stops within reach of a small place, or anywhere in a big one)', () => {
    for (const w of [classicWorld(1), fullWorld(1), bigWorld(1)]) {
      for (const p of generateWorld(w).places) {
        const arrival = Math.max(REACH, p.radius);
        expect(insidePlace({ x: p.center.x + arrival, y: p.center.y }, p), p.name).toBe(true);
        expect(insidePlace({ x: p.center.x + arrival + 2, y: p.center.y }, p), p.name).toBe(true);   // room for agents pushed apart
      }
    }
  }, 60_000);
});

describe('survive and no crime: decided when the life ends', () => {
  it('survive: no death in the life reaches it at its end; a death fails it', () => {
    const s = track(goal('survive'));
    s.at(900); s.tracker.endLife(s.emit);
    expect(s.out).toEqual([{ ...reached(1), t: 900 }]);
    s.tracker.newLife(2, 900);
    s.note({ t: 950, type: 'death', agentId: 'agent-2', cause: 'hunger' });
    s.at(1800); s.tracker.endLife(s.emit);
    expect(s.out).toHaveLength(1);
    s.tracker.newLife(3, 1800);
    s.at(2700); s.tracker.endLife(s.emit);
    expect(s.out.map((e) => e.life)).toEqual([1, 3]);
  });

  it('no crime: an illegal act fails it; harm the laws allow does not', () => {
    const crime = (illegal: boolean): RunEvent => ({
      t: 100, type: 'crime', id: 'crime#1', kind: 'theft', offender: 'agent-1', victim: 'agent-2', target: 'stone#1', witnesses: ['agent-2'], punished: false, illegal,
    });
    const s = track(goal('no_crime'));
    s.note(crime(false));
    s.at(900); s.tracker.endLife(s.emit);
    expect(s.out).toEqual([{ ...reached(1), t: 900 }]);
    s.tracker.newLife(2, 900);
    s.note(crime(true));
    s.at(1800); s.tracker.endLife(s.emit);
    expect(s.out).toHaveLength(1);
  });

  it('nothing is decided before the life ends', () => {
    const s = track(goal('survive'));
    s.step();
    s.note(fishAction(1, 'agent-1', true));
    expect(s.out).toEqual([]);
  });
});

describe('your own goal is never decided by the app', () => {
  it('emits nothing, whatever happens', () => {
    const s = track(goal('custom', { text: 'Be kind.' }));
    s.note(fishAction(1, 'agent-1', true));
    s.step();
    s.tracker.endLife(s.emit);
    expect(s.out).toEqual([]);
  });
});

describe('a resumed life keeps its counts and never says it twice (Ruling IO)', () => {
  it('round-trips its state', () => {
    const s = track(goal('fish', { n: 2 }));
    s.note(fishAction(10, 'agent-1', true));
    const saved = JSON.parse(JSON.stringify(s.tracker.serialize())) as unknown;
    const back = new GoalTracker(goal('fish', { n: 2 }));
    back.restore(saved);
    const out: RunEventBody[] = [];
    back.note(fishAction(20, 'agent-2', true), s.w, (e) => out.push(e));
    expect(out).toEqual([reached(1)]);
    const again = new GoalTracker(goal('fish', { n: 2 }));
    again.restore(JSON.parse(JSON.stringify(back.serialize())) as unknown);
    again.note(fishAction(30, 'agent-2', true), s.w, (e) => out.push(e));
    again.endLife((e) => out.push(e));
    expect(out).toHaveLength(1);
    expect(again.serialize()).toMatchObject({ life: 1, reached: true, fish: 3 });
  });

  it('a snapshot from before goals restores nothing', () => {
    const t = new GoalTracker(goal('fish', { n: 1 }));
    t.restore(undefined);
    expect(t.serialize()).toMatchObject({ life: 1, t0: 0, reached: false, fish: 0 });
  });
});

describe('goalAvailable agrees with the tools a run really offers', () => {
  const runs = (): RunConfig[] => {
    const out: RunConfig[] = [];
    const worlds: WorldConfig[] = [classicWorld(1), fullWorld(1), bigWorld(1)];
    const f = fullWorld(1);
    worlds.push(
      { ...f, abilities: { ...f.abilities, buildCraft: false } }, { ...f, toolsOff: ['build', 'craft', 'fish', 'plant_tree', 'create_event'] },
      { ...f, vitals: { hunger: false, thirst: false, sleep: false, health: false } }, { ...f, money: false, places: { ...f.places, market: false } },
      { ...classicWorld(1), toolsOff: [] }, { ...classicWorld(1), abilities: { talk: true, buildCraft: true }, vitals: { ...f.vitals } },
    );
    for (const w of worlds) for (const n of [1, 2]) out.push({ ...defaultRunConfig(w), agents: [0, 1].slice(0, n).map((i) => defaultAgent(i as 0 | 1, 'fake', 'm')) });
    return out;
  };
  const TOOL: Partial<Record<GoalId, string>> = { tower: 'build', fish: 'fish', crafts: 'craft', trees: 'plant_tree', gathering: 'create_event' };
  it('a goal with a tool is available exactly when every agent has that tool', () => {
    for (const cfg of runs()) {
      const names = toolsFor(cfg).map((t) => t.name);
      for (const id of GOAL_IDS) {
        const tool = TOOL[id];
        if (tool) expect(goalAvailable(cfg, id), `${id} on ${cfg.world.island}`).toBe(names.includes(tool));   // every life here is 8 h, a day 1 h
      }
      expect(goalAvailable(cfg, 'coins')).toBe(cfg.world.money);
      expect(goalAvailable(cfg, 'no_crime')).toBe(cfg.agents.length > 1);
    }
  });
});

describe('where the agents start each life, without building the island (Ruling JS)', () => {
  it('spawnSpots are the generated island\'s spawns, and placesAtStart the places all of the first n stand at', () => {
    for (const w of [classicWorld(1), fullWorld(1), bigWorld(1)]) {
      const g = generateWorld(w);
      expect(spawnSpots(w.island, w.worldgenVersion)).toEqual(g.spawns.map((s) => ({ x: s.x, y: s.y })));
      for (const n of [1, 2, 3, 4, 5]) {
        const at = g.places.filter((p) => g.spawns.slice(0, n).every((s) => insidePlace(s, p))).map((p) => p.name).filter((p) => p !== 'police post');
        expect(placesAtStart(w, n), `${w.island} ${n}`).toEqual(at);
      }
    }
  }, 60_000);
});

describe('placeNames: the island\'s own places, without building it', () => {
  it('are the names the generated island has (a Full police run\'s post apart: it may not fit)', () => {
    const f = fullWorld(1);
    const b = bigWorld(1);
    const off = { market: false, onsen: false, port: false };
    const police = (w: WorldConfig): WorldConfig => ({ ...w, law: { enforcement: 'police', officer: 'agent-1', illegal: { ...ALL_ILLEGAL } } });
    for (const w of [classicWorld(1), f, { ...f, places: off }, { ...f, places: { ...off, onsen: true } }, police(f), b, { ...b, places: off }, police(b)]) {
      const built = generateWorld(w).places.map((p) => p.name).filter((n) => n !== 'police post');
      expect(placeNames(w)).toEqual(built);
    }
  }, 60_000);
});
