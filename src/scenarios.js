// Training drills. Each one spawns targets through the engine and keeps its
// own stats. Scores are normalised to a 60-second run so a 40 s warmup block
// and a 60 s drill can be compared.

import * as THREE from 'three';
import * as sfx from './audio.js';
import { FLOOR } from './engine.js';

const DEG = Math.PI / 180;
const rand = (a, b) => a + Math.random() * (b - a);
const pick = (xs) => xs[Math.floor(Math.random() * xs.length)];
const _p = new THREE.Vector3();
const _cam = new THREE.Vector3();
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const wrap = (a) => {
  a = (a + Math.PI) % (2 * Math.PI);
  if (a < 0) a += 2 * Math.PI;
  return a - Math.PI;
};
const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;

export const COLORS = { target: '#ff5a47', track: '#ff5a47', on: '#d4ff3a' };

/** World position at a yaw/pitch (degrees, 0/0 = straight ahead) and distance. */
function posAt(yawDeg, pitchDeg, dist) {
  const y = yawDeg * DEG;
  const p = pitchDeg * DEG;
  const cp = Math.cos(p);
  return new THREE.Vector3(-Math.sin(y) * cp * dist, Math.sin(p) * dist, -Math.cos(y) * cp * dist);
}

/** [yaw, pitch] in radians of a world position, same convention as the camera. */
function anglesOf(v) {
  return [Math.atan2(-v.x, -v.z), Math.atan2(v.y, Math.hypot(v.x, v.z))];
}

class Scenario {
  constructor(engine) {
    this.e = engine;
    this.time = 0;
  }
  start() {}
  update(dt) {
    this.time += dt;
  }
  shoot() {}
  end() {
    this.e.clearTargets();
  }
}

// ---------- click drills ----------

class FlickScenario extends Scenario {
  kind = 'flick';
  fast = 0.25; // kill time (s) that earns the full speed bonus
  slow = 1.0; // kill time (s) that earns no speed bonus
  measureOvershoot = false;

  constructor(engine) {
    super(engine);
    this.shots = 0;
    this.hits = 0;
    this.points = 0;
    this.ttk = [];
    this.flicks = 0;
    this.overshoots = 0;
  }

  spawn(pos, radius) {
    const t = this.e.addTarget(pos, radius, COLORS.target);
    const [ty, tp] = anglesOf(pos);
    const dy = wrap(ty - this.e.yaw);
    const dp = tp - this.e.pitch;
    Object.assign(t.data, {
      born: this.time,
      y0: this.e.yaw,
      p0: this.e.pitch,
      dy,
      dp,
      dist: Math.hypot(dy, dp),
      ang: Math.asin(Math.min(1, radius / pos.length())),
      maxProg: 0,
    });
    return t;
  }

  // How far along the line from "where you aimed" to "the target" you've
  // travelled. Above 1 (plus the target's size) means you flew past it.
  trackProgress() {
    for (const t of this.e.targets) {
      const d = t.data;
      if (!(d.dist > 0)) continue;
      const ay = wrap(this.e.yaw - d.y0);
      const ap = this.e.pitch - d.p0;
      const prog = (ay * d.dy + ap * d.dp) / (d.dist * d.dist);
      if (prog > d.maxProg) d.maxProg = prog;
    }
  }

  update(dt) {
    super.update(dt);
    if (this.measureOvershoot) this.trackProgress();
  }

  shoot() {
    this.shots++;
    const t = this.e.raycast();
    if (!t) {
      sfx.miss();
      return;
    }
    this.hits++;
    const ttk = this.killTime(t);
    this.ttk.push(ttk);
    this.points += 100 + 100 * clamp((this.slow - ttk) / (this.slow - this.fast), 0, 1);
    const d = t.data;
    if (this.measureOvershoot && d.dist >= 4 * DEG) {
      this.flicks++;
      if (d.maxProg > 1 + d.ang / d.dist) this.overshoots++;
    }
    this.e.removeTarget(t);
    sfx.hit();
    this.e.onFeedback?.('hit');
    this.afterKill(t);
  }

  killTime(t) {
    return this.time - t.data.born;
  }

  afterKill() {}

  accuracy() {
    return this.shots ? this.hits / this.shots : 0;
  }

  score(duration) {
    return Math.round(this.points * this.accuracy() * (60 / duration));
  }

  hud(duration) {
    return { score: this.score(duration), stat: this.shots ? `${Math.round(this.accuracy() * 100)}% accuracy` : '' };
  }

  result(duration) {
    return {
      kind: 'flick',
      score: this.score(duration),
      acc: this.accuracy(),
      hits: this.hits,
      shots: this.shots,
      kps: this.hits / duration,
      ttk: this.ttk.length ? mean(this.ttk) * 1000 : null,
      overshoot: this.flicks >= 5 ? this.overshoots / this.flicks : null,
    };
  }
}

class GridFlick extends FlickScenario {
  fast = 0.25;
  slow = 0.9;

  start() {
    this.cells = [];
    for (let c = 0; c < 5; c++) {
      for (let r = 0; r < 4; r++) this.cells.push({ x: (c - 2) * 3.2, y: -1.6 + r * 2.4 });
    }
    this.lastKill = this.time;
    for (let i = 0; i < 3; i++) this.spawnCell(null);
  }

  spawnCell(exclude) {
    const used = new Set([...this.e.targets].map((t) => t.data.cell));
    const free = this.cells.filter((c) => !used.has(c) && c !== exclude);
    const cell = free[Math.floor(Math.random() * free.length)];
    const t = this.spawn(new THREE.Vector3(cell.x, cell.y, -20), 0.75);
    t.data.cell = cell;
  }

  // With three targets up, "time since your previous kill" is what matters.
  killTime() {
    const v = this.time - this.lastKill;
    this.lastKill = this.time;
    return v;
  }

  afterKill(t) {
    this.spawnCell(t.data.cell);
  }
}

class WideFlick extends FlickScenario {
  fast = 0.3;
  slow = 1.1;
  measureOvershoot = true;

  start() {
    this.next();
  }

  next() {
    let pos;
    for (let tries = 0; tries < 40; tries++) {
      pos = posAt(rand(-55, 55), rand(-6, 18), 22);
      const [ty, tp] = anglesOf(pos);
      if (Math.hypot(wrap(ty - this.e.yaw), tp - this.e.pitch) >= 18 * DEG) break;
    }
    this.spawn(pos, 0.6);
  }

  afterKill() {
    this.next();
  }
}

class MicroPrecision extends FlickScenario {
  fast = 0.2;
  slow = 0.8;

  start() {
    this.cy = 0;
    this.cp = 4;
    this.next();
  }

  next() {
    const a = rand(0, Math.PI * 2);
    const d = rand(3, 9);
    this.cy = clamp(this.cy + Math.cos(a) * d, -25, 25);
    this.cp = clamp(this.cp + Math.sin(a) * d * 0.6, -4, 14);
    this.spawn(posAt(this.cy, this.cp, 20), 0.32);
  }

  afterKill() {
    this.next();
  }
}

// ---------- tracking drills ----------

class TrackScenario extends Scenario {
  kind = 'track';
  radius = 0.6;

  constructor(engine) {
    super(engine);
    this.onTime = 0;
    this.on = false;
  }

  start() {
    this.t = this.e.addTarget(this.initialPosition(), this.radius, COLORS.track);
  }

  update(dt) {
    super.update(dt);
    this.move(dt, this.t.mesh.position);
    const on = this.e.raycast() === this.t;
    if (on) this.onTime += dt;
    if (on !== this.on) {
      this.on = on;
      const m = this.t.mesh.material;
      const c = on ? COLORS.on : COLORS.track;
      m.color.set(c);
      m.emissive.set(c);
      m.emissiveIntensity = on ? 0.7 : 0.3;
    }
  }

  fraction() {
    return this.time > 0 ? this.onTime / this.time : 0;
  }

  hud() {
    return { score: Math.round(this.fraction() * 1000), stat: `${Math.round(this.fraction() * 100)}% on target` };
  }

  result() {
    return { kind: 'track', score: Math.round(this.fraction() * 1000), onTarget: this.fraction(), acc: null };
  }
}

// Strafes left/right with instant direction changes and short stops, like an
// enemy spamming A-D.
class StrafeTrack extends TrackScenario {
  radius = 0.5;

  initialPosition() {
    this.vx = 7 * (Math.random() < 0.5 ? -1 : 1);
    this.flip = rand(0.3, 0.8);
    this.stop = 0;
    return new THREE.Vector3(rand(-3, 3), 0.4, -15);
  }

  move(dt, p) {
    if (this.stop > 0) {
      this.stop -= dt;
      return;
    }
    p.x += this.vx * dt;
    this.flip -= dt;
    const out = Math.abs(p.x) > 8;
    if (this.flip <= 0 || out) {
      const dir = out ? -Math.sign(p.x) : -Math.sign(this.vx);
      this.vx = dir * rand(5.5, 9);
      this.flip = rand(0.25, 0.9);
      if (!out && Math.random() < 0.2) this.stop = rand(0.12, 0.35);
    }
  }
}

// Glides around smoothly in two dimensions.
class SmoothTrack extends TrackScenario {
  radius = 0.7;

  initialPosition() {
    this.v = new THREE.Vector3();
    this.want = new THREE.Vector3();
    this.retarget = 0;
    return new THREE.Vector3(0, 1.5, -16);
  }

  move(dt, p) {
    this.retarget -= dt;
    if (this.retarget <= 0) {
      const a = rand(0, Math.PI * 2);
      const s = rand(4, 8.5);
      this.want.set(Math.cos(a) * s, Math.sin(a) * s * 0.55, 0);
      this.retarget = rand(0.5, 1.4);
    }
    if ((p.x > 9 && this.want.x > 0) || (p.x < -9 && this.want.x < 0)) this.want.x *= -1;
    if ((p.y > 6 && this.want.y > 0) || (p.y < -2 && this.want.y < 0)) this.want.y *= -1;
    this.v.lerp(this.want, 1 - Math.exp(-3.5 * dt));
    p.addScaledVector(this.v, dt);
  }
}

// ---------- tactical drills (Valorant / CS2 style) ----------
//
// Scale: 1 unit is about 0.34 m. Your eyes are 5 units above the floor, so an
// enemy standing on the floor has its head right at your eye level, and heads
// are close to their real size for the distance. Only headshots kill.

const HEAD_R = 0.32;
const HEAD_Y = 5; // head centre above the feet
const BODY_R = 0.6;
const BODY_H = 4.45; // body from the feet up to the shoulders
const ENEMY = { head: '#ff5a47', body: '#c4473b' };

class Enemy {
  constructor(engine, x, z, feetY = FLOOR) {
    this.e = engine;
    this.x = x;
    this.z = z;
    this.feetY = feetY;
    this.standY = FLOOR + HEAD_Y; // where the head is once standing up
    this.head = engine.addTarget(new THREE.Vector3(), HEAD_R, ENEMY.head, 0.45);
    this.body = engine.addBody(new THREE.Vector3(), BODY_R, BODY_H / 2, ENEMY.body);
    this.head.data = { part: 'head', enemy: this };
    this.body.data = { part: 'body', enemy: this };
    this.script = null;
    this.sync();
  }

  get headPos() {
    return this.head.mesh.position;
  }

  sync() {
    this.head.mesh.position.set(this.x, this.feetY + HEAD_Y, this.z);
    this.body.mesh.position.set(this.x, this.feetY + BODY_H / 2, this.z);
  }

  /** True when the centre or an edge of the head can be seen. */
  visible() {
    const p = this.headPos;
    if (this.e.canSee(p)) return true;
    for (const [dx, dy] of [[0.8, 0], [-0.8, 0], [0, 0.8]]) {
      if (this.e.canSee(_p.set(p.x + dx * HEAD_R, p.y + dy * HEAD_R, p.z))) return true;
    }
    return false;
  }

  remove(effect) {
    this.e.removeTarget(this.head, effect === 'kill' ? 'burst' : 'fade');
    this.e.removeTarget(this.body, 'fade');
  }
}

// Enemy movement: steps that either move to x / feetY at a speed, or wait.
class Script {
  constructor(steps) {
    this.steps = steps;
    this.i = 0;
    this.t = 0;
  }

  get finished() {
    return this.i >= this.steps.length;
  }

  update(en, dt) {
    while (dt > 1e-9 && !this.finished) {
      const s = this.steps[this.i];
      if (s.wait != null) {
        const left = s.wait - this.t;
        if (dt < left) {
          this.t += dt;
          break;
        }
        dt -= left;
        this.t = 0;
        this.i++;
        s.then?.();
        continue;
      }
      const tx = s.x ?? en.x;
      const ty = s.y ?? en.feetY;
      const dx = tx - en.x;
      const dy = ty - en.feetY;
      const dist = Math.hypot(dx, dy);
      const step = s.speed * dt;
      if (dist <= step) {
        en.x = tx;
        en.feetY = ty;
        dt -= dist / s.speed;
        this.i++;
        s.then?.();
      } else {
        en.x += (dx / dist) * step;
        en.feetY += (dy / dist) * step;
        dt = 0;
      }
    }
    en.sync();
  }
}

/** Short A-D strafes around x that last about `time` seconds. */
function adad(x, time, width = 1.1, speed = 9) {
  const steps = [];
  let cur = x;
  let t = 0;
  let dir = Math.random() < 0.5 ? 1 : -1;
  while (t < time) {
    const nx = x + dir * rand(0.4, 1) * width;
    t += Math.abs(nx - cur) / speed;
    steps.push({ x: nx, speed });
    if (Math.random() < 0.3) {
      const w = rand(0.08, 0.2);
      steps.push({ wait: w });
      t += w;
    }
    cur = nx;
    dir = -dir;
  }
  steps.push({ wait: 10 });
  return steps;
}

/**
 * The x where something at depth z (behind `box`) starts to show past the
 * box's edge, seen from (camX, 0, 0). side: +1 right edge, -1 left edge.
 */
function edgeLine(box, side, z, camX = 0) {
  const ex = side > 0 ? box.max.x : box.min.x;
  const xs = [box.max.z, box.min.z].map((zc) => camX + (ex - camX) * (z / zc));
  return side > 0 ? Math.max(...xs) : Math.min(...xs);
}

// One enemy at a time. A duel starts when the enemy's head comes into view:
// kill it (headshot) before its timer runs out, or you lose the duel.
class DuelScenario extends Scenario {
  kind = 'duel';
  fast = 0.3; // time to kill (s) that earns the full speed bonus
  slow = 0.9; // time to kill (s) that earns no speed bonus
  measurePlacement = false;

  constructor(engine) {
    super(engine);
    this.shots = 0;
    this.heads = 0;
    this.bodies = 0;
    this.walls = 0;
    this.lost = 0;
    this.points = 0;
    this.ttk = [];
    this.placement = [];
    this.enemy = null;
    this.nextAt = 0;
    this.endedAt = 0;
  }

  /** A box standing on `base`, centred on x/z. */
  wall(x, z, w, d, h, base = FLOOR) {
    return this.e.addBox({ x: x - w / 2, y: base, z: z - d / 2 }, { x: x + w / 2, y: base + h, z: z + d / 2 });
  }

  start() {
    this.nextAt = this.time + rand(0.5, 1);
  }

  ready() {
    return true;
  }

  update(dt) {
    super.update(dt);
    const en = this.enemy;
    if (!en) {
      if (this.time >= this.nextAt && this.ready()) this.enemy = this.spawn();
      return;
    }
    en.script?.update(en, dt);
    const vis = en.visible();
    if (vis && !en.inSight) {
      en.inSight = true;
      en.seenAt = this.time; // a new exposure: time to kill counts from here
      if (!en.spotted) {
        en.spotted = true;
        this.firstSight(en);
      }
    } else if (!vis && en.inSight) {
      en.inSight = false;
    }
    if (en.armed && vis && en.armedAt == null) en.armedAt = this.time;
    if (en.armedAt != null && this.time - en.armedAt > en.window) this.loseDuel(en);
  }

  // How far your crosshair was from head height when the enemy showed up.
  firstSight(en) {
    if (!this.measurePlacement) return;
    const p = en.headPos;
    const o = this.e.pos;
    const want = Math.atan2(en.standY - o.y, Math.hypot(p.x - o.x, p.z - o.z));
    this.placement.push(Math.abs(this.e.pitch - want) / DEG);
  }

  shotDir() {
    return this.e.forward();
  }

  shoot() {
    this.shots++;
    const hit = this.e.cast(this.shotDir());
    const part = hit.target?.data.part;
    if (part === 'head') {
      this.kill(hit.target.data.enemy);
      return;
    }
    if (part === 'body') {
      this.bodies++;
      this.e.spark(hit.point, ENEMY.head, 0.12);
      sfx.body();
      this.e.onFeedback?.('body');
      return;
    }
    if (hit.cover) {
      this.walls++;
      this.e.spark(hit.point);
    }
    sfx.miss();
  }

  kill(en) {
    this.heads++;
    const ttk = this.time - (en.seenAt ?? this.time);
    this.ttk.push(ttk);
    this.points += 100 + 100 * clamp((this.slow - ttk) / (this.slow - this.fast), 0, 1);
    en.remove('kill');
    sfx.headshot();
    this.e.onFeedback?.('hit');
    this.endDuel(rand(0.35, 0.8));
  }

  loseDuel(en) {
    this.lost++;
    en.remove('fade');
    sfx.hurt();
    this.e.onFeedback?.('hurt');
    this.endDuel(rand(0.6, 1));
  }

  endDuel(pause) {
    this.enemy = null;
    this.endedAt = this.time;
    this.nextAt = this.time + pause;
  }

  accuracy() {
    return this.shots ? this.heads / this.shots : 0;
  }

  score(duration) {
    return Math.round(this.points * this.accuracy() * (60 / duration));
  }

  hud(duration) {
    const kills = `${this.heads} kill${this.heads === 1 ? '' : 's'}`;
    return { score: this.score(duration), stat: this.shots ? `${kills} · ${Math.round(this.accuracy() * 100)}% headshots` : kills };
  }

  extra() {
    return {};
  }

  result(duration) {
    return {
      kind: 'duel',
      score: this.score(duration),
      acc: this.accuracy(),
      hits: this.heads,
      shots: this.shots,
      lost: this.lost,
      bodies: this.bodies,
      walls: this.walls,
      ttk: this.ttk.length ? mean(this.ttk) * 1000 : null,
      placement: this.placement.length >= 3 ? mean(this.placement) : null,
      ...this.extra(),
    };
  }

  end() {
    super.end();
    this.e.clearProps();
  }
}

// Enemies swing out from behind two walls, or stand up behind a crate.
class AngleHold extends DuelScenario {
  fast = 0.3;
  slow = 0.85;
  measurePlacement = true;

  prepare() {
    const left = this.wall(-11, -26, 7, 2.5, 9);
    const right = this.wall(13, -21, 6, 2.5, 9);
    const crate = this.wall(1.5, -32, 5, 4, 3.4);
    this.spots = [
      { box: left, side: 1 },
      { box: left, side: -1 },
      { box: right, side: -1 },
      { box: right, side: 1 },
      { box: crate, pop: true },
    ];
    this.last = null;
  }

  spawn() {
    const spot = pick(this.spots.filter((s) => s !== this.last));
    this.last = spot;
    const wait = { wait: rand(0.3, 1.4) };
    let en;
    if (spot.pop) {
      // Crouched behind the crate (feet below the floor), then stands up.
      const z = spot.box.min.z - rand(1.2, 2.2);
      const x = rand(spot.box.min.x + 1.2, spot.box.max.x - 1.2);
      en = new Enemy(this.e, x, z, FLOOR - 2.8);
      en.script = new Script([wait, { y: FLOOR, speed: 10 }, ...adad(x, 3, 0.9, 7)]);
    } else {
      const z = spot.box.min.z - rand(1.2, 3);
      const line = edgeLine(spot.box, spot.side, z);
      const out = line + spot.side * rand(1.6, 3.2);
      en = new Enemy(this.e, line - spot.side * (BODY_R + 0.5), z);
      const after = Math.random() < 0.5 ? [{ wait: 10 }] : adad(out, 3);
      en.script = new Script([wait, { x: out, speed: 14 }, ...after]);
    }
    en.armed = true;
    en.window = rand(0.85, 1.2);
    return en;
  }
}

// Enemies shoulder-peek out of a pillar a few times, then swing for real.
// Only the real swing is a duel; shooting at the jiggles mostly hits the pillar.
class JigglePeek extends DuelScenario {
  fast = 0.25;
  slow = 0.75;
  measurePlacement = true;

  prepare() {
    this.pillars = [this.wall(-9, -20, 3, 3, 11), this.wall(2, -30, 3.5, 3.5, 11), this.wall(12, -24, 3, 3, 11)];
  }

  spawn() {
    const box = pick(this.pillars);
    const side = Math.random() < 0.5 ? -1 : 1;
    const z = box.min.z - rand(1.2, 2);
    const line = edgeLine(box, side, z);
    const hidden = line - side * (BODY_R + 0.45);
    const en = new Enemy(this.e, hidden, z);
    const steps = [{ wait: rand(0.3, 0.9) }];
    const jiggles = 1 + Math.floor(Math.random() * 3);
    for (let i = 0; i < jiggles; i++) {
      steps.push(
        { x: line + side * rand(0.25, 0.55), speed: 12 },
        { wait: rand(0.03, 0.09) },
        { x: hidden, speed: 12 },
        { wait: rand(0.35, 0.8) },
      );
    }
    const out = line + side * rand(2, 3.2);
    steps.push({ wait: 0, then: () => (en.armed = true) }, { x: out, speed: 14 }, ...adad(out, 3, 1, 8));
    en.script = new Script(steps);
    en.window = rand(0.7, 0.95);
    return en;
  }
}

// Ground movement in the style of tactical shooters: friction, acceleration
// toward the key you hold, and shots that go wide above a quarter of top speed.
export const MOVE = { max: 16, accel: 88, friction: 4.5, stop: 5.1, accurate: 4, lane: 8, cover: 2.2 };

// You hide behind a wall, strafe out with A/D, stop, and take the duel.
class CounterStrafe extends DuelScenario {
  fast = 0.4;
  slow = 1.1;

  constructor(engine) {
    super(engine);
    this.v = 0;
    this.moving = 0;
    this.stopShots = [];
    this.stoppedAt = null;
    this.cue = null;
  }

  prepare() {
    this.cover = this.wall(0, -6.5, 7, 1.2, 10);
    this.wall(-11, -31, 4, 4, 3);
    this.wall(10, -36, 5, 3, 4.5);
    this.wall(-2, -41, 7, 2, 6);
  }

  start() {
    this.nextAt = this.time + 0.4;
  }

  inCover() {
    return Math.abs(this.e.pos.x) <= MOVE.cover;
  }

  ready() {
    return this.inCover();
  }

  // Can any part of an enemy standing at x/z be seen from (camX, 0, 0)?
  exposedFrom(x, z, camX) {
    _cam.set(camX, 0, 0);
    const head = FLOOR + HEAD_Y;
    const pts = [[0, head], [HEAD_R, head], [-HEAD_R, head], [BODY_R, FLOOR + 3], [-BODY_R, FLOOR + 3], [BODY_R, FLOOR + 0.5], [-BODY_R, FLOOR + 0.5]];
    return pts.some(([dx, y]) => this.e.canSee(_p.set(x + dx, y, z), _cam));
  }

  spawn() {
    const side = Math.random() < 0.5 ? -1 : 1;
    let spot = null;
    for (let i = 0; i < 40 && !spot; i++) {
      const z = rand(-34, -22);
      const x = side * rand(0.5, 7);
      const hidden = [-MOVE.cover, 0, MOVE.cover].every((c) => !this.exposedFrom(x, z, c));
      const peekable = this.e.canSee(_p.set(x, FLOOR + HEAD_Y, z), _cam.set(side * 6.5, 0, 0));
      if (hidden && peekable) spot = [x, z];
    }
    const en = new Enemy(this.e, ...(spot || [side * 4, -28]));
    en.armed = true;
    en.window = rand(0.75, 1);
    // Light up the edge of the wall they're behind.
    const c = this.cover;
    const ex = side > 0 ? c.max.x : c.min.x;
    this.cue = this.e.addBox(
      { x: side > 0 ? ex - 0.16 : ex, y: FLOOR, z: c.max.z },
      { x: side > 0 ? ex : ex + 0.16, y: c.max.y, z: c.max.z + 0.04 },
      { glow: ENEMY.head },
    );
    return en;
  }

  endDuel(pause) {
    super.endDuel(pause);
    if (this.cue) this.e.removeBox(this.cue);
    this.cue = null;
  }

  held() {
    const k = this.e.keys;
    return { l: k.has('KeyA') || k.has('ArrowLeft'), r: k.has('KeyD') || k.has('ArrowRight') };
  }

  update(dt) {
    const { l, r } = this.held();
    const wish = (r ? 1 : 0) - (l ? 1 : 0);
    const before = Math.abs(this.v);
    if (before > 0) {
      const drop = Math.max(before, MOVE.stop) * MOVE.friction * dt;
      this.v *= Math.max(0, before - drop) / before;
    }
    if (wish) {
      const add = MOVE.max - this.v * wish;
      if (add > 0) this.v += wish * Math.min(add, MOVE.accel * dt);
    }
    const p = this.e.pos;
    p.x += this.v * dt;
    if (Math.abs(p.x) > MOVE.lane) {
      p.x = Math.sign(p.x) * MOVE.lane;
      this.v = 0;
    }
    if (before > MOVE.accurate && Math.abs(this.v) <= MOVE.accurate) this.stoppedAt = this.time + dt;
    super.update(dt);
    if (this.cue) this.cue.mesh.material.opacity = 0.55 + 0.4 * Math.sin(this.time * 9);
  }

  shotDir() {
    const e = this.e;
    const speed = Math.abs(this.v);
    if (speed <= MOVE.accurate) {
      if (this.stoppedAt != null && this.time - this.stoppedAt < 0.6) this.stopShots.push(this.time - this.stoppedAt);
      this.stoppedAt = null;
      return e.forward();
    }
    this.moving++;
    e.onFeedback?.('moving');
    const spread = (0.6 + 4.4 * Math.min(1, (speed - MOVE.accurate) / (MOVE.max - MOVE.accurate))) * DEG;
    const r = spread * Math.sqrt(Math.random());
    const a = rand(0, Math.PI * 2);
    return e.dirAt(e.yaw + (r * Math.cos(a)) / Math.max(0.2, Math.cos(e.pitch)), e.pitch + r * Math.sin(a));
  }

  hud(duration) {
    const h = super.hud(duration);
    const { l, r } = this.held();
    h.move = clamp(this.v / MOVE.max, -1, 1);
    h.ok = Math.abs(this.v) <= MOVE.accurate;
    h.keyL = l;
    h.keyR = r;
    h.msg = !this.enemy && !this.inCover() && this.time - this.endedAt > 0.5 ? 'Back to cover' : '';
    return h;
  }

  extra() {
    return {
      moving: this.shots ? this.moving / this.shots : null,
      stopShot: this.stopShots.length >= 3 ? mean(this.stopShots) * 1000 : null,
    };
  }
}

// `group` sorts the menu, `tip` shows during the countdown, `how` on the start card.
// {L} and {R} become the player's strafe keys (A/D, or Q/D on AZERTY).
export const SCENARIOS = {
  angle: {
    cls: AngleHold, kind: 'duel', group: 'tactical', tag: 'Tactical', name: 'Angle Hold', short: 'Enemies swing out of cover',
    how: 'Enemies swing out from behind cover, one at a time. Keep your crosshair at head height and shoot first. Only headshots kill.',
    tip: 'Crosshair at head height · headshots only',
  },
  jiggle: {
    cls: JigglePeek, kind: 'duel', group: 'tactical', tag: 'Tactical', name: 'Jiggle Peek', short: 'Wait for the real swing',
    how: 'Enemies jiggle in and out of cover before they swing. Don\'t shoot the wall: hit them when they commit. Only headshots kill.',
    tip: 'Don\'t shoot the wall · wait for the swing',
  },
  cstrafe: {
    cls: CounterStrafe, kind: 'duel', group: 'tactical', tag: 'Movement', name: 'Counter-Strafe', short: 'Peek, stop, then shoot', keys: true,
    how: 'Strafe out of cover with {L} and {R}. Tap the opposite key to stop, then shoot: shots on the move go wide. The glowing edge shows where the enemy is.',
    tip: '{L} / {R} to strafe · stop before you shoot',
  },
  grid: {
    cls: GridFlick, kind: 'flick', group: 'aim', tag: 'Flicking', name: 'Grid Flick', short: 'Three targets at once',
    how: 'Three targets are always up. Clear them as fast as you can. Misses cut your score.',
    tip: 'Fast and clean · misses cost points',
  },
  wide: {
    cls: WideFlick, kind: 'flick', group: 'aim', tag: 'Flicking', name: 'Wide Flick', short: 'Big-angle flicks',
    how: 'One target at a time, often off-screen. Flick to it and click.',
    tip: 'Flick, click, next',
  },
  micro: {
    cls: MicroPrecision, kind: 'flick', group: 'aim', tag: 'Precision', name: 'Micro Precision', short: 'Tiny head-sized targets',
    how: 'Small, head-sized targets that appear close to each other. Make small, controlled corrections.',
    tip: 'Small, controlled corrections',
  },
  strafe: {
    cls: StrafeTrack, kind: 'track', group: 'aim', tag: 'Tracking', name: 'Strafe Track', short: 'A-D strafing target',
    how: 'The target strafes left and right. Keep your crosshair on it. No clicking needed.',
    tip: 'Stay on it · no clicking',
  },
  smooth: {
    cls: SmoothTrack, kind: 'track', group: 'aim', tag: 'Tracking', name: 'Smooth Track', short: 'Smooth gliding target',
    how: 'The target glides around. Keep your crosshair on it. No clicking needed.',
    tip: 'Stay on it · no clicking',
  },
};
