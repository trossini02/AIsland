import * as THREE from 'three';
import type { Appearance } from '../../../shared/appearance';
import { B, BLOCKS } from '../../../shared/blocks';
import type { AgentColor } from '../../../shared/config';
import { AgentModel } from './agentModel';
import { easeInOut } from './easing';

/**
 * The Looks editor's small preview (Task 8.0c): one agent standing on a block of grass in daylight, seen three-quarters
 * from the front. It is drawn only when something changes (a look, a turn), never in a loop. "Turn around" turns it half a
 * circle over TURN_MS with a strong ease-in-out, from wherever it is; with reduced motion it turns at once.
 */

/** The model's own turn, three-quarters to the camera, and how long a half turn takes. */
const FRONT = -0.45;
const TURN_MS = 450;

/** A lit scene with a block of grass, a camera on it, and the one agent shown. */
class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(26, 1, 0.1, 50);
  private readonly ground: THREE.Mesh[] = [];
  model: AgentModel | null = null;

  constructor(canvas: HTMLCanvasElement, keepPixels: boolean) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: keepPixels });
    this.renderer.setClearColor(0x000000, 0);
    // Lit from the front, a little above and to the side, and brighter than the island's noon (review minor 1), so the
    // colours read close to their swatches.
    const sun = new THREE.DirectionalLight(0xffffff, 1.7);
    sun.position.set(-1.5, 3, 6);
    this.scene.add(sun, new THREE.HemisphereLight(0xffffff, 0x8a7a5e, 1.5));
    // A block of the island's grass over its dirt: something to stand on, in the world's own colours.
    for (const [hex, y, h] of [[BLOCKS[B.Grass].color, -0.0625, 0.125], [BLOCKS[B.Dirt].color, -0.25, 0.25]] as const) {
      const block = new THREE.Mesh(new THREE.BoxGeometry(1.25, h, 1.25), new THREE.MeshLambertMaterial({ color: hex, flatShading: true }));
      block.position.y = y;
      this.scene.add(block);
      this.ground.push(block);
    }
    this.camera.position.set(0, 1.3, 6.1);                       // the tallest, in a hat, fits with room
    this.camera.lookAt(0, 1.06, 0);
  }

  size(w: number, h: number, pixelRatio: number): void {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Shows agent `id` in look `a`, wearing its colour's badge; the old model goes. */
  show(id: string, colour: AgentColor, a: Appearance, turn: number): void {
    this.model?.dispose();
    this.model = new AgentModel(id, colour, true, a);
    this.model.pose('idle', 0);
    this.model.root.rotation.y = turn;
    this.scene.add(this.model.root);
  }

  draw(): void { this.renderer.render(this.scene, this.camera); }

  /** Frees everything, the WebGL context too: `dispose` alone keeps it, and Chromium allows a page only about 16. */
  dispose(): void {
    this.model?.dispose();
    for (const m of this.ground) { m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

/**
 * The editor's live preview, on a canvas of its own inside `box`; dispose it when the editor closes (it holds a WebGL
 * context, which it gives back, and takes its canvas away, so a preview made again in the same box starts afresh).
 */
export class AgentPreview {
  private readonly stage: Stage;
  private readonly canvas: HTMLCanvasElement;
  private turn = FRONT;
  private anim: { from: number; to: number; start: number } | null = null;
  private frame = 0;

  constructor(box: HTMLElement, private readonly reducedMotion: boolean) {
    this.canvas = document.createElement('canvas');
    this.canvas.style.cssText = 'display:block;width:100%;height:100%';
    box.append(this.canvas);
    try {
      this.stage = new Stage(this.canvas, false);
    } catch (e) {
      this.canvas.remove();
      throw e;
    }
    this.fit();
  }

  /** Matches the drawing to the canvas's size on screen. */
  fit(): void {
    const w = this.canvas.clientWidth || 200, h = this.canvas.clientHeight || 260;
    this.stage.size(w, h, Math.min(window.devicePixelRatio, 2));
    this.stage.draw();
  }

  show(id: string, colour: AgentColor, a: Appearance): void {
    this.stage.show(id, colour, a, this.turn);
    this.stage.draw();
  }

  /** Half a circle round, from wherever it faces now; a second press mid-turn carries on from there. */
  turnAround(): void {
    const to = (this.anim?.to ?? this.turn) + Math.PI;
    if (this.reducedMotion) { this.set(to); return; }
    this.anim = { from: this.turn, to, start: performance.now() };
    if (!this.frame) this.frame = requestAnimationFrame(this.step);
  }

  private readonly step = (now: number): void => {
    this.frame = 0;
    const a = this.anim;
    if (!a) return;
    const t = Math.min(1, (now - a.start) / TURN_MS);
    this.set(a.from + (a.to - a.from) * easeInOut(t));
    if (t < 1) this.frame = requestAnimationFrame(this.step);
    else this.anim = null;
  };

  private set(turn: number): void {
    this.turn = turn;
    if (this.stage.model) this.stage.model.root.rotation.y = turn;
    this.stage.draw();
  }

  dispose(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.stage.dispose();
    this.canvas.remove();
  }
}

/** Card thumbnails share one small offscreen stage (one WebGL context for every card); null where WebGL isn't there. */
let thumbs: Stage | null | undefined;
const thumbCache = new Map<string, string>();
const THUMB = { w: 60, h: 76, pixelRatio: 2 };

/** A still picture of agent `id` in look `a`, three-quarters from the front, as a data URL for an <img>; null without WebGL. */
export function lookThumbnail(id: string, colour: AgentColor, a: Appearance): string | null {
  const key = JSON.stringify([id, colour, a]);
  const hit = thumbCache.get(key);
  if (hit) return hit;
  if (thumbs === undefined) {
    try {
      const canvas = document.createElement('canvas');
      thumbs = new Stage(canvas, true);
      // If the browser ever takes this context back, the next picture makes a fresh stage, and no blank one stays cached.
      canvas.addEventListener('webglcontextlost', () => { thumbs = undefined; thumbCache.clear(); }, { once: true });
      thumbs.size(THUMB.w, THUMB.h, THUMB.pixelRatio);
      thumbs.camera.position.set(0, 1.15, 5.4);
      thumbs.camera.lookAt(0, 1.02, 0);
    } catch {
      thumbs = null;                                  // no WebGL here: the card shows the words alone
    }
  }
  if (!thumbs) return null;
  thumbs.show(id, colour, a, FRONT);
  thumbs.draw();
  const url = thumbs.renderer.domElement.toDataURL('image/png');
  if (thumbCache.size > 200) thumbCache.clear();
  thumbCache.set(key, url);
  return url;
}
