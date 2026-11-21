import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { AgentId, RunConfig } from '../../../shared/config';
import type { GeneratedWorld, Item, WorldObject } from '../../../shared/entities';
import type { AnimState, Frame, FrameAct, SpeechVolume } from '../../../shared/events';
import type { Expression } from '../../../shared/expression';
import { bearingDeg, type Pos, type XY } from '../../../shared/geometry';
import type { WorldFx } from '../../../shared/fx';
import { HOLD_SECONDS, type FeedGestureKind, type LiveState } from '../../../shared/live';
import type { WorldDelta } from '../../../sim/world';
import { B, BLOCKS } from '../../../shared/blocks';
import { phaseAt } from '../../../sim/clock';
import { CELL, type VoxelGrid } from '../../../sim/voxels';
import { generateWorld } from '../../../sim/worldgen';
import { AgentModel, ZombieModel, agentCss, type BodyPose } from './agentModel';
import { lerpBearing } from './bearing';
import { BoatLayer, underDeck } from './boatLayer';
import { BoltLayer } from './boltLayer';
import { BuildingLooks, buildingDecor } from './buildingDecor';
import { buildingsOf, type Building } from './buildings';
import { clampOrbit, FULL_LAND_RADIUS, homePose, keyMove, landRadius, type OrbitLimits } from './camera';
import {
  LUNGE, STRIKE, addHit, aimWeight, freshHits, hitDelay, leavingZombies, nearestZombie, overdueZombies, presentCount,
  startsCrumbling, stepHits, strikeStyle, strikeWaiting, type Hit,
} from './combatMotion';
import { chunksTouchedBy, decorChunk } from './decor';
import { DecorLayer } from './decorLayer';
import { easeInOut } from './easing';
import { FireLayer } from './fireLayer';
import { ParticleLayer, type ParticleKind } from './particles';
import { FollowState } from './followState';
import { LIES_IN_BED, bedPlaces, chestHiddenCells, hiddenChange, type FoundBody } from './furniture';
import { CYCLE_M, MAX_CYCLE_PER_FRAME } from './gait';
import { dueFx, enqueueFx, frameJumps, FX_STALE } from './fxQueue';
import { GroundShadows, groundBelow } from './groundShadows';
import { ItemLayer, ObjectLayer } from './itemModels';
import { Labels } from './labels';
import { lieHeading } from './lying';
import { CHUNK, meshChunk, type MeshData } from './mesher';
import { NightSweep, NIGHT_SWEEP_MS } from './nightSweep';
import { placeProps, propsTouched, type Prop } from './placeProps';
import { between, snapLift, stepMotion, stillMotion, zombieHeight, type AgentMotion, type Between } from './motionState';
import { FISH_CAST, SEA_SURFACE, fishedWater, fishingSpot } from './workPoses';
import { NoteLayer, type NoteInstrument } from './noteLayer';
import { CUT, RoofFades, chooseCuts, fadeWithRoofs, zoneOf, type ZoneFadeUniform, type ZoneOf } from './roofCut';
import { TagSight, lineBlocked } from './sightLine';
import { Sky, shadowMapSize } from './sky';
import { releaseContext, watchContextRestore } from './glContext';
import { WaterSurface } from './water';

/** Island seconds the picture runs behind the newest frame, so there is always a frame on each side. */
export const RENDER_DELAY = 0.25;
/**
 * While the island loads, chunks are built in slices of about this long (ms) between yields to the event loop, so the
 * screen stays responsive. Task 8.0e: by time rather than by count, with no timer clamp, so the richer chunks load as fast.
 */
const LOAD_SLICE_MS = 24;
const FOLLOW_DISTANCE = 16;
/**
 * A new follow glides in (Task 8.1): each frame the point the camera looks at closes this share per second of the gap to
 * the agent, exponentially, the camera moving with it, so the distance stays the owner's (Ruling KH). Once there, or as
 * soon as the owner drags or turns the wheel, it keeps exactly on the agent. Reduced motion: it is there at once.
 */
const FOLLOW_RATE = 5;
/**
 * The view an island opens with, and the one "Reset view" goes back to, until its island is known: the Full island's, from
 * the south-east, 60 m up, at the centre. Each island then gets its own, as far away as fits its land (audit P1-5, homePose).
 */
const FIRST_HOME = homePose(FULL_LAND_RADIUS);
/** "Reset view" glides home in this long (ms), on the strong ease-in-out; with reduced motion it is there at once. */
const RESET_MS = 450;
/** How often (ms) each name tag looks whether a wall, a roof or the ground hides its agent from the camera (Task 8.1). */
const SIGHT_EVERY_MS = 100;
/** The island's shadows are drawn again at most this often (ms) while the light moves or the island changes. */
const SHADOW_EVERY_MS = 100;
/** Where the held clock of `stepFor` starts (ms): far after any real clock reading a page has made, and always the same. */
const STEP_EPOCH_MS = 1_000_000;
/** A chunk whose blocks all lie below this height (metres) is sea floor: it casts no shadow. */
const SEA_FLOOR_TOP = -0.3;
/** How many decoration regions are drawn per frame once the island has loaded (Big has 64, Full 16). */
const DECOR_REGIONS_PER_FRAME = 6;
/** How wide (metres) the soft patch of shadow under a body is. */
const BODY_SHADOW = 0.75;
const SEABED_COLOUR = BLOCKS[B.Sand].color;       // matches the voxel sea floor at the grid's edge
/** A shot of fire lands this high above where it went (metres); it leaves the shooter's hands at its own height (handsUp). */
const HIT_UP = 0.6;
/**
 * A hit's sparks (Task 5.7) fly from where the blow meets the body: its chest, this far (metres) in from its middle towards
 * the one who struck it, back towards them and up.
 */
const SPARK_FRONT = 0.2;
/** How long a swing lasts (seconds): the attacker turns back to its frames' facing by then. */
const SWING_SECONDS = STRIKE.windup + STRIKE.strike + STRIKE.recover;
/** A zombie lunging turns to the one it lunges at this fast (a share of the gap a second). */
const LUNGE_TURN = 15;
/**
 * How far in front of its middle a body's front is (metres), where a zombie's lunging hands stop (fix round 1): an agent's
 * chest, or the face of anything else it strikes.
 */
const FRONT = { agent: 0.2, other: 0.1 };
/** Which way a hit pushes a body (three.js x and z, a unit vector): away from the blow. */
interface Away { x: number; z: number }

interface Sample { t: number; x: number; y: number; h: number; facing: number; anim: AnimState; act?: FrameAct }
/** An agent in view. Task 5.4: `motion`, how it moves between its frames (`stepMotion`'s state). */
interface AgentView {
  model: AgentModel; samples: Sample[]; pos: THREE.Vector3; anim: AnimState; act: FrameAct | null;
  motion: AgentMotion;
  /** How high its hop up or down a step lifts it now (metres, in `pos`): the camera following it leaves it out, so the view doesn't bob. */
  hop: number;
  /** Metres run since its last puff of dust (Task 5.5). */
  dustM: number;
  /**
   * While it is drawn fishing (Task 5.6), found as the fishing starts: the bearing of the water it fishes in, which it turns
   * to face (Ruling LW; null: none found), and where its bobber floats (null: no water, so no line). Null when it isn't fishing.
   */
  fish: { heading: number | null; spot: Pos | null } | null;
  /** Task 5.7: while it swings, whom at and how far into the swing (real seconds); it turns to face them. */
  aim: { target: string; t: number } | null;
  /** Which way its last hit pushes it (the model says how far). */
  away: Away;
  /** Task 5.9: where its frames put it this frame and its pose before motion (null: no frames), found before any is drawn. */
  now: { at: Between; pose: BodyPose; inBoat: boolean } | null;
  /** Task 5.12: the island time of a rescue lift whose frame after has not come yet (null: none), so it is drawn as a snap. */
  lift: number | null;
}
/** The points along a lying body (metres back from its feet) that another body lying down keeps clear of (Task 5.9). */
const LYING_POINTS = [0, 0.45, 0.9, 1.35, 1.8];
interface ZombieSample { t: number; x: number; y: number; h: number }
/**
 * A zombie in view: where the frames put it, and which way it faces (from where it is going; frames carry no heading).
 * Task 5.4: the height it is drawn at (on the ground under it, eased; null until its first frame) and where it was last
 * drawn, for its steps.
 */
interface ZombieView {
  model: ZombieModel; samples: ZombieSample[]; facing: number; moving: boolean; drawnH: number | null; last: { x: number; z: number } | null;
  /**
   * Task 5.7: the island time of the first frame without it (null while the frames have it): it is drawn where it last was
   * until the picture reaches then, and crumbles once its last hit has landed. `aim`: while it lunges, at whom and how far
   * in (real seconds). `away`: which way its last hit pushes it.
   */
  goneAt: number | null;
  /** The real time (ms) it left the frames (fix round 1): one that has waited OVERDUE_MS without crumbling goes at once. */
  leftMs: number | null;
  aim: { target: string; t: number } | null;
  away: Away;
}
/** Metres per island second below which a zombie counts as standing. */
const ZOMBIE_STILL = 0.15;
/** A chunk's meshes: its roofs are a mesh of their own, so they can fade (Task 5.8). */
interface ChunkView { opaque: THREE.Mesh | null; water: THREE.Mesh | null; roof: THREE.Mesh | null }
/** An onsen pool, where a swimming agent soaks (map metres). */
interface Pool { x: number; y: number; r: number }
/** What `load` builds an island from: the run's setup, the blocks edited since, its items, objects and agents, and its fires. */
interface IslandState { config: RunConfig; edits: [number, number][]; items: Item[]; objects: WorldObject[]; frame: Frame; fires?: number[] }

/** Lets the event loop run (a message, not a timer: nested zero timers are clamped to 4 ms each). */
const yieldToEventLoop = (): Promise<void> => new Promise((r) => {
  const ch = new MessageChannel();
  ch.port1.onmessage = () => { ch.port1.close(); r(); };
  ch.port2.postMessage(null);
});

/**
 * An agent with nothing drawn yet, or after a jump in time (Task 5.4): its next pose is drawn at once, with no steps or turn
 * before it, and a fisher looks for its water again (Task 5.6).
 */
const resetMotion = (a: Pick<AgentView, 'motion' | 'hop' | 'dustM' | 'fish' | 'aim'>): void => {
  a.motion = stillMotion(); a.hop = 0; a.dustM = 0; a.fish = null; a.aim = null;
};

function geometryOf(m: MeshData): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
  g.setAttribute('color', new THREE.BufferAttribute(m.colors, 3));
  g.setIndex(new THREE.BufferAttribute(m.indices, 1));
  g.computeBoundingSphere();
  return g;
}

/** The live 3D island: voxel terrain, sea, sky, agents, items, labels and speech, with an orbit camera. */
export class WorldView {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(50, 1, 0.1, 5000);
  private readonly controls: OrbitControls;
  private readonly sky: Sky;
  private readonly items: ItemLayer;
  private readonly objects: ObjectLayer;
  private readonly boats: BoatLayer;
  private readonly pools = new Map<string, Pool>();
  /** The wells, whose water is not for fishing (Ruling LW, as the sim's `waterNear`). */
  private readonly wells = new Map<string, Pool>();
  private readonly fires: FireLayer;
  /** Notes over agents playing music (Task 7.4). */
  private readonly notes: NoteLayer;
  /** Shots of fire (Task 7.9): a fireball from the shooter to where it went. */
  private readonly bolts: BoltLayer;
  /** Wood chips, dust, splashes and the like (Task 5.5). */
  private readonly particles: ParticleLayer;
  private readonly foot = new THREE.Vector3();
  private readonly labels: Labels;
  private readonly reducedMotion: boolean;
  /** The light's quick sweep to dawn while the night is skipped (Task 2.7, Ruling ME): it draws the sky meanwhile, not the clock. */
  private readonly nightSweep: NightSweep;
  private readonly terrain = new THREE.Group();
  private readonly opaqueMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  /**
   * Seeing inside (Task 5.8, P5): the island's generated buildings, which of their roofs are cut, and each roof's fade, which
   * the roofs' material (the terrain's, dithered away by its zone's fade), their shadow and the decorations' boxes share.
   */
  private buildings: Building[] = [];
  private readonly buildingZone = new Map<string, number>();
  private zones: ZoneOf | null = null;
  /** Task 5.10: who lives in each building now (from the live home objects), and which pieces an edit changes. */
  private looks = new BuildingLooks([]);
  private readonly cutIds = new Set<string>();
  private readonly cutZones = new Set<number>();
  private readonly roofFades = new RoofFades();
  private readonly zoneFade: ZoneFadeUniform = { value: this.roofFades.fade };
  private readonly roofMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  private readonly roofDepthMat = new THREE.MeshDepthMaterial();
  /** The sea and the voxel water, with one gentle ripple (Task 8.0e). */
  private readonly water: WaterSurface;
  private readonly sea: THREE.Mesh;
  private readonly seabed: THREE.Mesh;
  /** Tufts, hanging leaves, window and door frames, sills and eaves (Task 8.0e). */
  private readonly decor: DecorLayer;
  /** Soft shadows under the agents and the zombies (Task 8.0e). */
  private readonly bodyShadows: GroundShadows;
  /** True when the island's shadows need drawing again; they are drawn at most every SHADOW_EVERY_MS. */
  private shadowWanted = true;
  private shadowAt = -Infinity;
  /** How many times the island's shadows have been drawn (for e2e and dev tools). */
  private shadowDraws = 0;
  /** The island day's length (island seconds), for a sapling's growth. */
  private dayLengthSec = 3600;

  private grid: VoxelGrid | null = null;
  /**
   * Task 5.9: each chest's cells, and all of them, which the chunks are meshed without (MeshOptions.hidden): the chests are
   * drawn as meshes of their own (ObjectLayer). A chest that comes or goes remeshes the chunks its cells touch.
   */
  private readonly chestCells = new Map<string, number[]>();
  private hidden: ReadonlySet<number> = new Set();
  /**
   * Task 5.11: the place props as drawn now, the cells they hide (meshed without, with the chests'), and the generated
   * places and objects they come from, to work them out again when an edit falls near one.
   */
  private propBoxes: Prop[] = [];
  private propHidden: number[] = [];
  private propSource: Pick<GeneratedWorld, 'places' | 'objects'> | null = null;
  /** Task 5.12: the props the island was made with (before its edits), and whether an edit since asks for them again. */
  private propsMade: Prop[] = [];
  private propsDirty = false;
  private chunks = new Map<number, ChunkView>();
  private readonly dirtyChunks = new Set<number>();
  private readonly agents = new Map<AgentId, AgentView>();
  private readonly zombies = new Map<string, ZombieView>();
  /** The agents holding hands now (Task 8.0c): the holder and the one held, from the live state. */
  private readonly holds = new Set<AgentId>();
  /**
   * Whether the live state has given holds (Task 5.3, as `liveFaces`): until it has (a replay, the world demo), holding
   * hands is drawn from its gesture for HOLD_SECONDS of island time, `from` and `until` being island times.
   */
  private liveHolds = false;
  private readonly replayHolds = new Map<AgentId, { from: number; until: number }>();
  /** Strikes, gestures and shots of fire waiting for the picture to reach them (Task 5.3, `queueFx`), and how many played. */
  private fxQueue: WorldFx[] = [];
  private readonly fxCounts: Record<WorldFx['kind'], number> = { strike: 0, gesture: 0, bolt: 0, lift: 0 };
  /** Hits on their way to landing (Task 5.7): at the end of a swing or a lunge, or as a fireball arrives (real seconds). */
  private hits: Hit[] = [];
  /** What each agent holds, oldest first: all of it from `setHeld`, one agent's at a time from a saved frame (Task 5.3). */
  private heldLists: Partial<Record<AgentId, readonly { id: string; kind: string }[]>> = {};
  /** Where each object stands, for a shot of fire at it (Task 5.3); trees too, which the voxels draw. */
  private readonly objectPos = new Map<string, Pos>();
  /**
   * The faces the live state gave (Task 8.0d), once it has given any: the live view's faces come only from there (Ruling
   * IW). A view that is given none (a replay, the world demo) shows the body's own state from its frames instead: asleep
   * while it sleeps, dead while it lies dead, neutral otherwise.
   */
  private liveFaces = false;
  private newestT = -Infinity;
  private newestAt = 0;
  private renderT = 0;
  private rate = 1;
  private loadToken = 0;
  private loading = false;
  private pendingDeltas: [WorldDelta, number | undefined, boolean][] = [];
  /** How many block edits world changes have brought to the island since it loaded (for e2e and dev tools). */
  private editedBlocks = 0;
  private readonly tmpHead = new THREE.Vector3();
  private readonly tmpStep = new THREE.Vector3();
  /** The camera's limits for this island (Task 8.1): over the island, above the ground, never from below. */
  private readonly limits: OrbitLimits = {
    minDistance: 3, maxDistance: 420, maxPolar: Math.PI * 0.47, reach: 60, clearance: 0.6,
    groundAt: (x, z) => (this.grid ? this.grid.standH(x, z) : 0),     // the ground and walls; roofs and tree tops can be gone under
  };
  /** The view this island opens with and "Reset view" goes back to (audit P1-5): set from its land when it loads. */
  private readonly homeTarget = new THREE.Vector3().copy(FIRST_HOME.target as THREE.Vector3Like);
  private readonly homeCamera = new THREE.Vector3().copy(FIRST_HOME.camera as THREE.Vector3Like);
  /** Whether an island has loaded into this view: a later load (a replay going back) keeps the owner's camera. */
  private homed = false;
  /** The setup of the island the home view was measured for (`setHome`), so a reload of it does not measure it again. */
  private homeWorld: string | null = null;
  /** A follow just started: the point the camera looks at glides to the agent (only it: the distance is the owner's). */
  private gliding = false;
  /** "Reset view" on its way home: where it set off from, and when. */
  private homing: { target: THREE.Vector3; camera: THREE.Vector3; at: number } | null = null;
  /** How many times the camera was held within its limits (for e2e and dev tools). */
  private clamps = 0;
  /** Each tag's sight (Task 8.1): hidden while its agent is behind a wall, a roof or a hill. */
  private readonly sights = new Map<AgentId, TagSight>();
  private sightAt = -Infinity;
  private readonly behind = new Set<AgentId>();

  private readonly following = new FollowState();
  private pickAgent: ((id: AgentId) => void) | null = null;
  private escUnfollow: (() => void) | null = null;
  private pickPoint: ((p: XY) => void) | null = null;
  private down: { x: number; y: number } | null = null;
  private readonly raycaster = new THREE.Raycaster();
  private readonly resize: ResizeObserver;
  /**
   * The canvas's size in CSS pixels as last fitted (Task 5.12): read when it is resized, never each frame. Read each frame,
   * after the live screen has changed the page, it forced the whole page's layout then and there: 2-3 ms a frame with
   * ten agents' cards, the main cost of ten agents drawing slower than five.
   */
  private size = { w: 0, h: 0 };
  private readonly cleanups: (() => void)[] = [];

  private fpsFrames = 0;
  private fpsSince = performance.now();
  private lastTick = performance.now();
  private currentFps = 0;
  private disposed = false;
  /** The CPU time of the last 120 ticks (ms), for `frameStats`. */
  private readonly tickTimes: number[] = [];
  /** While `stepFor` holds the loop: the animation loop is stopped and every tick runs on a clock of its own. */
  private held = false;
  /** The held clock's time (ms): it starts at a fixed value, so a picture is the same every time. */
  private heldMs = STEP_EPOCH_MS;

  constructor(private readonly canvas: HTMLCanvasElement, opts: { reducedMotion: boolean; overlay: HTMLElement }) {
    this.reducedMotion = opts.reducedMotion;
    this.nightSweep = new NightSweep(this.reducedMotion ? 0 : NIGHT_SWEEP_MS);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    // Soft shadows (Task 8.0e): one map over the whole island, drawn again only when the light moves or the island changes.
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.sky = new Sky(this.scene, this.reducedMotion);
    this.items = new ItemLayer(this.scene);
    this.objects = new ObjectLayer(this.scene, this.reducedMotion);
    this.boats = new BoatLayer(this.scene);
    this.fires = new FireLayer(this.scene, this.reducedMotion);
    this.notes = new NoteLayer(this.scene, this.reducedMotion);
    this.bolts = new BoltLayer(this.scene, this.reducedMotion);
    this.particles = new ParticleLayer(this.scene, this.reducedMotion);
    this.labels = new Labels(opts.overlay, this.reducedMotion);
    fadeWithRoofs(this.roofMat, this.zoneFade, 'draw');
    fadeWithRoofs(this.roofDepthMat, this.zoneFade, 'shadow');
    this.decor = new DecorLayer(this.scene, this.reducedMotion, CHUNK * CELL, this.zoneFade);
    this.bodyShadows = new GroundShadows(this.scene);
    this.water = new WaterSurface(this.reducedMotion);
    this.scene.add(this.terrain);

    // The sea: a large translucent plane just under h = 0 over a sandy seabed that reaches the horizon.
    this.sea = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000).rotateX(-Math.PI / 2), this.water.sea);
    this.sea.position.y = SEA_SURFACE;
    this.sea.renderOrder = 2;
    this.sea.receiveShadow = true;
    this.seabed = new THREE.Mesh(new THREE.PlaneGeometry(8000, 8000).rotateX(-Math.PI / 2),
      new THREE.MeshLambertMaterial({ color: SEABED_COLOUR }));
    this.scene.add(this.sea, this.seabed);

    // Default view: from the south-east, 60 m up, looking at the island centre.
    this.camera.position.copy(this.homeCamera);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.copy(this.homeTarget);
    this.controls.enableDamping = !this.reducedMotion;
    this.controls.dampingFactor = 0.12;
    this.controls.minDistance = this.limits.minDistance;
    this.controls.maxDistance = this.limits.maxDistance;
    this.controls.maxPolarAngle = this.limits.maxPolar;
    this.controls.screenSpacePanning = false;          // a pan slides across the island, never down into it
    // A drag or the wheel takes over at once from "Reset view" and from a follow's glide (Ruling KH).
    this.controls.addEventListener('start', () => { this.homing = null; this.gliding = false; });
    this.controls.update();

    this.warmShaders();
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(canvas);
    this.fit();
    this.listen();
    this.renderer.setAnimationLoop(() => this.tick());
  }

  get fps(): number { return this.currentFps; }

  /**
   * The frame cost now (Task 5.1), for the performance gate: the fps of the last second, the median CPU time of the last
   * 120 ticks, and the draw calls and triangles of the last render.
   */
  get frameStats(): { fps: number; tickMs: number; drawCalls: number; triangles: number } {
    const sorted = [...this.tickTimes].sort((a, b) => a - b);
    const tickMs = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0;
    const { calls, triangles } = this.renderer.info.render;
    return { fps: this.currentFps, tickMs, drawCalls: calls, triangles };
  }

  /**
   * Pictures that are the same every time (Task 5.1): stops the animation loop, runs `round(seconds × fps)` ticks on a
   * clock of its own (each 1/fps long), then renders once. The clock starts at the same value at the first call, so the
   * water, the breeze and every blend stand at the same point whenever it is called (and every body's breath and look-round
   * start again, Task 5.4); it carries on from there on the next.
   * `resumeLoop` gives the real clock back.
   */
  stepFor(seconds: number, fps = 60): void {
    if (this.disposed) return;
    if (!this.held) {
      this.held = true;
      this.renderer.setAnimationLoop(null);
      this.newestAt = this.heldMs / 1000 - 1;          // the newest frame is old by this clock: the picture clock settles on it
      this.lastTick = this.heldMs;
      this.fpsSince = this.heldMs;
      for (const a of this.agents.values()) a.model.settle();   // every breath and look-round from its start (Task 5.4)
      this.rate = 1;                                     // frames pushed now are timed on this clock, not by how late the real one ran
    }
    const n = Math.max(1, Math.round(seconds * fps));
    for (let i = 0; i < n; i++) {
      this.heldMs += 1000 / fps;
      this.tick(this.heldMs);
    }
  }

  /** Gives the real clock and the animation loop back after `stepFor`. */
  resumeLoop(): void {
    if (this.disposed || !this.held) return;
    this.held = false;
    const now = performance.now();
    this.lastTick = now;
    this.fpsSince = now;
    this.fpsFrames = 0;
    this.newestAt = now / 1000;
    this.shadowAt = -Infinity;
    this.sightAt = -Infinity;
    this.renderer.setAnimationLoop(() => this.tick());
  }

  /** How many cells burn in view (for e2e and dev tools). */
  get fireCount(): number { return this.fires.count; }

  /** How many burning cells are drawn (Task 5.12: none on a cut roof), for e2e and dev tools. */
  get firesDrawn(): number { return this.fires.drawn; }

  /** The place props drawn now (Task 5.11; Task 5.12, for e2e and dev tools): kind, middle (three.js metres) and size. */
  get propPieces(): { kind: string; x: number; y: number; z: number; sx: number; sy: number; sz: number }[] {
    return this.propBoxes.map(({ kind, x, y, z, sx, sy, sz }) => ({ kind, x, y, z, sx, sy, sz }));
  }

  /** The cells the props hide (the market's flat awning; Task 5.12, for e2e and dev tools). */
  get propHiddenCells(): number[] { return [...this.propHidden]; }

  /** How many zombies are in view (for e2e and dev tools): not those the frames no longer have, crumbling to sand (Task 5.7). */
  get zombieCount(): number { return presentCount(this.zombies.values()); }

  /** How many boats are in view (for e2e and dev tools). */
  get boatCount(): number { return this.boats.count; }

  /** How many block edits world changes have brought to the island since it loaded (for e2e and dev tools). */
  get blockEdits(): number { return this.editedBlocks; }

  /** The island's look (Task 8.0e), for e2e and dev tools: shadows on, how often drawn, the decorations, the water and breeze clocks. */
  get look(): { shadows: boolean; shadowDraws: number; decor: number; bodyShadows: number; waterTime: number; swayTime: number } {
    return {
      shadows: this.renderer.shadowMap.enabled, shadowDraws: this.shadowDraws, decor: this.decor.count,
      bodyShadows: this.bodyShadows.count, waterTime: this.water.time, swayTime: this.decor.swayTime,
    };
  }

  /** How many times the camera has been held within its limits (for e2e and dev tools). */
  get cameraClamps(): number { return this.clamps; }

  /** The buildings whose roofs are fading or gone now (Task 5.8), by their door's id, and how far (1: gone), for e2e and dev tools. */
  get roofCuts(): { id: string; fade: number }[] {
    return this.buildings.slice(0, CUT.zones).flatMap((b, z) => (this.roofFades.fade[z] > 0 ? [{ id: b.id, fade: this.roofFades.fade[z] }] : []));
  }

  /** A generated building's own pieces now, by its door's id (Task 5.10 fix round 1, for e2e and dev tools): kind and colour. */
  buildingPieces(id: string): { kind: string; colour: number }[] {
    return this.decor.buildingPieces(id).map((d) => ({ kind: d.kind, colour: d.colour }));
  }

  /** How many strikes, gestures, shots of fire and (Task 5.12) rescue lifts have played since the view opened (Task 5.3, for e2e and dev tools). */
  get fxPlayed(): Record<WorldFx['kind'], number> { return { ...this.fxCounts }; }

  /** Where an agent is drawn now (map metres), or null while it is not drawn (Task 5.12, for e2e and dev tools). */
  drawnPosition(id: AgentId): Pos | null {
    const a = this.agents.get(id);
    return a?.model.root.visible ? { x: a.pos.x, y: a.pos.z, h: a.pos.y } : null;
  }

  /** The kinds of what an agent holds, oldest first, as its hands are given them (its model draws the newest two; Task 5.3). */
  heldShown(id: AgentId): string[] { return (this.heldLists[id] ?? []).map((h) => h.kind); }

  /** How far the camera is from the agent it follows, or null when it follows nobody (for e2e and dev tools). */
  get followDistance(): number | null {
    const id = this.following.id;
    const a = id ? this.agents.get(id) : undefined;
    return a ? this.camera.position.distanceTo(a.pos) : null;
  }

  /**
   * Builds the island for a run: the generated world plus its edits, then items, objects and agents. If any of it throws
   * (final review M1), the view stops loading, so later deltas apply to nothing instead of queueing without end; a load a
   * newer one overtook leaves that one's state alone.
   */
  async load(s: IslandState, onProgress?: (p: number) => void): Promise<void> {
    const token = ++this.loadToken;
    this.loading = true;
    this.following.loadStarted();
    this.pendingDeltas = [];
    this.fxQueue = [];
    this.hits = [];
    this.replayHolds.clear();
    this.clearTerrain();
    try {
      await this.build(s, token, onProgress);
    } catch (error) {
      if (token === this.loadToken && this.loading) {
        this.loading = false;
        this.pendingDeltas = [];
        this.following.loadEnded(() => false);
      }
      throw error;
    }
  }

  /** `load`'s work: returns early, leaving everything to the newer load, once another load has started. */
  private async build(s: IslandState, token: number, onProgress?: (p: number) => void): Promise<void> {
    const gen = generateWorld(s.config.world);
    const grid = gen.grid;
    // Task 5.12: the props the island was made with, before its edits, so mending a support brings back a prop gone since.
    this.propSource = { places: gen.places, objects: gen.objects };
    const made = s.edits.length ? placeProps({ grid, ...this.propSource }, buildingsOf(gen.objects)).boxes : null;
    for (const [cell, b] of s.edits) grid.data[cell] = b;
    this.grid = grid;
    // Its chests' cells, before any chunk is meshed, so each chunk is meshed once with them hidden (Task 5.9).
    this.chestCells.clear();
    for (const o of s.objects) this.noteChest(o);
    // The generated island's buildings (Task 5.8), from the doors it was made with: a door smashed since leaves its house.
    this.buildings = buildingsOf(gen.objects);
    this.buildingZone.clear();
    this.buildings.forEach((b, z) => { if (z < CUT.zones) this.buildingZone.set(b.id, z); });
    this.zones = this.buildings.length ? zoneOf(this.buildings, grid.dims) : null;
    this.decor.setZones(this.zones);
    this.looks = new BuildingLooks(this.buildings);
    // Task 5.11: the places' and the town's props, from the generated places and objects and the grid as it stands; the
    // cells they hide (the market's flat awning) with the chests', before any chunk is meshed.
    const props = placeProps({ grid, ...this.propSource }, this.buildings);
    this.propBoxes = props.boxes;
    this.propHidden = props.hidden;
    this.propsMade = made ?? props.boxes;
    this.propsDirty = false;
    this.hidden = new Set([...chestHiddenCells(s.objects), ...props.hidden]);
    this.cutIds.clear();
    this.cutZones.clear();
    this.roofFades.reset();
    this.limits.reach = (Math.max(grid.dims.nx, grid.dims.ny) * CELL) / 2;
    this.setHome(grid, JSON.stringify(s.config.world));
    this.editedBlocks = 0;
    this.fires.set(grid, s.fires ?? []);
    this.fires.hideWhere(this.zones ? this.onCutFire : null);                    // Task 5.12: none drawn on a cut roof
    this.seabed.position.y = grid.dims.h0 + 2 * CELL - 0.05;
    this.dayLengthSec = s.config.dayLengthMinutes * 60;
    const { nx, ny, nh, x0, y0, h0 } = grid.dims;
    this.decor.setOrigin(x0, y0);
    const bounds = new THREE.Box3(new THREE.Vector3(x0, h0, y0), new THREE.Vector3(x0 + nx * CELL, h0 + nh * CELL, y0 + ny * CELL));
    // About 9 cm of island per shadow texel, within what the graphics card allows (Task 8.0e fix round 1).
    this.sky.fitShadows(bounds, shadowMapSize(nx * CELL, this.renderer.capabilities.maxTextureSize));

    const cxN = Math.ceil(grid.dims.nx / CHUNK), cyN = Math.ceil(grid.dims.ny / CHUNK);
    let done = 0;
    let slice = performance.now();
    for (let cy = 0; cy < cyN; cy++) {
      for (let cx = 0; cx < cxN; cx++) {
        this.buildChunk(cx, cy);
        done++;
        if (performance.now() - slice >= LOAD_SLICE_MS) {
          onProgress?.(done / (cxN * cyN));
          await yieldToEventLoop();
          if (token !== this.loadToken || this.disposed) return;
          slice = performance.now();
        }
      }
    }

    this.heldLists = {};
    this.items.setHeld([]);
    this.items.set(s.items);
    this.objectPos.clear();
    for (const o of s.objects) this.objectPos.set(o.id, { ...o.pos });
    this.objects.setIslandTime(s.frame.t, this.dayLengthSec);
    this.objects.setGrid(grid);
    this.objects.set(s.objects);
    // Task 5.10: each building's own pieces, in the colours of whoever lives there now.
    this.looks.note(s.objects);
    this.dressBuildings(this.buildings.map((b) => b.id));
    this.decor.setProps(this.propBoxes);                                          // Task 5.11
    this.boats.set(s.objects, s.frame.t);
    this.pools.clear();
    this.wells.clear();
    for (const o of s.objects) this.notePool(o);
    for (const a of this.agents.values()) { a.model.dispose(); this.labels.remove(a.model.id); }
    this.agents.clear();
    this.sights.clear();
    this.behind.clear();
    this.holds.clear();
    this.clearZombies();
    for (const a of s.config.agents) {
      const model = new AgentModel(a.id, a.color, this.reducedMotion, a.appearance);   // none in an old run: the slot's default
      this.scene.add(model.root);
      this.labels.add(a.id, a.name, agentCss(a.color));
      this.agents.set(a.id, {
        model, samples: [], pos: new THREE.Vector3(), anim: 'idle', act: null, motion: stillMotion(), hop: 0, dustM: 0, fish: null,
        aim: null, away: { x: 0, z: 0 }, now: null, lift: null,
      });
    }
    this.newestT = -Infinity;
    this.pushFrame(s.frame);
    this.loading = false;
    const queued = this.pendingDeltas;
    this.pendingDeltas = [];
    for (const [d, at, atRest] of queued) this.applyDelta(d, at, atRest);
    this.jumpTo(this.following.loadEnded(this.isAgent));
    onProgress?.(1);
  }

  /**
   * Applies a world change: edited blocks are remeshed (with any neighbouring chunk they touch). `at` is the island time
   * of the change when the caller knows it (a replay); a live change is as new as the newest frame. `atRest` (Task 5.9): a
   * change a replay's seek passes, drawn as it ends up (a door at its state, a chest's lid shut), not as it happens.
   */
  applyDelta(d: WorldDelta, at?: number, atRest = false): void {
    if (this.loading) { this.pendingDeltas.push([d, at, atRest]); return; }      // applied once the load finishes
    const g = this.grid;
    const dress = new Set(this.looks.note(d.objectsChanged));                  // Task 5.10: homes that changed hands,
    let props = false;
    if (g) {
      this.editedBlocks += d.blocks.length;
      for (const [cell, b] of d.blocks) {
        g.data[cell] = b;
        const [i, j] = g.fromIndex(cell);
        // Every chunk whose look can depend on this block (Task 8.0e): its neighbours' shading, a frame across a border.
        for (const [cx, cy] of chunksTouchedBy(i, j, g.dims.nx, g.dims.ny)) this.dirtyChunks.add(this.chunkKey(cx, cy));
        const [x, y] = [g.dims.x0 + (i + 0.5) * CELL, g.dims.y0 + (j + 0.5) * CELL];
        if (this.buildings.length) for (const id of this.looks.near(x, y)) dress.add(id);
        props ||= propsTouched(this.propBoxes, this.propsMade, x, y);           // Task 5.11: a prop's support, the hidden awning
      }
    }
    if (dress.size) this.dressBuildings(dress);                                   // and buildings with blocks changed
    if (props) this.propsDirty = true;                                            // worked out again once a frame (Task 5.12)
    for (const it of d.itemsAdded) this.items.upsert(it);
    for (const id of d.itemsRemoved) this.items.remove(id);
    const t = at ?? (Number.isFinite(this.newestT) ? this.newestT : 0);
    let chests = false;
    for (const o of d.objectsChanged) {
      if (o.kind === 'boat') this.boats.upsert(o, t);
      else this.objects.upsert(o, atRest);
      this.notePool(o);
      this.objectPos.set(o.id, { ...o.pos });
      if (this.noteChest(o)) chests = true;
    }
    for (const id of d.objectsRemoved) {
      this.objects.remove(id); this.boats.remove(id); this.pools.delete(id); this.wells.delete(id); this.objectPos.delete(id);
      if (this.chestCells.delete(id)) chests = true;
    }
    if (chests) this.rehide();
    if (g && d.fires) this.fires.apply(g, d.fires.started, d.fires.ended);
  }

  /**
   * Task 5.11: works out the place props again as the grid stands now (an edit near one: its support, the hidden awning),
   * and draws them. True when the cells they hide changed (a block built into the flat awning is drawn again).
   */
  private redoProps(): boolean {
    const g = this.grid;
    if (!g || !this.propSource) return false;
    const props = placeProps({ grid: g, ...this.propSource }, this.buildings);
    this.propBoxes = props.boxes;
    if (this.decor.setProps(props.boxes)) this.shadowWanted = true;
    const same = props.hidden.length === this.propHidden.length && props.hidden.every((c, n) => c === this.propHidden[n]);
    this.propHidden = props.hidden;
    return !same;
  }

  /** Task 5.10: works out the buildings' own pieces again (footings, posts, band, shutters, chimney), as the grid stands now. */
  private dressBuildings(ids: Iterable<string>): void {
    const g = this.grid;
    if (!g) return;
    const want = new Set(ids);
    for (const b of this.buildings) if (want.has(b.id)) this.decor.setBuilding(b.id, buildingDecor(g, b, this.looks.colour(b)));
  }

  /**
   * Adds a position frame. Agents are drawn RENDER_DELAY behind the newest frame, interpolated. Its effects are queued
   * (a jump first drops those waiting), and a saved frame's changes of hands are drawn (Task 5.3).
   */
  pushFrame(f: Frame): void {
    const now = this.clockMs() / 1000;                             // the held clock while `stepFor` holds it (Task 5.1 review)
    const jump = frameJumps(this.newestT, f.t);                    // a seek, a restart or a long gap (a skipped night's burst)
    if (jump || this.newestT === -Infinity) {
      // A lift waiting for its next frame goes too (final review M3): this frame's own lifts, and a seek's, come after this.
      for (const a of this.agents.values()) { a.samples.length = 0; resetMotion(a); a.lift = null; }
      this.renderT = f.t - RENDER_DELAY;
      this.fxQueue = [];
      this.hits = [];
    } else if (f.t > this.newestT) {
      const real = now - this.newestAt;
      if (real > 0.002) this.rate = this.rate * 0.8 + Math.min(200, Math.max(0.02, (f.t - this.newestT) / real)) * 0.2;
    }
    if (this.hits.length) this.hits = freshHits(this.hits, now * 1000);   // a hidden window lands none: old ones go (fix round 1)
    if (jump || f.t !== this.newestT) this.newestAt = now;
    this.newestT = Math.max(f.t, jump ? f.t : this.newestT);

    for (const [id, x, y, h, facing, anim, act] of f.agents) {
      const a = this.agents.get(id);
      if (!a) continue;
      const s = a.samples;
      if (s.length && s[s.length - 1].t === f.t) s.pop();
      s.push({ t: f.t, x, y, h, facing, anim, act });
      if (a.lift !== null && snapLift(s, a.lift)) a.lift = null;      // the frame after a lift has come (Task 5.12)
      if (s.length > 12) s.shift();
    }
    for (const [id, x, y, h] of f.items) this.items.move(id, { x, y, h });
    this.pushZombies(f, jump);
    if (f.fx?.length) this.queueFx(f.fx);
    if (f.held?.length) {
      const lists = { ...this.heldLists };
      for (const [id, items] of f.held) lists[id] = items.map(([itemId, kind]) => ({ id: itemId, kind }));
      this.setHeld(lists);
    }
  }

  /**
   * Strikes, gestures and shots of fire to draw (Task 5.3), each once the picture comes within FX_LEAD of its moment; one
   * the picture is already past by more than FX_STALE is never drawn, and at most FX_MAX wait (`dueFx`, each tick).
   */
  queueFx(list: readonly WorldFx[]): void {
    // A lift (Task 5.12) is no effect to play: the body's frames are marked at once, so it is drawn there at once.
    for (const fx of list) if (fx.kind === 'lift') this.lift(fx.agentId, fx.t);
    list = list.filter((fx) => fx.kind !== 'lift');
    this.fxQueue = enqueueFx(this.fxQueue, list);              // Task 5.7: capped here too, while no tick plays them (a hidden window)
  }

  /** A burst of particles at `at` (three.js metres), leaning towards `dir` (Task 5.5; later tasks emit chips, sparks and the like). */
  emitAt(kind: ParticleKind, at: THREE.Vector3, dir?: THREE.Vector3, n?: number): void {
    this.particles.emit(kind, at, dir, n);
  }

  /** Plays the queued effects that are due at the picture's time. */
  private runFx(): void {
    if (!this.fxQueue.length) return;
    const { play, keep } = dueFx(this.fxQueue, this.renderT);
    this.fxQueue = keep;
    for (const fx of play) this.playFx(fx);
  }

  private playFx(fx: WorldFx): void {
    this.fxCounts[fx.kind]++;
    if (fx.kind === 'gesture') {
      this.showGesture(fx.agentId, fx.gesture);
      // A view the live state gives no holds to (a replay) draws holding hands from the gesture, on both bodies.
      if (fx.gesture === 'hold_hands' && !this.liveHolds) for (const id of [fx.agentId, fx.with]) if (id) this.startHold(id, fx.t);
    } else if (fx.kind === 'bolt') {
      const at = this.drawnAt(fx.target);
      if (at) this.showBolt(fx.by, at);
    } else if (fx.kind === 'strike') this.strike(fx);
  }

  /**
   * A rescue lift of `id` at island time `t` (Task 5.12): its body is drawn where it was until the frame after the lift, then
   * at once where it landed (`snapLift`); with that frame still to come, when it comes (`pushFrame`).
   */
  private lift(id: AgentId, t: number): void {
    const a = this.agents.get(id);
    if (!a) return;
    this.fxCounts.lift++;
    a.lift = snapLift(a.samples, t) ? null : t;
  }

  /**
   * A strike (Task 5.7): the attacker swings in the style of what is in its right hand, turning to its target over the
   * wind-up, or, a zombie, lunges at it. A zombie's hit in an old run (`by: 'zombie'`) is the nearest zombie's within 2 m of
   * the one it hit; with none, only the one hit reacts. A shot of fire's hit has no swing (the fireball shows it). The hit
   * lands as the swing, the lunge or the fireball reaches it (`landHit`).
   */
  private strike(fx: Extract<WorldFx, { kind: 'strike' }>): void {
    const rm = this.reducedMotion;
    const agent = this.agents.get(fx.by as AgentId);
    let by: string | null = null, who: 'agent' | 'zombie' | null = null;
    if (agent?.model.root.visible) { by = fx.by; who = 'agent'; }
    else if (this.zombies.has(fx.by) && !this.zombies.get(fx.by)!.model.crumbling) { by = fx.by; who = 'zombie'; }
    else if (fx.by === 'zombie') {
      const at = this.drawnAt(fx.target);
      const near = [...this.zombies].filter(([, z]) => !z.model.crumbling).map(([id, z]) => ({ id, x: z.model.root.position.x, z: z.model.root.position.z }));
      by = at ? nearestZombie(near, at.x, at.y) : null;
      who = by ? 'zombie' : null;
    }
    if (!fx.ranged && agent && who === 'agent') {
      agent.model.strike(strikeStyle(agent.model.rightHand));
      if (!rm) agent.aim = { target: fx.target, t: 0 };
    } else if (!fx.ranged && by && who === 'zombie') {
      // Its hands stop at the front of the one it lunges at (fix round 1: zombies hit from within 1 m).
      const z = this.zombies.get(by)!, at = this.drawnAt(fx.target), p = z.model.root.position;
      const front = this.agents.has(fx.target as AgentId) ? FRONT.agent : FRONT.other;
      z.model.lunge(at ? Math.hypot(at.x - p.x, at.y - p.z) - front : Infinity);
      if (!rm) z.aim = { target: fx.target, t: 0 };
    }
    this.hits = addHit(this.hits, {
      target: fx.target, by, ranged: fx.ranged === true, in: hitDelay(who, fx.ranged === true, rm), bornMs: this.clockMs(),
    });
  }

  /** Lands the hits due after `dt` more real seconds; one struck more than OVERDUE_MS ago (a window hidden since) never lands. */
  private landHits(dt: number, nowMs: number): void {
    if (!this.hits.length) return;
    const { land, wait } = stepHits(freshHits(this.hits, nowMs), dt);
    this.hits = wait;
    for (const h of land) this.landHit(h);
  }

  /**
   * A hit lands (Task 5.7): the one hit (an agent or a zombie) flinches with a red flash and is pushed away from the blow
   * (straight back from where it faces when nobody is drawn striking), and a blow's sparks fly from its chest, back towards
   * the one who struck it. A fireball's hit has its own flash, so no sparks. Anything else hit (a door, a spot) only sparks.
   */
  private landHit(h: Hit): void {
    const at = this.drawnAt(h.target);
    if (!at) return;
    const a = this.agents.get(h.target as AgentId);
    const z = a ? undefined : this.zombies.get(h.target);
    const body = a?.model.root.visible ? a : z && !z.model.crumbling ? z : null;
    const from = h.by ? this.drawnAt(h.by) : null;
    let dx = from ? at.x - from.x : 0, dz = from ? at.y - from.y : 0;
    if (Math.hypot(dx, dz) < 1e-3) {
      const turn = body ? body.model.root.rotation.y : 0;
      dx = -Math.sin(turn); dz = -Math.cos(turn);
    }
    const len = Math.hypot(dx, dz);
    const away: Away = { x: dx / len, z: dz / len };
    if (body) {
      body.away = away;
      body.model.hurt();
    }
    if (h.ranged) return;
    const up = body ? body.model.chest : HIT_UP;
    this.particles.emit('sparks', this.foot.set(at.x - away.x * SPARK_FRONT, at.h + up, at.y - away.z * SPARK_FRONT),
      this.tmpStep.set(-away.x * 0.6, 0.35, -away.z * 0.6), undefined, at.h);
  }

  /**
   * Where a shot of fire's target is drawn now, as its `power` event names it: an agent, a zombie, an object or an item,
   * else the spot "x,y" (on the ground) or "x,y,h". Null when it is none of them.
   */
  private drawnAt(target: string): Pos | null {
    const a = this.agents.get(target as AgentId);
    if (a?.model.root.visible) return { x: a.pos.x, y: a.pos.z, h: a.pos.y };
    const z = this.zombies.get(target)?.model.root.position;
    if (z) return { x: z.x, y: z.z, h: z.y };
    const o = this.objectPos.get(target) ?? this.items.posOf(target);
    if (o) return o;
    const [x, y, h] = target.split(',').map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y, h: Number.isFinite(h) ? h : this.grid?.standH(x, y) ?? 0 };
  }

  private startHold(id: AgentId, t: number): void {
    const a = this.agents.get(id);
    if (!a) return;
    this.replayHolds.set(id, { from: t, until: t + HOLD_SECONDS });
    a.model.setHolding(true);
  }

  /** Lets go of a replay's hold once the picture is past it, or back before it. */
  private stepHolds(): void {
    for (const [id, h] of this.replayHolds) {
      if (this.renderT < h.until && this.renderT >= h.from - FX_STALE) continue;
      this.replayHolds.delete(id);
      this.agents.get(id)?.model.setHolding(false);
    }
  }

  /** Keeps a chest's cells (Task 5.9); true when they changed (a chest came, went, or another object took its id). */
  private noteChest(o: WorldObject): boolean {
    const before = this.chestCells.get(o.id);
    if (o.kind !== 'chest') return this.chestCells.delete(o.id);
    const cells = Array.isArray(o.state.cells) ? o.state.cells.filter((c): c is number => typeof c === 'number') : [];
    if (before && before.length === cells.length && before.every((c, n) => c === cells[n])) return false;
    this.chestCells.set(o.id, cells);
    return true;
  }

  /**
   * Hides the chests' cells as they are now (Task 5.9), and the props' (Task 5.11: the market's flat awning), remeshing
   * every chunk that a cell which came or went touches.
   */
  private rehide(): void {
    const { hidden, changed } = hiddenChange(this.chestCells, this.hidden, this.propHidden);
    const g = this.grid;
    if (g) {
      for (const c of changed) {
        const [i, j] = g.fromIndex(c);
        for (const [cx, cy] of chunksTouchedBy(i, j, g.dims.nx, g.dims.ny)) this.dirtyChunks.add(this.chunkKey(cx, cy));
      }
    }
    this.hidden = hidden;
  }

  /** The clock (ms) the view runs on: the held one while `stepFor` holds it, else the real one. */
  private clockMs(): number { return this.held ? this.heldMs : performance.now(); }

  private notePool(o: WorldObject): void {
    if (o.kind === 'onsen_pool') this.pools.set(o.id, { x: o.pos.x, y: o.pos.y, r: o.radius });
    if (o.kind === 'well') this.wells.set(o.id, { x: o.pos.x, y: o.pos.y, r: o.radius });
  }

  /** True when (x, y) is in the water of an onsen pool. */
  private inPool(x: number, y: number): boolean {
    for (const p of this.pools.values()) if (Math.hypot(x - p.x, y - p.y) < p.r + 0.25) return true;
    return false;
  }

  /**
   * Zombies come and go with the frames. Task 5.7: one that is not in the newest frame (struck down, or gone at dawn) crumbles
   * to sand once the picture reaches that moment (`updateZombies`); at a jump in time it is dropped at once, and so is one
   * crumbling whose id comes back. Fix round 1: one that has waited OVERDUE_MS of real time without starting to crumble (the
   * window is hidden, so no frame is drawn) is dropped too, so a night's zombies never pile up unseen.
   */
  private pushZombies(f: Frame, jump: boolean): void {
    const present = new Set<string>();
    for (const [id, x, y, h] of f.zombies ?? []) {
      present.add(id);
      let z = this.zombies.get(id);
      if (z && z.goneAt !== null) {
        if (z.model.crumbling) { this.dropZombie(id); z = undefined; } else { z.goneAt = null; z.leftMs = null; }
      }
      if (!z) {
        const model = new ZombieModel(id, this.reducedMotion);
        this.scene.add(model.root);
        z = { model, samples: [], facing: 0, moving: false, drawnH: null, last: null, goneAt: null, leftMs: null, aim: null, away: { x: 0, z: 0 } };
        this.zombies.set(id, z);
      }
      if (jump) { z.samples.length = 0; z.drawnH = null; z.last = null; z.aim = null; z.model.settle(); }
      const s = z.samples;
      if (s.length && s[s.length - 1].t === f.t) s.pop();
      s.push({ t: f.t, x, y, h });
      if (s.length > 12) s.shift();
    }
    const { crumble, drop } = leavingZombies(new Set(this.zombies.keys()), present, jump);
    for (const id of drop) this.dropZombie(id);
    const nowMs = this.clockMs();
    for (const id of crumble) {
      const z = this.zombies.get(id)!;
      if (z.goneAt === null) { z.goneAt = f.t; z.leftMs = nowMs; }
    }
    const waiting = [...this.zombies].map(([zid, z]) => ({ id: zid, leftMs: z.leftMs, crumbling: z.model.crumbling }));
    for (const id of overdueZombies(waiting, nowMs)) this.dropZombie(id);
  }

  private dropZombie(id: string): void {
    this.zombies.get(id)?.model.dispose();
    this.zombies.delete(id);
  }

  private clearZombies(): void {
    for (const z of this.zombies.values()) z.model.dispose();
    this.zombies.clear();
  }

  /** The daily events that are on (storm, fog, shooting stars change the sky). */
  setWeather(events: LiveState['events']): void {
    this.sky.setWeather(events);
    this.bodyShadows.setLight(this.sky.look.lightDir, this.sky.sun.shadow.intensity);
  }

  /**
   * The island clock's hour and part of the day. `nightPassing` (Task 2.7): every agent sleeps and the night is skipped, so
   * the light sweeps from the hour shown to dawn in about 2 s (at once with reduced motion), then follows the clock again.
   * `instant`: a replay's seek, which ends any sweep and shows this hour at once.
   */
  setClock(hourOfDay: number, phase: LiveState['phase'], nightPassing = false, instant = false): void {
    if (this.nightSweep.clockAt(hourOfDay, nightPassing, performance.now(), instant)) this.showHour(hourOfDay, phase);
  }

  /** Lights the island as at an hour: the sky, the sun or moon and its shadows, the bodies' shadows and the windows' glow. */
  private showHour(hourOfDay: number, phase: LiveState['phase']): void {
    this.sky.set(hourOfDay);
    const look = this.sky.look;
    this.bodyShadows.setLight(look.lightDir, this.sky.sun.shadow.intensity);
    const night = phase === 'night' ? Math.max(look.night, 0.6) : phase === 'day' ? 0 : look.night;
    this.objects.setNight(night);
    this.decor.setNight(night);                                       // Task 5.10: every window pane glows warm (P8)
  }

  /**
   * Keeps the camera on an agent; null returns to free view where the camera is. One asked for while the
   * island is loading (an agent card clicked straight after Start) is followed once its agents exist.
   */
  follow(id: AgentId | null): void {
    this.jumpTo(this.following.request(id, this.isAgent));
  }

  private readonly isAgent = (id: AgentId): boolean => this.agents.has(id);

  /**
   * Brings the camera to an agent it starts to follow: within FOLLOW_DISTANCE of the point it looks at at once (as since
   * Task 2.11), then that point glides to the agent with the camera (Task 8.1, Ruling KH), or with reduced motion it is
   * there at once. Null does nothing.
   */
  private jumpTo(id: AgentId | null): void {
    const a = id ? this.agents.get(id) : undefined;
    if (!a) return;
    this.homing = null;
    const offset = this.camera.position.clone().sub(this.controls.target);
    offset.setLength(Math.min(offset.length(), FOLLOW_DISTANCE));
    if (this.reducedMotion) this.controls.target.copy(a.pos).add(new THREE.Vector3(0, 1, 0));
    this.camera.position.copy(this.controls.target).add(offset);
    this.gliding = !this.reducedMotion;
  }

  /**
   * "Reset view" (Task 8.1): stops following and takes the camera back to the view the island opened with, gliding there,
   * or at once with reduced motion. The screen that asked clears its own "Following".
   */
  resetView(): void {
    this.follow(null);
    this.gliding = false;
    if (this.reducedMotion) {
      this.controls.target.copy(this.homeTarget);
      this.camera.position.copy(this.homeCamera);
      this.homing = null;
      return;
    }
    this.homing = { target: this.controls.target.clone(), camera: this.camera.position.clone(), at: this.clockMs() };
  }

  /**
   * The keyboard's camera (Task 8.1), while the island has focus: the arrow keys pan across the ground and + and - zoom. A
   * pan while following stops the follow, and the screen hears it as from Escape. True when the key moved the camera.
   */
  private keyCamera(e: KeyboardEvent): boolean {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const moved = keyMove(e.key, this.controls.target, this.camera.position);
    if (!moved) return false;
    if (e.key.startsWith('Arrow') && this.following.id) { this.follow(null); this.escUnfollow?.(); }
    this.homing = null;
    this.gliding = false;
    this.controls.target.set(moved.target.x, moved.target.y, moved.target.z);
    this.camera.position.set(moved.camera.x, moved.camera.y, moved.camera.z);
    return true;
  }

  onPickAgent(cb: (id: AgentId) => void): void { this.pickAgent = cb; }
  /** Called when Esc stops following, so the screen can say it no longer follows. */
  onEscUnfollow(cb: () => void): void { this.escUnfollow = cb; }

  showSpeech(id: AgentId, text: string, volume: SpeechVolume): void { this.labels.speech(id, text, volume); }
  showGesture(id: AgentId, kind: FeedGestureKind): void { this.agents.get(id)?.model.gesture(kind); }

  /** While set, a click on the island reports the map point (x, y) instead of picking agents. */
  setPickMode(cb: ((p: XY) => void) | null): void {
    this.pickPoint = cb;
    this.canvas.style.cursor = cb ? 'crosshair' : '';
  }

  /** The map point the camera looks at (the centre of the view), for a drop made without a pointer. */
  viewCentre(): XY { return { x: this.controls.target.x, y: this.controls.target.z }; }

  /**
   * Who holds whose hand now, from the live state (Task 7.7): both bodies show the hold for exactly as long as the sim's hold
   * lasts (Task 8.0c, Ruling IT). Each push lists every hold there is, so one that ended is let go here.
   */
  setHolds(holds: readonly [AgentId, AgentId][]): void {
    this.liveHolds = true;
    this.replayHolds.clear();
    this.holds.clear();
    for (const [a, b] of holds) { this.holds.add(a); this.holds.add(b); }
    for (const [id, a] of this.agents) a.model.setHolding(this.holds.has(id));
  }

  /**
   * Each agent's face (Task 8.0d, spec §14.3), from its own mood report and body state (`liveExpression`, Ruling FC). The
   * models ease from one face to the next; an agent left out keeps its face.
   */
  setExpressions(faces: Partial<Record<AgentId, Expression>>): void {
    this.liveFaces = true;
    for (const [id, e] of Object.entries(faces) as [AgentId, Expression][]) this.agents.get(id)?.model.setExpression(e);
  }

  /** The face an agent's model was given, the one drawn now, and its blinks so far (the e2e and dev hook); null for no such agent. */
  agentFace(id: AgentId): ReturnType<AgentModel['face']> | null { return this.agents.get(id)?.model.face() ?? null; }

  /** The named parts an agent's model draws now (the parts hook, for e2e and dev tools; Ruling IT); [] for no such agent. */
  agentParts(id: AgentId): string[] { return this.agents.get(id)?.model.partNames() ?? []; }

  /** Draws what each agent wears: running shoes tint its feet. */
  setWearing(id: AgentId, kinds: readonly string[]): void { this.agents.get(id)?.model.setShoes(kinds.includes('running_shoes')); }

  /**
   * What every agent holds in its hands (Task 8.1), oldest first, from the live state (or a replay's list, Task 5.3): the
   * newest two are drawn in its hands, and none of them is drawn where it lay any more (the frames don't say an item was
   * picked up). An agent left out holds nothing.
   */
  setHeld(held: Partial<Record<AgentId, readonly { id: string; kind: string }[]>>): void {
    this.heldLists = { ...held };
    for (const [id, a] of this.agents) a.model.setHeld((held[id] ?? []).map((h) => h.kind));
    this.items.setHeld(Object.values(held).flatMap((list) => (list ?? []).map((h) => h.id)));
  }

  /** The instrument the agent is playing (Task 7.4), or null: small notes float over it while it plays. */
  setMusic(id: AgentId, instrument: NoteInstrument | null): void { this.notes.set(id, instrument); }

  /**
   * A shot of fire (Task 7.9): a fireball from the agent's hands, as drawn, to `at` (sim metres; a little above it, where
   * a body or a thing is hit). Nothing shows while the shooter isn't drawn.
   */
  showBolt(id: AgentId, at: Pos): void {
    const a = this.agents.get(id);
    if (!a?.model.root.visible) return;
    this.bolts.shoot(new THREE.Vector3(a.pos.x, a.pos.y + a.model.handsUp, a.pos.z), new THREE.Vector3(at.x, at.h + HIT_UP, at.y));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.loadToken++;
    this.renderer.setAnimationLoop(null);
    this.resize.disconnect();
    for (const c of this.cleanups) c();
    this.controls.dispose();
    this.clearTerrain();
    for (const a of this.agents.values()) a.model.dispose();
    this.agents.clear();
    this.clearZombies();
    this.items.dispose();
    this.objects.dispose();
    this.boats.dispose();
    this.fires.dispose();
    this.notes.dispose();
    this.bolts.dispose();
    this.particles.dispose();
    this.labels.dispose();
    this.sky.dispose();
    this.decor.dispose();
    this.bodyShadows.dispose();
    for (const m of [this.sea, this.seabed]) m.geometry.dispose();
    (this.seabed.material as THREE.Material).dispose();
    this.water.dispose();
    this.opaqueMat.dispose();
    this.roofMat.dispose();
    this.roofDepthMat.dispose();
    releaseContext(this.renderer, this.canvas);         // its WebGL context too, once the canvas is gone (renderer M8)
  }

  // ---- internals ----

  /**
   * Starts compiling the island's own shaders (the terrain, both waters, the decorations) in the background, with this
   * scene's lights and shadows, so the first frames that draw them don't stall while a whole island loads (Task 8.0e).
   */
  private warmShaders(): void {
    const warm = new THREE.Scene();
    const geo = new THREE.BoxGeometry(1, 1, 1);
    for (const mat of [this.opaqueMat, this.roofMat, this.water.voxel, this.water.sea]) {
      const m = new THREE.Mesh(geo, mat);
      m.receiveShadow = true;
      warm.add(m);
    }
    warm.add(...this.decor.standIns());
    this.renderer.compileAsync(warm, this.camera, this.scene)
      .catch(() => { /* the shaders compile on first use instead */ })
      .finally(() => {
        warm.traverse((o) => { if (o instanceof THREE.InstancedMesh) o.dispose(); });
        geo.dispose();
      });
  }

  private chunkKey(cx: number, cy: number): number { return cy * 4096 + cx; }

  private buildChunk(cx: number, cy: number): void {
    const key = this.chunkKey(cx, cy);
    this.dropChunk(key);
    const { opaque, water, roof } = meshChunk(this.grid!, cx, cy, { zoneOf: this.zones ?? undefined, hidden: this.hidden });
    const view: ChunkView = { opaque: null, water: null, roof: null };
    if (opaque.indices.length) {
      view.opaque = this.addMesh(opaque, this.opaqueMat);
      view.opaque.geometry.computeBoundingBox();
      view.opaque.castShadow = view.opaque.geometry.boundingBox!.max.y > SEA_FLOOR_TOP;   // the sea floor casts none
    }
    if (water.indices.length) { view.water = this.addMesh(water, this.water.voxel); view.water.renderOrder = 1; }
    if (roof.indices.length) {
      // Its roofs (Task 5.8): each vertex knows its zone, so a cut roof fades and casts no shadow.
      view.roof = this.addMesh(roof, this.roofMat);
      view.roof.geometry.setAttribute('aZone', new THREE.BufferAttribute(roof.zone, 1));
      view.roof.customDepthMaterial = this.roofDepthMat;
      view.roof.castShadow = true;
      view.roof.userData.roof = true;
    }
    this.chunks.set(key, view);
    this.decor.setChunk(cx, cy, decorChunk(this.grid!, cx, cy));
    this.shadowWanted = true;
  }

  private addMesh(m: MeshData, mat: THREE.Material): THREE.Mesh {
    const mesh = new THREE.Mesh(geometryOf(m), mat);
    mesh.matrixAutoUpdate = false;
    mesh.receiveShadow = true;
    this.terrain.add(mesh);
    return mesh;
  }

  private dropChunk(key: number): void {
    const v = this.chunks.get(key);
    if (!v) return;
    for (const m of [v.opaque, v.water, v.roof]) if (m) { this.terrain.remove(m); m.geometry.dispose(); }
    this.chunks.delete(key);
  }

  private clearTerrain(): void {
    for (const key of [...this.chunks.keys()]) this.dropChunk(key);
    this.dirtyChunks.clear();
    this.decor.clear();
  }

  private fit(): void {
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    this.size = { w, h };
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private listen(): void {
    const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | Window, type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      el.addEventListener(type, fn as EventListener);
      this.cleanups.push(() => el.removeEventListener(type, fn as EventListener));
    };
    // After a graphics driver reset, the shadows are drawn again (renderer M10): they are only drawn when asked for.
    this.cleanups.push(watchContextRestore(this.canvas, () => { this.shadowWanted = true; }));
    on(this.canvas, 'pointerdown', (e) => { this.down = { x: e.clientX, y: e.clientY }; });
    on(this.canvas, 'click', (e) => {
      const d = this.down;
      if (d && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return;     // that was a drag
      if (this.pickPoint) {
        const p = this.groundAt(e);
        if (p) this.pickPoint(p);
        return;
      }
      const id = this.agentAt(e);
      if (id) this.pickAgent?.(id);
    });
    on(this.canvas, 'dblclick', (e) => {
      if (this.pickPoint) return;
      const id = this.agentAt(e);
      if (id) this.follow(id);
    });
    // Esc stops following, unless something on top of the view has it: a modal dialog (it closes that), or the drop
    // palette putting an item back (it marks the event).
    on(window, 'keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || this.pickPoint || !this.following.id || document.querySelector('dialog:modal')) return;
      this.follow(null);
      this.escUnfollow?.();
    });
    // Only while the island itself has focus: elsewhere the arrows belong to the feed, the tabs, the charts and the radios.
    on(this.canvas, 'keydown', (e) => { if (this.keyCamera(e)) e.preventDefault(); });
  }

  private aim(e: MouseEvent): void {
    const r = this.canvas.getBoundingClientRect();
    this.raycaster.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), this.camera);
  }

  private agentAt(e: MouseEvent): AgentId | null {
    this.aim(e);
    const roots = [...this.agents.values()].map((a) => a.model.root);
    const hit = this.raycaster.intersectObjects(roots, true)[0];
    return (hit?.object.userData.agentId as AgentId | undefined) ?? null;
  }

  /** Where a drop lands (Task 5.8: through a cut roof, which the rays still hit, to what is seen under it). */
  private groundAt(e: MouseEvent): XY | null {
    this.aim(e);
    const hit = this.raycaster.intersectObjects([...this.terrain.children, this.sea], false).find((h) => !this.onCutRoof(h));
    return hit ? { x: hit.point.x, y: hit.point.z } : null;
  }

  /** Whether a ray's hit is on a roof faded half way or more (Task 5.8). */
  private onCutRoof(h: THREE.Intersection): boolean {
    if (!h.object.userData.roof || !h.face) return false;
    const zone = (h.object as THREE.Mesh).geometry.getAttribute('aZone').getX(h.face.a);
    return zone >= 0 && this.roofFades.fade[zone] >= 0.5;
  }

  private tick(nowMs = performance.now()): void {
    const began = performance.now();
    const dt = Math.min(0.1, (nowMs - this.lastTick) / 1000);
    this.lastTick = nowMs;
    this.countFps(nowMs);

    // Task 5.12: the props once a frame, however many edits came near them, before the chunks they hide are meshed.
    if (this.propsDirty) {
      this.propsDirty = false;
      if (this.redoProps()) this.rehide();
    }
    for (const key of this.dirtyChunks) this.buildChunk(key % 4096, Math.floor(key / 4096));
    this.dirtyChunks.clear();

    // Advance the picture clock at the sim's own pace, easing towards RENDER_DELAY behind the newest frame.
    // With no new frames for a while (paused), let it catch up so agents finish their last step.
    if (this.newestT > -Infinity) {
      const idle = nowMs / 1000 - this.newestAt > 0.5;
      const target = idle ? this.newestT : this.newestT - RENDER_DELAY;
      this.renderT = Math.min(this.renderT + dt * this.rate, this.newestT);
      if (Math.abs(target - this.renderT) > 2) this.renderT = target;
      else this.renderT += (target - this.renderT) * Math.min(1, dt * 3);
    }
    const swept = this.nightSweep.frame(nowMs);                     // the night passing: the light's own hour (Ruling ME)
    if (swept !== null) this.showHour(swept, phaseAt(swept));
    if (this.replayHolds.size) this.stepHolds();
    this.boats.update(this.renderT, dt);
    this.bodyShadows.begin();
    this.updateAgents(dt);
    this.updateZombies(dt);
    this.bodyShadows.end();
    this.landHits(dt, nowMs);                             // Task 5.7: the hits of strikes already playing, then the new effects
    this.runFx();                                         // after the bodies are placed, so a bolt flies between them as drawn
    this.items.update();
    this.objects.setIslandTime(this.renderT, this.dayLengthSec);
    this.objects.update(dt);
    this.fires.update(dt);
    this.notes.update(dt, (id) => {
      const a = this.agents.get(id as AgentId);
      return a?.model.root.visible ? this.tmpHead.copy(a.pos).setY(a.pos.y + a.model.headTop) : null;
    }, this.camera);
    this.bolts.update(dt);
    this.particles.update(dt);
    this.sky.update(dt);

    this.moveCamera(dt, nowMs);
    this.water.update(nowMs / 1000);
    this.controls.update();
    this.holdCamera();
    this.sky.follow(this.camera);
    this.updateRoofs(dt);
    // While the island loads, its decorations wait; then they are drawn a few regions a frame.
    if (this.decor.update(this.camera, nowMs / 1000, this.loading ? 0 : DECOR_REGIONS_PER_FRAME)) this.shadowWanted = true;
    if (this.sky.takeShadowChange()) this.shadowWanted = true;
    if (this.objects.takeShadowChange()) this.shadowWanted = true;
    if (this.shadowWanted && !this.loading && !this.decor.pending && nowMs - this.shadowAt >= SHADOW_EVERY_MS) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowWanted = false;
      this.shadowAt = nowMs;
      this.shadowDraws++;
    }
    this.renderer.render(this.scene, this.camera);
    this.placeLabels(nowMs);
    this.tickTimes.push(performance.now() - began);
    if (this.tickTimes.length > 120) this.tickTimes.shift();
  }

  /**
   * The camera's own moves each frame (Task 8.1): it follows its agent with a little damping, gliding in when a follow
   * starts, or glides home after "Reset view".
   */
  private moveCamera(dt: number, nowMs: number): void {
    const followed = this.following.id;
    const a = followed ? this.agents.get(followed) : undefined;
    if (a) {
      // Only the point it looks at moves, and the camera with it: the distance stays the owner's (Ruling KH).
      const step = this.tmpStep.copy(a.pos);
      step.y += 1 - a.hop;                                          // not the hop up a step (Task 5.4): the view doesn't bob
      step.sub(this.controls.target);
      if (this.gliding && step.length() < 0.05) this.gliding = false;
      if (this.gliding) step.multiplyScalar(1 - Math.exp(-dt * FOLLOW_RATE));
      this.controls.target.add(step);
      this.camera.position.add(step);
      return;
    }
    this.gliding = false;
    if (!this.homing) return;
    const u = Math.min(1, (nowMs - this.homing.at) / RESET_MS);
    const eased = easeInOut(u);
    this.controls.target.lerpVectors(this.homing.target, this.homeTarget, eased);
    this.camera.position.lerpVectors(this.homing.camera, this.homeCamera, eased);
    if (u >= 1) this.homing = null;
  }

  /**
   * Which roofs are cut (Task 5.8, `chooseCuts`), from the camera as it stands this frame, and each roof's fade a frame on;
   * the shadows are drawn again each time a roof crosses half-faded, never for each frame of a fade.
   */
  private updateRoofs(dt: number): void {
    if (!this.buildings.length) return;
    const id = this.following.id;
    const a = id ? this.agents.get(id) : undefined;
    const t = this.controls.target, c = this.camera.position;
    const dist = c.distanceTo(t);
    const ids = chooseCuts(this.buildings, {
      followed: a ? { x: a.pos.x, y: a.pos.z, h: a.pos.y } : null,
      target: { x: t.x, y: t.z, h: t.y },
      cameraDist: dist,
      lookDown: dist > 0 ? Math.asin(Math.min(1, Math.max(-1, (c.y - t.y) / dist))) : 0,
    }, this.cutIds);
    this.cutIds.clear();
    this.cutZones.clear();
    for (const cut of ids) {
      this.cutIds.add(cut);
      const z = this.buildingZone.get(cut);
      if (z !== undefined) this.cutZones.add(z);
    }
    if (this.roofFades.step(this.cutZones, dt, this.reducedMotion)) {
      this.shadowWanted = true;
      this.fires.hideWhere(this.onCutFire);                     // Task 5.12: a burning roof cut away takes its flames with it
    }
  }

  /**
   * The island's own home view (audit P1-5), from how far its land reaches; the first island loaded into this view also
   * puts the camera there. A later load (a replay going back) leaves the camera where the owner has it. The land is measured
   * once per island (`world`, its setup): a reload of the same island keeps the view it had (final review M2).
   */
  private setHome(grid: VoxelGrid, world: string): void {
    if (world !== this.homeWorld) {
      const { nx, ny, x0, y0 } = grid.dims;
      const home = homePose(landRadius((x, z) => grid.standH(x, z), { x0, z0: y0, w: nx * CELL, d: ny * CELL }));
      this.homeTarget.set(home.target.x, home.target.y, home.target.z);
      this.homeCamera.set(home.camera.x, home.camera.y, home.camera.z);
      this.homeWorld = world;
    }
    if (this.homed) return;
    this.homed = true;
    this.controls.target.copy(this.homeTarget);
    this.camera.position.copy(this.homeCamera);
    this.controls.update();
  }

  /** Keeps the camera within its limits (clampOrbit): over the island, above the ground, never too near or too far. */
  private holdCamera(): void {
    if (!this.grid) return;
    const t = this.controls.target, c = this.camera.position;
    const r = clampOrbit(t, c, this.limits);
    if (r.target.x === t.x && r.target.y === t.y && r.target.z === t.z && r.camera.x === c.x && r.camera.y === c.y && r.camera.z === c.z) return;
    t.set(r.target.x, r.target.y, r.target.z);
    c.set(r.camera.x, r.camera.y, r.camera.z);
    this.camera.lookAt(t);
    this.clamps++;
  }

  /**
   * Places and poses each agent between its frames. Task 5.4, drawing only: how it moves (hops, a jump's arc, climbing down,
   * lying clear of walls and getting up, its steps and its turn) is `stepMotion`'s; the view adds the boat, the pool and the
   * particles of its landings, splashes and running steps (Task 5.5), and of its strokes at work and its bobber landing on the
   * water (Task 5.6).
   */
  private updateAgents(dt: number): void {
    const T = this.renderT;
    // Task 5.9: first where each body's frames put it and in what pose, so the ones lying in a bed are known before any is
    // drawn: a body lying at a bed's spot (asleep, knocked down or dead there) lies in that bed, two side by side.
    const found: FoundBody[] = [];
    for (const [id, a] of this.agents) {
      if (!a.samples.length) { a.now = null; continue; }
      const at = between(a.samples, T);
      const { s0, x, y, h, facing } = at;
      // In a boat it sits (and the boat is drawn under it), and ducks under a deck; swimming in an onsen pool it soaks.
      let pose: BodyPose = s0.act ?? s0.anim;
      const inBoat = this.boats.seat(a.model.id, { x, y }, facing);
      if (inBoat) pose = this.grid && underDeck(this.grid, x, y, h) ? 'duck' : 'sit';
      else if (s0.anim === 'swim' && this.inPool(x, y)) pose = 'soak';
      a.now = { at, pose, inBoat };
      found.push({ id, x: s0.x, y: s0.y, pose, inBoat });
    }
    const inBeds = bedPlaces(found, this.objects.bedPoses());
    const counts = new Map<string, number>();
    for (const { bed } of inBeds.values()) counts.set(bed, (counts.get(bed) ?? 0) + 1);
    this.objects.setBedsInUse(counts);

    for (const [id, a] of this.agents) {
      const s = a.samples;
      if (!a.now) { a.model.root.visible = false; resetMotion(a); continue; }
      const { at, inBoat } = a.now;
      let pose = a.now.pose;
      const { s0, x, y, h, facing } = at;
      a.anim = s0.anim;
      a.act = s0.act ?? null;
      this.findWater(a, pose, x, y, h, facing);
      // In its bed: its feet at the foot of the mattress, moved to its side of the bed, lying the bed's way (bedPlaces).
      const bed = inBeds.get(id) ?? null;

      const step = stepMotion(a.motion, {
        samples: s, at, T, dt, reducedMotion: this.reducedMotion, pose, inBoat, bed,
        lieHeading: (lx, ly, lh, f) => (this.grid ? lieHeading(this.grid, lx, ly, lh, f, undefined, this.othersThan(id)) : f),
        waterHeading: a.fish?.heading ?? null,
      });
      a.model.setPillow(bed !== null);
      pose = step.pose;
      a.hop = step.hop;
      for (const moment of step.moments) {
        if (moment === 'land') this.particles.emit('dust', this.foot.set(x, step.h, y));          // Task 5.5
        else if (moment === 'splash') this.particles.emit('splash', this.foot.set(x, step.h, y));
        else if (moment === 'pop') this.particles.emit('dust', this.foot.set(x, step.h, y), undefined, 10);   // back from death (Task 5.7)
      }
      // A small puff of dust every second running step (a whole stride of the run cycle).
      if (pose === 'run') {
        a.dustM += step.motion.metres;
        if (a.dustM >= CYCLE_M.run) { a.dustM -= CYCLE_M.run; this.particles.emit('dust', this.foot.set(x, step.h, y), undefined, 2); }
      } else a.dustM = 0;

      a.pos.set(step.x, step.h, step.y);
      const root = a.model.root;
      root.visible = true;
      root.rotation.y = Math.PI - (this.aimed(a, x, y, step.heading, dt) * Math.PI) / 180;   // bearing 0 = north = −Z
      if (!this.liveFaces) a.model.setExpression(a.anim === 'dead' ? 'dead' : a.anim === 'sleep' ? 'asleep' : a.act === 'knocked' ? 'dizzy' : 'neutral');
      a.model.pose(pose, dt, step.motion);
      if (step.settle) a.model.settle();
      // A hit pushes the body away from the blow (Task 5.7): only where it is drawn; the camera, the tag and a bolt go by `pos`.
      const push = a.model.push;
      root.position.set(a.pos.x + a.away.x * push, a.pos.y, a.pos.z + a.away.z * push);
      this.strokeParticles(a, step.h, step.heading);
      // Its soft shadow lies on the ground under it (under a jump, at the foot of a climb); none in water or in a boat.
      if (!inBoat && pose !== 'swim' && pose !== 'soak') this.shadowUnder(step.x, step.h, step.y);
    }
  }

  /**
   * Where the other bodies are drawn (Task 5.9), for a body lying down to keep clear of (lieHeading): where one stands, or
   * points along one lying there, from its feet back along its body.
   */
  private othersThan(id: AgentId): XY[] {
    const out: XY[] = [];
    for (const [other, a] of this.agents) {
      if (other === id || !a.model.root.visible) continue;
      const d = a.motion.drawn;
      if (!d || !LIES_IN_BED.has(d.pose)) { out.push({ x: a.pos.x, y: a.pos.z }); continue; }
      const r = (d.heading * Math.PI) / 180;
      for (const back of LYING_POINTS) out.push({ x: a.pos.x - Math.sin(r) * back, y: a.pos.z + Math.cos(r) * back });
    }
    return out;
  }

  /**
   * Which way an agent faces now (a bearing): its frames' `heading`, turned towards whom it swings at as far as the swing
   * says (`aimWeight`, Task 5.7).
   */
  private aimed(a: AgentView, x: number, y: number, heading: number, dt: number): number {
    if (!a.aim) return heading;
    a.aim.t += dt;
    const to = this.drawnAt(a.aim.target);
    const w = aimWeight(a.aim.t);
    if (a.aim.t >= SWING_SECONDS) a.aim = null;
    if (!to || w <= 0 || Math.hypot(to.x - x, to.y - y) < 0.05) return heading;
    return lerpBearing(heading, bearingDeg({ x, y }, to), w);
  }

  /**
   * Interpolates each zombie between frames; it faces the way it is moving and shambles while it does. Task 5.4: it is drawn
   * on the ground under it (`zombieHeight`; the sim's zombie heights stay as they are), and its steps follow the distance it
   * is drawn moving. Task 5.7: lunging, it turns to whom it lunges at; a hit pushes it away from the blow; one the frames no
   * longer have crumbles to sand, in a burst of it, once the picture reaches the moment it went and its last hit has
   * landed, and is let go when the crumble is over.
   */
  private updateZombies(dt: number): void {
    const T = this.renderT;
    for (const [id, z] of this.zombies) {
      if (startsCrumbling({ goneAt: z.goneAt, crumbling: z.model.crumbling }, T, z.goneAt !== null && strikeWaiting(id, this.hits, this.fxQueue))) {
        z.model.crumbleStart();
        const p = z.model.root.position;
        this.particles.emit('sand', this.foot.set(p.x, p.y + 0.7, p.z), undefined, undefined, p.y);
      }
      const s = z.samples;
      let k = s.length - 1;
      while (k > 0 && s[k].t > T) k--;
      const s0 = s[k], s1 = s[Math.min(k + 1, s.length - 1)];
      const u = s1.t > s0.t ? Math.min(1, Math.max(0, (T - s0.t) / (s1.t - s0.t))) : 0;
      const x = s0.x + (s1.x - s0.x) * u, y = s0.y + (s1.y - s0.y) * u, h = s0.h + (s1.h - s0.h) * u;
      const grid = this.grid;
      z.drawnH = zombieHeight(z.drawnH, h, (from) => (grid ? groundBelow(grid, x, y, from) : null), dt);
      const root = z.model.root;
      const span = s1.t - s0.t;
      z.moving = !z.model.crumbling && span > 0 && Math.hypot(s1.x - s0.x, s1.y - s0.y) / span > ZOMBIE_STILL;
      if (z.moving) z.facing = lerpBearing(z.facing, bearingDeg(s0, s1), Math.min(1, dt * 6));
      if (z.aim) {
        const to = this.drawnAt(z.aim.target);
        if (to && Math.hypot(to.x - x, to.y - y) > 0.05) z.facing = lerpBearing(z.facing, bearingDeg({ x, y }, to), Math.min(1, dt * LUNGE_TURN));
        if ((z.aim.t += dt) >= LUNGE) z.aim = null;
      }
      root.rotation.y = Math.PI - (z.facing * Math.PI) / 180;      // bearing 0 = north = −Z
      const metres = z.last ? Math.min(Math.hypot(x - z.last.x, y - z.last.z), CYCLE_M.zombie * MAX_CYCLE_PER_FRAME) : 0;
      z.last = { x, z: y };
      if (!z.model.pose(z.moving, dt, metres)) { this.dropZombie(id); continue; }
      const push = z.model.push;
      root.position.set(x + z.away.x * push, z.drawnH, y + z.away.z * push);
      this.shadowUnder(x, z.drawnH, y, z.model.size);              // a crumbling one's shadow shrinks with it (fix round 1)
    }
  }

  /**
   * A fisher's water (Task 5.6), found as it is first drawn fishing. Ruling LW: the water it fishes in, as the sim finds it
   * (the nearest within 2 m, `fishedWater`), which it turns to face; its bobber lands on the first water 1 to 4 m out that
   * way, or on that water itself, so it always floats in water. With none found (a picture's body by no water), it keeps its
   * facing and casts into water ahead if any, else draws no line. A body that stops fishing reels it in.
   */
  private findWater(a: AgentView, pose: BodyPose, x: number, y: number, h: number, facing: number): void {
    if (pose !== 'fish') {
      if (a.fish) { a.fish = null; a.model.setFishing(null); }
      return;
    }
    if (a.fish || !this.grid) return;
    const water = fishedWater(this.grid, x, y, [...this.wells.values()]);
    const heading = water && Math.hypot(water.x - x, water.y - y) > 0.1 ? bearingDeg({ x, y }, water) : null;
    const spot = fishingSpot(this.grid, x, y, h, heading ?? facing) ?? water;
    a.fish = { heading, spot };
    a.model.setFishing(spot ? new THREE.Vector3(spot.x, spot.h, spot.y) : null);
  }

  /**
   * The particles of a body's work this frame (Task 5.6): a stroke that landed since the last frame (counted on the model's
   * own clock of the job, so a jump in time or a high sim speed never piles them up) throws its job's particles from where
   * it was drawn landing (Ruling LY: the head of the job's tool, or the working hand), back towards the body, falling to the
   * ground it stands on. A fisher's bobber splashes as it lands. Reduced motion draws none (the particle layer's rule).
   */
  private strokeParticles(a: AgentView, h: number, heading: number): void {
    const burst = a.model.workBurst;
    if (burst) {
      const r = (heading * Math.PI) / 180;
      this.particles.emit(burst.kind, this.foot.copy(burst.at), this.tmpStep.set(-0.5 * Math.sin(r), 0.2, 0.5 * Math.cos(r)), undefined, h);
    }
    const s = a.model.workStroke, spot = a.fish?.spot;
    if (s?.kind === 'fish' && spot && s.from < FISH_CAST.landsAt && s.to >= FISH_CAST.landsAt) {
      this.particles.emit('splash', this.foot.set(spot.x, spot.h, spot.y), undefined, 6);
    }
  }

  /**
   * A body's soft shadow on the ground under its feet at (x, h, z) (three.js metres), if there is ground within reach; `size`
   * of its usual width.
   */
  private shadowUnder(x: number, h: number, z: number, size = 1): void {
    const ground = this.grid ? groundBelow(this.grid, x, z, h + 0.05) : h;
    if (ground !== null) this.bodyShadows.add(x, ground, z, BODY_SHADOW * size);
  }

  private placeLabels(nowMs: number): void {
    const { w, h } = this.size;                                    // as last fitted: no layout forced each frame
    const head = this.tmpHead;
    const look = this.grid !== null && nowMs - this.sightAt >= SIGHT_EVERY_MS;
    if (look) this.sightAt = nowMs;
    // A cut roof hides no tag (Task 5.8): the owner sees who is inside.
    const ignore = look && this.roofFades.fade.some((f) => f >= 0.5) ? this.onCutCell : undefined;
    for (const [id, a] of this.agents) {
      if (!a.model.root.visible) { this.labels.hide(id); this.behind.delete(id); continue; }   // not drawn: not behind anything
      head.copy(a.pos).y += a.model.headTop + 0.15;
      if (look) {
        let sight = this.sights.get(id);
        if (!sight) this.sights.set(id, (sight = new TagSight()));
        // The agent the camera follows keeps its name, so the owner always finds it, under a roof too.
        if (sight.look(lineBlocked(this.grid!, this.camera.position, head, ignore)) && id !== this.following.id) this.behind.add(id);
        else this.behind.delete(id);
      }
      this.labels.place(id, head, this.camera, w, h, this.behind.has(id));
    }
    this.labels.settle();
  }

  /** Whether a burning cell (by its index) is part of a roof faded half way or more (Task 5.12): its flames are not drawn. */
  private readonly onCutFire = (cell: number): boolean => !!this.grid && this.onCutCell(...this.grid.fromIndex(cell));

  /** Whether the cell (i, j, k) is part of a roof faded half way or more (Task 5.8). */
  private readonly onCutCell = (i: number, j: number, k: number): boolean => {
    const z = this.zones ? this.zones(i, j, k) : -1;
    return z >= 0 && this.roofFades.fade[z] >= 0.5;
  };

  /** The agents whose name tags are hidden now because something stands between them and the camera (for e2e and dev tools). */
  get tagsBehind(): AgentId[] { return [...this.behind]; }

  private countFps(nowMs: number): void {
    this.fpsFrames++;
    if (nowMs - this.fpsSince >= 1000) {
      this.currentFps = Math.round((this.fpsFrames * 1000) / (nowMs - this.fpsSince));
      this.fpsFrames = 0;
      this.fpsSince = nowMs;
    }
  }
}
