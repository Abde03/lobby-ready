// Dev only: records tools/trailer.html to an MP4, frame by frame.
//
//   node tools/record-trailer.mjs                 → launch/lobby-ready-trailer.mp4
//   node tools/record-trailer.mjs --stills 3,9.5  → PNGs of single moments (quick checks)
//   node tools/record-trailer.mjs --encode-only   → re-encode frames already captured
//
// Needs Playwright (set PLAYWRIGHT to its folder if it isn't installed here)
// and Microsoft Edge, whose WebCodecs H.264 encoder makes the video. A private
// dev server runs on port 5190 with the squad finder in demo mode, so no real
// accounts show up in the video.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};

const FPS = 60;
const OUT_W = 1920;
const OUT_H = 1080;
const BITRATE = 14e6;
const frameDir = opt('--frames') || path.join(os.tmpdir(), 'lobby-ready-frames'); // outside OneDrive: ~2,300 JPEGs
const outFile = opt('--out') || path.join(root, 'launch', 'lobby-ready-trailer.mp4');
const PORT = 5190;

async function loadPlaywright() {
  const where = process.env.PLAYWRIGHT;
  const mod = where ? await import(pathToFileURL(path.join(where, 'index.js')).href) : await import('playwright');
  return mod.default ?? mod;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- capture

async function capture(browser, { stills }) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: OUT_W / 1280 });
  await ctx.addInitScript({ path: path.join(root, 'tools', 'vclock.js') });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('[page error]', e.message));
  page.on('console', (m) => m.type() === 'error' && console.log('[console]', m.text()));
  await page.goto(`http://localhost:${PORT}/tools/trailer.html`);
  for (let i = 0; !(await page.evaluate(() => window.__director?.ready)); i++) {
    if (i > 300) throw new Error('The trailer page never got ready.');
    await sleep(100);
  }
  const end = await page.evaluate(() => window.__director.end);
  const cdp = await ctx.newCDPSession(page);
  const shot = async (format) => Buffer.from((await cdp.send('Page.captureScreenshot', format === 'png' ? { format } : { format, quality: 93 })).data, 'base64');

  const total = Math.floor(end * FPS) + 1;
  const wanted = stills ? stills.map((s) => Math.round(s * FPS)).sort((a, b) => a - b) : null;
  const last = wanted ? wanted[wanted.length - 1] : total - 1;
  if (!stills) {
    fs.rmSync(frameDir, { recursive: true, force: true });
    fs.mkdirSync(frameDir, { recursive: true });
  }
  const t0 = Date.now();
  for (let i = 0; i <= last; i++) {
    await page.evaluate((ms) => window.__vt.step(ms), 1000 / FPS);
    if (wanted) {
      if (wanted.includes(i)) {
        const file = path.join(root, 'launch', `still-${(i / FPS).toFixed(2)}.png`);
        fs.writeFileSync(file, await shot('png'));
        console.log('still', file);
      }
    } else {
      fs.writeFileSync(path.join(frameDir, `${String(i).padStart(5, '0')}.jpg`), await shot('jpeg'));
      if (i % 120 === 0) console.log(`frame ${i}/${total}  ${((Date.now() - t0) / 1000).toFixed(0)} s`);
    }
  }
  if (!stills) {
    const log = await page.evaluate(() => ({ cues: window.__director.cues, sfx: window.__director.sfx }));
    fs.writeFileSync(path.join(frameDir, 'cues.json'), JSON.stringify(log));
    console.log(`logged ${log.sfx.length} game sounds`);
  }
  await ctx.close();
  return total;
}

// ---------------------------------------------------------------- encode (Edge WebCodecs → H.264)

async function encode(browser) {
  const files = fs.readdirSync(frameDir).filter((f) => f.endsWith('.jpg')).sort();
  if (!files.length) throw new Error(`No frames in ${frameDir}`);
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${PORT}/tools/og.html`);
  await page.evaluate(({ w, h, fps, bitrate }) => {
    window.__out = [];
    window.__desc = null;
    window.__err = null;
    window.__enc = new VideoEncoder({
      output(chunk, meta) {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        window.__out.push({ key: chunk.type === 'key', ts: chunk.timestamp, data });
        const d = meta?.decoderConfig?.description;
        if (d && !window.__desc) window.__desc = new Uint8Array(d.buffer ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d.slice(0));
      },
      error(e) {
        window.__err = String(e);
      },
    });
    window.__enc.configure({ codec: 'avc1.640032', width: w, height: h, bitrate, bitrateMode: 'variable', framerate: fps, latencyMode: 'quality', avc: { format: 'avc' } });
    window.__b64 = (u) => {
      let s = '';
      for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
      return btoa(s);
    };
  }, { w: OUT_W, h: OUT_H, fps: FPS, bitrate: BITRATE });

  const chunks = [];
  let desc = null;
  const drain = async (flush) => {
    const got = await page.evaluate(async (flush) => {
      if (flush) await window.__enc.flush();
      if (window.__err) throw new Error(window.__err);
      const out = window.__out.splice(0).map((c) => ({ key: c.key, ts: c.ts, b64: window.__b64(c.data) }));
      return { out, desc: window.__desc ? window.__b64(window.__desc) : null };
    }, flush);
    for (const c of got.out) chunks.push({ key: c.key, ts: c.ts, data: Buffer.from(c.b64, 'base64') });
    if (got.desc) desc = Buffer.from(got.desc, 'base64');
  };

  for (let i = 0; i < files.length; i++) {
    const b64 = fs.readFileSync(path.join(frameDir, files[i])).toString('base64');
    await page.evaluate(async ({ b64, i, fps }) => {
      const bin = atob(b64);
      const u = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) u[k] = bin.charCodeAt(k);
      const bmp = await createImageBitmap(new Blob([u], { type: 'image/jpeg' }));
      const frame = new VideoFrame(bmp, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
      window.__enc.encode(frame, { keyFrame: i % (fps * 2) === 0 });
      frame.close();
      bmp.close();
      while (window.__enc.encodeQueueSize > 6) await new Promise((r) => setTimeout(r, 4));
    }, { b64, i, fps: FPS });
    if (i % 60 === 59) await drain(false);
    if (i % 300 === 0) console.log(`encoded ${i}/${files.length}`);
  }
  await drain(true);
  if (!desc) throw new Error('The encoder gave no avcC description.');

  // Soundtrack (tools/soundtrack.js) → AAC-LC 48 kHz stereo.
  const log = JSON.parse(fs.readFileSync(path.join(frameDir, 'cues.json'), 'utf8'));
  const audio = await page.evaluate(async ({ log, duration }) => {
    const { renderSoundtrack } = await import('/tools/soundtrack.js');
    const a = await renderSoundtrack({ duration, cues: log.cues, sfx: log.sfx });
    const out = [];
    let desc = null;
    let err = null;
    const enc = new AudioEncoder({
      output(chunk, meta) {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        out.push(data);
        const d = meta?.decoderConfig?.description;
        if (d && !desc) desc = new Uint8Array(d.buffer ? d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) : d.slice(0));
      },
      error(e) {
        err = String(e);
      },
    });
    enc.configure({ codec: 'mp4a.40.2', sampleRate: a.sampleRate, numberOfChannels: 2, bitrate: 192000 });
    const N = a.left.length;
    for (let s = 0; s < N; s += 4800) {
      const n = Math.min(4800, N - s);
      const buf = new Float32Array(n * 2);
      buf.set(a.left.subarray(s, s + n), 0);
      buf.set(a.right.subarray(s, s + n), n);
      enc.encode(new AudioData({ format: 'f32-planar', sampleRate: a.sampleRate, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((s / a.sampleRate) * 1e6), data: buf }));
    }
    await enc.flush();
    if (err) throw new Error(err);
    return { frames: out.map(window.__b64), desc: window.__b64(desc), sampleRate: a.sampleRate, samples: N, peakDb: a.peakDb, rmsDb: a.rmsDb };
  }, { log, duration: files.length / FPS });
  console.log(`audio: ${audio.frames.length} AAC frames, peak ${audio.peakDb.toFixed(1)} dBFS, RMS ${audio.rmsDb.toFixed(1)} dBFS`);
  await ctx.close();
  return {
    chunks,
    desc,
    audio: { ...audio, frames: audio.frames.map((b) => Buffer.from(b, 'base64')), desc: Buffer.from(audio.desc, 'base64') },
  };
}

// ---------------------------------------------------------------- MP4 (one H.264 track, moov first)

function mux({ chunks, desc, audio }) {
  const TS = 15360;
  const DELTA = TS / FPS;
  const n = chunks.length;
  for (let i = 1; i < n; i++) {
    if (chunks[i].ts <= chunks[i - 1].ts) throw new Error('The encoder reordered frames (B-frames); this muxer expects none.');
  }
  const u16 = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v); return b; };
  const u32 = (v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v >>> 0); return b; };
  const zeros = (k) => Buffer.alloc(k);
  const str = (s) => Buffer.from(s, 'latin1');
  const box = (type, ...parts) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([u32(8 + body.length), str(type), body]);
  };
  const full = (type, v, flags, ...parts) => box(type, Buffer.from([v, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255]), ...parts);
  const matrix = Buffer.concat([0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map(u32));
  const durMs = Math.round((n / FPS) * 1000);
  const keys = chunks.map((c, i) => (c.key ? i + 1 : 0)).filter(Boolean);

  const moov = (offset) => box('moov',
    full('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(durMs), u32(0x00010000), u16(0x0100), zeros(10), matrix, zeros(24), u32(3)),
    box('trak',
      full('tkhd', 0, 3, u32(0), u32(0), u32(1), u32(0), u32(durMs), zeros(8), u16(0), u16(0), u16(0), u16(0), matrix, u32(OUT_W * 65536), u32(OUT_H * 65536)),
      box('mdia',
        full('mdhd', 0, 0, u32(0), u32(0), u32(TS), u32(n * DELTA), u16(0x55c4), u16(0)),
        full('hdlr', 0, 0, u32(0), str('vide'), zeros(12), str('VideoHandler\0')),
        box('minf',
          full('vmhd', 0, 1, zeros(8)),
          box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
          box('stbl',
            full('stsd', 0, 0, u32(1),
              box('avc1', zeros(6), u16(1), zeros(16), u16(OUT_W), u16(OUT_H), u32(0x00480000), u32(0x00480000), u32(0), u16(1), zeros(32), u16(0x18), u16(0xffff),
                box('avcC', desc),
                box('colr', str('nclx'), u16(1), u16(1), u16(1), Buffer.from([0])),
                box('pasp', u32(1), u32(1)))),
            full('stts', 0, 0, u32(1), u32(n), u32(DELTA)),
            full('stss', 0, 0, u32(keys.length), ...keys.map(u32)),
            full('stsc', 0, 0, u32(1), u32(1), u32(n), u32(1)),
            full('stsz', 0, 0, u32(0), u32(n), ...chunks.map((c) => u32(c.data.length))),
            full('stco', 0, 0, u32(1), u32(offset)))))));

  // AAC track: 1024 samples per frame, no priming (measured: Edge's encoder adds none).
  const an = audio.frames.length;
  const SR = audio.sampleRate;
  const desc8 = (tag, body) => Buffer.concat([Buffer.from([tag, body.length]), body]);
  const esds = full('esds', 0, 0, desc8(3, Buffer.concat([u16(2), Buffer.from([0]),
    desc8(4, Buffer.concat([Buffer.from([0x40, 0x15, 0, 0, 0]), u32(192000), u32(192000), desc8(5, audio.desc)])),
    desc8(6, Buffer.from([2]))])));
  const audioTrak = (offset) => box('trak',
    full('tkhd', 0, 3, u32(0), u32(0), u32(2), u32(0), u32(durMs), zeros(8), u16(0), u16(1), u16(0x0100), u16(0), matrix, u32(0), u32(0)),
    box('mdia',
      full('mdhd', 0, 0, u32(0), u32(0), u32(SR), u32(audio.samples), u16(0x55c4), u16(0)),
      full('hdlr', 0, 0, u32(0), str('soun'), zeros(12), str('SoundHandler\0')),
      box('minf',
        full('smhd', 0, 0, u16(0), u16(0)),
        box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))),
        box('stbl',
          full('stsd', 0, 0, u32(1),
            box('mp4a', zeros(6), u16(1), zeros(8), u16(2), u16(16), u16(0), u16(0), u32(SR * 65536), esds)),
          full('stts', 0, 0, u32(1), u32(an), u32(1024)),
          full('stsc', 0, 0, u32(1), u32(1), u32(an), u32(1)),
          full('stsz', 0, 0, u32(0), u32(an), ...audio.frames.map((f) => u32(f.length))),
          full('stco', 0, 0, u32(1), u32(offset))))));

  const ftyp = box('ftyp', str('isom'), u32(512), str('isom'), str('iso2'), str('avc1'), str('mp41'));
  const videoBody = Buffer.concat(chunks.map((c) => c.data));
  const audioBody = Buffer.concat(audio.frames);
  const build = (vOff, aOff) => {
    const m = moov(vOff);
    // moov(…) ends with the video trak; insert the audio trak before closing it.
    const a = audioTrak(aOff);
    const body = Buffer.concat([m.subarray(8), a]);
    return Buffer.concat([u32(8 + body.length), str('moov'), body]);
  };
  const size = build(0, 0).length;
  const vOff = ftyp.length + size + 8;
  const head = Buffer.concat([ftyp, build(vOff, vOff + videoBody.length)]);
  return Buffer.concat([head, u32(8 + videoBody.length + audioBody.length), str('mdat'), videoBody, audioBody]);
}

// ---------------------------------------------------------------- main

process.env.VITE_SUPABASE_URL = '';
process.env.VITE_SUPABASE_KEY = '';
const server = await createServer({ root, logLevel: 'warn', server: { port: PORT, strictPort: true } });
await server.listen();
const { chromium } = await loadPlaywright();
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  const stills = opt('--stills');
  if (stills) {
    await capture(browser, { stills: stills.split(',').map(Number) });
  } else {
    if (!flag('--encode-only')) await capture(browser, {});
    const t0 = Date.now();
    const enc = await encode(browser);
    const mp4 = mux(enc);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, mp4);
    console.log(`wrote ${outFile}  ${(mp4.length / 1e6).toFixed(1)} MB, ${enc.chunks.length} frames, encode ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
} finally {
  await browser.close();
  await server.close();
}
