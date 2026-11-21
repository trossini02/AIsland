import type * as THREE from 'three';
import type { Expression } from '../../../shared/expression';
import { Rng } from '../../../sim/rng';
import { easeOut } from './easing';
import { FACES } from './faces';

/**
 * How a face changes (Task 8.0d, spec §14.3: "a short ease"): the old face closes up (each feature squashes to SQUASH of
 * its height) over CLOSE_S, the new one opens over OPEN_S, both on the strong ease-out; 0.24 s in all, interruptible. With
 * reduced motion it changes at once.
 */
const FACE_EASE = { CLOSE_S: 0.09, OPEN_S: 0.15, SQUASH: 0.1 };
/** A blink (spec §14.3, "now and then"; none with reduced motion): shut over CLOSE_S, open over OPEN_S, every 2.5-6 s. */
const BLINK = { CLOSE_S: 0.06, OPEN_S: 0.09, SHUT: 0.1, MIN_GAP_S: 2.5, MAX_GAP_S: 6 };

/** One of a face's meshes: its blocks merged, centred on its own middle so it squashes about it; `eyes` blink. */
export interface FaceMesh { mesh: THREE.Mesh; eyes: boolean }

/**
 * One agent's face over time (Task 8.0d): which of the 17 faces is drawn, the short ease from one to the next, and the
 * blinks. The model builds the faces' groups and meshes once; this only shows one group and scales its few meshes, so it
 * makes nothing and traverses nothing per frame. `onShow` hears each face as it is drawn (the model tints a sick head).
 */
export class FaceAnimator {
  /** The face asked for (the live state's), the face drawn now, and the change between them, if one is under way. */
  private wanted: Expression = 'neutral';
  private shown: Expression = 'neutral';
  private change: { closing: boolean; t: number; from: number } | null = null;
  /** How open the face drawn now is (1: as drawn; SQUASH: closed up, mid-change). */
  private open = 1;
  /** Blinks: how many have started, the time to the next one, and how far the one under way is (null between blinks). */
  private blinks = 0;
  private nextBlink: number;
  private blinkT: number | null = null;
  private readonly rng: Rng;

  constructor(
    private readonly groups: ReadonlyMap<Expression, THREE.Group>, private readonly meshes: ReadonlyMap<Expression, FaceMesh[]>,
    private readonly reducedMotion: boolean, slot: number, private readonly onShow: (e: Expression) => void,
  ) {
    for (const [e, g] of groups) g.visible = e === this.shown;
    // Blinks are staggered by slot, each agent on its own seeded gaps, so a row of agents never blinks as one.
    this.rng = new Rng(97 + slot * 7919);
    this.nextBlink = 1 + slot * 0.55 + this.rng.next() * 2;
  }

  /** The face to show: the one `expressionOf` gives from the agent's own mood report and body state (Ruling FC). */
  set(e: Expression): void { this.wanted = e; }

  /** The face asked for, the face drawn now, and how many blinks have started (the e2e and test hook). */
  face(): { expression: Expression; shown: Expression; blinks: number } {
    return { expression: this.wanted, shown: this.shown, blinks: this.blinks };
  }

  /** The face drawn now. */
  get current(): Expression { return this.shown; }

  /**
   * Moves the face on by `dt` seconds: a change of face closes the old one up and opens the new (CLOSE_S, OPEN_S on the
   * strong ease-out), and a face with plain open eyes blinks now and then. With reduced motion a change is at once and
   * nothing blinks.
   */
  update(dt: number): void {
    if (this.reducedMotion) {
      if (this.shown !== this.wanted) this.show(this.wanted);
      return;
    }
    const { CLOSE_S, OPEN_S, SQUASH } = FACE_EASE;
    if (this.change === null && this.shown !== this.wanted) this.change = { closing: true, t: 0, from: this.open };
    const c = this.change;
    if (c?.closing) {
      c.t += dt;
      const k = Math.min(1, c.t / CLOSE_S);
      this.open = c.from + (SQUASH - c.from) * easeOut(k);
      if (k >= 1) {
        this.show(this.wanted);
        c.closing = false; c.t = 0; c.from = SQUASH;
      }
    } else if (c) {
      if (this.shown !== this.wanted) {                     // a newer face came while this one opened: close it from here
        c.closing = true; c.t = 0; c.from = this.open;
      } else {
        c.t += dt;
        const k = Math.min(1, c.t / OPEN_S);
        this.open = SQUASH + (1 - SQUASH) * easeOut(k);
        if (k >= 1) { this.open = 1; this.change = null; }
      }
    }
    const eyes = this.blink(dt);
    for (const f of this.meshes.get(this.shown)!) f.mesh.scale.y = this.open * (f.eyes ? eyes : 1);
  }

  /** Shows face `e` at once. */
  private show(e: Expression): void {
    this.groups.get(this.shown)!.visible = false;
    for (const f of this.meshes.get(this.shown)!) f.mesh.scale.y = 1;
    this.shown = e;
    this.groups.get(e)!.visible = true;
    this.onShow(e);
  }

  /** How open the eyes are for a blink (1 between blinks); blinks only on a face with plain open eyes, between changes. */
  private blink(dt: number): number {
    if (this.blinkT === null) {
      if (!FACES[this.shown].blinks || this.change !== null) return 1;
      this.nextBlink -= dt;
      if (this.nextBlink > 0) return 1;
      this.blinkT = 0;
      this.blinks++;
      this.nextBlink = BLINK.MIN_GAP_S + this.rng.next() * (BLINK.MAX_GAP_S - BLINK.MIN_GAP_S);
    }
    this.blinkT += dt;
    const { CLOSE_S, OPEN_S, SHUT } = BLINK;
    if (this.blinkT < CLOSE_S) return 1 + (SHUT - 1) * easeOut(this.blinkT / CLOSE_S);
    if (this.blinkT < CLOSE_S + OPEN_S) return SHUT + (1 - SHUT) * easeOut((this.blinkT - CLOSE_S) / OPEN_S);
    this.blinkT = null;
    return 1;
  }
}
