// Sharing on X: a prefilled post (text + link) and a result card image.
//
// X's post link can't attach an image, so the card is offered separately:
// on phones through the share sheet, on desktop copied to the clipboard
// (paste it into the post) or downloaded as a fallback.

const PUBLIC_URL = 'https://abde03.github.io/lobby-ready/';

/** The address to share: the site itself, except on a dev machine. */
export function siteUrl(query = '') {
  const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
  const base = local ? PUBLIC_URL : location.origin + location.pathname;
  return base + query;
}

export function postOnX(text, url = siteUrl()) {
  const link = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`;
  window.open(link, '_blank', 'noopener,noreferrer,width=600,height=640');
}

const X_ICON = '<svg class="x-logo" viewBox="0 0 24 24" aria-hidden="true"><path d="M18.9 2H22l-7.6 8.7L23.3 22h-7l-5.5-7.2L4.5 22H1.4l8.1-9.3L1 2h7.2l5 6.6L18.9 2Zm-1.1 18h1.7L7.3 3.9H5.5L17.8 20Z"/></svg>';

const canShareFiles = () => {
  try {
    return !!navigator.canShare?.({ files: [new File([''], 'x.png', { type: 'image/png' })] });
  } catch {
    return false;
  }
};

/** The two share buttons, for a sheet's button row. */
export function shareButtons() {
  return `<button class="btn x-btn" data-act="shareX">${X_ICON}Post on X</button>
    <button class="btn" data-act="shareImage">${canShareFiles() ? 'Share image' : 'Copy image'}</button>`;
}

// ---------------------------------------------------------------- card image

const W = 1200;
const H = 675;
const C = { bg: '#0b0c0f', panel: '#15171c', line: 'rgba(243,241,234,0.1)', text: '#f3f1ea', muted: '#9a988f', volt: '#d4ff3a', coral: '#ff6a57' };
const F = { display: '"Unbounded Variable", "Segoe UI", sans-serif', ui: '"Inter Variable", "Segoe UI", sans-serif', mono: '"JetBrains Mono Variable", Consolas, monospace' };

function fit(g, text, font, size, max) {
  let s = size;
  g.font = `${font.replace('{s}', s)}`;
  while (s > 20 && g.measureText(text).width > max) {
    s -= 2;
    g.font = font.replace('{s}', s);
  }
  return s;
}

function crosshair(g, x, y, r, color) {
  g.strokeStyle = color;
  g.lineWidth = r * 0.17;
  g.beginPath();
  g.arc(x, y, r * 0.72, 0, Math.PI * 2);
  g.moveTo(x, y - r); g.lineTo(x, y - r * 0.45);
  g.moveTo(x, y + r * 0.45); g.lineTo(x, y + r);
  g.moveTo(x - r, y); g.lineTo(x - r * 0.45, y);
  g.moveTo(x + r * 0.45, y); g.lineTo(x + r, y);
  g.stroke();
  g.fillStyle = color;
  g.beginPath();
  g.arc(x, y, r * 0.16, 0, Math.PI * 2);
  g.fill();
}

/**
 * card: {
 *   kicker: 'Warmup · Valorant',  big: 'Locked in',  unit: '+6% vs usual',
 *   badge: 'A' (optional grade),  rows: [[label, value, tone?]] (up to 5; tone 'good' | 'bad')
 * }
 */
export async function renderCard(card) {
  // Fonts only load once something uses them, so ask for the three here.
  await Promise.all([`700 40px ${F.display}`, `600 20px ${F.ui}`, `600 20px ${F.mono}`].map((f) => document.fonts.load(f).catch(() => null)));
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d');

  g.fillStyle = C.bg;
  g.fillRect(0, 0, W, H);
  // Soft accent glow and a faint grid, like the drill range.
  const glow = g.createRadialGradient(W * 0.22, H * 0.55, 0, W * 0.22, H * 0.55, 560);
  glow.addColorStop(0, 'rgba(212,255,58,0.10)');
  glow.addColorStop(1, 'rgba(212,255,58,0)');
  g.fillStyle = glow;
  g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(243,241,234,0.035)';
  g.lineWidth = 1;
  for (let x = 0; x <= W; x += 60) { g.beginPath(); g.moveTo(x + 0.5, 0); g.lineTo(x + 0.5, H); g.stroke(); }
  for (let y = 0; y <= H; y += 60) { g.beginPath(); g.moveTo(0, y + 0.5); g.lineTo(W, y + 0.5); g.stroke(); }

  // Brand
  crosshair(g, 82, 78, 22, C.volt);
  g.fillStyle = C.text;
  g.font = `700 26px ${F.display}`;
  g.textBaseline = 'middle';
  g.fillText('Lobby Ready', 120, 79);

  // Left: the headline result
  const left = 72;
  const maxLeft = card.rows?.length ? 560 : 1000;
  g.textBaseline = 'alphabetic';
  g.fillStyle = C.volt;
  g.font = `600 26px ${F.ui}`;
  g.fillText(card.kicker, left, 250);

  let x = left;
  if (card.badge) {
    g.fillStyle = C.volt;
    roundRect(g, left, 290, 150, 150, 18);
    g.fill();
    g.fillStyle = '#131800';
    g.font = `800 96px ${F.display}`;
    g.textAlign = 'center';
    g.fillText(card.badge, left + 75, 400);
    g.textAlign = 'left';
    x = left + 184;
  }
  const bigMax = maxLeft - (x - left);
  const size = fit(g, card.big, `700 {s}px ${F.display}`, card.badge ? 104 : 120, bigMax);
  g.fillStyle = C.text;
  g.font = `700 ${size}px ${F.display}`;
  g.fillText(card.big, x, card.badge ? 400 : 410);
  if (card.unit) {
    g.fillStyle = C.muted;
    g.font = `500 30px ${F.ui}`;
    g.fillText(card.unit, x, card.badge ? 446 : 470);
  }

  // Right: up to five rows
  if (card.rows?.length) {
    const px = 680;
    const pw = W - px - 64;
    const rowH = 74;
    const rows = card.rows.slice(0, 5);
    const py = Math.round(H / 2 - (rows.length * rowH) / 2) + 20;
    g.fillStyle = C.panel;
    roundRect(g, px, py - 18, pw, rows.length * rowH + 36, 20);
    g.fill();
    g.strokeStyle = C.line;
    g.stroke();
    rows.forEach(([label, value, tone], i) => {
      const y = py + i * rowH + rowH / 2 + 10;
      if (i) {
        g.strokeStyle = C.line;
        g.beginPath();
        g.moveTo(px + 28, py + i * rowH);
        g.lineTo(px + pw - 28, py + i * rowH);
        g.stroke();
      }
      g.fillStyle = C.muted;
      g.font = `500 24px ${F.ui}`;
      g.textAlign = 'left';
      g.fillText(label, px + 28, y);
      g.fillStyle = tone === 'good' ? C.volt : tone === 'bad' ? C.coral : C.text;
      g.font = `600 28px ${F.mono}`;
      g.textAlign = 'right';
      g.fillText(value, px + pw - 28, y);
      g.textAlign = 'left';
    });
  }

  // Footer
  g.fillStyle = C.muted;
  g.font = `500 24px ${F.ui}`;
  g.fillText('Find your sens · warm up · find a 5th', left, H - 60);
  g.textAlign = 'right';
  g.fillStyle = C.text;
  g.font = `600 24px ${F.mono}`;
  g.fillText(siteUrl().replace(/^https?:\/\//, '').replace(/\/$/, ''), W - 64, H - 60);
  g.textAlign = 'left';

  return new Promise((resolve) => cv.toBlob(resolve, 'image/png'));
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

/** Shares, copies or downloads the card. Returns a short message for a toast. */
export async function shareImage(card, text) {
  const blob = await renderCard(card);
  const file = new File([blob], 'lobby-ready.png', { type: 'image/png' });
  if (canShareFiles()) {
    try {
      await navigator.share({ files: [file], text: `${text} ${siteUrl()}` });
      return null;
    } catch (e) {
      if (e.name === 'AbortError') return null;
    }
  }
  try {
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return 'Image copied. Paste it into your post on X.';
  } catch {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'lobby-ready.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    return 'Image saved. Add it to your post on X.';
  }
}
