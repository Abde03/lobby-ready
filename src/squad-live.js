// Live data source for the squad finder, on Supabase: Discord sign-in, real
// lobbies and join requests, live updates. The rules (who can join, rank
// range, rate limits, who sees your Riot ID) are enforced by the database,
// see supabase/schema.sql. Same interface as squad-demo.js.
//
// Loaded only when VITE_SUPABASE_URL and VITE_SUPABASE_KEY are set.

import { createClient } from '@supabase/supabase-js';
import { RIOT_ID, LOBBY_LIFE } from './squad-common.js';

const PLAYER = 'id, name, rank, role, langs, mic, ready_level, ready_at, hs, ttk';
const LOBBY = `id, size, taken, need, min_rank, max_rank, region, langs, mic, note, status, created_at, expires_at, host_profile:profiles!host(${PLAYER})`;
const POLL = 30000; // safety net in case a live update is missed

const toPlayer = (p) => p && {
  id: p.id,
  name: p.name,
  rank: p.rank,
  role: p.role,
  langs: p.langs,
  mic: p.mic,
  ready: { level: p.ready_level, at: p.ready_at ? Date.parse(p.ready_at) : null },
  hs: p.hs,
  ttk: p.ttk,
};

const toLobby = (r) => ({
  id: r.id,
  host: toPlayer(r.host_profile),
  size: r.size,
  taken: r.taken,
  need: r.need,
  min: r.min_rank,
  max: r.max_rank,
  region: r.region,
  langs: r.langs,
  mic: r.mic,
  note: r.note,
  posted: Date.parse(r.created_at),
  expires: Date.parse(r.expires_at),
  status: r.status,
  my: null,
  contact: null,
});

/** Turns a database error into a message a player can act on. */
function problem(error) {
  if (error.code === '23505') return new Error('You already asked to join this lobby.');
  if (error.code === 'P0001') return new Error(error.message); // raised by the rules in schema.sql
  return new Error('The squad finder didn\'t answer. Check your connection and try again.');
}

function discordName(user) {
  const m = user.user_metadata || {};
  const name = m.full_name || m.name || m.user_name || m.custom_claims?.global_name || '';
  return name.replace(/#0$/, '').slice(0, 40) || null;
}

export function createLiveBackend({ url, key, emit }) {
  const sb = createClient(url, key, { auth: { flowType: 'pkce' } });
  const state = { ready: false, user: null, lobbies: [], mine: null, offline: false, error: null };
  let channel = null;
  let running = null;
  let again = false;
  let debounce = 0;
  let lastLoad = 0;

  // Back from Discord: show what went wrong, if anything, and tidy the URL.
  const params = new URLSearchParams(location.search);
  if (params.has('error_description')) state.error = `Discord sign-in didn't work: ${params.get('error_description')}`;

  function cleanUrl() {
    const u = new URL(location.href);
    let dirty = false;
    for (const k of ['code', 'error', 'error_code', 'error_description']) {
      if (u.searchParams.has(k)) {
        u.searchParams.delete(k);
        dirty = true;
      }
    }
    if (dirty) history.replaceState(null, '', u.pathname + u.search + u.hash);
  }

  sb.auth.onAuthStateChange((event, session) => {
    const u = session?.user || null;
    const same = (u?.id || null) === (state.user?.id || null);
    state.user = u ? { id: u.id, discord: discordName(u) } : null;
    // Supabase advises against calling it from inside this callback.
    setTimeout(() => {
      if (event === 'INITIAL_SESSION') cleanUrl();
      if (same && state.ready) return;
      if (state.user) {
        connect();
        load();
      } else {
        disconnect();
        state.lobbies = [];
        state.mine = null;
        state.ready = true;
        emit();
      }
    }, 0);
  });

  // ---------------------------------------------------------------- reading

  function connect() {
    if (channel) return;
    const soon = () => {
      clearTimeout(debounce);
      debounce = setTimeout(load, 250);
    };
    channel = sb.channel('squad-finder')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'lobbies' }, soon)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'requests' }, soon)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') soon();
      });
  }

  function disconnect() {
    if (channel) sb.removeChannel(channel);
    channel = null;
  }

  /** Reloads everything the screen shows. Calls during a load are merged into one more load. */
  function load() {
    if (!state.user) return Promise.resolve();
    if (running) {
      again = true;
      return running;
    }
    lastLoad = Date.now();
    running = fetchAll()
      .then(() => {
        state.offline = false;
      })
      .catch((err) => {
        console.warn('[squads]', err);
        state.offline = true;
      })
      .finally(() => {
        state.ready = true;
        running = null;
        emit();
        if (again) {
          again = false;
          load();
        }
      });
    return running;
  }

  async function fetchAll() {
    const me = state.user.id;
    const now = new Date().toISOString();
    const [list, mineRes, myReqs] = await Promise.all([
      sb.from('lobbies').select(LOBBY).in('status', ['open', 'full']).gt('expires_at', now).neq('host', me)
        .order('created_at', { ascending: false }).limit(200),
      sb.from('lobbies').select(LOBBY).eq('host', me).in('status', ['open', 'full']).gt('expires_at', now)
        .order('created_at', { ascending: false }).limit(1),
      sb.from('requests').select('id, lobby_id, status').eq('user_id', me)
        .gte('created_at', new Date(Date.now() - LOBBY_LIFE).toISOString()),
    ]);
    for (const r of [list, mineRes, myReqs]) if (r.error) throw r.error;

    // Lobbies: the open ones, plus any you've asked to join.
    const asked = new Map(myReqs.data.map((r) => [r.lobby_id, r]));
    const lobbies = list.data.map(toLobby).filter((l) => {
      const r = asked.get(l.id);
      if (r) l.my = { id: r.id, status: r.status };
      return l.status === 'open' || l.my;
    });

    // Your lobby and the players asking to join it.
    const row = mineRes.data[0];
    let reqs = [];
    if (row) {
      const q = await sb.from('requests').select(`id, status, created_at, user:profiles!user_id(${PLAYER})`)
        .eq('lobby_id', row.id).in('status', ['pending', 'accepted']).order('created_at');
      if (q.error) throw q.error;
      reqs = q.data;
    }

    // Riot IDs: the database only returns those of players you teamed up with.
    const ids = [
      ...lobbies.filter((l) => l.my?.status === 'accepted').map((l) => l.host.id),
      ...reqs.filter((r) => r.status === 'accepted').map((r) => r.user.id),
    ];
    const contacts = new Map();
    if (ids.length) {
      const c = await sb.from('contacts').select('id, riot_id, discord').in('id', ids);
      if (c.error) throw c.error;
      for (const x of c.data) contacts.set(x.id, { riot: x.riot_id, discord: x.discord });
    }
    for (const l of lobbies) if (l.my?.status === 'accepted') l.contact = contacts.get(l.host.id) || null;

    state.lobbies = lobbies;
    state.mine = row ? {
      ...toLobby(row),
      requests: reqs.map((r) => ({ id: r.id, status: r.status, user: toPlayer(r.user), contact: contacts.get(r.user.id) || null })),
    } : null;
  }

  /** Runs every second: drops what expired, and polls now and then while the screen is open. */
  function tick(active) {
    const now = Date.now();
    let changed = false;
    if (state.mine && state.mine.expires <= now) {
      state.mine = null;
      changed = true;
    }
    const before = state.lobbies.length;
    state.lobbies = state.lobbies.filter((l) => l.my?.status === 'accepted' || l.expires > now);
    if (state.lobbies.length !== before) changed = true;
    if (changed) emit();
    if (active && state.user && now - lastLoad > POLL) load();
  }

  // ---------------------------------------------------------------- writing

  async function run(query) {
    const { error } = await query;
    if (error) throw problem(error);
    await load();
  }

  /** Publishes your card. Skipped until you're signed in with a valid Riot ID. */
  async function saveProfile(p) {
    const riot = p.riotId.trim();
    if (!state.user || !RIOT_ID.test(riot)) return;
    const id = state.user.id;
    const profile = await sb.from('profiles').upsert({
      id,
      name: riot.split('#')[0],
      rank: p.rank,
      region: p.region,
      role: p.role,
      langs: p.langs,
      mic: p.mic,
      ready_level: p.ready.level,
      ready_at: p.ready.at ? new Date(p.ready.at).toISOString() : null,
      hs: p.hs == null ? null : Math.min(1, Math.max(0, p.hs)),
      ttk: p.ttk == null ? null : Math.min(5000, Math.max(0, p.ttk)),
    });
    if (profile.error) throw problem(profile.error);
    const contact = await sb.from('contacts').upsert({ id, riot_id: riot, discord: p.shareDiscord ? state.user.discord : null });
    if (contact.error) throw problem(contact.error);
  }

  const myRequest = (lobbyId) => state.lobbies.find((l) => l.id === lobbyId)?.my;

  return {
    mode: 'live',
    state,
    tick,
    saveProfile,
    async signIn() {
      const { error } = await sb.auth.signInWithOAuth({ provider: 'discord', options: { redirectTo: location.origin + location.pathname } });
      if (error) throw new Error(`Discord sign-in didn't start: ${error.message}`);
    },
    async signOut() {
      await sb.auth.signOut();
    },
    post: (d) => run(sb.from('lobbies').insert({
      size: d.size,
      need: d.need,
      min_rank: d.min,
      max_rank: d.max,
      region: d.region,
      langs: d.langs,
      mic: d.mic,
      note: d.note,
    })),
    close: () => (state.mine ? run(sb.from('lobbies').update({ status: 'closed' }).eq('id', state.mine.id)) : Promise.resolve()),
    ask: (lobbyId) => run(sb.from('requests').insert({ lobby_id: lobbyId })),
    leave: (lobbyId) => {
      const r = myRequest(lobbyId);
      return r ? run(sb.from('requests').update({ status: 'cancelled' }).eq('id', r.id)) : Promise.resolve();
    },
    accept: (reqId) => run(sb.from('requests').update({ status: 'accepted' }).eq('id', reqId)),
    decline: (reqId) => run(sb.from('requests').update({ status: 'declined' }).eq('id', reqId)),
    async block(userId) {
      const { error } = await sb.from('blocks').insert({ blocked: userId });
      if (error && error.code !== '23505') throw problem(error); // already blocked is fine
      await load();
    },
    async report(userId, reason) {
      const { error } = await sb.from('reports').insert({ reported: userId, reason });
      if (error) throw problem(error);
    },
  };
}
