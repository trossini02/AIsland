import * as THREE from 'three';

/** An instrument an agent plays (Task 7.4); its notes take its colour. */
export type NoteInstrument = 'drum' | 'flute';

/** Notes over each player: how many, how high they rise and over how long, and how far to the side of the head. */
const NOTES = 3, RISE = 0.8, NOTE_SECONDS = 2.4, SIDE = 0.3;
/** Warm amber for a drum's beats, a pale aqua for a flute's: original colours, unlit so they read at night too. */
const COLOURS: Record<NoteInstrument, number> = { drum: 0xffb347, flute: 0x9fe6f0 };

interface Player { group: THREE.Group; notes: THREE.Group[]; instrument: NoteInstrument; phase: number }

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/**
 * Small voxel notes (a head, a stem and a flag) beside the head of every agent playing music (Task 7.4). With motion they
 * rise, sway and fade in turn; under reduced motion they hang still in a little stair. `update` places them over the
 * players as drawn, and turns each to face the camera.
 */
export class NoteLayer {
  private readonly root = new THREE.Group();
  private readonly players = new Map<string, Player>();
  private readonly head = new THREE.BoxGeometry(0.1, 0.075, 0.03).translate(0, 0.0375, 0);
  private readonly stem = new THREE.BoxGeometry(0.025, 0.2, 0.025).translate(0.0375, 0.1, 0);
  private readonly flag = new THREE.BoxGeometry(0.07, 0.035, 0.025).translate(0.07, 0.18, 0);
  private readonly mats: Record<NoteInstrument, THREE.MeshBasicMaterial> = {
    drum: new THREE.MeshBasicMaterial({ color: COLOURS.drum }), flute: new THREE.MeshBasicMaterial({ color: COLOURS.flute }),
  };
  private time = 0;

  constructor(private readonly scene: THREE.Scene, private readonly reducedMotion: boolean) {
    this.root.name = 'music-notes';
    scene.add(this.root);
  }

  /** The agent plays `instrument` now, or nothing (null). */
  set(id: string, instrument: NoteInstrument | null): void {
    const was = this.players.get(id);
    if (was?.instrument === instrument) return;
    if (was) { this.root.remove(was.group); this.players.delete(id); }
    if (!instrument) return;
    const group = new THREE.Group();
    const notes = Array.from({ length: NOTES }, () => {
      const note = new THREE.Group();
      note.name = 'music-note';
      note.add(new THREE.Mesh(this.head, this.mats[instrument]), new THREE.Mesh(this.stem, this.mats[instrument]), new THREE.Mesh(this.flag, this.mats[instrument]));
      group.add(note);
      return note;
    });
    group.visible = false;                                            // until update finds the player drawn
    this.root.add(group);
    this.players.set(id, { group, notes, instrument, phase: (hash(id) % 1000) / 1000 });
  }

  /** Moves the notes on by dt real seconds, over the head `at(id)` gives (null: the player isn't drawn, so neither are they). */
  update(dt: number, at: (id: string) => THREE.Vector3 | null, camera?: THREE.Camera): void {
    if (!this.reducedMotion) this.time += dt;
    for (const [id, p] of this.players) {
      const head = at(id);
      p.group.visible = head !== null;
      if (!head) continue;
      p.group.position.copy(head);
      p.notes.forEach((note, n) => {
        if (this.reducedMotion) {
          note.position.set(SIDE + 0.2 * n, 0.25 + 0.18 * n, 0);
          note.scale.setScalar(1);
        } else {
          const u = (this.time / NOTE_SECONDS + n / NOTES + p.phase) % 1;
          note.position.set(SIDE + 0.12 * Math.sin(u * Math.PI * 2 + n), 0.2 + u * RISE, 0);
          note.scale.setScalar(Math.max(0.05, Math.sin(Math.PI * u)));
        }
        if (camera) note.quaternion.copy(camera.quaternion);
      });
    }
  }

  dispose(): void {
    this.scene.remove(this.root);
    this.players.clear();
    for (const x of [this.head, this.stem, this.flag, this.mats.drum, this.mats.flute]) x.dispose();
  }
}
