import { EXPRESSION_NAMES, type Expression } from '../../../shared/expression';
import { FACE_ICON_SIZE, faceRects, type FaceInk } from '../world/faces';

/** How each face ink is drawn on the icon: the features in ink, softer marks (a blush, a tear, tired eyes' shade) muted. */
const ICON_INK: Record<FaceInk, string> = {
  eye: 'face-icon__ink', brow: 'face-icon__ink', mouth: 'face-icon__ink', mouthIn: 'face-icon__ink', heart: 'face-icon__ink',
  blush: 'face-icon__soft', tear: 'face-icon__soft', shade: 'face-icon__soft', skin: 'face-icon__hollow',
};

/** The head's front less a narrow margin no feature reaches, so the features read larger at icon size. */
const VIEW = `4 4 ${FACE_ICON_SIZE - 8} ${FACE_ICON_SIZE - 8}`;

/**
 * The agent's face as a small icon (spec §14.3, Task 8.0d): the very blocks its head shows (faces.ts), in ink on a square,
 * a sick face's square tinted green. An image named by its expression ("Face: happy", Ruling IW); it never moves.
 */
export function FaceIcon({ expression, testId }: { expression: Expression; testId?: string }) {
  return (
    <span
      className={`face-icon${expression === 'sick' ? ' face-icon--sick' : ''}`} role="img"
      aria-label={`Face: ${EXPRESSION_NAMES[expression].toLowerCase()}`} data-expression={expression} data-testid={testId}
    >
      <svg viewBox={VIEW} width="18" height="18" aria-hidden="true" focusable="false" shapeRendering="crispEdges">
        {faceRects(expression).map((r) => <rect key={r.name} className={ICON_INK[r.ink]} x={r.x} y={r.y} width={r.w} height={r.h} />)}
      </svg>
    </span>
  );
}
