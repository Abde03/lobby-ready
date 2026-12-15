// Everything is kept in the browser's localStorage: profile, drill history and
// sensitivity-finder results.

const KEY = 'lobby-ready/v1';

export const DEFAULT_PROFILE = {
  game: 'valorant',
  sens: 0.4,
  dpi: 800,
  customYaw: 0.022,
  fov: 103,
  inputScale: 1,
  volume: 0.5,
  crosshair: '#d4ff3a',
};

// The first version's default crosshair was mint; move it to the new theme color.
function migrate(profile) {
  if (profile.crosshair === '#3ef0b4') profile.crosshair = DEFAULT_PROFILE.crosshair;
  return profile;
}

export function loadState() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(KEY));
  } catch {
    saved = null;
  }
  return {
    profile: migrate({ ...DEFAULT_PROFILE, ...(saved?.profile || {}) }),
    history: saved?.history || {},
    finder: saved?.finder || [],
    warmups: saved?.warmups || [],
    squad: saved?.squad || null, // squad finder profile: Riot ID, rank, region, role, languages
  };
}

export function saveState(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* storage full or blocked: the app still works, it just forgets */
  }
}

export const history = (state, id) => state.history[id] || [];

export function record(state, id, r) {
  const list = (state.history[id] ||= []);
  list.push({
    t: Date.now(),
    score: r.score,
    acc: r.acc ?? null,
    ttk: r.ttk ?? null,
    onTarget: r.onTarget ?? null,
    cm: r.cm ?? null,
  });
  if (list.length > 300) list.splice(0, list.length - 300);
}

export function best(state, id) {
  const h = history(state, id);
  return h.length ? Math.max(...h.map((x) => x.score)) : null;
}

/** Mean score of the last `n` runs, optionally ignoring the newest `skipLast`. */
export function average(state, id, n = 10, skipLast = 0) {
  const h = history(state, id);
  const end = h.length - skipLast;
  const slice = h.slice(Math.max(0, end - n), Math.max(0, end));
  return slice.length ? slice.reduce((sum, x) => sum + x.score, 0) / slice.length : null;
}
