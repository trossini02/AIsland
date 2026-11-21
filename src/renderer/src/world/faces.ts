import type { Expression } from '../../../shared/expression';

/**
 * The 17 faces (spec §14.3, Task 8.0d, Ruling IW), drawn in the 0.125 m detail blocks of Task 8.0c's face on the front of
 * the head, and as the live card's icon from the very same blocks. All original: small voxel features, no other game's.
 *
 * A part's place is in metres on the head's front: `at[0]` across it (0 the middle, -0.25 to 0.25; as seen from the front,
 * negative is on the left), `at[1]` up from the bottom of the head (0 to 0.5). `top`: a block laid over another one (the
 * hollow of a dizzy eye), a little in front of it. Each part's ink is a role the model colours by the agent's own look.
 */
export type FaceInk = 'eye' | 'brow' | 'mouth' | 'mouthIn' | 'blush' | 'tear' | 'heart' | 'skin' | 'shade';
export interface FacePart { name: string; ink: FaceInk; size: [number, number]; at: [number, number]; top?: true }
/** A face: its blocks, whether its eyes blink (plain open eyes only), and for sick the tint its head takes. */
export interface Face { parts: FacePart[]; blinks: boolean; tint?: { hex: number; amount: number } }

const D = 0.125;              // the detail block
const HALF = 0.0625;
const LINE = 0.03;            // a line's thickness: a brow, a closed eye, a mouth
const EYE_X = 0.11, EYE_Y = 0.27, BROW_Y = 0.37, MOUTH_Y = 0.1;

const part = (name: string, ink: FaceInk, w: number, h: number, x: number, y: number, top = false): FacePart =>
  ({ name, ink, size: [w, h], at: [x, y], ...(top ? { top: true as const } : {}) });
/** The same block on both sides of the face, `x` out from the middle. */
const pair = (name: string, ink: FaceInk, w: number, h: number, x: number, y: number, top = false): FacePart[] =>
  [part(`${name}.left`, ink, w, h, -x, y, top), part(`${name}.right`, ink, w, h, x, y, top)];

/** Eyes: open (as Task 8.0c drew them), in any size, or shut as a line. */
const eyes = (w = 0.08, h = D, y = EYE_Y): FacePart[] => pair('eye', 'eye', w, h, EYE_X, y);
const shut = (y: number): FacePart[] => pair('eye', 'eye', 0.1, LINE, EYE_X, y);
/** Straight brows at `y`, or tilted: each brow in two halves, its inner half at `inner` and its outer at `outer`. */
const brows = (y = BROW_Y): FacePart[] => pair('brow', 'brow', D, LINE, EYE_X, y);
const tilted = (inner: number, outer: number): FacePart[] => [
  ...pair('brow.inner', 'brow', HALF, LINE, EYE_X - HALF / 2, inner), ...pair('brow.outer', 'brow', HALF, LINE, EYE_X + HALF / 2, outer),
];
/** A mouth line with its two corners `lift` up (a smile) or down (a frown), each corner `rise` tall. */
const curve = (y: number, lift: number, rise = LINE): FacePart[] =>
  [part('mouth', 'mouth', D, LINE, 0, y), ...pair('mouth.corner', 'mouth', LINE, rise, D / 2 + LINE / 2, y + lift)];
/** A wavy mouth of four short blocks, every other one `dip` lower. */
const wavy = (y: number, dip: number): FacePart[] =>
  [-0.06, -0.02, 0.02, 0.06].map((x, i) => part(`mouth.${i + 1}`, 'mouth', 0.04, LINE, x, i % 2 === 0 ? y - dip : y));
/** Heart eyes: a three-by-three heart of small blocks over each eye. */
const hearts = (): FacePart[] => {
  const u = 0.035, y = 0.265;
  return [-1, 1].flatMap((side) => {
    const c = side * EYE_X, s = side < 0 ? 'left' : 'right';
    return [
      part(`eye.${s}.lobe.1`, 'heart', u, u, c - u, y + u), part(`eye.${s}.lobe.2`, 'heart', u, u, c + u, y + u),
      part(`eye.${s}.middle`, 'heart', 3 * u, u, c, y), part(`eye.${s}.tip`, 'heart', u, u, c, y - u),
    ];
  });
};

export const FACES: Record<Expression, Face> = {
  neutral: { parts: [...eyes(), ...brows(), part('mouth', 'mouth', D, LINE, 0, MOUTH_Y)], blinks: true },
  content: { parts: [...eyes(), ...brows(), ...curve(MOUTH_Y, 0.015)], blinks: true },
  happy: { parts: [...eyes(), ...brows(0.38), ...curve(0.09, 0.015, 0.06)], blinks: true },
  excited: {
    parts: [
      ...eyes(0.09, 0.14, 0.275), ...brows(0.4),
      part('mouth', 'mouthIn', 0.1875, 0.04, 0, 0.115), part('mouth.bottom', 'mouthIn', D, 0.035, 0, 0.0775),
    ],
    blinks: true,
  },
  calm: {
    parts: [
      ...shut(0.255), ...pair('eye.end.outer', 'eye', 0.025, LINE, EYE_X + 0.0375, 0.27), ...pair('eye.end.inner', 'eye', 0.025, LINE, EYE_X - 0.0375, 0.27),
      ...brows(0.36), ...curve(MOUTH_Y, 0.015),
    ],
    blinks: false,
  },
  sad: { parts: [...eyes(0.08, 0.1, 0.26), ...tilted(0.385, 0.36), ...curve(0.11, -0.01, 0.05)], blinks: true },
  upset: {
    parts: [
      ...eyes(0.08, 0.1, 0.26), ...tilted(0.395, 0.355), part('mouth', 'mouthIn', D, 0.05, 0, 0.105),
      ...pair('mouth.corner', 'mouth', LINE, 0.05, D / 2 + LINE / 2, 0.09), ...pair('tear', 'tear', LINE, 0.08, 0.135, 0.165),
    ],
    blinks: true,
  },
  angry: { parts: [...eyes(0.08, 0.1, 0.265), ...tilted(0.335, 0.365), ...curve(0.105, -0.015)], blinks: true },
  scared: { parts: [...eyes(0.09, 0.15, 0.275), ...tilted(0.415, 0.395), ...wavy(0.105, 0.015), part('sweat', 'tear', LINE, 0.06, 0.2, 0.36)], blinks: true },
  surprised: { parts: [...eyes(0.09, 0.15, 0.275), ...brows(0.42), part('mouth', 'mouthIn', HALF, 0.0875, 0, 0.095)], blinks: true },
  tired: {
    parts: [
      ...eyes(0.08, 0.05, 0.245), ...tilted(0.35, 0.335), ...pair('bag', 'shade', 0.08, 0.02, EYE_X, 0.205),
      part('mouth', 'mouthIn', HALF, 0.035, 0, MOUTH_Y),
    ],
    blinks: true,
  },
  bored: { parts: [...eyes(0.08, HALF, 0.2525), ...brows(0.33), part('mouth', 'mouth', HALF, LINE, 0.03, MOUTH_Y)], blinks: true },
  in_love: { parts: [...hearts(), ...brows(0.38), ...pair('cheek', 'blush', HALF, LINE, 0.16, 0.19), ...curve(0.09, 0.015, 0.06)], blinks: false },
  asleep: { parts: [...shut(0.25), ...brows(0.35), part('mouth', 'mouthIn', 0.04, 0.04, 0, MOUTH_Y)], blinks: false },
  dizzy: {
    parts: [
      ...pair('eye', 'eye', 0.1, 0.1, EYE_X, EYE_Y), ...pair('eye.hollow', 'skin', 0.04, 0.04, EYE_X, EYE_Y, true),
      part('brow.left', 'brow', D, LINE, -EYE_X, 0.38), part('brow.right', 'brow', D, LINE, EYE_X, 0.35), ...wavy(0.1, 0.015),
    ],
    blinks: false,
  },
  dead: { parts: [...shut(0.26), ...brows(0.36), part('mouth', 'mouth', 0.1, LINE, 0, MOUTH_Y)], blinks: false },
  sick: {
    parts: [...eyes(0.08, HALF, 0.2525), ...tilted(0.37, 0.35), ...wavy(0.1, 0.01)],
    blinks: true,
    tint: { hex: 0x7fb04a, amount: 0.35 },
  },
};

/** The card icon's square: the head's front, 0.5 m, in units of 1 cm. */
export const FACE_ICON_SIZE = 50;

/** A face's blocks as the card icon draws them: in the icon's square, y downwards, the head's top at 0. */
export function faceRects(e: Expression): { name: string; ink: FaceInk; x: number; y: number; w: number; h: number }[] {
  const k = FACE_ICON_SIZE / 0.5;
  return FACES[e].parts.map((p) => ({
    name: p.name, ink: p.ink,
    x: (p.at[0] - p.size[0] / 2 + 0.25) * k, y: (0.5 - p.at[1] - p.size[1] / 2) * k, w: p.size[0] * k, h: p.size[1] * k,
  }));
}
