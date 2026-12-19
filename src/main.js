import '@fontsource-variable/inter';
import '@fontsource-variable/unbounded';
import '@fontsource-variable/jetbrains-mono';
import './style.css';
import { Engine } from './engine.js';
import { Runner } from './runner.js';
import { SCENARIOS } from './scenarios.js';
import { findSensitivity, FINDER_FLICK, FINDER_TRACK, RANGE } from './finder.js';
import { GAMES, gameById, yawOf, cm360, sensFor, radPerCount, fmtSens, roundTo } from './games.js';
import { loadState, saveState, record, best, average, history } from './storage.js';
import { createSquads, returningFromLogin } from './squads.js';
import { postOnX, shareImage, shareButtons } from './share.js';
import * as sfx from './audio.js';

const $ = (sel) => document.querySelector(sel);
const pct = (x) => `${Math.round(x * 100)}%`;
const signedPct = (x) => `${x >= 0 ? '+' : '−'}${Math.round(Math.abs(x) * 100)}%`;
const fmtInt = (n) => Math.round(n).toLocaleString('en-US');
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

const state = loadState();
const engine = new Engine($('#stage'));
const runner = new Runner(engine, { showPlay, overlay, hud });
if (import.meta.env.DEV) window.__app = { engine, runner, state };

const P = () => state.profile;
const game = () => gameById(P().game);
const currentCm = () => cm360(P().sens, P().dpi, yawOf(P()));
const rpc = (cm) => radPerCount(cm, P().dpi);

let convertDpi = null; // DPI typed into the converter, if different from the profile
let retry = null; // re-runs the last drill or warmup
let finderPick = null; // cm/360 offered on the finder result screen
let finderAvg = null;
let modalPick = null;
let shareData = null; // { text, card } for the result on screen

// ---------------------------------------------------------------- theme

const THEME_KEY = 'lobby-ready/theme';
const theme = () => document.documentElement.dataset.theme || 'light';

function setTheme(t) {
  // Switch in one go: with transitions on, some colours fade and look wrong for a moment.
  const root = document.documentElement;
  root.classList.add('theme-switching');
  requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
  root.dataset.theme = t;
  try {
    localStorage.setItem(THEME_KEY, t);
  } catch {
    // private mode: the switch still works for this visit
  }
  renderThemeButton();
}

function renderThemeButton() {
  const label = theme() === 'light' ? 'Switch to dark theme' : 'Switch to light theme';
  const b = $('#theme-btn');
  b.setAttribute('aria-label', label);
  b.title = label;
  $('#theme-color').content = theme() === 'light' ? '#f3f4f0' : '#0b0c0f';
}

const ROUTINES = {
  // Tactical shooters: wake up the flicks, then duels from cover and counter-strafing.
  tactical: [['grid', 35], ['micro', 35], ['angle', 40], ['jiggle', 40], ['cstrafe', 45]],
  // Hero / battle-royale shooters: more tracking.
  tracking: [['smooth', 40], ['strafe', 40], ['grid', 40], ['wide', 35], ['smooth', 30]],
};

/** Warmup length in minutes, to the nearest half minute (3 s countdown per drill). */
const routineMinutes = (g) => Math.round(ROUTINES[g.style].reduce((s, [, d]) => s + d + 3, 0) / 30) / 2;

// Broad ranges most players of these games sit in. Context for the dial, not a rule.
const TYPICAL = { tactical: [30, 60], tracking: [20, 40] };

// Labels for the strafe keys. Movement uses physical key positions like games
// do, so on an AZERTY keyboard the "A" position is the Q key.
const keyNames = { L: 'A', R: 'D' };
navigator.keyboard?.getLayoutMap?.()
  .then((map) => {
    keyNames.L = (map.get('KeyA') || 'A').toUpperCase();
    keyNames.R = (map.get('KeyD') || 'D').toUpperCase();
  })
  .catch(() => {});
const keyText = (s = '') => s.replaceAll('{L}', keyNames.L).replaceAll('{R}', keyNames.R);

// ---------------------------------------------------------------- helpers

/** Animates a number in an element from its last value to `to`. */
function tween(el, to, decimals = 0, dur = 700) {
  if (!el) return;
  const from = Number(el.dataset.v ?? 0);
  el.dataset.v = to;
  cancelAnimationFrame(el._raf);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = decimals ? to.toFixed(decimals) : fmtInt(to);
    return;
  }
  const t0 = performance.now();
  const step = (now) => {
    // A frame's timestamp can be a little before t0: clamp, or the number dips below the start.
    const k = Math.min(1, Math.max(0, (now - t0) / dur));
    const v = from + (to - from) * (1 - (1 - k) ** 3);
    el.textContent = decimals ? v.toFixed(decimals) : fmtInt(v);
    if (k < 1) el._raf = requestAnimationFrame(step);
  };
  el._raf = requestAnimationFrame(step);
}

const meter = (level) => [1, 2, 3].map((i) => `<i class="${i <= level ? 'on' : ''}"></i>`).join('');

function verdictOf(delta) {
  if (delta == null) {
    return { level: 2, state: 'Warm', title: 'Warmup done', msg: 'First warmup saved. Next time you\'ll see how the day compares with your usual level.' };
  }
  if (delta >= 0.03) return { level: 3, state: 'Locked in', title: 'Locked in', msg: `You're <b>${pct(delta)} above</b> your usual level. Go queue.` };
  if (delta >= -0.07) return { level: 2, state: 'Ready', title: 'Ready', msg: 'You\'re at your normal level. Good to go.' };
  return { level: 1, state: 'Below par', title: 'Not quite there', msg: `You're <b>${pct(-delta)} below</b> your usual level. Run another block, or play your first round safe.` };
}

const GRADES = [
  [0.1, 'S', 'Way above your average'],
  [0.03, 'A', 'Above your average'],
  [-0.03, 'B', 'On your average'],
  [-0.1, 'C', 'A bit under your average'],
  [-Infinity, 'D', 'Off day'],
];
const gradeOf = (delta) => (delta == null ? null : GRADES.find(([t]) => delta >= t));

const dayKey = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

function timeAgo(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

function rawLine() {
  if (engine.rawInput === true) return 'Raw mouse input is on: Windows mouse acceleration is skipped, so turns match your game.';
  if (engine.rawInput === false) return 'This browser can\'t skip Windows mouse acceleration. Use Chrome or Edge, or turn off "Enhance pointer precision" in Windows.';
  return 'Works best in Chrome or Edge: they skip Windows mouse acceleration, so turns match your game. Checked when your first drill starts.';
}

// ---------------------------------------------------------------- profile

function applyProfile() {
  engine.setFov(P().fov);
  engine.inputScale = P().inputScale;
  sfx.setVolume(P().volume);
  document.documentElement.style.setProperty('--xhair', P().crosshair);
}

function commit() {
  saveState(state);
  applyProfile();
  renderMenu();
}

function fillInputs() {
  const p = P();
  $('#f-sens').value = p.sens;
  $('#f-dpi').value = p.dpi;
  $('#f-yaw').value = p.customYaw;
  $('#f-fov').value = p.fov;
  $('#f-scale').value = p.inputScale;
  $('#f-vol').value = p.volume;
  $('#f-xhair').value = p.crosshair;
}

// The cm/360 you chose is kept as `feelCm`. Game switches convert from it,
// not from the sens shown, so rounding (Apex and OW2 use 2 decimals) can't
// pile up: Valorant 0.4 → Apex → back gives 0.4 again, not 0.399.
const FEEL_KEYS = new Set(['sens', 'dpi', 'customYaw']);
function rememberFeel() {
  const cm = currentCm();
  P().feelCm = Number.isFinite(cm) ? cm : undefined;
}
const feel = () => (Number.isFinite(P().feelCm) ? P().feelCm : currentCm());

function bindNumber(sel, key, min = 0, max = Infinity) {
  $(sel).addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (Number.isFinite(v) && v > min && v <= max) {
      P()[key] = v;
      if (FEEL_KEYS.has(key)) rememberFeel();
      commit();
    }
  });
}

// Switching game keeps the same feel: the sens is converted, not reset.
function setGame(id) {
  if (id === P().game) return;
  const cm = feel();
  P().feelCm = cm;
  P().game = id;
  const g = game();
  const s = sensFor(cm, P().dpi, yawOf(P()));
  P().sens = Number.isFinite(s) ? roundTo(s, g.decimals) : g.sens;
  P().fov = g.fov;
  fillInputs();
  commit();
  toast(`Same feel in ${g.custom ? 'your game' : g.name}: ${fmtSens(P().sens, g.decimals)}`);
}

function initMenu() {
  buildDial();
  fillInputs();
  $('#game-chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-game]');
    if (b) setGame(b.dataset.game);
  });
  bindNumber('#f-sens', 'sens');
  bindNumber('#f-dpi', 'dpi', 50, 64000);
  bindNumber('#f-yaw', 'customYaw', 0, 10);
  bindNumber('#f-fov', 'fov', 30, 160);
  bindNumber('#f-scale', 'inputScale', 0.05, 10);
  $('#f-vol').addEventListener('input', (e) => {
    P().volume = parseFloat(e.target.value);
    commit();
  });
  $('#f-vol').addEventListener('change', () => sfx.hit());
  $('#f-xhair').addEventListener('input', (e) => {
    P().crosshair = e.target.value;
    commit();
  });
  $('#f-cdpi').addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    convertDpi = v > 0 ? v : null;
    renderConvert();
  });
  $('#scenario-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-id]');
    if (b) start(() => playDrill(b.dataset.id));
  });
  $('#convert-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-copy]');
    if (b) copy(b.dataset.copy);
  });
}

// ---------------------------------------------------------------- home

function renderMenu() {
  const p = P();
  const g = game();
  $('#game-chips').innerHTML = GAMES.map(
    (x) => `<button class="chip-btn${x.id === p.game ? ' on' : ''}" data-game="${x.id}" title="${x.name}">${x.short}</button>`,
  ).join('');
  $('#game-name').innerHTML = g.custom ? 'Other game · <b>enter its yaw below</b>' : `Playing <b>${g.name}</b>`;
  $('#f-yaw-wrap').hidden = !g.custom;
  $('#f-cdpi').placeholder = p.dpi;

  $('#warmup-desc').textContent = `${ROUTINES[g.style].length} drills · ${routineMinutes(g)} min · tuned for ${g.custom ? 'your game' : g.name}`;

  renderStatus();
  updateDial();
  renderConvert();
  renderToday();
  renderDrills();
  const live = squads.liveCount();
  $('#squad-cta').textContent = live == null ? 'Squad finder →' : `${live} lobbies live →`;
}

function renderStatus() {
  const el = $('#raw-status');
  el.classList.toggle('on', engine.rawInput === true);
  el.classList.toggle('off', engine.rawInput === false);
  $('#raw-chip').textContent = engine.rawInput === true ? 'Raw mouse input on' : engine.rawInput === false ? 'Mouse acceleration may apply' : 'Best in Chrome or Edge';
  el.title = rawLine();
  $('#raw-long').textContent = rawLine();
}

// The dial: a 270° gauge from 10 cm/360 (fast) to 90 cm/360 (slow).
const DIAL = { min: 10, max: 90, c: 230, r: 168 };
const dialAngle = (cm) => -135 + ((clamp(cm, DIAL.min, DIAL.max) - DIAL.min) / (DIAL.max - DIAL.min)) * 270;
const polar = (a, r) => {
  const t = (a * Math.PI) / 180;
  return [DIAL.c + r * Math.sin(t), DIAL.c - r * Math.cos(t)];
};
const arcPath = (a1, a2, r) => {
  const [x1, y1] = polar(a1, r);
  const [x2, y2] = polar(a2, r);
  return `M${x1.toFixed(2)} ${y1.toFixed(2)}A${r} ${r} 0 ${a2 - a1 > 180 ? 1 : 0} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
};

function buildDial() {
  const { c, r } = DIAL;
  let ticks = '';
  for (let v = DIAL.min; v <= DIAL.max; v++) {
    const a = dialAngle(v);
    const major = v % 10 === 0;
    const mid = v % 5 === 0;
    const [x1, y1] = polar(a, r + 10);
    const [x2, y2] = polar(a, r + (major ? 22 : mid ? 17 : 14));
    ticks += `<line x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" class="${major ? 'tk-major' : mid ? 'tk-mid' : 'tk'}"/>`;
    if (major) {
      const [lx, ly] = polar(a, r + 36);
      ticks += `<text x="${lx.toFixed(1)}" y="${ly.toFixed(1)}" class="tk-label">${v}</text>`;
    }
  }
  const full = arcPath(-135, 135, r);
  $('#dial').innerHTML = `<svg class="dial-svg" viewBox="0 0 460 460" aria-hidden="true">
      <defs>
        <radialGradient id="dialGlow"><stop offset="0" style="stop-color:var(--accent)" stop-opacity=".07"/><stop offset="1" style="stop-color:var(--accent)" stop-opacity="0"/></radialGradient>
      </defs>
      <circle cx="${c}" cy="${c}" r="${r - 6}" class="glow"/>
      <circle cx="${c}" cy="${c}" r="${r + 54}" class="orbit"/>
      <path d="${full}" class="track"/>
      <path id="dial-band" class="band"/>
      <path d="${full}" pathLength="1" class="value" id="dial-value"/>
      ${ticks}
      <text x="${c - 14}" y="${c + r - 4}" class="dial-end" text-anchor="end">← FAST</text>
      <text x="${c + 14}" y="${c + r - 4}" class="dial-end" text-anchor="start">SLOW →</text>
      <g id="dial-finder" class="finder-mark"><path d="M${c} ${c - r + 5}l6 7-6 7-6-7z"/></g>
      <g id="dial-needle" class="needle"><line x1="${c}" y1="${c - r - 26}" x2="${c}" y2="${c - r + 12}"/><circle cx="${c}" cy="${c - r}" r="5.5"/></g>
    </svg>
    <div class="dial-center">
      <div class="dial-kicker">Your sensitivity</div>
      <div class="dial-num" id="dial-num">–</div>
      <div class="dial-unit">cm/360</div>
      <div class="dial-sub" id="dial-sub"></div>
    </div>`;
}

function updateDial() {
  const cm = currentCm();
  const ok = Number.isFinite(cm);
  const frac = ok ? (clamp(cm, DIAL.min, DIAL.max) - DIAL.min) / (DIAL.max - DIAL.min) : 0;
  $('#dial-value').style.strokeDasharray = `${frac.toFixed(4)} 1`;
  $('#dial-needle').style.transform = `rotate(${ok ? dialAngle(cm) : -135}deg)`;
  const [lo, hi] = TYPICAL[game().style];
  $('#dial-band').setAttribute('d', arcPath(dialAngle(lo), dialAngle(hi), DIAL.r - 12));

  const last = state.finder[state.finder.length - 1];
  const mark = $('#dial-finder');
  mark.style.display = last ? '' : 'none';
  if (last) mark.style.transform = `rotate(${dialAngle(last.cm)}deg)`;

  if (ok) tween($('#dial-num'), cm, 1);
  else $('#dial-num').textContent = '–';
  $('#dial-sub').innerHTML = ok
    ? `<b>${(cm / 2.54).toFixed(1)}</b> in &nbsp;·&nbsp; <abbr title="Effective DPI: sens × DPI">eDPI</abbr> <b>${Math.round(P().sens * P().dpi)}</b>`
    : 'Enter your sens and DPI';
  $('#dial-legend').innerHTML = `<span><i class="sw-you"></i>You</span>
    <span><i class="sw-band"></i>Common for ${game().custom ? 'tactical games' : game().short}</span>
    ${last ? `<span><i class="sw-finder"></i>Finder ${last.cm.toFixed(1)}</span>` : ''}`;
}

function renderConvert() {
  const p = P();
  const cm = currentCm();
  const dpi = convertDpi || p.dpi;
  $('#convert-list').innerHTML = GAMES.map((g) => {
    if (g.custom && p.game !== g.id) return '';
    const val = fmtSens(sensFor(cm, dpi, g.custom ? p.customYaw : g.yaw), g.decimals);
    const copyBtn = g.command && val !== '—'
      ? `<button class="copy" data-copy="${g.command(val)}" title="Copy console command">Copy</button>`
      : '<span class="spacer"></span>';
    return `<div class="conv${g.id === p.game ? ' current' : ''}"><span class="code">${g.short}</span><span class="n">${g.custom ? 'Your game' : g.name}</span><b>${val}</b>${copyBtn}</div>`;
  }).join('');
}

/** Today's warmup state, shown on the home screen and on your squad profile. */
function readiness() {
  const todayKey = dayKey(Date.now());
  const last = [...state.warmups].reverse().find((w) => dayKey(w.t) === todayKey);
  if (!last) return { level: 0, title: 'Cold', sub: 'No warmup yet today', at: null };
  const v = verdictOf(last.delta);
  return {
    level: v.level,
    at: last.t,
    title: v.state,
    sub: last.delta == null ? `Warmed up ${timeAgo(last.t)}` : `${signedPct(last.delta)} vs usual · ${timeAgo(last.t)}`,
  };
}

/** Headshot rate and time to kill over your last 10 tactical drill runs. */
function aimStats() {
  const runs = ['angle', 'jiggle', 'cstrafe']
    .flatMap((id) => history(state, id))
    .filter((h) => h.acc != null)
    .sort((a, b) => a.t - b.t)
    .slice(-10);
  if (!runs.length) return null;
  const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const ttks = runs.map((h) => h.ttk).filter((x) => x > 0);
  return { hs: mean(runs.map((h) => h.acc)), ttk: ttks.length ? mean(ttks) : null };
}

/** Days in a row with a warmup, counting today if you've done one. */
function warmupStreak() {
  const done = new Set(state.warmups.map((w) => dayKey(w.t)));
  let streak = 0;
  const d = new Date();
  d.setHours(12, 0, 0, 0);
  if (!done.has(dayKey(d))) d.setDate(d.getDate() - 1);
  while (done.has(dayKey(d))) {
    streak++;
    d.setDate(d.getDate() - 1);
  }
  return streak;
}

function renderToday() {
  const ws = state.warmups;
  const todayKey = dayKey(Date.now());
  const { level, title, sub } = readiness();

  const done = new Set(ws.map((w) => dayKey(w.t)));
  const days = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - i);
    days.push(d);
  }
  const streak = warmupStreak();

  $('#today').innerHTML = `<div class="kicker">Today</div>
    <div class="today lvl-${level}">
      <div class="meter">${meter(level)}</div>
      <div><div class="ready-state">${title}</div><div class="ready-sub">${sub}</div></div>
    </div>
    <div class="week">${days.map((day) => `<div class="${done.has(dayKey(day)) ? 'done' : ''}${dayKey(day) === todayKey ? ' today' : ''}"><i></i><span>${'SMTWTFS'[day.getDay()]}</span></div>`).join('')}</div>
    <div class="streak">${streak ? `<b>${streak}</b>-day warmup streak` : 'Warm up today to start a streak.'}</div>`;
}

const DRILL_GROUPS = [['tactical', 'Tactical', 'Valorant · CS2'], ['aim', 'Aim', '']];

function renderDrills() {
  // The group that suits your game comes first.
  const groups = game().style === 'tactical' ? DRILL_GROUPS : [...DRILL_GROUPS].reverse();
  $('#scenario-list').innerHTML = groups.map(([group, label, sub]) => {
    const drills = Object.entries(SCENARIOS).filter(([, s]) => s.group === group);
    return `<div class="drill-group"><span>${label}</span>${sub ? `<em>${sub}</em>` : ''}</div>` + drills.map(([id, s], i) => {
      const pb = best(state, id);
      return `<button class="drill" data-id="${id}">
        <span class="idx">0${i + 1}</span>
        <span><b>${s.name}</b><small><i class="${s.kind}"></i>${s.short}</small></span>
        <span class="best${pb == null ? ' none' : ''}">${pb == null ? 'New' : `<span>Best</span>${fmtInt(pb)}`}</span>
        <span class="go">→</span>
      </button>`;
    }).join('');
  }).join('');
}

// ---------------------------------------------------------------- screens

function showScreen(id) {
  for (const el of document.querySelectorAll('.screen')) {
    const show = el.id === id;
    if (show && el.hidden) {
      el.classList.remove('enter');
      void el.offsetWidth;
      el.classList.add('enter');
    }
    el.hidden = !show;
  }
}

function leavePlay() {
  engine.unlock();
  engine.setIdle(true);
  document.body.classList.remove('playing');
  $('#hud').hidden = true;
  $('#crosshair').hidden = true;
  $('#move').hidden = true;
  $('#hurt').classList.remove('on');
  overlay(null);
  closeModal();
}

function toMenu() {
  if (runner.active) runner.quit();
  leavePlay();
  renderMenu();
  showScreen('menu');
}

let hudCache = {};
let hudDuration = 60;
function showPlay(step) {
  showScreen(null);
  closeModal();
  closeSettings();
  document.body.classList.add('playing');
  $('#hud').hidden = false;
  $('#crosshair').hidden = false;
  $('#hud-label').textContent = step.label;
  $('#hud-sub').textContent = step.sub || '';
  for (const id of ['#hitmarker', '#xh-flash', '#hurt']) $(id).classList.remove('on');
  $('#xh-msg').textContent = '';
  const keys = !!SCENARIOS[step.id].keys;
  $('#move').hidden = !keys;
  if (keys) {
    $('#move-l').textContent = keyNames.L;
    $('#move-r').textContent = keyNames.R;
  }
  hudCache = {};
  hudDuration = step.duration;
  hud(step.duration, { score: 0, stat: '' });
}

function hud(remaining, h) {
  const s = Math.ceil(remaining);
  const time = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  if (hudCache.time !== time) $('#hud-time').textContent = hudCache.time = time;
  const score = fmtInt(h.score);
  if (hudCache.score !== score) $('#hud-score').textContent = hudCache.score = score;
  if (hudCache.stat !== h.stat) $('#hud-stat').textContent = hudCache.stat = h.stat;
  const frac = (1 - remaining / hudDuration).toFixed(3);
  if (hudCache.frac !== frac) $('#hud-progress').style.transform = `scaleX(${(hudCache.frac = frac)})`;
  const msg = h.msg || '';
  if (hudCache.msg !== msg) $('#xh-msg').textContent = hudCache.msg = msg;
  if (h.move != null) {
    // Speed bar: the dot shows how fast you're strafing; inside the box you're accurate.
    const x = (h.move * 75).toFixed(1);
    if (hudCache.move !== x) $('#move-dot').style.transform = `translateX(${(hudCache.move = x)}px)`;
    $('#move').classList.toggle('ok', h.ok);
    $('#move-l').classList.toggle('on', h.keyL);
    $('#move-r').classList.toggle('on', h.keyR);
  }
}

function replay(el) {
  el.classList.remove('on');
  void el.offsetWidth;
  el.classList.add('on');
}

// Feedback from the drills: 'hit' (kill), 'body' (body shot), 'moving' (shot on the move), 'hurt' (lost duel).
engine.onFeedback = (type) => {
  if (type === 'hit' || type === 'body') {
    $('#hitmarker').classList.toggle('body', type === 'body');
    replay($('#hitmarker'));
  } else if (type === 'moving') {
    $('#xh-flash').textContent = 'Moving';
    replay($('#xh-flash'));
  } else if (type === 'hurt') {
    replay($('#hurt'));
  }
};

function overlay(kind, step, n) {
  const el = $('#overlay');
  if (!kind) {
    el.hidden = true;
    el.className = '';
    el.innerHTML = '';
    return;
  }
  el.hidden = false;
  el.className = kind;
  if (kind === 'countdown') {
    el.innerHTML = `<div class="count">
      <div class="ov-sub">${step.sub || ''}</div>
      <div class="num-wrap">
        <svg class="ring" viewBox="0 0 170 170"><circle class="bg" cx="85" cy="85" r="80" pathLength="1"/><circle cx="85" cy="85" r="80" pathLength="1"/></svg>
        <div class="num">${n}</div>
      </div>
      <div class="lbl">${step.label}</div>
      ${step.hint ? `<div class="hint">${step.hint}</div>` : ''}
    </div>`;
    return;
  }
  const paused = kind === 'paused';
  el.innerHTML = `<div class="ov-card frame">
    <div class="ov-sub">${step.sub || ''}</div>
    <h1>${paused ? 'Paused' : step.label}</h1>
    <p>${paused ? 'Your drill is on hold. Pick up where you left off.' : keyText(SCENARIOS[step.id].how)}</p>
    <div class="cta-pill">${paused ? 'Click to resume' : 'Click to start'}</div>
    <div class="ov-hint">Esc pauses${engine.rawInput === false ? ' · raw input off' : engine.rawInput ? ' · raw input on' : ''}</div>
    <div class="ov-error" hidden></div>
    <button class="ghost" id="ov-quit">Quit to menu</button>
  </div>`;
}

$('#overlay').addEventListener('click', (e) => {
  if (e.target.closest('#ov-quit')) {
    toMenu();
    return;
  }
  if (runner.state === 'waiting' || runner.state === 'paused') {
    sfx.unlockAudio();
    engine.lock();
  }
});

engine.onLockError = () => {
  const err = $('#overlay .ov-error');
  if (err) {
    err.hidden = false;
    err.textContent = 'The browser blocked the mouse capture. Wait a second and click again.';
  }
};

// ---------------------------------------------------------------- drills & warmup

/** Starts a run from a click: captures the mouse right away so it's one click. */
function start(fn) {
  if (!Number.isFinite(currentCm())) {
    toast('Enter your in-game sensitivity and DPI first.');
    return;
  }
  sfx.unlockAudio();
  engine.lock();
  fn();
}

async function playDrill(id) {
  retry = () => start(() => playDrill(id));
  const cm = currentCm();
  const res = await runner.play({
    id,
    duration: 60,
    radPerCount: rpc(cm),
    label: SCENARIOS[id].name,
    sub: 'Drill · 60 seconds',
    hint: keyText(SCENARIOS[id].tip),
  });
  if (!res) return toMenu();
  res.cm = cm;
  record(state, id, res);
  saveState(state);
  showResults(id, res);
}

async function playWarmup() {
  retry = () => start(playWarmup);
  const cm = currentCm();
  const routine = ROUTINES[game().style];
  const rows = [];
  for (let i = 0; i < routine.length; i++) {
    const [id, duration] = routine[i];
    const res = await runner.play({
      id,
      duration,
      radPerCount: rpc(cm),
      label: SCENARIOS[id].name,
      sub: `Warmup · drill ${i + 1} of ${routine.length}`,
      hint: keyText(SCENARIOS[id].tip),
    });
    if (!res) return toMenu();
    res.cm = cm;
    rows.push({ id, res, avg: average(state, id, 10) });
    record(state, id, res);
    saveState(state);
  }
  showWarmupSummary(rows);
}

const stat = (label, value) => `<div><span>${label}</span><b>${value}</b></div>`;

function trendSVG(values) {
  const W = 600;
  const H = 86;
  const min = Math.min(...values);
  const span = Math.max(...values) - min || 1;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * W).toFixed(1)},${(H - 6 - ((v - min) / span) * (H - 14)).toFixed(1)}`);
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
    <defs><linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--accent)" stop-opacity=".22"/><stop offset="1" style="stop-color:var(--accent)" stop-opacity="0"/></linearGradient></defs>
    <path class="area" d="M0,${H} L${pts.join(' L')} L${W},${H} Z"/>
    <polyline class="line" points="${pts.join(' ')}"/>
  </svg>`;
}

function overshootNote(o) {
  if (o > 0.45) return `You flew past the target on <b>${pct(o)}</b> of your flicks. Your sens may be a bit fast for you. The sens finder can check.`;
  if (o < 0.12) return `You overshot only <b>${pct(o)}</b> of your flicks. If reaching targets feels slow, your sens may be a bit low for you.`;
  return `Overshoot on <b>${pct(o)}</b> of your flicks. That's a healthy balance.`;
}

// Up to two coaching lines for the tactical drills.
function duelNotes(id, res) {
  const notes = [];
  if (id === 'cstrafe' && res.moving != null) {
    if (res.moving > 0.15) {
      notes.push(`<b>${pct(res.moving)}</b> of your shots were fired on the move, and those go wide. Tap the opposite key to stop dead, then click.`);
    } else if (res.stopShot != null && res.stopShot > 250) {
      notes.push(`You stop cleanly, then wait <b>${Math.round(res.stopShot)} ms</b> before firing. Shoot as soon as you've stopped.`);
    } else {
      notes.push('Clean counter-strafes: you stop before you shoot.');
    }
  }
  if (id === 'jiggle' && res.walls >= 4) {
    notes.push(`You shot the cover <b>${res.walls}</b> times. Let the quick jiggles go and fire when they swing out for real.`);
  }
  if (res.placement != null) {
    notes.push(res.placement > 2
      ? `When enemies showed up, your crosshair was <b>${res.placement.toFixed(1)}°</b> off their head height on average. Keep it at head level so you only have to flick sideways.`
      : `Good crosshair placement: only <b>${res.placement.toFixed(1)}°</b> off head height when enemies showed up.`);
  }
  if (res.bodies >= 3 && res.bodies > res.hits * 0.3) {
    notes.push(`<b>${res.bodies}</b> body shots. Only headshots kill here, so aim a little higher.`);
  }
  return notes.slice(0, 2);
}

function showResults(id, res) {
  leavePlay();
  const s = SCENARIOS[id];
  const scores = history(state, id).map((h) => h.score);
  const pb = Math.max(...scores);
  const isPB = scores.length > 1 && res.score >= pb;
  const avg = average(state, id, 10, 1);
  const delta = avg > 0 ? (res.score - avg) / avg : null;
  const g = gradeOf(delta);

  let stats;
  if (res.kind === 'track') {
    stats = stat('Time on target', pct(res.onTarget));
  } else if (res.kind === 'duel') {
    stats = [
      stat('Duels won', `${res.hits}/${res.hits + res.lost}`),
      stat('Headshot rate', pct(res.acc)),
      stat('Time to kill', res.ttk ? `${Math.round(res.ttk)} ms` : '–'),
      res.moving != null ? stat('Moving shots', pct(res.moving)) : '',
      res.stopShot != null ? stat('Stop → shot', `${Math.round(res.stopShot)} ms`) : '',
      res.placement != null ? stat('Head-height error', `${res.placement.toFixed(1)}°`) : '',
    ].join('');
  } else {
    stats = [
      stat('Accuracy', pct(res.acc)),
      stat('Hits', `${res.hits}/${res.shots}`),
      stat('Avg time to kill', res.ttk ? `${Math.round(res.ttk)} ms` : '–'),
      res.overshoot != null ? stat('Overshoot', pct(res.overshoot)) : '',
    ].join('');
  }
  const notes = res.kind === 'duel' ? duelNotes(id, res) : res.overshoot != null ? [overshootNote(res.overshoot)] : [];

  const keyStat = res.kind === 'track' ? `${pct(res.onTarget)} on target` : res.kind === 'duel' ? `${pct(res.acc)} headshots` : `${pct(res.acc)} accuracy`;
  shareData = {
    text: `${s.name}: ${fmtInt(res.score)} points${g ? `, grade ${g[1]}` : ''}, ${keyStat}${isPB ? '. New personal best' : ''}. Warming up my aim on Lobby Ready:`,
    card: {
      kicker: isPB ? `${s.name} · new best` : `${s.name} · 60 s drill`,
      big: fmtInt(res.score),
      unit: g ? `points · ${g[2].toLowerCase()}` : 'points',
      badge: g ? g[1] : null,
      rows: res.kind === 'track'
        ? [['Time on target', pct(res.onTarget)], ['Best score', fmtInt(pb)]]
        : res.kind === 'duel'
          ? [['Duels won', `${res.hits}/${res.hits + res.lost}`], ['Headshot rate', pct(res.acc)], ['Time to kill', res.ttk ? `${Math.round(res.ttk)} ms` : '–'], ['Best score', fmtInt(pb)]]
          : [['Accuracy', pct(res.acc)], ['Hits', `${res.hits}/${res.shots}`], ['Time to kill', res.ttk ? `${Math.round(res.ttk)} ms` : '–'], ['Best score', fmtInt(pb)]],
    },
  };

  $('#results').innerHTML = `<div class="sheet frame">
    <div class="kicker"><span>${s.tag}</span>Drill complete</div>
    <h1 class="title">${s.name}</h1>
    <div class="r-hero">
      <div class="grade g-${g ? g[1] : 'none'}">${g ? `${g[1]}<small>GRADE</small>` : 'NEW'}</div>
      <div>
        <div class="score-cap">Score</div>
        <div class="score" id="count-score">0</div>
        <div class="pills">
          ${isPB ? '<span class="pill good">New best</span>' : ''}
          <span class="pill ${delta == null ? '' : delta >= 0 ? 'good' : 'bad'}">${g ? `${g[2]} · ${signedPct(delta)}` : 'Baseline set · next runs get a grade'}</span>
        </div>
      </div>
    </div>
    <div class="stats">${stats}</div>
    ${notes.map((n) => `<p class="note">${n}</p>`).join('')}
    ${scores.length > 1 ? `<div class="trend"><div class="trend-head"><span>Last ${Math.min(scores.length, 20)} runs</span><span>Best ${fmtInt(pb)}</span></div>${trendSVG(scores.slice(-20))}</div>` : ''}
    <div class="btns">
      <button class="btn primary" data-act="retry">Play again<kbd>R</kbd></button>
      <button class="btn" data-act="menu">Menu<kbd>Esc</kbd></button>
    </div>
    <div class="share-row"><span>Share your score</span>${shareButtons()}</div>
  </div>`;
  showScreen('results');
  tween($('#count-score'), res.score, 0, 1100);
}

function showWarmupSummary(rows) {
  leavePlay();
  // Capped so one odd drill (or a junk first run in your history) can't swing the verdict.
  const deltas = rows.filter((r) => r.avg > 0).map((r) => clamp((r.res.score - r.avg) / r.avg, -0.5, 0.5));
  const meanDelta = deltas.length ? deltas.reduce((a, b) => a + b, 0) / deltas.length : null;
  state.warmups.push({ t: Date.now(), delta: meanDelta });
  saveState(state);
  squads.refreshMe(); // your squad finder card shows the new warmup
  const v = verdictOf(meanDelta);

  const g = game();
  const mins = routineMinutes(g);
  const streak = warmupStreak();
  const vs = meanDelta == null ? '' : ` (${signedPct(meanDelta)} vs my usual)`;
  shareData = {
    text: `Warmed up for ${g.custom ? 'my game' : g.name} in ${mins} min: ${v.title}${vs}.${streak > 1 ? ` ${streak}-day warmup streak.` : ''} Warm up before you queue:`,
    card: {
      kicker: `Warmup · ${g.custom ? 'my game' : g.name}${streak > 1 ? ` · ${streak}-day streak` : ''}`,
      big: v.title,
      unit: meanDelta == null ? 'first warmup saved' : `${signedPct(meanDelta)} vs my usual level`,
      rows: rows.map((r) => {
        const d = r.avg > 0 ? (r.res.score - r.avg) / r.avg : null;
        return [SCENARIOS[r.id].name, d == null ? fmtInt(r.res.score) : signedPct(d), d == null ? '' : d >= 0 ? 'good' : 'bad'];
      }),
    },
  };

  const list = rows.map((r, i) => {
    const d = r.avg > 0 ? (r.res.score - r.avg) / r.avg : null;
    const detail = r.res.kind === 'track'
      ? `${pct(r.res.onTarget)} on target`
      : r.res.kind === 'duel' ? `${r.res.hits}/${r.res.hits + r.res.lost} duels · ${pct(r.res.acc)} headshots` : `${pct(r.res.acc)} accuracy`;
    const bar = d == null ? '' : `<i class="${d >= 0 ? 'up' : 'down'}" style="width:${(Math.min(Math.abs(d), 0.3) / 0.3) * 50}%"></i>`;
    return `<div class="w-row">
      <span class="idx">0${i + 1}</span>
      <span><b>${SCENARIOS[r.id].name}</b><small>${detail}</small></span>
      <span class="dbar">${bar}</span>
      <span class="num">${fmtInt(r.res.score)}</span>
      <span class="d ${d == null ? '' : d >= 0 ? 'good' : 'bad'}">${d == null ? 'first' : signedPct(d)}</span>
    </div>`;
  }).join('');

  $('#results').innerHTML = `<div class="sheet frame">
    <div class="kicker"><span>Warmup</span>Complete</div>
    <div class="verdict lvl-${v.level}">
      <div class="meter big">${meter(v.level)}</div>
      <div><h1 class="title">${v.title}</h1><p class="lead">${v.msg}</p></div>
    </div>
    <div class="w-rows">${list}</div>
    <div class="btns">
      <button class="btn primary" data-act="retry">Run it again<kbd>R</kbd></button>
      ${P().game === 'valorant' ? '<button class="btn" data-act="squads">Find a 5th →</button>' : ''}
      <button class="btn" data-act="menu">Menu<kbd>Esc</kbd></button>
    </div>
    <div class="share-row"><span>Share your warmup</span>${shareButtons()}</div>
  </div>`;
  showScreen('results');
}

// ---------------------------------------------------------------- sens finder

const NICE = [5, 8, 10, 12, 15, 20, 25, 30, 35, 40, 50, 60, 70, 80, 100, 120, 150, 200];

function rangeSVG(cm) {
  const W = 640;
  const pad = 24;
  const lo = cm / 2;
  const hi = cm * 2;
  const x = (v) => pad + (Math.log(v / lo) / Math.log(hi / lo)) * (W - 2 * pad);
  const a = cm / RANGE;
  const b = cm * RANGE;
  const ticks = NICE.filter((v) => v > lo && v < hi)
    .map((v) => `<line x1="${x(v)}" y1="36" x2="${x(v)}" y2="42" class="tk-mid"/><text x="${x(v)}" y="58" class="cv-tick">${v}</text>`)
    .join('');
  return `<svg viewBox="0 0 ${W} 64" aria-hidden="true">
    <line x1="${pad}" y1="36" x2="${W - pad}" y2="36" class="tk"/>
    ${ticks}
    <line x1="${x(a)}" y1="36" x2="${x(b)}" y2="36" style="stroke:var(--volt);stroke-width:2"/>
    <circle cx="${x(a)}" cy="36" r="5" class="cv-lose"/><text x="${x(a)}" y="20" class="cv-val">${a.toFixed(1)}</text>
    <circle cx="${x(b)}" cy="36" r="5" class="cv-lose"/><text x="${x(b)}" y="20" class="cv-val">${b.toFixed(1)}</text>
    <circle cx="${x(cm)}" cy="36" r="6" class="cv-win"/><text x="${x(cm)}" y="20" class="cv-val win">YOU ${cm.toFixed(1)}</text>
  </svg>`;
}

function showFinderIntro() {
  closeSettings();
  const cm = currentCm();
  if (!Number.isFinite(cm)) {
    toast('Enter your in-game sensitivity and DPI first.');
    return;
  }
  const roundSecs = 2 * (FINDER_FLICK + FINDER_TRACK + 5);
  const mins = (n) => `~${Math.round((n * roundSecs) / 30) / 2} min`;
  const recent = state.finder.slice(-3).reverse();
  $('#finder').innerHTML = `<div class="sheet frame">
    <button class="back" data-act="menu">← Back</button>
    <div class="kicker"><span>Sens lab</span>Sensitivity finder</div>
    <h1 class="title">Find your sensitivity</h1>
    <p class="lead">Like an eye test, but for your aim. You play two sensitivities, <b>A</b> and <b>B</b>, back to back. The one you play better with wins, and the range closes in around it.</p>
    <div class="steps">
      <div class="step"><span>01</span><b>${FINDER_FLICK} s of flicks</b><p>Hit targets that pop up at wide angles.</p></div>
      <div class="step"><span>02</span><b>${FINDER_TRACK} s of tracking</b><p>Stay on a target that strafes left and right.</p></div>
      <div class="step"><span>03</span><b>Blind A/B</b><p>Values stay hidden while you play. If it's too close to call, you pick what felt better.</p></div>
    </div>
    <div class="range-viz"><div class="trend-head"><span>Round 1 tests</span><span>cm / 360 · log scale</span></div>${rangeSVG(cm)}</div>
    <div class="choices">
      <button class="choice primary" data-act="finderQuick"><b>Quick</b><small>4 rounds · ${mins(4)}</small></button>
      <button class="choice" data-act="finderPrecise"><b>Precise</b><small>6 rounds · ${mins(6)}</small></button>
    </div>
    <p class="note">Play like you would in a match: same grip, no overthinking. Your aim changes from day to day, so run it on 2–3 days and use the average.${
      recent.length ? ` Recent results: ${recent.map((f) => `<b>${f.cm.toFixed(1)} cm</b>`).join(', ')}.` : ''
    }</p>
  </div>`;
  showScreen('finder');
}

async function runFinder(rounds) {
  const startCm = currentCm();
  const result = await findSensitivity({
    runner,
    rpc,
    startCm,
    rounds,
    flickWeight: game().style === 'tactical' ? 0.7 : 0.4,
    pick: askWhichFelt,
  });
  if (!result) return toMenu();
  state.finder.push({ t: Date.now(), cm: result.cm, game: P().game, rounds });
  saveState(state);
  showFinderResult(result, startCm);
}

const testLine = (T) => `${T.flick.hits} hits · ${pct(T.flick.acc)} acc · ${pct(T.track.onTarget)} tracking`;

function askWhichFelt(A, B, round, rounds) {
  engine.unlock();
  $('#crosshair').hidden = true;
  $('#hud').hidden = true;
  overlay(null);
  return new Promise((resolve) => {
    modalPick = (v) => {
      modalPick = null;
      closeModal();
      if (v === 'A' || v === 'B') {
        engine.lock(); // the click that picked also restarts the test
        resolve(v === 'A' ? A : B);
      } else {
        resolve(null);
      }
    };
    showModal(`<div class="sheet frame">
      <div class="kicker"><span>Round ${round}/${rounds}</span>Close call</div>
      <h1 class="title">Too close to call</h1>
      <p class="lead">You played almost the same with both. Which one <b>felt</b> better?</p>
      <div class="choices">
        <button class="choice" data-pick="A"><b>Sens A</b><small>${testLine(A)}</small></button>
        <button class="choice" data-pick="B"><b>Sens B</b><small>${testLine(B)}</small></button>
      </div>
      <button class="ghost" data-pick="quit">Stop the test</button>
    </div>`);
  });
}

// One row per round: the range tested, A and B, and which side won.
function convergenceSVG(log, result, startCm) {
  const W = 680;
  const rowH = 40;
  const top = 34;
  const left = 46;
  const right = 18;
  const lo = startCm / 1.9;
  const hi = startCm * 1.9;
  const x = (cm) => left + (Math.log(cm / lo) / Math.log(hi / lo)) * (W - left - right);
  const H = top + log.length * rowH + 30;
  let s = '';
  for (const v of NICE.filter((n) => n > lo && n < hi)) {
    s += `<line x1="${x(v)}" y1="${top - 10}" x2="${x(v)}" y2="${H - 26}" class="cv-grid"/><text x="${x(v)}" y="${H - 8}" class="cv-tick">${v}</text>`;
  }
  log.forEach((r, i) => {
    const y = top + i * rowH + rowH / 2;
    const pair = [r.A, r.B].sort((p, q) => p.cm - q.cm);
    const tight = x(pair[1].cm) - x(pair[0].cm) < 40;
    s += `<g class="cv-row" style="animation-delay:${0.15 + i * 0.12}s">
      <text x="0" y="${y + 4}" class="cv-label">R${r.round}</text>
      <line x1="${x(pair[0].cm)}" y1="${y}" x2="${x(pair[1].cm)}" y2="${y}" class="cv-span"/>
      ${pair.map((T, k) => {
        const win = r.winner === T.name;
        const ly = tight && k === 0 ? y + 19 : y - 11;
        return `<circle cx="${x(T.cm)}" cy="${y}" r="${win ? 6 : 4.5}" class="${win ? 'cv-win' : 'cv-lose'}"/><text x="${x(T.cm)}" y="${ly}" class="cv-val${win ? ' win' : ''}">${T.cm.toFixed(1)}</text>`;
      }).join('')}
    </g>`;
  });
  const fx = x(result);
  s += `<line x1="${fx}" y1="${top - 16}" x2="${fx}" y2="${H - 26}" class="cv-final"/><text x="${fx}" y="${top - 22}" class="cv-final-label">${result.toFixed(1)}</text>`;
  s += `<text x="${W - right}" y="${H - 8}" class="cv-axis" text-anchor="end">CM/360</text>`;
  return `<svg class="converge" viewBox="0 0 ${W} ${H}" aria-hidden="true">${s}</svg>`;
}

function showFinderResult({ cm, log }, startCm) {
  leavePlay();
  const p = P();
  const g = game();
  finderPick = cm;
  const diff = (cm - startCm) / startCm;
  const cmp = Math.abs(diff) < 0.03
    ? 'about the same as your current sens'
    : `<b>${pct(Math.abs(diff))} ${diff > 0 ? 'slower' : 'faster'}</b> than your current sens`;

  const recent = state.finder.slice(-5);
  finderAvg = recent.length >= 2 ? Math.exp(recent.reduce((s, f) => s + Math.log(f.cm), 0) / recent.length) : null;

  const cards = GAMES.filter((x) => !x.custom || x.id === p.game).map((x) => {
    const v = fmtSens(sensFor(cm, p.dpi, x.custom ? p.customYaw : x.yaw), x.decimals);
    return `<div class="${x.id === p.game ? 'current' : ''}"><span>${x.custom ? 'Your game' : x.name}</span><b>${v}</b></div>`;
  }).join('');

  const rows = log.map((r) => {
    const cell = (T) => `<td class="${r.winner === T.name ? 'win' : ''}">${T.cm.toFixed(1)} cm<small>${testLine(T)}</small></td>`;
    return `<tr><td>${r.round}</td>${cell(r.A)}${cell(r.B)}<td>${r.winner}${r.decidedBy === 'feel' ? '<small>your pick</small>' : ''}</td></tr>`;
  }).join('');

  const newSens = fmtSens(sensFor(cm, p.dpi, yawOf(p)), g.decimals);
  const where = g.custom ? 'my game' : g.name;
  shareData = {
    text: `Found my ${where} sens with a blind A/B aim test: ${newSens} at ${p.dpi} DPI (${cm.toFixed(1)} cm/360). Find yours:`,
    card: {
      kicker: `Sensitivity finder · ${where}`,
      big: cm.toFixed(1),
      unit: `cm/360 · ${newSens} at ${p.dpi} DPI`,
      rows: GAMES.filter((x) => !x.custom).map((x) => [x.name, fmtSens(sensFor(cm, p.dpi, x.yaw), x.decimals)]),
    },
  };
  $('#finder').innerHTML = `<div class="sheet frame">
    <div class="kicker"><span>Sens lab</span>Result</div>
    <div class="score-cap">Your sweet spot</div>
    <div class="big-value"><span class="v" id="count-cm">0.0</span><span class="u">cm / 360°</span></div>
    <p class="lead" style="margin-top:16px">That's ${cmp} (${startCm.toFixed(1)} cm). At ${p.dpi} DPI, set:</p>
    <div class="conv-grid">${cards}</div>
    <div class="btns">
      <button class="btn primary" data-act="apply">Use ${newSens} in ${g.custom ? 'your game' : g.name}</button>
      <button class="btn" data-act="finder">Test again</button>
      <button class="btn" data-act="menu">Menu</button>
    </div>
    ${finderAvg
      ? `<p class="note">Average of your last ${recent.length} tests: <b>${finderAvg.toFixed(1)} cm/360</b>. That's the most reliable number. <button class="link" data-act="applyAvg">Use the average</button></p>`
      : '<p class="note">One test is a good start. Run it again on another day to get an average, which is more reliable.</p>'}
    <div class="share-row"><span>Share your sens</span>${shareButtons()}</div>
    <div class="kicker section-label"><span>↘</span>How it narrowed down</div>
    ${convergenceSVG(log, cm, startCm)}
    <details class="more"><summary>Round details</summary>
      <table class="rounds"><thead><tr><th>Round</th><th>Sens A</th><th>Sens B</th><th>Winner</th></tr></thead><tbody>${rows}</tbody></table>
    </details>
  </div>`;
  showScreen('finder');
  tween($('#count-cm'), cm, 1, 1300);
}

function applyCm(cm) {
  const g = game();
  P().sens = roundTo(sensFor(cm, P().dpi, yawOf(P())), g.decimals);
  P().feelCm = cm;
  fillInputs();
  commit();
  toMenu();
  toast(`Saved. Set your ${g.custom ? 'in-game' : g.name} sens to ${fmtSens(P().sens, g.decimals)}.`);
}

// ---------------------------------------------------------------- misc UI

function openSettings() {
  $('#drawer').hidden = false;
}

function closeSettings() {
  $('#drawer').hidden = true;
}

function showModal(html) {
  const m = $('#modal');
  m.innerHTML = html;
  m.hidden = false;
}

function closeModal() {
  const m = $('#modal');
  m.hidden = true;
  m.innerHTML = '';
}

$('#modal').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pick]');
  if (b && modalPick) {
    sfx.unlockAudio();
    modalPick(b.dataset.pick);
  }
});

let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 2800);
}

async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`Copied: ${text}`);
  } catch {
    toast(text);
  }
}

// ---------------------------------------------------------------- squad finder

const squads = createSquads({
  root: $('#squads'),
  state,
  save: () => saveState(state),
  toast,
  copy,
  readiness,
  aimStats,
});

function showSquads() {
  closeSettings();
  squads.show();
  showScreen('squads');
}

const actions = {
  menu: toMenu,
  squads: showSquads,
  retry: () => retry?.(),
  warmup: () => start(playWarmup),
  finder: showFinderIntro,
  finderQuick: () => start(() => runFinder(4)),
  finderPrecise: () => start(() => runFinder(6)),
  apply: () => finderPick && applyCm(finderPick),
  applyAvg: () => finderAvg && applyCm(finderAvg),
  settings: openSettings,
  closeSettings,
  theme: () => setTheme(theme() === 'light' ? 'dark' : 'light'),
  shareSite: () => postOnX('Lobby Ready: find your mouse sensitivity, warm up your aim in 3 minutes, and find a 5th for Valorant ranked. Free, in the browser:'),
  shareX: () => shareData && postOnX(shareData.text),
  shareImage: async () => {
    if (!shareData) return;
    const msg = await shareImage(shareData.card, shareData.text);
    if (msg) toast(msg);
  },
};

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (b && actions[b.dataset.act]) {
    e.preventDefault();
    actions[b.dataset.act]();
  }
});

document.addEventListener('keydown', (e) => {
  if (!$('#drawer').hidden) {
    if (e.key === 'Escape') closeSettings();
    return;
  }
  if (runner.active || !$('#modal').hidden || e.target.closest('input, select')) return;
  const onResults = !$('#results').hidden;
  if (onResults && (e.key === 'r' || e.key === 'R')) retry?.();
  else if (e.key === 'Escape' && $('#menu').hidden) toMenu();
});

// ---------------------------------------------------------------- boot

initMenu();
applyProfile();
renderThemeButton();
renderMenu();

// Phones and tablets without a mouse: say so up front.
$('#mouse-notice').hidden = !matchMedia('(pointer: coarse)').matches || matchMedia('(any-pointer: fine)').matches;

// Test hook for the result screens and the trailer recorder (tools/trailer.html),
// dev server only (removed from the build).
if (import.meta.env.DEV) {
  window.__lobbyReady = {
    state, record, save: () => saveState(state), showResults, showWarmupSummary, showFinderResult, actions,
    engine, runner, rpc, currentCm, toMenu, scenarios: SCENARIOS,
  };
}

// Shared lobby links (lobby-ready.vercel.app/?squads) open the squad finder.
if (returningFromLogin() || new URLSearchParams(location.search).has('squads')) showSquads();
