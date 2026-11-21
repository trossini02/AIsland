/** A floating tag on screen: centred on x, its bottom edge at y (pixels), w by h. */
export interface TagBox { id: string; x: number; y: number; w: number; h: number }

const GAP = 2;

/**
 * Where each tag's bottom edge goes so that no tag covers another: tags are placed in id order (so two
 * agents a pixel apart never swap places from frame to frame), and a tag that would overlap one already
 * placed moves up to sit just above it. Returns the new bottom y per id.
 */
export function stackTags(tags: TagBox[]): Map<string, number> {
  const out = new Map<string, number>();
  const placed: { x: number; w: number; top: number; bottom: number }[] = [];
  for (const t of [...tags].sort((a, b) => a.id.localeCompare(b.id))) {
    let bottom = t.y;
    for (let moved = true, rounds = 0; moved && rounds <= placed.length; rounds++) {
      moved = false;
      for (const p of placed) {
        const acrossX = Math.abs(t.x - p.x) < (t.w + p.w) / 2;
        const acrossY = bottom > p.top - GAP && bottom - t.h < p.bottom;
        if (acrossX && acrossY) { bottom = p.top - GAP; moved = true; }
      }
    }
    placed.push({ x: t.x, w: t.w, top: bottom - t.h, bottom });
    out.set(t.id, bottom);
  }
  return out;
}
