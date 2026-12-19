// Dev only: the trailer's soundtrack, synthesized with Web Audio (no samples,
// no licensed music). An original 120 BPM track in A minor, cut to the trailer:
// intro hits on the three title lines, an impact on the logo, a build into the
// drop as the first drill starts (8.0 s), whooshes on every wipe, a second build
// into the outro (34.0 s). On top: the game's shots and hits at the exact
// frames they happened, the cursor click, caption ticks and the URL typing.
//
// renderSoundtrack({ duration, cues, sfx }) → { left, right, sampleRate }

const BEAT = 0.5; // 120 BPM
const BAR = 4 * BEAT;
const S16 = BEAT / 4;

// Am – F – C – G, one chord per bar.
const PROG = [
  { root: 110.0, tones: [220.0, 261.63, 329.63] },
  { root: 87.31, tones: [174.61, 220.0, 261.63] },
  { root: 130.81, tones: [261.63, 329.63, 392.0] },
  { root: 98.0, tones: [196.0, 246.94, 293.66] },
];
const chordAt = (t) => PROG[Math.floor(t / BAR + 1e-6) % 4];

function ir(ctx, secs, decay) {
  const n = Math.floor(ctx.sampleRate * secs);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, decay);
  }
  return buf;
}

export async function renderSoundtrack({ duration, cues, sfx = [], sampleRate = 48000 }) {
  const ctx = new OfflineAudioContext(2, Math.ceil(duration * sampleRate), sampleRate);
  const noiseBuf = (() => {
    const b = ctx.createBuffer(1, sampleRate * 2, sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  })();

  // ---------- mix
  const master = ctx.createGain();
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -16;
  comp.knee.value = 8;
  comp.ratio.value = 3.5;
  comp.attack.value = 0.004;
  comp.release.value = 0.18;
  master.connect(comp).connect(ctx.destination);
  const bus = (gain, dest = master) => {
    const g = ctx.createGain();
    g.gain.value = gain;
    g.connect(dest);
    return g;
  };
  const reverb = ctx.createConvolver();
  reverb.buffer = ir(ctx, 2.6, 3);
  reverb.connect(bus(0.32));
  const send = (node, amount) => {
    const g = ctx.createGain();
    g.gain.value = amount;
    node.connect(g).connect(reverb);
  };

  const drumLP = ctx.createBiquadFilter();
  drumLP.type = 'lowpass';
  drumLP.frequency.value = 20000;
  const drums = bus(0.85, drumLP);
  drumLP.connect(master);
  const duck = ctx.createGain(); // side-chain: music dips on every kick
  duck.connect(master);
  const music = bus(0.75, duck);
  const arpBus = bus(0.5, duck);
  const delay = ctx.createDelay(1);
  delay.delayTime.value = BEAT * 0.75;
  const fb = ctx.createGain();
  fb.gain.value = 0.32;
  const delayLP = ctx.createBiquadFilter();
  delayLP.frequency.value = 3500;
  arpBus.connect(delay);
  delay.connect(delayLP).connect(fb).connect(delay);
  delayLP.connect(bus(0.4, duck));
  const fx = bus(0.9);

  // ---------- voices
  const env = (g, t, peak, attack, decay, curve = 'exp') => {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    if (curve === 'exp') g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    else g.gain.linearRampToValueAtTime(0.0001, t + attack + decay);
  };
  const noise = (t, dur, { type = 'highpass', freq = 1000, q = 0.7, gain = 0.5, attack = 0.001, out = drums, sweepTo = null, rev = 0 } = {}) => {
    const src = ctx.createBufferSource();
    src.buffer = noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.setValueAtTime(freq, t);
    if (sweepTo) f.frequency.exponentialRampToValueAtTime(sweepTo, t + dur);
    f.Q.value = q;
    const g = ctx.createGain();
    env(g, t, gain, attack, dur);
    src.connect(f).connect(g).connect(out);
    if (rev) send(g, rev);
    src.start(t, Math.random() * 1.5);
    src.stop(t + attack + dur + 0.05);
    return g;
  };
  const osc = (t, dur, { type = 'sine', freq = 440, to = null, toAt = null, gain = 0.3, attack = 0.003, out = music, lp = null, lpTo = null, rev = 0, detune = 0 } = {}) => {
    const o = ctx.createOscillator();
    o.type = type;
    o.detune.value = detune;
    o.frequency.setValueAtTime(freq, t);
    if (to) o.frequency.exponentialRampToValueAtTime(to, t + (toAt ?? dur));
    const g = ctx.createGain();
    env(g, t, gain, attack, dur);
    let node = o;
    if (lp) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(lp, t);
      if (lpTo) f.frequency.exponentialRampToValueAtTime(lpTo, t + dur);
      f.Q.value = 2;
      node = o.connect(f);
    }
    node.connect(g).connect(out);
    if (rev) send(g, rev);
    o.start(t);
    o.stop(t + attack + dur + 0.05);
  };

  const kicks = [];
  const kick = (t, gain = 1) => {
    kicks.push(t);
    osc(t, 0.42, { freq: 165, to: 46, toAt: 0.11, gain: 0.95 * gain, out: drums });
    noise(t, 0.012, { freq: 3000, gain: 0.25 * gain });
  };
  const clap = (t, gain = 1) => {
    for (const d of [0, 0.011, 0.023]) noise(t + d, d === 0.023 ? 0.16 : 0.01, { type: 'bandpass', freq: 1400, q: 0.9, gain: 0.55 * gain, rev: 0.35 });
  };
  const hat = (t, gain, open = false) => noise(t, open ? 0.2 : 0.035, { freq: open ? 6500 : 8000, gain });
  const snare = (t, gain) => {
    noise(t, 0.11, { type: 'bandpass', freq: 1900, q: 0.7, gain });
    osc(t, 0.07, { type: 'triangle', freq: 210, to: 150, gain: gain * 0.6, out: drums });
  };
  const crash = (t, gain) => noise(t, 2.2, { freq: 4200, gain, attack: 0.002, out: fx, rev: 0.4 });
  const boom = (t, gain) => {
    osc(t, 1.4, { freq: 72, to: 28, toAt: 1.0, gain: gain, out: fx });
    noise(t, 0.35, { type: 'lowpass', freq: 900, gain: gain * 0.5, out: fx, rev: 0.3 });
  };
  const riser = (a, b, gain) => {
    const g = noise(a, b - a, { type: 'bandpass', freq: 400, sweepTo: 9000, q: 1.2, gain, attack: b - a - 0.02, out: fx });
    g.gain.cancelScheduledValues(a);
    g.gain.setValueAtTime(0.0001, a);
    g.gain.exponentialRampToValueAtTime(gain, b - 0.01);
    g.gain.linearRampToValueAtTime(0.0001, b);
    osc(a, 0.04, { type: 'sawtooth', freq: 110, to: 880, toAt: b - a, gain: gain * 0.12, attack: b - a - 0.04, lp: 2200, out: fx });
  };
  const whoosh = (tc, gain) => {
    const a = tc - 0.24;
    const g = noise(a, 0.5, { type: 'bandpass', freq: 500, sweepTo: 5000, q: 1.4, gain, attack: 0.24, out: fx });
    g.gain.cancelScheduledValues(a);
    g.gain.setValueAtTime(0.0001, a);
    g.gain.exponentialRampToValueAtTime(gain, tc);
    g.gain.exponentialRampToValueAtTime(0.0001, tc + 0.26);
  };
  const bass = (t, f, dur, gain = 0.32) => {
    osc(t, dur, { type: 'sawtooth', freq: f, gain, lp: 1400, lpTo: 260, attack: 0.004 });
    osc(t, dur, { type: 'sine', freq: f / 2, gain: gain * 0.9, attack: 0.004 });
  };
  const pad = (t, dur, tones, gain = 0.06, cutoff = 1500, attack = 0.25) => {
    for (const f of tones) {
      for (const dt of [-7, 7]) osc(t, dur, { type: 'sawtooth', freq: f, detune: dt, gain, attack, lp: cutoff, rev: 0.5 });
    }
  };
  const pluck = (t, f, gain = 0.14, cutoff = 3200) => {
    osc(t, 0.16, { type: 'square', freq: f, gain, lp: cutoff, lpTo: 500, out: arpBus });
  };
  const bell = (t, f, gain = 0.12) => {
    osc(t, 1.3, { freq: f, gain, out: music, rev: 0.6 });
    osc(t, 0.5, { freq: f * 2.76, gain: gain * 0.35, out: music, rev: 0.6 });
  };

  // ---------- arrangement
  const steps = (a, b, step) => {
    const out = [];
    for (let t = a; t < b - 1e-6; t += step) out.push(+t.toFixed(4));
    return out;
  };
  const C = cues;
  const drop = C.drop;
  const outro = C.outro;

  // Intro: drone, a slam on each title line, a riser into the logo.
  pad(0, 3.0, [110, 164.81, 220], 0.05, 500, 1.2);
  osc(0, 3.2, { freq: 55, gain: 0.18, attack: 1.0 });
  for (const t of C.lines) {
    boom(t, 0.5);
    noise(t, 0.08, { freq: 2500, gain: 0.25, out: fx, rev: 0.3 });
    osc(t, 0.16, { type: 'sawtooth', freq: 900, to: 70, gain: 0.08, out: fx, lp: 2500 });
  }
  riser(1.8, C.logo - 0.04, 0.22);
  boom(C.logo, 0.9);
  crash(C.logo, 0.22);
  pad(C.logo, 1.6, [220, 261.63, 329.63, 440], 0.07, 2200, 0.01);
  bell(C.logo + 0.02, 880, 0.1);

  // Groove (4 → 8): kick and bass under a closing low-pass, then the build.
  drumLP.frequency.setValueAtTime(500, 4);
  drumLP.frequency.exponentialRampToValueAtTime(14000, drop - 0.15);
  drumLP.frequency.setValueAtTime(20000, drop);
  for (const t of steps(4, drop - 0.2, BEAT)) kick(t, 0.85);
  for (const t of steps(4 + BEAT / 2, drop, BEAT)) {
    hat(t, 0.16);
    bass(t, chordAt(t).root, 0.2, 0.26);
  }
  for (let b = 4; b < drop; b += BAR) pad(b, BAR, chordAt(b).tones, 0.045, 1100);
  const build = (a, end) => {
    for (const t of steps(a, a + 1, BEAT / 2)) snare(t, 0.12 + 0.12 * ((t - a) / 1));
    for (const t of steps(a + 1, end - S16, S16)) snare(t, 0.22 + 0.3 * ((t - a - 1) / 1));
    riser(a, end - 0.03, 0.26);
  };
  build(drop - 2, drop);

  // Drop (8 → 34): full kit, rolling bass, arp, pad. Darker arp under the results.
  boom(drop, 0.8);
  crash(drop, 0.26);
  const bodyEnd = outro - BAR; // last bar before the outro is the second build
  for (const t of steps(drop, outro - 0.2, BEAT)) kick(t);
  for (const t of steps(drop + BEAT, outro - BAR, BEAT * 2)) clap(t);
  for (const t of steps(drop, outro - 0.1, S16)) {
    const pos = Math.round((t - drop) / S16) % 4;
    if (pos === 2) hat(t, 0.13, true);
    else hat(t, pos === 0 ? 0.07 : 0.09);
  }
  for (const t of steps(drop, outro - 0.13, S16)) {
    const pos = Math.round((t - drop) / S16) % 4;
    if (pos === 0) continue;
    const ch = chordAt(t);
    bass(t, pos === 2 ? ch.root * 2 : ch.root, 0.11, 0.24);
  }
  for (let b = drop; b < outro; b += BAR) pad(b, BAR, chordAt(b).tones, 0.05, 1700);
  const darkFrom = C.wipes[3];
  const darkTo = C.wipes[4];
  for (const t of steps(drop, bodyEnd, S16)) {
    const ch = chordAt(t);
    const notes = [ch.tones[0] * 2, ch.tones[1] * 2, ch.tones[2] * 2, ch.tones[1] * 2];
    const i = Math.round((t - drop) / S16) % 4;
    const dark = t >= darkFrom && t < darkTo;
    pluck(t, notes[i], dark ? 0.09 : 0.13, dark ? 1200 : 3400);
  }
  for (const t of steps(darkFrom, darkTo, BEAT * 2)) bell(t, chordAt(t).tones[2] * 2, 0.06);
  build(outro - 2, outro);

  // Wipes: whoosh into the cut, a hit on it.
  for (const w of C.wipes) {
    whoosh(w, 0.3);
    noise(w, 0.06, { freq: 1800, gain: 0.22, out: fx, rev: 0.2 });
    if (w === darkFrom || w === darkTo) crash(w, 0.12);
  }

  // Outro: impact, the big chord, a last melody, a bright note when the URL is typed.
  boom(outro, 1.0);
  crash(outro, 0.3);
  bass(outro, 55, 3.4, 0.34);
  pad(outro, 4.4, [220, 261.63, 329.63, 440, 523.25], 0.1, 2600, 0.02);
  // A light pulse under the end card, fading with it.
  for (const t of steps(outro + BEAT, outro + 3.5, BEAT)) {
    const k = 1 - (t - outro) / 4;
    kick(t, 0.45 * k);
    hat(t + BEAT / 2, 0.1 * k, true);
  }
  for (const t of steps(outro + 0.25, outro + 3.25, S16)) {
    const i = Math.round((t - outro) / S16) % 4;
    pluck(t, [440, 523.25, 659.25, 523.25][i], 0.08 * (1 - (t - outro) / 3.6), 2400);
  }
  [[0, 880], [0.5, 659.25], [1.0, 523.25], [1.5, 659.25], [2.0, 783.99]].forEach(([d, f]) => pluck(outro + d, f, 0.1, 2800));
  const [ta, tb] = C.typing;
  for (let i = 0; i < C.typed; i++) {
    const t = ta + ((tb - ta) * (i + 0.5)) / C.typed;
    noise(t, 0.012, { type: 'bandpass', freq: 3200 + Math.random() * 1200, q: 2, gain: 0.12, out: fx });
  }
  bell(tb + 0.05, 1046.5, 0.12);
  bell(tb + 0.05, 1318.5, 0.08);

  // UI: cursor click, countdown tick, caption ticks.
  noise(C.click - 0.02, 0.008, { freq: 2000, gain: 0.35, out: fx });
  osc(C.click - 0.02, 0.02, { freq: 3200, gain: 0.08, out: fx });
  osc(C.countdown + 0.02, 0.06, { freq: 660, gain: 0.16, out: fx });
  for (const t of C.captions) {
    if (C.wipes.some((w) => Math.abs(w - t) < 0.4)) continue;
    noise(t, 0.18, { type: 'bandpass', freq: 2500, sweepTo: 6000, q: 1, gain: 0.05, attack: 0.08, out: fx });
  }

  // Game sounds, at the frames they happened (same tones as the app's own).
  for (const s of sfx) {
    if (s.type === 'shot') {
      noise(s.t, 0.05, { freq: 900, gain: 0.32, out: fx });
      osc(s.t, 0.07, { freq: 150, to: 45, gain: 0.42, out: fx });
      noise(s.t, 0.25, { type: 'lowpass', freq: 1500, gain: 0.08, out: fx, rev: 0.25 });
    } else if (s.type === 'hit') {
      if (s.drill === 'duel') {
        osc(s.t, 0.06, { type: 'triangle', freq: 1500, to: 2300, gain: 0.2, out: fx });
        osc(s.t + 0.035, 0.09, { freq: 3000, gain: 0.08, out: fx });
      } else {
        osc(s.t, 0.07, { type: 'triangle', freq: 1100, to: 1700, gain: 0.2, out: fx });
      }
    }
  }

  // Side-chain the music to the kicks.
  duck.gain.setValueAtTime(1, 0);
  for (const k of kicks.sort((a, b) => a - b)) {
    duck.gain.setValueAtTime(0.35, k);
    duck.gain.setTargetAtTime(1, k + 0.01, 0.075);
  }
  // Fade out at the very end.
  master.gain.setValueAtTime(1, duration - 1.1);
  master.gain.linearRampToValueAtTime(0, duration - 0.05);

  const out = await ctx.startRendering();
  const left = out.getChannelData(0);
  const right = out.getChannelData(1);
  let peak = 0;
  let sum = 0;
  for (let i = 0; i < left.length; i++) {
    peak = Math.max(peak, Math.abs(left[i]), Math.abs(right[i]));
    sum += left[i] * left[i] + right[i] * right[i];
  }
  const gain = peak > 0 ? 0.89 / peak : 1; // peak at -1 dBFS
  for (let i = 0; i < left.length; i++) {
    left[i] *= gain;
    right[i] *= gain;
  }
  const rms = Math.sqrt(sum / (2 * left.length)) * gain;
  return { left, right, sampleRate, peakDb: 20 * Math.log10(0.89), rmsDb: 20 * Math.log10(rms) };
}
