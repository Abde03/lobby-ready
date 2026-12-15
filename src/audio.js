// Tiny synthesized sound effects (no audio files needed).

let ctx = null;
let master = null;
let volume = 0.5;

function audio() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = volume;
    master.connect(ctx.destination);
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

/** Call from a click/keypress so the browser allows sound. */
export const unlockAudio = () => audio();

export function setVolume(v) {
  volume = v;
  if (master) master.gain.value = v;
}

function tone(freq, dur, { type = 'sine', gain = 0.3, to = null, delay = 0 } = {}) {
  if (volume <= 0) return;
  const c = audio();
  if (!c) return;
  const t0 = c.currentTime + delay;
  const osc = c.createOscillator();
  const g = c.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t0 + dur);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(gain, t0 + 0.005);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g);
  g.connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

export const hit = () => tone(1100, 0.07, { type: 'triangle', gain: 0.35, to: 1700 });
export const miss = () => tone(170, 0.06, { type: 'square', gain: 0.05, to: 120 });
export const headshot = () => {
  tone(1500, 0.06, { type: 'triangle', gain: 0.32, to: 2300 });
  tone(3000, 0.09, { gain: 0.12, delay: 0.035 });
};
export const body = () => tone(380, 0.07, { type: 'triangle', gain: 0.22, to: 260 });
export const hurt = () => tone(150, 0.28, { type: 'sawtooth', gain: 0.13, to: 60 });
export const tick = () => tone(660, 0.06, { gain: 0.18 });
export const go = () => tone(990, 0.16, { type: 'triangle', gain: 0.28 });
export const done = () => {
  tone(660, 0.12, { gain: 0.22 });
  tone(990, 0.2, { gain: 0.22, delay: 0.11 });
};
