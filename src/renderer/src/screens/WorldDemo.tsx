import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { ACCESSORIES, type Accessory } from '../../../shared/appearance';
import {
  AGENT_LIMIT, WORLDGEN_VERSION, bigWorld, classicWorld, defaultAgent, defaultRunConfig, fullWorld, type AgentConfig, type AgentId,
  type WorldConfig,
} from '../../../shared/config';
import { EXPRESSIONS, type Expression } from '../../../shared/expression';
import type { GeneratedWorld, WorldObject } from '../../../shared/entities';
import type { Frame } from '../../../shared/events';
import { bearingDeg } from '../../../shared/geometry';
import { generateWorld } from '../../../sim/worldgen';
import { WorldView } from '../world/WorldView';
import { dropHooks } from '../devHooks';
import {
  BURST_PICTURE, LINEUP_POSES, agentsOf, burstKinds, burstSpot, generated, lineupCount, lineupLoop, lineupMove, lineupSpot, lineupX, sceneOf, withOwners,
  type DemoScene, type LineupPose,
} from './demoScenes';

type DemoWindow = typeof window & {
  __aislandWorldReady?: boolean; __aislandWorldLoadMs?: number; __aislandFps?: number; __aislandWorldView?: WorldView;
  /** With `&lineup=`: where the lineup stands (map metres), for the camera. */
  __aislandLineup?: { x: number; y: number; h: number };
  /** The ground's height at a map point (metres), so e2e can aim the camera at a place (Task 8.0e). */
  __aislandStandH?: (x: number, y: number) => number;
  /**
   * With `&scene=` (Task 5.1): the picture's camera, how long it plays, and the play itself (a strike, an opening door). A
   * lineup has one too (Task 5.4): its play runs the five's moves from a fixed start, so its picture is the same every time.
   */
  __aislandScene?: { camera: DemoScene['camera']; step: number; play?: () => void };
};

const FRAME_EVERY = 0.2;
/** Two agents walking in circles: one by the house, one on the south beach. */
const WALKERS: { id: AgentId; c: { x: number; y: number }; r: number }[] = [
  { id: 'agent-1', c: { x: 6, y: 15 }, r: 4 },
  { id: 'agent-2', c: { x: -5, y: 46 }, r: 3 },
];
const WALK = 1.4;
/** Three zombies on the south beach: two shamble slowly round the second agent, one stands. */
const ZOMBIE_WALK = 0.5;
const ZOMBIES: { id: string; c: { x: number; y: number }; r: number; still?: boolean }[] = [
  { id: 'zombie#1', c: { x: -5, y: 46 }, r: 6 },
  { id: 'zombie#2', c: { x: -5, y: 46 }, r: 9 },
  { id: 'zombie#3', c: { x: -9, y: 42 }, r: 0, still: true },
];

/**
 * `&lineup=walk,sit,…` (Task 8.0c): the five agents in their default looks side by side, each in the pose listed (one for
 * all), climbing down too (Task 5.4), at a job or knocked down (Task 5.6). The moving ones move (`lineupMove`), so their
 * steps, a jump and a climb show. `&at=pond` stands them somewhere else (`lineupSpot`, Task 5.6). `&count=N` (Task 3.11)
 * stands N of them (1 to 10) instead of the five.
 */
/** A lineup picture (Task 5.4): from 8 m in front, 2.2 m up, at 10:00. Its play starts the moves at `from` (a whole number of every loop) and runs `frames` of them. */
const LINEUP_PICTURE = { camera: { from: [0, 2.2, 8] as [number, number, number], hour: 10, phase: 'day' as const }, from: 6000, frames: 16, step: 0.02 };

/** The lineup's poses, one for each of `count`: as listed, the last one listed for the rest. */
function lineupPoses(count: number): LineupPose[] | null {
  const raw = new URLSearchParams(window.location.search).get('lineup');
  if (raw === null) return null;
  const list = raw.split(',').map((s) => (LINEUP_POSES.includes(s as LineupPose) ? (s as LineupPose) : 'idle'));
  return Array.from({ length: count }, (_, i) => list[Math.min(i, list.length - 1)]);
}

/**
 * Task 8.1, for pictures of faces on every look: `&skins=5,4,3,2,1` gives the five in the lineup these skin tones (0 is
 * the lightest), `&accessory=glasses` gives them all that accessory, and `&face=happy` shows that face on every one.
 */
function lineupLooks(agents: AgentConfig[]): AgentConfig[] {
  const q = new URLSearchParams(window.location.search);
  const skins = q.get('skins')?.split(',').map(Number);
  const accessory = q.get('accessory') as Accessory | null;
  return agents.map((a, i) => ({
    ...a,
    appearance: {
      ...a.appearance!,
      ...(skins && Number.isInteger(skins[i]) ? { skin: skins[i] } : {}),
      ...(accessory && ACCESSORIES.includes(accessory) ? { accessory } : {}),
    },
  }));
}
/** `&held=ball+shell,big_rock,…` (Task 8.1; a query string reads + as a space, so either splits): what each of the five holds, oldest first, for pictures of things in hands. */
function lineupHeld(ids: AgentId[]): Partial<Record<AgentId, { id: string; kind: string }[]>> {
  const raw = new URLSearchParams(window.location.search).get('held');
  if (!raw) return {};
  const per = raw.split(',');
  return Object.fromEntries(ids.map((id, i) => [id, (per[i] ?? '').split(/[+ ]/).filter(Boolean).map((kind, n) => ({ id: `${id}-${kind}-${n}`, kind }))]));
}
function lineupFace(): Expression | null {
  const f = new URLSearchParams(window.location.search).get('face');
  return f && (EXPRESSIONS as readonly string[]).includes(f) ? (f as Expression) : null;
}

/** On the Classic island (Task 3.3) the two walkers go round where agents start and on the south beach; nothing else is out. */
const CLASSIC_WALKERS: typeof WALKERS = [
  { id: 'agent-1', c: { x: 0, y: 5 }, r: 1 },
  { id: 'agent-2', c: { x: -3, y: 14.5 }, r: 1 },
];

/**
 * The island's objects for a picture (copies; the generated island is untouched). With `&homes=N` (Task 3.5) each home
 * belongs to the agent of its slot, as a run of N agents gives them out, so its door shows in its owner's colour; with
 * `&doors=open` every door stands open.
 */
function demoObjects(gen: GeneratedWorld): WorldObject[] {
  const q = new URLSearchParams(window.location.search);
  const homes = Number(q.get('homes'));
  const objects = Number.isInteger(homes) && homes >= 1 ? withOwners(gen, homes) : gen.objects;
  const open = q.get('doors') === 'open';
  return objects.map((o) => (o.kind === 'door' && open ? { ...o, state: { ...o.state, open: true } } : o));
}

/**
 * `&island=big` (Task 8.0e): the Big island instead of the Full one, for pictures of the village and its forest;
 * `&island=classic` (Task 3.3): the Classic island.
 * `&homes=N` (Task 3.2): an island with N houses (1–10), for pictures of the village at each house size; else the presets' five.
 * `&doors=open` (Task 3.5): every door open (`demoObjects`).
 * `&worldgen=N` (Task TR): the island as world version N builds it (1 to WORLDGEN_VERSION), for before-and-after pictures
 * (version 2 still has the running track); else the newest.
 */
function demoWorld(): WorldConfig {
  const q = new URLSearchParams(window.location.search);
  const island = q.get('island');
  const w = island === 'big' ? bigWorld(1) : island === 'classic' ? classicWorld(1) : fullWorld(1);
  const homes = Number(q.get('homes'));
  const version = Number(q.get('worldgen'));
  return {
    ...w,
    ...(Number.isInteger(homes) && homes >= 1 && homes <= AGENT_LIMIT ? { homes } : {}),
    ...(Number.isInteger(version) && version >= 1 && version <= WORLDGEN_VERSION ? { worldgenVersion: version } : {}),
  };
}

/** Dev and e2e only (?view=world-demo): the Full island, seed 1, with demo agents, or the five in a row (`&lineup=`). */
export function WorldDemo() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const w = window as DemoWindow;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const view = new WorldView(canvasRef.current!, { reducedMotion, overlay: overlayRef.current! });
    const timers: ReturnType<typeof setInterval>[] = [];
    let alive = true;
    const scene = sceneOf(new URLSearchParams(window.location.search).get('scene') ?? '');
    const count = lineupCount(new URLSearchParams(window.location.search).get('count'));
    const lineup = scene ? null : lineupPoses(count);
    const spot = lineupSpot(new URLSearchParams(window.location.search).get('at'));
    const lineupCamera = { ...LINEUP_PICTURE.camera, at: [spot.x, spot.y] as [number, number] };
    const config = {
      ...defaultRunConfig(scene ? scene.world : demoWorld()),
      agents: scene ? scene.agents : lineup ? lineupLooks(agentsOf(count)) : [defaultAgent(0, 'fake', 'demo'), defaultAgent(1, 'fake', 'demo')],
    };
    const t0 = performance.now();
    const gen = scene ? generated(config.world) : generateWorld(config.world);
    const grid = gen.grid;
    // On the Classic island the Full island's spots are sea: its walkers have their own, and no zombie or extra is out.
    const classic = !scene && config.world.island === 'classic';
    // Ids clear of the island's own objects: the market's sign is sign#1 (Task 5.1).
    const extras: WorldObject[] = classic ? [] : [
      { id: 'sign#900', kind: 'sign', name: 'sign', pos: { x: 3, y: 20, h: grid.standH(3, 20) }, radius: 0.3, state: { text: 'Welcome' } },
      { id: 'sand_writing#1', kind: 'sand_writing', name: 'writing in the sand', pos: { x: 7, y: 47, h: grid.standH(7, 47) }, radius: 0.5, state: { text: 'Hello island' } },
    ];
    let t = 0;
    /**
     * The lineup at island time `at`, each in its pose and where its move has it (`still`: the movers standing there instead;
     * a job or a knocked-down body is drawn as it is, Task 5.6).
     */
    const standing = (poses: LineupPose[], at: number, still = false): Frame => ({
      t: at, items: [], zombies: [],
      agents: config.agents.map((a, i): Frame['agents'][number] => {
        const m = lineupMove(poses[i], at);
        const x = lineupX(spot, i, count), y = spot.y + m.dy;
        const h = grid.standH(x, y) + m.dh, anim = still ? 'idle' : m.anim;
        return m.act ? [a.id, x, y, h, 180, anim, m.act] : [a.id, x, y, h, 180, anim];   // facing south, towards the camera
      }),
    });
    /** Pushes the lineup's frame at `at`, and one just before it when a pose loops back to its start then, so it is there at once. */
    const pushLineup = (poses: LineupPose[], at: number): void => {
      const loops = poses.some((p) => { const l = lineupLoop(p); return l !== null && Math.abs(at / l - Math.round(at / l)) < 1e-6; });
      if (loops) view.pushFrame(standing(poses, at - 0.001));
      view.pushFrame(standing(poses, at));
    };
    const frame = (): Frame => (scene ? scene.frame(gen) : lineup ? standing(lineup, t) : {
      t,
      items: [],
      zombies: classic ? [] : ZOMBIES.map(({ id, c, r, still }) => {
        const a = still ? 0 : (t * ZOMBIE_WALK) / r + (id === 'zombie#2' ? 2 : 0);
        const x = c.x + r * Math.cos(a), y = c.y + r * Math.sin(a);
        return [id, x, y, grid.standH(x, y)];
      }),
      agents: (classic ? CLASSIC_WALKERS : WALKERS).map(({ id, c, r }) => {
        const a = (t * WALK) / r;
        const x = c.x + r * Math.cos(a), y = c.y + r * Math.sin(a);
        const ahead = { x: c.x + r * Math.cos(a + 0.05), y: c.y + r * Math.sin(a + 0.05) };
        return [id, x, y, grid.standH(x, y), bearingDeg({ x, y }, ahead), 'walk'];
      }),
    });
    if (lineup) w.__aislandLineup = { x: spot.x, y: spot.y, h: grid.standH(spot.x, spot.y) };
    w.__aislandStandH = (x, y) => grid.standH(x, y);

    const objects = scene ? (scene.objects?.(gen) ?? gen.objects) : [...demoObjects(gen), ...extras];
    void view.load({ config, edits: [], items: gen.items, objects, frame: frame() }).then(() => {
      if (!alive) return;
      w.__aislandWorldLoadMs = performance.now() - t0;
      view.setClock(10, 'day');
      if (scene) {
        // A picture scene (Task 5.1): its hour and what its people hold; nothing moves unless its play says so. The picture
        // aims the camera from `__aislandScene.camera` (e2e/stage5-looks.spec.ts).
        view.setClock(scene.camera.hour, scene.camera.phase);
        // `&held=` (Task 5.7 fix round 1) gives a scene's people other things to hold, or (`&held=`) nothing.
        const held = new URLSearchParams(window.location.search).has('held') ? lineupHeld(config.agents.map((a) => a.id)) : scene.held;
        if (held) view.setHeld(held);
        w.__aislandScene = { camera: scene.camera, step: scene.step, play: scene.play ? () => scene.play!(view, gen) : undefined };
      }
      const face = lineup ? lineupFace() : null;
      if (face) view.setExpressions(Object.fromEntries(config.agents.map((a) => [a.id, face])));
      if (lineup) view.setHeld(lineupHeld(config.agents.map((a) => a.id)));
      let n = 0;
      const frames = scene ? null : setInterval(() => {
        n++;
        t = n * FRAME_EVERY;
        if (lineup) pushLineup(lineup, t);
        else view.pushFrame(frame());
      }, FRAME_EVERY * 1000);
      if (frames) timers.push(frames);
      const bursts = lineup ? burstKinds(new URLSearchParams(window.location.search).get('burst')) : [];
      if (lineup && bursts.length) {
        // The burst picture (Task 5.5): everyone stands; one burst of each kind goes off in a row in front of them.
        w.__aislandScene = {
          camera: { ...lineupCamera, from: BURST_PICTURE.from }, step: BURST_PICTURE.step,
          play: () => {
            if (frames) clearInterval(frames);
            view.pushFrame(standing(lineup, LINEUP_PICTURE.from, true));
            view.stepFor(0.1);
            bursts.forEach((kind, i) => {
              const p = burstSpot(i, bursts.length, spot);
              view.emitAt(kind, new THREE.Vector3(p.x, grid.standH(p.x, p.y) + 0.02, p.y));
            });
          },
        };
      } else if (lineup) {
        // The picture (Task 5.4): the frames stop, everyone stands at the start of their move, then the moves run frame by
        // frame on the view's own clock, so it is the same every time.
        w.__aislandScene = {
          camera: lineupCamera, step: LINEUP_PICTURE.step,
          play: () => {
            if (frames) clearInterval(frames);
            const from = LINEUP_PICTURE.from;
            view.pushFrame(standing(lineup, from, true));
            view.stepFor(0.1);
            for (let k = 1; k <= LINEUP_PICTURE.frames; k++) {
              pushLineup(lineup, from + k * FRAME_EVERY);
              view.stepFor(FRAME_EVERY);
            }
          },
        };
      }
      timers.push(setInterval(() => { w.__aislandFps = view.fps; }, 1000));
      if (!lineup && !scene) view.showSpeech('agent-1', 'What a lovely morning on the island!', 'say');
      w.__aislandWorldView = view;                 // lets dev tools and e2e drive the camera and clock
      w.__aislandWorldReady = true;
    });

    return () => {
      alive = false;
      for (const id of timers) clearInterval(id);
      // Its hooks go with it (renderer M9), so nothing drives a closed view.
      dropHooks(w as unknown as Record<string, unknown>, '__aislandWorldView', view, ['__aislandWorldReady', '__aislandWorldLoadMs', '__aislandFps', '__aislandLineup', '__aislandStandH', '__aislandScene']);
      view.dispose();
    };
  }, []);

  return (
    <div style={{ position: 'fixed', inset: 0, overflow: 'hidden', background: '#0d1630' }}>
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
      <div ref={overlayRef} />
    </div>
  );
}
