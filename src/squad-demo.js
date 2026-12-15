// Demo data source for the squad finder: made-up lobbies and players,
// simulated in the browser. Used when no Supabase project is connected.
// Same interface as squad-live.js.

import { ROLES, REGIONS, LANGS, LOBBY_LIFE, clampRank } from './squad-common.js';

const NAMES = [
  'nightowl', 'kairo', 'frostbyte', 'velvet', 'lumen', 'oxide', 'pixl', 'sable', 'juno', 'riftwalker',
  'echo', 'novaa', 'drift', 'brisk', 'tango', 'quill', 'mako', 'zephyr', 'basalt', 'koda', 'vexx', 'halo',
  'emberly', 'sprout', 'wisp', 'cobalt', 'orbit', 'yuzu', 'pepper', 'glint', 'marlow', 'soraa', 'tidal',
  'mochi', 'lowkey', 'saltydog', 'clutchless', 'ecoround', 'paperplane', 'quietstorm',
];
const TAGS = ['EUW', '1337', 'ACE', '777', 'FRA', 'NEO', '0001', 'MOON', 'ZZZ', 'GGWP', 'K9X', '2004', 'CAFE', 'OWO'];
const NOTES = [
  'chill comp, good comms', 'climbing tonight, no tilt', 'need someone who calls', 'positive vibes only',
  'grinding till late', 'english comms please', 'we play for fun but try hard', 'last few games before sleep',
  'we already have 2 duelists', 'comms and utility please', 'duo + duo, need 1', 'promo game soon',
];

const rand = (a, b) => a + Math.random() * (b - a);
const randInt = (a, b) => Math.floor(rand(a, b + 1));
const pick = (xs) => xs[Math.floor(Math.random() * xs.length)];
const shuffle = (xs) => [...xs].sort(() => Math.random() - 0.5);
const fail = (msg) => Promise.reject(new Error(msg));

/**
 * profile: () => your squad profile ({ rank, region, langs, ... })
 * emit:    called whenever the data changes
 */
export function createDemoBackend({ profile, emit }) {
  const state = { ready: true, user: { id: 'me', discord: null }, lobbies: [], mine: null };
  let uid = 0;
  let nextLobby = 0;
  let nextFill = 0;
  let nextRequest = 0;
  let seededFor = '';

  function freshName() {
    const taken = new Set([...state.lobbies.map((l) => l.host.name), ...(state.mine?.requests || []).map((r) => r.user.name)]);
    const free = NAMES.filter((n) => !taken.has(n));
    return { name: pick(free.length ? free : NAMES), tag: pick(TAGS) };
  }

  function fakePlayer(rank, role = pick(ROLES)) {
    const warm = Math.random() < 0.6;
    return {
      id: `u${++uid}`,
      ...freshName(),
      rank,
      role,
      langs: [Math.random() < 0.6 ? pick(profile().langs) : 'EN'],
      mic: Math.random() < 0.75,
      ready: warm ? { level: pick([1, 2, 2, 3, 3]), at: Date.now() - rand(2, 90) * 60000 } : { level: 0, at: null },
      hs: rand(0.32, 0.68),
      ttk: rand(250, 480),
    };
  }

  function fakeLobby(ageMin = 0) {
    const m = profile();
    const size = Math.random() < 0.85 ? 4 : 3;
    const center = clampRank(m.rank + randInt(-3, 3));
    const need = Math.random() < 0.25 ? [] : shuffle(ROLES).slice(0, size === 4 ? 1 : 2);
    const langs = new Set([Math.random() < 0.7 ? 'EN' : pick(LANGS)]);
    if (Math.random() < 0.4) langs.add(Math.random() < 0.5 ? pick(m.langs) : pick(LANGS));
    const posted = Date.now() - ageMin * 60000;
    return {
      id: `l${++uid}`,
      host: fakePlayer(clampRank(center + randInt(-2, 2)), pick(ROLES.filter((r) => !need.includes(r)))),
      size,
      taken: 0,
      need,
      min: clampRank(center - randInt(2, 4)),
      max: clampRank(center + randInt(2, 4)),
      region: Math.random() < 0.8 ? m.region : pick(REGIONS),
      langs: [...langs],
      mic: Math.random() < 0.7,
      note: Math.random() < 0.8 ? pick(NOTES) : '',
      posted,
      expires: posted + LOBBY_LIFE,
      status: 'open',
      my: null,
      contact: null,
    };
  }

  function seed() {
    state.lobbies = Array.from({ length: 14 }, () => fakeLobby(rand(0.2, 12))).sort((a, b) => b.posted - a.posted);
    nextLobby = Date.now() + rand(4000, 8000);
    nextFill = Date.now() + rand(8000, 14000);
  }

  const lobby = (id) => state.lobbies.find((l) => l.id === id);
  const contactOf = (p) => ({ riot: `${p.name}#${p.tag}`, discord: Math.random() < 0.6 ? p.name : null });

  function saveProfile(p) {
    // A new rank or region: show the lobbies around it.
    const key = `${p.rank}/${p.region}`;
    if (key !== seededFor) {
      seededFor = key;
      seed();
      emit();
    }
    return Promise.resolve();
  }

  function ask(id) {
    const l = lobby(id);
    if (!l || l.my || l.status !== 'open') return fail('This lobby is no longer open.');
    if (profile().rank < l.min || profile().rank > l.max) return fail('Your rank is outside the range this lobby accepts.');
    l.my = { id: `q${++uid}`, status: 'pending' };
    emit();
    setTimeout(() => {
      if (l.my?.status !== 'pending') return;
      if (Math.random() < 0.85) {
        l.my.status = 'accepted';
        l.taken++;
        l.contact = contactOf(l.host);
        if (l.size + l.taken >= 5) l.status = 'full';
      } else {
        // Someone else got the spot first.
        l.status = 'full';
        l.my.status = 'declined';
        setTimeout(() => {
          state.lobbies = state.lobbies.filter((x) => x !== l);
          emit();
        }, 4000);
      }
      emit();
    }, rand(1400, 3000));
    return Promise.resolve();
  }

  function leave(id) {
    const l = lobby(id);
    if (l?.my) {
      if (l.my.status === 'accepted') {
        l.taken--;
        l.status = 'open';
      }
      l.my.status = 'cancelled';
      l.contact = null;
      emit();
    }
    return Promise.resolve();
  }

  function post(draft) {
    state.mine = { ...draft, id: `m${++uid}`, taken: 0, posted: Date.now(), expires: Date.now() + LOBBY_LIFE, status: 'open', requests: [] };
    nextRequest = Date.now() + rand(2500, 5000);
    emit();
    return Promise.resolve();
  }

  function close() {
    state.mine = null;
    emit();
    return Promise.resolve();
  }

  function answer(reqId, status) {
    const M = state.mine;
    const r = M?.requests.find((x) => x.id === reqId);
    if (!r) return Promise.resolve();
    if (status === 'accepted') {
      if (M.status !== 'open') return fail('This lobby is full or closed.');
      r.status = 'accepted';
      r.contact = contactOf(r.user);
      M.taken++;
      if (M.size + M.taken >= 5) {
        M.status = 'full';
        M.requests = M.requests.filter((x) => x.status === 'accepted');
      }
    } else {
      if (r.status === 'accepted') {
        M.taken--;
        M.status = 'open';
      }
      M.requests = M.requests.filter((x) => x !== r);
    }
    emit();
    return Promise.resolve();
  }

  function block(userId) {
    state.lobbies = state.lobbies.filter((l) => l.host.id !== userId);
    const r = state.mine?.requests.find((x) => x.user.id === userId);
    if (r) answer(r.id, 'declined');
    emit();
    return Promise.resolve();
  }

  /** Runs every second. The simulation only moves while the screen is open. */
  function tick(active) {
    const now = Date.now();
    let changed = false;
    const before = state.lobbies.length;
    state.lobbies = state.lobbies.filter((l) => l.my?.status === 'accepted' || l.expires > now);
    if (state.lobbies.length !== before) changed = true;
    if (state.mine && now > state.mine.expires) {
      state.mine = null;
      changed = true;
    }
    if (active) {
      if (now >= nextLobby) {
        state.lobbies.unshift(fakeLobby(0));
        nextLobby = now + rand(6000, 12000);
        changed = true;
      }
      if (now >= nextFill) {
        // Someone else takes the last spot in an older lobby.
        const open = state.lobbies.filter((l) => l.status === 'open' && !l.my);
        if (open.length > 10) {
          const l = pick(open.slice(3));
          state.lobbies = state.lobbies.filter((x) => x !== l);
          changed = true;
        }
        nextFill = now + rand(8000, 16000);
      }
      const M = state.mine;
      if (M && M.status === 'open' && M.requests.filter((r) => r.status === 'pending').length < 4 && now >= nextRequest) {
        const user = fakePlayer(randInt(M.min, M.max), M.need.length ? pick(M.need) : pick(ROLES));
        if (M.mic) user.mic = true;
        M.requests.push({ id: `r${++uid}`, status: 'pending', user, contact: null });
        nextRequest = now + rand(3500, 8000);
        changed = true;
      }
    }
    if (changed) emit();
  }

  return {
    mode: 'demo',
    state,
    tick,
    saveProfile,
    signIn: () => Promise.resolve(),
    signOut: () => Promise.resolve(),
    post,
    close,
    ask,
    leave,
    accept: (id) => answer(id, 'accepted'),
    decline: (id) => answer(id, 'declined'),
    block,
    report: () => Promise.resolve(),
  };
}
