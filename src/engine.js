// The 3D range: renderer, camera, raw mouse input, targets, cover and hit
// detection.
//
// The camera turns like an FPS. It stands at `pos`: the origin, except in
// drills where you strafe. Mouse counts are turned into rotation with
// `radPerCount`, which is set from the player's cm/360 so the turn speed
// matches their game exactly.

import * as THREE from 'three';
import { verticalFov } from './games.js';

const DEG = Math.PI / 180;
const MAX_PITCH = 89 * DEG;
export const FLOOR = -5;
const _dir = new THREE.Vector3();
const _to = new THREE.Vector3();

// ---------- ray tests (unit-length ray from o along d; they return the distance or Infinity) ----------

function raySphere(o, d, c, r) {
  const x = c.x - o.x;
  const y = c.y - o.y;
  const z = c.z - o.z;
  const along = x * d.x + y * d.y + z * d.z;
  if (along <= 0) return Infinity;
  const miss2 = x * x + y * y + z * z - along * along;
  if (miss2 > r * r) return Infinity;
  return Math.max(0, along - Math.sqrt(r * r - miss2));
}

// Upright cylinder centred on c, radius r, half-height h.
function rayCylinder(o, d, c, r, h) {
  const x = o.x - c.x;
  const z = o.z - c.z;
  const a = d.x * d.x + d.z * d.z;
  if (a < 1e-12) return Infinity;
  const b = x * d.x + z * d.z;
  const disc = b * b - a * (x * x + z * z - r * r);
  if (disc < 0) return Infinity;
  const s = Math.sqrt(disc);
  const tIn = (-b - s) / a;
  const tOut = (-b + s) / a;
  if (tOut < 0) return Infinity;
  const y0 = c.y - h;
  const y1 = c.y + h;
  const yIn = o.y + d.y * tIn;
  if (tIn >= 0 && yIn >= y0 && yIn <= y1) return tIn;
  // Otherwise it can still come in through the top or bottom.
  const yOut = o.y + d.y * tOut;
  let best = Infinity;
  for (const yc of [y0, y1]) {
    if ((yIn - yc) * (yOut - yc) < 0) {
      const t = (yc - o.y) / d.y;
      if (t >= 0 && t < best) best = t;
    }
  }
  return best;
}

function rayBox(o, d, min, max) {
  let t0 = 0;
  let t1 = Infinity;
  for (const k of ['x', 'y', 'z']) {
    if (Math.abs(d[k]) < 1e-12) {
      if (o[k] < min[k] || o[k] > max[k]) return Infinity;
      continue;
    }
    let a = (min[k] - o[k]) / d[k];
    let b = (max[k] - o[k]) / d[k];
    if (a > b) [a, b] = [b, a];
    if (a > t0) t0 = a;
    if (b < t1) t1 = b;
    if (t0 > t1) return Infinity;
  }
  return t0;
}

export class Engine {
  constructor(parent) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    parent.appendChild(this.renderer.domElement);
    this.canvas = this.renderer.domElement;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#07080b');
    this.scene.fog = new THREE.Fog('#07080b', 45, 115);
    this.camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 400);
    this.camera.rotation.order = 'YXZ';

    this.yaw = 0;
    this.pitch = 0;
    this.pos = new THREE.Vector3();
    this.radPerCount = 0.0005;
    this.inputScale = 1;
    this.locked = false;
    this.rawInput = null; // true/false once we've captured the mouse once
    this.idle = true;
    this.targets = new Set();
    this.props = []; // boxes: cover and markers
    this.fx = [];
    this.keys = new Set(); // physical keys held (KeyboardEvent.code) while playing
    this.onFrame = null;
    this.onShoot = null;
    this.onFeedback = null;
    this.onLockChange = null;
    this.onLockError = null;
    // ?nolock lets the app run without capturing the mouse (for automated testing).
    this.noLock = new URLSearchParams(location.search).has('nolock');

    this.sphere = new THREE.SphereGeometry(1, 32, 20);
    this.cube = new THREE.BoxGeometry(1, 1, 1);
    this.cubeEdges = new THREE.EdgesGeometry(this.cube);
    this.capsules = new Map();
    this.coverMat = new THREE.MeshStandardMaterial({ color: '#23262e', emissive: '#101217', emissiveIntensity: 1, roughness: 0.9, metalness: 0 });
    this.edgeMat = new THREE.LineBasicMaterial({ color: '#5a5f6b' });
    this.buildRoom();
    this.buildDecor();
    this.bindInput();
    window.addEventListener('resize', () => this.resize());
    this.last = performance.now();
    this.renderer.setAnimationLoop((t) => this.frame(t));
  }

  // ---------- world ----------

  buildRoom() {
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d');
    g.fillStyle = '#101115';
    g.fillRect(0, 0, 256, 256);
    g.strokeStyle = '#1a1c22';
    g.lineWidth = 2;
    for (let i = 64; i < 256; i += 64) {
      g.beginPath();
      g.moveTo(i, 0);
      g.lineTo(i, 256);
      g.moveTo(0, i);
      g.lineTo(256, i);
      g.stroke();
    }
    g.strokeStyle = '#2a2d35';
    g.lineWidth = 3;
    g.strokeRect(1.5, 1.5, 253, 253);

    const base = new THREE.CanvasTexture(c);
    base.colorSpace = THREE.SRGBColorSpace;
    base.wrapS = base.wrapT = THREE.RepeatWrapping;
    base.anisotropy = this.renderer.capabilities.getMaxAnisotropy();

    const W = 90;
    const H = 30;
    const plane = (w, h, place) => {
      const tex = base.clone();
      tex.needsUpdate = true;
      tex.repeat.set(w / 16, h / 16);
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(w, h),
        // A little self-glow so the ceiling and far walls never go pitch black.
        new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.35, roughness: 0.95, metalness: 0 }),
      );
      place(mesh);
      this.scene.add(mesh);
    };
    plane(W, W, (m) => { m.rotation.x = -Math.PI / 2; m.position.y = FLOOR; });
    plane(W, W, (m) => { m.rotation.x = Math.PI / 2; m.position.y = FLOOR + H; });
    plane(W, H, (m) => { m.position.set(0, FLOOR + H / 2, -W / 2); });
    plane(W, H, (m) => { m.rotation.y = Math.PI; m.position.set(0, FLOOR + H / 2, W / 2); });
    plane(W, H, (m) => { m.rotation.y = Math.PI / 2; m.position.set(-W / 2, FLOOR + H / 2, 0); });
    plane(W, H, (m) => { m.rotation.y = -Math.PI / 2; m.position.set(W / 2, FLOOR + H / 2, 0); });

    this.scene.add(new THREE.HemisphereLight(0xf3f1ea, 0x101114, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(8, 20, 12);
    this.scene.add(sun);
  }

  // A few floating targets that only show behind the menus.
  buildDecor() {
    this.decor = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: '#ff5a47', emissive: '#ff5a47', emissiveIntensity: 0.3, roughness: 0.35 });
    for (let i = 0; i < 7; i++) {
      const m = new THREE.Mesh(this.sphere, mat);
      const a = (i / 7) * Math.PI * 2 + Math.random() * 0.4;
      const d = 28 + Math.random() * 12;
      m.position.set(-Math.sin(a) * d, 3 + Math.random() * 9, -Math.cos(a) * d);
      m.scale.setScalar(0.4 + Math.random() * 0.4);
      this.decor.add(m);
    }
    this.scene.add(this.decor);
  }

  setIdle(idle) {
    this.idle = idle;
    this.decor.visible = idle;
    if (idle) {
      this.clearTargets();
      this.clearProps();
      this.pos.set(0, 0, 0);
      this.keys.clear();
    }
  }

  /** Horizontal FOV as measured on a 16:9 screen (how most games show it). */
  setFov(h169) {
    this.camera.fov = verticalFov(h169);
    this.camera.updateProjectionMatrix();
  }

  resetAim() {
    this.yaw = 0;
    this.pitch = 0;
    this.pos.set(0, 0, 0);
  }

  resize() {
    this.camera.aspect = window.innerWidth / window.innerHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  // ---------- targets ----------

  addTarget(pos, radius, color, glow = 0.3) {
    const mat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: glow, roughness: 0.35, metalness: 0.05 });
    const mesh = new THREE.Mesh(this.sphere, mat);
    mesh.position.copy(pos);
    mesh.scale.setScalar(radius);
    this.scene.add(mesh);
    const t = { mesh, radius, shape: 'sphere', data: {} };
    this.targets.add(t);
    return t;
  }

  /** An upright capsule centred on `center`, hit-tested as a cylinder of the same size. */
  addBody(center, radius, half, color) {
    const key = `${radius}|${half}`;
    let geo = this.capsules.get(key);
    if (!geo) {
      geo = new THREE.CapsuleGeometry(radius, Math.max(0.01, 2 * (half - radius)), 8, 20);
      this.capsules.set(key, geo);
    }
    const mat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.12, roughness: 0.6, metalness: 0.05 });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(center);
    this.scene.add(mesh);
    const t = { mesh, radius, half, shape: 'cylinder', data: {} };
    this.targets.add(t);
    return t;
  }

  /** effect: 'burst' (default), 'fade' or false. */
  removeTarget(t, effect = 'burst') {
    if (!this.targets.has(t)) return;
    this.targets.delete(t);
    if (effect === 'fade') {
      this.fade(t.mesh);
      return;
    }
    this.scene.remove(t.mesh);
    if (effect) this.burst(t.mesh.position, t.radius, t.mesh.material.color);
    t.mesh.material.dispose();
  }

  clearTargets() {
    for (const t of [...this.targets]) this.removeTarget(t, false);
  }

  // ---------- cover ----------

  /**
   * A box from `min` to `max`. Solid boxes block shots and line of sight;
   * `glow` makes an unlit, see-through-to-shots marker in that color.
   */
  addBox(min, max, { solid = true, glow = null } = {}) {
    const size = new THREE.Vector3(max.x - min.x, max.y - min.y, max.z - min.z);
    const center = new THREE.Vector3((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2);
    const mat = glow ? new THREE.MeshBasicMaterial({ color: glow, transparent: true, opacity: 0.9, depthWrite: false }) : this.coverMat;
    const mesh = new THREE.Mesh(this.cube, mat);
    mesh.scale.copy(size);
    mesh.position.copy(center);
    this.scene.add(mesh);
    let edges = null;
    if (!glow) {
      edges = new THREE.LineSegments(this.cubeEdges, this.edgeMat);
      edges.scale.copy(size);
      edges.position.copy(center);
      this.scene.add(edges);
    }
    const box = {
      mesh,
      edges,
      solid: solid && !glow,
      min: new THREE.Vector3(min.x, min.y, min.z),
      max: new THREE.Vector3(max.x, max.y, max.z),
    };
    this.props.push(box);
    return box;
  }

  removeBox(box) {
    const i = this.props.indexOf(box);
    if (i < 0) return;
    this.props.splice(i, 1);
    this.scene.remove(box.mesh);
    if (box.edges) this.scene.remove(box.edges);
    if (box.mesh.material !== this.coverMat) box.mesh.material.dispose();
  }

  clearProps() {
    for (const b of [...this.props]) this.removeBox(b);
  }

  /** Distance along a ray to the first solid box or the floor. */
  coverDistance(o, d) {
    let best = d.y < -1e-9 ? (FLOOR - o.y) / d.y : Infinity;
    for (const b of this.props) {
      if (!b.solid) continue;
      const t = rayBox(o, d, b.min, b.max);
      if (t < best) best = t;
    }
    return best;
  }

  /** True when nothing solid stands between `from` (default: the camera) and `to`. */
  canSee(to, from = this.pos) {
    _to.subVectors(to, from);
    const dist = _to.length();
    if (dist < 1e-6) return true;
    _to.divideScalar(dist);
    return this.coverDistance(from, _to) >= dist - 1e-4;
  }

  // ---------- effects ----------

  burst(pos, radius, color) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.5, depthWrite: false });
    const mesh = new THREE.Mesh(this.sphere, mat);
    mesh.position.copy(pos);
    mesh.scale.setScalar(radius);
    this.scene.add(mesh);
    this.fx.push({ mesh, age: 0, dur: 0.18, step: (k) => {
      mesh.scale.setScalar(radius * (1 + k * 0.9));
      mat.opacity = 0.5 * (1 - k);
    } });
  }

  /** A small flash where a shot landed. */
  spark(point, color = '#f3f1ea', size = 0.1) {
    const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95, depthWrite: false });
    const mesh = new THREE.Mesh(this.sphere, mat);
    mesh.position.copy(point);
    mesh.scale.setScalar(size);
    this.scene.add(mesh);
    this.fx.push({ mesh, age: 0, dur: 0.25, step: (k) => {
      mesh.scale.setScalar(size * (1 + k * 1.6));
      mat.opacity = 0.95 * (1 - k);
    } });
  }

  /** Fades a mesh out (and lets it sink a little), then removes it. */
  fade(mesh, dur = 0.2) {
    const mat = mesh.material;
    mat.transparent = true;
    mat.depthWrite = false;
    mat.needsUpdate = true;
    const y = mesh.position.y;
    this.fx.push({ mesh, age: 0, dur, step: (k) => {
      mat.opacity = 1 - k;
      mesh.position.y = y - k * 0.5;
    } });
  }

  // ---------- aiming ----------

  /** Unit vector for a yaw/pitch (radians). */
  dirAt(yaw, pitch, out = _dir) {
    const cp = Math.cos(pitch);
    return out.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
  }

  /** Unit vector the crosshair points along. */
  forward(out = _dir) {
    return this.dirAt(this.yaw, this.pitch, out);
  }

  /**
   * What a shot along `dir` hits. Returns { target, dist, point, cover }:
   * `target` is null on a miss, `cover` is true when a wall or the floor took the shot.
   */
  cast(dir = this.forward(), withPoint = true) {
    const o = this.pos;
    const wall = this.coverDistance(o, dir);
    let target = null;
    let dist = wall;
    for (const t of this.targets) {
      const c = t.mesh.position;
      const d = t.shape === 'cylinder' ? rayCylinder(o, dir, c, t.radius, t.half) : raySphere(o, dir, c, t.radius);
      if (d < dist) {
        dist = d;
        target = t;
      }
    }
    const point = withPoint && Number.isFinite(dist) ? dir.clone().multiplyScalar(dist).add(o) : null;
    return { target, dist, point, cover: !target && Number.isFinite(wall) };
  }

  /** Nearest target under the crosshair, or null. */
  raycast() {
    return this.cast(this.forward(), false).target;
  }

  // ---------- input ----------

  bindInput() {
    document.addEventListener('pointerlockchange', () => this.setLocked(document.pointerLockElement === this.canvas));
    document.addEventListener('pointerlockerror', () => this.onLockError?.());
    document.addEventListener('mousemove', (e) => {
      if (!this.locked || this.idle) return;
      const k = this.radPerCount * this.inputScale;
      this.yaw -= e.movementX * k;
      this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch - e.movementY * k));
    });
    document.addEventListener('mousedown', (e) => {
      if (this.locked && e.button === 0) this.onShoot?.();
    });
    // Physical key positions (e.code), like games use: on AZERTY "KeyA" is the Q key.
    document.addEventListener('keydown', (e) => {
      if (this.locked && !this.idle) this.keys.add(e.code);
    });
    document.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    if (this.noLock) {
      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') this.unlock();
      });
    }
  }

  setLocked(v) {
    if (v === this.locked) return;
    this.locked = v;
    if (!v) this.keys.clear();
    this.onLockChange?.(v);
  }

  /** Capture the mouse. Asks for raw input so Windows acceleration is skipped. */
  async lock() {
    if (this.noLock) {
      this.setLocked(true);
      return;
    }
    if (document.pointerLockElement === this.canvas) return;
    try {
      const p = this.canvas.requestPointerLock({ unadjustedMovement: true });
      if (p && typeof p.then === 'function') {
        await p;
        this.rawInput = true;
      } else {
        this.rawInput = false; // older API: no promise, no raw input
      }
    } catch (err) {
      if (err && err.name === 'NotSupportedError') {
        try {
          await this.canvas.requestPointerLock();
          this.rawInput = false;
        } catch (err2) {
          this.onLockError?.(err2);
        }
      } else {
        this.onLockError?.(err);
      }
    }
  }

  unlock() {
    if (this.noLock) {
      this.setLocked(false);
      return;
    }
    if (document.pointerLockElement) document.exitPointerLock();
  }

  // ---------- loop ----------

  frame(now) {
    const dt = Math.min(0.05, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    // Menus cover the range with a plain background, so don't draw it there.
    if (this.idle) return;
    this.onFrame?.(dt, now);
    this.camera.position.copy(this.pos);
    this.camera.rotation.set(this.pitch, this.yaw, 0);

    for (let i = this.fx.length - 1; i >= 0; i--) {
      const f = this.fx[i];
      f.age += dt;
      const k = f.age / f.dur;
      if (k >= 1) {
        this.scene.remove(f.mesh);
        f.mesh.material.dispose();
        this.fx.splice(i, 1);
      } else {
        f.step(k);
      }
    }
    this.renderer.render(this.scene, this.camera);
  }
}
