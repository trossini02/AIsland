import { CELL } from '../../../sim/voxels';
import { AGENT_LIMIT, bigWorld, defaultAgent, fullWorld, type AgentConfig, type AgentId, type SlotIndex, type WorldConfig } from '../../../shared/config';
import type { GeneratedWorld, WorldObject } from '../../../shared/entities';
import { WORK_KINDS, type AnimState, type Frame, type FrameAct } from '../../../shared/events';
import type { LiveState } from '../../../shared/live';
import type { WorldDelta } from '../../../sim/world';
import { bearingDeg, type XY } from '../../../shared/geometry';
import { generateWorld } from '../../../sim/worldgen';
import { BIG } from '../../../sim/worldgen/bigLayout';
import { COMMON_CHESTS } from '../../../sim/worldgen/houses';
import { FLIGHT, jumpLift } from '../world/gait';
import { BURSTS, type ParticleKind } from '../world/particles';
import type { WorldView } from '../world/WorldView';

// Task 5.1: the picture scenes of the world demo (`?view=world-demo&scene=<name>`). Each puts a few people in one spot of
// the island, with a fixed camera and hour, so a picture taken before a look changes can be laid beside one taken after.
// Their spots come from the generated world (the home objects, the beds, the places), so they follow any layout move.
// The houses are the Big island's homes (Stage 3's home objects: 1-5 along the lane, their doors in the north wall facing
// it; 6-10 in a second row south of them). Task 5.12: the night village has ten agents in ten homes, and its crowded
// version (`village-crowd`, Review Focus 3) eight zombies, two partners in one bed and that house's roof cut over them.

export type SceneName =
  | 'house-outside' | 'house-inside' | 'door' | 'bed' | 'bed-partners' | 'chest-open' | 'attack' | 'attack-zombie-hits' | 'market' | 'onsen'
  | 'port' | 'village-night' | 'village-crowd' | 'village-five' | 'big-town';

export interface DemoScene {
  name: SceneName;
  world: WorldConfig;
  agents: AgentConfig[];
  frame(gen: GeneratedWorld): Frame;
  objects?(gen: GeneratedWorld): WorldObject[];
  held?: Partial<Record<AgentId, { id: string; kind: string }[]>>;
  /** `at`: where the camera looks (map metres). `from`: where it stands, relative to that spot (east, up, south). */
  camera: { at: [number, number]; from: [number, number, number]; hour: number; phase: LiveState['phase'] };
  /** What a picture does after it opens: later tasks push strikes, gestures and the like here. */
  play?(view: WorldView, gen: GeneratedWorld): void;
  /** How many seconds `WorldView.stepFor` runs after `play`. */
  step: number;
}

const NAMES: readonly SceneName[] = [
  'house-outside', 'house-inside', 'door', 'bed', 'bed-partners', 'chest-open', 'attack', 'attack-zombie-hits', 'market', 'onsen', 'port',
  'village-night', 'village-crowd', 'village-five', 'big-town',
];

type Rect = { x0: number; x1: number; y0: number; y1: number };
type Role = [id: AgentId, x: number, y: number, h: number, facing: number, anim: AnimState];

const cache = new Map<string, GeneratedWorld>();
/** The world a scene stands in, generated once per island and seed (the grid is only read). */
export function generated(world: WorldConfig): GeneratedWorld {
  const key = JSON.stringify(world);
  let gen = cache.get(key);
  if (!gen) cache.set(key, (gen = generateWorld(world)));
  return gen;
}

/** The first `n` agents (1 to 10) in their default looks, on the Demo model. */
export const agentsOf = (n: number): AgentConfig[] => Array.from({ length: n }, (_, i) => defaultAgent(i as SlotIndex, 'fake', 'demo'));
const mid = (r: Rect): XY => ({ x: (r.x0 + r.x1) / 2, y: (r.y0 + r.y1) / 2 });
const homeRect = (slot: number): Rect => BIG.homes[slot - 1];
/** A home's walls (Stage 3: its object's `state.area`), homes 6-10 too. */
const areaOf = (gen: GeneratedWorld, slot: number): Rect => {
  const home = gen.objects.find((o) => o.kind === 'home' && o.state.slot === slot);
  if (!home?.state.area) throw new Error(`demo scene: no home ${slot}`);
  return home.state.area as Rect;
};
const bedOf = (gen: GeneratedWorld, slot: number): WorldObject => {
  const r = areaOf(gen, slot);
  const bed = gen.objects.find((o) => o.kind === 'bed' && within(o, r));
  if (!bed) throw new Error(`demo scene: no bed in home ${slot}`);
  return bed;
};
/** A home's door: the middle of its north wall, facing the lane. */
const doorOf = (slot: number): XY => ({ x: mid(homeRect(slot)).x, y: homeRect(slot).y0 });
const within = (o: WorldObject, r: Rect): boolean => o.pos.x > r.x0 && o.pos.x < r.x1 && o.pos.y > r.y0 && o.pos.y < r.y1;
const objectIn = (gen: GeneratedWorld, kind: string, slot: number): WorldObject => {
  const o = gen.objects.find((w) => w.kind === kind && within(w, homeRect(slot)));
  if (!o) throw new Error(`demo scene: no ${kind} in home ${slot}`);
  return o;
};
/** The top of a bed's mattress: the frame and the mattress are two blocks above the floor the bed object stands on. */
const bedTop = (bed: WorldObject): number => bed.pos.h + 2 * CELL;
const at = (gen: GeneratedWorld, id: AgentId, p: XY, facing: number, anim: AnimState): Role => [id, p.x, p.y, gen.grid.standH(p.x, p.y), facing, anim];
const sleeper = (id: AgentId, bed: WorldObject): Role => [id, bed.pos.x, bed.pos.y, bedTop(bed), 0, 'sleep'];
const zombie = (gen: GeneratedWorld, id: string, p: XY): [string, number, number, number] => [id, p.x, p.y, gen.grid.standH(p.x, p.y)];
/** Each home's owner is the agent of its slot, as `Homes.assign` makes it in a run (the generator leaves them null). Copies; the world is untouched. */
export const withOwners = (gen: GeneratedWorld, n: number): WorldObject[] =>
  gen.objects.map((o) => (o.kind === 'home' && typeof o.state.slot === 'number' && o.state.slot <= n ? { ...o, state: { ...o.state, owner: `agent-${o.state.slot}` } } : o));

const frameOf = (agents: Role[], zombies: NonNullable<Frame['zombies']> = []): Frame => ({ t: 0, items: [], agents, zombies });
const toward = (from: XY, to: XY): number => bearingDeg(from, to);
/** A world change of one object only (Task 5.9: a door opening, a chest's contents changing), as a run's delta brings it. */
const changed = (o: WorldObject): WorldDelta => ({
  blocks: [], itemsAdded: [], itemsRemoved: [], objectsChanged: [o], objectsRemoved: [], fires: { started: [], ended: [] },
});
/** Home 1's door (Stage 3's door objects: a home's door carries its slot). */
const homeDoor = (gen: GeneratedWorld, slot: number): WorldObject => {
  const d = gen.objects.find((o) => o.kind === 'door' && o.state.slot === slot);
  if (!d) throw new Error(`demo scene: no door for home ${slot}`);
  return d;
};
/** The first common chest by the Big island's square: it stands on its layout spot (`COMMON_CHESTS`). */
const SQUARE_CHEST: XY = COMMON_CHESTS.big[0];
const commonChest = (gen: GeneratedWorld): WorldObject => {
  const c = gen.objects.find((o) => o.kind === 'chest' && o.state.common === true && Math.hypot(o.pos.x - SQUARE_CHEST.x, o.pos.y - SQUARE_CHEST.y) < 0.01);
  if (!c) throw new Error('demo scene: no common chest by the square');
  return c;
};
const place = (name: string): XY => {
  const p = generated(fullWorld(1)).places.find((q) => q.name === name);
  if (!p) throw new Error(`demo scene: no place ${name}`);
  return p.center;
};

function build(name: SceneName): DemoScene {
  const home1 = mid(homeRect(1));
  const door = doorOf(1);
  const base = { name, step: 0.25 };
  switch (name) {
    case 'house-outside': {
      // Agent 1 beside home 1's door, on the lane; the camera is low and level, so the roof stays on.
      const spot = { x: door.x + 1.2, y: door.y - 1.2 };
      return { ...base, world: bigWorld(1), agents: agentsOf(1), objects: (g) => withOwners(g, 1),
        frame: (g) => frameOf([at(g, 'agent-1', spot, toward(spot, door), 'idle')]),
        camera: { at: [home1.x, home1.y], from: [5, 4, -9], hour: 15, phase: 'day' } };
    }
    case 'house-inside': {
      // Agent 1 at home 1's table; the camera looks down steeply from close by. Task 5.12 (from Task 5.8's review): from the
      // north-west, over the door's wall, so the chest by the far (south) wall shows; from the south-east the near wall hid it.
      return { ...base, world: bigWorld(1), agents: agentsOf(1), objects: (g) => withOwners(g, 1),
        frame: (g) => {
          const table = objectIn(g, 'table', 1);
          const spot = { x: table.pos.x - 1.1, y: table.pos.y };
          return frameOf([at(g, 'agent-1', spot, toward(spot, table.pos), 'idle')]);
        },
        camera: { at: [home1.x, home1.y + 0.5], from: [-2, 6.5, -3.5], hour: 15, phase: 'day' } };
    }
    case 'door': {
      // Agent 1 walks up to home 1's door from the lane (Task 5.9: beside the doorway on its hinge side, clear of the door's
      // swing into the room), and `play` opens the door, as the sim does for someone within 1 m (`state.open`; the door's
      // `closed` is about its room's walls, so it stays as it is). The picture is taken 0.05 s into the swing, partway
      // open, from the lane nearly in front of the doorway (aimed at the ground there: over the doorway itself the ground's
      // height is the lintel's). Fix round 1: from just east of the middle, so the door's free edge stands clear of the far
      // jamb and the gap beside it shows the room; from further east it hid behind that jamb.
      const spot = { x: door.x - 1, y: door.y - 0.7 };
      return { ...base, step: 0.05, world: bigWorld(1), agents: agentsOf(1), objects: (g) => withOwners(g, 1),
        frame: (g) => frameOf([at(g, 'agent-1', spot, toward(spot, door), 'walk')]),
        play: (view, g) => {
          const d = homeDoor(g, 1);
          view.applyDelta(changed({ ...d, state: { ...d.state, open: true } }));
        },
        camera: { at: [door.x, door.y - 0.8], from: [0.4, 1.5, -3.4], hour: 15, phase: 'day' } };
    }
    case 'bed':
    case 'bed-partners': {
      // Agent 1 asleep on home 1's bed; the camera looks down steeply. Task 5.9: its partner, agent 2, asleep beside it,
      // seen from the north, so the near wall hides neither head on the pillows by the south wall (and the chest shows).
      const ids: AgentId[] = name === 'bed' ? ['agent-1'] : ['agent-1', 'agent-2'];
      return { ...base, world: bigWorld(1), agents: agentsOf(ids.length), objects: (g) => withOwners(g, 1),
        frame: (g) => frameOf(ids.map((id) => sleeper(id, objectIn(g, 'bed', 1)))),
        camera: name === 'bed'
          ? { at: [home1.x - 2.5, home1.y + 1.5], from: [2, 5.5, 2.5], hour: 15, phase: 'day' }
          : { at: [home1.x - 0.7, home1.y + 1.7], from: [0.5, 6, -3.6], hour: 15, phase: 'day' } };
    }
    case 'chest-open': {
      // Task 5.9: the common chest by the Big island's square, agent 1 beside it; `play` puts a fish in it, so its lid
      // opens. The picture is taken 0.3 s on, the lid up.
      const spot = { x: SQUARE_CHEST.x - 0.9, y: SQUARE_CHEST.y + 0.6 };
      return { ...base, step: 0.3, world: bigWorld(1), agents: agentsOf(1),
        frame: (g) => frameOf([at(g, 'agent-1', spot, toward(spot, commonChest(g).pos), 'idle')]),
        play: (view, g) => {
          const chest = commonChest(g);
          view.applyDelta(changed({ ...chest, state: { ...chest.state, items: [{ id: 'fish#900', kind: 'fish' }] } }));
        },
        camera: { at: [SQUARE_CHEST.x, SQUARE_CHEST.y], from: [1.6, 1.5, 2.6], hour: 15, phase: 'day' } };
    }
    case 'attack':
    case 'attack-zombie-hits': {
      // Agent 1 holds an axe, facing zombie z1 one metre away on the village square. The attack's play strikes z1 (Task 5.3),
      // the way a run's pushed frame brings a hit; Task 5.7 draws the swing. Its second picture plays z1's hit on agent 1.
      // Task 5.7: each picture is taken just after its hit lands (the effect plays at the end of the first frame stepped):
      // the axe's 0.25 s after it starts, four frames on; the lunge's 0.15 s after, two frames on.
      const a = { x: 24, y: 20 }, z = { x: 25, y: 20 };
      const frame = (g: GeneratedWorld): Frame => frameOf([at(g, 'agent-1', a, toward(a, z), 'idle')], [zombie(g, 'z1', z)]);
      const [by, target] = name === 'attack' ? ['agent-1', 'z1'] : ['z1', 'agent-1'];
      return { ...base, step: name === 'attack' ? 0.33 : 0.2, world: bigWorld(1), agents: agentsOf(1),
        held: { 'agent-1': [{ id: 'axe-1', kind: 'axe' }] }, frame,
        play: (view, g) => {
          const f = frame(g);
          view.pushFrame({ ...f, fx: [{ t: f.t, kind: 'strike', by, target }] });
        },
        camera: { at: [24.5, 20], from: [1, 2.2, -4.5], hour: 17.5, phase: 'dusk' } };
    }
    case 'market':
    case 'port':
      // Nobody stands there: the place alone. The camera looks at the place's centre on the Full island.
      return { ...base, world: fullWorld(1), agents: agentsOf(1), frame: () => frameOf([]),
        camera: { at: [place(name).x, place(name).y], from: name === 'market' ? [6, 5, 8] : [8, 6, 10], hour: 15, phase: 'day' } };
    case 'onsen': {
      const c = place('onsen');
      return { ...base, world: fullWorld(1), agents: agentsOf(2),
        frame: (g) => frameOf([at(g, 'agent-2', c, 0, 'swim')]),
        // Task 5.12 (Ruling LK): from the south-west; from the south-east the camera stood beside a rock mass.
        camera: { at: [c.x, c.y], from: [-7, 5, 6], hour: 17, phase: 'day' } };
    }
    case 'big-town':
      // Task 5.11: the Big island's town with ten homes (each its owner's), nobody out, from the south-east at 15:00: the town
      // hall's bell cupola, the shop's sign over its door, the library's and the police station's door props.
      return { ...base, world: { ...bigWorld(1), homes: 10 }, agents: agentsOf(1), objects: (g) => withOwners(g, 10), frame: () => frameOf([]),
        camera: { at: [27, 30], from: [24, 18, 30], hour: 15, phase: 'day' } };
    case 'village-five': {
      // Task 5.1's night village (five homes, five agents: 1-3 asleep in their own beds, 4 walking the lane, 5 at the well,
      // three zombies at the lane's east end), kept as it was so the frame time compares like with like against the before
      // build, which can't hold more than five (Task 5.12).
      const lane = BIG.homes[0].y0 - 2;
      const eastEnd = BIG.homes[BIG.homes.length - 1].x1;
      return { ...base, world: bigWorld(1), agents: agentsOf(5), objects: (g) => withOwners(g, 5),
        frame: (g) => frameOf(
          [
            ...[1, 2, 3].map((k) => sleeper(`agent-${k}` as AgentId, objectIn(g, 'bed', k))),
            at(g, 'agent-4', { x: 14, y: lane }, 90, 'walk'),
            at(g, 'agent-5', { x: BIG.well.x - 1, y: BIG.well.y }, 90, 'idle'),
          ],
          [0, 1, 2].map((k) => zombie(g, `z${k + 1}`, { x: eastEnd - 2 - k * 2, y: lane })),
        ),
        camera: { at: [20, 48], from: [8, 24, -26], hour: 22, phase: 'night' } };
    }
    case 'village-night':
    case 'village-crowd': {
      // The Big village of ten homes at night, each its owner's (Task 5.12: ten agents, as the frame-time gate wants):
      // agents 1-3, 6 and 7 asleep in their own beds, 4 walking the lane, 5 at the well, 8 at its own door, 9 sitting on
      // the lane and 10 walking between the two rows; three zombies at the lane's east end. The crowded version (Review
      // Focus 3): eight zombies on the lanes, agent 2 asleep beside agent 1 in home 1's bed, and the camera looking down
      // steeply on home 1 from close by, so its roof is cut over the two.
      const crowd = name === 'village-crowd';
      const lane = BIG.homes[0].y0 - 2, between = BIG.homes[0].y1 + 2;
      const eastEnd = BIG.homes[BIG.homes.length - 1].x1;
      const zombies: XY[] = crowd
        ? [8, 16, 24, 32, 40].map((x) => ({ x, y: lane })).concat([-4, 14, 26].map((x) => ({ x, y: between })))
        : [0, 1, 2].map((k) => ({ x: eastEnd - 2 - k * 2, y: lane }));
      return { ...base, world: { ...bigWorld(1), homes: 10 }, agents: agentsOf(10), objects: (g) => withOwners(g, 10),
        frame: (g) => {
          const door8 = homeDoor(g, 8).pos;
          const at8 = { x: door8.x, y: door8.y - 0.9 };
          return frameOf(
            [
              ...[1, 2, 3, 6, 7].map((k) => sleeper(`agent-${k}` as AgentId, bedOf(g, crowd && k === 2 ? 1 : k))),
              at(g, 'agent-4', { x: 14, y: lane }, 90, 'walk'),
              at(g, 'agent-5', { x: BIG.well.x - 1, y: BIG.well.y }, 90, 'idle'),
              at(g, 'agent-8', at8, toward(at8, door8), 'idle'),
              at(g, 'agent-9', { x: 26, y: lane + 0.6 }, 0, 'sit'),
              at(g, 'agent-10', { x: 10, y: between }, 90, 'walk'),
            ],
            zombies.map((p, k) => zombie(g, `z${k + 1}`, p)),
          );
        },
        camera: crowd
          ? { at: [home1.x - 0.7, home1.y + 1.7], from: [0.5, 6, -3.6], hour: 22, phase: 'night' }
          : { at: [20, 48], from: [8, 24, -26], hour: 22, phase: 'night' } };
    }
  }
}

const scenes = new Map<SceneName, DemoScene>();
/** The scene called `name`, or null for a name that is none of NAMES. */
export function sceneOf(name: string): DemoScene | null {
  if (!(NAMES as readonly string[]).includes(name)) return null;
  const n = name as SceneName;
  let scene = scenes.get(n);
  if (!scene) scenes.set(n, (scene = build(n)));
  return scene;
}

// ---------- the lineup (`&lineup=`, Task 8.0c): the five side by side, each in a pose; Task 5.4 makes the moving ones move ----------

/**
 * What a body in the lineup can be shown doing: any anim, climbing down (Task 5.4), a job or lying knocked down (Task 5.6),
 * or falling down dead (`fall`, Task 5.7 fix round 1).
 */
export type LineupPose = AnimState | 'climb_down' | FrameAct | 'fall';
const ACTS: readonly FrameAct[] = [...WORK_KINDS, 'knocked'];
export const LINEUP_POSES: readonly LineupPose[] = [
  'idle', 'walk', 'run', 'swim', 'climb', 'jump', 'carry', 'sleep', 'dead', 'sit', 'crouch', 'climb_down', ...ACTS, 'fall',
];
const isAct = (pose: LineupPose): pose is FrameAct => (ACTS as readonly string[]).includes(pose);

/** Where the lineup stands by default (map metres, the Full island), and how far apart the five stand (metres). */
const LINEUP_HOME: XY = { x: 0, y: 30 };
export const LINEUP_GAP = 1.6;
/**
 * Other spots for the lineup (`&at=<name>`, Task 5.6): `pond`, on the north edge of the Full island's pond, where the first
 * of the five (facing south, to the camera) has the pond 2.75 m ahead for a fishing line, and the stream that feeds it
 * runs between the second and the third.
 */
export const LINEUP_SPOTS: Readonly<Record<string, XY>> = { pond: { x: -4.45, y: -1.25 } };

/** The middle of the lineup for `&at=` (`raw`): a named spot, or its own spot for none or an unknown name. */
export function lineupSpot(raw: string | null): XY {
  return raw !== null && Object.prototype.hasOwnProperty.call(LINEUP_SPOTS, raw) ? { ...LINEUP_SPOTS[raw] } : { ...LINEUP_HOME };
}

/** How many stand in the lineup (`&count=`, Task 3.11): a whole number from 1 to AGENT_LIMIT, else the five. */
export function lineupCount(raw: string | null): number {
  const n = Number(raw);
  return raw !== null && raw.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= AGENT_LIMIT ? n : 5;
}

/** Where the `i`th of `count` (the five by default) stands across the lineup, centred on its spot (map x, metres). */
export function lineupX(spot: XY, i: number, count = 5): number {
  return spot.x + (i - (count - 1) / 2) * LINEUP_GAP;
}

/**
 * The lineup's moving poses (Task 5.4: steps follow the distance a body covers, so a body standing on the spot would not
 * step): a walker, a runner and a swimmer go towards the camera at the sim's speed and are back at the start at once each
 * `loop` seconds; a climber goes a metre up, or down, at the sim's climbing speed; a jumper jumps every `loop` seconds,
 * `takeOff` into it. Loops end on a frame (every 0.2 s).
 */
const LINEUP_MOVES = {
  walk: { speed: 1.4, loop: 1.0 }, run: { speed: 3.5, loop: 0.6 }, swim: { speed: 0.8, loop: 1.0 },
  climb: { speed: 0.5, loop: 2.0 }, climb_down: { speed: 0.5, loop: 2.0 }, jump: { loop: 1.2, takeOff: 0.2 },
} as const;

/**
 * A body that falls (Task 5.7 fix round 1) stands for the first `at` seconds of every `loop` and lies dead for the rest: in
 * the picture's play (from 6000 s, 16 frames 0.2 s apart) it drops dead on the last frame, so its picture catches the fall.
 */
const LINEUP_FALL = { loop: 4, at: 3.2 } as const;

/** The seconds after which a lineup pose is back where it started at once, or null for one that stands (or comes back by itself, a jump). */
export function lineupLoop(pose: LineupPose): number | null {
  return pose in LINEUP_MOVES && pose !== 'jump' ? LINEUP_MOVES[pose as keyof typeof LINEUP_MOVES].loop : null;
}

/**
 * Where a body in the lineup is at island time `t`: how far from its spot towards the camera (`dy`, metres south), how high
 * over the ground (`dh`), and in what anim (climbing down is a climb whose frames go down; a jumper is `idle` between jumps).
 * A job or a knocked-down body is an `act` over a body that stands (Task 5.6), as a run's frames carry it.
 */
export function lineupMove(pose: LineupPose, t: number): { dy: number; dh: number; anim: AnimState; act?: FrameAct } {
  const into = (loop: number): number => (t + 1e-6) % loop;          // a frame that ends a loop starts the next one
  switch (pose) {
    case 'walk': case 'run': case 'swim': {
      const m = LINEUP_MOVES[pose];
      return { dy: m.speed * (into(m.loop) - m.loop / 2), dh: 0, anim: pose };
    }
    case 'climb': return { dy: 0, dh: LINEUP_MOVES.climb.speed * into(LINEUP_MOVES.climb.loop), anim: 'climb' };
    case 'climb_down': {
      const m = LINEUP_MOVES.climb_down;
      return { dy: 0, dh: m.speed * (m.loop - into(m.loop)), anim: 'climb' };
    }
    case 'jump': {
      const air = into(LINEUP_MOVES.jump.loop) - LINEUP_MOVES.jump.takeOff - 1e-6;
      return air > 1e-9 && air < FLIGHT ? { dy: 0, dh: jumpLift(air), anim: 'jump' } : { dy: 0, dh: 0, anim: 'idle' };
    }
    case 'fall': return { dy: 0, dh: 0, anim: into(LINEUP_FALL.loop) >= LINEUP_FALL.at ? 'dead' : 'idle' };
    default: return isAct(pose) ? { dy: 0, dh: 0, anim: 'idle', act: pose } : { dy: 0, dh: 0, anim: pose };
  }
}

// ---------- the burst picture (`&lineup=idle&burst=chips,stone,…`, Task 5.5): one burst of each kind, side by side ----------

/** The burst kinds named by `&burst=` (unknown names dropped), in the order given. */
export function burstKinds(raw: string | null): ParticleKind[] {
  if (raw === null) return [];
  return raw.split(',').filter((k): k is ParticleKind => Object.prototype.hasOwnProperty.call(BURSTS, k));
}

/** Where the `i`th of `n` bursts goes: 0.6 m apart in a row across the lineup, `front` m south of it (map metres). */
export function burstSpot(i: number, n: number, lineup: XY, front = 1.0): XY {
  return { x: lineup.x + (i - (n - 1) / 2) * 0.6, y: lineup.y + front };
}

/** The picture: a close camera (5.2 m in front, a little up), the clouds run for 0.15 s. */
export const BURST_PICTURE = { from: [0, 1.4, 5.2] as [number, number, number], step: 0.15 };
