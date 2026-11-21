import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { GestureState } from './gestureState';
import {
  HAIR_PALETTE, OUTFIT_PALETTE, SKIN_PALETTE, appearanceSaved, type Appearance, type Build, type Height, type Outfit,
} from '../../../shared/appearance';
import { slotOf, type AgentColor } from '../../../shared/config';
import { WORK_KINDS, type AnimState, type FrameAct, type WorkKind } from '../../../shared/events';
import type { Expression } from '../../../shared/expression';
import type { FeedGestureKind } from '../../../shared/live';
import {
  CRUMBLE, FALL, LUNGE_HIT, RISE, crumble, fallPose, hurtPose, lungePose, popIn, strikePose, strikeWeight, type StrikeStyle,
} from './combatMotion';
import { AGENT_COLOURS } from './agentColours';
import { easeInOut } from './easing';
import { FaceAnimator, type FaceMesh } from './faceAnimator';
import { FACES, type FaceInk, type FacePart } from './faces';
import { CYCLE_M, FULL_SPEED, gaitOf, gaitPhase, transitionsOf, turnLean } from './gait';
import { itemMesh } from './itemModels';
import { PILLOW_M } from './furniture';
import { BLEND_SECONDS, CROUCHED, LEG_LENGTH, PoseFader, STILL, type JointPose } from './poseBlend';
import type { ParticleKind } from './particles';
import { FISH_CAST, WORK_BEAT, WORK_PARTICLES, WORK_TOOL, handItems, impactsBetween, workPose } from './workPoses';

export { AGENT_COLOURS, agentCss } from './agentColours';

const EYE = 0x1c1d24;
/**
 * Eye whites (Task 8.1): every open eye sits on a warm white a little bigger than it, just behind it, so the eyes read on
 * the darkest skin (the dark eye alone was 1.7:1 against it). On light skin the white is close to the skin, so the face
 * looks as before. Shut eyes are lines and have none.
 */
const EYE_WHITE = 0xf3eee6, WHITE_GROW: [number, number] = [0.035, 0.025];
/**
 * Shut eyes on a dark skin (Task 8.1): where the dark eye stands at under 3:1 against the skin (the two darkest tones), a
 * shut eye's line sits on a lid of the skin lightened, a little bigger than it, so the line reads at 3:1 or more (`lidHex`).
 */
const LID_GROW: [number, number] = [0.03, 0.03];
/** A lid's luminance (WCAG): 3.2:1 against the eye, so the line reads; and at least a little lighter than the skin. */
const LID_LUMINANCE = 3.2 * (0.0122 + 0.05) - 0.05, LID_MIN_LIGHTEN = 1.3;
const MOUTH = 0x9a4a46;
/** The faces' other inks (Task 8.0d): an open mouth's inside, a blush, a tear, heart eyes. */
const MOUTH_IN = 0x4a1f22, BLUSH = 0xf0899a, TEAR = 0x6cc4ef, HEART = 0xe0405e;
const SHOE = 0x2a2626;
/** Worn running shoes: the same teal and white as the dropped pair (world/itemModels.ts). */
const RUN_SHOE = 0x2fb5c8, RUN_SOLE = 0xf2f4f7;
const GREY = 0x8d8f94;
/**
 * The badge's rings (Ruling JY): a light one round the agent's colour, then a dark rim, so the colour reads as a badge of its
 * own on any outfit, one of its own colour included.
 */
const BADGE_RIM = 0x23262b, BADGE_RING = 0xf7f4ec;
/** Trousers under a shirt, a jacket or a robe; an undershirt's cream; brass buttons. */
const TROUSERS = 0x3a3f52, DARK_TROUSERS = 0x2f3441, CREAM = 0xefe6d2, BRASS = 0xe3c35a, BELT = 0x4a3426, SASH = 0xd9b45a;
/** Glasses (Task 8.1): light steel frames, so the dark eyes inside them still show (near-black frames swallowed them). */
const STRAW = 0xd9b86a, HAT_BAND = 0x7a4a2a, GLASSES = 0xa4adb8, SCARF = 0x2f7d8c, SCARF_STRIPE = 0xf0e6d0;
const PETALS = 0xf27aa6, FLOWER_HEART = 0xf5d042, LEAF = 0x4f9a4a;

/** Sizes in metres for a medium, regular body: legs 0.75, torso 0.5, head 0.5, hair on top, about 1.85 m in all. */
const LEG_H = LEG_LENGTH, TORSO_H = 0.5, HEAD = 0.5, ARM_H = 0.5;
/** The detail block: half a voxel, for the face, the hands and the hair (spec §14.4). */
const D = 0.125;
/** How tall: about 7.5, 8 or 8.5 blocks (Ruling FA). Only the drawing; the sim's body is the same for all three. */
const HEIGHT_SCALE: Record<Height, number> = { shorter: 7.5 / 8, medium: 1, taller: 8.5 / 8 };
/** How wide: the torso, its depth, a leg and an arm. */
const BUILD: Record<Build, { torsoW: number; torsoD: number; legW: number; armW: number }> = {
  slim: { torsoW: 0.46, torsoD: 0.27, legW: 0.22, armW: 0.17 },
  regular: { torsoW: 0.52, torsoD: 0.3, legW: 0.25, armW: 0.2 },
  broad: { torsoW: 0.6, torsoD: 0.34, legW: 0.28, armW: 0.23 },
};

/** In the water the body sinks as far whatever its height (the water and the pool's floor don't change): metres. */
const SWIM_DROP = 1.15;              // only the chest, arms and head stay above the water line
const SOAK_DROP = 1.2;               // soaking: the water comes up to the shoulders
/**
 * Sitting in a boat: how far the body sinks from standing. A rider's feet are 0.25 m over the sea (the sim's RIDE_H), so
 * its hips (the top of its legs) come to 0.37 m, just over the boat's seat, with its legs out in front. Whatever its
 * height, its hips sit this high above its feet.
 */
const SIT_HIPS = 0.12;
/** Crouching to hide (Task 7.2), as a cook crouches by its pot (Task 5.6): poseBlend's CROUCHED. */
const CROUCH = CROUCHED;
/**
 * Ducking under a deck in a boat: it lies back along the boat, feet to the bow, its back on the boat's floor, so all of it
 * stays under the 0.5 m underside of the dock and pier decks it passes beneath. `z`: where its feet go; a body taller than
 * the boat allows from there slides forward, up to `maxZ`, so its head stays inside the stern (-1.1).
 */
const DUCK = { y: -0.05, z: 0.85, maxZ: 1.15, sternRoom: 1.05 };
/** Lying on its back (asleep, dead): how high its middle is above the ground. */
const LIE_Y = 0.17;
/** How much the body bobs while it walks, runs or carries a heavy load (metres; none with reduced motion). */
const BOB = { walk: 0.025, run: 0.04, carry: 0.03 };
/** A heavy carrier's legs swing this far (radians each way): shorter steps than a walk's 0.55 (Task 5.6). */
const CARRY_STRIDE = 0.4;
/**
 * Climbing down a ledge or a trunk (Task 5.4), the way it goes: the body sinks `drop` (metres, for a medium body) onto bent
 * legs that take turns reaching down past the edge, leans `pitch` forward and bends its head `nod` to watch its feet.
 */
const CLIMB_DOWN = { drop: 0.32, pitch: 0.3, nod: 0.35 };
/**
 * Standing (Task 5.4): a breath lifts the body a few millimetres (`depth`, top to bottom) `hz` times a second, each agent at
 * its own pace (within ±10%); asleep, slower and deeper. Every 6 to 12 s of standing (`every`, hashed by agent) it looks to
 * one side, `yaw` radians, for `seconds`: a quarter of that to turn its head, half held, a quarter to turn back.
 */
const BREATH = { idle: { depth: 0.006, hz: 0.25 }, sleep: { depth: 0.01, hz: 0.15 } };
const LOOK = { yaw: 0.35, seconds: 1.2, every: [6, 12] as const };
/** A lean into a turn follows the turn this fast (a share of the gap a second, exponentially), so a corner doesn't twitch. */
const LEAN_RATE = 10;
/**
 * A dip (the crouch before a jump, the squash after one; fix round 1, review minor 1): the hips go down and the legs tuck up
 * into them by as much, so the feet stay where they are, and the body leans forward this much (radians) per metre of dip.
 */
const DIP_LEAN = 1.25;
/** Where a shot of fire leaves the hands of a medium body, above its feet (metres). */
const HANDS_UP = 1.1;
/** Where a blow lands on a medium body, above its feet (metres): its chest, where the sparks fly (Task 5.7). */
const CHEST = LEG_H + TORSO_H * 0.6;
/**
 * The red of a hit (Task 5.7): the body's own materials glow this colour, at most `strength` of it (linear), fading as the
 * flash does: a red cast at a glance by day and at night, with the body's own shading still showing. A colour change, so it shows
 * under reduced motion too.
 */
const HURT_GLOW = { hex: 0xff2a1a, strength: 0.16 };
const HURT_RED = new THREE.Color(HURT_GLOW.hex);
/** Knocked down (Task 5.7): its head rolls slowly side to side, `yaw` radians each way, `hz` times a second. */
const DIZZY = { yaw: 0.3, hz: 0.7 };
/** The poses a body lies in: a hit leaves them lying as they are (only the flash shows). */
const LYING_POSES = new Set<BodyPose>(['sleep', 'dead', 'knocked']);
/**
 * A tool in the hand (Task 5.6), held by the end of its handle (`GRIP_IN` m in from it) and pointing `angle` radians forward
 * of the arm's line at its job, as a tool reaches out of the fist: the axe square to the arms (its head meets the trunk at
 * waist height), the pickaxe straight on from them (its blow lands low in front), the rod well forward (held out over the
 * water). `roll` turns an axe's blade or a pickaxe's head to lead its swing. Away from its job a tool is carried, pointing
 * up along the arm, a little in front of it (`CARRY_ANGLE`): a rod's tip over the head, an axe's or a pick's head by the
 * shoulder; it never reaches below the hand. Tools keep their own
 * size; everything else hangs from the fingers, at most 30 cm. Task 5.7 (fix round 1): a stick and a torch are gripped
 * the same way, like a club, at their own size; swung, they point on out of the fist a little above the arm's line (their
 * `angle` is their swing's), so a slash sweeps them across in front.
 */
const TOOL_GRIP: Record<string, { angle: number; roll: number }> = {
  axe: { angle: 1.4, roll: Math.PI / 2 },
  pickaxe: { angle: 0, roll: Math.PI / 2 },
  wooden_pickaxe: { angle: 0, roll: Math.PI / 2 },
  fishing_rod: { angle: 1.3, roll: 0 },
  stick: { angle: 0.2, roll: 0 },
  torch: { angle: 0.2, roll: 0 },
};
const GRIP_IN = 0.06, CARRY_ANGLE = Math.PI - 0.3;
/**
 * Where a tool is put away (Task 5.6, review): lying down, seated, in the water and climbing, its hands are not free to hold
 * one, so it is not drawn (nothing of it goes through the ground, a bed or a boat). Small things still hang from the fingers.
 */
const TOOLS_AWAY = new Set<BodyPose>(['sleep', 'dead', 'knocked', 'duck', 'sit', 'swim', 'soak', 'climb', 'climb_down']);
/**
 * The fishing line and its bobber (Task 5.6): a thin pale line from the rod's tip (or the hand, fishing by hand) to a red and
 * white bobber half in the water. As it is cast the bobber flies out on a low arc (`arc` m up at its middle); on the water it
 * bobs `bob` m every `bobSeconds`, and dips `dip` m for `dipShare` of a beat at each tug.
 */
const LINE = { thick: 0.012, colour: 0xe8e8e8, arc: 0.6, bob: 0.015, bobSeconds: 1.6, dip: 0.04, dipShare: 0.15 };
const BOBBER = { size: 0.07, half: 0.035, top: 0xd8553f, bottom: 0xf6f3ea };

/** The face's plane on the head's front: its blocks, and a block laid over one (a dizzy eye's hollow) a little in front. */
const FACE_Z = HEAD / 2 + 0.01, FACE_DEPTH = 0.02, TOP_Z = HEAD / 2 + 0.0225, TOP_DEPTH = 0.005;
/** An eye's white (Task 8.1) sits 4 mm behind the face's plane, so the eye in front of it never fights it for the same depth. */
const WHITE_Z = FACE_Z - 0.004;

/**
 * How the body is drawn: an animation state from the frames, or one the view picks from where the agent is (Task 5.4):
 * `soak` while it swims in an onsen pool, `sit` while it rides in a boat, `duck` while its boat passes under a deck, and
 * `climb_down` while it climbs down (owner feedback Task 5.4: a climb whose next frame is lower).
 * A frame's act (Task 5.2) is drawn instead of `anim`: `knocked` lies on its back; a work kind is drawn at its job (Task 5.6).
 */
export type BodyPose = AnimState | FrameAct | 'soak' | 'sit' | 'duck' | 'climb_down';

/**
 * How a body moves between two drawn frames (Task 5.4): `metres` covered (its steps follow them, so a slowed body takes
 * slower steps instead of sliding) and `turnRate`, how fast it turns (radians a second, positive to its left), which leans
 * a walker or a runner into the turn. `dip`, optional: how far it sinks on bent knees now (metres; the crouch before a
 * jump and the squash after one), laid over the pose after the cross-fade so it is never smeared.
 */
export interface Motion { metres: number; turnRate: number; dip?: number }

/**
 * Where a part hangs: the body, a leg or an arm (they swing from the hip or the shoulder), the head (it turns and nods at the
 * neck, Task 5.4), or the hat (on the head, off while lying down).
 */
type PartGroup = 'body' | 'legL' | 'legR' | 'armL' | 'armR' | 'head' | 'headwear';
/**
 * One named block of the body: its size and centre in metres (in its group's frame) and its colour. `own`: drawn as a mesh
 * of its own (the shoes and soles, which change colour); the rest are merged per group and colour, so an agent is a couple
 * of dozen draws whatever it wears.
 */
interface Part { name: string; group: PartGroup; hex: number; size: [number, number, number]; at: [number, number, number]; own?: boolean }

const shade = (hex: number, k: number): number => new THREE.Color(hex).multiplyScalar(k).getHex();
const Z_AXIS = new THREE.Vector3(0, 0, 1);

/** What each outfit puts on the legs, the torso and the arms, and how its waist is finished. */
function outfitColours(outfit: Outfit, colour: number, skin: number): { legs: number; top: number; waist: number; sleeve: number; shortSleeves: boolean } {
  switch (outfit) {
    case 'shirt_trousers': return { legs: TROUSERS, top: colour, waist: BELT, sleeve: colour, shortSleeves: false };
    case 'dress': return { legs: skin, top: colour, waist: shade(colour, 0.75), sleeve: colour, shortSleeves: true };
    case 'overalls': return { legs: colour, top: CREAM, waist: colour, sleeve: CREAM, shortSleeves: true };
    case 'jacket': return { legs: DARK_TROUSERS, top: colour, waist: shade(colour, 0.8), sleeve: colour, shortSleeves: false };
    case 'robe': return { legs: DARK_TROUSERS, top: colour, waist: SASH, sleeve: colour, shortSleeves: false };
  }
}

/** Every block of a little voxel person in look `a`, wearing `badge` (its agent's colour) on its chest. Faces +Z, feet at 0. */
function bodyParts(a: Appearance, badge: number): Part[] {
  const parts: Part[] = [];
  const add = (name: string, group: PartGroup, hex: number, size: [number, number, number], at: [number, number, number], own = false): void => {
    parts.push({ name, group, hex, size, at, ...(own ? { own } : {}) });
  };
  const { torsoW, torsoD, legW, armW } = BUILD[a.build];
  const k = torsoW / BUILD.regular.torsoW;
  const skin = SKIN_PALETTE[a.skin].hex, hair = HAIR_PALETTE[a.hairColour].hex, colour = OUTFIT_PALETTE[a.outfitColour].hex;
  const o = a.outfit;
  const wear = outfitColours(o, colour, skin);
  const lx = torsoW / 4;
  const headY = LEG_H + TORSO_H;

  // Legs hang from the hips, with shoes that stick out a little at the front; a dress or a robe hangs in two halves from
  // them, so it swings with each step and comes up with the legs when the body sits.
  for (const [side, g] of [['left', 'legL'], ['right', 'legR']] as const) {
    add(`leg.${side}`, g, wear.legs, [legW, LEG_H - 0.1, legW], [0, -(LEG_H - 0.1) / 2, 0]);
    add(`shoe.${side}`, g, SHOE, [legW, 0.1, legW + 0.07], [0, -LEG_H + 0.05, 0.035], true);
    add(`sole.${side}`, g, RUN_SOLE, [legW + 0.02, 0.035, legW + 0.09], [0, -LEG_H + 0.0175, 0.035], true);
    if (o === 'dress' || o === 'robe') {
      const half = lx + legW / 2 + 0.04, long = o === 'dress' ? 0.3125 : 0.47;
      add(`outfit.${o}.skirt.${side}`, g, colour, [half, long, legW + 0.1], [side === 'left' ? lx - half / 2 : half / 2 - lx, -long / 2, 0]);
    }
  }

  // The torso, finished at the waist, and what the outfit adds on top.
  add(`outfit.${o}.top`, 'body', wear.top, [torsoW, TORSO_H - 0.08, torsoD], [0, LEG_H + 0.08 + (TORSO_H - 0.08) / 2, 0]);
  add(`outfit.${o}.waist`, 'body', wear.waist, [torsoW + 0.01, 0.08, torsoD + 0.01], [0, LEG_H + 0.04, 0]);
  if (o === 'overalls') {
    add('outfit.overalls.bib', 'body', colour, [0.34 * k, 0.3, 0.04], [0, LEG_H + 0.08 + 0.15, torsoD / 2]);
    for (const [side, x] of [['left', -0.12 * k], ['right', 0.12 * k]] as const) {
      add(`outfit.overalls.strap.${side}`, 'body', colour, [0.06, 0.13, torsoD + 0.02], [x, headY - 0.065, 0]);
      add(`outfit.overalls.button.${side}`, 'body', BRASS, [0.05, 0.05, 0.02], [x, LEG_H + 0.36, torsoD / 2 + 0.02]);
    }
  } else if (o === 'jacket') {
    add('outfit.jacket.shirt', 'body', CREAM, [0.1, TORSO_H - 0.12, 0.02], [0, LEG_H + 0.1 + (TORSO_H - 0.12) / 2, torsoD / 2 + 0.01]);
    add('outfit.jacket.collar', 'body', shade(colour, 0.8), [torsoW - 0.04, 0.0625, torsoD + 0.04], [0, headY - 0.03, 0]);
  } else if (o === 'robe') {
    add('outfit.robe.collar', 'body', shade(colour, 0.75), [torsoW - 0.1, 0.06, torsoD + 0.02], [0, headY - 0.03, 0]);
  } else if (o === 'shirt_trousers') {
    add('outfit.shirt_trousers.collar', 'body', shade(colour, 0.82), [0.22 * k, 0.05, 0.02], [0, headY - 0.04, torsoD / 2 + 0.01]);
  }

  // The badge: the agent's own colour in a light ring and a dark rim, on the chest (on the bib of overalls), whatever the outfit.
  const chest = torsoD / 2 + (o === 'overalls' || o === 'jacket' ? 0.02 : 0);
  const [bx, by] = o === 'overalls' ? [-0.07 * k, LEG_H + 0.23] : [-torsoW / 2 + 0.115, LEG_H + 0.3];
  add('badge.rim', 'body', BADGE_RIM, [0.2, 0.2, 0.02], [bx, by, chest + 0.01]);
  add('badge.ring', 'body', BADGE_RING, [0.17, 0.17, 0.02], [bx, by, chest + 0.015]);
  add('badge', 'body', badge, [D, D, 0.02], [bx, by, chest + 0.02]);

  // Arms hang from the shoulders: a sleeve (a short one shows the arm), and a hand of detail blocks.
  const ax = torsoW / 2 + armW / 2;
  for (const [side, g] of [['left', 'armL'], ['right', 'armR']] as const) {
    if (wear.shortSleeves) {
      add(`outfit.${o}.sleeve.${side}`, g, wear.sleeve, [armW + 0.02, 0.15, armW + 0.02], [0, -0.075, 0]);
      add(`arm.${side}`, g, skin, [armW - 0.02, ARM_H - 0.29, armW - 0.02], [0, -0.15 - (ARM_H - 0.29) / 2, 0]);
    } else if (o === 'robe') {
      add(`outfit.robe.sleeve.${side}`, g, wear.sleeve, [armW + 0.06, ARM_H - 0.1, armW + 0.06], [0, -(ARM_H - 0.1) / 2, 0]);
    } else {
      add(`outfit.${o}.sleeve.${side}`, g, wear.sleeve, [armW, ARM_H - 0.14, armW], [0, -(ARM_H - 0.14) / 2, 0]);
      if (o === 'jacket') add(`outfit.jacket.cuff.${side}`, g, shade(colour, 0.75), [armW + 0.02, 0.0625, armW + 0.02], [0, -(ARM_H - 0.14) + 0.03, 0]);
    }
    add(`hand.${side}`, g, skin, [armW - 0.04, D, armW - 0.04], [0, -ARM_H + D / 2, 0]);
  }

  // The head, its own mesh (a sick face tints it, Task 8.0d), and a nose. The eyes, brows and mouth are the face's: one of
  // the 17 faces (faces.ts), drawn by the model's face groups.
  add('head', 'head', skin, [HEAD, HEAD, HEAD], [0, headY + HEAD / 2, 0], true);
  add('nose', 'head', shade(skin, 0.88), [0.0625, 0.0625, 0.025], [0, headY + 0.19, HEAD / 2 + 0.0125]);

  // Hair, in detail blocks: a cap on top, and the style's own shape.
  const W = HEAD + 0.04;
  const h = (piece: string, size: [number, number, number], at: [number, number, number], hex = hair): void => add(`hair.${a.hair}.${piece}`, 'head', hex, size, at);
  if (a.hair !== 'none') h('top', [W, D, W], [0, headY + HEAD + 0.0225, 0]);
  if (a.hair !== 'none' && a.hair !== 'curly') h('fringe', [W, 0.0625, D], [0, headY + HEAD - 0.03, HEAD / 2 - 0.0425]);
  if (a.hair === 'long') {
    h('back', [W, 0.625, D], [0, headY + 0.1875, -HEAD / 2]);
    for (const [side, x] of [['left', -0.27], ['right', 0.27]] as const) h(`side.${side}`, [0.0625, 0.4375, 0.3125], [x, headY + 0.28, -0.06]);
  } else if (a.hair !== 'none') {
    h('back', [W, a.hair === 'curly' ? 0.375 : 0.3125, D], [0, headY + HEAD - (a.hair === 'curly' ? 0.1875 : 0.156), -HEAD / 2]);
    for (const [side, x] of [['left', -0.27], ['right', 0.27]] as const) h(`side.${side}`, [0.0625, 0.1875, 0.25], [x, headY + 0.36, -0.06]);
  }
  if (a.hair === 'bun') h('knot', [0.25, 0.1875, 0.25], [0, headY + HEAD + 0.17, -0.09]);
  if (a.hair === 'ponytail') {
    h('tie', [D, 0.0625, D], [0, headY + 0.3, -HEAD / 2 - 0.125], colour);
    h('tail', [D, 0.4375, D], [0, headY + 0.05, -HEAD / 2 - 0.125]);
  }
  if (a.hair === 'curly') {
    const curls: [number, number, number][] = [
      [-0.27, 0.52, 0.12], [0.27, 0.52, 0.12], [-0.27, 0.52, -0.12], [0.27, 0.52, -0.12], [-0.14, 0.52, -0.28], [0.14, 0.52, -0.28],
      [-0.16, 0.53, 0.2], [0.16, 0.53, 0.2], [-0.28, 0.38, -0.02], [0.28, 0.38, -0.02],
    ];
    curls.forEach(([x, y, z], i) => h(`curl.${i + 1}`, [D, D, D], [x, headY + y, z]));
  }

  // What it wears: a straw hat or a cap (taken off while it lies down), glasses, a scarf or a flower behind its ear.
  const top = headY + HEAD;
  switch (a.accessory) {
    case 'hat':
      add('accessory.hat.brim', 'headwear', STRAW, [0.75, 0.0625, 0.75], [0, top, 0]);
      add('accessory.hat.crown', 'headwear', STRAW, [0.56, 0.25, 0.56], [0, top + 0.155, 0]);
      add('accessory.hat.band', 'headwear', HAT_BAND, [0.58, 0.0625, 0.58], [0, top + 0.06, 0]);
      break;
    case 'cap':
      add('accessory.cap.crown', 'headwear', colour, [0.56, 0.1875, 0.56], [0, top + 0.03, 0]);
      add('accessory.cap.visor', 'headwear', shade(colour, 0.8), [0.42, 0.04, 0.22], [0, top - 0.04, HEAD / 2 + 0.11]);
      add('accessory.cap.button', 'headwear', shade(colour, 0.8), [0.0625, 0.03, 0.0625], [0, top + 0.138, 0]);
      break;
    case 'glasses': {
      const z = HEAD / 2 + 0.0175;
      for (const [side, x] of [['left', -0.11], ['right', 0.11]] as const) {
        const s = Math.sign(x);
        add(`accessory.glasses.top.${side}`, 'head', GLASSES, [0.16, 0.025, 0.015], [x, headY + 0.345, z]);
        add(`accessory.glasses.bottom.${side}`, 'head', GLASSES, [0.16, 0.025, 0.015], [x, headY + 0.195, z]);
        add(`accessory.glasses.outer.${side}`, 'head', GLASSES, [0.025, 0.175, 0.015], [x + s * 0.0675, headY + 0.27, z]);
        add(`accessory.glasses.inner.${side}`, 'head', GLASSES, [0.025, 0.175, 0.015], [x - s * 0.0675, headY + 0.27, z]);
        add(`accessory.glasses.temple.${side}`, 'head', GLASSES, [0.02, 0.025, 0.27], [s * 0.26, headY + 0.33, 0.13]);
      }
      add('accessory.glasses.bridge', 'head', GLASSES, [0.06, 0.025, 0.015], [0, headY + 0.29, z]);
      break;
    }
    case 'scarf':
      add('accessory.scarf.wrap', 'body', SCARF, [torsoW + 0.05, D, torsoD + 0.06], [0, headY - 0.03, 0]);
      add('accessory.scarf.end', 'body', SCARF, [D, 0.25, 0.04], [0.1 * k, headY - 0.21, torsoD / 2 + 0.04]);
      add('accessory.scarf.stripe', 'body', SCARF_STRIPE, [D, 0.04, 0.045], [0.1 * k, headY - 0.3, torsoD / 2 + 0.04]);
      break;
    case 'flower':
      add('accessory.flower.petals', 'head', PETALS, [D, D, D], [0.29, headY + 0.36, 0.06]);
      add('accessory.flower.heart', 'head', FLOWER_HEART, [0.02, 0.0625, 0.0625], [0.3625, headY + 0.36, 0.06]);
      add('accessory.flower.leaf', 'head', LEAF, [0.0625, 0.03, D], [0.29, headY + 0.285, 0.13]);
      break;
    case 'none': break;
  }
  return parts;
}

/** A skin the dark eye stands at under 3:1 against (Task 8.1): its shut eyes get a lighter lid. */
function darkSkin(a: Appearance): boolean {
  return (luminance(SKIN_PALETTE[a.skin].hex) + 0.05) / (luminance(EYE) + 0.05) < 3;
}
/** WCAG relative luminance of an sRGB colour (three.js's Color holds it linear). */
function luminance(hex: number): number {
  const c = new THREE.Color(hex);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}
/** A dark skin's lid (fix round 1, review minor 3): the skin lightened until the eye's line reads on it at 3:1 or more. */
function lidHex(skin: number): number {
  return shade(skin, Math.max(LID_MIN_LIGHTEN, LID_LUMINANCE / luminance(skin)));
}

/** The colour of a face's ink on an agent: its own hair for the brows, its own skin for a hollow or a shade. */
function inkHex(ink: FaceInk, a: Appearance): number {
  const skin = SKIN_PALETTE[a.skin].hex;
  switch (ink) {
    case 'eye': return EYE;
    case 'brow': return HAIR_PALETTE[a.hairColour].hex;
    case 'mouth': return MOUTH;
    case 'mouthIn': return MOUTH_IN;
    case 'blush': return BLUSH;
    case 'tear': return TEAR;
    case 'heart': return HEART;
    case 'skin': return skin;
    case 'shade': return shade(skin, 0.82);
  }
}

/** A box of `size` centred at `at`, as geometry of its own (merged ones are disposed with their model). */
function placedBox(size: [number, number, number], at: [number, number, number]): THREE.BufferGeometry {
  return new THREE.BoxGeometry(...size).translate(...at);
}

const boxCache = new Map<string, THREE.BoxGeometry>();
/** A centred box, shared between all agents (the shoes and soles, placed by their mesh). */
function box(w: number, h: number, d: number): THREE.BoxGeometry {
  const key = `${w},${h},${d}`;
  let g = boxCache.get(key);
  if (!g) boxCache.set(key, (g = new THREE.BoxGeometry(w, h, d)));
  return g;
}

function material(hex: number): THREE.MeshLambertMaterial {
  return new THREE.MeshLambertMaterial({ color: hex, flatShading: true });
}

/** A lying medium body's length from its feet to the top of its head (metres, before the height scale), for `basePose`'s default. */
const LIE_LENGTH = LEG_H + TORSO_H + HEAD + D;

/**
 * The joint values of a pose (Task 5.4: what `pose` drew before, as a pure function), at step phase `phase` (radians) for a
 * body `scale` times a medium one's height. `lieLength`: how long the body lies (metres, before the scale), which places it
 * in its boat when it ducks. With reduced motion the walk and the run don't bob and the run doesn't lean; the limbs still swing.
 */
export function basePose(anim: BodyPose, phase: number, scale: number, reducedMotion: boolean, lieLength = LIE_LENGTH): JointPose {
  const p: JointPose = { ...STILL };
  const spread = (s: number): void => { p.armLz = -s; p.armRz = s; };
  /** The body's lift at this point of the step cycle (twice a cycle, one per step); none with reduced motion. */
  const bob = (amount: number): number => (reducedMotion ? 0 : Math.abs(Math.cos(phase)) * amount * scale);
  switch (anim) {
    case 'walk': { const w = Math.sin(phase) * 0.55; p.legL = w; p.legR = -w; p.armL = -w; p.armR = w; p.bodyY = bob(BOB.walk); break; }
    case 'run': {
      const w = Math.sin(phase) * 0.9; p.legL = w; p.legR = -w; p.armL = -w * 1.1; p.armR = w * 1.1;
      if (!reducedMotion) p.pitch = 0.12;
      p.bodyY = bob(BOB.run);
      break;
    }
    case 'swim': {
      p.bodyY = -SWIM_DROP;
      const w = Math.sin(phase);
      p.armL = -1.6 + w * 0.6; p.armR = -1.6 - w * 0.6; spread(0.5);
      break;
    }
    case 'soak':                                    // leaning back a little, arms resting out on the water, still
      p.bodyY = -SOAK_DROP;
      p.pitch = -0.12;
      p.armL = p.armR = -0.35; spread(1.15);
      break;
    case 'sit':                                     // on the ground (Task 7.2) or a boat's seat: legs out in front, hands on the knees
      p.bodyY = SIT_HIPS - LEG_H * scale;
      p.legL = p.legR = -Math.PI / 2;
      p.armL = p.armR = -0.55; spread(0.05);
      break;
    case 'crouch':                                  // hiding (Task 7.2): down low on bent legs, arms drawn in front
      p.bodyY = -CROUCH.drop * scale;
      p.legL = p.legR = -CROUCH.legs;
      p.armL = p.armR = -0.9; spread(-0.1);
      break;
    case 'duck':                                    // lying back in the boat, face up, arms at its sides
      p.pitch = -Math.PI / 2;
      p.bodyY = DUCK.y;
      p.bodyZ = Math.min(DUCK.maxZ, Math.max(DUCK.z, lieLength * scale - DUCK.sternRoom));
      spread(0.05);
      break;
    case 'climb': { const w = Math.sin(phase) * 0.5; p.armL = -2.6 + w; p.armR = -2.6 - w; p.legL = -0.5 - w; p.legR = -0.5 + w; break; }
    case 'climb_down': {
      // Down a ledge or a trunk the way it goes: crouched low, the legs taking turns to reach down past the edge, one hand
      // back on the edge behind it and the other out in front, its head bent to watch its feet.
      const w = Math.sin(phase);
      p.bodyY = -CLIMB_DOWN.drop * scale;
      p.legL = -0.7 + 0.7 * w; p.legR = -0.7 - 0.7 * w;
      p.armL = 0.8; p.armR = -0.8; p.armLz = -0.15; p.armRz = 0.1;
      p.pitch = CLIMB_DOWN.pitch; p.headPitch = CLIMB_DOWN.nod;
      break;
    }
    case 'jump': p.armL = p.armR = -2.7; spread(0.25); p.legL = -0.35; p.legR = 0.2; break;
    case 'carry': {                                 // a heavy load in both arms: shorter, slower steps and a heavier bob (Task 5.6)
      const w = Math.sin(phase) * CARRY_STRIDE; p.legL = w; p.legR = -w;
      p.armL = p.armR = -1.35;
      p.bodyY = bob(BOB.carry);
      break;
    }
    case 'sleep': case 'dead': case 'knocked':
      p.pitch = -Math.PI / 2;                     // lying on the back, face up
      p.bodyY = LIE_Y * scale;
      spread(anim === 'dead' ? 0.5 : anim === 'knocked' ? 0.3 : 0.1);
      break;
    default: break;                                 // idle; a work kind is `workPose`'s (AgentModel.pose)
  }
  return p;
}

/** A number from 0 to 1 for `seed` and `n`, the same every time (a breath's pace, when a look-round comes, which way). */
function hash01(seed: number, n: number): number {
  let h = (seed ^ Math.imul(n + 1, 0x9e3779b1)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** An agent's id as a number (FNV-1a), for `hash01`. */
function seedOf(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/**
 * A little voxel person in the owner's chosen look (Task 8.0c): legs, a torso, arms, a big head with a face, hair, its
 * outfit and what it wears, and its agent's colour as a chest badge. The group's origin is at the feet; the model faces +Z
 * before rotation. With no look given (an old run), it wears its slot's default. Every pose and effect of the old model is
 * kept (Ruling IT); `partNames` lists what is drawn, for the tests and the e2e hook.
 */
export class AgentModel {
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly legR = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly armR = new THREE.Group();
  /**
   * The head turns and nods at the neck (Task 5.4): `neck` pivots there, and `headParts`, inside it, puts back the neck's
   * height, so the head, the face, the hair, the glasses and the hat are placed in the body's own frame as before.
   */
  private readonly neck = new THREE.Group();
  private readonly headParts = new THREE.Group();
  /** A hat or a cap: taken off while the body lies down, so it never pokes through the ground or a deck. */
  private readonly headwear = new THREE.Group();
  private readonly materials = new Map<number, THREE.MeshLambertMaterial>();
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly grey = material(GREY);
  private readonly greyDark = material(0x55575c);
  private readonly runShoe = material(RUN_SHOE);
  private readonly shoes: THREE.Mesh[] = [];
  private readonly soles: THREE.Mesh[] = [];
  private readonly parts: Part[];
  private readonly scale: number;
  /** The top of the standing body above its feet, and its front when lying on its back (metres, before the height scale). */
  private readonly standTop: number;
  private readonly lieFront: number;
  private readonly lieLength: number;
  /** How far any part reaches in front of or behind the body's middle: a big rock is carried just in front of it. */
  private readonly halfDepth: number;
  /** The 8 corners of the box round the head, its hair and its hat, in the head's own frame (for `headTop`). */
  private readonly headCorners: THREE.Vector3[];
  private readonly tmpHead = new THREE.Matrix4();
  private readonly tmpCorner = new THREE.Vector3();
  private shoesOn = false;
  /** What its hands hold (Task 8.1): the kinds, oldest first, and the meshes drawn (right hand, then left). */
  private heldKinds: readonly string[] = [];
  private readonly heldMeshes: THREE.Mesh[] = [];
  /** What each hand draws now (Task 5.6, `handItems`): it changes as what it holds changes, or as a job starts or ends. */
  private hands = '|';
  /** The rod in its right hand, whose tip the fishing line hangs from (Task 5.6). */
  private rod: THREE.Mesh | null = null;
  /** The job it is drawn at (Task 5.6), and how far into it the last `pose` took it (`workStroke`). */
  private work: WorkKind | null = null;
  private stroke: { kind: WorkKind; from: number; to: number } | null = null;
  /** Whether its right hand holds the tool of the job it is at (held in the job's grip), and the burst of the last `pose`. */
  private jobTool = false;
  private burst: { kind: ParticleKind; at: THREE.Vector3 } | null = null;
  /** The fishing line and its bobber (Task 5.6), and where the bobber floats (three.js metres; null: no water ahead, no line). */
  private readonly fishing = new THREE.Group();
  private readonly line: THREE.Mesh;
  private readonly bobber: THREE.Mesh;
  private readonly bobberMaterial = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  private fishSpot: THREE.Vector3 | null = null;
  private readonly tmpFrom = new THREE.Vector3();
  private readonly tmpTo = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private greyed = false;
  private holding = false;
  /**
   * Task 5.9: whether it lies in a bed (the view says so), and how far its head is lifted onto the pillow now (0..1): it
   * comes onto the pillow over the poses' fade as it lies down, and off it as it gets up; at once under reduced motion.
   */
  private pillowOn = false;
  private pillow = 0;
  private phase = 0;
  private readonly gestures = new GestureState();
  /**
   * Fights and falls (Task 5.7), each on its own clock of real seconds, or null when not playing: a swing and its style, the
   * last hit (its flinch, flash and push), a topple from the pose it stood in to lying, and a pop-in after death. `flash`: the
   * red glow drawn now (0..1). `rightTool`: the tool in its right hand, which swings in its working grip.
   */
  private swing: { style: StrikeStyle; t: number } | null = null;
  private hurtT: number | null = null;
  private topple: { from: JointPose; t: number } | null = null;
  private popT: number | null = null;
  private flash = 0;
  private rightTool: { mesh: THREE.Mesh; job: number; carry: number } | null = null;
  /**
   * The motion (Task 5.4): the cross-fade between kinds of pose and the kind drawn (null before the first pose, which is
   * drawn at once); the pose built this frame (`live`), the one drawn after the fade (`drawn`), and the joints as written
   * (`shown`, with a dip on bent knees). How long the body has held its anim (the breath and the look-round start afresh
   * each time it stands), the next look-round, the lean into a turn, and the agent's own pace of breath.
   */
  private readonly fader = new PoseFader();
  private kind: string | null = null;
  private live: JointPose = { ...STILL };
  private drawn: JointPose = { ...STILL };
  private shown: JointPose = { ...STILL };
  private dip = 0;
  private held: { anim: BodyPose | null; seconds: number } = { anim: null, seconds: 0 };
  private look = { n: 0, at: 0 };
  private lean = 0;
  private readonly seed: number;
  private readonly breathPace: number;
  /** The head, its own mesh: a sick face tints it (Task 8.0d). */
  private head!: THREE.Mesh;
  private readonly skinMaterial: THREE.MeshLambertMaterial;
  private readonly sickMaterial: THREE.MeshLambertMaterial;
  /** Each face's group, on the head's front, and its meshes; only the face drawn is visible (Task 8.0d). */
  private readonly faceGroups = new Map<Expression, THREE.Group>();
  private readonly faceMeshes = new Map<Expression, FaceMesh[]>();
  /** Which face is drawn, the ease between faces, and the blinks (faceAnimator.ts). */
  private readonly faces: FaceAnimator;

  constructor(readonly id: string, colour: AgentColor, private readonly reducedMotion: boolean, appearance?: Appearance) {
    const look = appearanceSaved(appearance, slotOf(id));
    this.parts = bodyParts(look, AGENT_COLOURS[colour]);
    const skin = SKIN_PALETTE[look.skin].hex;
    this.skinMaterial = this.materialOf(skin);
    const tint = FACES.sick.tint!;
    this.sickMaterial = material(new THREE.Color(skin).lerp(new THREE.Color(tint.hex), tint.amount).getHex());
    this.scale = HEIGHT_SCALE[look.height];
    const { torsoW, armW } = BUILD[look.build];
    const pivot = (g: THREE.Group, x: number, y: number): void => { g.position.set(x, y, 0); this.body.add(g); };
    pivot(this.legL, -torsoW / 4, LEG_H);
    pivot(this.legR, torsoW / 4, LEG_H);
    pivot(this.armL, -(torsoW / 2 + armW / 2), LEG_H + TORSO_H - 0.03);
    pivot(this.armR, torsoW / 2 + armW / 2, LEG_H + TORSO_H - 0.03);
    pivot(this.neck, 0, LEG_H + TORSO_H);
    this.headParts.position.set(0, -(LEG_H + TORSO_H), 0);
    this.neck.add(this.headParts);
    this.headParts.add(this.headwear);
    this.seed = seedOf(id);
    this.breathPace = 0.9 + 0.2 * hash01(this.seed, -1);
    this.build();
    this.buildFaces(look);
    this.faces = new FaceAnimator(this.faceGroups, this.faceMeshes, reducedMotion, slotOf(id), (e) => this.tintHead(e));
    this.body.scale.setScalar(this.scale);
    this.root.add(this.body);
    this.root.userData.agentId = id;
    this.line = new THREE.Mesh(box(1, 1, 1), this.materialOf(LINE.colour));
    this.line.userData = { agentId: id, parts: ['fishing.line'] };
    this.bobber = new THREE.Mesh(this.bobberGeometry(), this.bobberMaterial);
    this.bobber.userData = { agentId: id, parts: ['fishing.bobber'] };
    this.fishing.add(this.line, this.bobber);
    this.fishing.visible = false;
    this.root.add(this.fishing);
    const bodily = this.parts.filter((p) => p.group !== 'headwear');
    this.standTop = Math.max(...this.parts.map((p) => p.at[1] + p.size[1] / 2 + this.liftOf(p.group)));
    this.lieLength = Math.max(...bodily.map((p) => p.at[1] + p.size[1] / 2 + this.liftOf(p.group)));
    this.lieFront = Math.max(...bodily.map((p) => p.at[2] + p.size[2] / 2));
    this.halfDepth = Math.max(...this.parts.map((p) => Math.abs(p.at[2]) + p.size[2] / 2));
    const head = new THREE.Box3();
    for (const p of this.parts) {
      if (p.group !== 'head' && p.group !== 'headwear') continue;
      head.expandByPoint(new THREE.Vector3(...p.at).addScaledVector(new THREE.Vector3(...p.size), 0.5));
      head.expandByPoint(new THREE.Vector3(...p.at).addScaledVector(new THREE.Vector3(...p.size), -0.5));
    }
    this.headCorners = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => new THREE.Vector3(
      n & 1 ? head.max.x : head.min.x, n & 2 ? head.max.y : head.min.y, n & 4 ? head.max.z : head.min.z,
    ));
  }

  /**
   * The 17 faces (faces.ts), each a group on the head's front with a mesh per ink (the eyes their own, to blink), built once
   * so that greying a dead body greys every face and a change of face only shows another group. Neutral shows at first.
   */
  private buildFaces(look: Appearance): void {
    const face = new THREE.Group();
    face.position.set(0, LEG_H + TORSO_H, 0);
    this.headParts.add(face);
    for (const [expression, def] of Object.entries(FACES) as [Expression, (typeof FACES)[Expression]][]) {
      const group = new THREE.Group();
      face.add(group);
      const byMesh = new Map<string, FacePart[]>();
      for (const p of def.parts) {
        const key = `${p.ink}:${p.name.startsWith('eye.') && p.ink === 'eye'}:${p.top === true}`;
        byMesh.set(key, [...(byMesh.get(key) ?? []), p]);
      }
      const meshes: FaceMesh[] = [];
      /** One face mesh: the blocks of `parts`, each `sizeOf` it, at depth `z`, merged and centred so it squashes about its middle. */
      const add = (parts: FacePart[], sizeOf: (p: FacePart) => [number, number, number], z: number, hex: number,
        names: string[], eyes: boolean): void => {
        if (!parts.length) return;
        const pieces = parts.map((p) => placedBox(sizeOf(p), [p.at[0], p.at[1], z]));
        const geo = mergeGeometries(pieces)!;
        for (const g of pieces) g.dispose();
        geo.computeBoundingBox();
        const mid = geo.boundingBox!.getCenter(new THREE.Vector3());
        geo.translate(-mid.x, -mid.y, -mid.z);
        this.geometries.push(geo);
        const mesh = new THREE.Mesh(geo, this.materialOf(hex));
        mesh.position.copy(mid);
        mesh.userData.agentId = this.id;
        mesh.userData.parts = names;
        mesh.userData.sizes = parts.map(sizeOf);
        group.add(mesh);
        meshes.push({ mesh, eyes });
      };
      // Behind the eyes (Task 8.1): the whites of the open eyes (not the shut lines, nor the hearts), and on a dark skin the
      // shut lines' lids; each one mesh that blinks with the eyes.
      const behind = (parts: FacePart[], grow: [number, number], hex: number, prefix: string): void => add(
        parts, (p) => [p.size[0] + grow[0], p.size[1] + grow[1], FACE_DEPTH], WHITE_Z, hex,
        parts.map((p) => p.name.replace(/^eye\./, `${prefix}.`)), true,
      );
      const isEye = (p: FacePart): boolean => p.ink === 'eye' && p.name.startsWith('eye.') && !p.top;
      behind(def.parts.filter((p) => isEye(p) && /^eye\.(left|right)$/.test(p.name) && p.size[1] > 0.0301), WHITE_GROW, EYE_WHITE, 'white');
      if (darkSkin(look)) behind(def.parts.filter((p) => isEye(p) && p.size[1] <= 0.0301), LID_GROW, lidHex(SKIN_PALETTE[look.skin].hex), 'lid');
      for (const list of byMesh.values()) {
        const z = list[0].top ? TOP_Z : FACE_Z, depth = list[0].top ? TOP_DEPTH : FACE_DEPTH;
        add(list, (p) => [p.size[0], p.size[1], depth], z, inkHex(list[0].ink, look), list.map((p) => p.name),
          list[0].ink === 'eye' && list[0].name.startsWith('eye.'));
      }
      this.faceGroups.set(expression, group);
      this.faceMeshes.set(expression, meshes);
    }
  }

  /**
   * The face to show (Task 8.0d): the one `expressionOf` gives from the agent's own mood report and body state (Ruling FC),
   * which the live state carries. It changes with a short ease, or at once with reduced motion (`pose` draws it).
   */
  setExpression(e: Expression): void { this.faces.set(e); }

  /** The face asked for, the face drawn now, and how many blinks have started (the e2e and test hook). */
  face(): { expression: Expression; shown: Expression; blinks: number } { return this.faces.face(); }

  /** The head's colour for face `e`: tinted for sick (through a dead body's kept colour while it is greyed), its skin otherwise. */
  private tintHead(e: Expression): void {
    const skin = FACES[e].tint ? this.sickMaterial : this.skinMaterial;
    if (this.greyed) this.head.userData.colourMaterial = skin;
    else this.head.material = skin;
  }

  private groupOf(g: PartGroup): THREE.Group {
    return { body: this.body, legL: this.legL, legR: this.legR, armL: this.armL, armR: this.armR, head: this.headParts, headwear: this.headwear }[g];
  }

  /** How high a group's parts sit over the body's own frame: a limb's from its hip or shoulder; the head's and hat's are placed in the body's frame. */
  private liftOf(g: PartGroup): number {
    return g === 'body' || g === 'head' || g === 'headwear' ? 0 : this.groupOf(g).position.y;
  }

  private materialOf(hex: number): THREE.MeshLambertMaterial {
    let m = this.materials.get(hex);
    if (!m) this.materials.set(hex, (m = material(hex)));
    return m;
  }

  /** The meshes: one per group and colour, the shoes and soles each their own. */
  private build(): void {
    const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material, names: string[], parent: THREE.Object3D): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.userData.agentId = this.id;
      m.userData.parts = names;
      parent.add(m);
      return m;
    };
    const merged = new Map<string, Part[]>();
    for (const p of this.parts) {
      if (p.own) {
        const m = mesh(box(...p.size), p.name.startsWith('sole') ? this.materialOf(RUN_SOLE) : this.materialOf(p.hex), [p.name], this.groupOf(p.group));
        m.position.set(...p.at);
        if (p.name === 'head') this.head = m;
        else if (p.name.startsWith('sole')) { m.visible = false; this.soles.push(m); } else this.shoes.push(m);
        continue;
      }
      const key = `${p.group}:${p.hex}`;
      merged.set(key, [...(merged.get(key) ?? []), p]);
    }
    for (const list of merged.values()) {
      const pieces = list.map((p) => placedBox(p.size, p.at));
      const geo = mergeGeometries(pieces)!;
      for (const g of pieces) g.dispose();
      this.geometries.push(geo);
      mesh(geo, this.materialOf(list[0].hex), list.map((p) => p.name), this.groupOf(list[0].group));
    }
  }

  /** A bobber: a red top over a white bottom, one mesh, its middle at the water line. */
  private bobberGeometry(): THREE.BufferGeometry {
    const halves = ([[BOBBER.top, 1], [BOBBER.bottom, -1]] as const).map(([hex, up]) => {
      const g = new THREE.BoxGeometry(BOBBER.size, BOBBER.half, BOBBER.size).translate(0, (up * BOBBER.half) / 2, 0).toNonIndexed();
      const c = new THREE.Color(hex);
      g.setAttribute('color', new THREE.Float32BufferAttribute(Array.from({ length: g.getAttribute('position').count }, () => [c.r, c.g, c.b]).flat(), 3));
      return g;
    });
    const geo = mergeGeometries(halves)!;
    for (const g of halves) g.dispose();
    this.geometries.push(geo);
    return geo;
  }

  /** How high its hands are held out for a shot of fire, above its feet: taller bodies hold them higher (review minor 9). */
  get handsUp(): number { return HANDS_UP * this.scale; }

  /** Where a blow lands on it, above its feet (metres): its chest, where the sparks of a hit fly (Task 5.7). */
  get chest(): number { return CHEST * this.scale; }

  /** What its right hand holds now (`handItems`), or null: a strike swings in its style (Task 5.7). */
  get rightHand(): string | null { return handItems(this.work, this.heldKinds).right; }

  /**
   * How far the last hit pushes it away from the blow now (metres, Task 5.7): out fast, then eased back. The view moves the
   * body by it, away from its attacker. None under reduced motion.
   */
  get push(): number {
    if (this.hurtT === null || this.reducedMotion || this.liesStill()) return 0;
    return hurtPose(this.hurtT)?.push ?? 0;
  }

  /** Whether it lies still (asleep, dead or knocked down, not toppling): a hit only flashes on it (Task 5.7). */
  private liesStill(): boolean {
    return this.held.anim !== null && LYING_POSES.has(this.held.anim) && !this.topple;
  }

  /**
   * A swing in `style` (Task 5.7): wound up and struck over 0.25 s, back by 0.55 s, laid over what the body is doing; a tool
   * in its right hand swings in its working grip. A new one starts again from its wind-up. None under reduced motion.
   */
  strike(style: StrikeStyle): void {
    if (this.reducedMotion) return;
    this.swing = { style, t: 0 };
  }

  /**
   * A hit (Task 5.7): its own materials flash red at once and fade over 0.15 s, and (not under reduced motion, nor while it
   * lies) it flinches back, its head turned away; the view pushes it by `push`. A new hit starts it all again.
   */
  hurt(): void {
    this.hurtT = 0;
    this.glow(1);
  }

  /** The red glow of a hit on its own materials, `k` of it (0..1), set only when it changes. */
  private glow(k: number): void {
    if (k === this.flash) return;
    this.flash = k;
    for (const m of [...this.materials.values(), this.grey, this.greyDark, this.runShoe, this.sickMaterial]) {
      m.emissive.copy(HURT_RED).multiplyScalar(HURT_GLOW.strength * k);
    }
  }

  /**
   * Height of the top of the head (or the hat) above the feet, for labels and the notes over a player: lying, its front;
   * otherwise the highest corner of the head, its hair and its hat as the body and the neck turn them now (Task 5.6: a body
   * bent deep over the ground no longer has its label float above it).
   */
  get headTop(): number {
    const b = this.body;
    if (Math.abs(b.rotation.x) > 1.2) return b.position.y + this.lieFront * this.scale;
    b.updateMatrix(); this.neck.updateMatrix(); this.headParts.updateMatrix();
    const m = this.tmpHead.multiplyMatrices(b.matrix, this.neck.matrix).multiply(this.headParts.matrix);
    let top = -Infinity;
    for (const c of this.headCorners) top = Math.max(top, this.tmpCorner.copy(c).applyMatrix4(m).y);
    return top;
  }

  /**
   * Where the palm of a hand is now, in the island's metres (Task 5.6: where a fishing line by hand starts; the tests' hook
   * for where a stroke lands).
   */
  handPosition(side: 'left' | 'right', out = new THREE.Vector3()): THREE.Vector3 {
    this.root.updateMatrixWorld(true);
    return (side === 'right' ? this.armR : this.armL).localToWorld(out.set(0, -ARM_H + D / 2, 0));
  }

  /**
   * The job it was drawn at by the last `pose` and how far into it that took it, from `from` to `to` seconds of the job (Task
   * 5.6): the view counts the strokes that landed in between (`impactsBetween`). Null when it isn't at a job. A job starts
   * at 0, and again after a jump in time (`settle`), so nothing is caught up.
   */
  get workStroke(): Readonly<{ kind: WorkKind; from: number; to: number }> | null { return this.stroke; }

  /**
   * The particles of a stroke that landed in the last `pose` (Ruling LY): the job's kind of particle, flying from where the
   * stroke was drawn landing, the head of the job's tool in its right hand or else its right palm (island metres). Null when
   * no stroke landed, for a job with no particles, and after a jump in time.
   */
  get workBurst(): Readonly<{ kind: ParticleKind; at: THREE.Vector3 }> | null { return this.burst; }

  /**
   * Where its bobber floats while it fishes (three.js metres, Task 5.6), which the view finds as the fishing starts, or null
   * with no water ahead: then no line is drawn.
   */
  setFishing(spot: THREE.Vector3 | null): void {
    this.fishSpot = spot ? (this.fishSpot ?? new THREE.Vector3()).copy(spot) : null;
  }

  /** Starts a short gesture; it plays over the standing pose and ends by itself. Holding hands is `setHolding`'s. */
  gesture(kind: FeedGestureKind): void { this.gestures.request(kind); }

  /**
   * Holding hands (Task 7.7): on for as long as the sim's hold lasts, which the live state reports for both bodies (Task
   * 8.0c, Ruling IT). While it is on, a body drawn standing holds one hand out low towards the other.
   */
  setHolding(on: boolean): void { this.holding = on; }

  /**
   * Lying in a bed (Task 5.9): its back on the mattress, its head on the pillow, a block (PILLOW_M) above the mattress, where
   * lying anywhere else its head rests on the ground. The view lays the body at its bed spot, the mattress's top under it.
   */
  setPillow(on: boolean): void { this.pillowOn = on; }

  /** The named parts drawn now, in order (the parts hook, Ruling IT): what a pose shows, and what the look built. */
  partNames(): string[] {
    const out: string[] = [];
    this.root.updateMatrixWorld(true);
    this.root.traverseVisible((o) => { if (o instanceof THREE.Mesh) out.push(...(o.userData.parts as string[])); });
    return out;
  }

  /** Each part's size in metres, before the height scale: the body's, and the face's drawn now. */
  partSizes(): Record<string, [number, number, number]> {
    const face = this.faceMeshes.get(this.faces.current)!.flatMap((f) => (f.mesh.userData.parts as string[])
      .map((name, i): [string, [number, number, number]] => [name, (f.mesh.userData.sizes as [number, number, number][])[i]]));
    return Object.fromEntries([...this.parts.map((p): [string, [number, number, number]] => [p.name, p.size]), ...face]);
  }

  /** The colour a part is drawn in now, or null when the model has no such part. */
  partColour(name: string): number | null {
    let hex: number | null = null;
    this.root.traverse((o) => {
      if (hex === null && o instanceof THREE.Mesh && (o.userData.parts as string[]).includes(name)) hex = (o.material as THREE.MeshLambertMaterial).color.getHex();
    });
    return hex;
  }

  /** Arm and body offsets for the running gesture (static pose when motion is reduced): the arms' swing and spread, the body's lift and tilt. */
  private gesturePose(anim: BodyPose, dt: number): { kind: FeedGestureKind; armL: number; armR: number; spread: number; bodyY: number; pitch: number; roll: number } | null {
    const playing = this.gestures.update(anim, dt);
    if (!playing) return null;
    const { kind, t } = playing;
    const w = this.reducedMotion ? 0 : Math.sin(t * 10);
    const pose = { kind, armL: 0, armR: 0, spread: 0, bodyY: 0, pitch: 0, roll: 0 };
    switch (kind) {
      case 'wave': pose.armR = -2.9; pose.spread = 0.5 + w * 0.35; break;
      case 'hug': pose.armL = -1.4; pose.armR = -1.4; pose.spread = -0.5; break;
      case 'high_five': pose.armR = -2.9; pose.spread = 0.1; break;
      case 'dance': pose.armL = -2.6 + w * 0.5; pose.armR = -2.6 - w * 0.5; pose.spread = 0.4; pose.bodyY = this.reducedMotion ? 0 : Math.abs(w) * 0.15; break;
      case 'bow': pose.pitch = 0.7; break;
      case 'clap': pose.armL = -1.5; pose.armR = -1.5; pose.spread = -0.35 + (this.reducedMotion ? 0 : w * 0.25); break;
      case 'laugh': pose.pitch = -0.25; pose.armL = -0.4; pose.armR = -0.4; pose.bodyY = this.reducedMotion ? 0 : Math.abs(w) * 0.06; break;
      case 'cry': pose.pitch = 0.3; pose.armL = -2.5; pose.armR = -2.5; pose.spread = -0.6; pose.roll = this.reducedMotion ? 0 : w * 0.03; break;
      // Task 7.7 (Ruling HH), simple and non-explicit: a short lean in. (Holding hands is `setHolding`'s, below.)
      case 'kiss': pose.pitch = 0.22; pose.armL = -0.3; pose.armR = -0.3; break;
      default: return null;                            // a kind this view doesn't know: the body just stands
    }
    return pose;
  }

  /**
   * Poses the model; `dt` is real seconds since the last call. In the water (swim, soak) only the upper body shows.
   * Task 5.4: the pose is built as joint values (`basePose`, then a gesture or a held hand over it, a breath and a look-round
   * while it stands, a lean into a turn while it walks or runs), and a change of kind fades in over BLEND_SECONDS from what
   * was drawn (not the first pose, nor under reduced motion: those are drawn at once). A dip on bent knees goes on last.
   * `motion`: how far it moved and how fast it turned since the last call; without it, a gait steps at its full speed.
   */
  pose(anim: BodyPose, dt: number, motion?: Motion): void {
    const rm = this.reducedMotion;
    const gait = gaitOf(anim);
    this.phase = gait ? gaitPhase(this.phase, motion ? motion.metres : FULL_SPEED[gait] * dt, CYCLE_M[gait]) : 0;
    const prev = this.held.anim;
    const before = anim === this.held.anim ? this.held.seconds : 0;
    if (anim === this.held.anim) this.held.seconds += dt;
    else {
      this.held = { anim, seconds: dt };
      this.look = { n: 0, at: this.lookGap(0) };
    }
    // Task 5.6: at a job, the job's motion from when it started, and the job's tool in the right hand. A gesture or a held
    // hand over a job is drawn over standing, as before, with no strokes; the job's clock runs on under it.
    const work = (WORK_KINDS as readonly string[]).includes(anim) ? (anim as WorkKind) : null;
    if (work !== this.work) { this.work = work; this.layoutHands(); }
    const g = this.gesturePose(anim, dt);
    const holding = !g && this.holding && (anim === 'idle' || anim === 'carry' || work !== null);
    const atWork = work !== null && !g && !holding ? work : null;
    this.stroke = atWork ? { kind: atWork, from: before, to: this.held.seconds } : null;
    const live = atWork ? this.jobPose(atWork) : basePose(anim, this.phase, this.scale, rm, this.lieLength);
    if (g) {
      live.armL = g.armL; live.armR = g.armR; live.armLz = -g.spread; live.armRz = g.spread;
      live.bodyY = g.bodyY; live.pitch = g.pitch; live.roll = g.roll;
    } else if (holding) {
      live.armR = -0.7; live.armLz = 0.25; live.armRz = -0.25;  // one hand held out low towards the other (Ruling HH), still
    }
    if (!rm && !g) {
      if (anim === 'idle') { live.bodyY += this.breath(BREATH.idle); live.headYaw += this.lookRound(); }
      else if (anim === 'sleep') live.bodyY += this.breath(BREATH.sleep);
      else if (anim === 'knocked') live.headYaw += DIZZY.yaw * Math.sin(2 * Math.PI * DIZZY.hz * this.held.seconds);
    }
    const leanTo = !rm && motion && (anim === 'walk' || anim === 'run') ? turnLean(motion.turnRate) : 0;
    this.lean = rm ? 0 : this.lean + (leanTo - this.lean) * (1 - Math.exp(-dt * LEAN_RATE));
    live.roll += this.lean;

    // A change of kind fades in (Task 5.4). Task 5.7: falling down (dead, or knocked down) topples over FALL instead; getting
    // up from being knocked down takes RISE; a body back from death is drawn standing at once and pops in.
    const kind = `${anim}|${g?.kind ?? ''}|${holding ? 'holding' : ''}`;
    if (kind !== this.kind) {
      const moments = this.kind === null ? [] : transitionsOf(prev, anim);
      this.topple = null;
      if (this.kind === null || rm) this.fader.settle();
      else if (moments.includes('fall')) { this.fader.settle(); this.topple = { from: { ...this.drawn }, t: 0 }; }
      else if (moments.includes('pop')) { this.fader.settle(); this.popT = 0; }
      else this.fader.change(this.drawn, moments.includes('rise') ? RISE : BLEND_SECONDS);
      this.kind = kind;
    }
    this.live = live;
    if (this.topple) {
      this.topple.t += dt;
      this.drawn = fallPose(this.topple.from, live, this.topple.t);
      if (this.topple.t >= FALL.seconds + FALL.settle) this.topple = null;
    } else this.drawn = this.fader.apply(live, dt);
    this.dip = rm ? 0 : Math.max(0, motion?.dip ?? 0);
    const pillowTo = this.pillowOn ? 1 : 0;
    this.pillow = rm ? pillowTo : Math.max(0, Math.min(1, this.pillow + Math.sign(pillowTo - this.pillow) * (dt / BLEND_SECONDS)));
    this.stepFight(dt);
    this.write();

    const inWater = anim === 'swim' || anim === 'soak';
    this.legL.visible = !inWater;
    this.legR.visible = !inWater;
    this.dress(anim);
    this.faces.update(dt);
    for (const m of this.heldMeshes) m.visible = anim !== 'dead' && !(m.userData.tip && TOOLS_AWAY.has(anim));
    this.drawLine(anim);
    const flies = this.stroke ? WORK_PARTICLES[this.stroke.kind] : undefined;
    this.burst = this.stroke && flies && impactsBetween(this.stroke.kind, this.stroke.from, this.stroke.to) > 0
      ? { kind: flies, at: (this.jobTool ? this.toolTip() : null) ?? this.handPosition('right') } : null;
  }

  /**
   * What lying changes (Task 5.7): its hat comes off and, dead, it greys, once it lies; while it topples, not yet (the hat
   * stays on most of the way down, the colour until it is flat).
   */
  private dress(anim: BodyPose): void {
    const t = this.topple?.t ?? Infinity;
    this.headwear.visible = !(anim === 'sleep' || anim === 'dead' || anim === 'duck' || anim === 'knocked') || t < 0.85 * FALL.seconds;
    this.setGreyed(anim === 'dead' && t >= FALL.seconds);
  }

  /**
   * The clocks of a swing, a hit and a pop-in move on by `dt` (Task 5.7), each let go once it is over; the flash follows the
   * hit, and the tool in the right hand turns from its carry to its working grip as much as the swing is laid over the body.
   */
  private stepFight(dt: number): void {
    if (this.swing && !strikePose(this.swing.style, (this.swing.t += dt))) this.swing = null;
    if (this.hurtT !== null && !hurtPose((this.hurtT += dt))) this.hurtT = null;
    if (this.popT !== null && popIn((this.popT += dt)) === null) this.popT = null;
    this.glow(this.hurtT === null ? 0 : hurtPose(this.hurtT)!.flash);
    const tool = this.rightTool;
    if (tool) {
      const w = this.jobTool ? 1 : this.swing ? strikeWeight(this.swing.t) : 0;
      tool.mesh.rotation.x = tool.carry + (tool.job - tool.carry) * w;
    }
  }

  /** A job's pose now (Task 5.6): `workPose` from when the job started, its drop and lean scaled to this body's height. */
  private jobPose(kind: WorkKind): JointPose {
    const p = workPose(kind, this.held.seconds, this.reducedMotion);
    p.bodyY *= this.scale;
    p.bodyZ *= this.scale;
    return p;
  }

  /**
   * The fishing line (Task 5.6), while it fishes with water ahead: from the rod's tip (or its hand) to the bobber. The bobber
   * flies out as the rod comes forward, on a low arc at an even pace, lands on the water (the view splashes it), then bobs
   * and dips at each tug. Under reduced motion the line is out at once and the bobber lies still on the water.
   */
  private drawLine(anim: BodyPose): void {
    const spot = this.fishSpot, t = this.held.seconds, rm = this.reducedMotion;
    const out = anim === 'fish' && spot !== null && (rm || t >= FISH_CAST.throwAt);
    this.fishing.visible = out;
    if (!out) return;
    this.root.updateMatrixWorld(true);
    const from = this.rod ? this.toolTip(this.tmpFrom)! : this.handPosition('right', this.tmpFrom);
    const to = this.tmpTo.copy(spot);
    if (!rm && t < FISH_CAST.landsAt) {
      const u = (t - FISH_CAST.throwAt) / (FISH_CAST.landsAt - FISH_CAST.throwAt);
      to.lerpVectors(from, spot, u);
      to.y += LINE.arc * 4 * u * (1 - u);
    } else if (!rm) {
      const beat = t < FISH_CAST.seconds ? 1 : ((t - FISH_CAST.seconds) / WORK_BEAT.fish) % 1;
      const dip = beat < LINE.dipShare ? LINE.dip * Math.sin((Math.PI * beat) / LINE.dipShare) : 0;
      to.y += LINE.bob * Math.sin((2 * Math.PI * (t - FISH_CAST.landsAt)) / LINE.bobSeconds) - dip;
    }
    this.root.worldToLocal(from);
    this.root.worldToLocal(to);
    this.bobber.position.copy(to);
    to.y += BOBBER.half;                                             // the line ties on at the bobber's top
    const dir = this.tmpDir.subVectors(to, from);
    const length = Math.max(1e-3, dir.length());
    this.line.position.copy(from).addScaledVector(dir, 0.5);
    this.line.scale.set(LINE.thick, LINE.thick, length);
    this.line.quaternion.setFromUnitVectors(Z_AXIS, dir.divideScalar(length));
  }

  /**
   * Ends a cross-fade at once: the pose built by the last `pose` is drawn now, and its breath and look-round start again
   * from the beginning (a seek; a picture, which must be the same whenever it is taken), as does a job (Task 5.6), with no
   * stroke left from before for the view to read.
   */
  settle(): void {
    this.fader.settle();
    this.held.seconds = 0;
    this.stroke = null;
    this.burst = null;
    this.look = { n: 0, at: this.lookGap(0) };
    // Task 5.7: a swing, a hit, a fall and a pop-in end in their end states: no swing or flash, lying (greyed if dead), whole.
    this.swing = null;
    this.hurtT = null;
    this.topple = null;
    this.popT = null;
    this.pillow = this.pillowOn ? 1 : 0;                              // Task 5.9: on its pillow, or off it, at once
    this.stepFight(0);
    if (this.held.anim) this.dress(this.held.anim);
    this.drawn = this.live;
    this.write();
  }

  /** The joint values drawn now (for the tests and dev tools). */
  joints(): JointPose { return { ...this.shown }; }

  /**
   * Writes the drawn pose to the body. A dip lowers the hips and tucks the legs up into them by as much, so the feet stay on
   * the ground and the legs never swing for it, and leans the body a little forward: it grows smoothly from nothing.
   */
  private write(): void {
    const shown = { ...this.drawn };
    // Task 5.7: a swing is laid over the pose, joint by joint, as much as `strikeWeight` says; a hit's flinch is added to it,
    // unless the body lies still (then it only flashes). Under reduced motion there is neither.
    const swing = this.swing ? strikePose(this.swing.style, this.swing.t) : null;
    if (swing) {
      const w = strikeWeight(this.swing!.t);
      for (const [f, v] of Object.entries(swing) as [keyof JointPose, number][]) shown[f] += (v - shown[f]) * w;
    }
    const hit = this.hurtT !== null && !this.reducedMotion && !this.liesStill() ? hurtPose(this.hurtT) : null;
    if (hit) for (const [f, v] of Object.entries(hit.pose) as [keyof JointPose, number][]) shown[f] += v;
    if (this.dip > 0) { shown.bodyY -= this.dip; shown.pitch += DIP_LEAN * this.dip; }
    this.shown = shown;
    this.body.scale.setScalar(this.scale * (this.popT === null ? 1 : popIn(this.popT) ?? 1));
    this.body.position.set(0, shown.bodyY, shown.bodyZ);
    this.body.rotation.set(shown.pitch, shown.yaw, shown.roll);
    const hips = LEG_H + this.dip / this.scale;                       // in the body's own (scaled) frame
    this.legL.position.y = hips; this.legR.position.y = hips;
    this.legL.rotation.x = shown.legL; this.legR.rotation.x = shown.legR;
    this.armL.rotation.set(shown.armL, 0, shown.armLz);
    this.armR.rotation.set(shown.armR, 0, shown.armRz);
    this.neck.rotation.set(shown.headPitch, shown.headYaw, 0);
    // On a pillow (Task 5.9) the head lifts towards the body's front, which faces up as it lies, until its back rests on it.
    this.neck.position.z = this.pillow * (PILLOW_M / this.scale - LIE_Y + HEAD / 2);
  }

  /** A breath's lift now: from nothing up to `depth` and back, at the agent's own pace, from when it took this pose. */
  private breath(b: { depth: number; hz: number }): number {
    return (b.depth / 2) * (1 - Math.cos(2 * Math.PI * b.hz * this.breathPace * this.held.seconds));
  }

  /** Seconds of standing before look `n` starts, after the one before it ends: 6 to 12, hashed by agent and look. */
  private lookGap(n: number): number {
    return LOOK.every[0] + (LOOK.every[1] - LOOK.every[0]) * hash01(this.seed, n);
  }

  /** The head's turn now (radians): to one side and back on the strong ease-in-out, or nothing between looks. */
  private lookRound(): number {
    const t = this.held.seconds;
    while (t >= this.look.at + LOOK.seconds) {
      const n = this.look.n + 1;
      this.look = { n, at: this.look.at + LOOK.seconds + this.lookGap(n) };
    }
    if (t < this.look.at) return 0;
    const u = (t - this.look.at) / LOOK.seconds;
    const turn = u < 0.25 ? easeInOut(u / 0.25) : u > 0.75 ? easeInOut((1 - u) / 0.25) : 1;
    return (hash01(this.seed, this.look.n + 1000) < 0.5 ? -1 : 1) * LOOK.yaw * turn;
  }

  /**
   * What it holds (Task 8.1, a deferred minor from Tasks 1.22 and 1.27), oldest first, as its hands took them: drawn in its
   * hands as `handItems` says (Task 5.6: at a job, the job's tool in the right hand), each the island's own model of it. A
   * tool is held by its handle at its own size; anything else hangs from the fingers, made small enough for a hand; a big
   * rock fills both arms, as carried. Nothing shows while it lies dead.
   */
  setHeld(kinds: readonly string[]): void {
    this.heldKinds = [...kinds];
    this.layoutHands();
  }

  /**
   * The far end of the tool in its right hand now (the axe's or the pick's head, the rod's tip), in the island's metres, or
   * null with no tool there (Task 5.6: where the fishing line hangs from; the tests' hook for where a blow lands).
   */
  toolTip(out = new THREE.Vector3()): THREE.Vector3 | null {
    const tool = this.heldMeshes.find((m) => m.userData.tip && (m.userData.parts as string[])[0] === 'held.right');
    if (!tool) return null;
    this.root.updateMatrixWorld(true);
    return tool.localToWorld(out.copy(tool.userData.tip as THREE.Vector3));
  }

  /** Draws what each hand holds now, when that changed (meshes are made only then, never each frame). */
  private layoutHands(): void {
    const { right, left } = handItems(this.work, this.heldKinds);
    const atJob = right !== null && this.work !== null && (WORK_TOOL[this.work]?.includes(right) ?? false);
    const key = `${right ?? ''}|${left ?? ''}|${atJob}`;
    if (key === this.hands) return;
    this.hands = key;
    this.jobTool = atJob;
    this.rod = null;
    this.rightTool = null;
    for (const m of this.heldMeshes.splice(0)) {
      m.removeFromParent();
      m.geometry.dispose();
      (m.material as THREE.Material).dispose();
    }
    if (right) this.hold(right, 'right', atJob);
    if (left) this.hold(left, 'left', false);
  }

  /** Draws one held thing in a hand (or, a big rock, in both arms). */
  private hold(kind: string, side: 'right' | 'left', atJob: boolean): void {
    const mesh = itemMesh(kind);
    if (!mesh) return;
    mesh.userData = { agentId: this.id, parts: [`held.${side}`], held: true, kind };
    const arm = side === 'right' ? this.armR : this.armL;
    const box = new THREE.Box3().setFromObject(mesh);
    const size = box.getSize(new THREE.Vector3());
    const grip = TOOL_GRIP[kind];
    if (kind === 'big_rock') {
      // A big rock is carried in both arms (the carry pose holds them forward): against the chest, between them.
      const k = Math.min(1, 0.6 / Math.max(size.x, size.y, size.z));
      mesh.scale.setScalar(k);
      mesh.position.set(0, LEG_H + TORSO_H * 0.35, this.halfDepth + size.z * k * 0.5);
      this.body.add(mesh);
    } else if (grip) {
      // Gripped near the end of its handle (+z) in the palm, pointing on out of the fist (-z): at its job `angle` forward of
      // the arm, else carried up along it.
      const y = (box.min.y + box.max.y) / 2, z = box.max.z - GRIP_IN;
      mesh.geometry.translate(0, -y, -z);
      if (grip.roll) mesh.geometry.rotateZ(grip.roll);
      mesh.userData.tip = new THREE.Vector3(0, 0, box.min.z - z);
      mesh.rotation.x = -(Math.PI / 2 + (atJob ? grip.angle : CARRY_ANGLE));
      mesh.position.set(0, -ARM_H + D / 2, 0);
      arm.add(mesh);
      if (side === 'right' && kind === 'fishing_rod') this.rod = mesh;
      if (side === 'right') this.rightTool = { mesh, job: -(Math.PI / 2 + grip.angle), carry: -(Math.PI / 2 + CARRY_ANGLE) };
    } else {
      // In the hand's palm, a little in front of it, lowered so it hangs from the fingers.
      const k = Math.min(1, 0.3 / Math.max(size.x, size.y, size.z));
      mesh.scale.setScalar(k);
      mesh.position.set(0, -ARM_H - size.y * k * 0.35, D * 0.6);
      arm.add(mesh);
    }
    this.heldMeshes.push(mesh);
  }

  /** Running shoes on its feet (teal with a white sole) while it wears them, its own dark shoes otherwise. */
  setShoes(on: boolean): void {
    if (on === this.shoesOn) return;
    this.shoesOn = on;
    const mat = on ? this.runShoe : this.materialOf(SHOE);
    for (const m of this.shoes) {
      if (this.greyed) m.userData.colourMaterial = mat;              // greyed while dead: the colour comes back with it
      else m.material = mat;
    }
    for (const sole of this.soles) sole.visible = on;
  }

  private setGreyed(on: boolean): void {
    if (on === this.greyed) return;
    this.greyed = on;
    this.root.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || o.userData.held) return;  // a held thing hides instead (setHeld, pose)
      if (on) {
        o.userData.colourMaterial = o.material;
        o.material = (o.material as THREE.MeshLambertMaterial).color.getHex() === EYE ? this.greyDark : this.grey;
      } else {
        o.material = o.userData.colourMaterial;
      }
    });
  }

  dispose(): void {
    this.setHeld([]);
    for (const m of this.materials.values()) m.dispose();
    for (const g of this.geometries) g.dispose();
    this.grey.dispose();
    this.greyDark.dispose();
    this.runShoe.dispose();
    this.sickMaterial.dispose();
    this.bobberMaterial.dispose();
    this.root.removeFromParent();
  }
}

// ---------- the night's zombies ----------

/**
 * Colours of the night's zombie: sea-bleached, grey-green flesh in rags of dark kelp, with sand-coloured barnacle
 * crusts and two pale eyes. Not any other game's mob: the hunch, the long arms, the uneven shoulders and the
 * barnacles are its own.
 */
const Z = {
  flesh: 0x7c9484, fleshDark: 0x5c7266, rag: 0x4a4636, kelp: 0x2d3a2b, barnacle: 0xcfc29b, mouth: 0x1b2020, eye: 0xf1e9a0, foot: 0x3b3a34,
};
/**
 * A zombie crumbling (Task 5.7) pales to the colour of dry sand as it goes, `amount` of the way by the end, slumping `slump`
 * radians further over, its arms falling to its sides.
 */
const CRUMBLING = { sand: 0xd9c88e, amount: 0.85, slump: 0.35 };
const SAND = new THREE.Color(CRUMBLING.sand);
/** Where a blow lands on a zombie, above its feet (metres): its hunched chest. */
const ZOMBIE_CHEST = 0.95;

/**
 * A hunched, grey-green figure about 1.5 m tall, bent forward from the hips, its head thrust out and its long
 * arms hanging past the knees; the right shoulder sits lower than the left. It shambles slowly. With reduced
 * motion it holds one still pose. The origin is at the feet; the model faces +Z before rotation.
 */
export class ZombieModel {
  readonly root = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly torso = new THREE.Group();
  private readonly head = new THREE.Group();
  private readonly legL = new THREE.Group();
  private readonly legR = new THREE.Group();
  private readonly armL = new THREE.Group();
  private readonly armR = new THREE.Group();
  private readonly materials: THREE.MeshLambertMaterial[] = [];
  /** Each material's own colour and glow, which a crumble and a hit's flash start from and come back to (Task 5.7). */
  private readonly own: { colour: THREE.Color; glow: THREE.Color }[] = [];
  private phase = 0;
  /**
   * Task 5.7, each on its own clock of real seconds, or null when not playing: a lunge, the last hit, the crumble. `gone`:
   * the crumble is over (at once under reduced motion). `flash` and `pale`: the red glow and the sand colour drawn now.
   */
  private lungeT: number | null = null;
  /** How much of a lunge's thrust it makes (fix round 1): its hands stop at the front of one it lunges at close by. */
  private lungeShare = 1;
  /** Its two hands, whose reach a lunge measures. */
  private readonly hands: THREE.Mesh[] = [];
  private hurtT: number | null = null;
  private crumbleT: number | null = null;
  private gone = false;
  private flash = 0;
  private pale = 0;

  constructor(readonly id: string, private readonly reducedMotion: boolean) {
    const m = (hex: number, emissive = 0) => {
      const x = new THREE.MeshLambertMaterial({ color: hex, flatShading: true, emissive });
      this.materials.push(x);
      return x;
    };
    const flesh = m(Z.flesh, 0x1c2c24), dark = m(Z.fleshDark, 0x121c17), rag = m(Z.rag), kelp = m(Z.kelp), barnacle = m(Z.barnacle), mouth = m(Z.mouth), eye = m(Z.eye, 0xb8a850), foot = m(Z.foot);
    const part = (geo: THREE.BufferGeometry, mat: THREE.Material, parent: THREE.Object3D, x = 0, y = 0, z = 0) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      parent.add(mesh);
      return mesh;
    };
    const pivot = (parent: THREE.Object3D, g: THREE.Group, x: number, y: number, z = 0) => { g.position.set(x, y, z); parent.add(g); return g; };

    // Legs: the left a little longer than the right, which is wrapped in a rag.
    pivot(this.body, this.legL, -0.14, 0.72);
    pivot(this.body, this.legR, 0.14, 0.72);
    part(box(0.2, 0.62, 0.22), flesh, this.legL, 0, -0.31, 0);
    part(box(0.22, 0.1, 0.32), foot, this.legL, 0, -0.67, 0.05);
    part(box(0.2, 0.52, 0.22), dark, this.legR, 0, -0.26, 0);
    part(box(0.24, 0.22, 0.25), rag, this.legR, 0, -0.22, 0);
    part(box(0.22, 0.1, 0.3), foot, this.legR, 0, -0.57, 0.04);

    // Torso, bent forward from the hips: ribs, a hump on the back, a ragged tunic with tatters, barnacle crusts.
    pivot(this.body, this.torso, 0, 0.72);
    part(box(0.5, 0.56, 0.3), flesh, this.torso, 0, 0.3, 0);
    part(box(0.34, 0.3, 0.22), dark, this.torso, 0.02, 0.5, -0.22);
    part(box(0.54, 0.3, 0.34), rag, this.torso, 0, 0.12, 0);
    for (const [x, len] of [[-0.17, 0.3], [0, 0.2], [0.16, 0.34]] as const) part(box(0.12, len, 0.04), kelp, this.torso, x, 0.12 - len / 2, 0.19);
    part(box(0.12, 0.12, 0.12), barnacle, this.torso, 0.27, 0.5, -0.04);
    part(box(0.09, 0.09, 0.09), barnacle, this.torso, -0.2, 0.58, -0.2);
    part(box(0.07, 0.07, 0.07), barnacle, this.torso, 0.08, 0.66, -0.3);

    // Head, thrust forward: a dark hollow mouth hanging open, two pale eyes, a few dead strands of kelp for hair.
    pivot(this.torso, this.head, 0, 0.62, 0.04);
    part(box(0.36, 0.34, 0.38), flesh, this.head, 0, 0.12, 0.1);
    part(box(0.26, 0.08, 0.26), mouth, this.head, 0, -0.07, 0.15);
    for (const x of [-0.09, 0.09]) part(box(0.08, 0.07, 0.03), eye, this.head, x, 0.17, 0.3);
    for (const [x, len] of [[-0.12, 0.28], [0, 0.34], [0.11, 0.22]] as const) part(box(0.05, len, 0.05), kelp, this.head, x, 0.28 - len / 2 + 0.02, -0.1);

    // Arms: long, the left higher and bare, the right lower and bound in a rag.
    pivot(this.torso, this.armL, -0.34, 0.52);
    pivot(this.torso, this.armR, 0.34, 0.44);
    part(box(0.13, 0.74, 0.13), flesh, this.armL, 0, -0.37, 0);
    this.hands.push(part(box(0.18, 0.16, 0.18), dark, this.armL, 0, -0.78, 0.02));
    part(box(0.13, 0.62, 0.13), flesh, this.armR, 0, -0.31, 0);
    part(box(0.17, 0.2, 0.17), rag, this.armR, 0, -0.22, 0);
    this.hands.push(part(box(0.18, 0.16, 0.18), dark, this.armR, 0, -0.66, 0.02));
    for (const hand of this.hands) hand.userData.hand = true;

    this.root.add(this.body);
    for (const x of this.materials) this.own.push({ colour: x.color.clone(), glow: x.emissive.clone() });
    this.pose(false, 0);
  }

  /** Where a blow lands on it, above its feet (metres): the sparks of a hit fly from its chest (Task 5.7). */
  get chest(): number { return ZOMBIE_CHEST; }

  /** How far the last hit pushes it away from the blow now (metres, Task 5.7); none under reduced motion. */
  get push(): number {
    if (this.hurtT === null || this.reducedMotion) return 0;
    return hurtPose(this.hurtT)?.push ?? 0;
  }

  /** Whether it is crumbling (or has crumbled) to sand (Task 5.7). */
  get crumbling(): boolean { return this.crumbleT !== null || this.gone; }

  /** How big it is drawn now (1, smaller as it crumbles): its shadow shrinks with it. */
  get size(): number { return this.body.scale.x; }

  /**
   * A lunge at the one it hits (Task 5.7): its arms thrust out with a lean, furthest at LUNGE_HIT, then back. `reach`: how
   * far in front of its feet the front of the one it lunges at is (metres, fix round 1): zombies hit from within 1 m, so
   * the thrust goes only as far as brings its hands there, never through them. None under reduced motion.
   */
  lunge(reach = Infinity): void {
    if (this.reducedMotion) return;
    this.lungeT = 0;
    this.lungeShare = this.shareFor(reach);
  }

  /** The share of a lunge's thrust (0..1) that brings its hands' front to `reach` m in front of its feet, standing. */
  private shareFor(reach: number): number {
    if (this.handsFront(1) <= reach) return 1;
    if (this.handsFront(0) >= reach) return 0;
    let lo = 0, hi = 1;
    for (let i = 0; i < 16; i++) {
      const mid = (lo + hi) / 2;
      if (this.handsFront(mid) <= reach) lo = mid; else hi = mid;
    }
    return lo;
  }

  /** How far in front of its feet its hands reach (metres) at the furthest of a lunge with `share` of the thrust, standing. */
  private handsFront(share: number): number {
    const saved = [this.torso.rotation.x, this.armL.rotation.x, this.armR.rotation.x];
    const l = lungePose(LUNGE_HIT, share)!;
    this.torso.rotation.x = 0.6 + l.lean;
    this.armL.rotation.x = -0.85 + l.arms;
    this.armR.rotation.x = -0.7 + l.arms;
    this.root.updateMatrixWorld(true);
    const toRoot = new THREE.Matrix4().copy(this.root.matrixWorld).invert();
    const m = new THREE.Matrix4(), b = new THREE.Box3();
    let front = -Infinity;
    for (const hand of this.hands) {
      if (!hand.geometry.boundingBox) hand.geometry.computeBoundingBox();
      front = Math.max(front, b.copy(hand.geometry.boundingBox!).applyMatrix4(m.multiplyMatrices(toRoot, hand.matrixWorld)).max.z);
    }
    [this.torso.rotation.x, this.armL.rotation.x, this.armR.rotation.x] = saved;
    this.root.updateMatrixWorld(true);
    return front;
  }

  /** A hit (Task 5.7): a red flash from its own glow and back (under reduced motion too), and a flinch back; the view pushes it by `push`. */
  hurt(): void {
    this.hurtT = 0;
    this.tint(1, this.pale);
  }

  /**
   * It crumbles to sand (Task 5.7): over CRUMBLE it sinks into the ground, shrinks and pales to sand, then `pose` says it
   * is done. Under reduced motion it is done at once.
   */
  crumbleStart(): void {
    if (this.crumbling) return;
    if (this.reducedMotion) this.gone = true;
    else this.crumbleT = 0;
  }

  /** Ends a lunge and a hit at once (a jump in time): no flash is left. */
  settle(): void {
    this.lungeT = null;
    this.hurtT = null;
    this.tint(0, this.pale);
  }

  /**
   * Poses the model: standing and swaying, or shambling when `moving`; `dt` is real seconds since the last call. Task 5.4:
   * its steps follow `metres`, how far it moved since the last call (a wandering zombie at half speed steps at half the
   * pace), or its chasing speed when none is given. Task 5.7: a lunge, a hit's flinch and a crumble go over it. False once
   * it has crumbled away: the view lets it go.
   */
  pose(moving: boolean, dt: number, metres?: number): boolean {
    if (this.gone) return false;
    if (this.lungeT !== null && !lungePose((this.lungeT += dt))) this.lungeT = null;
    if (this.hurtT !== null && !hurtPose((this.hurtT += dt))) this.hurtT = null;
    const c = this.crumbleT === null ? null : crumble((this.crumbleT += dt));
    if (this.crumbleT !== null && !c) { this.gone = true; return false; }
    if (c) moving = false;

    if (!this.reducedMotion) this.phase = moving ? gaitPhase(this.phase, metres ?? FULL_SPEED.zombie * dt, CYCLE_M.zombie) : this.phase + dt * 0.9;
    const s = Math.sin(this.phase);
    const walk = moving && !this.reducedMotion;
    this.body.position.y = walk ? -Math.abs(s) * 0.03 : 0;
    this.legL.rotation.x = -0.15 + (walk ? s * 0.4 : 0);
    this.legR.rotation.x = -0.15 + (walk ? -s * 0.3 : 0);
    this.torso.rotation.x = 0.6 + (walk ? Math.abs(s) * 0.05 : 0);
    this.torso.rotation.z = this.reducedMotion ? 0 : s * (walk ? 0.08 : 0.02);
    this.head.rotation.x = -0.35;
    this.head.rotation.y = 0;
    this.head.rotation.z = this.reducedMotion ? 0.1 : Math.sin(this.phase * 0.5) * 0.12;
    this.armL.rotation.x = -0.85 + (walk ? -s * 0.15 : s * 0.03);
    this.armR.rotation.x = -0.7 + (walk ? s * 0.12 : -s * 0.03);
    this.armL.rotation.z = -0.1;
    this.armR.rotation.z = 0.08;

    const l = this.lungeT === null ? null : lungePose(this.lungeT, this.lungeShare);
    if (l) { this.armL.rotation.x += l.arms; this.armR.rotation.x += l.arms; this.torso.rotation.x += l.lean; }
    const h = this.hurtT === null ? null : hurtPose(this.hurtT);
    if (h && !this.reducedMotion) {
      this.torso.rotation.x += h.pose.pitch ?? 0;
      this.head.rotation.x += h.pose.headPitch ?? 0;
      this.head.rotation.y += h.pose.headYaw ?? 0;
      this.armL.rotation.x += -(h.pose.armL ?? 0);                    // its arms fly back as it reels
      this.armR.rotation.x += -(h.pose.armR ?? 0);
    }
    const through = c ? (1 - c.scale) / (1 - crumble(CRUMBLE.seconds - 1e-9)!.scale) : 0;   // 0..1 through the crumble
    if (c) {
      this.body.position.y -= c.sink;
      this.torso.rotation.x += CRUMBLING.slump * through;
      this.armL.rotation.x *= 1 - through;
      this.armR.rotation.x *= 1 - through;
    }
    this.body.scale.setScalar(c ? c.scale : 1);
    this.tint(h ? h.flash : 0, CRUMBLING.amount * through);
    return true;
  }

  /** Its materials' glow `flash` of the way to a hit's red, and their colour `pale` of the way to sand; set only when they change. */
  private tint(flash: number, pale: number): void {
    if (flash === this.flash && pale === this.pale) return;
    this.flash = flash;
    this.pale = pale;
    this.materials.forEach((x, i) => {
      x.color.copy(this.own[i].colour).lerp(SAND, pale);
      x.emissive.copy(this.own[i].glow).lerp(HURT_RED, flash * HURT_GLOW.strength);
    });
  }

  dispose(): void {
    for (const m of this.materials) m.dispose();
    this.root.removeFromParent();
  }
}
