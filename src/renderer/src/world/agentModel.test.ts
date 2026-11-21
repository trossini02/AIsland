import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  ACCESSORIES, HAIR_STYLES, OUTFITS, OUTFIT_PALETTE, defaultAppearance, describeLooks, type Appearance,
} from '../../../shared/appearance';
import { EXPRESSIONS, type Expression } from '../../../shared/expression';
import { WORK_KINDS, type WorkKind } from '../../../shared/events';
import { AGENT_COLOURS, AgentModel, ZombieModel, basePose, type BodyPose } from './agentModel';
import { PILLOW_M } from './furniture';
import { FISH_CAST, HIT_AT, WORK_BEAT, WORK_PARTICLES, impactsBetween, workPose } from './workPoses';

/** The model's pose as numbers: every group's rotation and position, in order. */
function snapshot(m: ZombieModel): number[] {
  const out: number[] = [];
  m.root.traverse((o) => { if (o instanceof THREE.Group) out.push(o.rotation.x, o.rotation.y, o.rotation.z, o.position.y); });
  return out;
}

describe('agent colours', () => {
  it('has a colour for every agent colour, all different', () => {
    expect(Object.keys(AGENT_COLOURS).sort()).toEqual(['blue', 'brown', 'green', 'grey', 'orange', 'pink', 'purple', 'red', 'teal', 'yellow']);
    expect(new Set(Object.values(AGENT_COLOURS)).size).toBe(10);
  });
});

describe('ZombieModel', () => {
  it('is hunched: stands about 1.5 m tall with its torso bent well forward', () => {
    const z = new ZombieModel('zombie#1', false);
    z.root.updateMatrixWorld(true);
    const top = new THREE.Box3().setFromObject(z.root).max.y;
    expect(top).toBeGreaterThan(1.3);
    expect(top).toBeLessThan(1.7);
    const torso = z.root.children[0].children.find((c) => c instanceof THREE.Group && Math.abs(c.rotation.x - 0.6) < 0.01);
    expect(torso).toBeDefined();
  });

  it('shambles: with motion on, the pose changes over time', () => {
    const z = new ZombieModel('zombie#1', false);
    z.pose(true, 0.1);
    const a = snapshot(z);
    z.pose(true, 0.3);
    expect(snapshot(z)).not.toEqual(a);
  });

  it('holds one still pose with reduced motion, moving or not, whatever the time', () => {
    const z = new ZombieModel('zombie#1', true);
    const still = snapshot(z);
    for (const moving of [false, true, true, false]) {
      z.pose(moving, 0.37);
      expect(snapshot(z)).toEqual(still);
    }
  });
});

describe('AgentModel worn shoes (Task 3.8)', () => {
  const colours = (m: AgentModel): number[] => {
    const out: number[] = [];
    m.root.traverse((o) => { if (o instanceof THREE.Mesh && o.visible) out.push((o.material as THREE.MeshLambertMaterial).color.getHex()); });
    return out;
  };

  it('tints its feet teal with a white sole while it wears running shoes, and back again', () => {
    const m = new AgentModel('agent-1', 'red', false);
    const plain = colours(m);
    m.setShoes(true);
    expect(colours(m).filter((c) => c === 0x2fb5c8)).toHaveLength(2);
    expect(colours(m).filter((c) => c === 0xf2f4f7)).toHaveLength(2);
    m.setShoes(false);
    expect(colours(m)).toEqual(plain);
  });

  it('keeps the shoes through death: grey while dead, teal again after', () => {
    const m = new AgentModel('agent-1', 'red', false);
    m.pose('dead', 0);
    m.setShoes(true);
    expect(colours(m)).not.toContain(0x2fb5c8);
    m.pose('idle', 0);
    expect(colours(m).filter((c) => c === 0x2fb5c8)).toHaveLength(2);
  });
});

describe('AgentModel in the water and in a boat (Task 5.4)', () => {
  /** The visible parts of the model, as world-space boxes, after a pose. */
  const parts = (m: AgentModel): THREE.Box3[] => {
    const out: THREE.Box3[] = [];
    m.root.updateMatrixWorld(true);
    m.root.traverseVisible((o) => { if (o instanceof THREE.Mesh) out.push(new THREE.Box3().setFromObject(o)); });
    return out;
  };
  const extent = (m: AgentModel): THREE.Box3 => parts(m).reduce((b, p) => b.union(p), new THREE.Box3());
  const arms = (m: AgentModel): number[] => {
    const out: number[] = [];
    m.root.traverse((o) => { if (o instanceof THREE.Group) out.push(o.rotation.x, o.rotation.z); });
    return out;
  };

  it('swimming shows only the upper body: the legs are hidden in the water, and come back on land', () => {
    const m = new AgentModel('agent-1', 'red', false);
    const all = parts(m).length;
    m.pose('swim', 0.1);
    expect(parts(m).length).toBe(all - 4);                 // two trouser legs and two shoes
    expect(extent(m).min.y).toBeGreaterThan(-0.5);         // chest, arms and head, from just under the water line
    m.pose('idle', 0.1);
    expect(parts(m).length).toBe(all);
  });

  it('soaking in the onsen rests its arms out on the water and holds still, with its legs hidden', () => {
    const m = new AgentModel('agent-1', 'red', false);
    m.pose('soak', 0.1);
    const first = arms(m);
    m.pose('soak', 0.7);
    expect(arms(m)).toEqual(first);
    const box = extent(m);
    expect(box.min.y).toBeGreaterThan(-0.5);
    expect(box.max.y).toBeGreaterThan(0.4);                // the head is above the water line
    expect(box.max.y).toBeLessThan(1.0);
  });

  it('sitting in a boat: legs out in front at the seat, low enough that only the upper body shows over the side', () => {
    const m = new AgentModel('agent-1', 'red', false);
    m.pose('sit', 0.1);
    const box = extent(m);
    // A rider's feet are 0.25 m over the sea (the sim's RIDE_H); the boat's seat and sides are a little above that.
    expect(box.min.y).toBeGreaterThan(-0.25);              // nothing goes through the boat's floor
    expect(box.max.z).toBeGreaterThan(0.7);                // the legs reach forward
    expect(box.max.y).toBeLessThan(1.4);
    expect(m.headTop).toBeLessThan(1.4);
  });
});

describe('AgentModel ducking in its boat (Task 5.4)', () => {
  it('lies back in the boat, below the underside of the dock and pier decks and inside the boat', () => {
    const m = new AgentModel('agent-1', 'red', false);
    m.pose('duck', 0.1);
    m.root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    m.root.traverseVisible((o) => { if (o instanceof THREE.Mesh) box.union(new THREE.Box3().setFromObject(o)); });
    // The rider's feet are 0.25 m over the sea (the sim's RIDE_H); a deck's underside is 0.5 m over it.
    expect(box.max.y).toBeLessThan(0.25);
    expect(box.min.z).toBeGreaterThan(-1.1);                // the boat runs from -1.1 (stern) to 1.2 (bow)
    expect(box.max.z).toBeLessThan(1.2);
  });
});

describe('AgentModel sitting and crouching (Task 7.2)', () => {
  const extent = (m: AgentModel): THREE.Box3 => {
    const box = new THREE.Box3();
    m.root.updateMatrixWorld(true);
    m.root.traverseVisible((o) => { if (o instanceof THREE.Mesh) box.union(new THREE.Box3().setFromObject(o)); });
    return box;
  };

  it('sits on the ground with its legs out in front, and crouches (hiding) well below its standing height with its feet on the ground', () => {
    const m = new AgentModel('agent-1', 'red', false);
    m.pose('idle', 0.1);
    const stand = extent(m);
    m.pose('sit', 0.1);
    m.settle();                                            // Task 5.4: past the cross-fade
    const sit = extent(m);
    expect(sit.min.y).toBeGreaterThan(-0.12);              // it sits on the ground, not in it
    expect(sit.max.z).toBeGreaterThan(0.7);                // legs out in front
    expect(sit.max.y).toBeLessThan(stand.max.y - 0.5);
    m.pose('crouch', 0.1);
    m.settle();
    const crouch = extent(m);
    expect(crouch.max.y).toBeLessThan(stand.max.y - 0.25);
    expect(crouch.max.y).toBeGreaterThan(1.0);
    expect(Math.abs(crouch.min.y)).toBeLessThan(0.1);      // its feet stay on the ground
    m.pose('idle', 0.1);
    m.settle();
    expect(extent(m).max.y).toBeCloseTo(stand.max.y, 5);
  });
});

describe('AgentModel holding hands and a kiss (Task 7.7, Ruling HH)', () => {
  const groups = (m: AgentModel): number[] => {
    const out: number[] = [];
    m.root.traverse((o) => { if (o instanceof THREE.Group) out.push(o.rotation.x, o.rotation.z, o.position.y); });
    return out;
  };

  it('holding hands reaches one hand out, and a kiss leans in a little: simple poses, still with reduced motion', () => {
    for (const reduced of [false, true]) {
      const standing = new AgentModel('agent-1', 'red', reduced);
      standing.pose('idle', 0.1);
      for (const kind of ['hold_hands', 'kiss'] as const) {
        const m = new AgentModel('agent-1', 'red', reduced);
        if (kind === 'hold_hands') m.setHolding(true);             // the sim's hold drives it (Task 8.0c, Ruling IT)
        else m.gesture(kind);
        m.pose('idle', 0.1);
        const first = groups(m);
        expect(first, kind).not.toEqual(groups(standing));
        m.pose('idle', 0.4);
        if (reduced) expect(groups(m), kind).toEqual(first);
      }
    }
  });

  it('a gesture kind it does not know never breaks the view: the body just stands', () => {
    const m = new AgentModel('agent-1', 'red', false);
    const standing = new AgentModel('agent-1', 'red', false);
    standing.pose('idle', 0.1);
    m.gesture('juggle' as never);
    expect(() => m.pose('idle', 0.1)).not.toThrow();
    expect(groups(m)).toEqual(groups(standing));
  });
});

// ---------- Task 8.0c: looks, and every pose kept (Rulings FA, IT) ----------

const visibleBox = (m: AgentModel): THREE.Box3 => {
  const box = new THREE.Box3();
  m.root.updateMatrixWorld(true);
  m.root.traverseVisible((o) => { if (o instanceof THREE.Mesh) box.union(new THREE.Box3().setFromObject(o)); });
  return box;
};
const look = (slot: number, change: Partial<Appearance> = {}): Appearance => ({ ...defaultAppearance(slot), ...change });
const has = (parts: string[], prefix: string): boolean => parts.some((p) => p === prefix || p.startsWith(`${prefix}.`));

describe('AgentModel wears the chosen look (Task 8.0c)', () => {
  it('builds the hair style, outfit and accessory it is given, and nothing of the others', () => {
    for (const hair of HAIR_STYLES) {
      const parts = new AgentModel('agent-1', 'red', false, look(0, { hair })).partNames();
      for (const other of HAIR_STYLES) expect(has(parts, `hair.${other}`), `${hair}: ${other}`).toBe(other === hair && hair !== 'none');
    }
    for (const outfit of OUTFITS) {
      const parts = new AgentModel('agent-1', 'red', false, look(0, { outfit })).partNames();
      for (const other of OUTFITS) expect(has(parts, `outfit.${other}`), `${outfit}: ${other}`).toBe(other === outfit);
    }
    for (const accessory of ACCESSORIES) {
      const parts = new AgentModel('agent-1', 'red', false, look(0, { accessory })).partNames();
      for (const other of ACCESSORIES) expect(has(parts, `accessory.${other}`), `${accessory}: ${other}`).toBe(other === accessory && accessory !== 'none');
    }
  });

  it('draws the face, hands and hair in 0.125 m detail blocks', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0, { hair: 'long' }));
    const parts = m.partNames();
    for (const p of ['eye.left', 'eye.right', 'brow.left', 'brow.right', 'mouth', 'hand.left', 'hand.right']) expect(parts, p).toContain(p);
    const sizes = m.partSizes();
    for (const p of ['eye.left', 'mouth', 'hand.left', 'hair.long.fringe']) expect(Math.min(...sizes[p]), p).toBeLessThanOrEqual(0.13);
  });

  it("wears the agent's colour as a chest badge, rimmed, whatever the outfit colour", () => {
    for (const colour of ['red', 'blue', 'green', 'yellow', 'purple'] as const) {
      for (const outfitColour of [0, 5, 8]) {
        const m = new AgentModel('agent-1', colour, false, look(0, { outfitColour }));
        expect(m.partColour('badge'), `${colour} in ${outfitColour}`).toBe(AGENT_COLOURS[colour]);
        expect(m.partNames()).toContain('badge.rim');
        expect(m.partColour('badge.rim')).not.toBe(AGENT_COLOURS[colour]);
      }
    }
  });

  it('sets the badge off on an outfit of its own colour: a light ring round the colour, inside the dark rim (Ruling JY)', () => {
    const lum = (hex: number): number => {
      const lin = (c: number): number => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * lin((hex >> 16) & 255) + 0.7152 * lin((hex >> 8) & 255) + 0.0722 * lin(hex & 255);
    };
    const contrast = (a: number, b: number): number => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    (['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'teal', 'brown', 'grey'] as const).forEach((colour, slot) => {
      const m = new AgentModel('agent-1', colour, false, defaultAppearance(slot));          // each default wears its own colour
      const [badge, ring, rim] = [m.partColour('badge')!, m.partColour('badge.ring')!, m.partColour('badge.rim')!];
      expect(ring, colour).not.toBeNull();
      expect(lum(ring), colour).toBeGreaterThan(lum(badge));                  // lighter than any agent colour
      expect(contrast(ring, rim), colour).toBeGreaterThanOrEqual(3);           // and the two rings stand apart
      const sizes = m.partSizes();
      expect(sizes['badge.ring'][0]).toBeGreaterThan(sizes.badge[0]);
      expect(sizes['badge.rim'][0]).toBeGreaterThan(sizes['badge.ring'][0]);
    });
  });

  it('the ten default looks are dressed in their own agent colours', () => {
    (['red', 'blue', 'green', 'yellow', 'purple', 'orange', 'pink', 'teal', 'brown', 'grey'] as const).forEach((colour, slot) => {
      expect(OUTFIT_PALETTE[defaultAppearance(slot).outfitColour].hex, colour).toBe(AGENT_COLOURS[colour]);
    });
  });

  it('is about 7.5, 8 or 8.5 blocks tall, and slim, regular or broad across the shoulders', () => {
    const tall = (height: Appearance['height']): number => {
      const m = new AgentModel('agent-1', 'red', false, look(0, { height, accessory: 'none', hair: 'short' }));
      m.pose('idle', 0.1);
      return visibleBox(m).max.y;
    };
    const [s, m, t] = [tall('shorter'), tall('medium'), tall('taller')];
    expect(m).toBeGreaterThan(1.8);
    expect(m).toBeLessThan(2.05);
    expect(s / m).toBeCloseTo(7.5 / 8, 2);
    expect(t / m).toBeCloseTo(8.5 / 8, 2);
    const wide = (build: Appearance['build']): number => {
      const x = new AgentModel('agent-1', 'red', false, look(0, { build }));
      x.pose('idle', 0.1);
      const b = visibleBox(x);
      return b.max.x - b.min.x;
    };
    expect(wide('slim')).toBeLessThan(wide('regular'));
    expect(wide('regular')).toBeLessThan(wide('broad'));
  });

  it('with no look given, wears its slot default (an old run, the replay)', () => {
    expect(new AgentModel('agent-4', 'yellow', false).partNames()).toEqual(new AgentModel('agent-4', 'yellow', false, defaultAppearance(3)).partNames());
  });

  it('an odd saved look never breaks the view: each odd field reads as the slot default', () => {
    const odd = { ...defaultAppearance(0), hair: 'mohawk', skin: 99 } as unknown as Appearance;
    expect(() => new AgentModel('agent-1', 'red', false, odd)).not.toThrow();
    expect(new AgentModel('agent-1', 'red', false, odd).partNames()).toEqual(new AgentModel('agent-1', 'red', false, defaultAppearance(0)).partNames());
  });
});

/** Every pose the island draws today (Ruling IT), with the gestures played over standing, and holding hands. */
const BODY_POSES: BodyPose[] = ['idle', 'walk', 'run', 'swim', 'soak', 'sit', 'crouch', 'duck', 'climb', 'jump', 'carry', 'sleep', 'dead', 'climb_down', ...WORK_KINDS];
const GESTURES = ['wave', 'hug', 'high_five', 'dance', 'bow', 'clap', 'laugh', 'cry', 'kiss'] as const;
const IN_WATER = new Set<BodyPose>(['swim', 'soak']);
const LYING = new Set<BodyPose>(['sleep', 'dead', 'duck']);

describe('AgentModel keeps every pose with every part (Ruling IT, the parts hook)', () => {
  /** Looks that put something everywhere: every hair style, outfit and accessory once, tall and short. */
  const LOOKS: Appearance[] = HAIR_STYLES.map((hair, i) => look(i % 5, {
    hair, outfit: OUTFITS[i % OUTFITS.length], accessory: ACCESSORIES[i % ACCESSORIES.length], height: (['shorter', 'medium', 'taller'] as const)[i % 3],
  }));

  // Many looks in every pose: 5.3 s in a busy full suite (housekeeping part 2), so 30 s.
  it('each pose shows every part, but the legs under water and anything on the head while lying down', () => {
    for (const a of LOOKS) {
      const all = new AgentModel('agent-1', 'red', false, a);
      all.pose('idle', 0.1);
      const standing = all.partNames();
      expect(standing.length).toBeGreaterThan(15);
      for (const pose of BODY_POSES) {
        const m = new AgentModel('agent-1', 'red', false, a);
        m.pose(pose, 0.1);
        m.pose(pose, 0.3);
        // Under water: the legs, their shoes, and a dress's or robe's skirt, which hangs in two halves from the legs.
        const expected = standing.filter((p) => !(IN_WATER.has(pose) && /^(leg|shoe)\.|\.skirt\./.test(p))
          && !(LYING.has(pose) && /^accessory\.(hat|cap)/.test(p)));
        expect(m.partNames(), `${describeLooks(a)}: ${pose}`).toEqual(expected);
      }
      for (const g of GESTURES) {
        const m = new AgentModel('agent-1', 'red', false, a);
        m.gesture(g);
        m.pose('idle', 0.1);
        expect(m.partNames(), g).toEqual(standing);
      }
      const held = new AgentModel('agent-1', 'red', false, a);
      held.setHolding(true);
      held.pose('idle', 0.1);
      expect(held.partNames(), 'holding hands').toEqual(standing);
    }
  }, 30_000);

  it('every gesture, holding hands and every pose but standing moves the body away from standing', () => {
    const groups = (m: AgentModel): number[] => {
      const out: number[] = [];
      m.root.traverse((o) => { if (o instanceof THREE.Group) out.push(o.rotation.x, o.rotation.z, o.position.y, o.position.z); });
      return out;
    };
    const standing = new AgentModel('agent-1', 'red', true, look(0));
    standing.pose('idle', 0.1);
    for (const pose of BODY_POSES.filter((p) => p !== 'idle')) {
      const m = new AgentModel('agent-1', 'red', true, look(0));
      m.pose(pose, 0.2);
      expect(groups(m), pose).not.toEqual(groups(standing));
    }
    for (const g of GESTURES) {
      const m = new AgentModel('agent-1', 'red', true, look(0));
      m.gesture(g);
      m.pose('idle', 0.1);
      expect(groups(m), g).not.toEqual(groups(standing));
    }
  });

  it("the label's height follows the real top of the head in every pose, look and height", () => {
    for (const a of LOOKS) {
      for (const pose of BODY_POSES) {
        const m = new AgentModel('agent-1', 'red', false, a);
        m.pose(pose, 0.1);
        const top = visibleBox(m).max.y;
        expect(m.headTop, `${describeLooks(a)}: ${pose}`).toBeGreaterThanOrEqual(top - 0.02);
        expect(m.headTop, `${describeLooks(a)}: ${pose}`).toBeLessThan(top + 0.3);
      }
    }
  });

  it('a tall agent with a hat and a bun still lies inside its boat and under the decks when it ducks', () => {
    for (const accessory of ['hat', 'cap'] as const) {
      const m = new AgentModel('agent-1', 'red', false, look(0, { height: 'taller', hair: 'bun', accessory }));
      m.pose('duck', 0.1);
      const box = visibleBox(m);
      expect(box.max.y).toBeLessThan(0.25);
      expect(box.min.z).toBeGreaterThan(-1.1);
      expect(box.max.z).toBeLessThan(1.2);
    }
  });

  it('a tall agent sits on the ground and in a boat without going through the floor, and soaks with its head above the water', () => {
    const m = new AgentModel('agent-1', 'red', false, look(1, { height: 'taller', hair: 'ponytail', outfit: 'robe' }));
    m.pose('sit', 0.1);
    expect(visibleBox(m).min.y).toBeGreaterThan(-0.12);
    m.pose('soak', 0.1);
    const soak = visibleBox(m);
    expect(soak.min.y).toBeGreaterThan(-0.5);
    expect(soak.max.y).toBeGreaterThan(0.4);
  });
});

describe('AgentModel walk and run bob (Task 8.0c; review minors 3 and 9)', () => {
  const heights = (reduced: boolean, anim: BodyPose): number[] => {
    const m = new AgentModel('agent-1', 'red', reduced, look(0));
    const body = m.root.children[0];
    return Array.from({ length: 12 }, () => { m.pose(anim, 0.05); return body.position.y; });
  };

  it('bobs a little while walking or running, and not at all with reduced motion', () => {
    for (const anim of ['walk', 'run'] as const) {
      expect(Math.max(...heights(false, anim)), anim).toBeGreaterThan(0.01);
      expect(Math.max(...heights(false, anim)), anim).toBeLessThan(0.05);
      expect(heights(true, anim), anim).toEqual(Array(12).fill(0));
    }
  });

  it("holds its hands out at a height that follows its own height, for a shot of fire", () => {
    const hands = (height: Appearance['height']): number => new AgentModel('agent-1', 'red', false, look(0, { height })).handsUp;
    expect(hands('medium')).toBeCloseTo(1.1, 5);
    expect(hands('shorter') / hands('medium')).toBeCloseTo(7.5 / 8, 5);
    expect(hands('taller') / hands('medium')).toBeCloseTo(8.5 / 8, 5);
  });
});

describe('AgentModel holding hands ends from the sim side (Task 7.7 note, Ruling IT)', () => {
  const groups = (m: AgentModel): number[] => {
    const out: number[] = [];
    m.root.traverse((o) => { if (o instanceof THREE.Group) out.push(o.rotation.x, o.rotation.z, o.position.y); });
    return out;
  };
  /** The arms' joints: what holding hands moves (Task 5.4: a standing body also breathes, so the body's height is left out). */
  const arms = (m: AgentModel): number[] => { const j = m.joints(); return [j.armL, j.armR, j.armLz, j.armRz]; };

  it('holds the pose for as long as the sim says the two hold hands, however long, and stands again when it says they let go', () => {
    const standing = new AgentModel('agent-1', 'red', false, look(0));
    standing.pose('idle', 0.1);
    const m = new AgentModel('agent-1', 'red', false, look(0));
    m.setHolding(true);
    m.pose('idle', 0.1);
    const held = arms(m);
    expect(held).not.toEqual(arms(standing));
    for (let i = 0; i < 12; i++) m.pose('idle', 10);                          // 120 s of real time: the island may run slowly
    expect(arms(m)).toEqual(held);
    m.setHolding(false);
    m.pose('idle', 0.1);
    m.settle();                                                               // Task 5.4: past the cross-fade
    expect(arms(m)).toEqual(arms(standing));
  });

  it("a hold_hands feed gesture alone starts no pose: only the sim's hold does, so a let-go is never missed", () => {
    const standing = new AgentModel('agent-1', 'red', false, look(0));
    standing.pose('idle', 0.1);
    const m = new AgentModel('agent-1', 'red', false, look(0));
    m.gesture('hold_hands');
    m.pose('idle', 0.1);
    expect(groups(m)).toEqual(groups(standing));
  });

  it('a body drawn walking while the hold is still on shows the walk, then the hold again once it stands', () => {
    const m = new AgentModel('agent-1', 'red', true, look(0));
    m.setHolding(true);
    m.pose('idle', 0.1);
    const held = groups(m);
    m.pose('walk', 0.1);
    expect(groups(m)).not.toEqual(held);
    m.pose('idle', 0.1);
    expect(groups(m)).toEqual(held);
  });
});

// ---------- faces (spec §14.3, Task 8.0d, Rulings FC, IW) ----------

describe('AgentModel faces: the 17 expressions, an easing change and blinking (Task 8.0d)', () => {
  const FACE = /^(eye|brow|mouth|cheek|tear|sweat|lid|bag|heart|white)\b/;      // white: the eyes' whites (Task 8.1)
  /** The visible face meshes and their parts. */
  const faceMeshes = (m: AgentModel): THREE.Mesh[] => {
    const out: THREE.Mesh[] = [];
    m.root.updateMatrixWorld(true);
    m.root.traverseVisible((o) => { if (o instanceof THREE.Mesh && (o.userData.parts as string[]).some((p) => FACE.test(p))) out.push(o); });
    return out;
  };
  const eyeScale = (m: AgentModel): number => Math.min(...faceMeshes(m).filter((o) => (o.userData.parts as string[]).some((p) => p.startsWith('eye.'))).map((o) => o.scale.y));
  const facePartNames = (m: AgentModel): string[] => m.partNames().filter((p) => FACE.test(p));

  it('starts neutral, with the face Task 8.0c drew: two eyes, two brows and a mouth', () => {
    const m = new AgentModel('agent-1', 'red', true, look(0));
    expect(m.face()).toEqual({ expression: 'neutral', shown: 'neutral', blinks: 0 });
    // Task 8.1 adds the whites behind the open eyes (so the eyes read on the darkest skin); the face is otherwise 8.0c's.
    expect(facePartNames(m).sort()).toEqual(['brow.left', 'brow.right', 'eye.left', 'eye.right', 'mouth', 'white.left', 'white.right']);
    const sizes = m.partSizes();
    expect(sizes['eye.left']).toEqual([0.08, 0.125, 0.02]);
    expect(sizes['brow.left']).toEqual([0.125, 0.03, 0.02]);
    expect(sizes.mouth).toEqual([0.125, 0.03, 0.02]);
  });

  it('draws each of the 17 faces, each different, and only that one', () => {
    const drawn = new Map<Expression, string>();
    for (const e of EXPRESSIONS) {
      const m = new AgentModel('agent-1', 'red', true, look(0));
      m.setExpression(e);
      m.pose('idle', 0.016);
      expect(m.face().shown, e).toBe(e);
      const meshes = faceMeshes(m);
      expect(meshes.length, e).toBeGreaterThan(0);
      // What is drawn: each face mesh's parts, colour and place, so two faces never look the same.
      drawn.set(e, JSON.stringify(meshes.map((o) => [o.userData.parts, (o.material as THREE.MeshLambertMaterial).color.getHex(), o.position.toArray()]))
        + (e === 'sick' ? String(m.partColour('head')) : ''));
    }
    expect(new Set(drawn.values()).size).toBe(17);
  });

  it('every face is made of small detail blocks on the front of the head, so nothing sticks out of it', () => {
    for (const e of EXPRESSIONS) {
      const m = new AgentModel('agent-1', 'red', true, look(0));
      m.setExpression(e);
      m.pose('idle', 0.016);
      m.root.updateMatrixWorld(true);
      const head = new THREE.Box3();
      m.root.traverse((o) => { if (o instanceof THREE.Mesh && (o.userData.parts as string[]).includes('head')) head.setFromObject(o); });
      for (const o of faceMeshes(m)) {
        const b = new THREE.Box3().setFromObject(o);
        expect(b.min.x, e).toBeGreaterThanOrEqual(head.min.x - 1e-6);
        expect(b.max.x, e).toBeLessThanOrEqual(head.max.x + 1e-6);
        expect(b.min.y, e).toBeGreaterThanOrEqual(head.min.y - 1e-6);
        expect(b.max.y, e).toBeLessThanOrEqual(head.max.y + 1e-6);
        expect(b.max.z, e).toBeLessThanOrEqual(head.max.z + 0.03);
      }
      for (const [name, size] of Object.entries(m.partSizes())) {
        if (FACE.test(name)) expect(Math.max(size[0], size[1]), `${e}: ${name}`).toBeLessThanOrEqual(0.2);
      }
    }
  });

  it('changes face with a short ease (under a third of a second), and at once with reduced motion', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    m.pose('idle', 0.016);
    m.setExpression('happy');
    m.pose('idle', 0.03);
    expect(m.face()).toMatchObject({ expression: 'happy', shown: 'neutral' });   // the old face is closing
    expect(Math.min(...faceMeshes(m).map((o) => o.scale.y))).toBeLessThan(1);
    for (let i = 0; i < 20; i++) m.pose('idle', 0.016);
    expect(m.face().shown).toBe('happy');
    expect(Math.min(...faceMeshes(m).map((o) => o.scale.y))).toBe(1);
    const still = new AgentModel('agent-1', 'red', true, look(0));
    still.setExpression('angry');
    still.pose('idle', 0.016);
    expect(still.face().shown).toBe('angry');
    expect(Math.min(...faceMeshes(still).map((o) => o.scale.y))).toBe(1);
  });

  it('a change that comes while the face is still changing goes straight to the newest face', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    m.setExpression('happy');
    m.pose('idle', 0.05);
    m.setExpression('sad');
    for (let i = 0; i < 30; i++) m.pose('idle', 0.016);
    expect(m.face().shown).toBe('sad');
  });

  it('blinks now and then with motion, staggered by agent; never with reduced motion', () => {
    const run = (m: AgentModel, seconds: number): { lowest: number; firstBlink: number | null } => {
      let lowest = 1, firstBlink: number | null = null;
      for (let t = 0; t < seconds; t += 0.016) {
        m.pose('idle', 0.016);
        lowest = Math.min(lowest, eyeScale(m));
        if (firstBlink === null && m.face().blinks > 0) firstBlink = t;
      }
      return { lowest, firstBlink };
    };
    const red = new AgentModel('agent-1', 'red', false, look(0));
    const r = run(red, 20);
    expect(red.face().blinks).toBeGreaterThanOrEqual(3);
    expect(r.lowest).toBeLessThan(0.3);
    const blue = new AgentModel('agent-2', 'blue', false, look(1));
    expect(run(blue, 20).firstBlink).not.toBe(r.firstBlink);
    const still = new AgentModel('agent-1', 'red', true, look(0));
    const s = run(still, 20);
    expect(still.face().blinks).toBe(0);
    expect(s.lowest).toBe(1);
  });

  it('faces whose eyes are shut or not plain eyes never blink: asleep, dead, dizzy, in love', () => {
    for (const e of ['asleep', 'dead', 'dizzy', 'in_love'] as const) {
      const m = new AgentModel('agent-1', 'red', false, look(0));
      m.setExpression(e);
      for (let t = 0; t < 20; t += 0.016) m.pose(e === 'asleep' ? 'sleep' : e === 'dead' ? 'dead' : 'idle', 0.016);
      expect(m.face().blinks, e).toBe(0);
    }
  });

  it('sick tints the head green, and the skin comes back after; dead shows its face greyed, eyes shut', () => {
    const m = new AgentModel('agent-1', 'red', true, look(0));
    const skin = m.partColour('head')!;
    m.setExpression('sick');
    m.pose('idle', 0.016);
    const sick = new THREE.Color(m.partColour('head')!);
    const plain = new THREE.Color(skin);
    expect(sick.g - Math.max(sick.r, sick.b)).toBeGreaterThan(plain.g - Math.max(plain.r, plain.b));
    m.setExpression('neutral');
    m.pose('idle', 0.016);
    expect(m.partColour('head')).toBe(skin);
    // Sick while lying dead (greyed): the tint waits for the colour to come back, and comes back with it.
    m.setExpression('dead');
    m.pose('dead', 0.016);
    expect(m.partColour('head')).toBe(0x8d8f94);
    expect(facePartNames(m)).toContain('eye.left');
    m.setExpression('sick');
    m.pose('dead', 0.016);
    expect(m.partColour('head')).toBe(0x8d8f94);
    m.pose('idle', 0.016);
    expect(m.partColour('head')).toBe(sick.getHex());
  });

  it('keeps every pose\'s parts with any face: the face changes only the face', () => {
    for (const e of ['happy', 'asleep', 'sick', 'in_love'] as const) {
      const standing = new AgentModel('agent-1', 'red', true, look(0));
      standing.setExpression(e);
      standing.pose('idle', 0.016);
      const body = standing.partNames().filter((p) => !FACE.test(p));
      const neutral = new AgentModel('agent-1', 'red', true, look(0));
      neutral.pose('idle', 0.016);
      expect(body, e).toEqual(neutral.partNames().filter((p) => !FACE.test(p)));
    }
  });
});

// ---------- eyes on every look (Task 8.1, the deferred minor from Task 8.0d) ----------

describe('AgentModel eyes read on every look (Task 8.1)', () => {
  /** WCAG's contrast ratio between two sRGB colours. */
  const contrast = (a: number, b: number): number => {
    const lum = (hex: number): number => {
      const c = [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255].map((v) => {
        const s = v / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  };
  const withLook = (skin: number, accessory: Appearance['accessory'] = 'none'): AgentModel =>
    new AgentModel('agent-1', 'red', true, { ...defaultAppearance(0), skin, accessory });

  it('every open eye sits on a white a little bigger than it, which stands out from the darkest skin', () => {
    const m = withLook(5);
    const sizes = m.partSizes();
    for (const side of ['left', 'right']) {
      const eye = sizes[`eye.${side}`], white = sizes[`white.${side}`];
      expect(white, side).toBeDefined();
      expect(white[0]).toBeGreaterThan(eye[0]);
      expect(white[1]).toBeGreaterThan(eye[1]);
    }
    const white = m.partColour('white.left')!, eye = m.partColour('eye.left')!, darkest = m.partColour('head')!;
    expect(contrast(white, darkest)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(white, eye)).toBeGreaterThanOrEqual(4.5);
  });

  it('shut eyes (asleep, dead, calm) are lines with no white behind them', () => {
    for (const e of ['asleep', 'dead', 'calm'] as const) {
      const m = withLook(5);
      m.setExpression(e);
      m.pose('idle', 0.016);
      expect(Object.keys(m.partSizes()).filter((p) => p.startsWith('white.')), e).toEqual([]);
    }
  });

  it('glasses are drawn in a lighter colour than the eyes, so the eyes inside them still show', () => {
    const m = withLook(1, 'glasses');
    const frame = m.partColour('accessory.glasses.top.left')!;
    expect(contrast(frame, m.partColour('eye.left')!)).toBeGreaterThanOrEqual(3);
  });
});

describe('AgentModel holds things in its hands (Task 8.1)', () => {
  it('draws the newest thing in its right hand and the one before in its left, small, and lets them go', () => {
    const m = new AgentModel('agent-1', 'red', true, defaultAppearance(0));
    m.setHeld(['shell']);
    expect(m.partNames().filter((p) => p.startsWith('held.'))).toEqual(['held.right']);
    m.setHeld(['shell', 'ball', 'fish']);
    expect(m.partNames().filter((p) => p.startsWith('held.')).sort()).toEqual(['held.left', 'held.right']);
    m.root.updateMatrixWorld(true);
    m.root.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || !(o.userData.parts as string[])[0]?.startsWith('held.')) return;
      const size = new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
      expect(Math.max(size.x, size.y, size.z)).toBeLessThanOrEqual(0.31);
    });
    m.pose('dead', 0.016);
    expect(m.partNames().filter((p) => p.startsWith('held.'))).toEqual([]);   // nothing shows while it lies dead
    m.pose('idle', 0.016);
    m.setHeld([]);
    expect(m.partNames().filter((p) => p.startsWith('held.'))).toEqual([]);
  });
});

describe('AgentModel shut eyes on a dark skin (Task 8.1)', () => {
  it('sets each shut eye on a lighter lid on the two darkest skins, so the line still reads, and on no other skin', () => {
    for (const skin of [0, 1, 2, 3, 4, 5]) {
      const m = new AgentModel('agent-1', 'red', true, { ...defaultAppearance(0), skin });
      m.setExpression('asleep');
      m.pose('idle', 0.016);
      const lids = Object.keys(m.partSizes()).filter((p) => p.startsWith('lid.'));
      expect(lids.sort(), `skin ${skin}`).toEqual(skin >= 4 ? ['lid.left', 'lid.right'] : []);
      if (skin >= 4) {
        // What the lid is for (fix round 1, review minor 3): the shut eye's dark line reads on it, at 3:1 or more.
        const lum = (hex: number): number => {
          const lin = (c: number): number => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
          return 0.2126 * lin((hex >> 16) & 255) + 0.7152 * lin((hex >> 8) & 255) + 0.0722 * lin(hex & 255);
        };
        const [lid, eye] = [lum(m.partColour('lid.left')!), lum(m.partColour('eye.left')!)];
        expect((Math.max(lid, eye) + 0.05) / (Math.min(lid, eye) + 0.05), `skin ${skin}`).toBeGreaterThanOrEqual(3);
        expect(m.partColour('lid.left')).not.toBe(m.partColour('head'));
      }
    }
  });
});

describe('AgentModel drawn from a frame act (Task 5.2)', () => {
  /** Every group's rotation and height, in tree order: the whole pose. */
  const rot = (m: AgentModel, pose: BodyPose): number[] => {
    m.pose(pose, 0.1);
    const out: number[] = [];
    m.root.traverse((o) => { if (o instanceof THREE.Group) out.push(o.rotation.x, o.rotation.z, o.position.y); });
    return out;
  };

  it('draws a work kind in its own motion, no longer standing (Task 5.6)', () => {
    for (const kind of WORK_KINDS) {
      expect(rot(new AgentModel('agent-1', 'red', true), kind), kind).not.toEqual(rot(new AgentModel('agent-1', 'red', true), 'idle'));
    }
  });

  it('draws knocked lying on its back, arms out 0.3, and not greyed', () => {
    const m = new AgentModel('agent-1', 'red', false);
    const idleColours = m.partColour('badge');
    const flat = rot(m, 'knocked');
    expect(flat).toContain(-Math.PI / 2);                // the body lies on its back
    expect(flat).toContain(-0.3);                        // the arms spread out 0.3 (the left one's z)
    expect(m.partColour('badge')).toBe(idleColours);
    const dead = new AgentModel('agent-1', 'red', false);
    dead.pose('dead', 0.1);
    expect(dead.partColour('badge')).not.toBe(idleColours);
  });
});

// ---------- Task 5.4: smooth poses, steps by distance, breathing, leans, climbing down ----------

describe('AgentModel moves smoothly (Task 5.4)', () => {
  it('fades from sitting to standing over 0.2 s, with no pop', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    m.pose('sit', 0.1);
    expect(m.joints().legL).toBeCloseTo(-Math.PI / 2, 9);              // the first pose is drawn at once
    m.pose('idle', 1 / 60);
    const legs = m.joints().legL;
    expect(legs).toBeGreaterThan(-Math.PI / 2);
    expect(legs).toBeLessThan(0);
    for (let t = 0; t < 0.2; t += 1 / 60) m.pose('idle', 1 / 60);
    expect(m.joints().legL).toBe(0);
    expect(m.joints().bodyY).toBeCloseTo(0, 3);                        // standing again (a breath is millimetres)
  });

  it('under reduced motion it snaps to the target pose', () => {
    const m = new AgentModel('agent-1', 'red', true, look(0));
    m.pose('sit', 0.1);
    m.pose('idle', 1 / 60);
    expect(m.joints()).toEqual(basePose('idle', 0, 1, true));
    const fresh = new AgentModel('agent-1', 'red', true, look(0));
    fresh.pose('idle', 1 / 60);
    expect(visibleBox(m)).toEqual(visibleBox(fresh));
  });

  it('settle draws the live pose at once', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    m.pose('idle', 0.1);
    m.pose('crouch', 1 / 60);
    expect(m.joints().legL).not.toBeCloseTo(-0.96, 3);
    m.settle();
    expect(m.joints().legL).toBeCloseTo(basePose('crouch', 0, 1, false).legL, 9);
  });

  it('climbing down crouches with its legs reaching down', () => {
    const a = basePose('climb_down', Math.PI / 2, 1, false), b = basePose('climb_down', (3 * Math.PI) / 2, 1, false);
    expect(a.bodyY).toBeLessThan(-0.15);
    expect(b.bodyY).toBeLessThan(-0.15);
    expect(a.legL).toBeGreaterThan(a.legR);                            // the legs take turns reaching down
    expect(b.legL).toBeLessThan(b.legR);
    expect(Math.max(a.legL, a.legR)).toBeGreaterThan(-0.15);           // one nearly straight down, below the crouched hips
    expect(a.armL * a.armR).toBeLessThan(0);                           // one hand back on the edge, one forward
    expect(basePose('climb_down', 0, 1, false)).not.toEqual(basePose('climb', 0, 1, false));
  });

  it('steps by the distance walked: no distance, no step; full speed swings as today', () => {
    const m = new AgentModel('agent-1', 'red', true, look(0));
    m.pose('walk', 1 / 60, { metres: 0, turnRate: 0 });
    const still = m.joints().legL;
    for (let i = 0; i < 30; i++) m.pose('walk', 1 / 60, { metres: 0, turnRate: 0 });
    expect(m.joints().legL).toBe(still);
    const walker = new AgentModel('agent-1', 'red', true, look(0));
    for (let i = 0; i < 60; i++) walker.pose('walk', 1 / 60, { metres: 1.4 / 60, turnRate: 0 });
    expect(walker.joints().legL).toBeCloseTo(basePose('walk', (1.4 * 2 * Math.PI) / 1.17, 1, true).legL, 6);
    const old = new AgentModel('agent-1', 'red', true, look(0));              // no motion given: steps at full speed, as today
    for (let i = 0; i < 60; i++) old.pose('walk', 1 / 60);
    expect(old.joints().legL).toBeCloseTo(walker.joints().legL, 2);
  });

  it('standing, it breathes and now and then looks round; it leans into a turn while walking; under reduced motion it does neither', () => {
    const watch = (reduced: boolean): { breath: number; look: number } => {
      const m = new AgentModel('agent-1', 'red', reduced, look(0));
      const ys: number[] = [], yaws: number[] = [];
      for (let t = 0; t < 26; t += 1 / 30) { m.pose('idle', 1 / 30); ys.push(m.joints().bodyY); yaws.push(Math.abs(m.joints().headYaw)); }
      return { breath: Math.max(...ys) - Math.min(...ys), look: Math.max(...yaws) };
    };
    const live = watch(false);
    expect(live.breath).toBeGreaterThan(0.004);                       // about 6 mm
    expect(live.breath).toBeLessThan(0.007);
    expect(live.look).toBeCloseTo(0.35, 2);
    expect(watch(true)).toEqual({ breath: 0, look: 0 });
    const lean = (reduced: boolean, turnRate: number): number => {
      const m = new AgentModel('agent-1', 'red', reduced, look(0));
      for (let i = 0; i < 40; i++) m.pose('walk', 1 / 60, { metres: 1.4 / 60, turnRate });
      return m.joints().roll;
    };
    expect(lean(false, 1)).toBeCloseTo(-0.05, 2);                     // turning left leans left, into the turn
    expect(lean(false, -100)).toBeCloseTo(0.12, 2);
    expect(lean(true, 1)).toBe(0);
    const still = new AgentModel('agent-1', 'red', false, look(0));
    for (let i = 0; i < 40; i++) still.pose('idle', 1 / 60, { metres: 0, turnRate: 2 });
    expect(still.joints().roll).toBe(0);                              // turning on the spot: no lean
  });

  it('leans towards the middle of its turn, seen on the island', () => {
    // Walking south (bearing 180, root turned as the island turns it) and turning right, clockwise seen from above: its
    // bearing grows, so the root's rotation falls (turnRate < 0), and the middle of the turn is to the west (−x).
    const m = new AgentModel('agent-1', 'red', false, look(0));
    m.root.rotation.y = Math.PI - Math.PI;
    for (let i = 0; i < 60; i++) m.pose('walk', 1 / 60, { metres: 0, turnRate: -3 });
    m.root.updateMatrixWorld(true);
    let head = new THREE.Vector3();
    m.root.traverse((o) => { if (o instanceof THREE.Mesh && (o.userData.parts as string[]).includes('head')) head = o.getWorldPosition(new THREE.Vector3()); });
    expect(head.x).toBeLessThan(-0.1);
  });

  it('a crouch before a jump sinks the body smoothly and keeps its feet on the ground, with no flick of the legs; none under reduced motion', () => {
    const at = (dip: number): { box: THREE.Box3; legs: number } => {
      const m = new AgentModel('agent-1', 'red', false, look(0));
      m.pose('idle', 0.1, { metres: 0, turnRate: 0, dip });
      return { box: visibleBox(m), legs: m.joints().legL };
    };
    const stand = at(0), peak = at(0.08), start = at(0.001);
    expect(peak.box.max.y).toBeLessThan(stand.box.max.y - 0.05);     // 8 cm down, leaning a little forward
    expect(Math.abs(peak.box.min.y)).toBeLessThan(0.02);            // its feet stay on the ground
    // Fix round 1 (review minor 1): it grows from nothing, so a dip just starting barely moves the body, and the legs never flick.
    expect(Math.abs(start.box.max.y - stand.box.max.y)).toBeLessThan(0.003);
    expect(peak.legs).toBe(stand.legs);
    expect(start.legs).toBe(stand.legs);
    const still = new AgentModel('agent-1', 'red', true, look(0));
    still.pose('idle', 1 / 60, { metres: 0, turnRate: 0, dip: 0.08 });
    expect(still.joints().bodyY).toBe(0);
  });
});

describe('ZombieModel steps by distance (Task 5.4)', () => {
  it('a zombie that has not moved does not step; twice as far, twice the step', () => {
    const z = new ZombieModel('zombie#1', false);
    z.pose(true, 0.1, 0);
    const a = snapshot(z);
    z.pose(true, 0.1, 0);
    expect(snapshot(z)).toEqual(a);
    const near = new ZombieModel('zombie#1', false), far = new ZombieModel('zombie#1', false);
    near.pose(true, 0.1, 0.1);
    far.pose(true, 0.05, 0.05);
    far.pose(true, 0.05, 0.05);
    expect(snapshot(far)).toEqual(snapshot(near));                    // the same distance, the same step, whatever the time
  });
});

// ---------- Task 5.6: a motion for every job, the tool in the hand, the fishing line ----------

describe('AgentModel at work (Task 5.6)', () => {
  /** The meshes drawn in its hands now: which hand, and the kind. */
  const inHands = (m: AgentModel): Record<string, string> => {
    const out: Record<string, string> = {};
    m.root.traverseVisible((o) => {
      const name = (o.userData.parts as string[] | undefined)?.[0];
      if (o instanceof THREE.Mesh && name?.startsWith('held.')) out[name.slice(5)] = o.userData.kind as string;
    });
    return out;
  };
  /** Where a named part is drawn, as a world box (null when it isn't drawn). */
  const boxOf = (m: AgentModel, part: string): THREE.Box3 | null => {
    m.root.updateMatrixWorld(true);
    let box: THREE.Box3 | null = null;
    m.root.traverseVisible((o) => { if (o instanceof THREE.Mesh && (o.userData.parts as string[]).includes(part)) box = new THREE.Box3().setFromObject(o); });
    return box;
  };
  const fishingParts = (m: AgentModel): string[] => m.partNames().filter((p) => p.startsWith('fishing.'));

  it('draws each job as its motion, scaled to its height, and still under reduced motion', () => {
    for (const kind of WORK_KINDS) {
      const m = new AgentModel('agent-1', 'red', false, look(0, { height: 'medium' }));
      m.pose(kind, 0.4);
      const want = workPose(kind, 0.4, false);
      for (const f of ['armL', 'armR', 'legL', 'legR', 'pitch', 'yaw', 'bodyY', 'bodyZ'] as const) expect(m.joints()[f], `${kind} ${f}`).toBeCloseTo(want[f], 9);
      const tall = new AgentModel('agent-1', 'red', true, look(0, { height: 'taller' }));
      tall.pose(kind, 0.4);
      expect(tall.joints().bodyY, kind).toBeCloseTo(workPose(kind, 0, true).bodyY * (8.5 / 8), 9);
      const still = tall.joints();
      tall.pose(kind, 0.9);
      expect(tall.joints(), `${kind} holds still`).toEqual(still);
    }
  });

  it('keeps its feet on the ground through every stroke of every job', () => {
    for (const kind of WORK_KINDS) {
      for (const height of ['shorter', 'taller'] as const) {
        const m = new AgentModel('agent-1', 'red', false, look(0, { height }));
        for (let t = 0; t < WORK_BEAT[kind] + (kind === 'fish' ? FISH_CAST.seconds : 0); t += 1 / 30) {
          m.pose(kind, 1 / 30);
          const low = visibleBox(m).min.y;
          expect(low, `${kind} ${height} at ${t.toFixed(2)}: not through the ground`).toBeGreaterThan(-0.1);
          expect(low, `${kind} ${height} at ${t.toFixed(2)}: not off it`).toBeLessThan(0.06);
        }
      }
    }
  });

  it('each stroke lands where its striking hand is lowest', () => {
    for (const kind of ['chop', 'mine', 'dig', 'gather', 'pick', 'craft', 'build'] as const satisfies readonly WorkKind[]) {
      const m = new AgentModel('agent-1', 'red', false, look(0, { height: 'medium' }));
      let hitY = Infinity, lowest = Infinity;
      const beat = WORK_BEAT[kind], hit = HIT_AT[kind] * beat;
      for (let n = 1; n <= Math.round(beat * 240); n++) {
        m.pose(kind, 1 / 240);
        const y = m.handPosition('right').y;
        lowest = Math.min(lowest, y);
        if (Math.abs(n / 240 - hit) < 0.5 / 240) hitY = y;
      }
      expect(hitY, kind).toBeLessThan(lowest + 0.01);
    }
  });

  it("tells the view how far into its job it is, from the job's start, so the strokes are counted once", () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    m.pose('idle', 0.5);
    expect(m.workStroke).toBeNull();
    m.pose('chop', 0.5);
    expect(m.workStroke).toEqual({ kind: 'chop', from: 0, to: 0.5 });
    m.pose('chop', 0.3);
    expect(m.workStroke).toEqual({ kind: 'chop', from: 0.5, to: 0.8 });
    expect(impactsBetween('chop', m.workStroke!.from, m.workStroke!.to)).toBe(1);
    m.settle();                                                      // a seek: the job starts again, with no stroke to catch up
    expect(m.workStroke).toBeNull();                                 // nothing from before the seek is left for the view to read
    m.pose('chop', 0.1);
    expect(m.workStroke).toEqual({ kind: 'chop', from: 0, to: 0.1 });
    m.pose('mine', 0.2);
    expect(m.workStroke).toEqual({ kind: 'mine', from: 0, to: 0.2 });
  });

  it('a gesture or a held hand over a job is drawn over standing, with no strokes, and the job goes on after it', () => {
    const standing = new AgentModel('agent-1', 'red', true, look(0));
    standing.gesture('wave');
    standing.pose('idle', 0.1);
    for (const kind of WORK_KINDS) {
      const m = new AgentModel('agent-1', 'red', true, look(0));
      m.pose(kind, 0.5);
      m.gesture('wave');
      m.pose(kind, 0.1);
      expect(m.joints(), `${kind}: waving`).toEqual(standing.joints());
      expect(m.workStroke, kind).toBeNull();
      const low = visibleBox(m).min.y;
      expect(low, kind).toBeGreaterThan(-0.1);
      expect(low, kind).toBeLessThan(0.06);
      for (let t = 0; t < 3; t += 0.1) m.pose(kind, 0.1);           // the wave is over
      expect(m.workStroke?.kind, kind).toBe(kind);
      const held = new AgentModel('agent-1', 'red', true, look(0));
      held.setHolding(true);
      held.pose(kind, 0.1);
      expect(held.workStroke, `${kind}: holding hands`).toBeNull();
      expect(visibleBox(held).min.y, `${kind}: holding hands`).toBeGreaterThan(-0.1);
      expect(visibleBox(held).min.y, `${kind}: holding hands`).toBeLessThan(0.06);
    }
  });

  it('chopping with an axe draws the axe in the right hand', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    m.setHeld(['axe', 'stick', 'shell']);
    m.pose('idle', 0.1);
    expect(inHands(m)).toEqual({ right: 'shell', left: 'stick' });
    m.pose('chop', 0.1);
    expect(m.partNames()).toContain('held.right');
    expect(inHands(m)).toEqual({ right: 'axe', left: 'shell' });
    // The axe is held at its own size, by the end of its handle, in the right hand; wound up, its head is up by the head.
    const axe = boxOf(m, 'held.right')!;
    expect(Math.max(...axe.getSize(new THREE.Vector3()).toArray())).toBeGreaterThan(0.4);
    expect(axe.distanceToPoint(m.handPosition('right'))).toBeLessThan(0.08);
    for (let t = 0; t < 0.4; t += 1 / 60) m.pose('chop', 1 / 60);
    expect(boxOf(m, 'held.right')!.max.y).toBeGreaterThan(m.headTop - 0.2);
    m.pose('idle', 0.1);
    expect(inHands(m)).toEqual({ right: 'shell', left: 'stick' });
  });

  it('carries a tool away from its job by the handle, its head or tip up along the arm; nothing in its hands while dead', () => {
    const m = new AgentModel('agent-1', 'red', true, look(0));
    m.setHeld(['fishing_rod']);
    m.pose('idle', 0.1);
    const rod = boxOf(m, 'held.right')!;
    expect(rod.getSize(new THREE.Vector3()).length()).toBeGreaterThan(0.9);   // a rod, not a 30 cm bar
    expect(m.toolTip()!.y).toBeGreaterThan(m.handPosition('right').y + 0.9);  // its tip straight up, not a cane on the ground
    m.pose('fish', 0.1);
    expect(m.toolTip()!.z).toBeGreaterThan(m.handPosition('right').z + 0.3);  // at its job, held out in front
    m.pose('dead', 0.1);
    expect(inHands(m)).toEqual({});
  });

  it('no held tool ever goes below its feet: carried walking, running, jumping or crouching, put away lying, seated, in the water or climbing', () => {
    const away = new Set<BodyPose>(['sleep', 'dead', 'knocked', 'duck', 'sit', 'swim', 'soak', 'climb', 'climb_down']);
    for (const tool of ['axe', 'pickaxe', 'fishing_rod']) {
      for (const pose of [...BODY_POSES, 'knocked'] as BodyPose[]) {
        for (const height of ['shorter', 'taller'] as const) {
          const m = new AgentModel('agent-1', 'red', false, look(0, { height }));
          m.setHeld([tool]);
          for (let n = 0; n < 90; n++) {
            m.pose(pose, 1 / 60, { metres: 0.06, turnRate: 0 });             // a stride's worth and more, for the gaits
            const box = boxOf(m, 'held.right');
            if (away.has(pose)) { expect(box, `${tool} ${pose}: put away`).toBeNull(); continue; }
            expect(box, `${tool} ${pose}: in the hand`).not.toBeNull();
            expect(box!.min.y, `${tool} ${pose} ${height} at frame ${n}`).toBeGreaterThan(-0.02);
          }
        }
      }
      for (const g of GESTURES) {
        const m = new AgentModel('agent-1', 'red', false, look(0));
        m.setHeld([tool]);
        m.gesture(g);
        for (let n = 0; n < 60; n++) { m.pose('idle', 1 / 30); expect(boxOf(m, 'held.right')!.min.y, `${tool} ${g}`).toBeGreaterThan(-0.02); }
      }
    }
  });

  it("each stroke's particles fly from the striking hand, or the head of the job's tool, as drawn at the hit (Ruling LY)", () => {
    const tools: Partial<Record<WorkKind, string>> = { chop: 'axe', mine: 'pickaxe' };
    for (const kind of ['chop', 'mine', 'dig', 'pick', 'craft', 'build'] as const) {
      const m = new AgentModel('agent-1', 'red', false, look(0, { height: 'medium' }));
      m.root.position.set(3, 1, -2);                                  // anywhere on the island, turned any way
      m.root.rotation.y = 0.7;
      if (tools[kind]) m.setHeld([tools[kind]!]);
      const beat = WORK_BEAT[kind], bursts: { t: number; at: THREE.Vector3; drawn: THREE.Vector3 }[] = [];
      for (let n = 1; n <= Math.round(2 * beat * 240); n++) {
        m.pose(kind, 1 / 240);
        const b = m.workBurst;
        if (!b) continue;
        expect(b.kind, kind).toBe(WORK_PARTICLES[kind]);
        bursts.push({ t: n / 240, at: b.at.clone(), drawn: (tools[kind] ? m.toolTip()! : m.handPosition('right')).clone() });
      }
      expect(bursts.length, `${kind}: one burst a beat`).toBe(2);
      for (const [i, b] of bursts.entries()) {
        expect(Math.abs(b.t - (i + HIT_AT[kind]) * beat), `${kind}: at the hit`).toBeLessThan(1.01 / 240);
        expect(b.at.distanceTo(b.drawn), `${kind}: from the hand or tool as drawn`).toBeLessThan(1e-9);
      }
    }
    const still = new AgentModel('agent-1', 'red', false, look(0));
    still.pose('gather', 0.5);                                         // a job with no particles throws none
    for (let n = 0; n < 400; n++) { still.pose('gather', 1 / 60); expect(still.workBurst).toBeNull(); }
  });

  it('the ground jobs bring the working hand down near the ground at the hit, on a settled pose', () => {
    for (const [kind, high] of [['dig', 0.35], ['gather', 0.35], ['pick', 0.35], ['cook', 0.6]] as const) {
      const m = new AgentModel('agent-1', 'red', false, look(0, { height: 'medium' }));
      const beat = WORK_BEAT[kind];
      for (let n = 1; n <= Math.round((beat + HIT_AT[kind] * beat) * 240); n++) m.pose(kind, 1 / 240);   // one beat first
      const y = m.handPosition('right').y;
      expect(y, kind).toBeLessThan(high);
      expect(y, kind).toBeGreaterThan(0.02);
    }
  });

  it('a ground job reads as a person at work: the head well up off the ground, the torso bent no more than about 45 degrees', () => {
    for (const kind of ['dig', 'gather', 'pick', 'cook'] as const) {
      const m = new AgentModel('agent-1', 'red', false, look(0, { height: 'medium' }));
      for (let t = 0; t < 2 * WORK_BEAT[kind]; t += 1 / 60) {
        m.pose(kind, 1 / 60);
        expect(m.joints().pitch, `${kind} at ${t.toFixed(2)}`).toBeLessThanOrEqual(0.8);
        expect(m.headTop, `${kind} at ${t.toFixed(2)}`).toBeGreaterThan(0.95);
      }
    }
  });

  it('fishing draws a line to the bobber, and none without water ahead', () => {
    const spot = new THREE.Vector3(0.1, -0.25, 2.5);                 // 2.5 m in front (it faces +z), on water 0.25 m below its feet
    const m = new AgentModel('agent-1', 'red', false, look(0));
    m.setHeld(['fishing_rod']);
    m.setFishing(spot);
    m.pose('fish', 0.05);
    expect(fishingParts(m)).toEqual([]);                             // the cast: the line is not out yet
    for (let t = 0; t < FISH_CAST.seconds + 0.5; t += 1 / 60) m.pose('fish', 1 / 60);
    expect(fishingParts(m).sort()).toEqual(['fishing.bobber', 'fishing.line']);
    const bobber = boxOf(m, 'fishing.bobber')!;
    expect(bobber.getCenter(new THREE.Vector3()).setY(0).distanceTo(spot.clone().setY(0))).toBeLessThan(0.05);
    expect(bobber.min.y).toBeLessThan(spot.y);                       // it floats in the water,
    expect(bobber.max.y).toBeGreaterThan(spot.y);                    // half out of it
    const line = boxOf(m, 'fishing.line')!, rod = boxOf(m, 'held.right')!;
    expect(line.intersectsBox(rod.clone().expandByScalar(0.03))).toBe(true);    // from the rod's tip
    expect(line.intersectsBox(bobber.clone().expandByScalar(0.03))).toBe(true); // to the bobber
    expect(line.max.y).toBeGreaterThan(1.4);                         // the rod is held up and out
    m.setFishing(null);                                              // no water ahead: no line
    m.pose('fish', 1 / 60);
    expect(fishingParts(m)).toEqual([]);
    m.setFishing(spot);
    m.pose('fish', 1 / 60);
    expect(fishingParts(m)).toHaveLength(2);
    m.pose('idle', 1 / 60);                                          // done fishing: the line is gone
    expect(fishingParts(m)).toEqual([]);
    // By hand, with no rod, the line goes from the hand; under reduced motion it is out at once.
    const still = new AgentModel('agent-1', 'red', true, look(0));
    still.setFishing(spot);
    still.pose('fish', 1 / 60);
    expect(fishingParts(still).sort()).toEqual(['fishing.bobber', 'fishing.line']);
    expect(boxOf(still, 'fishing.line')!.distanceToPoint(still.handPosition('right'))).toBeLessThan(0.08);
    still.pose('dead', 1 / 60);
    expect(fishingParts(still)).toEqual([]);
  });

  it('a heavy carrier steps by the distance it carries, its arms held out round its load', () => {
    const m = new AgentModel('agent-1', 'red', true, look(0));
    m.pose('carry', 1 / 60, { metres: 0, turnRate: 0 });
    const still = m.joints().legL;
    for (let i = 0; i < 10; i++) m.pose('carry', 1 / 60, { metres: 0, turnRate: 0 });
    expect(m.joints().legL).toBe(still);
    for (let i = 0; i < 20; i++) m.pose('carry', 1 / 60, { metres: 0.6 / 60, turnRate: 0 });
    expect(m.joints().legL).not.toBe(still);
    expect(m.joints().armL).toBeCloseTo(-1.35, 9);
    expect(m.joints().armR).toBeCloseTo(-1.35, 9);
  });
});

// ---------- Task 5.7: fights and falls ----------

describe('AgentModel fights and falls (Task 5.7)', () => {
  /** Runs `seconds` of frames at 60 a second in `pose`. */
  const run = (m: AgentModel, pose: BodyPose, seconds: number): void => {
    for (let i = 0; i < Math.round(seconds * 60); i++) m.pose(pose, 1 / 60);
  };
  /** The glow on the head now: its material's emissive. */
  const glow = (m: AgentModel): THREE.Color => {
    let c: THREE.Color | null = null;
    m.root.traverse((o) => { if (!c && o instanceof THREE.Mesh && (o.userData.parts as string[]).includes('head')) c = (o.material as THREE.MeshLambertMaterial).emissive.clone(); });
    return c!;
  };
  const grey = 0x8d8f94;
  const body = (m: AgentModel): THREE.Group => m.root.children[0] as THREE.Group;

  it('a dead body greys only once it has fallen', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    run(m, 'idle', 0.1);
    run(m, 'dead', 0.3);
    expect(m.partColour('head')).not.toBe(grey);
    expect(m.joints().pitch).toBeLessThan(-0.1);                       // on its way down
    expect(m.joints().pitch).toBeGreaterThan(-Math.PI / 2 + 0.3);
    run(m, 'dead', 0.4);
    expect(m.partColour('head')).toBe(grey);
    expect(m.joints().pitch).toBeCloseTo(-Math.PI / 2, 6);
    // Falling, its feet stay on the ground and nothing goes further into it than the body lying there does (the back of
    // its head and hair, as before Task 5.7).
    const lying = new AgentModel('agent-1', 'red', true, look(0));
    lying.pose('dead', 0.1);
    const floor = visibleBox(lying).min.y;
    const f = new AgentModel('agent-1', 'red', false, look(0));
    run(f, 'idle', 0.1);
    for (let i = 0; i < 45; i++) {
      f.pose('dead', 1 / 60);
      expect(visibleBox(f).min.y, `frame ${i}`).toBeGreaterThan(floor - 0.01);
      expect(visibleBox(f).min.y, `frame ${i}`).toBeLessThan(0.05);
    }
  });

  it('under reduced motion a dead body lies and greys at once, and a hurt body still flashes red', () => {
    const m = new AgentModel('agent-1', 'red', true, look(0));
    run(m, 'idle', 0.1);
    m.pose('dead', 1 / 60);
    expect(m.joints().pitch).toBeCloseTo(-Math.PI / 2, 9);
    expect(m.partColour('head')).toBe(grey);
    const h = new AgentModel('agent-1', 'red', true, look(0));
    run(h, 'idle', 0.1);
    const still = h.joints();
    h.hurt();
    h.strike('overhead');
    h.pose('idle', 1 / 60);
    expect(glow(h).r).toBeGreaterThan(0.1);                            // the colour cue stays
    expect(h.joints()).toEqual(still);                                 // no flinch, no swing
    expect(h.push).toBe(0);                                            // no knockback
  });

  it('a hurt body flashes red, then has its own colours again', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    run(m, 'idle', 0.1);
    expect(glow(m).getHex()).toBe(0);
    m.hurt();
    const red = glow(m);
    expect(red.r).toBeGreaterThan(0.1);                                // red at once, the very frame it is hit
    expect(red.r).toBeGreaterThan(2 * Math.max(red.g, red.b));
    expect(red.r).toBeLessThan(0.25);                                  // a red cast over its own colours and shading
    run(m, 'idle', 0.2);
    expect(glow(m).getHex()).toBe(0);
    // A second hit restarts the flash; it never adds up.
    m.hurt();
    run(m, 'idle', 0.05);
    m.hurt();
    expect(glow(m).r).toBeCloseTo(red.r, 6);
  });

  it('a hurt body flinches back and is pushed away, then stands where it was', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    run(m, 'idle', 0.1);
    m.hurt();
    run(m, 'idle', 0.1);
    expect(m.joints().pitch).toBeLessThan(-0.1);
    expect(m.push).toBeGreaterThan(0.05);
    run(m, 'idle', 0.6);
    expect(m.joints().pitch).toBeCloseTo(0, 6);
    expect(m.push).toBe(0);
  });

  it('a strike swings in its style over what the body is doing, and is over by 0.55 s', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    run(m, 'idle', 0.1);
    m.strike('overhead');
    run(m, 'idle', 0.15);
    expect(m.joints().armR).toBeCloseTo(-2.8, 1);                      // wound up overhead
    run(m, 'idle', 0.1);
    expect(m.joints().armR).toBeCloseTo(-1.0, 1);                      // the blow, at the hit
    run(m, 'idle', 0.35);
    expect(m.joints().armR).toBeCloseTo(0, 6);
    const p = new AgentModel('agent-1', 'red', false, look(0));
    run(p, 'idle', 0.1);
    p.strike('punch');
    run(p, 'idle', 0.25);
    expect(p.joints().armR).toBeCloseTo(-Math.PI / 2, 1);              // straight out
    expect(p.joints().bodyZ).toBeGreaterThan(0.08);                    // and a small lunge
  });

  it("an axe swings in its working grip: at the hit its head is in front, at a zombie's chest and head; carried again after", () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    m.setHeld(['axe']);
    run(m, 'idle', 0.1);
    expect(m.rightHand).toBe('axe');
    const carried = m.toolTip()!.clone();
    m.strike('overhead');
    run(m, 'idle', 0.25);
    const tip = m.toolTip()!;
    expect(tip.z).toBeGreaterThan(0.6);                                 // well out in front
    expect(tip.y).toBeGreaterThan(0.9);
    expect(tip.y).toBeLessThan(1.6);
    run(m, 'idle', 0.4);
    expect(m.toolTip()!.distanceTo(carried)).toBeLessThan(0.01);
  });

  it('knocked down, it topples, lies with its head rolling, and gets up over half a second', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    run(m, 'idle', 0.1);
    run(m, 'knocked', 0.3);
    expect(m.joints().pitch).toBeGreaterThan(-Math.PI / 2 + 0.3);
    run(m, 'knocked', 0.5);
    expect(m.joints().pitch).toBeCloseTo(-Math.PI / 2, 6);
    expect(m.partColour('head')).not.toBe(grey);
    const rolls = new Set<number>();
    for (let i = 0; i < 90; i++) { m.pose('knocked', 1 / 60); rolls.add(Math.round(m.joints().headYaw * 20)); }
    expect(rolls.size).toBeGreaterThan(3);                             // a dizzy wobble while down
    run(m, 'idle', 0.25);
    expect(m.joints().pitch).toBeLessThan(-0.05);                      // still getting up
    run(m, 'idle', 0.3);
    expect(m.joints().pitch).toBeCloseTo(0, 6);
  });

  it('a body back from death pops in, growing from 0.6 of its size, with no fade from lying', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    m.pose('dead', 0.1);
    m.pose('idle', 1 / 60);
    expect(m.joints().pitch).toBeCloseTo(0, 6);                        // standing at once
    expect(body(m).scale.x).toBeLessThan(0.75);
    expect(body(m).scale.x).toBeGreaterThan(0.55);
    run(m, 'idle', 0.3);
    expect(body(m).scale.x).toBe(1);
    const still = new AgentModel('agent-1', 'red', true, look(0));
    still.pose('dead', 0.1);
    still.pose('idle', 1 / 60);
    expect(body(still).scale.x).toBe(1);
  });

  it('settle ends a swing, a flinch, a flash, a fall and a pop-in at once, in their end states', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    run(m, 'idle', 0.1);
    m.strike('slash');
    m.hurt();
    run(m, 'dead', 0.2);
    m.settle();
    expect(m.joints().pitch).toBeCloseTo(-Math.PI / 2, 9);
    expect(m.joints().armRz).toBeCloseTo(0.5, 9);                       // the dead body's own spread, no slash left
    expect(m.partColour('head')).toBe(grey);
    expect(glow(m).getHex()).toBe(0);
    expect(m.push).toBe(0);
    m.pose('idle', 1 / 60);
    m.settle();
    expect(body(m).scale.x).toBe(1);
  });
});

describe('AgentModel fights, fix round 1 (Task 5.7)', () => {
  const run = (m: AgentModel, pose: BodyPose, seconds: number): void => {
    for (let i = 0; i < Math.round(seconds * 60); i++) m.pose(pose, 1 / 60);
  };
  const glowR = (m: AgentModel): number => {
    let r = -1;
    m.root.traverse((o) => { if (r < 0 && o instanceof THREE.Mesh && (o.userData.parts as string[]).includes('head')) r = (o.material as THREE.MeshLambertMaterial).emissive.r; });
    return r;
  };

  it('a body lying down is neither pushed nor made to flinch by a hit: it only flashes', () => {
    for (const lying of ['knocked', 'dead', 'sleep'] as const) {
      const m = new AgentModel('agent-1', 'red', false, look(0));
      m.pose(lying, 0.1);
      m.settle();
      const still = m.joints();
      m.hurt();
      m.pose(lying, 0.05);
      expect(glowR(m), lying).toBeGreaterThan(0.05);
      expect(m.push, lying).toBe(0);
      expect(m.joints().pitch, lying).toBeCloseTo(still.pitch, 9);
    }
  });

  it('a stick or a torch is gripped by its end like a club, at its own size, and swings with its head leading', () => {
    for (const kind of ['stick', 'torch']) {
      const m = new AgentModel('agent-1', 'red', false, look(0));
      m.setHeld([kind]);
      m.pose('idle', 0.1);
      expect(m.rightHand).toBe(kind);
      expect(m.toolTip(), kind).not.toBeNull();                       // held by its end: its far end is its tip
      let size = 0;
      m.root.updateMatrixWorld(true);
      m.root.traverse((o) => { if (o instanceof THREE.Mesh && (o.userData.parts as string[])[0] === 'held.right') size = Math.max(...new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3()).toArray()); });
      expect(size, kind).toBeGreaterThan(0.4);                          // its own size, not shrunk to hang from the fingers
      m.strike('slash');
      run(m, 'idle', 0.25);
      expect(m.toolTip()!.distanceTo(m.handPosition('right')), kind).toBeGreaterThan(0.35);
      expect(m.toolTip()!.z, kind).toBeGreaterThan(m.handPosition('right').z);   // out in front of the fist at the hit
    }
  });
});

describe('ZombieModel fights and crumbles (Task 5.7)', () => {
  const box = (z: ZombieModel): THREE.Box3 => { z.root.updateMatrixWorld(true); return new THREE.Box3().setFromObject(z.root); };
  const emissives = (z: ZombieModel): number[] => {
    const out: number[] = [];
    z.root.traverse((o) => { if (o instanceof THREE.Mesh) out.push((o.material as THREE.MeshLambertMaterial).emissive.getHex()); });
    return out;
  };
  const run = (z: ZombieModel, seconds: number): boolean => {
    let on = true;
    for (let i = 0; i < Math.round(seconds * 60); i++) on = z.pose(false, 1 / 60);
    return on;
  };

  it('a zombie crumbles, then says it is done', () => {
    const z = new ZombieModel('zombie#1', false);
    expect(run(z, 0.1)).toBe(true);
    const top = box(z).max.y;
    z.crumbleStart();
    expect(run(z, 0.5)).toBe(true);
    expect(box(z).max.y).toBeLessThan(top - 0.4);                       // sunk and shrunk
    expect(run(z, 0.32)).toBe(false);
    const gone = new ZombieModel('zombie#2', true);                    // reduced motion: it goes at once
    gone.crumbleStart();
    expect(gone.pose(false, 1 / 60)).toBe(false);
  });

  it('a lunge at someone close stops its hands at their front, however near (zombies hit within 1 m)', () => {
    const handsFront = (z: ZombieModel): number => {
      z.root.updateMatrixWorld(true);
      let front = -Infinity;
      z.root.traverse((o) => { if (o instanceof THREE.Mesh && o.userData.hand) front = Math.max(front, new THREE.Box3().setFromObject(o).max.z); });
      return front;
    };
    const rest = new ZombieModel('zombie#1', false);
    run(rest, 0.1);
    const atRest = handsFront(rest);
    for (const reach of [0.75, 0.85, 1.0]) {
      const z = new ZombieModel('zombie#1', false);
      run(z, 0.1);
      z.lunge(reach);
      run(z, 0.15);
      expect(handsFront(z), `reach ${reach}`).toBeLessThanOrEqual(reach + 0.02);
      expect(handsFront(z), `reach ${reach}`).toBeGreaterThan(Math.max(reach - 0.05, atRest));
    }
    const far = new ZombieModel('zombie#1', false);                   // out of reach: the whole thrust
    run(far, 0.1);
    far.lunge(3);
    run(far, 0.15);
    expect(handsFront(far)).toBeGreaterThan(atRest + 0.4);
  });

  it('a crumbling zombie tells how big it is drawn, for its shadow', () => {
    const z = new ZombieModel('zombie#1', false);
    run(z, 0.1);
    expect(z.size).toBe(1);
    z.crumbleStart();
    run(z, 0.5);
    expect(z.size).toBeLessThan(0.5);
  });

  it('a lunge thrusts its arms out at the one it hits, then draws them back', () => {
    const z = new ZombieModel('zombie#1', false);
    run(z, 0.1);
    const reach = box(z).max.z;
    z.lunge();
    run(z, 0.15);
    expect(box(z).max.z).toBeGreaterThan(reach + 0.2);
    run(z, 0.3);
    expect(box(z).max.z).toBeCloseTo(reach, 1);
    const still = new ZombieModel('zombie#2', true);
    const rest = box(still).max.z;
    still.lunge();
    still.pose(false, 0.15);
    expect(box(still).max.z).toBeCloseTo(rest, 9);
  });

  it('a hurt zombie flashes red from its own glow and back to it, leans back and is pushed', () => {
    const z = new ZombieModel('zombie#1', false);
    run(z, 0.1);
    const own = emissives(z);
    z.hurt();
    const red = emissives(z).map((h) => new THREE.Color(h));
    expect(red.every((c) => c.r > c.g && c.r > c.b)).toBe(true);
    run(z, 0.1);
    expect(z.push).toBeGreaterThan(0.05);
    run(z, 0.5);
    expect(emissives(z)).toEqual(own);
    expect(z.push).toBe(0);
  });
});

// ---------- Task 5.9: lying in a bed ----------

describe('AgentModel in a bed (Task 5.9)', () => {
  /** Where a named part is drawn, as a world box. */
  const partBox = (m: AgentModel, part: string): THREE.Box3 => {
    m.root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    m.root.traverseVisible((o) => { if (o instanceof THREE.Mesh && (o.userData.parts as string[]).includes(part)) box.union(new THREE.Box3().setFromObject(o)); });
    return box;
  };
  const run = (m: AgentModel, pose: BodyPose, seconds: number): void => {
    for (let i = 0; i < Math.round(seconds * 60); i++) m.pose(pose, 1 / 60);
  };

  it('lies on the mattress with its head on the pillow, a block above it, for every height and build', () => {
    for (const height of ['shorter', 'medium', 'taller'] as const) {
      for (const build of ['slim', 'regular', 'broad'] as const) {
        const m = new AgentModel('agent-1', 'red', true, look(0, { height, build, outfit: 'shirt_trousers' }));
        m.setPillow(true);
        m.pose('sleep', 0.1);
        const head = partBox(m, 'head'), torso = partBox(m, 'outfit.shirt_trousers.top');
        expect(head.min.y, `${height} ${build}: the back of the head on the pillow`).toBeCloseTo(PILLOW_M, 2);
        expect(torso.min.y, `${height} ${build}: the back on the mattress`).toBeGreaterThan(-0.01);
        expect(torso.min.y, `${height} ${build}: the back on the mattress`).toBeLessThan(0.05);
        // The head stays at its neck: along the body (it lies along z), the head starts where the shoulders end.
        expect(head.max.z, `${height} ${build}: no gap at the neck`).toBeGreaterThan(torso.min.z - 0.01);
      }
    }
    // Lying anywhere else, its head lies as before (Task 5.4), and a standing body's head is where it always was.
    const ground = new AgentModel('agent-1', 'red', true, look(0));
    ground.pose('sleep', 0.1);
    expect(partBox(ground, 'head').min.y).toBeLessThan(0);
  });

  it('its head comes onto the pillow as it lies down and off it as it gets up, over the poses\' fade', () => {
    const m = new AgentModel('agent-1', 'red', false, look(0));
    run(m, 'idle', 0.2);
    m.setPillow(true);
    run(m, 'sleep', 0.1);
    const half = partBox(m, 'head').min.y;
    run(m, 'sleep', 0.2);
    expect(partBox(m, 'head').min.y).toBeCloseTo(PILLOW_M, 2);
    expect(half).toBeLessThan(PILLOW_M - 0.01);                          // on its way, not there at once
    m.setPillow(false);
    run(m, 'idle', 0.3);
    const standing = new AgentModel('agent-1', 'red', true, look(0));
    standing.pose('idle', 0.1);
    expect(partBox(m, 'head').min.y).toBeCloseTo(partBox(standing, 'head').min.y, 2);
    // Seen again after a jump in time (a seek into the night): on its pillow at once.
    const seen = new AgentModel('agent-1', 'red', false, look(0));
    seen.setPillow(true);
    seen.pose('sleep', 1 / 60);
    seen.settle();
    expect(partBox(seen, 'head').min.y).toBeCloseTo(PILLOW_M, 2);
  });
});
