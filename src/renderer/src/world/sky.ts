import * as THREE from 'three';
import type { DailyEventKind } from '../../../shared/config';

export interface SkyLook {
  /** The sky's colour at the horizon, which is also the fog's, sRGB 0xRRGGBB. */
  sky: number;
  /** The sky's colour straight up (Task 8.0e): a deeper shade of the same hour. */
  zenith: number;
  /** Unit vector towards the sun (or the moon at night), three.js axes; never lower than 0.25 up, so shadows stay short. */
  lightDir: [number, number, number];
  /** Where the sun (or the moon) really is in the sky, for its disc: it rises and sets at the horizon. */
  discDir: [number, number, number];
  lightColour: number;
  lightIntensity: number;
  ambient: number;
  /** 0 by day, 1 in full night: star brightness. */
  night: number;
  /**
   * How dark the shadows are (Task 8.0e): 0.8 by day, faint by moonlight, and fading to nothing round the moment
   * the light passes from the sun to the moon (and back), so they never jump from one side to the other.
   */
  shadow: number;
}

// Sky colour keyframes by hour of day. An original palette: deep ink night, peach dawn, clear blue day.
const KEYS: [hour: number, colour: number][] = [
  [0, 0x0d1630], [4.5, 0x16204a], [5.75, 0x6b5a8e], [6.5, 0xf0a985], [7.75, 0x9fd0ee],
  [16.75, 0x9fd0ee], [18, 0xf2a074], [19, 0x5a4a7e], [20.25, 0x16204a], [24, 0x0d1630],
];

function mix(a: number, b: number, t: number): number {
  const ch = (c: number, s: number) => (c >> s) & 255;
  const m = (s: number) => Math.round(ch(a, s) + (ch(b, s) - ch(a, s)) * t) << s;
  return m(16) | m(8) | m(0);
}

const smooth = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** How much of the day's light there is at an hour: 0 at night, 1 from mid-morning to late afternoon. */
const daylight = (h: number): number => smooth(5.5, 7, h) * (1 - smooth(17, 18.5, h));
/** Below this much daylight the moon gives the light instead of the sun. */
const SUN_UP = 0.02;
/** The hour daylight crosses `SUN_UP` between `a` and `b` (it rises or falls monotonically there). */
function crossing(a: number, b: number): number {
  const rising = daylight(b) > daylight(a);
  for (let n = 0; n < 40; n++) {
    const m = (a + b) / 2;
    if ((daylight(m) > SUN_UP) === rising) b = m; else a = m;
  }
  return (a + b) / 2;
}
/** The two moments the light passes between the sun and the moon. */
const HANDOVERS = [crossing(5, 7), crossing(17, 19)];
/** Shadows fade over this many island hours on each side of a handover. */
const HANDOVER_FADE = 0.75;
const ZENITH_DAY = 0x3f7fc6, ZENITH_NIGHT = 0x050a1a;

/** What the sky looks like at an hour of the island day (0–24). Sunrise is at 6, sunset at 18. */
export function skyAt(hour: number): SkyLook {
  const h = ((hour % 24) + 24) % 24;
  let k = 0;
  while (k < KEYS.length - 2 && KEYS[k + 1][0] <= h) k++;
  const [h0, c0] = KEYS[k], [h1, c1] = KEYS[k + 1];
  const sky = mix(c0, c1, (h - h0) / (h1 - h0));

  const day = daylight(h);
  const night = Math.min(1, 1 - smooth(4.5, 6.25, h) + smooth(18.25, 20, h));
  // The sun rises in the east (+x), passes south (+z) at noon and sets in the west.
  const a = ((h - 6) / 12) * Math.PI;
  const sunUp = day > SUN_UP;
  const arc = sunUp ? a : a - Math.PI;                       // the moon takes the other half of the circle
  const v = new THREE.Vector3(Math.cos(arc), Math.max(0.25, Math.sin(arc)), 0.45).normalize();
  const disc = new THREE.Vector3(Math.cos(arc), Math.sin(arc), 0.45).normalize();
  const warm = 1 - smooth(7, 9, h) * (1 - smooth(16, 17.5, h));   // golden near sunrise and sunset
  const fromHandover = Math.min(...HANDOVERS.map((x) => Math.abs(h - x)));
  return {
    sky,
    zenith: mix(sky, mix(ZENITH_DAY, ZENITH_NIGHT, night), 0.6),
    lightDir: [v.x, v.y, v.z],
    discDir: [disc.x, disc.y, disc.z],
    lightColour: sunUp ? mix(0xffffff, 0xffc58f, warm) : 0x9fb4ff,
    // By day a little more of the light comes from the sun and less from the sky than before Task 8.0e, so the shadows read;
    // lit ground is as bright as it was. The night is as it was.
    lightIntensity: sunUp ? 0.35 + 1.55 * day : 0.3,
    ambient: 0.55 + 0.35 * day,
    night,
    shadow: (sunUp ? 0.8 : 0.3) * smooth(0, HANDOVER_FADE, fromHandover),
  };
}

/** The shadow map's side (texels): 4096 for an island over 200 m across (Big), else 2048, about 9 cm a texel either way. */
const SHADOW_MAP_BIG = 4096, SHADOW_MAP = 2048;

/**
 * The shadow map's side for an island `width` metres across, capped by the graphics card's largest texture
 * (`renderer.capabilities.maxTextureSize`) to the power of two at or under it. When that limit is unknown or odd, 2048,
 * which every WebGL 2 card allows. (three.js clamps an oversized map too, but quietly: this keeps the cap ours.)
 */
export function shadowMapSize(width: number, maxTextureSize: number): number {
  const wanted = width > 200 ? SHADOW_MAP_BIG : SHADOW_MAP;
  if (!Number.isFinite(maxTextureSize) || maxTextureSize < 1) return SHADOW_MAP;
  return Math.min(wanted, 2 ** Math.floor(Math.log2(maxTextureSize)));
}

/** Below this angle (radians) the light has not moved enough to redraw its shadows. */
const SHADOW_STEP = 0.006;
const DOME_RADIUS = 2400;

/** The sky dome's shader (Task 8.0e): the horizon (the fog's colour) deepening to the zenith, with the sun's or moon's disc. */
const DOME_VERTEX = `varying vec3 vDir;
void main() {
  vDir = position;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const DOME_FRAGMENT = `uniform vec3 uHorizon;
uniform vec3 uZenith;
uniform vec3 uDiscDir;
uniform vec3 uDiscColour;
uniform float uDisc;
uniform float uGlow;
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  float up = clamp(d.y, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(up, 0.6));
  float c = max(dot(d, uDiscDir), 0.0);
  float above = smoothstep(-0.01, 0.02, d.y);
  col += uDiscColour * above * (uGlow * pow(c, 24.0) + smoothstep(uDisc, uDisc + 0.0004, c));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

/** Lights, sky, fog and stars, driven by the island clock. The sun's shadows cover the whole island (Task 8.0e). */
export class Sky {
  readonly sun = new THREE.DirectionalLight(0xffffff, 1.2);
  readonly hemi = new THREE.HemisphereLight(0xdcefff, 0x6b5a3e, 1.0);
  private readonly dome: THREE.Mesh<THREE.SphereGeometry, THREE.ShaderMaterial>;
  /** The island's box (three.js metres) the shadows must cover, once a world is loaded. */
  private bounds: THREE.Box3 | null = null;
  /** The light direction the shadows were last drawn for, and a scratch vector for the new one. */
  private readonly shadowDir = new THREE.Vector3();
  private readonly lightDir = new THREE.Vector3();
  /** The look of the hour shown now (see skyAt). */
  private current: SkyLook = skyAt(10);
  /** True when the light has moved since the shadows were last drawn: the view redraws them (see takeShadowChange). */
  private shadowMoved = true;
  private readonly stars: THREE.Points;
  private readonly fog: THREE.Fog;
  private readonly bg = new THREE.Color();
  private readonly rain: THREE.LineSegments;
  private readonly stars2: THREE.LineSegments;
  private weather = { storm: false, fog: false, stars: false };
  private hour = 10;
  private time = 0;

  constructor(private readonly scene: THREE.Scene, private readonly reducedMotion = false) {
    scene.add(this.sun, this.sun.target, this.hemi);
    this.fog = new THREE.Fog(0xffffff, 220, 1400);
    scene.fog = this.fog;
    scene.background = this.bg;

    // Soft shadows from the sun or the moon (Task 8.0e): PCF with a small radius; the map is sized to the island (fitShadows).
    this.sun.castShadow = true;
    this.sun.shadow.radius = 2.5;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.05;

    const dome = new THREE.ShaderMaterial({
      uniforms: {
        uHorizon: { value: new THREE.Color() }, uZenith: { value: new THREE.Color() }, uDiscDir: { value: new THREE.Vector3(0, 1, 0) },
        uDiscColour: { value: new THREE.Color() }, uDisc: { value: 0.9995 }, uGlow: { value: 0 },
      },
      vertexShader: DOME_VERTEX, fragmentShader: DOME_FRAGMENT, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(DOME_RADIUS, 32, 16), dome);
    this.dome.name = 'sky-dome';
    this.dome.renderOrder = -1000;
    this.dome.frustumCulled = false;
    scene.add(this.dome);

    const n = 900, r = 1800, pos = new Float32Array(n * 3);
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < n; i++) {
      const az = rnd() * Math.PI * 2, el = Math.asin(0.08 + 0.92 * rnd());
      pos.set([r * Math.cos(el) * Math.cos(az), r * Math.sin(el), r * Math.cos(el) * Math.sin(az)], i * 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({ color: 0xf4f1ff, size: 2.2, sizeAttenuation: false, transparent: true, fog: false, depthWrite: false });
    this.stars = new THREE.Points(geo, mat);
    this.stars.frustumCulled = false;
    scene.add(this.stars);

    // Rain: short slanted streaks in a box that follows the camera, falling and wrapping. Static under reduced motion.
    const drops = 1600, box = 160, rp = new Float32Array(drops * 6);
    for (let i = 0; i < drops; i++) {
      const x = (rnd() - 0.5) * box, y = rnd() * 60, z = (rnd() - 0.5) * box;
      rp.set([x, y, z, x + 0.5, y - 2.4, z], i * 6);
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.BufferAttribute(rp, 3));
    this.rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0xcfdcee, transparent: true, opacity: 0.8, fog: false, depthWrite: false }));
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    scene.add(this.rain);

    // Shooting stars: a few long streaks high in the night sky.
    const sp = new Float32Array(20 * 6);
    for (let i = 0; i < 20; i++) {
      const az = (i / 20) * Math.PI * 2 + rnd() * 0.2, el = 0.1 + rnd() * 0.45, len = 0.07 + rnd() * 0.05;
      const at = (a: number, e: number): number[] => [r * Math.cos(e) * Math.cos(a), r * Math.sin(e), r * Math.cos(e) * Math.sin(a)];
      sp.set([...at(az, el), ...at(az + len, el - len * 0.6)], i * 6);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    this.stars2 = new THREE.LineSegments(sg, new THREE.LineBasicMaterial({ color: 0xfff6d8, transparent: true, opacity: 0.9, fog: false, depthWrite: false }));
    this.stars2.frustumCulled = false;
    this.stars2.visible = false;
    scene.add(this.stars2);
    this.set(10);
  }

  /** The daily events that are on: storm (rain, dim, grey), fog (thick, close), shooting stars (streaks at night). */
  setWeather(events: DailyEventKind[]): void {
    this.weather = { storm: events.includes('storm'), fog: events.includes('fog'), stars: events.includes('shooting_stars') };
    this.set(this.hour);
  }

  /** Falls the rain and flickers the streaks; a still picture under reduced motion. */
  update(dt: number): void {
    if (this.reducedMotion) return;
    this.time += dt;
    if (this.rain.visible) {
      const a = this.rain.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < a.count; i++) {
        const y = a.getY(i) - 28 * dt;
        a.setY(i, y < -4 ? y + 64 : y);
      }
      a.needsUpdate = true;
    }
    (this.stars2.material as THREE.LineBasicMaterial).opacity = this.weather.stars ? 0.6 + 0.4 * Math.abs(Math.sin(this.time * 1.3)) : 0;
  }

  /** The look of the hour shown now. */
  get look(): SkyLook { return this.current; }

  set(hour: number): void {
    this.hour = hour;
    const s = skyAt(hour);
    this.current = s;
    const { storm, fog, stars } = this.weather;
    const grey = fog ? 0.75 : storm ? 0.6 : 0;
    const sky = grey ? mix(s.sky, 0x7d8794, grey * (1 - 0.7 * s.night)) : s.sky;
    this.bg.setHex(sky);
    this.fog.color.setHex(sky);
    this.fog.near = fog ? 45 : storm ? 90 : 220;     // fog hides the far shore but still shows the island
    this.fog.far = fog ? 230 : storm ? 520 : 1400;
    this.rain.visible = storm;
    this.stars2.visible = stars && s.night > 0.5;
    this.sun.color.setHex(s.lightColour);
    this.sun.intensity = s.lightIntensity * (storm ? 0.55 : fog ? 0.7 : 1);
    this.sun.shadow.intensity = s.shadow * (storm ? 0.45 : fog ? 0.6 : 1);
    this.aimLight(s.lightDir);
    const u = this.dome.material.uniforms;
    (u.uHorizon.value as THREE.Color).setHex(sky);
    (u.uZenith.value as THREE.Color).setHex(grey ? mix(s.zenith, 0x6f7986, grey * (1 - 0.7 * s.night)) : s.zenith);
    (u.uDiscDir.value as THREE.Vector3).set(...s.discDir);
    const moon = s.night > 0.5;
    (u.uDiscColour.value as THREE.Color).setHex(moon ? 0xe9eefc : mix(0xfff4dc, 0xffb070, 1 - Math.min(1, s.discDir[1] * 3)));
    u.uDisc.value = moon ? 0.99985 : 0.99965;                               // the moon's disc a little smaller than the sun's
    u.uGlow.value = grey ? 0 : moon ? 0.12 : 0.55;
    this.hemi.intensity = s.ambient;
    this.hemi.color.setHex(mix(0x8fa0d0, 0xdcefff, 1 - s.night));
    const m = this.stars.material as THREE.PointsMaterial;
    m.opacity = s.night * (storm || fog ? 0.2 : 1);
    this.stars.visible = s.night > 0.02;
  }

  /**
   * The island's box the sun's shadows must cover (Task 8.0e), and the shadow map's size: one map over the whole island,
   * so the shadows are drawn again only when the light moves or the island changes, never per frame.
   */
  fitShadows(bounds: THREE.Box3, mapSize: number): void {
    this.bounds = bounds.clone();
    if (this.sun.shadow.mapSize.x !== mapSize) {
      this.sun.shadow.mapSize.set(mapSize, mapSize);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    this.shadowDir.set(0, 0, 0);
    this.aimLight(this.current.lightDir);
  }

  /** True once after the light moved enough to need its shadows drawn again (or the island was fitted). */
  takeShadowChange(): boolean {
    const moved = this.shadowMoved;
    this.shadowMoved = false;
    return moved;
  }

  /** Points the light along `dir` and, when it has turned far enough, fits the shadow camera round the island again. */
  private aimLight(dir: [number, number, number]): void {
    const d = this.lightDir.set(...dir);
    const b = this.bounds;
    if (!b) { this.sun.position.copy(d).multiplyScalar(100); return; }
    if (this.shadowDir.lengthSq() > 0 && d.angleTo(this.shadowDir) < SHADOW_STEP) return;
    this.shadowDir.copy(d);
    this.shadowMoved = true;
    const centre = b.getCenter(new THREE.Vector3());
    const reach = b.getSize(new THREE.Vector3()).length() / 2;
    this.sun.position.copy(centre).addScaledVector(d, reach + 10);
    this.sun.target.position.copy(centre);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
    // The shadow camera looks along the light; the island box's eight corners in its space give a tight fit.
    const cam = this.sun.shadow.camera;
    cam.position.copy(this.sun.position);
    cam.lookAt(centre);
    cam.updateMatrixWorld();
    const p = new THREE.Vector3();
    let [x0, x1, y0, y1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
    for (let n = 0; n < 8; n++) {
      p.set(n & 1 ? b.max.x : b.min.x, n & 2 ? b.max.y : b.min.y, n & 4 ? b.max.z : b.min.z).applyMatrix4(cam.matrixWorldInverse);
      x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z);
    }
    cam.left = x0; cam.right = x1; cam.bottom = y0; cam.top = y1;
    cam.near = Math.max(0.1, -z1 - 1); cam.far = -z0 + 1;
    cam.updateProjectionMatrix();
  }

  /** Keeps the sky dome and the stars centred on the camera so they look infinitely far away; the rain box too. */
  follow(camera: THREE.Camera): void {
    this.dome.position.copy(camera.position);
    this.stars.position.copy(camera.position);
    this.stars2.position.copy(camera.position);
    this.rain.position.set(camera.position.x, camera.position.y - 30, camera.position.z);
  }

  dispose(): void {
    for (const o of [this.stars, this.rain, this.stars2, this.dome]) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    this.sun.shadow.dispose();
    this.scene.remove(this.sun, this.sun.target, this.hemi, this.stars, this.rain, this.stars2, this.dome);
  }
}
