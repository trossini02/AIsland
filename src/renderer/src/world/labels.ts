import * as THREE from 'three';
import type { SpeechVolume } from '../../../shared/events';
import { stackTags } from './tagStack';
import './world.css';

export const SPEECH_MS = 6000;
const MAX_LABEL_DISTANCE = 140;     // metres; farther agents are too small to label

interface Tag {
  el: HTMLElement; name: HTMLElement; bubble: HTMLElement | null; timer: ReturnType<typeof setTimeout> | null;
  shown: boolean;
  /** Where the agent's head is on screen this frame, and where the tag was last drawn (after stacking). */
  x: number; y: number; drawnX: number; drawnY: number;
  /** The tag's size, measured once and again whenever its bubble comes or goes. */
  size: { w: number; h: number } | null;
}

/**
 * DOM name labels and speech bubbles over the canvas, placed by projecting each agent's head.
 * Untrusted text (names, speech) only ever goes in through textContent.
 */
export class Labels {
  private readonly tags = new Map<string, Tag>();
  /** The newest speech sits on top when agents stand close together. */
  private top = 0;
  private readonly v = new THREE.Vector3();

  constructor(private readonly overlay: HTMLElement, private readonly reducedMotion: boolean) {
    overlay.classList.add('world-overlay');
  }

  add(id: string, name: string, colour: string): void {
    this.remove(id);
    const el = document.createElement('div');
    el.className = 'world-tag';
    el.style.setProperty('--agent', colour);
    el.style.visibility = 'hidden';
    const nameEl = document.createElement('div');
    nameEl.className = 'world-name';
    nameEl.textContent = name;
    el.append(nameEl);
    this.overlay.append(el);
    this.tags.set(id, { el, name: nameEl, bubble: null, timer: null, shown: false, x: NaN, y: NaN, drawnX: NaN, drawnY: NaN, size: null });
  }

  remove(id: string): void {
    const t = this.tags.get(id);
    if (!t) return;
    if (t.timer) clearTimeout(t.timer);
    t.el.remove();
    this.tags.delete(id);
  }

  /** Shows a speech bubble over the agent for six seconds; a newer one replaces it. */
  speech(id: string, text: string, volume: SpeechVolume): void {
    const t = this.tags.get(id);
    if (!t) return;
    if (t.timer) clearTimeout(t.timer);
    t.bubble?.remove();
    const b = document.createElement('div');
    b.className = `world-bubble world-bubble--${volume}${this.reducedMotion ? '' : ' world-bubble--enter'}`;
    b.textContent = text;
    t.el.prepend(b);
    t.el.style.zIndex = String(++this.top);
    t.bubble = b;
    t.size = null;
    t.timer = setTimeout(() => { b.remove(); if (t.bubble === b) t.bubble = null; t.timer = null; t.size = null; }, SPEECH_MS);
  }

  hide(id: string): void {
    const t = this.tags.get(id);
    if (t) this.show(t, false);
  }

  private show(t: Tag, on: boolean): void {
    if (t.shown === on) return;
    t.shown = on;
    t.el.style.visibility = on ? 'visible' : 'hidden';
  }

  /**
   * Notes where an agent's head is on screen (three.js world coordinates); settle() then draws every tag. `behind`: a wall,
   * a roof or the ground stands between it and the camera (Task 8.1), so its name hides; words it says still show, alone.
   */
  place(id: string, head: THREE.Vector3, camera: THREE.PerspectiveCamera, width: number, height: number, behind = false): void {
    const t = this.tags.get(id);
    if (!t) return;
    t.el.classList.toggle('world-tag--behind', behind);
    const far = (head.distanceTo(camera.position) > MAX_LABEL_DISTANCE || behind) && !t.bubble;
    const p = this.v.copy(head).project(camera);
    if (far || p.z > 1 || p.x < -1.2 || p.x > 1.2 || p.y < -1.2 || p.y > 1.2) {
      this.show(t, false);
      return;
    }
    this.show(t, true);
    t.x = Math.round((p.x + 1) * 0.5 * width);
    t.y = Math.round((1 - p.y) * 0.5 * height);
  }

  /**
   * Draws the tags placed this frame. Agents standing together would cover each other's names and
   * speech, so their tags stack upwards instead (stackTags).
   */
  settle(): void {
    const shown = [...this.tags.entries()].filter(([, t]) => t.shown);
    const boxes = shown.map(([id, t]) => {
      t.size ??= { w: t.el.offsetWidth, h: t.el.offsetHeight };
      return { id, x: t.x, y: t.y, w: t.size.w, h: t.size.h };
    });
    const ys = stackTags(boxes);
    for (const [id, t] of shown) {
      const y = ys.get(id) ?? t.y;
      if (t.x === t.drawnX && y === t.drawnY) continue;              // no style write when it has not moved
      t.drawnX = t.x;
      t.drawnY = y;
      t.el.style.transform = `translate(${t.x}px, ${y}px) translate(-50%, -100%)`;
    }
  }

  dispose(): void {
    for (const id of [...this.tags.keys()]) this.remove(id);
    this.overlay.classList.remove('world-overlay');
  }
}
