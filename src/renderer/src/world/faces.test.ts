import { describe, expect, it } from 'vitest';
import { EXPRESSIONS } from '../../../shared/expression';
import { FACES, FACE_ICON_SIZE, faceRects } from './faces';

// Task 8.0d (spec §14.3, Ruling IW): one set of faces, drawn on the 3D head and as the live card's icon.

describe('the faces', () => {
  it('has a face for each of the 17 expressions, each of its own', () => {
    expect(Object.keys(FACES).sort()).toEqual([...EXPRESSIONS].sort());
    const looks = EXPRESSIONS.map((e) => JSON.stringify({ parts: FACES[e].parts, tint: FACES[e].tint ?? null }));
    expect(new Set(looks).size).toBe(17);
  });

  it('every face has eyes and a mouth, and only the faces with plain open eyes blink', () => {
    for (const e of EXPRESSIONS) {
      expect(FACES[e].parts.some((p) => p.name.startsWith('eye.')), e).toBe(true);
      expect(FACES[e].parts.some((p) => p.name.startsWith('mouth')), e).toBe(true);
    }
    for (const e of ['asleep', 'dead', 'dizzy', 'in_love', 'calm'] as const) expect(FACES[e].blinks, e).toBe(false);
    for (const e of ['neutral', 'happy', 'sad', 'angry', 'surprised'] as const) expect(FACES[e].blinks, e).toBe(true);
    expect(FACES.sick.tint).toBeDefined();
  });

  it('the card icon draws the same blocks, inside its square, and a tinted face for sick', () => {
    for (const e of EXPRESSIONS) {
      const rects = faceRects(e);
      expect(rects.length, e).toBe(FACES[e].parts.length);
      for (const r of rects) {
        expect(r.x, e).toBeGreaterThanOrEqual(0);
        expect(r.y, e).toBeGreaterThanOrEqual(0);
        expect(r.x + r.w, e).toBeLessThanOrEqual(FACE_ICON_SIZE + 1e-9);
        expect(r.y + r.h, e).toBeLessThanOrEqual(FACE_ICON_SIZE + 1e-9);
        expect(r.w, e).toBeGreaterThan(0);
        expect(r.h, e).toBeGreaterThan(0);
      }
    }
    // Higher on the head is higher in the icon: the brows sit over the eyes, the eyes over the mouth.
    const neutral = faceRects('neutral');
    const y = (name: string): number => neutral.find((r) => r.name === name)!.y;
    expect(y('brow.left')).toBeLessThan(y('eye.left'));
    expect(y('eye.left')).toBeLessThan(y('mouth'));
  });
});

/** WCAG 2 contrast of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('the face icon\'s colour pairs (WCAG 1.4.11, light and dark)', () => {
  it('its blocks reach 3:1 on its square, a sick one\'s included, and its edge 3:1 on the card at rest, hovered and followed (Ruling JZ)', () => {
    // The renderer's tsconfig has no Node types, so the test reaches fs through Node's own getBuiltinModule (Vitest runs in Node).
    type Fs = { readFileSync(file: string, encoding: 'utf8'): string };
    const fs = (globalThis as unknown as { process: { getBuiltinModule(id: 'node:fs'): Fs } }).process.getBuiltinModule('node:fs');
    const css = fs.readFileSync('src/renderer/src/styles/tokens.css', 'utf8');
    // The edge's colour as the icon's own rule draws it, so the test follows the stylesheet.
    const app = fs.readFileSync('src/renderer/src/styles/app.css', 'utf8');
    const edge = /\.face-icon \{[^}]*border: var\(--hairline\) solid var\(--([a-z-]+)\)/.exec(app)?.[1];
    expect(edge).toBeDefined();
    const dark = css.indexOf('@media (prefers-color-scheme: dark)');
    const token = (block: string, name: string) => new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(block)?.[1];
    for (const [mode, block] of [['light', css.slice(0, dark)], ['dark', css.slice(dark)]] as const) {
      const t = (name: string) => token(block, name)!;
      const pairs: [string, string, string][] = [
        ['the features (ink) on the square', 'ink', 'neutral-tint'], ['the features (ink) on a sick square', 'ink', 'face-sick'],
        ['a blush, tear or shade (muted ink) on the square', 'ink-muted', 'neutral-tint'], ['the same on a sick square', 'ink-muted', 'face-sick'],
        ['the edge on a card at rest', edge!, 'field'], ['the edge on a hovered card', edge!, 'row-hover'],
        ['the edge on the followed card', edge!, 'pressed'],
      ];
      for (const [what, fg, bg] of pairs) expect(contrast(t(fg), t(bg)), `${mode}: ${what}`).toBeGreaterThanOrEqual(3);
    }
  });
});
