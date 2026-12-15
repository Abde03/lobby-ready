// Shared by the squad finder screen and its two data sources: the demo
// (simulated lobbies) and the live one (Supabase).
//
// Both data sources expose the same shapes:
//   Player: { id, name, rank, role, langs, mic, ready: { level, at }, hs, ttk }
//   Lobby:  { id, host: Player, size, taken, need, min, max, region, langs, mic,
//             note, posted, expires, status: 'open'|'full', my: null | { id, status },
//             contact: null | { riot, discord } }   (contact: the host's, once you're accepted)
//   Mine:   your lobby, like Lobby without host/my/contact, plus
//           requests: [{ id, status: 'pending'|'accepted', user: Player, contact }]

export const RANK_NAMES = ['Iron', 'Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Ascendant', 'Immortal'];
export const RANKS = [...RANK_NAMES.flatMap((n) => [1, 2, 3].map((d) => `${n} ${d}`)), 'Radiant'];
const RANK_CODES = ['IRN', 'BRZ', 'SLV', 'GLD', 'PLT', 'DIA', 'ASC', 'IMM'];
export const rankCode = (i) => (i >= 24 ? 'RAD' : `${RANK_CODES[Math.floor(i / 3)]}${(i % 3) + 1}`);
export const ROLES = ['Duelist', 'Initiator', 'Controller', 'Sentinel'];
export const REGIONS = ['EU', 'NA', 'AP', 'KR', 'LATAM', 'BR'];
export const LANGS = ['EN', 'FR', 'DE', 'ES', 'PT', 'IT', 'PL', 'TR', 'AR'];
export const RIOT_ID = /^[^#]{3,16}#[A-Za-z0-9]{3,5}$/; // same rule as the database
export const LOBBY_LIFE = 20 * 60000;
export const clampRank = (i) => Math.max(0, Math.min(24, i));

export const pct = (x) => `${Math.round(x * 100)}%`;
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const mmss = (ms) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
export const ago = (t) => {
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
};

const READY_LABELS = ['Not warmed up', 'Warmed up', 'Ready', 'Locked in'];

/** How another player's warmup reads now. A warmup counts for 6 hours. */
export function readyOf(ready) {
  const fresh = ready?.at && Date.now() - ready.at < 6 * 3600000;
  const level = fresh ? ready.level : 0;
  return { level, text: fresh ? `${READY_LABELS[level]} · ${ago(ready.at)}` : READY_LABELS[0] };
}
